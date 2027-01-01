import type { Replay } from './model';

import { replayTiming } from './timing';

export const landscape = { width: 1920, height: 1080, fps: 30 };
export const neon = {
  brand: '',
  background: '#0d1430',
  white: '#f6f8ff',
  muted: '#a8b7d5',
  grid: '#2e3957',
  buy: '#acfa58',
  sell: '#ff6883',
  avg: '#ffcf56',
  position: '#b097ff',
  cyan: '#60def9',
  candle: '#a3b0d4',
};
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 5 });
const money = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  signDisplay: 'exceptZero',
});
const monthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export function makeTemplate(data: Replay, theme = neon, format = landscape) {
  const { motion, eventIndex, events } = replayTiming(data);
  const { points, symbol, currency, unit, candles } = data;
  const bars = candles?.bars ?? [];
  const { width: w, height: h } = format;
  const first = points[0],
    last = points[points.length - 1];
  const barMs = (candles?.minutes ?? 0) * 60_000;
  // Widen the time axis so the first and last candles are drawn whole.
  const start = Math.min(first.timestamp, bars[0]?.timestamp ?? Infinity),
    end = Math.max(last.timestamp, (bars[bars.length - 1]?.timestamp ?? -Infinity) + barMs),
    span = end - start;
  const left = 155,
    right = w - 160,
    top = 322,
    bottom = h - 164;
  const prices = [...points.map((p) => p.price), ...bars.flatMap((b) => [b.high, b.low])];
  const min = Math.min(...prices),
    max = Math.max(...prices);
  const pad = Math.max((max - min) * 0.18, Math.abs(min) * 0.0001, 0.00001);
  const rawStep = (max - min + pad * 2) / 4;
  const scale = 10 ** Math.floor(Math.log10(rawStep));
  const step = (Math.ceil((rawStep / scale) * 2) * scale) / 2;
  const low = Math.floor((min - pad) / step) * step;
  const intervals = Math.ceil((max + pad - low) / step);
  const high = low + intervals * step;
  const priceFormat = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: min < 1 ? 5 : 4,
  });
  const priceText = (v: number) => (currency === 'USD' ? '$' : '') + priceFormat.format(v);
  const peak = Math.max(...points.map((p) => Math.abs(p.position)), 0.00001);
  const size = Math.max(...points.map((p) => p.quantity));
  const x = (v: number) => left + (right - left) * v;
  const y = (price: number) => bottom - ((bottom - top) * (price - low)) / (high - low);
  const areaY = (pos: number) => bottom - ((bottom - top) * 0.58 * Math.abs(pos)) / peak;
  const coords = points.map((p, i) => {
    const order = i / (points.length - 1);
    const fraction = span ? (p.timestamp - start) / span : order;
    return { x: x(fraction), y: y(p.price), at: 0.85 * eventIndex[i] / Math.max(1, events - 1) + 0.15 * order };
  });
  const bodyWidth = span ? Math.min(28, Math.max(1.5, ((right - left) * barMs * 0.62) / span)) : 0;
  const candleShapes = span
    ? bars.map((b) => ({
        start: x((b.timestamp - start) / span),
        center: x((b.timestamp + barMs / 2 - start) / span),
        high: y(b.high),
        low: y(b.low),
        top: y(Math.max(b.open, b.close)),
        bottom: y(Math.min(b.open, b.close)),
        up: b.close >= b.open,
      }))
    : [];
  const tickStep =
    [
      1000, 5000, 10000, 30000, 60000, 300000, 600000, 1800000, 3600000, 7200000, 14400000, 21600000,
      43200000, 86400000, 172800000, 604800000,
    ].find((v) => v >= span / 6) ?? Math.ceil(span / 6 / 86400000) * 86400000;
  const ticks =
    span >= 5000
      ? Array.from(
          { length: Math.floor((end - Math.ceil(start / tickStep) * tickStep) / tickStep) + 1 },
          (_, i) => {
            const date = new Date((Math.ceil(start / tickStep) + i) * tickStep);
            return {
              x: x((+date - start) / span),
              day: monthDay.format(date),
              time: date.toISOString().slice(11, span < 300000 ? 19 : 16),
            };
          },
        )
      : Array.from({ length: span ? 2 : 1 }, (_, i) => {
          const fraction = i;
          const date = new Date(start + span * fraction);
          return { x: x(fraction), day: monthDay.format(date), time: date.toISOString().slice(11, 19) };
        });
  const dates = first.date === last.date ? first.date : first.date + '   —   ' + last.date;
  return (ctx: Context, seconds: number) => {
    const progress = Math.min(1, seconds / motion);
    let n = 0;
    while (n + 1 < points.length && coords[n + 1].at <= progress) n++;
    const p = points[n],
      here = coords[n],
      next = coords[n + 1];
    const f = next ? (progress - here.at) / (next.at - here.at) : 0;
    const endX = here.x + (next ? (next.x - here.x) * f : 0);
    const endY = here.y + (next ? (next.y - here.y) * f : 0);
    function text(
      value: string,
      a: number,
      b: number,
      px: number,
      color: string,
      align: CanvasTextAlign = 'left',
      limit = w,
      weight = 700,
    ) {
      ctx.font = weight + ' ' + px + 'px Arial, sans-serif';
      ctx.textAlign = align;
      ctx.fillStyle = color;
      ctx.fillText(value, a, b, limit);
    }
    function line(a: number, b: number, c: number, d: number, color: string, width = 1.5) {
      ctx.beginPath();
      ctx.moveTo(a, b);
      ctx.lineTo(c, d);
      ctx.lineWidth = width;
      ctx.strokeStyle = color;
      ctx.stroke();
    }
    function circle(a: number, b: number, r: number, color: string, edge = theme.background) {
      ctx.beginPath();
      ctx.arc(a, b, r, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = edge;
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }
    ctx.fillStyle = theme.background;
    ctx.fillRect(0, 0, w, h);
    text(symbol + ' Trade', left, 87, 65, theme.white, 'left', w - 650);
    if (theme.brand) text(theme.brand, right, 78, 34, theme.cyan, 'right');
    text(dates + '    /    EXECUTION REPLAY', left, 131, 25, theme.muted);
    const cols = [left, w * 0.34, w * 0.55, w * 0.745];
    ['NET P&L  ·  ' + currency, 'POSITION', 'AVG COST', 'LATEST EXECUTION'].forEach((s, i) =>
      text(s, cols[i], 181, 21, theme.muted),
    );
    text(money.format(p.net), left, 229, 43, p.net < 0 ? theme.sell : theme.buy, 'left', cols[1] - left - 25);
    text(number.format(p.position) + ' ' + unit, cols[1], 229, 37, theme.position, 'left', w * 0.19);
    text(p.position ? priceText(p.average) : '—', cols[2], 229, 39, theme.avg, 'left', w * 0.18);
    text(monthDay.format(p.timestamp) + '  ' + p.time, cols[3], 229, 34, theme.cyan, 'left', right - cols[3]);
    const legend = [
      ['BUY', theme.buy],
      ['SELL', theme.sell],
      ['AVG COST', theme.avg],
      ['EXECUTION PRICE', theme.white],
      ['POSITION SIZE', theme.position],
    ];
    legend.forEach(([label, color], i) => {
      const a = left + [0, 0.13, 0.26, 0.47, 0.76][i] * (right - left);
      if (i < 2) circle(a + 9, 275, 10, color);
      else {
        if (i === 2) ctx.setLineDash([9, 5]);
        line(a, 275, a + 36, 275, color, i === 4 ? 12 : 5);
        ctx.setLineDash([]);
      }
      text(label, a + (i < 2 ? 29 : 48), 283, 23, color);
    });
    for (let i = 0; i <= intervals; i++) {
      const price = low + step * i;
      line(left, y(price), right, y(price), theme.grid);
      text(number.format(price), left - 20, y(price) + 8, 23, theme.muted, 'right', left - 30, 500);
    }
    for (const value of [0, peak / 2, peak]) {
      text(
        number.format(value),
        right + 18,
        areaY(value) + 7,
        22,
        theme.position,
        'left',
        w - right - 25,
        500,
      );
    }
    for (const tick of ticks) {
      ctx.setLineDash([3, 6]);
      line(tick.x, top, tick.x, bottom, theme.grid);
      ctx.setLineDash([]);
      text(tick.day, tick.x, bottom + 39, 23, theme.muted, 'center');
      text(tick.time, tick.x, bottom + 68, 22, theme.muted, 'center', 170, 500);
    }
    ctx.beginPath();
    ctx.moveTo(coords[0].x, bottom);
    for (let i = 0; i <= n; i++) {
      ctx.lineTo(coords[i].x, areaY(points[i].position));
      ctx.lineTo(i === n ? endX : coords[i + 1].x, areaY(points[i].position));
    }
    ctx.lineTo(endX, bottom);
    ctx.closePath();
    ctx.fillStyle = theme.position + '50';
    ctx.fill();
    ctx.strokeStyle = theme.position + '91';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top, right - left, bottom - top);
    ctx.clip();
    for (const c of candleShapes) {
      if (progress < 1 && c.start > endX) break;
      line(c.center, c.high, c.center, c.low, theme.candle, 1.5);
      const height = Math.max(1.5, c.bottom - c.top);
      ctx.fillStyle = c.up ? theme.background : theme.candle + 'd0';
      ctx.fillRect(c.center - bodyWidth / 2, c.top, bodyWidth, height);
      ctx.strokeStyle = theme.candle;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(c.center - bodyWidth / 2, c.top, bodyWidth, height);
    }
    ctx.restore();
    ctx.setLineDash([14, 9]);
    for (let i = 0; i <= n; i++) {
      if (!points[i].position) continue;
      const a = y(points[i].average);
      line(coords[i].x, a, i === n ? endX : coords[i + 1].x, a, theme.avg, 4);
      if (i < n && points[i + 1].position)
        line(coords[i + 1].x, a, coords[i + 1].x, y(points[i + 1].average), theme.avg, 4);
    }
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(coords[0].x, coords[0].y);
    for (let i = 1; i <= n; i++) ctx.lineTo(coords[i].x, coords[i].y);
    ctx.lineTo(endX, endY);
    ctx.strokeStyle = theme.white;
    ctx.lineWidth = 4;
    ctx.lineJoin = 'round';
    ctx.stroke();
    for (let i = 0; i <= n; i++) {
      const dot = coords[i],
        color = points[i].buy ? theme.buy : theme.sell;
      const r = Math.max(6, 21 * Math.sqrt(points[i].quantity / size));
      if (i === n && progress < 1)
        circle(dot.x, dot.y, r + 8 + 5 * Math.sin(seconds * 7), color + '25', color + '99');
      circle(dot.x, dot.y, r, color);
    }
    const label = (p.buy ? 'BUY  ' : 'SELL  ') + number.format(p.quantity) + ' @ ' + priceText(p.price);
    const tagX = Math.min(right - 202, Math.max(left + 202, here.x));
    const tagY = here.y < top + 82 ? here.y + 60 : here.y - 55;
    ctx.beginPath();
    ctx.roundRect(tagX - 202, tagY - 24, 404, 48, 10);
    ctx.fillStyle = theme.background;
    ctx.fill();
    ctx.strokeStyle = p.buy ? theme.buy : theme.sell;
    ctx.stroke();
    text(label, tagX, tagY + 9, 26, theme.white, 'center', 380);
    text(
      (bars.length ? candles!.minutes + '-min candles' : 'Execution prices only') +
        '   •   Net of fees, marked at each fill   •   ' + p.zone + '   •   ' + currency,
      left,
      h - 36,
      23,
      theme.muted,
      'left',
      right - left,
      500,
    );
  };
}
