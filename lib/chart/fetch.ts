import type { OHLCCandle } from './types';
import { getCachedCandles, setCachedCandles } from './cache';

/** The market data source no longer has bars for this instrument and day. */
export class ChartHistoryUnavailableError extends Error {
  readonly unavailable = true;
}

export async function fetchCandles(
  symbol: string,
  date: string,
  interval: string = '5m'
): Promise<OHLCCandle[]> {
  // Check cache first
  const cached = await getCachedCandles(symbol, date, interval);
  if (cached && cached.length > 0) return cached;

  // Fetch from our proxy
  const params = new URLSearchParams({ symbol, date, interval });
  const res = await fetch(`/api/chart?${params}`);

  if (!res.ok) {
    const payload = await res.json().catch(() => null);
    const message = typeof payload?.error === 'string' ? payload.error : `Chart data fetch failed: ${res.status}`;
    throw new Error(message);
  }

  const data = await res.json();
  if (data.unavailable) throw new ChartHistoryUnavailableError(data.error);
  const candles: OHLCCandle[] = data.candles || [];

  // Cache for future use
  if (candles.length > 0) {
    await setCachedCandles(symbol, date, interval, candles);
  }

  return candles;
}
