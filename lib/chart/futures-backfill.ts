import { inArray, isNull } from 'drizzle-orm';
import { db } from '@/lib/db/server';
import { execution, futuresBars } from '@/lib/db/server/schema';
import { chartSymbol, futuresContractKey, futuresHistoryExpired } from '@/lib/trading/futures-symbol';
import { loadFuturesDay } from './futures-bars';

export interface FuturesDayJob {
  symbol: string;
  contract: string;
  date: string;
}

interface ExecutionDay {
  symbol: string;
  companyName: string;
  date: string;
}

/**
 * Traded futures days that still need saved bars, oldest contract first because
 * those are closest to leaving IBKR's history.
 */
export function planFuturesBackfill(
  days: readonly ExecutionDay[],
  saved: ReadonlySet<string>,
  today: string,
  now = new Date(),
): FuturesDayJob[] {
  const jobs = new Map<string, FuturesDayJob>();
  for (const day of days) {
    if (day.date >= today) continue;
    const symbol = chartSymbol(day.symbol, day.companyName);
    const contract = futuresContractKey(symbol, day.date);
    if (!contract || futuresHistoryExpired(contract, now)) continue;
    const key = `${contract}|${day.date}`;
    if (!saved.has(key) && !jobs.has(key)) jobs.set(key, { symbol, contract, date: day.date });
  }
  return [...jobs.values()].sort(
    (a, b) => a.contract.split(':')[1].localeCompare(b.contract.split(':')[1]) || a.date.localeCompare(b.date),
  );
}

const RETRY_AFTER_MS = 6 * 3600_000;
const failedAt = new Map<string, number>();

const etDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Fetch and save bars for up to `limit` traded futures days. */
export async function backfillFuturesBars(limit = 5): Promise<{ pending: number; saved: number; failed: number }> {
  const days = await db
    .selectDistinct({ symbol: execution.symbol, companyName: execution.companyName, date: execution.date })
    .from(execution)
    .where(isNull(execution.deletedAt));
  const today = etDate.format(new Date()).replaceAll('-', '');
  const candidates = planFuturesBackfill(days, new Set(), today);
  if (!candidates.length) return { pending: 0, saved: 0, failed: 0 };

  const contracts = [...new Set(candidates.map((job) => job.contract))];
  const savedRows = await db
    .select({ contract: futuresBars.contract, date: futuresBars.date })
    .from(futuresBars)
    .where(inArray(futuresBars.contract, contracts));
  const saved = new Set(savedRows.map((row) => `${row.contract}|${row.date}`));
  const now = Date.now();
  const jobs = candidates.filter((job) => {
    const key = `${job.contract}|${job.date}`;
    return !saved.has(key) && now - (failedAt.get(key) ?? 0) > RETRY_AFTER_MS;
  });

  let done = 0;
  let failed = 0;
  for (const job of jobs.slice(0, limit)) {
    try {
      const day = await loadFuturesDay(job.symbol, job.date);
      if (day?.status === 'ok' && day.candles.length) done++;
      else failedAt.set(`${job.contract}|${job.date}`, now);
    } catch (err) {
      failed++;
      failedAt.set(`${job.contract}|${job.date}`, now);
      console.error(`[futures-backfill] ${job.symbol} ${job.date}:`, err instanceof Error ? err.message : err);
    }
  }
  return { pending: jobs.length, saved: done, failed };
}
