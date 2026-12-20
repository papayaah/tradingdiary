import { timeToSeconds } from './execution-order';
import type { TransactionRecord } from '../db/schema';
import { tradingDayKey } from './trading-day';
import { fxRate } from './pnl';
import { splitIntoTradeGroups, sumLegs, type TradeLeg } from './trade-groups';

export interface AggregatedTrade {
  /** Stable flat-to-flat trade-group key (present when built by
   * aggregateTradeGroupsByDay); unique per round trip within a day+symbol. */
  groupKey?: string;
  symbol: string;
  companyName: string;
  date: string;
  firstTradeTime: string;
  currency?: string;
  accountCurrency?: string;
  nativeGrossPnL?: number;
  nativeTotalCommissions?: number;
  nativeNetPnL?: number;
  nativeUnrealizedPnL?: number;
  fxRateToAccount?: number;
  fxRateDate?: string;
  volume: number;
  executions: number;
  grossPnL: number;
  totalCommissions: number;
  netPnL: number;
  side: 'LONG' | 'SHORT';
  isOpen: boolean;
  netQuantity: number;
  openAvgCost: number;
  unrealizedPnL?: number;
  /** Contract multiplier (from the first execution). Promoted onto the trade so
   * unrealized-P&L pricing works on the compact read model without raw fills. */
  multiplier?: number;
  /** Minutes between the first and last fill (0 for single-fill trades).
   * Promoted so hold-time stats work without loading raw fills. */
  holdMinutes?: number;
  /** Ids of the executions composing this trade. The compact read model stores
   * these instead of the full records; expand-time consumers hydrate them via
   * loadTransactionsByIds. */
  transactionIds?: string[];
  /** Raw executions. Present when built in-session; omitted in the persisted
   * compact model (hydrate lazily from transactionIds when needed). */
  transactions?: TransactionRecord[];
}

export interface DailySummary {
  date: string;
  formattedDate: string;
  trades: AggregatedTrade[];
  totalTrades: number;
  totalVolume: number;
  winCount: number;
  lossCount: number;
  winRate: number;
  totalCommissions: number;
  grossPnL: number;
  netPnL: number;
  totalPnL: number;
}

function formatTradeDate(dateStr: string): string {
  if (!dateStr || dateStr.length < 8) return dateStr;
  const year = parseInt(dateStr.substring(0, 4));
  const month = parseInt(dateStr.substring(4, 6)) - 1;
  const day = parseInt(dateStr.substring(6, 8));
  if (isNaN(year) || isNaN(month) || isNaN(day)) return dateStr;
  const date = new Date(year, month, day);
  return date.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

/** Minutes spanned by a trade's fills (0 for single-fill trades). */
function holdMinutesOf(txns: TransactionRecord[]): number {
  if (txns.length < 2) return 0;
  const times = txns.map((t) => timeToSeconds(t.time));
  return Math.max(0, (Math.max(...times) - Math.min(...times)) / 60);
}

/**
 * Direction of a single day's trading in one symbol. Prefer the day's first
 * opening fill (buy-to-open → long, sell-to-open → short). If the day only closes
 * a position carried in from a prior day, infer from the first close instead
 * (sell-to-close closes a long, buy-to-close closes a short).
 */
function deriveDaySide(txns: TransactionRecord[]): 'LONG' | 'SHORT' {
  const firstOpen = txns.find((t) => t.side === 'BUYTOOPEN' || t.side === 'SELLTOOPEN');
  if (firstOpen) return firstOpen.side === 'SELLTOOPEN' ? 'SHORT' : 'LONG';
  const firstClose = txns.find((t) => t.side === 'SELLTOCLOSE' || t.side === 'BUYTOCLOSE');
  if (firstClose) return firstClose.side === 'SELLTOCLOSE' ? 'LONG' : 'SHORT';
  return 'LONG';
}

export function aggregateByDay(
  transactions: TransactionRecord[]
): DailySummary[] {
  // Split once per account/instrument. Realized amounts belong to the
  // closing leg's broker day, even when the position opened days earlier.
  const buckets = new Map<string, TradeLeg[]>();
  for (const group of splitIntoTradeGroups(transactions)) {
    for (const leg of group.legs) {
      const key = JSON.stringify([group.accountId, group.symbol, tradingDayKey(leg.transaction)]);
      const bucket = buckets.get(key);
      if (bucket) bucket.push(leg);
      else buckets.set(key, [leg]);
    }
  }
  const byDate = new Map<string, AggregatedTrade[]>();
  for (const legs of buckets.values()) {
    // A reversal contributes two legs but remains one execution in the journal.
    const fills = [...new Set(legs.map(leg => leg.transaction))];
    const first = fills[0];
    const last = legs[legs.length - 1];
    const mark = fills.findLast(t => t.unrealizedPnL != null);
    const date = tradingDayKey(first);
    const volume = fills.reduce((s, t) => s + Math.abs(t.quantity), 0);
    const representativeFx = [...fills]
      .reverse()
      .find((transaction) => transaction.fxRateToAccount != null);

    const trade: AggregatedTrade = {
      symbol: first.symbol,
      companyName: first.companyName,
      date,
      firstTradeTime: fills[0].time,
      currency: fills[0]?.currency || 'USD',
      accountCurrency: representativeFx?.fxAccountCurrency ?? fills[0]?.currency ?? 'USD',
      ...sumLegs(legs),
      nativeUnrealizedPnL: mark?.unrealizedPnL,
      fxRateToAccount: representativeFx?.fxRateToAccount,
      fxRateDate: representativeFx?.fxRateDate,
      volume,
      executions: fills.length,
      unrealizedPnL: mark ? mark.unrealizedPnL! * fxRate(mark) : undefined,
      side: deriveDaySide(fills),
      isOpen: last.position !== 0,
      netQuantity: last.position,
      openAvgCost: last.average,
      multiplier: fills[0]?.multiplier ?? 1,
      holdMinutes: holdMinutesOf(fills),
      transactionIds: fills.map((t) => t.tradeId),
      transactions: fills,
    };

    const existing = byDate.get(date);
    if (existing) {
      existing.push(trade);
    } else {
      byDate.set(date, [trade]);
    }
  }

  return buildDailySummaries(byDate);
}

/**
 * Rebuild day summaries from a flat list of (possibly compact) trades — used to
 * recompute day headers/stats for a filtered subset (e.g. the tag filter)
 * without touching raw transactions. Reads only scalar trade fields.
 */
export function buildSummariesFromTrades(trades: AggregatedTrade[]): DailySummary[] {
  const byDate = new Map<string, AggregatedTrade[]>();
  for (const trade of trades) {
    const arr = byDate.get(trade.date);
    if (arr) arr.push(trade);
    else byDate.set(trade.date, [trade]);
  }
  return buildDailySummaries(byDate);
}

/**
 * Build day summaries from trades already grouped by day. Trades within a day are
 * ordered by entry time (the per-day timeline); days are ordered newest first.
 */
function buildDailySummaries(byDate: Map<string, AggregatedTrade[]>): DailySummary[] {
  const summaries: DailySummary[] = [];

  for (const [date, trades] of byDate) {
    const sorted = trades.sort(
      (a, b) => timeToSeconds(a.firstTradeTime) - timeToSeconds(b.firstTradeTime)
    );

    // Include all trades with realized OR unrealized P&L
    const tradesWithPnL = sorted.filter(
      (t) => !t.isOpen || Math.abs(t.grossPnL) > 0.01 || (t.unrealizedPnL != null && Math.abs(t.unrealizedPnL) > 0.01)
    );
    const winCount = tradesWithPnL.filter((t) => (t.netPnL + (t.unrealizedPnL || 0)) > 0).length;
    const lossCount = tradesWithPnL.filter((t) => (t.netPnL + (t.unrealizedPnL || 0)) < 0).length;

    const netPnL = sorted.reduce((sum, t) => sum + t.netPnL, 0);
    const totalUnrealized = sorted.reduce((sum, t) => sum + (t.unrealizedPnL || 0), 0);

    summaries.push({
      date,
      formattedDate: formatTradeDate(date),
      trades: sorted,
      totalTrades: sorted.length,
      totalVolume: sorted.reduce((sum, t) => sum + t.volume, 0),
      winCount,
      lossCount,
      winRate: tradesWithPnL.length > 0 ? (winCount / tradesWithPnL.length) * 100 : 0,
      totalCommissions: sorted.reduce((sum, t) => sum + t.totalCommissions, 0),
      grossPnL: sorted.reduce((sum, t) => sum + t.grossPnL, 0),
      netPnL,
      totalPnL: netPnL + totalUnrealized,
    });
  }

  return summaries.sort((a, b) => b.date.localeCompare(a.date));
}

/**
 * Flat-to-flat day aggregation: each round trip is its own trade (see
 * docs/specs/flat-to-flat-trade-identity.md). Same-symbol round trips on one day
 * become separate rows ordered by entry time — the per-day trade timeline.
 */
export function aggregateTradeGroupsByDay(
  transactions: TransactionRecord[],
): DailySummary[] {
  const groups = splitIntoTradeGroups(transactions);
  const byDate = new Map<string, AggregatedTrade[]>();

  for (const g of groups) {
    // De-duplicate executions shared across a reversal's two legs.
    const seen = new Set<string>();
    const txns: TransactionRecord[] = [];
    for (const leg of g.legs) {
      if (seen.has(leg.transaction.tradeId)) continue;
      seen.add(leg.transaction.tradeId);
      txns.push(leg.transaction);
    }

    const trade: AggregatedTrade = {
      groupKey: g.key,
      symbol: g.symbol,
      companyName: g.companyName,
      date: g.tradingDay,
      firstTradeTime: g.openedTime,
      currency: g.currency,
      accountCurrency: g.accountCurrency,
      nativeGrossPnL: g.nativeGrossPnL,
      nativeTotalCommissions: g.nativeTotalCommissions,
      nativeNetPnL: g.nativeNetPnL,
      fxRateToAccount: g.fxRateToAccount,
      fxRateDate: g.fxRateDate,
      volume: g.volume,
      executions: g.executions,
      grossPnL: g.grossPnL,
      totalCommissions: g.totalCommissions,
      netPnL: g.netPnL,
      side: g.side,
      isOpen: g.isOpen,
      netQuantity: g.netQuantity,
      openAvgCost: g.openAvgCost,
      multiplier: txns[0]?.multiplier ?? 1,
      holdMinutes: holdMinutesOf(txns),
      transactionIds: txns.map((t) => t.tradeId),
      transactions: txns,
    };

    const arr = byDate.get(g.tradingDay);
    if (arr) arr.push(trade);
    else byDate.set(g.tradingDay, [trade]);
  }

  return buildDailySummaries(byDate);
}

/**
 * Apply market prices to compute unrealized P&L for open positions.
 * Uses historical closing prices so each day shows unrealized based on
 * that day's actual closing price.
 *
 * @param prices - Map of symbol → date → closing price
 *   e.g. { "U": { "20260224": 24.5, "20260225": 25.1 } }
 *   For the latest date, uses current market price if historical isn't available.
 * Mutates the trades in-place.
 */
export function applyMarketPrices(
  summaries: DailySummary[],
  prices: Record<string, Record<string, number>>
): void {
  for (const day of summaries) {
    for (const trade of day.trades) {
      if (!trade.isOpen) continue;
      const symbolPrices = prices[trade.symbol];
      if (!symbolPrices) continue;

      // Find the best price for this date:
      // 1. Exact date match
      // 2. Nearest earlier date (market was closed, use last close)
      let marketPrice: number | null = null;
      if (symbolPrices[day.date] != null) {
        marketPrice = symbolPrices[day.date];
      } else {
        // Find the closest earlier date with a price
        const availableDates = Object.keys(symbolPrices).sort();
        for (let i = availableDates.length - 1; i >= 0; i--) {
          if (availableDates[i] <= day.date) {
            marketPrice = symbolPrices[availableDates[i]];
            break;
          }
        }
      }

      if (marketPrice == null) continue;

      const multiplier = trade.multiplier ?? trade.transactions?.[0]?.multiplier ?? 1;

      const nativeUnrealized = trade.side === 'LONG'
        ? (marketPrice - trade.openAvgCost) * Math.abs(trade.netQuantity) * multiplier
        : (trade.openAvgCost - marketPrice) * Math.abs(trade.netQuantity) * multiplier;
      trade.nativeUnrealizedPnL = nativeUnrealized;
      trade.unrealizedPnL = nativeUnrealized * (trade.fxRateToAccount ?? 1);
    }
  }
}
