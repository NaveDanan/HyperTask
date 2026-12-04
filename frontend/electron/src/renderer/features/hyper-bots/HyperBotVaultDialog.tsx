import { useEffect, useState, type FormEvent } from 'react';
import { Copy, KeyRound, Trash2 } from 'lucide-react';
import type { HyperBotVaultEntry, HyperBotVaultInput } from '@shared/HyperBotFiles';
import type { IpcResult } from '@shared/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { HyperBotModal, HyperBotModalHeader } from './HyperBotModal';

const empty: HyperBotVaultInput = { label: '', username: '', password: '', kind: 'login', site: '', notes: '' };

export function HyperBotVaultDialog({ onClose }: { onClose: () => void }) {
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
        else setError(result?.message ?? 'The password vault is unavailable.');
      } catch { if (active) setError('The password vault is unavailable.'); }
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
    } catch { setError('The vault action could not be completed.'); }
    finally { setBusy(false); }
  };

  const add = (event: FormEvent) => {
    event.preventDefault();
    if (!api || !draft.label.trim() || !draft.password) return;
    const input = { ...draft, site: draft.site?.trim() || undefined, notes: draft.notes?.trim() || undefined };
    setDraft({ ...draft, password: '' });
    void change(() => api.addVault(input), next => { setRows(next); setDraft(empty); });
  };

  return <HyperBotModal label="Vault" className="create-modal settings-modal" onClose={onClose}>
    <HyperBotModalHeader label="Vault" onClose={onClose} />
    <div className="create-modal__body !items-stretch">
      {rows === null && !error && <p role="status" className="panel-empty">Unlocking vault…</p>}
      {error && <p role="alert" className="card__error">{error}</p>}
      {copied && <p role="status" className="panel-empty">{copied}</p>}
      {rows?.length === 0 && <p className="panel-empty">No saved credentials.</p>}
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
            <Button size="sm" variant="ghost" onClick={() => setConfirm(undefined)}>Keep</Button>
            <Button size="sm" variant="destructive" disabled={busy} onClick={() => void change(() => api.removeVault({ id: entry.id }), next => { setRows(next); setConfirm(undefined); })}>Remove</Button>
          </span> : <span className="hb-file-actions">
            <label className="hb-vault-share"><input type="checkbox" checked={entry.botsMayUse} disabled={busy} aria-label={'Bots may use ' + entry.label}
              onChange={event => void change(() => api.setVaultBotAccess({ id: entry.id, botsMayUse: event.target.checked }), setRows)} /> Bots may use</label>
            <Button size="sm" variant="ghost" disabled={busy} aria-label={'Copy password for ' + entry.label}
              onClick={() => void change(() => api.copyVault({ id: entry.id }), copied => { if (copied) setCopied('Copied. It clears in about 30 seconds if still on the clipboard.'); })}><Copy aria-hidden="true" />Copy</Button>
            <Button size="icon-sm" variant="ghost" disabled={busy} aria-label={'Remove ' + entry.label} onClick={() => setConfirm(entry.id)}><Trash2 aria-hidden="true" /></Button>
          </span>)}
        </li>)}
      </ul>}
      {rows && <h3 id="hb-vault-add" className="hb-vault-heading">Add a credential</h3>}
      {rows && <form className="hb-vault-form" onSubmit={add} autoComplete="off" aria-labelledby="hb-vault-add">
        <fieldset disabled={busy} className="contents">
          <label>Label<Input dir="auto" value={draft.label} maxLength={100} required onChange={event => setDraft({ ...draft, label: event.target.value })} /></label>
          <label>Type<select className="hb-vault-select" value={draft.kind} onChange={event => setDraft({ ...draft, kind: event.target.value === 'token' ? 'token' : 'login', username: '' })}><option value="login">Login</option><option value="token">Token</option></select></label>
          {draft.kind === 'login' && <label>Username<Input dir="auto" value={draft.username} maxLength={200} onChange={event => setDraft({ ...draft, username: event.target.value })} /></label>}
          <label>{draft.kind === 'token' ? 'Token' : 'Password'}<Input type="password" autoComplete="off" data-1p-ignore="true" data-lpignore="true" data-bwignore="true" value={draft.password} maxLength={4096} required onChange={event => setDraft({ ...draft, password: event.target.value })} /></label>
          <label>Site origin<Input dir="ltr" value={draft.site} maxLength={512} onChange={event => setDraft({ ...draft, site: event.target.value })} /></label>
          <label>Notes<Input dir="auto" value={draft.notes} maxLength={1000} onChange={event => setDraft({ ...draft, notes: event.target.value })} /></label>
          <Button type="submit" size="sm" disabled={!draft.label.trim() || !draft.password || rows.length >= 100}>Add credential</Button>
          {rows.length >= 100 && <p className="panel-empty">The vault holds up to 100 entries.</p>}
        </fieldset>
      </form>}
    </div>
  </HyperBotModal>;
}
