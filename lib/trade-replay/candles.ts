import type { OHLCCandle } from '../chart/types';
import { getETOffsetSeconds } from '../chart/execution-time';
import type { Replay, ReplayCandle } from './model';

const INTERVAL_MINUTES = [1, 2, 5, 10, 15, 30, 60];
const TARGET_BARS = 60;
const MAX_DAYS = 14;
const DAY_MS = 86_400_000;

export function replayIntervalMinutes(spanMs: number): number {
  return (
    INTERVAL_MINUTES.find((minutes) => spanMs / (minutes * 60_000) <= TARGET_BARS) ??
    INTERVAL_MINUTES[INTERVAL_MINUTES.length - 1]
  );
}

export function replayCandleDates({ points }: Replay): string[] {
  const start = Date.parse(points[0].date + 'T00:00:00Z');
  const end = Date.parse(points[points.length - 1].date + 'T00:00:00Z');
  const days = Math.round((end - start) / DAY_MS) + 1;
  if (!(days > 0 && days <= MAX_DAYS)) return [];
  return Array.from({ length: days }, (_, i) =>
    new Date(start + i * DAY_MS).toISOString().slice(0, 10).replaceAll('-', ''),
  );
}

// Replay timestamps are ET wall clock encoded as UTC, so shift real epochs onto that axis.
export function toReplayCandles(
  byDate: ReadonlyArray<readonly [string, OHLCCandle[]]>,
  { points }: Replay,
  minutes: number,
): ReplayCandle[] {
  const width = minutes * 60_000;
  const start = points[0].timestamp;
  const end = points[points.length - 1].timestamp;
  const bars = new Map<number, ReplayCandle>();
  for (const [date, candles] of byDate) {
    const offset = getETOffsetSeconds(date);
    for (const { time, open, high, low, close } of candles) {
      const timestamp = (time + offset) * 1000;
      if (timestamp + width <= start || timestamp > end) continue;
      if (![timestamp, open, high, low, close].every(Number.isFinite)) continue;
      bars.set(timestamp, { timestamp, open, high, low, close });
    }
  }
  return [...bars.values()].sort((a, b) => a.timestamp - b.timestamp);
}
