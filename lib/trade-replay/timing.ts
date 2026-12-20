import type { Replay } from './model';

// A burst of partial fills at the same instant should cost about as much
// screen time as one order. Long gaps between sessions add no waiting time.
export function replayTiming({ points }: Replay) {
  let events = 1;
  const eventIndex = [0];
  for (let i = 1; i < points.length; i++) {
    const previous = points[i - 1];
    if (points[i].timestamp !== previous.timestamp || points[i].buy !== previous.buy) events++;
    eventIndex.push(events - 1);
  }
  const motion = Math.min(22, Math.round(2 + 2 * Math.log2(Math.max(1, events - 1))));
  return { eventIndex, events, motion, preview: motion + 1, exportSeconds: motion + 3 };
}
