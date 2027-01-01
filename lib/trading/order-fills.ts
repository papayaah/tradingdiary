import type { TransactionRecord } from '../db/schema';
import { etWallClockToEpochSeconds } from '../chart/execution-time';
import { compareExecutionOrder } from './execution-order';

// Without a broker order id, same-side fills this close together are treated as one routed order.
const BURST_SECONDS = 2;

export interface FillKey {
  buy: boolean;
  brokerOrderId?: string;
  seconds: number | null;
}

export function sameRoutedOrder(previous: FillKey, next: FillKey): boolean {
  if (previous.buy !== next.buy) return false;
  if (previous.brokerOrderId && next.brokerOrderId) return previous.brokerOrderId === next.brokerOrderId;
  return (
    previous.seconds != null &&
    next.seconds != null &&
    next.seconds >= previous.seconds &&
    next.seconds - previous.seconds <= BURST_SECONDS
  );
}

export interface OrderFill {
  id: string;
  fills: TransactionRecord[];
  buy: boolean;
  quantity: number;
  price: number;
  epoch: number | null;
}

export interface OrderLink {
  from: number;
  to: number;
  quantity: number;
}

// Pairs each closing order with the opening orders it closed, FIFO like the P&L.
export function fifoLinks(orders: readonly OrderFill[]): OrderLink[] {
  const lots: { order: number; quantity: number }[] = [];
  const links: OrderLink[] = [];
  let direction = 0;
  orders.forEach((order, index) => {
    const side = order.buy ? 1 : -1;
    let remaining = order.quantity;
    while (remaining > 1e-9 && lots.length && direction === -side) {
      const lot = lots[0];
      const quantity = Math.min(lot.quantity, remaining);
      links.push({ from: lot.order, to: index, quantity });
      lot.quantity -= quantity;
      remaining -= quantity;
      if (lot.quantity <= 1e-9) lots.shift();
    }
    if (!lots.length) direction = 0;
    if (remaining > 1e-9) {
      lots.push({ order: index, quantity: remaining });
      direction = side;
    }
  });
  return links;
}

export function groupOrderFills(transactions: readonly TransactionRecord[]): OrderFill[] {
  const sorted = [...transactions].sort((a, b) => compareExecutionOrder(a, b, a.tradeId, b.tradeId));
  const orders: OrderFill[] = [];
  let previous: FillKey | null = null;
  for (const t of sorted) {
    const epoch = etWallClockToEpochSeconds(t.date, t.time);
    const key: FillKey = { buy: t.side.startsWith('BUY'), brokerOrderId: t.brokerOrderId, seconds: epoch };
    const quantity = Math.abs(t.quantity);
    const order = orders[orders.length - 1];
    if (order && previous && sameRoutedOrder(previous, key)) {
      const total = order.quantity + quantity;
      order.price = total ? (order.price * order.quantity + t.price * quantity) / total : t.price;
      order.quantity = total;
      order.fills.push(t);
    } else {
      orders.push({ id: t.tradeId, fills: [t], buy: key.buy, quantity, price: t.price, epoch });
    }
    previous = key;
  }
  return orders;
}
