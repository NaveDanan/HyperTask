import * as React from 'react';
import { motion } from 'motion/react';
import { cn, format } from '../HyperTheatreFormat';
import { hyperHebrew, hyperRtl } from '../HyperTheatreState';

/** Animated SVG charts drawn in world colours, mirrored in RTL, with a hidden data table for screen readers. */
type Row = { label: string; value: number };
export interface ChartProps extends Omit<React.HTMLAttributes<HTMLElement>, 'children'> {
  type?: 'bar' | 'line' | 'area' | 'donut'; data: { label: React.ReactNode; value: number }[]; height?: number; label: string;
}

const PALETTE = ['var(--hy-accent)', 'var(--hy-accent-2)', 'var(--hy-success)', 'var(--hy-warning)', 'var(--hy-danger)', 'var(--hy-a-300)', 'var(--hy-a-800)', 'var(--hy-n-400)'];

function useWidth<T extends HTMLElement>(fallback: number): [React.RefObject<T | null>, number] {
  const ref = React.useRef<T>(null);
  const [width, setWidth] = React.useState(fallback);
  React.useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => { const next = Math.round(element.getBoundingClientRect().width); if (next > 0) setWidth(next); };
    measure();
    if (typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

function niceMax(value: number) {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const n = value / power;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * power;
}

/** Monotone cubic path through points (no overshoot). */
function smooth(points: [number, number][]) {
  if (points.length < 2) return points.length ? `M${points[0][0]},${points[0][1]}` : '';
  const n = points.length, dx: number[] = [], slope: number[] = [], tangent: number[] = [];
  for (let i = 0; i < n - 1; i++) { dx[i] = points[i + 1][0] - points[i][0]; slope[i] = (points[i + 1][1] - points[i][1]) / (dx[i] || 1); }
  tangent[0] = slope[0]; tangent[n - 1] = slope[n - 2];
  for (let i = 1; i < n - 1; i++) tangent[i] = slope[i - 1] * slope[i] <= 0 ? 0 : (3 * (dx[i - 1] + dx[i])) / ((2 * dx[i] + dx[i - 1]) / slope[i - 1] + (dx[i] + 2 * dx[i - 1]) / slope[i]);
  let d = `M${points[0][0]},${points[0][1]}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += `C${points[i][0] + h},${points[i][1] + tangent[i] * h} ${points[i + 1][0] - h},${points[i + 1][1] - tangent[i + 1] * h} ${points[i + 1][0]},${points[i + 1][1]}`;
  }
  return d;
}

const short = (text: string, room: number) => { const max = Math.max(2, Math.floor(room / 7)); return text.length > max ? `${text.slice(0, max - 1)}…` : text; };

export function Chart({ type = 'bar', data, height = 220, label, className, ...rest }: ChartProps) {
  const rows: Row[] = (Array.isArray(data) ? data : []).filter(Boolean).map(row => ({ label: String(row.label ?? ''), value: Number(row.value) || 0 }));
  const [ref, width] = useWidth<HTMLElement>(480);
  const [hovered, setHover] = React.useState<number | null>(null);
  // The data can shrink under the pointer: a row that is gone is not hovered.
  const hover = hovered !== null && hovered < rows.length ? hovered : null;
  const id = React.useId().replace(/:/g, '');
  const rtl = hyperRtl();
  const chartHeight = Math.max(120, Math.min(640, Number(height) || 220));
  const kind = (['bar', 'line', 'area', 'donut'] as const).includes(type) ? type : 'bar';
  // A wide donut sits in half the figure (the legend takes the rest), so its drawing space is that half.
  const plotWidth = kind === 'donut' && rows.length && width >= 420 ? Math.round(width / 2) : width;
  let body: React.ReactNode = null;
  let tip: { x: number; y: number; row: Row } | null = null;

  if (!rows.length) {
    body = <text x={width / 2} y={chartHeight / 2} textAnchor="middle" className="hy-chart__empty">{hyperHebrew() ? 'אין עדיין נתונים' : 'No data yet'}</text>;
  } else if (kind === 'donut') {
    const total = rows.reduce((sum, row) => sum + Math.max(0, row.value), 0);
    const size = Math.min(chartHeight, width < 420 ? width : width * 0.5);
    const cx = width < 420 ? width / 2 : size / 2 + 4, cy = chartHeight / 2;
    const thickness = Math.max(12, size * 0.13), radius = size / 2 - thickness / 2 - 4;
    const circumference = 2 * Math.PI * radius;
    const gap = rows.length > 1 ? Math.min(circumference * 0.012 + thickness * 0.9, circumference / rows.length / 2) : 0;
    let offset = 0;
    body = (
      <g>
        <g transform={`translate(${cx} ${cy}) rotate(-90) ${rtl ? 'scale(1 -1)' : ''}`}>
          <circle r={radius} fill="none" className="hy-chart__track" strokeWidth={thickness} />
          {rows.map((row, index) => {
            const length = (Math.max(0, row.value) / (total || 1)) * circumference;
            const visible = Math.max(0.001, length - gap);
            const start = offset;
            offset += length;
            return (
              <motion.circle key={index} r={radius} fill="none" stroke={PALETTE[index % PALETTE.length]} strokeWidth={hover === index ? thickness + 4 : thickness}
                strokeLinecap={rows.length > 1 && visible > thickness ? 'round' : 'butt'} style={{ opacity: hover === null || hover === index ? 1 : 0.4, transition: 'opacity .2s, stroke-width .2s' }}
                initial={{ strokeDasharray: `0 ${circumference}`, strokeDashoffset: -start - gap / 2 }}
                animate={{ strokeDasharray: `${visible} ${circumference}`, strokeDashoffset: -start - gap / 2 }}
                transition={{ delay: 0.08 * index, type: 'spring', stiffness: 70, damping: 18 }}
                onPointerEnter={() => setHover(index)} onPointerLeave={() => setHover(null)} />
            );
          })}
        </g>
        <text x={cx} y={cy - 2} textAnchor="middle" className="hy-chart__total">{format.number(hover === null ? total : rows[hover].value)}</text>
        <text x={cx} y={cy + 18} textAnchor="middle" className="hy-chart__caption">{hover === null ? label : short(rows[hover].label, radius * 1.4)}</text>
      </g>
    );
  } else {
    const max = niceMax(Math.max(...rows.map(row => row.value), 0));
    const min = Math.min(0, ...rows.map(row => row.value));
    const top = 18, bottom = 30, side = kind === 'bar' ? 6 : 14;
    const axis = 34;
    const left = rtl ? side : axis, right = rtl ? axis : side;
    const plot = { x: left, y: top, w: Math.max(40, width - left - right), h: chartHeight - top - bottom };
    const y = (value: number) => plot.y + plot.h - ((value - min) / (max - min || 1)) * plot.h;
    const slot = plot.w / rows.length;
    const x = (index: number) => {
      const i = rtl ? rows.length - 1 - index : index;
      return kind === 'bar' ? plot.x + slot * i + slot / 2 : plot.x + (rows.length === 1 ? plot.w / 2 : (plot.w * i) / (rows.length - 1));
    };
    const whole = rows.every(row => Number.isInteger(row.value));
    const ticks = [0, 0.5, 1].map(f => min + (max - min) * f).filter(tick => !whole || Number.isInteger(tick));
    const widest = Math.max(...rows.map(row => Math.min(row.label.length, 10))) * 6.6 + 10;
    const step = Math.max(1, Math.ceil(widest / Math.max(1, kind === 'bar' ? slot : plot.w / Math.max(1, rows.length - 1))));
    const grid = (
      <g className="hy-chart__grid">
        {ticks.map((tick, index) => (
          <g key={index}>
            <line x1={plot.x} x2={plot.x + plot.w} y1={y(tick)} y2={y(tick)} strokeDasharray={index === 0 ? undefined : '3 5'} />
            <text x={rtl ? plot.x + plot.w + 8 : plot.x - 8} y={y(tick) + 4} textAnchor={rtl ? 'start' : 'end'} className="hy-chart__tick">{format.number(tick, { notation: 'compact', maximumFractionDigits: 1 })}</text>
          </g>
        ))}
        {rows.map((row, index) => (index % step === 0 ? (
          <text key={index} x={x(index)} y={chartHeight - 9} textAnchor="middle" className="hy-chart__label">{short(row.label, slot * step)}</text>
        ) : null))}
      </g>
    );
    if (kind === 'bar') {
      const barWidth = Math.max(4, Math.min(56, slot * 0.62));
      const radius = Math.min(10, barWidth / 2.6);
      body = (
        <g>
          <defs>
            <linearGradient id={`${id}-bar`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--hy-accent)" /><stop offset="1" stopColor="color-mix(in oklab, var(--hy-accent) 70%, var(--hy-accent-2))" />
            </linearGradient>
          </defs>
          {grid}
          {rows.map((row, index) => {
            const x0 = x(index) - barWidth / 2, y0 = y(Math.max(0, row.value)), y1 = y(Math.min(0, row.value));
            const h = Math.max(1, y1 - y0), r = Math.min(radius, h);
            const d = row.value >= 0
              ? `M${x0},${y1}V${y0 + r}Q${x0},${y0} ${x0 + r},${y0}H${x0 + barWidth - r}Q${x0 + barWidth},${y0} ${x0 + barWidth},${y0 + r}V${y1}Z`
              : `M${x0},${y0}V${y1 - r}Q${x0},${y1} ${x0 + r},${y1}H${x0 + barWidth - r}Q${x0 + barWidth},${y1} ${x0 + barWidth},${y1 - r}V${y0}Z`;
            return (
              <g key={index} onPointerEnter={() => setHover(index)} onPointerLeave={() => setHover(null)}>
                <rect x={x(index) - slot / 2} y={plot.y} width={slot} height={plot.h} fill="transparent" />
                <motion.path d={d} fill={`url(#${id}-bar)`} style={{ transformBox: 'fill-box', transformOrigin: row.value >= 0 ? '50% 100%' : '50% 0%', opacity: hover === null || hover === index ? 1 : 0.45, transition: 'opacity .2s' }}
                  initial={{ scaleY: 0 }} animate={{ scaleY: 1 }} transition={{ delay: 0.035 * index, type: 'spring', stiffness: 120, damping: 16 }} />
                {rows.length <= 12 && slot > 30 && row.value !== 0 ? (
                  <motion.text x={x(index)} y={y0 - 6} textAnchor="middle" className="hy-chart__value" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.3 + 0.035 * index }}>
                    {format.number(row.value, { notation: 'compact', maximumFractionDigits: 1 })}
                  </motion.text>
                ) : null}
              </g>
            );
          })}
        </g>
      );
      if (hover !== null) tip = { x: x(hover), y: y(Math.max(0, rows[hover].value)), row: rows[hover] };
    } else {
      const points = rows.map((row, index) => [x(index), y(row.value)] as [number, number]).sort((a, b) => a[0] - b[0]);
      const line = smooth(points);
      const area = `${line}L${points[points.length - 1][0]},${y(Math.max(min, 0))}L${points[0][0]},${y(Math.max(min, 0))}Z`;
      const nearest = (event: React.PointerEvent<SVGRectElement>) => {
        const box = event.currentTarget.getBoundingClientRect();
        const px = ((event.clientX - box.left) / (box.width || 1)) * plot.w + plot.x;
        let best = 0;
        rows.forEach((_, index) => { if (Math.abs(x(index) - px) < Math.abs(x(best) - px)) best = index; });
        setHover(best);
      };
      body = (
        <g>
          <defs>
            <linearGradient id={`${id}-area`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--hy-accent)" stopOpacity={kind === 'area' ? 0.38 : 0.16} /><stop offset="1" stopColor="var(--hy-accent)" stopOpacity="0" />
            </linearGradient>
            <linearGradient id={`${id}-line`} x1={rtl ? '1' : '0'} y1="0" x2={rtl ? '0' : '1'} y2="0">
              <stop offset="0" stopColor="var(--hy-accent)" /><stop offset="1" stopColor="var(--hy-accent-2)" />
            </linearGradient>
          </defs>
          {grid}
          <motion.path d={area} fill={`url(#${id}-area)`} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.35, duration: 0.8 }} />
          <motion.path d={line} fill="none" stroke={`url(#${id}-line)`} strokeWidth={2.75} strokeLinecap="round" strokeLinejoin="round"
            initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 1.1, ease: [0.3, 0.7, 0.2, 1] }} />
          {hover !== null ? <line x1={x(hover)} x2={x(hover)} y1={plot.y} y2={plot.y + plot.h} className="hy-chart__guide" /> : null}
          {rows.map((row, index) => (
            <motion.circle key={index} cx={x(index)} cy={y(row.value)} r={hover === index ? 6 : rows.length <= 16 ? 3.5 : 0} className="hy-chart__dot"
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.6 + (0.5 * index) / rows.length }} />
          ))}
          <rect x={plot.x} y={plot.y} width={plot.w} height={plot.h} fill="transparent" onPointerMove={nearest} onPointerLeave={() => setHover(null)} />
        </g>
      );
      if (hover !== null) tip = { x: x(hover), y: y(rows[hover].value), row: rows[hover] };
    }
  }

  const legend = kind === 'donut' && rows.length ? (
    <ul className="hy-chart__legend">
      {rows.map((row, index) => (
        <li key={index} data-active={hover === index ? '' : undefined} onPointerEnter={() => setHover(index)} onPointerLeave={() => setHover(null)}>
          <i style={{ background: PALETTE[index % PALETTE.length] }} /><span dir="auto">{row.label}</span><b>{format.number(row.value)}</b>
        </li>
      ))}
    </ul>
  ) : null;

  return (
    <figure ref={ref as React.RefObject<HTMLElement>} className={cn('hy-chart', className)} data-type={kind} data-wide={kind === 'donut' && width >= 420 ? '' : undefined} data-hyper-kind="Chart" {...rest}>
      <div className="hy-chart__plot">
        <svg role="img" aria-label={label} width="100%" height={chartHeight} viewBox={`0 0 ${plotWidth} ${chartHeight}`} preserveAspectRatio="none" style={{ overflow: 'visible' }}>{body}</svg>
        {tip ? (
          <div className="hy-chart__tip" style={{ left: tip.x, top: tip.y }} role="presentation">
            <span dir="auto">{tip.row.label}</span><b>{format.number(tip.row.value)}</b>
          </div>
        ) : null}
      </div>
      {legend}
      <table className="hy-sr-only">
        <caption>{label}</caption>
        <tbody>{rows.map((row, index) => <tr key={index}><th scope="row">{row.label}</th><td>{row.value}</td></tr>)}</tbody>
      </table>
    </figure>
  );
}
