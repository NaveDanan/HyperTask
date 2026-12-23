import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { Check, Crosshair, RotateCcw } from 'lucide-react';
import { useHyperDirection, useI18nStore, useTr } from '@/i18n';
import { HYPER_THEATRE_WORLDS, type HyperTheatreWorldId } from '@shared/HyperTheatre/HyperTheatreContract';
import { HYPER_THEATRE_WORLD } from '@shared/HyperTheatre/HyperTheatreWorlds';
import { hyperTheatreHueTrack, hyperTheatreSwatch, type HyperTheatreStyle } from './HyperTheatreStudio';
import './HyperTheatre.css';

/** Hue changes are committed after the slider rests, so dragging makes one undo step and one reload. */
export const HYPER_THEATRE_HUE_DELAY = 280;

export function hyperTheatreWorldName(world: HyperTheatreWorldId, locale: string) {
  return HYPER_THEATRE_WORLD[world].name[locale.startsWith('he') ? 'he' : 'en'];
}

export function HyperTheatreToolbar({ style, picking = false, onWorld, onHue, onPick, disabled }: {
  style: HyperTheatreStyle; picking?: boolean; disabled?: boolean;
  onWorld: (world: HyperTheatreWorldId) => void; onHue: (hue: number | null) => void;
  /** Shows the Point button. Omit it while a prompt cannot change the app. */
  onPick?: (on: boolean) => void;
}) {
  const { tr } = useTr();
  const t = (key: string, namedArgs?: Record<string, string>) => tr('hyperApps.theatre.' + key, namedArgs && { namedArgs });
  const locale = useI18nStore(s => s.locale);
  const direction = useHyperDirection();
  const label = useId();
  const group = useRef<HTMLDivElement>(null);
  const worldHue = HYPER_THEATRE_WORLD[style.world].accentHue;
  const [hue, setHue] = useState<number>();
  const commit = useRef(onHue); commit.current = onHue;
  // A saved change (or undo) replaces the slider's resting value.
  useEffect(() => setHue(undefined), [style.world, style.hue]);
  useEffect(() => {
    if (hue === undefined || hue === (style.hue ?? worldHue)) return;
    const timer = setTimeout(() => commit.current(hue), HYPER_THEATRE_HUE_DELAY);
    return () => clearTimeout(timer);
  }, [hue]);
  const value = hue ?? style.hue ?? worldHue;

  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = HYPER_THEATRE_WORLDS.length - 1;
    const forward = direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight', back = direction === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
    const target = event.key === forward || event.key === 'ArrowDown' ? (index + 1) % (last + 1)
      : event.key === back || event.key === 'ArrowUp' ? (index + last) % (last + 1)
        : event.key === 'Home' ? 0 : event.key === 'End' ? last : undefined;
    if (target === undefined) return;
    event.preventDefault();
    group.current?.querySelectorAll<HTMLButtonElement>('[role=radio]')[target]?.focus();
    onWorld(HYPER_THEATRE_WORLDS[target]!);
  };

  return <div className="ht-toolbar" role="toolbar" aria-label={t('styleControls')} dir={direction} style={hyperTheatreSwatch(style.world, style.hue)}>
    <span className="ht-label" id={label}>{t('world')}</span>
    <div ref={group} className="ht-worlds" role="radiogroup" aria-labelledby={label}>
      {HYPER_THEATRE_WORLDS.map((world, index) => {
        const checked = world === style.world, name = hyperTheatreWorldName(world, locale);
        return <button key={world} type="button" role="radio" aria-checked={checked} tabIndex={checked ? 0 : -1}
          aria-label={name} title={name} disabled={disabled} className="ht-swatch" data-world={world} style={hyperTheatreSwatch(world)}
          onClick={() => { if (!checked) onWorld(world); }} onKeyDown={event => move(event, index)}>
          <span aria-hidden="true" />{checked && <Check aria-hidden="true" />}
        </button>;
      })}
    </div>
    <span className="ht-world-name" aria-hidden="true">{hyperTheatreWorldName(style.world, locale)}</span>
    <span className="ht-divider" aria-hidden="true" />
    <label className="ht-hue">
      <span className="ht-label">{t('hue')}</span>
      <input type="range" min={0} max={359} step={1} value={value} disabled={disabled}
        aria-valuetext={t('hueValue', { degrees: String(value) })}
        style={{ '--ht-track': hyperTheatreHueTrack(style.world, direction) } as CSSProperties}
        aria-label={t('hue')}
        onChange={event => setHue(Number(event.target.value))}
        // Leaving the slider (for Save, a world or anything else) commits a hue that has not rested yet.
        onBlur={() => { if (hue !== undefined && hue !== (style.hue ?? worldHue)) commit.current(hue); }} />
    </label>
    {style.hue !== undefined && <button type="button" className="ht-icon-button" disabled={disabled}
      aria-label={t('hueReset')} title={t('hueReset')} onClick={() => { setHue(undefined); onHue(null); }}><RotateCcw /></button>}
    {onPick && <>
      <span className="grow" />
      <button type="button" className="ht-point" aria-pressed={picking} disabled={disabled && !picking} title={t('pointHint')}
        onClick={() => onPick(!picking)}><Crosshair aria-hidden="true" />{t('point')}</button>
    </>}
  </div>;
}
