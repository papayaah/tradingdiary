import type { TransactionRecord } from '../db/schema';
import { tradingDayKey } from './trading-day';
import { compareExecutionOrder, orderSameTimeFills, timeToSeconds } from './execution-order';
import { fxRate, contractFactor, hasReportedRealized } from './pnl';

/**
 * Flat-to-flat trade identity.
 *
 * A trade is one round trip: a position that opens from flat (0) and closes back
 * to flat. Scaling in and out happens *inside* one trade; only crossing zero
 * starts a new trade. See docs/specs/flat-to-flat-trade-identity.md.
 *
 * The journal, campaign audit and replay consume the same per-leg ledger.
 */

/** One execution's contribution to a trade group. A reversal fill contributes a
 * `close` leg to the trade it closes and an `open` leg to the trade it opens, so
 * `quantity` is the portion of the source transaction attributed to this group
 * (its absolute value); the two legs' quantities sum to the full fill. */
export interface TradeLeg {
  transaction: TransactionRecord;
  quantity: number;
  role: 'open' | 'close';
  position: number;
  average: number;
  nativeNet: number;
  accountNet: number;
  nativeFees: number;
  accountFees: number;
  pendingFees: number;
  unrealized: number;
}

export interface TradeGroup {
  /** Deterministic content key for idempotent re-splitting; the persistence
   * layer maps this to a stable UUID. Never used as the durable identity. */
  key: string;
  accountId: string;
  symbol: string;
  companyName: string;
  currency: string;
  accountCurrency: string;
  side: 'LONG' | 'SHORT';
  legs: TradeLeg[];
  /** Raw execution timestamp of the first opening fill (YYYYMMDD / HH:MM:SS). */
  openedDate: string;
  openedTime: string;
  /** Raw execution timestamp of the fill that returned the position to flat;
   * undefined while the trade is still open. */
  closedDate?: string;
  closedTime?: string;
  /** Cutoff-adjusted day the trade is attributed to (its opening day). */
  tradingDay: string;
  entryAvgPrice: number;
  exitAvgPrice: number;
  /** Peak absolute position reached during the trade. */
  maxPosition: number;
  volume: number;
  executions: number;
  // Account-currency P&L.
  grossPnL: number;
  totalCommissions: number;
  netPnL: number;
  // Native (instrument-currency) P&L.
  nativeGrossPnL: number;
  nativeTotalCommissions: number;
  nativeNetPnL: number;
  isOpen: boolean;
  /** Broker supplied a close without enough imported opening quantity. */
  missingEntry: boolean;
  /** Signed remaining position (0 when closed). */
  netQuantity: number;
  /** Native average cost of the remaining open lots (for unrealized P&L). */
  openAvgCost: number;
  fxRateToAccount?: number;
  fxRateDate?: string;
}

/** A FIFO lot open within a single trade group. Carries the account-currency
 * commission alongside the native commission so proportional allocation matches
 * aggregator.ts. */
interface FIFOLot {
  qty: number;
  entryPrice: number;
  multiplier: number;
  commission: number;
  commissionAccount: number;
}

/** Mutable state accumulated while a trade group is open. */
interface GroupBuilder {
  accountId: string;
  symbol: string;
  companyName: string;
  currency: string;
  side: 'LONG' | 'SHORT';
  legs: TradeLeg[];
  openedDate: string;
  openedTime: string;
  tradingDay: string;
  openLots: FIFOLot[];
  openQtyTotal: number; // sum of opening leg quantities (for entry avg)
  openCostTotal: number; // sum of opening qty*price (for entry avg)
  closeQtyTotal: number; // sum of closing leg quantities (for exit avg)
  closeCostTotal: number; // sum of closing qty*price (for exit avg)
  maxPosition: number;
  seq: number;
}

/**
 * Split a transaction stream into flat-to-flat trade groups.
 *
 * Executions are grouped per account+symbol, walked in true execution order
 * (raw date+time). A new group opens when the running position leaves 0 and
 * closes when it returns to 0. A fill that crosses zero (a reversal) is split at
 * the crossing: the portion that reaches flat closes the current group, the
 * remainder opens a new group on the opposite side.
 */
export function splitIntoTradeGroups(transactions: TransactionRecord[]): TradeGroup[] {
  // Group by account+symbol — a round trip is a position in one instrument in
  // one account.
  const byKey = new Map<string, TransactionRecord[]>();
  for (const t of transactions) {
    const key = `${t.accountId}${t.symbol}`;
    const bucket = byKey.get(key);
    if (bucket) bucket.push(t);
    else byKey.set(key, [t]);
  }

  const groups: TradeGroup[] = [];

  for (const [, bucket] of byKey) {
    // Deterministic total order: same-second fills tie-break on the broker
    // transaction id (tradeId) so the position walk — and therefore each group's
    // side — never depends on array/query order. Hashed file-import ids carry
    // no fill order, so same-second ties then follow the open/close tags.
    const entries = orderSameTimeFills(
      bucket.sort((a, b) => compareExecutionOrder(a, b, a.tradeId, b.tradeId)),
    );

    let runningPosition = 0;
    let builder: GroupBuilder | null = null;
    let seqForKey = 0;

    const startGroup = (t: TransactionRecord): GroupBuilder => ({
      accountId: t.accountId,
      symbol: t.symbol,
      companyName: t.companyName,
      currency: t.currency || 'USD',
      side: t.side.startsWith('BUY') ? 'LONG' : 'SHORT',
      legs: [],
      openedDate: t.date,
      openedTime: t.time,
      // Attribute the trade to the broker's official TradeDate (IBKR) when present
      // — the same authority aggregateByDay uses — so overnight/foreign-session
      // fills land on the exchange trading day, not their raw calendar timestamp.
      // A stock filled in IBKR's evening session (e.g. Sun 23:xx, TradeDate Mon)
      // would otherwise bucket onto the raw Sunday date, producing weekend cells
      // and disagreeing with both the journal's day totals and IBKR's own reports.
      // Fall back to the exchange session roll only when no TradeDate is available.
      tradingDay: tradingDayKey(t),
      openLots: [],
      openQtyTotal: 0,
      openCostTotal: 0,
      closeQtyTotal: 0,
      closeCostTotal: 0,
      maxPosition: 0,
      seq: seqForKey++,
    });

    for (const [index, t] of entries.entries()) {
      const isBuy = t.side.startsWith('BUY');
      const dir = isBuy ? 1 : -1;
      const fullQty = Math.abs(t.quantity);
      if (fullQty <= 0) continue;

      // Broker-tagged opens/closes describe which side is held. A stale
      // opposite lot must not absorb a new opening or an unmatched close.
      const reported = hasReportedRealized(t);
      const opening = t.side.endsWith('OPEN');
      const opposite = runningPosition * dir < 0;
      const conflictingSide = opening ? opposite : !opposite;
      const prior = builder?.legs.at(-1)?.transaction;
      const newSession = prior && tradingDayKey(prior) !== tradingDayKey(t);
      if (builder && conflictingSide && (reported || (opening && newSession))) {
        groups.push(finalizeGroup(builder, null, true));
        builder = null;
        runningPosition = 0;
      }
      const rate = fxRate(t);
      if (!opening && !builder && reported) {
        const unmatched = startGroup(t);
        unmatched.side = isBuy ? 'SHORT' : 'LONG';
        unmatched.legs.push({
          transaction: t,
          quantity: fullQty,
          role: 'close',
          position: 0,
          average: 0,
          nativeNet: t.realizedPnL!,
          accountNet: t.realizedPnL! * rate,
          nativeFees: t.commission,
          accountFees: t.commission * rate,
          pendingFees: 0,
          unrealized: 0,
        });
        unmatched.closeQtyTotal = fullQty;
        unmatched.closeCostTotal = fullQty * t.price;
        groups.push(finalizeGroup(unmatched, t, false));
        continue;
      }
      const price = Math.abs(t.price);
      const multiplier = contractFactor(t);
      let remaining = fullQty;

      while (remaining > 1e-9) {
        // Start a fresh group whenever we are flat.
        if (builder === null) {
          builder = startGroup(t);
        }

        const reducing = runningPosition !== 0 && Math.sign(dir) !== Math.sign(runningPosition);
        // How much of this fill applies before the position changes regime
        // (reaches flat). A non-crossing chunk consumes the whole remainder.
        const chunkQty = reducing ? Math.min(remaining, Math.abs(runningPosition)) : remaining;

        // Commission for this chunk, proportional to its share of the fill.
        const chunkFraction = chunkQty / fullQty;
        const chunkCommission = t.commission * chunkFraction;

        let gross = 0,
          nativeFees = 0,
          accountFees = 0;
        if (reducing) {
          nativeFees = chunkCommission;
          accountFees = chunkCommission * rate;
          // Closing leg — match against the group's open lots FIFO.
          let toMatch = chunkQty;
          const isLong = builder.side === 'LONG';
          while (toMatch > 1e-9 && builder.openLots.length > 0) {
            const lot = builder.openLots[0];
            const matched = Math.min(toMatch, lot.qty);
            const matchedGross = isLong
              ? (price - lot.entryPrice) * matched * lot.multiplier
              : (lot.entryPrice - price) * matched * lot.multiplier;
            gross += matchedGross;

            const lotFraction = matched / lot.qty;
            nativeFees += lot.commission * lotFraction;
            accountFees += lot.commissionAccount * lotFraction;
            lot.commission -= lot.commission * lotFraction;
            lot.commissionAccount -= lot.commissionAccount * lotFraction;
            lot.qty -= matched;
            toMatch -= matched;
            if (lot.qty < 1e-9) builder.openLots.shift();
          }
          builder.closeQtyTotal += chunkQty;
          builder.closeCostTotal += chunkQty * price;
        } else {
          // Opening leg (scale-in or initial entry) — push a lot.
          builder.openLots.push({
            qty: chunkQty,
            entryPrice: price,
            multiplier,
            commission: chunkCommission,
            commissionAccount: chunkCommission * rate,
          });
          builder.openQtyTotal += chunkQty;
          builder.openCostTotal += chunkQty * price;
        }

        runningPosition += dir * chunkQty;
        if (Math.abs(runningPosition) < 1e-9) runningPosition = 0;
        // A broker close can arrive without its opening fill in the import
        // window. Attribute its net exactly once, even across a reversal.

        const brokerNet = reducing ? (t.realizedPnL ?? 0) : 0;
        const openCost = builder.openLots.reduce((v, lot) => v + lot.qty * lot.entryPrice, 0);
        builder.legs.push({
          transaction: t,
          quantity: chunkQty,
          role: reducing ? 'close' : 'open',
          position: runningPosition,
          average: runningPosition ? openCost / Math.abs(runningPosition) : 0,
          // The broker reports realized net on the closing portion only.
          nativeNet: reported ? brokerNet : gross + nativeFees,
          accountNet: reported ? brokerNet * rate : gross * rate + accountFees,
          nativeFees,
          accountFees,
          pendingFees: builder.openLots.reduce((v, lot) => v + lot.commission, 0),
          unrealized: builder.openLots.reduce(
            (v, lot) => v + Math.sign(runningPosition) * (price - lot.entryPrice) * lot.qty * lot.multiplier,
            0,
          ),
        });
        builder.maxPosition = Math.max(builder.maxPosition, Math.abs(runningPosition));
        remaining -= chunkQty;
        // A reported close with missing opening lots is still a single
        // close. Retain its entire broker quantity and fees in the audit.
        const next = entries[index + 1];
        const confirmedReversal = next && next.side === (isBuy ? 'SELLTOCLOSE' : 'BUYTOCLOSE');
        if (remaining > 1e-9 && reported && !opening && !confirmedReversal) {
          const leg = builder.legs[builder.legs.length - 1];
          leg.quantity += remaining;
          leg.nativeFees += t.commission - chunkCommission;
          leg.accountFees += (t.commission - chunkCommission) * rate;
          builder.closeQtyTotal += remaining;
          builder.closeCostTotal += remaining * price;
          remaining = 0;
        }

        // Returned to flat → finalize this group; any remainder opens a new one.
        if (Math.abs(runningPosition) < 1e-9) {
          groups.push(finalizeGroup(builder, t, false));
          builder = null;
        }
      }
    }

    // A group still open at the end of the stream (never returned to flat).
    if (builder !== null) {
      groups.push(finalizeGroup(builder, null, true));
      builder = null;
    }
  }

  // Order groups chronologically by their opening execution.
  groups.sort((a, b) => {
    const dateCmp = a.openedDate.localeCompare(b.openedDate);
    if (dateCmp !== 0) return dateCmp;
    return timeToSeconds(a.openedTime) - timeToSeconds(b.openedTime);
  });

  return groups;
}

function finalizeGroup(b: GroupBuilder, closingTx: TransactionRecord | null, isOpen: boolean): TradeGroup {
  const totals = sumLegs(b.legs);
  const last = b.legs[b.legs.length - 1];

  // Representative FX for display — the last leg carrying a provider rate.
  const rep = [...b.legs]
    .reverse()
    .map((l) => l.transaction)
    .find((t) => t.fxRateToAccount != null);

  const volume = b.legs.reduce((s, l) => s + l.quantity, 0);

  return {
    key: `${b.accountId}${b.symbol}${b.openedDate}${b.openedTime}${b.seq}`,
    accountId: b.accountId,
    symbol: b.symbol,
    companyName: b.companyName,
    currency: b.currency,
    accountCurrency: rep?.fxAccountCurrency ?? b.currency,
    side: b.side,
    legs: b.legs,
    openedDate: b.openedDate,
    openedTime: b.openedTime,
    closedDate: isOpen ? undefined : closingTx?.date,
    closedTime: isOpen ? undefined : closingTx?.time,
    tradingDay: b.tradingDay,
    entryAvgPrice: b.openQtyTotal > 1e-9 ? b.openCostTotal / b.openQtyTotal : 0,
    exitAvgPrice: b.closeQtyTotal > 1e-9 ? b.closeCostTotal / b.closeQtyTotal : 0,
    maxPosition: b.maxPosition,
    volume,
    executions: b.legs.length,
    ...totals,
    isOpen,
    missingEntry: b.closeQtyTotal > b.openQtyTotal + 1e-9,
    netQuantity: last.position,
    openAvgCost: last.average,
    fxRateToAccount: rep?.fxRateToAccount,
    fxRateDate: rep?.fxRateDate,
  };
}

export function sumLegs(legs: TradeLeg[]) {
  let netPnL = 0,
    nativeNetPnL = 0,
    totalCommissions = 0,
    nativeTotalCommissions = 0;
  for (const leg of legs) {
    netPnL += leg.accountNet;
    nativeNetPnL += leg.nativeNet;
    totalCommissions += leg.accountFees;
    nativeTotalCommissions += leg.nativeFees;
  }
  return {
    netPnL,
    nativeNetPnL,
    totalCommissions,
    nativeTotalCommissions,
    grossPnL: netPnL - totalCommissions,
    nativeGrossPnL: nativeNetPnL - nativeTotalCommissions,
  };
}
