'use client';

import { useEffect, useMemo, useState } from 'react';
import type { TransactionRecord } from '@/lib/db/schema';
import { boundary, campaignFills, campaigns, completedDayGroups, openingId, touchesDay } from '@/lib/trading/campaigns';
import { checkDayReplay } from '@/lib/trading/replay-reconciliation';
import type { AggregatedTrade } from '@/lib/trading/aggregator';
import { tradingDayKey } from '@/lib/trading/trading-day';
import type { TradeGroup } from '@/lib/trading/trade-groups';
import TradeReplay from './TradeReplay';
import ExecutionAuditPanel from './ExecutionAuditPanel';

function dateLabel(date: string) {
  return date.replace(/^(....)(..)(..)$/, '$1-$2-$3');
}

function label(groups: TradeGroup[]) {
  const first = groups[0];
  const last = groups[groups.length - 1];
  return `${dateLabel(first.openedDate)} ${first.openedTime} · ${first.side} → ${last.closedDate ? dateLabel(last.closedDate) + ' ' + last.closedTime : 'Open'}`;
}

function readLinks(key: string): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(saved) ? saved : [];
  } catch { return []; }
}

export default function CampaignAudit({ history, journalRow, storageKey, highlightedId, onHover, onChartFillsChange }: {
  history: TransactionRecord[]; journalRow: AggregatedTrade; storageKey: string;
  highlightedId: string | null; onHover: (id: string | null) => void;
  /** Fills the trade chart should plot: the selected campaign, or null for the day. */
  onChartFillsChange?: (fills: TransactionRecord[] | null) => void;
}) {
  const day = journalRow.date;
  const [links, setLinks] = useState(() => readLinks(storageKey));
  const [error, setError] = useState(false);
  const [dayChoice, setDaily] = useState<boolean | null>(null);
  const [selected, setSelected] = useState('');
  const all = useMemo(() => campaigns(history, links), [history, links]);
  const options = useMemo(() => all.filter(groups => touchesDay(groups, day)), [all, day]);
  const active = options.find(groups => groups.some(group => openingId(group) === selected)) ??
    options.find(groups => groups.some(group => group.legs.some(leg => tradingDayKey(leg.transaction) !== day))) ??
    options[0];
  const dayAudit = useMemo(() => options.flat(), [options]);
  const dayGroups = useMemo(() => completedDayGroups(options, day), [options, day]);
  const check = useMemo(() => checkDayReplay(journalRow, dayGroups), [journalRow, dayGroups]);
  const conflict = check !== 'matched' && check !== 'not-comparable';
  const daily = dayChoice ?? (options.length > 1 && dayGroups.length > 1);
  const fills = useMemo(() => active ? campaignFills(active) : [], [active]);
  useEffect(() => {
    onChartFillsChange?.(daily || !fills.length ? null : fills);
  }, [daily, fills, onChartFillsChange]);
  if (!active) return <p>No campaign found for this day.</p>;
  const replay = daily ? dayGroups : active;
  const net = replay.reduce((total, group) => total + group.nativeNetPnL, 0);
  const index = all.indexOf(active);
  const previous = all[index - 1];
  const next = all[index + 1];
  function toggle(id: string) {
    const updated = links.includes(id) ? links.filter(link => link !== id) : [...links, id];
    try {
      localStorage.setItem(storageKey, JSON.stringify(updated));
      setLinks(updated);
      setError(false);
    } catch { setError(true); }
  }
  return <section className="mt-4 min-w-0 space-y-3 rounded-lg border border-card-border bg-card-bg p-3 text-sm text-foreground">
    <div className="flex flex-wrap items-center gap-2">
      {['Full campaign', 'This day only'].map((name, i) => (
        <button key={name} type="button" aria-pressed={daily === Boolean(i)} onClick={() => setDaily(Boolean(i))}
          className="rounded-md border border-card-border px-3 py-1 hover:bg-muted-bg aria-pressed:bg-muted-bg aria-pressed:font-bold">{name}</button>
      ))}
      {!daily && (options.length > 1 ?
        <select aria-label="Campaign on this day" className="max-w-full bg-card-bg text-foreground" value={openingId(active[0])} onChange={e => setSelected(e.target.value)}>
          {options.map(groups => <option key={openingId(groups[0])} value={openingId(groups[0])}>{label(groups)} · {campaignFills(groups).length} fills</option>)}
        </select> : <span>{label(active)}</span>)}
    </div>
    {!daily && (options.length > 1 || !dayGroups.length) && <p className="text-[0.9rem] text-muted">
      The journal total covers all {journalRow.executions} fills on {dateLabel(day)}. This view follows the selected campaign across dates.
    </p>}
    {!daily && <p className="text-[0.9rem] text-muted">Highlighted rows belong to the selected trading day. Dates show execution time.</p>}
    {!daily && (previous || next || active.length > 1) && (
      <details className="text-[0.9rem] text-muted">
        <summary className="cursor-pointer">Link or separate trades · saved in this browser</summary>
        <div className="mt-2 flex flex-col items-start gap-2 text-foreground">
          {previous && <button type="button" onClick={() => toggle(boundary(previous[previous.length - 1], active[0]))}>Link previous · {label(previous)}</button>}
          {active.slice(1).map((group, i) => <button type="button" key={openingId(group)} onClick={() => toggle(boundary(active[i], group))}>Separate before {group.openedDate} {group.openedTime}</button>)}
          {next && <button type="button" onClick={() => toggle(boundary(active[active.length - 1], next[0]))}>Link next · {label(next)}</button>}
          {error && <p role="alert">Could not save links in this browser.</p>}
        </div>
      </details>
    )}
    {conflict ? <p role="alert" className="text-sm text-loss">
      Replay paused. The journal and execution history disagree on {check === 'position' ? 'the closing position' : check === 'coverage' ? 'the fills' : 'net P&L'} for {dateLabel(day)}. Review the execution audit below.
    </p> : replay.length ? <>
      <p className="text-sm font-medium">
        {daily ? `${dateLabel(day)} trading day` : 'Selected campaign'} · {replay.length} {replay.length === 1 ? 'trade' : 'trades'}
        {!replay.some(g => g.isOpen) && <> · Net P&amp;L {net.toLocaleString('en-US', { style: 'currency', currency: replay[0].currency, signDisplay: 'exceptZero' })}</>}
      </p>
      <TradeReplay key={JSON.stringify([daily, replay.map(g => [openingId(g), g.closedDate, g.executions, g.nativeNetPnL])])} groups={replay} />
    </> : <p className="text-[0.9rem] text-muted">Choose Full campaign to replay positions that span trading days or are still open.</p>}
    <ExecutionAuditPanel key={daily ? day : JSON.stringify(active.map(openingId))}
      groups={daily ? dayAudit : active} transactions={daily ? history : fills} selectedDay={day} dayOnly={daily}
      highlightedExecutionId={highlightedId} onExecutionHover={onHover} />
  </section>;
}
