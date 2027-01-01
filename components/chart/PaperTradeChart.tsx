'use client';

import { useEffect, useMemo, useState } from 'react';
import { ChartHistoryUnavailableError, fetchCandles } from '@/lib/chart/fetch';
import { etWallClockToEpochSeconds } from '@/lib/chart/execution-time';
import { chartDates, INTERVAL_SECONDS, MAX_CHART_DAYS, mergeCandles, resampleCandles } from '@/lib/chart/multi-day';
import type { OHLCCandle } from '@/lib/chart/types';
import type { TransactionRecord } from '@/lib/db/schema';
import type { ReplayChartSnapshot } from '@/lib/chart/replay-export';
import PaperCandleChart from './PaperCandleChart';

// One calendar date fetches the interval directly. Several dates fetch each
// day's 5m bars (cached per day) and resample, so overnight holds and
// multi-day campaigns chart from the same per-day source.
const SINGLE_DAY = ['1m', '5m', '10m', '15m', '1h'];
const MULTI_DAY = ['5m', '15m', '1h', '4h', '1D'];
const MULTI_DAY_SOURCE = '5m';
const MAX_CANDLES = 140;
const FETCH_CONCURRENCY = 3;

interface PaperTradeChartProps {
  onReplayDataChange?: (snapshot: ReplayChartSnapshot | null) => void;
  symbol: string;
  transactions: TransactionRecord[];
  highlightedExecutionId?: string | null;
  onHover?: (transactionId: string | null) => void;
}

async function fetchDays(symbol: string, dates: string[], interval: string): Promise<OHLCCandle[]> {
  const results: PromiseSettledResult<OHLCCandle[]>[] = [];
  for (let i = 0; i < dates.length; i += FETCH_CONCURRENCY) {
    results.push(...await Promise.allSettled(dates.slice(i, i + FETCH_CONCURRENCY).map((d) => fetchCandles(symbol, d, interval))));
  }
  const loaded = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  // Holidays and provider gaps fail per day; only give up when every day did.
  if (!loaded.length) {
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    throw failed?.reason instanceof Error ? failed.reason : new Error('Failed to load chart');
  }
  return mergeCandles(loaded);
}

export default function PaperTradeChart({
  symbol,
  transactions,
  highlightedExecutionId = null,
  onHover,
  onReplayDataChange,
}: PaperTradeChartProps) {
  // Each fill's raw execution date, not the journal day: an evening-session
  // fill belongs to the next trading day but happened on the prior date.
  const { dates, firstEpoch, lastEpoch } = useMemo(() => {
    let lo = Infinity, hi = -Infinity;
    for (const t of transactions) {
      const e = etWallClockToEpochSeconds(t.date, t.time);
      if (e == null) continue;
      if (e < lo) lo = e;
      if (e > hi) hi = e;
    }
    return { dates: chartDates(transactions.map((t) => t.date)), firstEpoch: lo, lastEpoch: hi };
  }, [transactions]);
  const datesKey = dates?.join(',') ?? '';
  const multiDay = (dates?.length ?? 0) > 1;
  const options = multiDay ? MULTI_DAY : SINGLE_DAY;

  // Finest interval that keeps the framed window under MAX_CANDLES. Multi-day
  // windows count extended hours (~16h a day) rather than wall-clock time.
  const defaultInterval = useMemo(() => {
    const spanSec = lastEpoch > firstEpoch ? lastEpoch - firstEpoch : 0;
    const windowSec = multiDay ? (dates?.length ?? 1) * 16 * 3600 : spanSec + 2 * Math.max(spanSec * 0.4, 15 * 60);
    const pick = options.find((iv) => windowSec / INTERVAL_SECONDS[iv] <= MAX_CANDLES);
    return pick ?? options[options.length - 1];
  }, [firstEpoch, lastEpoch, multiDay, dates, options]);

  const [interval, setInterval] = useState(defaultInterval);
  const [candles, setCandles] = useState<OHLCCandle[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [historyNote, setHistoryNote] = useState('');

  useEffect(() => {
    setInterval(defaultInterval);
  }, [defaultInterval]);

  useEffect(() => {
    onReplayDataChange?.(null);
    const days = datesKey ? datesKey.split(',') : [];
    if (!days.length || !options.includes(interval)) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    setHistoryNote('');
    const load = multiDay
      ? fetchDays(symbol, days, MULTI_DAY_SOURCE).then((bars) => resampleCandles(bars, interval))
      : fetchCandles(symbol, days[0], interval);
    load
      .then((raw) => {
        if (cancelled) return;
        if (!raw.length) {
          setError(multiDay ? 'No chart data available for these days.' : 'No chart data available for this symbol/day.');
          setCandles([]);
          return;
        }
        // Export the full fetched range so the replay keeps its context even
        // when the displayed chart is framed more tightly.
        onReplayDataChange?.({ symbol, date: days[0], interval, candles: raw });
        // Frame around the trade (first→last fill) with a buffer of at least
        // a few bars, so daily charts still show context.
        const bufferSec = Math.max((lastEpoch - firstEpoch) * 0.4, 15 * 60, 3 * INTERVAL_SECONDS[interval]);
        const lo = firstEpoch - bufferSec, hi = lastEpoch + bufferSec;
        const framed = raw.filter((c) => c.time >= lo && c.time <= hi);
        setCandles(framed.length >= 3 ? framed : raw);
      })
      .catch((e) => {
        if (cancelled) return;
        if (e instanceof ChartHistoryUnavailableError) {
          setCandles([]);
          setHistoryNote(e.message);
        } else {
          setError(e instanceof Error ? e.message : 'Failed to load chart');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [symbol, datesKey, multiDay, options, interval, firstEpoch, lastEpoch, onReplayDataChange]);

  if (dates === null) {
    return (
      <div className="flex min-h-[180px] items-center justify-center p-6 text-center text-[0.9rem] text-ink-soft">
        This trade spans more than {MAX_CHART_DAYS} days, which is too long to chart from daily candle fetches.
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center gap-1.5 px-3 pt-3">
        {!historyNote && options.map((iv) => (
          <button
            key={iv}
            type="button"
            onClick={() => setInterval(iv)}
            className={`rounded-[9px] px-2.5 py-0.5 text-[0.9rem] transition-colors ${
              interval === iv ? 'bg-paper-2 text-ink' : 'text-ink-soft hover:text-ink'
            }`}
          >
            {iv}
          </button>
        ))}
        {multiDay && <span className="ml-auto text-[0.9rem] text-ink-soft">{dates!.length} days</span>}
      </div>
      <div className="px-2 pb-2">
        {loading && <div className="flex items-center justify-center py-16 text-[0.9rem] text-ink-soft">Loading chart…</div>}
        {!loading && error && <div className="flex items-center justify-center py-16 text-[0.9rem] text-ink-soft">{error}</div>}
        {!loading && historyNote && (
          <p className="px-2 pb-1 text-[0.95rem] text-ink-soft">{historyNote} Your fills and P&amp;L are unaffected.</p>
        )}
        {!loading && !error && (
          <PaperCandleChart
            candles={candles}
            transactions={transactions}
            highlightedTransactionId={highlightedExecutionId}
            onHover={onHover}
          />
        )}
      </div>
    </div>
  );
}
