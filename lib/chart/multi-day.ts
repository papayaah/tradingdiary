import type { OHLCCandle } from './types';
import { etWallClockToEpochSeconds } from './execution-time';

/** Bar length per chart interval. '1D' bars open at New York midnight. */
export const INTERVAL_SECONDS: Record<string, number> = {
  '1m': 60,
  '5m': 300,
  '10m': 600,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '4h': 14400,
  '1D': 86400,
};

/** Calendar days a multi-day chart may span before it stops fetching per day. */
export const MAX_CHART_DAYS = 31;

const etDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** New York calendar date (YYYYMMDD) of an instant. */
export function etDateKey(epochSeconds: number): string {
  return etDate.format(new Date(epochSeconds * 1000)).replace(/-/g, '');
}

function shiftDate(date: string, days: number): string {
  const d = new Date(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8) + days));
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

/**
 * Raw execution dates to fetch candles for: every weekday from the first to the
 * last fill, plus any weekend date that actually has a fill. Returns null when
 * the span is too long to fetch day by day.
 */
export function chartDates(fillDates: string[]): string[] | null {
  const sorted = [...new Set(fillDates)].filter((d) => /^\d{8}$/.test(d)).sort();
  if (!sorted.length) return [];
  const filled = new Set(sorted);
  const dates: string[] = [];
  for (let d = sorted[0]; d <= sorted[sorted.length - 1]; d = shiftDate(d, 1)) {
    if (dates.length >= MAX_CHART_DAYS) return null;
    const weekday = new Date(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8))).getUTCDay();
    if (filled.has(d) || (weekday !== 0 && weekday !== 6)) dates.push(d);
  }
  return dates;
}

/** Join per-day candle lists, dropping bars two days both returned. */
export function mergeCandles(lists: OHLCCandle[][]): OHLCCandle[] {
  const byTime = new Map<number, OHLCCandle>();
  for (const list of lists) for (const c of list) if (!byTime.has(c.time)) byTime.set(c.time, c);
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

/** Start of the bar that contains an instant. */
export function bucketStart(epochSeconds: number, interval: string): number {
  if (interval === '1D') return etWallClockToEpochSeconds(etDateKey(epochSeconds), '00:00:00')!;
  const size = INTERVAL_SECONDS[interval];
  return Math.floor(epochSeconds / size) * size;
}

/** Combine finer bars into coarser ones. Never invents bars for empty buckets. */
export function resampleCandles(candles: OHLCCandle[], interval: string): OHLCCandle[] {
  if (!INTERVAL_SECONDS[interval]) throw new Error(`Unsupported interval ${interval}`);
  const out: OHLCCandle[] = [];
  for (const c of candles) {
    const time = bucketStart(c.time, interval);
    const last = out[out.length - 1];
    if (last && last.time === time) {
      last.high = Math.max(last.high, c.high);
      last.low = Math.min(last.low, c.low);
      last.close = c.close;
      last.volume += c.volume ?? 0;
    } else {
      out.push({ time, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume ?? 0 });
    }
  }
  return out;
}
