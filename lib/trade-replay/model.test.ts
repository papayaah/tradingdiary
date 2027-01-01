import { aggregateByDay } from '../trading/aggregator';
import { replayTiming } from './timing';
import { describe, expect, it } from 'vitest';
import type { TransactionRecord } from '../db/schema';
import { splitIntoTradeGroups } from '../trading/trade-groups';
import { buildReplay } from './model';

function fill(
  id: number,
  qty: number,
  price: number,
  extra: Partial<TransactionRecord> = {},
): TransactionRecord {
  return {
    tradeId: String(id),
    symbol: 'NVDA',
    accountId: 'a',
    orderType: 'MKT',
    companyName: '',
    date: '20261214',
    time: '10:00:00',
    currency: 'USD',
    exchanges: '',
    multiplier: 1,
    side: qty > 0 ? 'BUYTOOPEN' : 'SELLTOCLOSE',
    quantity: Math.abs(qty),
    commission: -1,
    totalValue: 0,
    feeMultiplier: 1,
    price,
    ...extra,
  };
}

describe('execution replay', () => {
  it('keeps chronological order, weights partial fills and reconciles broker net once', () => {
    const fills = [
      fill(1, 3, 10, { brokerOrderId: 'A' }),
      fill(2, 1, 14, { brokerOrderId: 'A' }),
      fill(3, -2, 15, { realizedPnL: 6 }),
      fill(4, -2, 16, { date: '20261215', realizedPnL: 8 }),
    ];
    const { points } = buildReplay(splitIntoTradeGroups(fills.reverse()));
    expect(points).toHaveLength(3);
    expect(points[0]).toMatchObject({ quantity: 4, average: 11, price: 11, count: 2, zone: 'EST' });
    // FIFO leaves one share at 10 and one at 14. The broker's 6 net
    // already includes matched fees, with 1 + 1/3 still on open lots.
    expect(points[1]).toMatchObject({ position: 2, average: 12, unrealized: 6 });
    expect(points[1].realized).toBeCloseTo(6 - 4 / 3);
    expect(points[1].net).toBeCloseTo(12 - 4 / 3);
    expect(points[2]).toMatchObject({ position: 0, average: 0, net: 14, date: '2026-12-15' });
  });

  it.each([5, 100])('marks short contracts at multiplier %i and charges fees', (multiplier) => {
    const fills = [
      fill(1, -2, 21, { multiplier }),
      fill(2, 1, 20, { multiplier, brokerOrderId: 'B' }),
      fill(3, 1, 19, { multiplier, brokerOrderId: 'C' }),
    ];
    const { points } = buildReplay(splitIntoTradeGroups(fills));
    expect(points[1]).toMatchObject({
      position: -1,
      average: 21,
      unrealized: multiplier,
      net: 2 * multiplier - 2,
    });
    expect(points[2].net).toBe(3 * multiplier - 3);
  });

  it('includes all linked round trips but rejects an unfinished position', () => {
    const groups = splitIntoTradeGroups([fill(1, 1, 10), fill(2, -1, 15), fill(3, 1, 16), fill(4, -1, 20)]);
    expect(buildReplay(groups).points.at(-1)?.net).toBe(5);
    expect(() => buildReplay(splitIntoTradeGroups([fill(1, 1, 10)]))).toThrow();
  });
});

it('scales with execution events and compresses same-second bursts', () => {
  const short = buildReplay(
    splitIntoTradeGroups([fill(1, 2, 10), fill(2, 3, 10), fill(3, -5, 11, { time: '10:04:00' })]),
  );
  expect(replayTiming(short)).toMatchObject({ preview: 3, exportSeconds: 5, events: 2 });
  const longer = buildReplay(
    splitIntoTradeGroups([
      fill(1, 2, 10),
      fill(2, 3, 10, { time: '10:02:00' }),
      fill(3, -5, 11, { time: '10:04:00' }),
    ]),
  );
  expect(replayTiming(longer).preview).toBeGreaterThan(3);
});

it('collapses a routed market order without broker order ids into one execution', () => {
  const { points } = buildReplay(
    splitIntoTradeGroups([
      fill(1, 600, 88.8, { time: '11:30:00' }),
      fill(2, -150, 88.575, { time: '11:38:39' }),
      fill(3, -371, 88.57, { time: '11:38:39' }),
      fill(4, -79, 88.56, { time: '11:38:40' }),
    ]),
  );
  expect(points).toHaveLength(2);
  expect(points[1]).toMatchObject({ quantity: 600, count: 3, position: 0 });
  expect(points[1].price).toBeCloseTo((150 * 88.575 + 371 * 88.57 + 79 * 88.56) / 600, 6);
});

describe('shared execution ledger', () => {
  it('attributes broker net once on a reversal and allocates both sides of the commission', () => {
    const rows = [
      fill(1, 10, 100),
      fill(2, -30, 110, { commission: -3, realizedPnL: 98 }),
      fill(3, 20, 108, { side: 'BUYTOCLOSE', realizedPnL: 37 }),
    ];
    const groups = splitIntoTradeGroups(rows);
    expect(groups.map((g) => g.nativeNetPnL)).toEqual([98, 37]);
    expect(groups.map((g) => g.nativeTotalCommissions)).toEqual([-2, -3]);
    expect(buildReplay(groups).points.at(-1)?.net).toBe(135);
    expect(aggregateByDay(rows)[0].trades[0]).toMatchObject({
      executions: 3,
      volume: 60,
      netPnL: 135,
      netQuantity: 0,
    });
  });

  it('retains reported net for a missing entry without inventing a replay or short', () => {
    const rows = [fill(1, -440, 40, { realizedPnL: 12 }), fill(2, 5, 41), fill(3, -5, 43)];
    const [unmatched, actual] = splitIntoTradeGroups(rows);
    expect(unmatched.missingEntry).toBe(true);
    expect(() => buildReplay([unmatched])).toThrow();
    expect(buildReplay([actual]).points.at(-1)?.net).toBe(8);
    expect(aggregateByDay(rows)[0].trades[0]).toMatchObject({ netPnL: 20, netQuantity: 0 });
  });

  it('keeps accounts separate and reconciles a partial exit across broker days', () => {
    const rows = [
      fill(1, 2, 100, { brokerOrderId: 'A' }),
      fill(2, 1, 130, { brokerOrderId: 'B' }),
      fill(3, -2, 110, { realizedPnL: 18, brokerOrderId: 'C' }),
      fill(4, -1, 135, { tradeDate: '20261215', brokerOrderId: 'D' }),
      fill(5, -1, 100, { accountId: 'b', side: 'SELLTOOPEN' }),
    ];
    const days = aggregateByDay(rows);
    expect(days[1].trades).toHaveLength(2);
    expect(days[1].trades.find((t) => t.netQuantity === 1)).toMatchObject({ netPnL: 18, openAvgCost: 130 });
    expect(days[0].trades[0].netPnL).toBe(3);
    const group = splitIntoTradeGroups(rows).find((g) => g.accountId === 'a')!;
    const replay = buildReplay([group]);
    expect(replay.points[2].average).toBe(130);
    expect(replay.points.at(-1)?.net).toBe(21);
  });
});
