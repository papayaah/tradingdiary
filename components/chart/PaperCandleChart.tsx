'use client';

import { useId, useMemo } from 'react';
import type { OHLCCandle } from '@/lib/chart/types';
import type { TransactionRecord } from '@/lib/db/schema';
import { fifoLinks, groupOrderFills } from '@/lib/trading/order-fills';
import { layoutFillSlots } from '@/lib/chart/fill-slots';

const VIEW_W = 880;
const PAD_L = 8;
const PAD_R = 66;
const HIGHLIGHT_STROKE = 3.5;

function fmtET(epoch: number, multiDay: boolean, daily: boolean): string {
  const d = new Date(epoch * 1000);
  const timeZone = 'America/New_York';
  if (daily) return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone });
  if (multiDay) return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', timeZone });
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone });
}

const priceFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });

interface PaperCandleChartProps {
  candles: OHLCCandle[];
  /** Fills resolve against their own raw execution date, so a chart can span days. */
  transactions: TransactionRecord[];
  highlightedTransactionId?: string | null;
  onHover?: (transactionId: string | null) => void;
  height?: number;
}

/**
 * Hand-drawn, non-interactive candlestick snapshot in the paper theme. Candles
 * are SVG with a wobble filter; fills land at their price on the owning candle,
 * overlaps spread out, and an entry→exit line connects the average buy and sell.
 */
export default function PaperCandleChart({
  candles,
  transactions,
  highlightedTransactionId = null,
  onHover,
  height = 320,
}: PaperCandleChartProps) {
  const rawId = useId();
  const filterId = `pc-rough-${rawId.replace(/[:]/g, '')}`;
  const PRICE_H = height;
  const VOL_H = Math.round(height * 0.22);
  const VOL_TOP = PRICE_H + 12;
  const VIEW_H = VOL_TOP + VOL_H + 28;

  const model = useMemo(() => {
    const orders = groupOrderFills(transactions);
    if (candles.length === 0 && orders.length === 0) return null;
    // Without price history, fills are laid out in time order on their own.
    const executionOnly = candles.length === 0;
    const { slots, slotOf } = executionOnly
      ? { slots: orders.map((o) => ({ time: o.epoch ?? 0, candle: null })), slotOf: orders.map((_, i) => i) }
      : layoutFillSlots(candles, orders.map((o) => o.epoch));
    const n = slots.length;
    let min = Infinity, max = -Infinity, maxVol = 0;
    for (const c of candles) {
      if (c.low < min) min = c.low;
      if (c.high > max) max = c.high;
      if (c.volume > maxVol) maxVol = c.volume;
    }
    for (const o of orders) {
      min = Math.min(min, o.price);
      max = Math.max(max, o.price);
    }
    const pad = (max - min) * 0.12 || 1;
    min -= pad; max += pad;
    const plotW = VIEW_W - PAD_L - PAD_R;
    const step = plotW / n;
    const bodyW = Math.max(1.5, step * 0.62);
    const yOf = (p: number) => PRICE_H * (1 - (p - min) / (max - min)) + 6;
    const xOf = (i: number) => PAD_L + step * i + step / 2;

    const groups: Record<number, number[]> = {};
    slotOf.forEach((slot, i) => { (groups[slot] = groups[slot] || []).push(i); });
    const fills = orders.map((order, i) => {
      const g = groups[slotOf[i]];
      const spread = (g.length - 1) * 7;
      return { order, buy: order.buy, x: xOf(slotOf[i]) + g.indexOf(i) * 7 - spread / 2, y: yOf(order.price) };
    });
    const links = fifoLinks(orders);
    const maxLink = Math.max(1, ...links.map((l) => l.quantity));

    const spanSec = slots[slots.length - 1].time - slots[0].time;
    const multiDay = spanSec >= 20 * 3600;
    const daily = candles.length > 1 && candles[1].time - candles[0].time >= 20 * 3600;
    return { n, slots, min, max, maxVol, step, bodyW, yOf, xOf, fills, links, maxLink, multiDay, daily, executionOnly };
  }, [candles, transactions, PRICE_H]);

  if (!model) {
    return (
      <div className="flex items-center justify-center py-16 text-[0.9rem] text-ink-soft" style={{ minHeight: height }}>
        No chart data for this day.
      </div>
    );
  }

  const { n, slots, min, max, maxVol, step, yOf, xOf, bodyW, fills, links, maxLink, multiDay, daily, executionOnly } = model;

  const priceLabels = Array.from({ length: 5 }, (_, g) => min + (max - min) * g / 4);
  const timeTickIdx = [0, 0.25, 0.5, 0.75, 0.99].map((f) => Math.round(f * (n - 1)));

  return (
    <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} preserveAspectRatio="none" style={{ width: '100%', height }} role="img" aria-label="Trade price chart">
      <defs>
        <filter id={filterId} x="-5%" y="-5%" width="110%" height="110%">
          <feTurbulence type="fractalNoise" baseFrequency="0.018 0.022" numOctaves={2} seed={4} result="n" />
          <feDisplacementMap in="SourceGraphic" in2="n" scale="2.1" xChannelSelector="R" yChannelSelector="G" />
        </filter>
      </defs>

      <g filter={`url(#${filterId})`}>
        {priceLabels.map((p, g) => (
          <line key={`g${g}`} x1={PAD_L} y1={yOf(p)} x2={VIEW_W - PAD_R} y2={yOf(p)} stroke="var(--line-soft)" strokeWidth={1.3} />
        ))}

        {slots.map(({ candle: c }, i) => {
          if (!c) {
            if (executionOnly) return null;
            return (
              <rect key={`gap${i}`} x={xOf(i) - step * 0.42} y={6} width={step * 0.84} height={PRICE_H} rx={3}
                fill="var(--line-soft)" opacity={0.35} stroke="var(--ink-soft)" strokeWidth={1} strokeDasharray="3 4">
                <title>No market data for this time</title>
              </rect>
            );
          }
          const up = c.close >= c.open;
          const fill = up ? 'var(--hl-green)' : 'var(--hl-red)';
          const stroke = up ? 'var(--paper-profit)' : 'var(--paper-loss)';
          const x = xOf(i);
          const yO = yOf(c.open), yC = yOf(c.close);
          const bt = Math.min(yO, yC), bh = Math.max(2, Math.abs(yO - yC)), bb = bt + bh;
          const sw = n > 110 ? 1.2 : 2;
          const vh = maxVol ? (c.volume / maxVol) * VOL_H : 0;
          return (
            <g key={`c${i}`}>
              <line x1={x} y1={yOf(c.high)} x2={x} y2={bt} stroke={stroke} strokeWidth={sw} strokeLinecap="round" />
              <line x1={x} y1={bb} x2={x} y2={yOf(c.low)} stroke={stroke} strokeWidth={sw} strokeLinecap="round" />
              <rect x={x - bodyW / 2} y={bt} width={bodyW} height={bh} rx={n > 110 ? 1 : 2.5} fill={fill} stroke={stroke} strokeWidth={sw} />
              <rect x={x - bodyW / 2} y={VOL_TOP + VOL_H - vh} width={bodyW} height={vh} rx={1} fill={up ? 'var(--hl-green)' : 'var(--hl-red)'} opacity={0.75} />
            </g>
          );
        })}

        {links.map((l) => (
          <line key={`l${l.from}-${l.to}`} x1={fills[l.from].x} y1={fills[l.from].y} x2={fills[l.to].x} y2={fills[l.to].y}
            stroke="var(--ink-soft)" strokeWidth={1.5 + 1.5 * Math.sqrt(l.quantity / maxLink)} strokeDasharray="7 6" opacity={0.8} />
        ))}

        {fills.map((f) => {
          const { order, x, y } = f;
          const col = f.buy ? 'var(--paper-profit)' : 'var(--paper-loss)';
          const fc = f.buy ? 'var(--hl-green)' : 'var(--hl-red)';
          const active = order.fills.some((t) => t.tradeId === highlightedTransactionId);
          const count = order.fills.length;
          return (
            <g
              key={order.id}
              onMouseEnter={() => onHover?.(order.id)}
              onMouseLeave={() => onHover?.(null)}
              style={{ cursor: 'default' }}
            >
              <title>
                {`${f.buy ? 'Buy' : 'Sell'} ${order.quantity.toLocaleString('en-US')} @ ${priceFormat.format(order.price)}${count > 1 ? ` · ${count} fills` : ''}`}
              </title>
              <circle cx={x} cy={y} r={11} fill="none" stroke="var(--today)" strokeWidth={3} opacity={active ? 1 : 0} />
              <circle cx={x} cy={y} r={count > 1 ? 7 : 5.5} fill={fc} stroke={col} strokeWidth={active ? HIGHLIGHT_STROKE : 2.5} />
            </g>
          );
        })}
      </g>

      {priceLabels.map((p, g) => (
        <text key={`pl${g}`} x={VIEW_W - PAD_R + 8} y={yOf(p) + 5} fontSize={15} fill="var(--ink-soft)" style={{ fontFamily: 'var(--font-hand)' }}>
          {p.toFixed(2)}
        </text>
      ))}
      {timeTickIdx.map((i, k) => (
        <text key={`tl${k}`} x={xOf(i)} y={PRICE_H + 34} fontSize={14} textAnchor="middle" fill="var(--ink-soft)" style={{ fontFamily: 'var(--font-hand)' }}>
          {fmtET(slots[i].time, multiDay, daily)}
        </text>
      ))}
    </svg>
  );
}
