import { describe, expect, it } from 'vitest';
import { replayCandleDates, replayIntervalMinutes, toReplayCandles } from './candles';
import type { Replay, ReplayPoint } from './model';

const MIN = 60_000;

function point(date: string, time: string, price: number): ReplayPoint {
  return {
    date,
    time,
    zone: 'EST',
    timestamp: Date.parse(date + 'T' + time + 'Z'),
    buy: true,
    quantity: 1,
    price,
    position: 1,
    average: price,
    realized: 0,
    unrealized: 0,
    net: 0,
    count: 1,
  };
}

function replay(...points: ReplayPoint[]): Replay {
  return { symbol: 'IREN', currency: 'USD', unit: 'shares', points };
}

describe('replay candles', () => {
  it('scales the bar size with the trade duration', () => {
    expect(replayIntervalMinutes(20 * MIN)).toBe(1);
    expect(replayIntervalMinutes(2 * 60 * MIN)).toBe(2);
    expect(replayIntervalMinutes(4 * 60 * MIN)).toBe(5);
    expect(replayIntervalMinutes(8 * 60 * MIN)).toBe(10);
    expect(replayIntervalMinutes(14 * 60 * MIN)).toBe(15);
    expect(replayIntervalMinutes(30 * 60 * MIN)).toBe(30);
    expect(replayIntervalMinutes(10 * 24 * 60 * MIN)).toBe(60);
  });

  it('fetches every calendar date the trade spans, and skips very long campaigns', () => {
    const overnight = replay(point('2026-12-23', '21:00:00', 1), point('2026-12-24', '09:00:00', 1));
    expect(replayCandleDates(overnight)).toEqual(['20261223', '20261224']);
    const long = replay(point('2026-11-01', '10:00:00', 1), point('2026-12-24', '10:00:00', 1));
    expect(replayCandleDates(long)).toEqual([]);
  });

  it('places real-epoch candles on the exchange wall-clock axis within the trade window', () => {
    const trade = replay(point('2026-12-24', '01:42:00', 12.62), point('2026-12-24', '09:54:55', 13.06));
    const epoch = (et: string) => Date.parse('2026-12-24T' + et + 'Z') / 1000 + 5 * 3600;
    const bar = (et: string) => ({ time: epoch(et), open: 1, high: 2, low: 0.5, close: 1.5, volume: 0 });
    const bars = toReplayCandles(
      [['20261224', [bar('01:20:00'), bar('01:40:00'), bar('09:50:00'), bar('10:00:00')]]],
      trade,
      10,
    );
    expect(bars.map((b) => new Date(b.timestamp).toISOString().slice(11, 16))).toEqual(['01:40', '09:50']);
  });
});
