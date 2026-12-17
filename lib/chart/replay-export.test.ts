import { describe, it, expect } from 'vitest';
import { buildReplayExport } from './replay-export';
import { etWallClockToEpochSeconds } from './execution-time';
import type { TransactionRecord } from '@/lib/db/schema';

const start = etWallClockToEpochSeconds('20261211', '09:00:00')!;
const candles = Array.from({ length: 100 }, (_, i) => ({ time: start + i * 60, open: 10, high: 12, low: 9, close: 11, volume: 123 }));
const fill = { symbol: 'TEST', date: '20261211', time: '09:40:30', tradeId: 'fill1', side: 'BUYTOOPEN', quantity: 1, price: 11, currency: 'USD', commission: 0.1, multiplier: 1 } as TransactionRecord;
const snapshot = { symbol: 'TEST', date: '20261211', interval: '1m', candles };
describe('replay export', () => {
  it('includes the containing candle plus 30 before and 10 after with UTC executions', () => {
    const result = buildReplayExport(snapshot, [fill]);
    const payload = JSON.parse(result.text);
    expect(result.candleCount).toBe(41);
    expect(payload.candles[0][0]).toBe(start + 10 * 60);
    expect(payload.executions[0].timestamp).toBe(start + 40 * 60 + 30);
    expect(payload.candles[30][5]).toBe(123);
    expect(result.bytes).toBe(new TextEncoder().encode(result.text).length);
    expect(payload.executions[0]).not.toHaveProperty('accountId');
  });
  it('reports clipped context and preserves unavailable volume as null', () => {
    const result = buildReplayExport({ ...snapshot, candles: [{ ...candles[40], volume: undefined }] }, [fill]);
    const payload = JSON.parse(result.text);
    expect(payload.context.includedBefore).toBe(0);
    expect(payload.context.includedAfter).toBe(0);
    expect(payload.candles[0][5]).toBeNull();
  });
  it('exports available candles with explicit unmatched fills and original timestamps', () => {
    const result = buildReplayExport(snapshot, [{ ...fill, time: '23:35:00' }]);
    const payload = JSON.parse(result.text);
    expect(result.candleCount).toBe(100);
    expect(payload.coverage.complete).toBe(false);
    expect(payload.coverage.unmatchedExecutionIds).toEqual(['fill1']);
    expect(payload.executions[0].sourceTime).toBe('23:35:00');
    expect(payload.context.includedBefore).toBeNull();
    expect(result.warning).toContain('1 of 1');
  });
});
