import { describe, expect, it } from 'vitest';
import { chartDates, etDateKey, mergeCandles, resampleCandles } from './multi-day';
import { etWallClockToEpochSeconds } from './execution-time';

const at = (date: string, time: string) => etWallClockToEpochSeconds(date, time)!;
const bar = (time: number, price: number, volume = 10) => ({ time, open: price, high: price + 1, low: price - 1, close: price, volume });

describe('chartDates', () => {
  it('fills weekdays between fills and skips empty weekends', () => {
    // Thu 2026-12-10 → Tue 2026-12-15
    expect(chartDates(['20261215', '20261210', '20261210'])).toEqual(['20261210', '20261211', '20261214', '20261215']);
  });

  it('keeps a weekend date that has a fill', () => {
    expect(chartDates(['20261211', '20261213'])).toEqual(['20261211', '20261213']);
  });

  it('refuses spans too long to fetch day by day', () => {
    expect(chartDates(['20261101', '20261220'])).toBeNull();
  });
});

describe('resampleCandles', () => {
  it('rolls 5m bars into hourly OHLCV', () => {
    const start = at('20261210', '10:00:00');
    const bars = [bar(start, 100), bar(start + 300, 105), bar(start + 600, 95), bar(start + 3600, 110)];
    expect(resampleCandles(bars, '1h')).toEqual([
      { time: start, open: 100, high: 106, low: 94, close: 95, volume: 30 },
      { time: start + 3600, open: 110, high: 111, low: 109, close: 110, volume: 10 },
    ]);
  });

  it('opens daily bars at New York midnight, including evening-session bars', () => {
    const bars = [bar(at('20261210', '09:30:00'), 100), bar(at('20261210', '20:30:00'), 101), bar(at('20261211', '04:00:00'), 102)];
    const daily = resampleCandles(bars, '1D');
    expect(daily.map((c) => etDateKey(c.time))).toEqual(['20261210', '20261211']);
    expect(daily[0].time).toBe(at('20261210', '00:00:00'));
    expect(daily[0].close).toBe(101);
  });
});

describe('mergeCandles', () => {
  it('sorts and drops duplicate bars returned by adjacent days', () => {
    expect(mergeCandles([[bar(2, 1), bar(3, 1)], [bar(1, 1), bar(2, 9)]]).map((c) => [c.time, c.open])).toEqual([[1, 1], [2, 1], [3, 1]]);
  });
});
