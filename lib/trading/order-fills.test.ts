import { describe, expect, it } from 'vitest';
import type { TransactionRecord } from '../db/schema';
import { fifoLinks, groupOrderFills } from './order-fills';

function fill(id: number, side: TransactionRecord['side'], quantity: number, price: number, time: string, brokerOrderId?: string): TransactionRecord {
  return {
    tradeId: String(id),
    brokerOrderId,
    accountId: 'a',
    symbol: 'SNDK',
    companyName: '',
    exchanges: '',
    side,
    orderType: 'MKT',
    date: '20261224',
    time,
    currency: 'USD',
    quantity,
    multiplier: 1,
    price,
    totalValue: 0,
    commission: 0,
    feeMultiplier: 1,
  };
}

describe('groupOrderFills', () => {
  it('collapses a routed market order into one fill at its average price', () => {
    const orders = groupOrderFills([
      fill(3, 'SELLTOCLOSE', 100, 88.58, '11:38:01', 'X'),
      fill(1, 'BUYTOOPEN', 300, 88.8, '11:36:00', 'B'),
      fill(2, 'SELLTOCLOSE', 200, 88.57, '11:38:00', 'X'),
      fill(4, 'SELLTOCLOSE', 300, 88.57, '11:38:05', 'X'),
    ]);
    expect(orders.map((o) => [o.id, o.buy, o.quantity, o.fills.length])).toEqual([
      ['1', true, 300, 1],
      ['2', false, 600, 3],
    ]);
    expect(orders[1].price).toBeCloseTo(88.5717, 4);
  });

  it('keeps separate orders apart even when they fill in the same second', () => {
    const orders = groupOrderFills([
      fill(1, 'SELLTOCLOSE', 10, 1, '10:00:00', 'A'),
      fill(2, 'SELLTOCLOSE', 10, 1, '10:00:00', 'B'),
    ]);
    expect(orders).toHaveLength(2);
  });

  it('groups same-side bursts within two seconds when there is no order id', () => {
    const orders = groupOrderFills([
      fill(1, 'SELLTOCLOSE', 10, 1, '10:00:00'),
      fill(2, 'SELLTOCLOSE', 10, 1, '10:00:01'),
      fill(3, 'SELLTOCLOSE', 10, 1, '10:00:03'),
      fill(4, 'SELLTOCLOSE', 10, 1, '10:00:09'),
      fill(5, 'BUYTOOPEN', 10, 1, '10:00:10'),
    ]);
    expect(orders.map((o) => o.fills.length)).toEqual([3, 1, 1]);
  });
});

describe('fifoLinks', () => {
  it('links each exit to the entries it closed, first in first out', () => {
    const orders = groupOrderFills([
      fill(1, 'BUYTOOPEN', 6000, 6.65, '09:00:00', 'A'),
      fill(2, 'BUYTOOPEN', 2000, 6.6, '10:00:00', 'B'),
      fill(3, 'SELLTOCLOSE', 7000, 6.7, '11:00:00', 'C'),
      fill(4, 'SELLTOCLOSE', 1000, 6.8, '12:00:00', 'D'),
    ]);
    expect(fifoLinks(orders)).toEqual([
      { from: 0, to: 2, quantity: 6000 },
      { from: 1, to: 2, quantity: 1000 },
      { from: 1, to: 3, quantity: 1000 },
    ]);
  });

  it('opens the remainder on the other side when an order reverses the position', () => {
    const orders = groupOrderFills([
      fill(1, 'BUYTOOPEN', 10, 1, '09:00:00', 'A'),
      fill(2, 'SELLTOOPEN', 30, 1, '10:00:00', 'B'),
      fill(3, 'BUYTOCLOSE', 20, 1, '11:00:00', 'C'),
    ]);
    expect(fifoLinks(orders)).toEqual([
      { from: 0, to: 1, quantity: 10 },
      { from: 1, to: 2, quantity: 20 },
    ]);
  });
});
