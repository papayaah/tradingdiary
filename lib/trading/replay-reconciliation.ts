import type { AggregatedTrade } from './aggregator';
import type { TradeGroup } from './trade-groups';
import { tradingDayKey } from './trading-day';

type JournalRow = Pick<AggregatedTrade, 'transactionIds' | 'executions' | 'nativeNetPnL' |
  'netPnL' | 'isOpen' | 'date' | 'symbol' | 'currency'>;

// Compare complete broker-day coverage only. A subset or an overnight trade
// legitimately has a different P&L from the symbol's daily journal row.
export function checkDayReplay(row: JournalRow, groups: TradeGroup[]) {
  if (!groups.length) return 'not-comparable';
  const quantities = new Map<string, number>();
  let native = 0, account = 0;
  for (const group of groups) {
    if (group.isOpen) return 'not-comparable';
    if (group.symbol !== row.symbol || (row.currency && group.currency !== row.currency)) return 'coverage';
    for (const { transaction, quantity } of group.legs) {
      if (tradingDayKey(transaction) !== row.date) return 'not-comparable';
      const id = transaction.tradeId;
      quantities.set(id, (quantities.get(id) ?? 0) + quantity);
    }
    native += group.nativeNetPnL;
    account += group.netPnL;
  }
  if (quantities.size !== row.executions || row.transactionIds?.some(id => !quantities.has(id)) ||
      groups.some(g => g.legs.some(({ transaction: t }) =>
        Math.abs(quantities.get(t.tradeId)! - Math.abs(t.quantity)) > 1e-9))) return 'coverage';
  if (row.isOpen) return 'position';
  if (Math.abs(account - row.netPnL) > 0.005 ||
      (row.nativeNetPnL != null && Math.abs(native - row.nativeNetPnL) > 0.005)) return 'pnl';
  return 'matched';
}
