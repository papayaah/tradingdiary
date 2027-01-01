import { describe, expect, it } from 'vitest';
import { layoutFillSlots } from './fill-slots';

const bar = (time: number) => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 0 });

describe('layoutFillSlots', () => {
  it('keeps fills on their candle and gives fills in feed gaps an empty column', () => {
    const candles = [bar(0), bar(900), bar(10_000), bar(10_900)];
    const { slots, slotOf } = layoutFillSlots(candles, [100, 1000, 5000, 6000, 10_950, 20_000, null]);
    expect(slots.map((s) => (s.candle ? `c${s.time}` : `gap${s.time}`))).toEqual([
      'c0', 'c900', 'gap5000', 'c10000', 'c10900', 'gap20000',
    ]);
    expect(slotOf).toEqual([0, 1, 2, 2, 4, 5, 0]);
  });

  it('puts fills before the first candle in a leading column', () => {
    const { slots, slotOf } = layoutFillSlots([bar(1000), bar(1060)], [10]);
    expect(slots.map((s) => s.candle === null)).toEqual([true, false, false]);
    expect(slotOf).toEqual([0]);
  });
});
