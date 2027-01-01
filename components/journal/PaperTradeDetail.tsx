'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import TradeAmounts from './TradeAmounts';
import PaperTradeChart from '@/components/chart/PaperTradeChart';
import CopyReplayData from './CopyReplayData';
import CampaignAudit from './CampaignAudit';
import type { ReplayChartSnapshot } from '@/lib/chart/replay-export';
import { getDB } from '@/lib/db/database';
import { tradingDayKey } from '@/lib/trading/trading-day';
import { compareExecutionOrder } from '@/lib/trading/execution-order';
import { chartSymbol } from '@/lib/trading/futures-symbol';
import { formatCurrency } from '@/lib/currency';
import type { AggregatedTrade } from '@/lib/trading/aggregator';
import type { TransactionRecord } from '@/lib/db/schema';

function fmtTime(time: string): string {
  const [h, m] = time.split(':');
  const hour = Number(h);
  if (!Number.isFinite(hour)) return time;
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${hour12}:${(m ?? '00').padStart(2, '0')} ${hour >= 12 ? 'PM' : 'AM'}`;
}

function fmtDuration(mins?: number): string {
  if (!mins || mins <= 0) return '—';
  const h = Math.floor(mins / 60);
  const m = Math.round(mins % 60);
  return h ? `${h}h ${m}m` : `${m}m`;
}

function sideLabel(side: TransactionRecord['side']): string {
  switch (side) {
    case 'BUYTOOPEN': return 'Buy · open';
    case 'SELLTOOPEN': return 'Sell · open';
    case 'BUYTOCLOSE': return 'Buy · close';
    case 'SELLTOCLOSE': return 'Sell · close';
    default: return side;
  }
}

interface PaperTradeDetailProps {
  trade: AggregatedTrade;
  accountId: string;
  currency: string;
  note: string;
  onSaveNote: (content: string) => void;
}

export default function PaperTradeDetail({ trade, accountId, currency, note, onSaveNote }: PaperTradeDetailProps) {
  const [loaded, setLoaded] = useState<{
    trade: AggregatedTrade;
    accountId: string;
    history?: TransactionRecord[];
    owner?: string;
  } | null>(null);
  const [replaySnapshot, setReplaySnapshot] = useState<ReplayChartSnapshot | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [campaign, setCampaign] = useState<{ trade: AggregatedTrade; fills: TransactionRecord[] | null } | null>(null);
  const onChartFillsChange = useCallback((fills: TransactionRecord[] | null) => setCampaign({ trade, fills }), [trade]);
  const current = loaded?.trade === trade && loaded.accountId === accountId ? loaded : null;

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const params = new URLSearchParams({ accountId, day: trade.date, symbol: trade.symbol });
      let history: TransactionRecord[];
      let owner: string | undefined;
      try {
        const response = await fetch(`/api/dashboard/activity?${params}`, { signal: controller.signal });
        if (!response.ok) throw new Error('History unavailable');
        const data = await response.json();
        history = data.transactions;
        owner = data.owner;
      } catch {
        if (controller.signal.aborted) return;
        const db = await getDB();
        history = (await db.getAllFromIndex('transactions', 'by-symbol', trade.symbol))
          .filter(t => t.accountId === accountId);
      }
      const today = history.filter(t => tradingDayKey(t) === trade.date);
      const ids = new Set(today.map(t => t.tradeId));
      if (today.length !== trade.executions || trade.transactionIds?.some(id => !ids.has(id))) {
        throw new Error('Journal and execution history disagree');
      }
      if (!controller.signal.aborted) setLoaded({ trade, accountId, history, owner });
    }
    void load().catch(() => {
      if (!controller.signal.aborted) setLoaded({ trade, accountId });
    });
    return () => controller.abort();
  }, [trade, accountId]);

  const fills = useMemo(() => (current?.history ?? trade.transactions ?? [])
    .filter(t => tradingDayKey(t) === trade.date)
    .sort((a, b) => compareExecutionOrder(a, b, a.tradeId, b.tradeId)), [current, trade]);
  // The chart follows the campaign selected in the audit so a multi-day hold
  // plots every fill; the execution list beside it stays on this day.
  const chartFills = (campaign?.trade === trade ? campaign.fills : null) ?? fills;
  const storageKey = JSON.stringify(['campaign-links', current?.owner ?? 'local', accountId, trade.symbol]);

  const nativeCurrency = trade.currency || currency;
  const entry = fills.length ? fills[0].price : null;
  const exit = fills.length ? fills[fills.length - 1].price : null;
  const timeRange = fills.length
    ? `${fmtTime(fills[0].time)}–${fmtTime(fills[fills.length - 1].time)}`
    : fmtTime(trade.firstTradeTime);
  const win = trade.netPnL >= 0;

  return (
    <div className="pb-5 pl-7">
      {/* Header stats */}
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[0.95rem] text-ink-soft">
        {entry != null && exit != null && (
          <span>
            Entry <span className="text-ink">{formatCurrency(entry, nativeCurrency)}</span> → Exit{' '}
            <span className="text-ink">{formatCurrency(exit, nativeCurrency)}</span>
          </span>
        )}
        <span>· {timeRange}</span>
        <span>· {fmtDuration(trade.holdMinutes)}</span>
        <span>· {trade.volume.toLocaleString()} vol</span>
        <span>· {trade.executions} fills</span>
      </div>

      {current?.history && (
        <>
          {!current.owner && <p className="text-sm text-muted">Using local history. Unsynced executions may be missing.</p>}
          <CampaignAudit key={storageKey} storageKey={storageKey} history={current.history}
            journalRow={trade} highlightedId={highlightedId} onHover={setHighlightedId}
            onChartFillsChange={onChartFillsChange} />
        </>
      )}

      {/* Chart snapshot + executions + reflection, all visible so hovering a
          fill can highlight it on the chart. */}
      <div className="mt-3 grid gap-4 lg:grid-cols-[1fr_300px]">
        <div className="min-w-0 overflow-hidden rounded-[12px] border-[2.5px] border-line bg-paper-card">
          <PaperTradeChart
            symbol={chartSymbol(trade.symbol, trade.companyName)}
            transactions={chartFills}
            highlightedExecutionId={highlightedId}
            onHover={setHighlightedId}
            onReplayDataChange={setReplaySnapshot}
          />
        </div>

        <div className="flex flex-col gap-4">
          <div>
            <div className="mb-1.5 flex items-center justify-between text-[0.95rem] text-ink-soft">
              <span>Day executions</span>
              <span>{trade.executions}</span>
            </div>
            <div className="mb-2 space-y-2">
              <CopyReplayData snapshot={replaySnapshot} transactions={chartFills} />
            </div>
            <div className="max-h-[200px] overflow-y-auto rounded-[12px] border-[2.5px] border-line bg-paper-card p-1">
              {fills.length === 0 && (
                <div className="px-2 py-3 text-center text-[0.95rem] text-ink-soft">{current ? 'Could not load executions. Close and reopen this trade to retry.' : 'Loading executions…'}</div>
              )}
              {fills.map((fill) => (
                <div
                  key={fill.tradeId}
                  onMouseEnter={() => setHighlightedId(fill.tradeId)}
                  onMouseLeave={() => setHighlightedId(null)}
                  className={`flex items-center gap-2 rounded-lg px-2 py-1.5 transition-colors ${highlightedId === fill.tradeId ? 'bg-paper-2' : 'hover:bg-paper-2'}`}
                >
                  <span className="w-[70px] shrink-0 text-[0.9rem] text-ink-soft">{fmtTime(fill.time)}</span>
                  <span className="flex-1 truncate text-[0.95rem] text-ink">{sideLabel(fill.side)}</span>
                  <span className="shrink-0 font-sans text-[0.95rem] tabular-nums text-ink">
                    {fill.quantity.toLocaleString()} @ {formatCurrency(fill.price, fill.currency || nativeCurrency)}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div>
            <div className="mb-1.5 text-[0.95rem] text-ink-soft">Trade reflection</div>
            <textarea
              defaultValue={note}
              onBlur={(event) => onSaveNote(event.target.value.trim())}
              placeholder="What was the setup, how did you execute, and what would you change?"
              className="min-h-[140px] w-full resize-y rounded-[12px] border-[2.5px] border-line bg-paper-card px-3.5 py-3 font-sans text-[0.9rem] leading-relaxed text-ink outline-none focus:ring-2 focus:ring-paper-profit/30"
            />
          </div>
        </div>
      </div>

      {/* Net P&L echo under the detail for quick reference */}
      <div className="mt-3 text-[0.95rem] text-ink-soft">
        Day net P&amp;L{' '}
        <span className={`font-hand text-[1.05rem] tabular-nums ${win ? 'text-paper-profit' : 'text-paper-loss'}`}>
          <TradeAmounts trade={trade} currency={currency} />
        </span>
      </div>
    </div>
  );
}
