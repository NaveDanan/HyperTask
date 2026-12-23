import * as React from 'react';
import { motion } from 'motion/react';
import type { HyperTheatreBackdrop } from '@shared/HyperTheatre/HyperTheatreContract';
import { cn } from '../HyperTheatreFormat';
import { hyperHebrew, hyperText, hyperWorld, theatre } from '../HyperTheatreState';
import { hyperSetMuted, hyperSoundState } from '../HyperTheatreSound';
import { storeSnapshot, storeSubscribe } from '../HyperTheatreStore';
import { hyperCreateBackdrop, hyperReadColors, type HyperShaderPreset } from './HyperTheatreBackdrop';
import { HyperBoundary, HyperMissingSlot, Icon } from './HyperTheatreSlots';

type Div = React.HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, unknown>;

/** Tailwind spacing steps (4 = 16px) up to 12; larger numbers are pixels; strings are CSS lengths. */
export function hyperGap(gap: unknown, fallback: string): string {
  if (typeof gap === 'number' && Number.isFinite(gap)) return `${gap <= 12 ? gap * 4 : gap}px`;
  if (typeof gap === 'string' && gap) return /^\d+(\.\d+)?$/.test(gap) ? hyperGap(Number(gap), fallback) : gap;
  return fallback;
}

export const StageContext = React.createContext(false);
export const CardContext = React.createContext(false);

const BACKDROPS: readonly HyperTheatreBackdrop[] = ['aurora', 'mesh', 'grain', 'stars', 'waves', 'none'];
const seedOf = (text: string) => { let hash = 2166136261; for (const char of text) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619); return 20 + ((hash >>> 0) % 4000) / 10; };

function HyperBackdrop({ preset, mood }: { preset: HyperTheatreBackdrop; mood: number }) {
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const engine = React.useRef<ReturnType<typeof hyperCreateBackdrop>>(undefined);
  React.useEffect(() => {
    const element = canvas.current;
    if (!element || preset === 'none') return;
    const created = hyperCreateBackdrop(element, preset as HyperShaderPreset, seedOf(theatre.boot.meta.name || preset));
    if (!created) return;
    engine.current = created;
    created.setMood(mood);
    const update = () => created.setColors(hyperReadColors(element));
    update();
    created.onFirstFrame(() => { element.dataset.live = 'true'; });
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-world', 'style', 'class'] });
    return () => { observer.disconnect(); created.destroy(); engine.current = undefined; delete element.dataset.live; };
  }, [preset]);
  React.useEffect(() => { engine.current?.setMood(mood); }, [mood]);
  return (
    <div className="hy-backdrop" data-preset={preset} aria-hidden="true">
      {preset !== 'none' ? <canvas ref={canvas} className="hy-backdrop__gl" /> : null}
      <div className="hy-backdrop__veil" />
    </div>
  );
}

function HyperMuteButton() {
  const subscribe = React.useCallback((listener: () => void) => storeSubscribe('_sound', listener), []);
  React.useSyncExternalStore(subscribe, () => storeSnapshot('_sound'));
  const state = hyperSoundState();
  if (!state.used) return null;
  return (
    <motion.button type="button" className="hy-mute" initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }}
      aria-label={hyperText(state.muted ? 'unmute' : 'mute')} title={hyperText(state.muted ? 'unmute' : 'mute')} aria-pressed={state.muted}
      onClick={() => hyperSetMuted(!state.muted)}>
      <Icon name={state.muted ? 'volume-x' : 'volume-2'} size={18} />
    </motion.button>
  );
}

export interface StageProps extends Div { backdrop?: HyperTheatreBackdrop; mood?: number; width?: 'narrow' | 'normal' | 'wide' }

/** The page: a living world backdrop, a centred column and the sound toggle. Children stack with a gap. */
export function Stage({ backdrop, mood, width = 'normal', className, style, children, ...rest }: StageProps) {
  const nested = React.useContext(StageContext);
  const preset = backdrop && BACKDROPS.includes(backdrop) ? backdrop : hyperWorld().backdrop;
  const moodValue = typeof mood === 'number' && Number.isFinite(mood) ? Math.max(0, Math.min(1, mood)) : 0.4;
  if (nested) return <div className={cn('hy-stage__content', className)} data-width={width} style={style} {...rest}>{children}</div>;
  return (
    <StageContext.Provider value={true}>
      <div className="hy-stage" data-backdrop={preset} data-hyper-kind="Stage" style={{ '--hy-mood': moodValue } as React.CSSProperties} {...rest}>
        <HyperBackdrop preset={preset} mood={moodValue} />
        <main className={cn('hy-stage__content', className)} data-width={width} style={style}>{children}</main>
        <HyperMuteButton />
      </div>
    </StageContext.Provider>
  );
}

/** Text that rises word by word; other nodes rise as one piece. */
export function HyperWords({ children, delay = 0 }: { children: React.ReactNode; delay?: number }) {
  if (typeof children !== 'string') {
    return <motion.span className="hy-word" initial={{ opacity: 0, y: '0.3em', filter: 'blur(8px)' }} animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }} transition={{ delay }}>{children}</motion.span>;
  }
  const parts = children.split(/(\s+)/);
  let index = 0;
  return (
    <>
      {parts.map((part, key) => (/^\s+$/.test(part) || !part ? part : (
        <motion.span key={key} className="hy-word" initial={{ opacity: 0, y: '0.32em', filter: 'blur(8px)' }} animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
          transition={{ delay: delay + (index++) * 0.05 }}>{part}</motion.span>
      )))}
    </>
  );
}

const rise = (delay: number) => ({ initial: { opacity: 0, y: 14, filter: 'blur(6px)' }, animate: { opacity: 1, y: 0, filter: 'blur(0px)' }, transition: { delay } });

export interface HeroProps extends Omit<Div, 'title'> { title: React.ReactNode; subtitle?: React.ReactNode; kicker?: React.ReactNode; actions?: React.ReactNode }

/** Page opener: kicker, a large display title that rises word by word, subtitle and actions. */
export function Hero({ title, subtitle, kicker, actions, className, children, ...rest }: HeroProps) {
  const words = typeof title === 'string' ? title.split(/\s+/).length : 1;
  return (
    <header className={cn('hy-hero', className)} data-hyper-kind="Hero" {...rest}>
      {kicker ? <motion.span className="hy-hero__kicker" {...rise(0)}><span className="hy-hero__dot" />{kicker}</motion.span> : null}
      <h1 className="hy-hero__title" dir="auto"><HyperWords delay={kicker ? 0.08 : 0}>{title}</HyperWords></h1>
      {subtitle ? <motion.p className="hy-hero__subtitle" dir="auto" {...rise(0.12 + words * 0.05)}>{subtitle}</motion.p> : null}
      {actions ? <motion.div className="hy-hero__actions" {...rise(0.2 + words * 0.05)}>{actions}</motion.div> : null}
      {children}
    </header>
  );
}

export interface HyperTab { id: string; label: React.ReactNode; icon?: string; content?: React.ReactNode }
export interface TabsProps extends Omit<Div, 'onChange'> { tabs: HyperTab[]; value?: string; onChange?: (id: string) => void }

/** Pill tabs with a sliding indicator. Each panel has its own error boundary. */
export function Tabs({ tabs, value, onChange, className, ...rest }: TabsProps) {
  const list = Array.isArray(tabs) ? tabs.filter(tab => tab && tab.id !== undefined) : [];
  const [own, setOwn] = React.useState(() => String(list[0]?.id ?? ''));
  const active = String(value ?? own);
  const current = list.find(tab => String(tab.id) === active) ?? list[0];
  const id = React.useId();
  const refs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const select = (next: string) => { if (value === undefined) setOwn(next); onChange?.(next); };
  const onKey = (event: React.KeyboardEvent, index: number) => {
    const rtl = getComputedStyle(event.currentTarget).direction === 'rtl';
    const step = event.key === 'ArrowRight' ? (rtl ? -1 : 1) : event.key === 'ArrowLeft' ? (rtl ? 1 : -1) : event.key === 'Home' ? -index : event.key === 'End' ? list.length - 1 - index : 0;
    if (!step) return;
    event.preventDefault();
    const next = (index + step + list.length) % list.length;
    refs.current[next]?.focus();
    select(String(list[next].id));
  };
  return (
    <div className={cn('hy-tabs', className)} data-hyper-kind="Tabs" {...rest}>
      <div className="hy-tabs__list" role="tablist">
        {list.map((tab, index) => {
          const selected = current && String(tab.id) === String(current.id);
          return (
            <button key={String(tab.id)} ref={element => { refs.current[index] = element; }} type="button" role="tab" id={`${id}-tab-${index}`}
              aria-selected={Boolean(selected)} aria-controls={`${id}-panel`} tabIndex={selected ? 0 : -1} className="hy-tab"
              onClick={() => select(String(tab.id))} onKeyDown={event => onKey(event, index)}>
              {selected ? <motion.span layoutId={`${id}-pill`} className="hy-tab__pill" transition={{ type: 'spring', stiffness: 420, damping: 34 }} /> : null}
              {tab.icon ? <Icon name={tab.icon} size={16} /> : null}
              <span className="hy-tab__label">{tab.label}</span>
            </button>
          );
        })}
      </div>
      {current ? (
        <motion.div key={String(current.id)} id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-tab-${list.indexOf(current)}`} className="hy-tabs__panel"
          initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
          <HyperBoundary scope="tab">{current.content}</HyperBoundary>
        </motion.div>
      ) : null}
    </div>
  );
}

export interface CardProps extends Omit<Div, 'title'> { title?: React.ReactNode; actions?: React.ReactNode; tone?: 'plain' | 'raised' | 'accent' | 'glass' }

/** A surface. Tones: plain, raised, accent, glass. Has its own error boundary. */
export function Card({ title, actions, tone = 'plain', className, children, onClick, ...rest }: CardProps) {
  return (
    <div className={cn('hy-card', className)} data-tone={tone} data-clickable={onClick ? '' : undefined} data-hyper-kind="Card" onClick={onClick} {...rest}>
      {title || actions ? (
        <div className="hy-card__head">
          {title ? <h3 className="hy-card__title" dir="auto">{title}</h3> : <span />}
          {actions ? <div className="hy-card__actions">{actions}</div> : null}
        </div>
      ) : null}
      <CardContext.Provider value={true}>
        <HyperBoundary scope="card">{children}</HyperBoundary>
      </CardContext.Provider>
    </div>
  );
}

export function Stack({ gap, className, style, ...rest }: Div & { gap?: number | string }) {
  return <div className={cn('hy-stack', className)} style={{ gap: hyperGap(gap, '16px'), ...style }} {...rest} />;
}

const JUSTIFY = { start: 'flex-start', center: 'center', between: 'space-between', end: 'flex-end' } as const;
export function Row({ gap, justify = 'start', wrap = true, className, style, ...rest }: Div & { gap?: number | string; justify?: keyof typeof JUSTIFY; wrap?: boolean }) {
  return <div className={cn('hy-row', className)} style={{ gap: hyperGap(gap, '12px'), justifyContent: JUSTIFY[justify] ?? 'flex-start', flexWrap: wrap ? 'wrap' : 'nowrap', ...style }} {...rest} />;
}

export function Grid({ min = 240, gap, className, style, ...rest }: Div & { min?: number; gap?: number | string }) {
  const size = typeof min === 'number' && Number.isFinite(min) ? `${Math.max(80, min)}px` : String(min || '240px');
  return <div className={cn('hy-grid', className)} style={{ gap: hyperGap(gap, '16px'), gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${size}), 1fr))`, ...style }} {...rest} />;
}

/** The opening title card in the app's own world, shown while the model writes the first files. */
export function Opening() {
  const { name, subtitle } = theatre.boot.meta;
  const title = name || (hyperHebrew() ? 'אפליקציה חדשה' : 'A new app');
  return (
    <Stage width="normal">
      <div className="hy-opening" data-hyper-kind="Opening">
        <motion.span className="hy-opening__label" {...rise(0)}>
          <span className="hy-opening__pulse" aria-hidden="true"><i /><i /><i /></span>{hyperText('opening')}
        </motion.span>
        <h1 className="hy-opening__title" dir="auto"><HyperWords delay={0.1}>{title}</HyperWords></h1>
        {subtitle ? <motion.p className="hy-opening__subtitle" dir="auto" {...rise(0.3)}>{subtitle}</motion.p> : null}
        <motion.span className="hy-opening__rule" initial={{ scaleX: 0 }} animate={{ scaleX: 1 }} transition={{ delay: 0.35, duration: 1.1, ease: [0.2, 0.8, 0.2, 1] }} />
        <div className="hy-opening__slots">
          {[0, 1, 2].map(index => (
            <motion.div key={index} {...rise(0.45 + index * 0.12)}><HyperMissingSlot /></motion.div>
          ))}
        </div>
      </div>
    </Stage>
  );
}
