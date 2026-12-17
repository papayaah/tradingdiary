'use client';

import { useEffect, useState } from 'react';
import { fetchCandles } from '@/lib/chart/fetch';
import { getChartOverlayPreferences, setChartOverlayPreference } from '@/lib/settings';
import type { TransactionRecord } from '@/lib/db/schema';
import { useReplay } from '@/components/replay/ReplayProvider';
import SharedTradingChart from '@/components/chart/SharedTradingChart';
import type { CandleData } from '@/lib/chart/patterns';
import { etWallClockToEpochSeconds } from '@/lib/chart/execution-time';
import { getInstrumentDetails } from '@/lib/trading/instruments';

import type { ReplayChartSnapshot } from '@/lib/chart/replay-export';

interface TradeChartProps {
  onReplayDataChange?: (snapshot: ReplayChartSnapshot | null) => void;
  symbol: string;
  date: string;
  transactions: TransactionRecord[];
  highlightedExecutionId?: string | null;
  interval?: string;
  // When false, the chart is a fixed snapshot — no pan/zoom.
  interactive?: boolean;
}

const INTERVALS = ['1m', '5m', '10m', '15m', '1h'] as const;

export default function TradeChart({
  symbol,
  date,
  transactions,
  highlightedExecutionId = null,
  interval: defaultInterval = '5m',
  interactive = true,
  onReplayDataChange,
}: TradeChartProps) {
  const { openReplay } = useReplay();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [interval, setInterval] = useState(defaultInterval);
  const [candles, setCandles] = useState<CandleData[]>([]);
  const showExtendedHoursShading = getInstrumentDetails(symbol).assetClass === 'equity'
    && !symbol.toUpperCase().endsWith('-USD');
  // Persisted globally so the Patterns overlay doesn't reset on every chart.
  const [autoPatternsEnabled, setAutoPatternsEnabled] = useState(false);
  useEffect(() => {
    setAutoPatternsEnabled(getChartOverlayPreferences().patterns);
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function loadChartData() {
      setLoading(true);
      onReplayDataChange?.(null);
      setError('');

      try {
        const rawCandles = await fetchCandles(symbol, date, interval);

        if (cancelled) return;

        if (rawCandles.length === 0) {
          setError('No chart data available for this symbol/date');
          setCandles([]);
          setLoading(false);
          return;
        }

        // Keep provider timestamps on their true UTC epochs. SharedTradingChart
        // formats those epochs in New York time; shifting here as well applied
        // ET twice and attached executions to candles roughly four hours later.
        const dayStartUtc = etWallClockToEpochSeconds(date, '04:00:00');
        const dayEndUtc = etWallClockToEpochSeconds(date, '20:00:00');
        const filteredCandles = dayStartUtc !== null && dayEndUtc !== null
          ? rawCandles.filter((c) => c.time >= dayStartUtc && c.time <= dayEndUtc)
          : rawCandles;

        const loaded = filteredCandles.length > 0 ? filteredCandles : rawCandles;
        setCandles(loaded);
        onReplayDataChange?.({ symbol, date, interval, candles: loaded });
        setLoading(false);
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : 'Failed to load chart');
          setLoading(false);
        }
      }
    }

    loadChartData();

    return () => {
      cancelled = true;
    };
  }, [symbol, date, interval, onReplayDataChange]);

  return (
    <div className="w-full h-full">
      <SharedTradingChart
        symbol={symbol}
        date={date}
        candles={candles}
        transactions={transactions}
        highlightedTransactionId={highlightedExecutionId}
        interval={interval}
        onIntervalChange={(iv) => { if (iv !== interval) { onReplayDataChange?.(null); setInterval(iv); } }}
        availableIntervals={INTERVALS}
        interactive={interactive}
        height={360}
        showVolume={true}
        showExtendedHoursShading={showExtendedHoursShading}
        autoPatternsEnabled={autoPatternsEnabled}
        onTogglePatterns={() => {
          const next = !autoPatternsEnabled;
          setAutoPatternsEnabled(next);
          setChartOverlayPreference('patterns', next);
        }}
        onReplayTrade={() => openReplay({ date, symbol })}
        showChartIdentity={false}
        loading={loading}
        error={error}
        flat={true}
      />
    </div>
  );
}
