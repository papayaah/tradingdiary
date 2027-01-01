'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Play, Download } from 'lucide-react';
import type { TradeGroup } from '@/lib/trading/trade-groups';
import { buildReplay, type Replay } from '@/lib/trade-replay/model';
import { replayTiming } from '@/lib/trade-replay/timing';
import { withReplayCandles } from '@/lib/trade-replay/load-candles';
import { landscape, makeTemplate } from '@/lib/trade-replay/template';

const button =
  'inline-flex items-center gap-2 rounded-md border border-card-border bg-card-bg px-3 py-2 text-sm font-medium text-foreground hover:bg-muted-bg disabled:opacity-60';

export default function TradeReplay({ groups }: { groups: TradeGroup[] }) {
  const [visible, setVisible] = useState(false);
  const result = useMemo(() => {
    if (!visible) return null;
    try {
      return { data: buildReplay(groups) };
    } catch {
      return { error: 'Check the execution times and amounts before generating a replay.' };
    }
  }, [groups, visible]);
  if (groups.some((g) => g.missingEntry))
    return <p className="text-[0.9rem] text-muted">Replay unavailable. Some opening fills are missing from the imported history.</p>;
  if (groups.some((g) => g.isOpen))
    return <p className="text-[0.9rem] text-muted">Trade replay is available when the position closes.</p>;
  return (
    <div className="space-y-2">
      <button type="button" className={button} aria-expanded={visible} onClick={() => setVisible(!visible)}>
        <Play size={15} />
        {visible ? 'Close replay' : 'Generate Trade Replay'}
      </button>
      {result?.error && <p role="alert">{result.error}</p>}
      {result?.data && <CandleLoader data={result.data} />}
    </div>
  );
}

function CandleLoader({ data }: { data: Replay }) {
  const [loaded, setLoaded] = useState<{ source: Replay; data: Replay } | null>(null);
  useEffect(() => {
    let active = true;
    withReplayCandles(data)
      .catch(() => data)
      .then((next) => {
        if (active) setLoaded({ source: data, data: next });
      });
    return () => {
      active = false;
    };
  }, [data]);
  if (loaded?.source !== data) return <p className="text-[0.9rem] text-muted">Loading price candles…</p>;
  return <Player data={loaded.data} />;
}

function Player({ data }: { data: Replay }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [playing, setPlaying] = useState(true);
  const [time, setTime] = useState(0);
  const [progress, setProgress] = useState<number | null>(null);
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const job = useRef<AbortController | null>(null);
  const draw = useMemo(() => makeTemplate(data), [data]);
  const { preview: duration } = useMemo(() => replayTiming(data), [data]);
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (ctx) draw(ctx, time);
  }, [draw, time]);
  useEffect(() => {
    if (!playing) return;
    let frame = 0,
      previous = performance.now();
    function tick(now: number) {
      const delta = (now - previous) / 1000;
      previous = now;
      setTime((t) => Math.min(duration, t + delta));
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, duration]);
  useEffect(() => {
    if (time >= duration && playing) setPlaying(false);
  }, [time, duration, playing]);
  useEffect(() => () => job.current?.abort(), []);
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url],
  );

  async function generate() {
    const controller = new AbortController();
    job.current = controller;
    setProgress(0);
    setError('');
    try {
      const { encodeReplay } = await import('@/lib/trade-replay/encode');
      const blob = await encodeReplay(data, setProgress, controller.signal);
      if (!controller.signal.aborted) setUrl(URL.createObjectURL(blob));
    } catch (err) {
      if (!controller.signal.aborted)
        setError(err instanceof Error ? err.message : 'Export failed. Please retry.');
    } finally {
      if (job.current === controller) setProgress(null);
    }
  }

  return (
    <div className="space-y-2">
      <canvas
        ref={canvas}
        width={landscape.width}
        height={landscape.height}
        className="block w-full rounded-lg"
        aria-label={data.symbol + ' execution replay'}
      />
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={button}
          onClick={() => {
            if (time >= duration) setTime(0);
            setPlaying(!playing);
          }}
        >
          {playing ? 'Pause' : time >= duration ? 'Replay' : 'Play'}
        </button>
        <input
          aria-label="Replay time"
          type="range"
          min={0}
          max={duration}
          step={0.01}
          value={time}
          className="min-w-24 flex-1 accent-accent"
          onChange={(e) => {
            setPlaying(false);
            setTime(Number(e.target.value));
          }}
        />
        <span className="text-[0.9rem] tabular-nums">
          {Math.floor(time)} / {duration}s
        </span>
        {progress === null ? (
          <button type="button" className={button} onClick={generate}>
            {url ? 'Regenerate MP4' : 'Export MP4'}
          </button>
        ) : (
          <>
            <progress aria-label="Export progress" value={progress} max={100} />
            {progress}%
            <button type="button" className={button} onClick={() => job.current?.abort()}>
              Cancel
            </button>
          </>
        )}
        {url && (
          <a
            className={button}
            href={url}
            download={data.symbol.replace(/[^a-z0-9_-]/gi, '_') + '-' + data.points[0].date + '.mp4'}
          >
            <Download size={15} />
            Download MP4
          </a>
        )}
      </div>
      {error && (
        <p className="text-sm text-loss" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
