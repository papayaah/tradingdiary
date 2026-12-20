import type { TransactionRecord } from '../db/schema';
import { splitIntoTradeGroups, type TradeGroup } from './trade-groups';
import { tradingDayKey } from './trading-day';

export function openingId(group: TradeGroup) {
  return group.legs[0].transaction.tradeId;
}

// Link actual adjacent fills so importing earlier history cannot shift a saved boundary.
export function boundary(left: TradeGroup, right: TradeGroup) {
  return JSON.stringify([left.legs[left.legs.length - 1].transaction.tradeId, openingId(right)]);
}

export function campaigns(history: TransactionRecord[], links: string[]) {
  const linked = new Set(links);
  const result: TradeGroup[][] = [];
  for (const group of splitIntoTradeGroups(history)) {
    const current = result[result.length - 1];
    const previous = current?.[current.length - 1];
    if (previous && previous.accountId === group.accountId && previous.symbol === group.symbol &&
        linked.has(boundary(previous, group))) current.push(group);
    else result.push([group]);
  }
  return result;
}

export function touchesDay(groups: TradeGroup[], day: string) {
  return groups.some(group => group.legs.some(leg => tradingDayKey(leg.transaction) === day));
}

// Reversals can belong to two groups. Export only the selected quantity, and
// restore the original broker row exactly once when the groups are linked.
export function campaignFills(groups: TradeGroup[]) {
  const fills = new Map<string, TransactionRecord>();
  for (const group of groups) {
    for (const { transaction: t, quantity } of group.legs) {
      const fraction = quantity / Math.abs(t.quantity);
      fills.set(t.tradeId, fills.has(t.tradeId) || fraction === 1 ? t : {
        ...t, quantity, totalValue: t.totalValue * fraction, commission: t.commission * fraction,
      });
    }
  }
  return [...fills.values()];
}

// Only replay a day as a standalone sequence when every position starts
// and finishes in that broker session. Never truncate an overnight position.
export function completedDayGroups(options: TradeGroup[][], day: string) {
  const groups = options.flat().filter(group => touchesDay([group], day));
  return groups.every(group => !group.isOpen &&
    group.legs.every(leg => tradingDayKey(leg.transaction) === day)) ? groups : [];
}
