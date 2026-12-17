'use client';

import { useMemo, useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import type { TransactionRecord } from '@/lib/db/schema';
import { buildReplayExport, type ReplayChartSnapshot } from '@/lib/chart/replay-export';

export default function CopyReplayData({ snapshot, transactions }: { snapshot: ReplayChartSnapshot | null; transactions: TransactionRecord[] }) {
  const [status, setStatus] = useState<{ text: string; message: string } | null>(null);
  const result = useMemo(() => {
    if (!snapshot) return { error: 'Load the chart to enable replay export.' };
    try { return { data: buildReplayExport(snapshot, transactions) }; }
    catch (error) { return { error: error instanceof Error ? error.message : 'Replay data unavailable.' }; }
  }, [snapshot, transactions]);
  const data = result.data;
  const copied = status?.text === data?.text && status?.message === 'Replay JSON copied.';
  const buttonClass = 'inline-flex items-center gap-1.5 border border-card-border bg-card-bg px-2.5 py-1.5 text-[11px] text-foreground hover:bg-muted-bg focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50';
  return <div className="flex flex-wrap items-center gap-2">
    <button type="button" className={buttonClass} disabled={!data} title={result.error ?? 'Copy candles, volume and executions as compact JSON'} onClick={async () => {
      if (!data) return;
      try { await navigator.clipboard.writeText(data.text); setStatus({ text: data.text, message: 'Replay JSON copied.' }); }
      catch { setStatus({ text: data.text, message: 'Copy failed. Use Download JSON instead.' }); }
    }}>{copied ? <Check size={12} /> : <Copy size={12} />}{copied ? 'Copied!' : 'Copy replay data'}</button>
    {data && <>
      <span className="text-[11px] text-muted">{snapshot?.interval} · {data.candleCount} candles · {(data.bytes / 1024).toFixed(1)} KB</span>
      <button type="button" className={buttonClass} onClick={() => {
        const url = URL.createObjectURL(new Blob([data.text], { type: 'application/json' }));
        const link = document.createElement('a'); link.href = url; link.download = `replay-${snapshot?.symbol.replace(/[^a-z0-9_-]/gi, '_')}-${snapshot?.date}.json`; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }}><Download size={12} />Download JSON</button>
    </>}
    {data?.warning && <p className="w-full text-[11px] text-muted">{data.warning}</p>}
    <span role="status" className="text-[11px] text-muted">{(status?.text === data?.text ? status?.message : '') || result.error}</span>
  </div>;
}
