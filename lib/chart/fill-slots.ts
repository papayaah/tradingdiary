import type { OHLCCandle } from './types';

export type ChartSlot = { time: number; candle: OHLCCandle } | { time: number; candle: null };

// Fills outside every bar (e.g. overnight hours the feed skips) get their own empty column.
export function layoutFillSlots(candles: readonly OHLCCandle[], epochs: readonly (number | null)[]) {
  let interval = Infinity;
  for (let i = 1; i < candles.length; i++) {
    const diff = candles[i].time - candles[i - 1].time;
    if (diff > 0 && diff < interval) interval = diff;
  }
  const gapStart = new Map<number, number>();
  const placement = epochs.map((epoch): { gap: boolean; index: number } => {
    if (epoch == null) return { gap: false, index: 0 };
    let owner = -1;
    for (let i = 0; i < candles.length && candles[i].time <= epoch; i++) owner = i;
    if (owner >= 0 && epoch < candles[owner].time + interval) return { gap: false, index: owner };
    gapStart.set(owner, Math.min(gapStart.get(owner) ?? Infinity, epoch));
    return { gap: true, index: owner };
  });
  const slots: ChartSlot[] = [];
  const candleSlot: number[] = [];
  const gapSlot = new Map<number, number>();
  const pushGap = (after: number) => {
    const time = gapStart.get(after);
    if (time === undefined) return;
    gapSlot.set(after, slots.length);
    slots.push({ time, candle: null });
  };
  pushGap(-1);
  candles.forEach((candle, i) => {
    candleSlot.push(slots.length);
    slots.push({ time: candle.time, candle });
    pushGap(i);
  });
  const slotOf = placement.map((p) => (p.gap ? gapSlot.get(p.index)! : candleSlot[p.index]));
  return { slots, slotOf };
}
