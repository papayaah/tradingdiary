import '@/lib/scanner/load-env';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '@/lib/db/server';
import { execution, ibkrFlexConnection, tradingAccount, user } from '@/lib/db/server/schema';
import type { TransactionRecord } from '@/lib/db/schema';
import { decryptFlexToken } from '@/lib/ibkr-flex/crypto';
import { retrieveFlexStatement } from '@/lib/ibkr-flex/client';
import { parseConfirmations } from '@/lib/ibkr-flex/confirmations';
import { priceConfirmations } from '@/lib/ibkr-flex/confirmation-fx';
import { buildJournalPayload } from '@/lib/ibkr-flex/sync';
import { detectAndParseBroker } from '@/lib/import/registry';
import { aggregateByDay } from '@/lib/trading/aggregator';

function formatManilaYmd(date: Date): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Manila' })
    .format(date)
    .replaceAll('-', '');
}

function rowToTransaction(
  row: typeof execution.$inferSelect,
  accountClientId: string,
): TransactionRecord {
  return {
    tradeId: row.sourceTradeId,
    accountId: accountClientId,
    symbol: row.symbol,
    companyName: row.companyName,
    exchanges: row.exchanges,
    side: row.side as TransactionRecord['side'],
    brokerOrderId: row.brokerOrderId ?? undefined,
    orderType: row.orderType,
    date: row.date,
    time: row.time,
    tradeDate: row.tradeDate ?? undefined,
    currency: row.currency,
    quantity: row.quantity,
    multiplier: row.multiplier,
    price: row.price,
    totalValue: row.totalValue,
    commission: row.commission,
    feeMultiplier: row.feeMultiplier,
    realizedPnL: row.realizedPnL ?? undefined,
    unrealizedPnL: row.unrealizedPnL ?? undefined,
    fxRateToAccount: row.fxRateToAccount ?? undefined,
    fxAccountCurrency: row.fxAccountCurrency ?? undefined,
    fxRateDate: row.fxRateDate ?? undefined,
    fxRateProvider: (row.fxRateProvider as TransactionRecord['fxRateProvider']) ?? undefined,
  };
}

function parseEmailArg(argv: string[]): string | undefined {
  const index = argv.indexOf('--email');
  if (index >= 0 && argv[index + 1]) return argv[index + 1];
  return argv.find((arg) => !arg.startsWith('-') && arg.includes('@'));
}

async function main() {
  const emailFilter = parseEmailArg(process.argv.slice(2));
  const connections = emailFilter
    ? await db
        .select({ conn: ibkrFlexConnection, email: user.email })
        .from(ibkrFlexConnection)
        .innerJoin(user, eq(user.id, ibkrFlexConnection.userId))
        .where(eq(user.email, emailFilter))
        .limit(1)
    : await db
        .select({ conn: ibkrFlexConnection, email: user.email })
        .from(ibkrFlexConnection)
        .innerJoin(user, eq(user.id, ibkrFlexConnection.userId))
        .limit(1);

  const match = connections[0];
  if (!match?.conn.confirmationQueryId) {
    console.error('No IBKR Flex connection with a Trade Confirmation Query ID found.');
    process.exit(1);
  }

  const { conn, email } = match;
  const now = new Date();
  const yesterday = formatManilaYmd(new Date(now.getTime() - 86_400_000));
  const today = formatManilaYmd(now);
  const tomorrow = formatManilaYmd(new Date(now.getTime() + 86_400_000));

  console.log(`User: ${email ?? conn.userId} | Activity Query: ${conn.queryId} | Confirmation Query: ${conn.confirmationQueryId}`);
  console.log(`Checked at ${now.toISOString()} (Manila days: ${yesterday}, ${today})`);

  const token = decryptFlexToken(conn.encryptedToken);

  // 1) Fetch recent settled Activity Flex (last 5 days) so settled days (like yesterday
  //    after 14:10 Manila) use IBKR's official FifoPnlRealized, FXRateToBase, and settled fees.
  let activityFills: Awaited<ReturnType<typeof parseConfirmations>> = [];
  try {
    const rawActivity = await retrieveFlexStatement(token, conn.queryId, { periodDays: 5 });
    const parsedActivity = await detectAndParseBroker({
      content: rawActivity,
      filename: rawActivity.trimStart().startsWith('<') ? 'ibkr-flex.xml' : 'ibkr-flex.csv',
    });
    activityFills = parsedActivity?.transactions ?? [];
  } catch (err) {
    console.warn('Warning: Activity Flex fetch skipped/failed:', err instanceof Error ? err.message : err);
  }

  // 2) Fetch Trade Confirmations across single-day and forward-bounded windows and union by TradeID:
  //    - IBKR caches multi-day ranges aggressively while single-day `today..today` stays fresh.
  //    - Before US Eastern midnight, `today..today` returns 0 rows for Asia/overnight fills,
  //      whereas `today..tomorrow` returns them.
  const confWindows: Array<{ from: string; to: string }> = [
    { from: yesterday, to: yesterday },
    { from: today, to: today },
    { from: today, to: tomorrow },
  ];
  const rawConfFills = [];
  for (const dateRange of confWindows) {
    const csv = await retrieveFlexStatement(token, conn.confirmationQueryId, { dateRange });
    const fills = await parseConfirmations(csv);
    console.log(`  Confirmations ${dateRange.from}..${dateRange.to}: ${fills.length} fill(s)`);
    rawConfFills.push(...fills);
  }

  const confPayload = buildJournalPayload(rawConfFills);
  const actPayload = buildJournalPayload(activityFills);

  const accounts = await db
    .select()
    .from(tradingAccount)
    .where(and(eq(tradingAccount.userId, conn.userId), isNull(tradingAccount.deletedAt)));

  const currencies = new Map<string, string>();
  for (const a of [...confPayload.accounts, ...actPayload.accounts]) {
    currencies.set(a.accountId, a.currency);
  }
  const accUuidByClientId = new Map<string, string>();
  const clientIdByUuid = new Map<string, string>();
  const accNameByClientId = new Map<string, string>();
  for (const a of accounts) {
    currencies.set(a.clientAccountId, a.currency);
    accUuidByClientId.set(a.clientAccountId, a.id);
    clientIdByUuid.set(a.id, a.clientAccountId);
    accNameByClientId.set(a.clientAccountId, a.name);
  }

  await priceConfirmations(confPayload.executions, currencies);

  // Pull prior DB executions for all touched accounts/symbols so carried-over
  // FIFO lots are priced accurately.
  const allLiveExecs = [...confPayload.executions, ...actPayload.executions];
  const symbols = [...new Set(allLiveExecs.map((e) => e.symbol))];
  const accUuids = [
    ...new Set(allLiveExecs.map((e) => accUuidByClientId.get(e.accountId)).filter(Boolean)),
  ] as string[];

  const priorRows = symbols.length && accUuids.length
    ? await db
        .select()
        .from(execution)
        .where(
          and(
            eq(execution.userId, conn.userId),
            isNull(execution.deletedAt),
            inArray(execution.accountId, accUuids),
            inArray(execution.symbol, symbols),
          ),
        )
    : [];

  // Merge priority: local DB < live Confirmations < settled Activity Flex.
  const settledDays = new Set(actPayload.executions.map((e) => e.tradeDate ?? e.date));
  const byId = new Map<string, TransactionRecord>();
  for (const r of priorRows) {
    const t = rowToTransaction(r, clientIdByUuid.get(r.accountId) ?? r.accountId);
    byId.set(t.tradeId, t);
  }
  for (const t of confPayload.executions) {
    byId.set(t.tradeId, t);
  }
  for (const t of actPayload.executions) {
    byId.set(t.tradeId, t);
  }

  const combinedByAccount = new Map<string, TransactionRecord[]>();
  for (const t of byId.values()) {
    const list = combinedByAccount.get(t.accountId) ?? [];
    list.push(t);
    combinedByAccount.set(t.accountId, list);
  }

  const targetDays = new Set([yesterday, today, tomorrow]);
  console.log('\n=== REALIZED P&L BY ACCOUNT & TRADING DAY (FIFO) ===');
  for (const [accId, txns] of combinedByAccount) {
    const summaries = aggregateByDay(txns).filter((s) => targetDays.has(s.date));
    if (!summaries.length) continue;
    console.log(`\nAccount: ${accNameByClientId.get(accId) ?? accId} (${accId}, ${currencies.get(accId) ?? 'USD'})`);
    for (const s of summaries) {
      const tag = settledDays.has(s.date) ? '[SETTLED ACTIVITY]' : '[PRELIMINARY CONFIRMATION]';
      console.log(`  ${s.date} (${s.formattedDate}) ${tag}: Gross=${s.grossPnL.toFixed(2)} Comm=${s.totalCommissions.toFixed(2)} Net=${s.netPnL.toFixed(2)}`);
      for (const tr of s.trades) {
        const fxNote = tr.currency && tr.currency !== tr.accountCurrency
          ? ` (native ${tr.nativeNetPnL?.toFixed(2)} ${tr.currency} @ fx=${tr.fxRateToAccount?.toFixed(6)})`
          : '';
        const status = tr.isOpen
          ? `[OPEN qty=${tr.netQuantity} avg=${tr.openAvgCost.toFixed(4)}]`
          : '[CLOSED]';
        console.log(
          `    ${tr.symbol.padEnd(16)} ${tr.side.padEnd(5)} execs=${String(tr.executions).padStart(3)} ` +
          `Gross=${tr.grossPnL.toFixed(2).padStart(9)} Comm=${tr.totalCommissions.toFixed(2).padStart(8)} ` +
          `Net=${tr.netPnL.toFixed(2).padStart(9)} ${tr.accountCurrency}${fxNote} ${status}`,
        );
      }
    }
  }

  console.log('\n=== LATEST 10 CONFIRMATION FILLS ===');
  const sorted = [...confPayload.executions].sort((a, b) =>
    `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`),
  );
  for (const f of sorted.slice(-10)) {
    console.log(
      `  tradeDate=${f.tradeDate ?? f.date} exec=${f.date} ${f.time} | ${f.symbol} | ${f.side} qty=${f.quantity} mult=${f.multiplier} @ ${f.price} ${f.currency} comm=${f.commission}`,
    );
  }

  process.exit(0);
}

main().catch((err) => {
  console.error('Confirmation P&L check failed:', err);
  process.exit(1);
});
