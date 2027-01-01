'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { ChevronDown, ChevronRight, Loader2 } from 'lucide-react';
import type { AggregatedTrade } from '@/lib/trading/aggregator';
import { pnlColorClass, formatVolume } from '@/lib/utils/format';
import { formatExchangeTime } from '@/lib/trading/exchange-time';
import { chartSymbol } from '@/lib/trading/futures-symbol';
import { formatCurrency } from '@/lib/currency';
import { getTradePnlDisplay } from '@/lib/trading/pnl-display';
import {
  getAllTradeNotes,
  tradeRef,
} from '@/lib/db/notes';
import { getAllTags } from '@/lib/db/tags';
import type { TagRecord, TradeNoteRecord, TransactionRecord } from '@/lib/db/schema';
import { hydrateTradeTransactions } from '@/lib/trading/day-summaries-store';
import TradeChart from './TradeChart';
import type { ReplayChartSnapshot } from '@/lib/chart/replay-export';
import TradeDetailsPanel from './TradeDetailsPanel';
import ExecutionAuditPanel from './ExecutionAuditPanel';
import TradeJournalPanel from './TradeJournalPanel';
import FocusBackdrop from '@/components/ui/FocusBackdrop';

interface TradeTableProps {
  trades: AggregatedTrade[];
  accountId: string;
  currency?: string;
  focusSymbol?: string;
  showBaseCurrency?: boolean;
  pricesLoading?: boolean;
  /** Notified when a trade is expanded/collapsed so the day card can focus. */
  onFocusChange?: (focused: boolean) => void;
}

export default function TradeTable({ trades, accountId, currency = 'USD', focusSymbol, showBaseCurrency = false, pricesLoading = false, onFocusChange }: TradeTableProps) {
  const focusedTrade = focusSymbol
    ? trades.find((item) => item.symbol.toUpperCase() === focusSymbol.toUpperCase())
    : undefined;
  const [expanded, setExpanded] = useState<string | null>(
    focusedTrade ? `${focusedTrade.date}-${focusedTrade.symbol}` : null
  );

  const toggle = (key: string) => {
    setExpanded((prev) => (prev === key ? null : key));
  };

  // Focusing one trade dims the rest of the page (same interaction as Market
  // Watch). Notify the day card so it can lift above the backdrop, and let Esc
  // collapse it alongside the click-to-dismiss backdrop.
  const anyExpanded = expanded !== null;
  useEffect(() => {
    onFocusChange?.(anyExpanded);
  }, [anyExpanded, onFocusChange]);
  useEffect(() => {
    if (!anyExpanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExpanded(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [anyExpanded]);

  // Tag chips for the collapsed rows: resolve each trade's tagIds to TagRecords.
  const [tagsById, setTagsById] = useState<Map<string, TagRecord>>(new Map());
  const [tagIdsByKey, setTagIdsByKey] = useState<Map<string, string[]>>(new Map());
  const [notesByKey, setNotesByKey] = useState<Map<string, TradeNoteRecord>>(new Map());
  const [journalVersion, setJournalVersion] = useState(0);

  useEffect(() => {
    let active = true;
    (async () => {
      const [tags, notes] = await Promise.all([getAllTags(), getAllTradeNotes()]);
      if (!active) return;
      setTagsById(new Map(tags.map((t) => [t.id, t])));
      setTagIdsByKey(new Map(notes.filter((n) => n.tagIds?.length).map((n) => [n.tradeGroupKey, n.tagIds ?? []])));
      setNotesByKey(new Map(notes.map((note) => [note.tradeGroupKey, note])));
    })();
    return () => { active = false; };
  }, [journalVersion]);

  const bumpJournal = useCallback(() => setJournalVersion((v) => v + 1), []);

  return (
    <div className="bg-card-bg/20 rounded-b-2xl overflow-hidden">
      {anyExpanded && (
        <FocusBackdrop label="Close trade details" onDismiss={() => setExpanded(null)} />
      )}
      <div className="overflow-x-auto overflow-y-hidden">
        <table className="w-full text-sm border-collapse">
          <thead>
            <tr className="bg-muted-bg/50 text-muted border-b border-card-border/50">
              <th className="w-8 px-2 py-3" />
              <th className="text-left px-2.5 sm:px-4 py-3 text-[10px] font-normal uppercase tracking-wider">Time</th>
              <th className="text-left px-2.5 sm:px-4 py-3 text-[10px] font-normal uppercase tracking-wider">Symbol</th>
              <th className="text-left px-2.5 sm:px-4 py-3 text-[10px] font-normal uppercase tracking-wider">Side</th>
              <th className="hidden sm:table-cell text-right px-4 py-3 text-[10px] font-normal uppercase tracking-wider">Volume</th>
              <th className="hidden md:table-cell text-right px-2.5 sm:px-4 py-3 text-[10px] font-normal uppercase tracking-wider">Execs</th>
              <th className="text-right px-2.5 sm:px-4 py-3 text-[10px] font-normal uppercase tracking-wider">P&amp;L</th>
              <th className="hidden lg:table-cell text-left px-2.5 sm:px-4 py-3 text-[10px] font-normal uppercase tracking-wider">Notes</th>
              <th className="hidden xl:table-cell text-left px-2.5 sm:px-4 py-3 text-[10px] font-normal uppercase tracking-wider">Tags</th>
            </tr>
          </thead>
          <tbody>
            {trades.map((trade, idx) => {
              // Flat-to-flat rows share date+symbol, so key by the unique trade
              // group; fall back to a positional key for legacy aggregation.
              const key = trade.groupKey ?? `${trade.date}-${trade.symbol}-${idx}`;
              const noteKey = tradeRef(trade, accountId).tradeGroupKey;
              const isExpanded = expanded === key;
              const rowTags = (tagIdsByKey.get(noteKey) ?? [])
                .map((id) => tagsById.get(id))
                .filter((t): t is TagRecord => Boolean(t));

              return (
                <TradeRow
                  key={key}
                  trade={trade}
                  rowKey={key}
                  isExpanded={isExpanded}
                  dimmed={anyExpanded && !isExpanded}
                  onToggle={toggle}
                  accountId={accountId}
                  currency={currency}
                  isFocused={Boolean(focusSymbol && trade.symbol.toUpperCase() === focusSymbol.toUpperCase())}
                  showBaseCurrency={showBaseCurrency}
                  pricesLoading={pricesLoading}
                  tags={rowTags}
                  note={notesByKey.get(noteKey)}
                  onJournalChange={bumpJournal}
                />
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function TradeRow({
  trade,
  rowKey,
  isExpanded,
  dimmed = false,
  onToggle,
  accountId,
  currency,
  isFocused,
  showBaseCurrency,
  pricesLoading,
  tags,
  note,
  onJournalChange,
}: {
  trade: AggregatedTrade;
  rowKey: string;
  isExpanded: boolean;
  dimmed?: boolean;
  onToggle: (key: string) => void;
  accountId: string;
  currency: string;
  isFocused: boolean;
  showBaseCurrency: boolean;
  pricesLoading: boolean;
  tags: TagRecord[];
  note?: TradeNoteRecord;
  onJournalChange: () => void;
}) {
  const [showAudit, setShowAudit] = useState(false);
  const [replaySnapshot, setReplaySnapshot] = useState<ReplayChartSnapshot | null>(null);
  const [highlightedExecutionId, setHighlightedExecutionId] = useState<string | null>(null);
  const rowRef = useRef<HTMLTableRowElement>(null);

  // The row's compact trade carries no raw fills — hydrate them from IndexedDB
  // once the row is expanded, so the detail panels/chart/audit have executions.
  const hydrationKey = `${rowKey}:${(trade.transactionIds ?? []).join(',')}`;
  const [hydration, setHydration] = useState<{
    key: string;
    transactions?: TransactionRecord[];
    error?: string;
  } | null>(null);
  useEffect(() => {
    if (!isExpanded || trade.transactions) return;
    let active = true;
    (async () => {
      try {
        const transactions = await hydrateTradeTransactions(trade);
        if (active) setHydration({ key: hydrationKey, transactions });
      } catch (error) {
        if (active) {
          setHydration({
            key: hydrationKey,
            error: error instanceof Error ? error.message : 'Could not load executions',
          });
        }
      }
    })();
    return () => { active = false; };
  }, [hydrationKey, isExpanded, trade]);
  const loadedTransactions = hydration?.key === hydrationKey
    ? hydration.transactions
    : undefined;
  const hydrationError = hydration?.key === hydrationKey ? hydration.error : undefined;
  const hydrationPending = !trade.transactions && loadedTransactions == null && !hydrationError;
  const hydratedTrade: AggregatedTrade = trade.transactions
    ? trade
    : loadedTransactions
      ? { ...trade, transactions: loadedTransactions }
      : trade;

  useEffect(() => {
    if (!isFocused) return;
    const frame = requestAnimationFrame(() => {
      rowRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  }, [isFocused]);

  const tradeCurrency = trade.currency || currency;
  const pnlDisplay = getTradePnlDisplay(trade, currency, showBaseCurrency);
  const isDifferentCurrency = pnlDisplay.isConverted;

  return (
    <>
      <tr
        ref={rowRef}
        className={`group border-b hover:bg-muted-bg/40 transition-all cursor-pointer ${isFocused ? 'border-accent bg-accent/10 ring-1 ring-inset ring-accent/30' : 'border-card-border/30'} ${isExpanded ? 'bg-muted-bg/30' : ''} ${dimmed ? 'opacity-40 hover:opacity-100' : ''}`}
        onClick={() => onToggle(rowKey)}
      >
        <td className="px-2 py-3 text-center w-8">
          <div className={`p-1 rounded-lg transition-colors ${isExpanded ? 'text-accent bg-accent/10' : 'text-muted group-hover:text-foreground'}`}>
            {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </div>
        </td>
        <td className="px-2.5 sm:px-4 py-3 text-muted font-mono text-[11px] font-normal tracking-tight whitespace-nowrap">
          {formatExchangeTime(trade.firstTradeTime, trade.date)}
        </td>
        <td className="px-2.5 sm:px-4 py-3 whitespace-nowrap">
          <span className="block font-normal text-foreground text-xs sm:text-sm tracking-tight">{trade.symbol}</span>
          {trade.companyName && trade.companyName.toUpperCase() !== trade.symbol.toUpperCase() && (
            <span className="block text-muted text-[10px] leading-tight tracking-tight">{trade.companyName}</span>
          )}
        </td>
        <td className="px-2.5 sm:px-4 py-3 whitespace-nowrap">
          <span
            className={`inline-flex items-center px-1.5 sm:px-2 py-0.5 rounded-lg text-[9px] sm:text-[10px] font-normal uppercase tracking-wider ${trade.side === 'LONG'
              ? 'bg-profit/10 text-profit border border-profit/20'
              : 'bg-loss/10 text-loss border border-loss/20'
              }`}
          >
            {trade.side}
          </span>
        </td>
        <td className="hidden sm:table-cell px-4 py-3 text-right font-normal text-foreground tabular-nums whitespace-nowrap text-sm">
          {formatVolume(trade.volume)}
        </td>
        <td className="hidden md:table-cell px-2.5 sm:px-4 py-3 text-right text-muted tabular-nums text-xs whitespace-nowrap">
          {trade.executions}
        </td>
        <td className="px-2.5 sm:px-4 py-3 text-right shrink-0 whitespace-nowrap">
          <span className={`text-xs sm:text-sm font-normal tabular-nums ${pnlColorClass(pnlDisplay.primaryAmount)}`}>
            {formatCurrency(pnlDisplay.primaryAmount, pnlDisplay.primaryCurrency)}
          </span>
          {isDifferentCurrency && (
            <div className="mt-0.5 text-[9px] text-muted tabular-nums">
              {formatCurrency(pnlDisplay.secondaryAmount ?? 0, pnlDisplay.secondaryCurrency)}
            </div>
          )}
          {trade.isOpen && (
            <div className="flex flex-col items-end gap-0.5 mt-0.5">
              <span className="text-[9px] font-normal text-muted/60 uppercase tracking-tighter">
                {formatVolume(Math.abs(trade.netQuantity))} held
              </span>
              {trade.unrealizedPnL != null ? (
                <span className={`text-[10px] font-normal px-1 rounded bg-muted-bg/50 ${pnlColorClass(trade.unrealizedPnL)}`}>
                  unrl: {formatCurrency(
                    isDifferentCurrency && !showBaseCurrency
                      ? (trade.nativeUnrealizedPnL ?? trade.unrealizedPnL)
                      : trade.unrealizedPnL,
                    isDifferentCurrency && !showBaseCurrency ? tradeCurrency : currency,
                  )}
                </span>
              ) : pricesLoading ? (
                <span className="inline-flex items-center gap-1 text-[10px] font-normal px-1 rounded bg-muted-bg/50 text-muted">
                  <Loader2 size={9} className="animate-spin" /> unrl
                </span>
              ) : null}
            </div>
          )}
        </td>
        <td className="hidden lg:table-cell px-2.5 sm:px-4 py-3 text-xs text-muted truncate max-w-[120px]">
          {note?.content.trim() || <span className="text-muted/40">—</span>}
        </td>
        <td className="hidden xl:table-cell px-2.5 sm:px-4 py-3 text-xs">
          {tags.length === 0 ? (
            <span className="text-muted/40 italic">-</span>
          ) : (
            <div className="flex flex-wrap gap-1 max-w-[200px]">
              {tags.map((t) => (
                <span
                  key={t.id}
                  className="inline-flex rounded-full px-1.5 py-0.5 text-[10px] font-medium border whitespace-nowrap"
                  style={{
                    color: t.color ?? undefined,
                    borderColor: (t.color ?? '#64748b') + '55',
                    backgroundColor: (t.color ?? '#64748b') + '18',
                  }}
                >
                  {t.label}
                </span>
              ))}
            </div>
          )}
        </td>
      </tr>
      {isExpanded && (
        hydrationPending ? (
          <tr>
            <td colSpan={9} className="px-5 py-8 border-t border-card-border">
              <div className="flex items-center justify-center gap-2 text-xs text-muted">
                <Loader2 size={14} className="animate-spin" />
                Loading trade executions…
              </div>
            </td>
          </tr>
        ) : hydrationError ? (
          <tr>
            <td colSpan={9} className="px-5 py-8 border-t border-card-border text-center text-xs text-loss">
              Could not load trade executions: {hydrationError}
            </td>
          </tr>
        ) : <>
          <tr>
            <td colSpan={9} className="p-0">
              <div className="flex flex-col lg:flex-row border-t border-card-border/50 bg-card-bg/30">
                <TradeDetailsPanel
                  trade={hydratedTrade}
                  currency={currency}
                  className="lg:w-72 shrink-0 border-b lg:border-b-0 lg:border-r border-card-border/50"
                />
                <div className="flex-1 min-w-0">
                  <TradeChart
                    symbol={chartSymbol(trade.symbol, trade.companyName)}
                    date={trade.date}
                    transactions={hydratedTrade.transactions ?? []}
                    onReplayDataChange={setReplaySnapshot}
                    highlightedExecutionId={highlightedExecutionId}
                  />
                </div>
              </div>
            </td>
          </tr>
          {(hydratedTrade.transactions?.length ?? 0) > 0 && (
            <tr>
              <td colSpan={9} className="px-5 py-3 border-t border-card-border">
                <button
                  type="button"
                  onClick={() => {
                    setHighlightedExecutionId(null);
                    setShowAudit((v) => !v);
                  }}
                  className="flex items-center gap-1 text-[10px] font-bold text-muted hover:text-foreground uppercase tracking-wider transition-colors"
                >
                  {showAudit ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  {showAudit ? 'Hide execution audit' : 'Execution audit'}
                </button>
                {showAudit && (
                  <div className="mt-2 animate-in fade-in slide-in-from-top-1 duration-200">
                    <ExecutionAuditPanel
                      replaySnapshot={replaySnapshot}
                      transactions={hydratedTrade.transactions ?? []}
                      highlightedExecutionId={highlightedExecutionId}
                      onExecutionHover={setHighlightedExecutionId}
                    />
                  </div>
                )}
              </td>
            </tr>
          )}
          <tr>
            <td colSpan={9} className="px-5 py-4 border-t border-card-border">
              <TradeJournalPanel
                trade={hydratedTrade}
                accountId={accountId}
                currency={currency}
                onChange={onJournalChange}
              />
            </td>
          </tr>
        </>
      )}
    </>
  );
}
