import type { TradeGroup } from '../trading/trade-groups';
import { contractFactor } from '../trading/pnl';
import { exchangeTimeLabel } from '../trading/exchange-time';
import { getInstrumentDetails } from '../trading/instruments';
import { sameRoutedOrder, type FillKey } from '../trading/order-fills';
import { chartSymbol } from '../trading/futures-symbol';

export interface ReplayPoint {
  date: string;
  time: string;
  zone: string;
  timestamp: number;
  buy: boolean;
  quantity: number;
  price: number;
  position: number;
  average: number;
  realized: number;
  unrealized: number;
  net: number;
  count: number;
}

export interface ReplayCandle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface Replay {
  symbol: string;
  chartSymbol?: string;
  currency: string;
  unit: string;
  points: ReplayPoint[];
  candles?: { minutes: number; bars: ReplayCandle[] };
}

// Use exchange wall time for chart spacing. Never convert to the viewer's timezone.
export function buildReplay(groups: TradeGroup[]): Replay {
  const first = groups[0];
  if (
    !first ||
    groups.some(
      (g) =>
        g.isOpen || g.missingEntry ||
        g.symbol !== first.symbol ||
        g.accountId !== first.accountId ||
        g.currency !== first.currency,
    )
  ) {
    throw new Error('Select a completed campaign in one instrument and currency.');
  }
  const points: ReplayPoint[] = [];
  let booked = 0;
  for (const group of groups) {
    let lastFill: FillKey | null = null;
    for (const leg of group.legs) {
      const { transaction: t, quantity, position, average, unrealized } = leg;
      const buy = t.side.startsWith('BUY');
      booked += leg.nativeNet;
      // Include fees already paid on lots still open, without charging them
      // twice when their realized net arrives on the closing leg.
      const realized = booked + leg.pendingFees;
      const date = t.date.replace(/^(....)(..)(..)$/, '$1-$2-$3');
      const timestamp = Date.parse(date + 'T' + t.time + 'Z');
      if (!Number.isFinite(timestamp + realized + unrealized)) throw new Error('Invalid execution data.');
      const point = {
        date,
        time: t.time,
        zone: exchangeTimeLabel(t.date),
        timestamp,
        buy,
        quantity,
        price: t.price,
        position,
        average,
        realized,
        unrealized,
        net: realized + unrealized,
        count: 1,
      };
      // Keep interleaved orders and separate trading dates in execution order.
      const previous = points[points.length - 1];
      const fill: FillKey = { buy, brokerOrderId: t.brokerOrderId, seconds: timestamp / 1000 };
      if (lastFill && sameRoutedOrder(lastFill, fill) && previous.date === date) {
        point.quantity += previous.quantity;
        point.price = (previous.price * previous.quantity + t.price * quantity) / point.quantity;
        point.count += previous.count;
        points.pop();
      }
      points.push(point);
      lastFill = fill;
    }

  }
  const contracts =
    getInstrumentDetails(first.symbol).assetClass === 'future' ||
    contractFactor(first.legs[0].transaction) > 1.00001;
  return {
    symbol: first.symbol,
    chartSymbol: chartSymbol(first.symbol, first.companyName),
    currency: first.currency,
    unit: contracts ? 'contracts' : 'shares',
    points,
  };
}
