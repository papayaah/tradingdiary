import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db/server';
import { futuresBars } from '@/lib/db/server/schema';
import { futuresContractKey, futuresHistoryExpired } from '@/lib/trading/futures-symbol';
import { effectiveProviderName, getActiveProvider } from './providers';
import type { OHLCCandle } from './types';

export const FUTURES_HISTORY_EXPIRED =
  'No price history for this contract. IBKR keeps futures data for about 2 years after expiry.';

export type FuturesDay =
  | { status: 'ok'; candles: OHLCCandle[]; source: string }
  | { status: 'expired' };

const etDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function todayET(): string {
  return etDate.format(new Date()).replaceAll('-', '');
}

export async function storedFuturesDay(contract: string, date: string) {
  const [row] = await db
    .select()
    .from(futuresBars)
    .where(and(eq(futuresBars.contract, contract), eq(futuresBars.date, date)))
    .limit(1);
  return row ?? null;
}

/**
 * One ET calendar day of a dated futures contract at 1m: saved bars first, then
 * IBKR (saving finished days so they outlive IBKR's ~2-year history). Returns
 * null for symbols that are not a dated contract.
 */
export async function loadFuturesDay(symbol: string, date: string): Promise<FuturesDay | null> {
  const contract = futuresContractKey(symbol, date);
  if (!contract) return null;
  const stored = await storedFuturesDay(contract, date);
  if (stored) return { status: 'ok', candles: stored.candles as OHLCCandle[], source: stored.source };
  if (futuresHistoryExpired(contract)) return { status: 'expired' };

  const provider = getActiveProvider(symbol, { preferredFuturesProvider: 'ibkr' });
  const candles = await provider.fetchCandles(symbol, date, '1m');
  const source = effectiveProviderName(provider);
  // Today's bars are still forming, so only finished days are saved.
  if (candles.length && date < todayET()) {
    await db
      .insert(futuresBars)
      .values({ contract, date, candles, source })
      .onConflictDoNothing();
  }
  return { status: 'ok', candles, source };
}
