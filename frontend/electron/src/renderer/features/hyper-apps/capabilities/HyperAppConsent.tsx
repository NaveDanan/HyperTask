import { useEffect, useState } from 'react';
import { ShieldQuestion, X } from 'lucide-react';
import { useI18nStore, useTr } from '@/i18n';
import type { HyperAppForwarderState } from './HyperAppForwarder';
import { hyperAppText } from './HyperAppText';
import './HyperAppCapabilities.css';

/**
 * The host's question and progress bar, drawn above the app frame in the host page, so an app can neither
 * cover nor imitate it. Its buttons ignore presses for a moment after it appears, so a click meant for the app
 * cannot answer it.
 */
export function HyperAppConsent({ appName, state, answer, cancel }: {
  appName: string; state: HyperAppForwarderState; answer: (value: 'allow' | 'deny' | 'other' | 'dismiss') => void;
  /** Stops the call in progress (a long download or upload), as the app's own cancel would. */
  cancel: (id: string) => void;
}) {
  const { tr } = useTr();
  const locale = useI18nStore(s => s.locale);
  const [armed, arm] = useState(false);
  const ask = state.ask;
  useEffect(() => {
    arm(false);
    if (!ask) return;
    const timer = setTimeout(() => arm(true), 600);
    return () => clearTimeout(timer);
  }, [ask?.id]);
  if (!ask && !state.progress) return null;
  const dir = locale === 'he' ? 'rtl' : 'ltr';
  if (!ask) {
    const fraction = state.progress!.fraction;
    return <div className="ha-cap-bar" role="status" dir={dir} lang={locale}>
      <span className="grow">{hyperAppText(tr, state.progress!.label)}</span>
      {fraction !== undefined && <progress max={1} value={Math.max(0, Math.min(1, fraction))} aria-label={hyperAppText(tr, state.progress!.label)} />}
      {/* Keyed by call: a press begun on one call's Cancel cannot finish on the next call's. */}
      <button key={state.progress!.id} onClick={() => cancel(state.progress!.id)}>{tr('hyperApps.cancel')}</button>
    </div>;
  }
  const card = ask.card;
  const title = hyperAppText(tr, card.title);
  return <section className="ha-cap-bar ha-cap-ask" role="alertdialog" aria-labelledby={'ha-cap-' + ask.id} dir={dir} lang={locale}>
    <ShieldQuestion aria-hidden="true" />
    <div className="grow ha-cap-text">
      <small>{tr('hyperApps.access.asks', { namedArgs: { app: '“' + appName + '”' } })}</small>
      <strong id={'ha-cap-' + ask.id}>{title}</strong>
      {card.body?.map((line, index) => <p key={index}>{hyperAppText(tr, line)}</p>)}
      {!!card.rows?.length && <dl>{card.rows.map((row, index) => <div key={index}><dt>{hyperAppText(tr, row.label)}</dt><dd dir="auto">{row.value}</dd></div>)}</dl>}
      {card.warning && <p className="ha-cap-warning">{hyperAppText(tr, card.warning)}</p>}
    </div>
    <div className="ha-cap-actions" inert={!armed}>
      {card.other && <button onClick={() => answer('other')}>{hyperAppText(tr, card.other)}</button>}
      <button onClick={() => answer('deny')}>{tr('hyperApps.access.deny')}</button>
      <button className="ha-solid" onClick={() => answer('allow')}>{hyperAppText(tr, card.allow) || tr('hyperApps.access.allow')}</button>
      <button className="ha-cap-close" aria-label={tr('hyperApps.access.notNow')} title={tr('hyperApps.access.notNow')} onClick={() => answer('dismiss')}><X /></button>
    </div>
  </section>;
}
