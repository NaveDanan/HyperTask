import { useTr } from '@/i18n';
import { useEffect, useState, type FormEvent } from 'react';
import { Copy, KeyRound, Trash2 } from 'lucide-react';
import type { HyperBotVaultEntry, HyperBotVaultInput } from '@shared/HyperBotFiles';
import type { IpcResult } from '@shared/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { HyperBotModal, HyperBotModalHeader } from './HyperBotModal';

const empty: HyperBotVaultInput = { label: '', username: '', password: '', kind: 'login', site: '', notes: '' };

export function HyperBotVaultDialog({ onClose }: { onClose: () => void }) {
  const { tr } = useTr();
  const [rows, setRows] = useState<HyperBotVaultEntry[] | null>(null);
  const [draft, setDraft] = useState(empty);
  const [confirm, setConfirm] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const api = typeof window === 'undefined' ? undefined : window.hypertask?.hyperBots;
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const result = await api?.listVault();
        if (!active) return;
        if (result?.ok) setRows(result.value);
        else setError(result?.message ?? 'hyperBots.vault.unavailable');
      } catch { if (active) setError('hyperBots.vault.unavailable'); }
    })();
    return () => { active = false; };
  }, [api]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(''), 4000);
    return () => clearTimeout(timer);
  }, [copied]);

  const change = async <T,>(take: () => Promise<IpcResult<T>>, done?: (value: T) => void) => {
    if (busy) return;
    setBusy(true); setError(''); setCopied('');
    try {
      const result = await take();
      if (result.ok) done?.(result.value);
      else setError(result.message);
    } catch { setError('hyperBots.vault.actionError'); }
    finally { setBusy(false); }
  };

  const add = (event: FormEvent) => {
    event.preventDefault();
    if (!api || !draft.label.trim() || !draft.password) return;
    const input = { ...draft, site: draft.site?.trim() || undefined, notes: draft.notes?.trim() || undefined };
    setDraft({ ...draft, password: '' });
    void change(() => api.addVault(input), next => { setRows(next); setDraft(empty); });
  };

  return <HyperBotModal label={tr('hyperBots.common.vault')} className="create-modal settings-modal" onClose={onClose}>
    <HyperBotModalHeader label={tr('hyperBots.common.vault')} onClose={onClose} />
    <div className="create-modal__body !items-stretch">
      {rows === null && !error && <p role="status" className="panel-empty">{tr('hyperBots.vault.unlocking')}</p>}
      {error && <p role="alert" className="card__error">{tr(error)}</p>}
      {copied && <p role="status" className="panel-empty">{tr('hyperBots.vault.copied')}</p>}
      {rows?.length === 0 && <p className="panel-empty">{tr('hyperBots.vault.empty')}</p>}
      {!!rows?.length && <ul className="hb-vault-list panel-card">
        {rows.map(entry => <li key={entry.id} className="panel-row hb-vault-row">
          <span className="hb-vault-entry"><KeyRound size={15} aria-hidden="true" />
            <span className="panel-row__text">
              <bdi dir="auto" className="hb-vault-label" title={entry.label}>{entry.label}</bdi>
              {entry.username && <bdi dir="auto" className="hb-vault-username">{entry.username}</bdi>}
              {entry.site && <bdi dir="ltr" className="hb-vault-username">{entry.site}</bdi>}
              {entry.notes && <bdi dir="auto" className="hb-vault-username">{entry.notes}</bdi>}
            </span>
          </span>
          {api && (confirm === entry.id ? <span className="hb-file-actions">
            <Button size="sm" variant="ghost" onClick={() => setConfirm(undefined)}>{tr('hyperBots.common.keep')}</Button>
            <Button size="sm" variant="destructive" disabled={busy} onClick={() => void change(() => api.removeVault({ id: entry.id }), next => { setRows(next); setConfirm(undefined); })}>{tr('hyperBots.common.remove')}</Button>
          </span> : <span className="hb-file-actions">
            <label className="hb-vault-share"><input type="checkbox" checked={entry.botsMayUse} disabled={busy} aria-label={tr('hyperBots.vault.accessFor', { namedArgs: { name: entry.label } })}
              onChange={event => void change(() => api.setVaultBotAccess({ id: entry.id, botsMayUse: event.target.checked }), setRows)} /> {tr('hyperBots.vault.botsMayUse')}</label>
            <Button size="sm" variant="ghost" disabled={busy} aria-label={tr('hyperBots.vault.copyFor', { namedArgs: { name: entry.label } })}
              onClick={() => void change(() => api.copyVault({ id: entry.id }), copied => { if (copied) setCopied(entry.id); })}><Copy aria-hidden="true" />{tr('hyperBots.common.copy')}</Button>
            <Button size="icon-sm" variant="ghost" disabled={busy} aria-label={tr('hyperBots.vault.removeNamed', { namedArgs: { name: entry.label } })} onClick={() => setConfirm(entry.id)}><Trash2 aria-hidden="true" /></Button>
          </span>)}
        </li>)}
      </ul>}
      {rows && <h3 id="hb-vault-add" className="hb-vault-heading">{tr('hyperBots.vault.addHeading')}</h3>}
      {rows && <form className="hb-vault-form" onSubmit={add} autoComplete="off" aria-labelledby="hb-vault-add">
        <fieldset disabled={busy} className="contents">
          <label>{tr('hyperBots.vault.label')}<Input dir="auto" value={draft.label} maxLength={100} required onChange={event => setDraft({ ...draft, label: event.target.value })} /></label>
          <label>{tr('hyperBots.vault.type')}<select className="hb-vault-select" value={draft.kind} onChange={event => setDraft({ ...draft, kind: event.target.value === 'token' ? 'token' : 'login', username: '' })}><option value="login">{tr('hyperBots.vault.login')}</option><option value="token">{tr('hyperBots.vault.token')}</option></select></label>
          {draft.kind === 'login' && <label>{tr('hyperBots.vault.username')}<Input dir="auto" value={draft.username} maxLength={200} onChange={event => setDraft({ ...draft, username: event.target.value })} /></label>}
          <label>{draft.kind === 'token' ? tr('hyperBots.vault.token') : tr('hyperBots.vault.password')}<Input dir="ltr" type="password" autoComplete="off" data-1p-ignore="true" data-lpignore="true" data-bwignore="true" value={draft.password} maxLength={4096} required onChange={event => setDraft({ ...draft, password: event.target.value })} /></label>
          <label>{tr('hyperBots.vault.site')}<Input dir="ltr" value={draft.site} maxLength={512} onChange={event => setDraft({ ...draft, site: event.target.value })} /></label>
          <label>{tr('hyperBots.vault.notes')}<Input dir="auto" value={draft.notes} maxLength={1000} onChange={event => setDraft({ ...draft, notes: event.target.value })} /></label>
          <Button type="submit" size="sm" disabled={!draft.label.trim() || !draft.password || rows.length >= 100}>{tr('hyperBots.vault.add')}</Button>
          {rows.length >= 100 && <p className="panel-empty">{tr('hyperBots.vault.capacity')}</p>}
        </fieldset>
      </form>}
    </div>
  </HyperBotModal>;
}
