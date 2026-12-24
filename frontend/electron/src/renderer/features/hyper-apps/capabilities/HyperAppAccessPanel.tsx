import { useCallback, useEffect, useRef, useState } from 'react';
import { HardDrive, ShieldCheck, X } from 'lucide-react';
import { hyperAppLoopbackHost, type HyperAppPanel } from '@shared/HyperAppCapabilities/HyperAppCapability';
import { useI18nStore, useTr } from '@/i18n';
import { hyperAppBytesText, hyperAppText } from './HyperAppText';
import './HyperAppCapabilities.css';

/**
 * What an app can do and what it was allowed (docs/HYPER_CAPABILITIES.md): fixed lines, disk use, each stored
 * answer with Remove access, then each capability's own rows. Everything here comes from main; the app has no part in it.
 */
export function HyperAppAccessPanel({ appId, workspaceId, appName, linked, close }: {
  appId: string; workspaceId: string; appName: string; linked: boolean; close: () => void;
}) {
  const { tr } = useTr();
  const locale = useI18nStore(s => s.locale);
  const [panel, setPanel] = useState<HyperAppPanel>();
  const [failed, setFailed] = useState(false);
  // The message for the last failed action: "Save all" that skipped files says so, anything else asks to try again.
  const [actionFailed, setActionFailed] = useState<'' | 'notAllSaved' | 'actionFailed'>('');
  const [working, setWorking] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const api = window.hypertask.hyperApps;
  const load = useCallback(async () => {
    const result = await api.capability?.({ op: 'panel', appId, workspaceId, locale: locale === 'he' ? 'he' : 'en-US' }).catch(() => undefined);
    if (result?.ok) { setPanel(result.value as HyperAppPanel); setFailed(false); } else setFailed(true);
  }, [appId, workspaceId, locale]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { const element = dialog.current; if (element && !element.open) element.showModal(); }, []);
  const run = async (op: Parameters<NonNullable<typeof api.capability>>[0]) => {
    setWorking(true);
    try {
      const result = await api.capability?.(op).catch(() => undefined);
      // Set apart from the read: the reload that follows must not clear it.
      // A closed picker (cancelled) is not a failure.
      setActionFailed(result?.ok || result?.error === 'cancelled' ? '' : !result || result.error !== 'notAllSaved' ? 'actionFailed' : 'notAllSaved');
      await load();
    }
    finally { setWorking(false); }
  };
  const online = panel?.grants.some(grant => grant.grant.startsWith('net:') && grant.state === 'allow');
  // An AI model allowed at a host off this computer receives what the app sends it.
  const aiHosts = (panel?.grants ?? []).filter(grant => grant.grant.startsWith('ai:') && grant.state === 'allow')
    .map(grant => grant.grant.slice(3)).filter(host => !hyperAppLoopbackHost(host));
  return <dialog ref={dialog} className="ha-cap-panel" aria-labelledby="ha-cap-panel-title" dir={locale === 'he' ? 'rtl' : 'ltr'} lang={locale}
    // Chrome may close a modal without a cancelable cancel event (a repeated Escape): follow any close.
    onCancel={event => { event.preventDefault(); close(); }} onClose={close}>
    <header className="ha-row">
      <ShieldCheck aria-hidden="true" />
      <h2 id="ha-cap-panel-title" className="grow">{tr('hyperApps.access.title')} · <bdi>{appName}</bdi></h2>
      <button aria-label={tr('hyperApps.access.close')} title={tr('hyperApps.access.close')} onClick={close}><X /></button>
    </header>
    <ul className="ha-cap-facts">
      <li>{tr('hyperApps.access.own')}</li>
      <li>{tr('hyperApps.access.chosen')}</li>
      <li>{tr('hyperApps.access.save')}</li>
      {linked && <li>{tr('hyperApps.access.project')}</li>}
      {/* Said only once the answers are read: before that, nothing is known about the internet. */}
      {panel && !online && (aiHosts.length ? <li>{tr('hyperApps.access.aiOnline', { namedArgs: { host: aiHosts.join(', ') } })}</li> : <li>{tr('hyperApps.access.offline')}</li>)}
    </ul>
    {failed && <p role="alert">{tr('hyperApps.access.failed')}</p>}
    {actionFailed && <p role="alert">{tr(`hyperApps.access.${actionFailed}`)}</p>}
    {panel && <>
      <p className="ha-row ha-muted"><HardDrive aria-hidden="true" />{tr('hyperApps.access.used', { namedArgs: { used: hyperAppBytesText(panel.usage, locale) } })}</p>
      <h3>{tr('hyperApps.access.answers')}</h3>
      {panel.grants.length ? <ul className="ha-cap-rows">{panel.grants.map(grant => <li key={grant.grant} className="ha-row">
        <span className="grow"><bdi>{hyperAppText(tr, grant.label) || grant.grant}</bdi>
          <small> · {tr(grant.state === 'allow' ? 'hyperApps.access.allowed' : 'hyperApps.access.notAllowed')}{grant.draft && <> · {tr('hyperApps.access.unsaved')}</>}</small></span>
        <button disabled={working} onClick={() => void run({ op: 'revoke', appId, workspaceId, grant: grant.grant })}>{tr(grant.state === 'allow' ? 'hyperApps.access.revoke' : 'hyperApps.access.askAgain')}</button>
      </li>)}</ul> : <p className="ha-muted">{tr('hyperApps.access.noAnswers')}</p>}
      {panel.sections.map(section => <section key={section.capability}>
        <h3>{tr(`hyperApps.cap.${section.capability}.name`)}</h3>
        <ul className="ha-cap-rows">{section.rows.map(row => <li key={row.id} className="ha-row">
          <span className="grow"><bdi>{hyperAppText(tr, row.label)}</bdi>{row.detail && <small> · <bdi>{row.detail}</bdi></small>}</span>
          {row.choice && <select disabled={working} value={row.choice.value} aria-label={hyperAppText(tr, row.label)}
            onChange={event => void run({ op: 'act', appId, workspaceId, capability: section.capability, row: row.id, action: 'choose', value: event.target.value })}>
            {row.choice.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>}
          {row.actions?.map(action => <button key={action.id} disabled={working} className={action.danger ? 'text-destructive' : undefined}
            onClick={() => void run({ op: 'act', appId, workspaceId, capability: section.capability, row: row.id, action: action.id })}>{hyperAppText(tr, action.label)}</button>)}
        </li>)}</ul>
      </section>)}
    </>}
  </dialog>;
}
