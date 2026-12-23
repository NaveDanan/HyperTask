import * as React from 'react';
import { animate, motion, useReducedMotion } from 'motion/react';
import { cn, format as formats } from '../HyperTheatreFormat';
import { hyperRtl } from '../HyperTheatreState';
import { CardContext } from './HyperTheatreLayout';
import { Icon } from './HyperTheatreSlots';

type Div = React.HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, unknown>;
type Formatter = ((value: number) => React.ReactNode) | 'number' | 'currency' | 'percent' | Intl.NumberFormatOptions | undefined;

function formatWith(format: Formatter, value: number, decimals: number) {
  if (typeof format === 'function') { const out = format(value); return typeof out === 'string' || typeof out === 'number' ? String(out) : formats.number(value); }
  if (format === 'currency') return formats.currency(value);
  if (format === 'percent') return formats.percent(value, decimals > 2 ? 1 : 0);
  if (format && typeof format === 'object') return formats.number(value, format);
  return formats.number(value, { maximumFractionDigits: decimals, minimumFractionDigits: decimals });
}

const decimalsOf = (value: number) => (Number.isInteger(value) ? 0 : Math.min(2, (String(value).split('.')[1] ?? '').length));

/** A number that springs from its previous value to the new one. */
export function CountUp({ value, format, className, ...rest }: { value: number; format?: Formatter } & React.HTMLAttributes<HTMLSpanElement>) {
  const ref = React.useRef<HTMLSpanElement>(null);
  const previous = React.useRef(0);
  const reduced = useReducedMotion();
  const target = Number(value) || 0;
  const decimals = decimalsOf(target);
  const formatRef = React.useRef(format);
  formatRef.current = format;
  const running = React.useRef(false);
  React.useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const from = previous.current;
    previous.current = target;
    const paint = (current: number) => { element.textContent = formatWith(formatRef.current, decimals ? current : Math.round(current), decimals); };
    if (reduced || from === target || typeof requestAnimationFrame !== 'function') { paint(target); return; }
    paint(from);
    running.current = true;
    const controls = animate(from, target, { duration: Math.min(1.4, 0.6 + Math.log10(1 + Math.abs(target - from)) * 0.2), ease: [0.16, 1, 0.3, 1], onUpdate: paint, onComplete: () => { running.current = false; paint(target); } });
    return () => { running.current = false; controls.stop(); };
  }, [target, decimals, reduced]);
  // A new formatter with the same value (say, another currency) repaints; a running count uses it on its next frame.
  React.useLayoutEffect(() => {
    if (!running.current && ref.current) ref.current.textContent = formatWith(format, decimals ? target : Math.round(target), decimals);
  }, [format]);
  return <span ref={ref} className={cn('hy-count', className)} {...rest} />;
}

export interface StatProps extends Omit<Div, 'children'> { label: React.ReactNode; value: React.ReactNode; delta?: React.ReactNode; icon?: string }

/** A key figure: label, big value (counts up when numeric), optional delta and icon. */
export function Stat({ label, value, delta, icon, className, ...rest }: StatProps) {
  const inCard = React.useContext(CardContext);
  const trend = typeof delta === 'number' ? Math.sign(delta) : typeof delta === 'string' ? (/^\s*[-−–]/.test(delta) ? -1 : /^\s*\+/.test(delta) ? 1 : 0) : 0;
  const deltaText = typeof delta === 'number' ? `${delta > 0 ? '+' : ''}${formats.number(delta)}` : delta;
  return (
    <div className={cn('hy-stat', className)} data-flat={inCard ? '' : undefined} data-hyper-kind="Stat" {...rest}>
      <div className="hy-stat__top">
        <span className="hy-stat__label" dir="auto">{label}</span>
        {icon ? <span className="hy-stat__icon"><Icon name={icon} size={18} /></span> : null}
      </div>
      <div className="hy-stat__value">{typeof value === 'number' ? <CountUp value={value} /> : value}</div>
      {delta !== undefined && delta !== null && delta !== '' ? (
        <span className="hy-stat__delta" data-trend={trend > 0 ? 'up' : trend < 0 ? 'down' : 'flat'}>
          {trend ? <Icon name={trend > 0 ? 'arrow-up-right' : 'arrow-down-right'} size={14} /> : null}{deltaText}
        </span>
      ) : null}
    </div>
  );
}

export function Badge({ tone = 'neutral', className, ...rest }: React.HTMLAttributes<HTMLSpanElement> & { tone?: 'neutral' | 'accent' | 'success' | 'warning' | 'danger' }) {
  return <span className={cn('hy-badge', className)} data-tone={tone} data-hyper-kind="Badge" {...rest} />;
}

export function Progress({ value, max = 100, label, className, ...rest }: Omit<Div, 'children'> & { value: number; max?: number; label?: React.ReactNode }) {
  const ratio = Math.max(0, Math.min(1, (Number(value) || 0) / (Number(max) || 100)));
  const percent = Math.round(ratio * 100);
  return (
    <div className={cn('hy-progress', className)} data-hyper-kind="Progress" {...rest}>
      {label !== undefined ? <div className="hy-progress__head"><span dir="auto">{label}</span><span className="hy-progress__value">{formats.percent(ratio)}</span></div> : null}
      <div className="hy-progress__track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={typeof label === 'string' ? label : undefined}>
        <motion.div className="hy-progress__fill" initial={{ width: '0%' }} animate={{ width: `${ratio * 100}%` }} transition={{ type: 'spring', stiffness: 90, damping: 20 }} />
      </div>
    </div>
  );
}

/** Circular progress with a gradient stroke and the percentage in the middle. */
export function Ring({ value, max = 100, size = 120, label, className, children, ...rest }: Div & { value: number; max?: number; size?: number; label?: React.ReactNode }) {
  const ratio = Math.max(0, Math.min(1, (Number(value) || 0) / (Number(max) || 100)));
  const dimension = Math.max(48, Math.min(320, Number(size) || 120));
  const stroke = Math.max(6, dimension * 0.085);
  const radius = (dimension - stroke) / 2;
  const id = React.useId().replace(/:/g, '');
  const circumference = 2 * Math.PI * radius;
  return (
    <div className={cn('hy-ring', className)} style={{ '--size': `${dimension}px` } as React.CSSProperties} data-hyper-kind="Ring" {...rest}>
      <div className="hy-ring__dial" role="img" aria-label={`${typeof label === 'string' ? label + ' ' : ''}${formats.percent(ratio)}`}>
        <svg viewBox={`0 0 ${dimension} ${dimension}`} width={dimension} height={dimension} style={{ transform: hyperRtl() ? 'scaleX(-1) rotate(-90deg)' : 'rotate(-90deg)' }}>
          <defs>
            <linearGradient id={`${id}-g`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="var(--hy-accent)" /><stop offset="1" stopColor="var(--hy-accent-2)" />
            </linearGradient>
          </defs>
          <circle cx={dimension / 2} cy={dimension / 2} r={radius} fill="none" className="hy-ring__track" strokeWidth={stroke} />
          <motion.circle cx={dimension / 2} cy={dimension / 2} r={radius} fill="none" stroke={`url(#${id}-g)`} strokeWidth={stroke} strokeLinecap="round"
            strokeDasharray={circumference} initial={{ strokeDashoffset: circumference }} animate={{ strokeDashoffset: circumference * (1 - ratio) }}
            transition={{ type: 'spring', stiffness: 60, damping: 18 }} />
        </svg>
        <span className="hy-ring__center">{children ?? <CountUp value={Math.round(ratio * 100)} format={(n: number) => formats.percent(n / 100)} />}</span>
      </div>
      {label !== undefined ? <span className="hy-ring__label" dir="auto">{label}</span> : null}
    </div>
  );
}

export function Empty({ title, hint, icon = 'sparkles', action, className, ...rest }: Omit<Div, 'title'> & { title: React.ReactNode; hint?: React.ReactNode; icon?: string; action?: React.ReactNode }) {
  return (
    <div className={cn('hy-empty', className)} data-hyper-kind="Empty" {...rest}>
      <div className="hy-empty__art" aria-hidden="true"><span className="hy-empty__glow" /><Icon name={icon} size={28} /></div>
      <h3 className="hy-empty__title" dir="auto">{title}</h3>
      {hint ? <p className="hy-empty__hint" dir="auto">{hint}</p> : null}
      {action ? <div className="hy-empty__action">{action}</div> : null}
    </div>
  );
}

/** Fades and rises into view once. `delay` in seconds (values above 10 are read as milliseconds). */
export function Reveal({ delay = 0, className, children, ...rest }: Div & { delay?: number }) {
  const seconds = Number(delay) > 10 ? Number(delay) / 1000 : Number(delay) || 0;
  const visible = { opacity: 1, y: 0, filter: 'blur(0px)' };
  const inView = typeof IntersectionObserver === 'function';
  return (
    <motion.div className={cn('hy-reveal', className)} initial={{ opacity: 0, y: 18, filter: 'blur(6px)' }}
      {...(inView ? { whileInView: visible, viewport: { once: true, margin: '0px 0px -8% 0px' } } : { animate: visible })}
      transition={{ delay: seconds }} {...(rest as Record<string, unknown>)}>
      {children}
    </motion.div>
  );
}
