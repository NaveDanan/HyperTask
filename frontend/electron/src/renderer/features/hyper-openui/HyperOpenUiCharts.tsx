import { cn } from '@/lib/utils';
import { useI18nStore, useTr } from '@/i18n';

const PALETTE = [
  'var(--chart-1, var(--primary, #2563eb))',
  'var(--chart-2, #16a34a)',
  'var(--chart-3, #d97706)',
  'var(--chart-4, #7c3aed)',
  'var(--chart-5, #db2777)',
];

const SAFE_COLOR = /^(#[0-9a-fA-F]{3,8}|(?:rgb|hsl|oklch)a?\([\d\s.,/%+-]+\)|var\(--[a-zA-Z0-9_-]+\))$/;

function seriesColor(color: string | undefined, index: number): string {
  if (color && SAFE_COLOR.test(color.trim())) return color.trim();
  return PALETTE[index % PALETTE.length]!;
}

function formatAxisNumber(value: number): string {
  const locale = useI18nStore.getState().locale;
  if (locale !== 'en-US') return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
  if (!Number.isFinite(value)) return '0';
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export interface HyperOpenUiBarChartProps {
  labels: string[];
  series: Array<{ name: string; data: number[]; color?: string }>;
  title?: string;
  horizontal?: boolean;
  className?: string;
}

export function HyperOpenUiBarChart({ labels, series, title, horizontal, className }: HyperOpenUiBarChartProps) {
  const { tr } = useTr();
  const safeLabels = Array.isArray(labels) ? labels : [];
  const safeSeries = Array.isArray(series) ? series : [];
  const allValues = safeSeries.flatMap(s => (Array.isArray(s.data) ? s.data : [])).filter(Number.isFinite);
  const maxValue = Math.max(0, ...allValues, 1);

  if (!safeLabels.length || !safeSeries.length) {
    return (
      <div className={cn('rounded-lg border border-border bg-card p-3 text-xs text-muted-foreground', className)}>
        {title && <p className="mb-1 font-medium text-foreground">{title}</p>}{tr('hyperOpenBot.interactive.noChartDataAvailable')}</div>
    );
  }

  if (horizontal) {
    return (
      <div className={cn('grid min-w-0 gap-2 rounded-lg border border-border bg-card p-3', className)}>
        {title && <h4 className="text-sm font-medium text-foreground">{title}</h4>}
        <div className="grid gap-2" role="img" aria-label={title ? tr('hyperOpenBot.interactive.namedBarChart', { namedArgs: { title } }) : tr('hyperOpenBot.interactive.barChart')}>
          {safeLabels.map((label, rowIndex) => (
            <div key={`${label}-${rowIndex}`} className="grid gap-1">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="truncate text-foreground">{label}</span>
                <span className="tabular-nums text-muted-foreground">
                  {safeSeries.map(s => formatAxisNumber(s.data?.[rowIndex] ?? 0)).join(' / ')}
                </span>
              </div>
              <div className="grid gap-1">
                {safeSeries.map((s, seriesIndex) => {
                  const val = Math.max(0, Number.isFinite(s.data?.[rowIndex]) ? s.data[rowIndex]! : 0);
                  const pct = Math.min(100, (val / maxValue) * 100);
                  return (
                    <div key={`${s.name}-${seriesIndex}`} className="h-2 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{ width: `${pct}%`, backgroundColor: seriesColor(s.color, seriesIndex) }}
                        title={`${s.name}: ${val}`}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        {safeSeries.length > 1 && <ChartLegend items={safeSeries.map((s, i) => ({ label: s.name, color: seriesColor(s.color, i) }))} />}
      </div>
    );
  }

  const width = 440;
  const height = 210;
  const pad = { top: 14, right: 12, bottom: 32, left: 40 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const groupW = plotW / safeLabels.length;
  const groupPad = Math.min(12, groupW * 0.2);
  const barW = Math.max(4, (groupW - groupPad) / safeSeries.length - 2);
  const ticks = [0, 0.25, 0.5, 0.75, 1];

  return (
    <div className={cn('grid min-w-0 gap-2 rounded-lg border border-border bg-card p-3', className)}>
      {title && <h4 className="text-sm font-medium text-foreground">{title}</h4>}
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-auto w-full overflow-visible"
        role="img"
        aria-label={title ? tr('hyperOpenBot.interactive.namedBarChart', { namedArgs: { title } }) : tr('hyperOpenBot.interactive.barChart')}
      >
        {ticks.map(t => {
          const y = pad.top + plotH * (1 - t);
          return (
            <g key={t}>
              <line x1={pad.left} y1={y} x2={width - pad.right} y2={y} stroke="var(--border)" strokeDasharray={t === 0 ? undefined : '2 3'} strokeWidth="1" />
              <text x={pad.left - 6} y={y + 3} textAnchor="end" fontSize="10" fill="var(--muted-foreground)">
                {formatAxisNumber(maxValue * t)}
              </text>
            </g>
          );
        })}
        {safeLabels.map((label, idx) => {
          const gx = pad.left + idx * groupW + groupPad / 2;
          return (
            <g key={`${label}-${idx}`}>
              {safeSeries.map((s, sIdx) => {
                const raw = s.data?.[idx] ?? 0;
                const val = Math.max(0, Number.isFinite(raw) ? raw : 0);
                const h = (val / maxValue) * plotH;
                const x = gx + sIdx * (barW + 2);
                const y = pad.top + plotH - h;
                return (
                  <rect
                    key={`${s.name}-${sIdx}`}
                    x={x}
                    y={y}
                    width={barW}
                    height={Math.max(0, h)}
                    rx="3"
                    fill={seriesColor(s.color, sIdx)}
                  >
                    <title>{`${label} · ${s.name}: ${val}`}</title>
                  </rect>
                );
              })}
              <text
                x={pad.left + idx * groupW + groupW / 2}
                y={height - 10}
                textAnchor="middle"
                fontSize="10"
                fill="var(--muted-foreground)"
              >
                {label.length > 12 ? `${label.slice(0, 11)}…` : label}
              </text>
            </g>
          );
        })}
      </svg>
      {safeSeries.length > 1 && <ChartLegend items={safeSeries.map((s, i) => ({ label: s.name, color: seriesColor(s.color, i) }))} />}
    </div>
  );
}

export interface HyperOpenUiLineChartProps {
  labels: string[];
  series: Array<{ name: string; data: number[]; color?: string }>;
  title?: string;
  area?: boolean;
  className?: string;
}

export function HyperOpenUiLineChart({ labels, series, title, area, className }: HyperOpenUiLineChartProps) {
  const { tr } = useTr();
  const safeLabels = Array.isArray(labels) ? labels : [];
  const safeSeries = Array.isArray(series) ? series : [];
  const allValues = safeSeries.flatMap(s => (Array.isArray(s.data) ? s.data : [])).filter(Number.isFinite);
  if (!safeLabels.length || !safeSeries.length || !allValues.length) {
    return (
      <div className={cn('rounded-lg border border-border bg-card p-3 text-xs text-muted-foreground', className)}>
        {title && <p className="mb-1 font-medium text-foreground">{title}</p>}{tr('hyperOpenBot.interactive.noChartDataAvailable')}</div>
    );
  }

  const minVal = Math.min(0, ...allValues);
  const maxVal = Math.max(...allValues, minVal + 1);
  const span = maxVal - minVal || 1;
  const width = 440;
  const height = 210;
  const pad = { top: 14, right: 16, bottom: 32, left: 40 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const stepX = safeLabels.length > 1 ? plotW / (safeLabels.length - 1) : 0;
  const xAt = (i: number) => (safeLabels.length > 1 ? pad.left + i * stepX : pad.left + plotW / 2);
  const yAt = (v: number) => pad.top + plotH - ((v - minVal) / span) * plotH;
  const baselineY = yAt(Math.max(minVal, 0));
  const ticks = [0, 0.25, 0.5, 0.75, 1];

  return (
    <div className={cn('grid min-w-0 gap-2 rounded-lg border border-border bg-card p-3', className)}>
      {title && <h4 className="text-sm font-medium text-foreground">{title}</h4>}
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-auto w-full overflow-visible"
        role="img"
        aria-label={title ? tr('hyperOpenBot.interactive.namedLineChart', { namedArgs: { title } }) : tr('hyperOpenBot.interactive.lineChart')}
      >
        {ticks.map(t => {
          const val = minVal + span * t;
          const y = yAt(val);
          return (
            <g key={t}>
              <line x1={pad.left} y1={y} x2={width - pad.right} y2={y} stroke="var(--border)" strokeDasharray={t === 0 ? undefined : '2 3'} strokeWidth="1" />
              <text x={pad.left - 6} y={y + 3} textAnchor="end" fontSize="10" fill="var(--muted-foreground)">
                {formatAxisNumber(val)}
              </text>
            </g>
          );
        })}
        {safeSeries.map((s, sIdx) => {
          const color = seriesColor(s.color, sIdx);
          const pts = safeLabels.map((label, idx) => {
            const raw = s.data?.[idx];
            const val = Number.isFinite(raw) ? raw! : 0;
            return { x: xAt(idx), y: yAt(val), val, label };
          });
          const linePath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
          const areaPath = pts.length > 1
            ? `${linePath} L ${pts.at(-1)!.x.toFixed(1)} ${baselineY.toFixed(1)} L ${pts[0]!.x.toFixed(1)} ${baselineY.toFixed(1)} Z`
            : '';
          return (
            <g key={`${s.name}-${sIdx}`}>
              {area && areaPath && <path d={areaPath} fill={color} fillOpacity="0.14" />}
              <path d={linePath} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              {pts.map((p, i) => (
                <circle key={i} cx={p.x} cy={p.y} r="3" fill={color}>
                  <title>{`${p.label} · ${s.name}: ${p.val}`}</title>
                </circle>
              ))}
            </g>
          );
        })}
        {safeLabels.map((label, idx) => (
          <text key={`${label}-${idx}`} x={xAt(idx)} y={height - 10} textAnchor="middle" fontSize="10" fill="var(--muted-foreground)">
            {label.length > 10 ? `${label.slice(0, 9)}…` : label}
          </text>
        ))}
      </svg>
      {safeSeries.length > 1 && <ChartLegend items={safeSeries.map((s, i) => ({ label: s.name, color: seriesColor(s.color, i) }))} />}
    </div>
  );
}

export interface HyperOpenUiPieChartProps {
  slices: Array<{ label: string; value: number; color?: string }>;
  title?: string;
  donut?: boolean;
  className?: string;
}

export function HyperOpenUiPieChart({ slices, title, donut, className }: HyperOpenUiPieChartProps) {
  const { tr } = useTr();
  const safeSlices = (Array.isArray(slices) ? slices : []).filter(slice => Number.isFinite(slice.value) && slice.value > 0);
  const total = safeSlices.reduce((sum, slice) => sum + slice.value, 0);

  if (!safeSlices.length || total <= 0) {
    return (
      <div className={cn('rounded-lg border border-border bg-card p-3 text-xs text-muted-foreground', className)}>
        {title && <p className="mb-1 font-medium text-foreground">{title}</p>}{tr('hyperOpenBot.interactive.noChartDataAvailable')}</div>
    );
  }

  const size = 160;
  const cx = size / 2;
  const cy = size / 2;
  const r = 68;
  const innerR = donut ? 40 : 0;

  let cursor = -Math.PI / 2;
  const arcs = safeSlices.map((slice, index) => {
    const fraction = slice.value / total;
    const angle = fraction * Math.PI * 2;
    const start = cursor;
    const end = cursor + angle;
    cursor = end;
    const color = seriesColor(slice.color, index);
    if (safeSlices.length === 1) {
      return { slice, color, fullCircle: true as const, path: '', pct: 100 };
    }
    const largeArc = angle > Math.PI ? 1 : 0;
    const x1 = cx + r * Math.cos(start);
    const y1 = cy + r * Math.sin(start);
    const x2 = cx + r * Math.cos(end);
    const y2 = cy + r * Math.sin(end);
    let path: string;
    if (innerR > 0) {
      const ix1 = cx + innerR * Math.cos(end);
      const iy1 = cy + innerR * Math.sin(end);
      const ix2 = cx + innerR * Math.cos(start);
      const iy2 = cy + innerR * Math.sin(start);
      path = `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} L ${ix1.toFixed(2)} ${iy1.toFixed(2)} A ${innerR} ${innerR} 0 ${largeArc} 0 ${ix2.toFixed(2)} ${iy2.toFixed(2)} Z`;
    } else {
      path = `M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`;
    }
    return { slice, color, fullCircle: false as const, path, pct: Math.round(fraction * 100) };
  });

  return (
    <div className={cn('grid min-w-0 gap-3 rounded-lg border border-border bg-card p-3', className)}>
      {title && <h4 className="text-sm font-medium text-foreground">{title}</h4>}
      <div className="flex flex-wrap items-center gap-4">
        <svg
          viewBox={`0 0 ${size} ${size}`}
          className="size-36 shrink-0"
          role="img"
          aria-label={title ? tr(donut ? 'hyperOpenBot.interactive.namedDonutChart' : 'hyperOpenBot.interactive.namedPieChart', { namedArgs: { title } }) : tr('hyperOpenBot.interactive.pieChart')}
        >
          {arcs.map((arc, i) =>
            arc.fullCircle ? (
              <g key={i}>
                <circle cx={cx} cy={cy} r={r} fill={arc.color}>
                  <title>{`${arc.slice.label}: ${arc.slice.value} (100%)`}</title>
                </circle>
                {innerR > 0 && <circle cx={cx} cy={cy} r={innerR} fill="var(--card)" />}
              </g>
            ) : (
              <path key={i} d={arc.path} fill={arc.color} stroke="var(--card)" strokeWidth="1.5">
                <title>{`${arc.slice.label}: ${arc.slice.value} (${arc.pct}%)`}</title>
              </path>
            ),
          )}
          {donut && (
            <text x={cx} y={cy + 4} textAnchor="middle" fontSize="14" fontWeight="600" fill="var(--foreground)">
              {formatAxisNumber(total)}
            </text>
          )}
        </svg>
        <ul className="m-0 grid min-w-0 flex-1 list-none gap-1.5 p-0 text-xs">
          {arcs.map((arc, i) => (
            <li key={`${arc.slice.label}-${i}`} className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="size-2.5 shrink-0 rounded-xs" style={{ backgroundColor: arc.color }} aria-hidden />
                <span className="truncate text-foreground">{arc.slice.label}</span>
              </span>
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {formatAxisNumber(arc.slice.value)} ({arc.pct}%)
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function ChartLegend({ items }: { items: Array<{ label: string; color: string }> }) {
  return (
    <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
      {items.map((item, idx) => (
        <span key={`${item.label}-${idx}`} className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-xs" style={{ backgroundColor: item.color }} aria-hidden />
          <span>{item.label}</span>
        </span>
      ))}
    </div>
  );
}
