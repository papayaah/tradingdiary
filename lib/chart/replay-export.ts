import type { TransactionRecord } from '@/lib/db/schema';
import type { CandleData } from './patterns';
import { BROKER_SOURCE_TIMEZONE, etWallClockToEpochSeconds } from './execution-time';
import { compareExecutionOrder } from '@/lib/trading/execution-order';

export interface ReplayChartSnapshot {
  symbol: string;
  date: string;
  interval: string;
  candles: CandleData[];
}

/** Export only observed bars; never synthesize prices or missing volume. */
export function buildReplayExport(snapshot: ReplayChartSnapshot, transactions: TransactionRecord[]) {
  const seconds = ({ '1m': 60, '5m': 300, '10m': 600, '15m': 900, '1h': 3600 } as Record<string, number>)[snapshot.interval];
  if (!seconds || !transactions.length || !snapshot.candles.length) throw new Error('Load the trade chart before copying replay data.');
  const candles = [...snapshot.candles].sort((a, b) => a.time - b.time);
  const executions = [...transactions].sort((a, b) => compareExecutionOrder(a, b, a.tradeId, b.tradeId)).map(t => {
    const timestamp = etWallClockToEpochSeconds(t.date, t.time);
    if (timestamp === null) throw new Error('An execution has an invalid timestamp.');
    if (t.symbol !== snapshot.symbol) throw new Error('The chart does not match this trade.');
    return { id: t.tradeId.replace(/^ibkr:[^:]+:/, 'ibkr:'), sourceDate: t.date, sourceTime: t.time, timestamp, side: t.side, quantity: t.quantity, price: t.price, currency: t.currency, commission: t.commission, multiplier: t.multiplier, exchanges: t.exchanges };
  });
  const indices = executions.map(e => candles.findIndex(c => e.timestamp >= c.time && e.timestamp < c.time + seconds));
  const unmatchedExecutionIds = executions.filter((_, i) => indices[i] < 0).map(e => e.id);
  const complete = unmatchedExecutionIds.length === 0;
  const matched = indices.filter(i => i >= 0);
  const first = matched.length ? Math.min(...matched) : 0;
  const last = matched.length ? Math.max(...matched) : candles.length - 1;
  // Incomplete coverage exports the loaded session, with explicit metadata.
  // Do not clamp executions onto unrelated bars or guess a timezone correction.
  const start = complete ? Math.max(0, first - 30) : 0;
  const end = complete ? Math.min(candles.length, last + 11) : candles.length;
  const warning = complete ? null : `${unmatchedExecutionIds.length} of ${executions.length} executions have no matching candle. Export includes the loaded session; check source times/timezone or missing market data before replaying fills.`;
  const selected = candles.slice(start, end);
  const payload = {
    format: 'tradingdiary-replay', version: 1,
    symbol: snapshot.symbol, interval: snapshot.interval,
    timestampUnit: 'unix-seconds', candleTimestamp: 'bar-open', executionSourceTimezone: BROKER_SOURCE_TIMEZONE,
    executionTimezoneBasis: 'Application assumption; original wall-clock sourceDate and sourceTime retained',
    coverage: { complete, unmatchedExecutionIds, warning },
    marketData: { source: 'Trading Diary chart cache/API; upstream provider not recorded', session: 'As loaded in the trade chart, including available extended-hours bars', priceAdjustment: 'Not recorded', volumeUnit: 'Provider native units' },
    replay: 'Reveal candles in timestamp order and overlay executions at their exact timestamps. OHLCV does not specify the intrabar price path. Missing bars are not synthesized; null volume means unavailable.',
    context: { requestedBefore: 30, requestedAfter: 10, includedBefore: complete ? first - start : null, includedAfter: complete ? end - last - 1 : null },
    candleColumns: ['timestamp', 'open', 'high', 'low', 'close', 'volume'],
    candles: selected.map(c => [c.time, c.open, c.high, c.low, c.close, c.volume ?? null]),
    executions,
  };
  const text = JSON.stringify(payload);
  return { text, warning, candleCount: selected.length, bytes: new TextEncoder().encode(text).length };
}
