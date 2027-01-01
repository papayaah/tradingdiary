import { priceConfirmations } from './confirmation-fx';
import Papa from 'papaparse';
import { and, eq, isNotNull, isNull, lt, or } from 'drizzle-orm';
import { db } from '@/lib/db/server';
import { ibkrFlexConnection as connection, tradingAccount } from '@/lib/db/server/schema';
import { detectAndParseBroker } from '@/lib/import/registry';
import { pushJournal } from '@/lib/journal/server-sync';
import { decryptFlexToken } from './crypto';
import { retrieveFlexStatement } from './client';
import { buildJournalPayload } from './sync';

export async function parseConfirmations(csv: string) {
  const { data, errors } = Papa.parse<string[]>(csv, { skipEmptyLines: 'greedy' });
  const header = data.find(row => row.includes('TradeID') && row.includes('Price'));
  if (errors.length || !header || !header.includes('ClientAccountID') || !header.includes('Date/Time')) {
    throw new Error('Use a CSV Trade Confirmation query with execution detail, account, TradeID and Date/Time.');
  }
  const detail = header.indexOf('LevelOfDetail');
  const rows = data.filter(row => row !== header && (header[0] !== 'HEADER' || (row[0] === 'DATA' && row[1] === 'CONF')));
  if (!rows.length) return [];
  if (rows.some(row => (detail >= 0 && row[detail] !== 'EXECUTION') ||
    (header.includes('TransactionType') && row[header.indexOf('TransactionType')] !== 'ExchTrade'))) {
    throw new Error('Unsupported confirmation detail or correction. Check the Activity report.');
  }
  const columns = header.map(h => h === 'Price' ? 'TradePrice' : h === 'Code' ? 'OpenCloseIndicator' : h);
  const parsed = await detectAndParseBroker({
    filename: 'confirmations.csv', content: Papa.unparse([columns, ...rows]),
  });
  if (parsed?.brokerId !== 'ibkr' || parsed.transactions.length !== rows.length) {
    throw new Error('Could not read all confirmation executions.');
  }
  return parsed.transactions;
}

// After Manila midnight the US trading day is still in progress.
export function confirmationRange(now: Date) {
  const formatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Manila' });
  const from = formatter.format(new Date(now.getTime() - 86_400_000));
  const to = formatter.format(now);
  const next = formatter.format(new Date(now.getTime() + 86_400_000));
  return {
    from: from.replaceAll('-', ''),
    to: to.replaceAll('-', ''),
    next: next.replaceAll('-', ''),
  };
}

export async function syncConfirmations(userId: string, now = new Date(), manual = false) {
  const [claim] = await db.update(connection).set({ confirmationAttemptAt: now.toISOString() })
    .where(and(eq(connection.userId, userId), isNotNull(connection.confirmationQueryId),
      or(isNull(connection.confirmationAttemptAt), lt(connection.confirmationAttemptAt,
        new Date(now.getTime() - (manual ? 60_000 : 295_000)).toISOString())))).returning();
  if (!claim?.confirmationQueryId) return null;
  const dateRange = confirmationRange(now);
  // IBKR can return a stale combined report while individual days have new fills.
  // Before US Eastern midnight, `today..today` returns 0 rows even when Asian or
  // overnight fills already exist for that TradeDate, while `today..tomorrow`
  // returns them.
  const token = decryptFlexToken(claim.encryptedToken);
  const rows = [];
  for (const day of [dateRange.from, dateRange.to]) {
    const csv = await retrieveFlexStatement(token, claim.confirmationQueryId, {
      dateRange: { from: day, to: day },
    });
    const fills = await parseConfirmations(csv);
    if (fills.some(row => row.tradeDate !== day)) throw new Error('Unexpected confirmation trading date.');
    rows.push(...fills);
    if (day === dateRange.to && fills.length === 0) {
      const forwardCsv = await retrieveFlexStatement(token, claim.confirmationQueryId, {
        dateRange: { from: dateRange.to, to: dateRange.next },
      });
      const forwardFills = await parseConfirmations(forwardCsv);
      const allowedDays = new Set([dateRange.to, dateRange.next]);
      if (forwardFills.some(row => !row.tradeDate || !allowedDays.has(row.tradeDate))) {
        throw new Error('Unexpected confirmation trading date.');
      }
      rows.push(...forwardFills);
    }
  }
  if (!rows.length) return 0;
  const payload = buildJournalPayload(rows);
  const accounts = await db.select({ id: tradingAccount.clientAccountId, currency: tradingAccount.currency })
    .from(tradingAccount).where(eq(tradingAccount.userId, userId));
  const currencies = new Map(payload.accounts.map(a => [a.accountId, a.currency]));
  for (const account of accounts) currencies.set(account.id, account.currency);
  await priceConfirmations(payload.executions, currencies);
  const result = await pushJournal(userId, payload, undefined, true, 'confirmation');
  return result.adoptedExecutions;
}
