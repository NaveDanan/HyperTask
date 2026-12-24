import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Bug, Crosshair, Wrench, X } from 'lucide-react';
import { useHyperDirection, useTr } from '@/i18n';
import { HYPER_THEATRE_ERROR_CHARS, HYPER_THEATRE_ERROR_LIMIT, hyperTheatreMessage, hyperTheatreVisibleText, type HyperTheatrePickMessage } from '@shared/HyperTheatre/HyperTheatreMessages';
import { HyperAppCodeRuntime } from '@/features/hyper-apps/HyperAppCodeRuntime';
import type { HyperAppSession } from '@/features/hyper-apps/HyperAppSession';
import type { HyperAppIdentity } from '@/features/hyper-apps/capabilities/HyperAppForwarder';
import { hyperTheatreErrors, hyperTheatrePromote, hyperTheatreStack, hyperTheatreStackStart, type HyperTheatreFocus } from './HyperTheatreStudio';
import './HyperTheatre.css';

/** How long a hidden streaming layer may take to report ready before it replaces the visible one anyway. */
export const HYPER_THEATRE_SWAP_MS = 5000;

interface Frame { frame: HTMLIFrameElement; channel: string; received: number; ready: boolean; errors: { message: string; at?: string }[] }

export function HyperTheatreStage({ source, session, locale, streaming = false, writable = !streaming, picking = false,
  onPicked, onPickEnd, onFix, toolbar, app }: {
  source: string; session: HyperAppSession; locale: string; streaming?: boolean; writable?: boolean;
  /** The app, for capability calls (docs/HYPER_CAPABILITIES.md); every layer serves them for the same app. */
  app?: HyperAppIdentity;
  /** Point mode: the visible app outlines what is hovered and reports the next click. */
  picking?: boolean; onPicked?: (focus: HyperTheatreFocus) => void; onPickEnd?: () => void;
  /** Shows the "Fix it" bar for runtime errors of the visible app. Omit to hide it. */
  onFix?: (errors: string[]) => void;
  toolbar?: ReactNode;
}) {
  const { tr } = useTr();
  const t = (key: string, namedArgs?: Record<string, string>) => tr('hyperApps.theatre.' + key, namedArgs && { namedArgs });
  const direction = useHyperDirection();
  const [stack, setStack] = useState(() => hyperTheatreStackStart(source, writable));
  if (stack.source !== source || stack.writable !== writable) setStack(hyperTheatreStack(stack, source, writable));
  const frames = useRef(new Map<number, Frame>());
  // Bumped whenever a frame's ready flag or errors change, so the visible state re-renders.
  const [, refresh] = useState(0);
  const [dismissed, dismiss] = useState('');
  const shownId = stack.shown.id, nextId = stack.next?.id;
  const callbacks = useRef({ onPicked, onPickEnd, picking }); callbacks.current = { onPicked, onPickEnd, picking };
  const live = useRef({ shownId, nextId }); live.current = { shownId, nextId };

  const attach = useCallback((id: number, frame: HTMLIFrameElement, channel: string) => {
    if (frames.current.get(id)?.channel === channel) return;
    frames.current.set(id, { frame, channel, received: 0, ready: false, errors: [] });
    refresh(value => value + 1);
  }, []);

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      for (const [id, entry] of frames.current) {
        const message = hyperTheatreMessage(event, entry.frame.contentWindow, entry.channel);
        if (!message) continue;
        if (message.type === 'hyper-theatre-ready') {
          if (!entry.ready) { entry.ready = true; refresh(value => value + 1); }
          if (id === live.current.nextId) setStack(previous => hyperTheatrePromote(previous, id));
        } else if (message.type === 'hyper-theatre-error') {
          // The runtime posts at most HYPER_THEATRE_ERROR_LIMIT errors per load; the studio enforces the same bound.
          if (entry.received >= HYPER_THEATRE_ERROR_LIMIT) return;
          entry.received++;
          if (!entry.errors.some(error => error.message === message.message && error.at === message.at)) {
            entry.errors = [...entry.errors, { message: message.message, at: message.at }];
            refresh(value => value + 1);
          }
        } else if (id === live.current.shownId && callbacks.current.picking) callbacks.current.onPicked?.({ at: message.at, tag: message.tag, text: message.text });
        return;
      }
    };
    addEventListener('message', receive);
    return () => removeEventListener('message', receive);
  }, []);

  // Forget frames that are no longer mounted.
  useEffect(() => {
    for (const id of frames.current.keys()) if (id !== shownId && id !== nextId) frames.current.delete(id);
  }, [shownId, nextId]);

  useEffect(() => {
    if (nextId === undefined) return;
    const timer = setTimeout(() => setStack(previous => hyperTheatrePromote(previous, nextId)), HYPER_THEATRE_SWAP_MS);
    return () => clearTimeout(timer);
  }, [nextId]);

  const shown = frames.current.get(shownId);
  const ready = !!shown?.ready;
  useEffect(() => {
    if (!shown || !ready) return;
    const message: HyperTheatrePickMessage = { type: 'hyper-theatre-pick', channel: shown.channel, on: picking };
    shown.frame.contentWindow?.postMessage(message, '*');
  }, [picking, shown?.channel, ready]);

  useEffect(() => {
    if (!picking) return;
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); callbacks.current.onPickEnd?.(); } };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [picking]);

  const errors = shown?.errors ?? [];
  const errorKey = shown ? shown.channel + ':' + errors.length : '';
  const showFix = !!onFix && !streaming && !!errors.length && dismissed !== errorKey;
  const layers = stack.next ? [stack.shown, stack.next] : [stack.shown];
  return <div className="ht-stage" data-picking={picking || undefined}>
    {toolbar}
    {picking && <div className="ht-pick-hint" role="status" dir={direction}>
      <Crosshair aria-hidden="true" /><span>{t('pickStatus')}</span>
      <button type="button" onClick={() => onPickEnd?.()}>{t('cancelPick')}</button>
    </div>}
    <div className="ht-frames">
      {layers.map(layer => {
        const pending = layer.id !== shownId;
        return <div key={layer.id} className="ht-layer" data-pending={pending || undefined} aria-hidden={pending || undefined} inert={pending}>
          <HyperAppCodeRuntime source={layer.source} session={session} locale={locale} streaming={streaming} writable={writable} app={app}
            onFrame={(frame, channel) => attach(layer.id, frame, channel)} />
        </div>;
      })}
    </div>
    {showFix && <section className="ht-fix" dir={direction} aria-labelledby="ht-fix-title">
      <span className="ht-fix-icon" aria-hidden="true"><Bug /></span>
      <div className="ht-fix-text">
        <strong id="ht-fix-title">{t('errorTitle')}</strong>
        <p role="alert"><bdi>{hyperTheatreVisibleText(errors[0]!.message, HYPER_THEATRE_ERROR_CHARS)}</bdi>{errors[0]!.at && <> <code dir="ltr">{errors[0]!.at}</code></>}</p>
        {errors.length > 1 && <small>{t('moreErrors', { count: String(errors.length - 1) })}</small>}
      </div>
      <button type="button" className="ha-solid" onClick={() => { dismiss(errorKey); onFix!(hyperTheatreErrors(errors.slice(0, 1).map(error => error.at ? `${error.message} (${error.at})` : error.message))); }}>
        <Wrench aria-hidden="true" />{t('fixIt')}
      </button>
      <button type="button" className="ht-fix-close" aria-label={t('dismiss')} title={t('dismiss')} onClick={() => dismiss(errorKey)}><X /></button>
    </section>}
  </div>;
}
