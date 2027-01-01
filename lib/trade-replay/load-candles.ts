import { fetchCandles } from '../chart/fetch';
import type { OHLCCandle } from '../chart/types';
import { replayCandleDates, replayIntervalMinutes, toReplayCandles } from './candles';
import type { Replay } from './model';

export async function withReplayCandles(replay: Replay): Promise<Replay> {
  const { points, symbol } = replay;
  const span = points[points.length - 1].timestamp - points[0].timestamp;
  const dates = replayCandleDates(replay);
  if (!span || !dates.length) return replay;
  const minutes = replayIntervalMinutes(span);
  const byDate = await Promise.all(
    dates.map(async (date) => {
      const candles = await fetchCandles(replay.chartSymbol ?? symbol, date, minutes + 'm').catch((): OHLCCandle[] => []);
      return [date, candles] as const;
    }),
  );
  const bars = toReplayCandles(byDate, replay, minutes);
  return bars.length ? { ...replay, candles: { minutes, bars } } : replay;
}
