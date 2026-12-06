import { useTr } from '@/i18n';
import { useRef, useState, type FormEvent } from 'react';
import { Eye, EyeOff, KeyRound } from 'lucide-react';
import type { HyperBotSecretRequest } from '@shared/HyperBotSecrets';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export function HyperBotSecretRequestCard({ request, requestId, runId, botId }: {
  request: HyperBotSecretRequest; requestId: string; runId: string; botId: string;
}) {
  const { tr } = useTr();
  const form = useRef<HTMLFormElement>(null);
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<string[]>([]);
  const [error, setError] = useState('');
  const api = typeof window === 'undefined' ? undefined : window.hypertask?.hyperBots;
  if (request.status !== 'pending') return <div className="hb-secret-summary" role="status">
    <KeyRound size={15} aria-hidden="true" /><span><bdi dir="auto">{request.label}</bdi> · {request.status === 'saved' ? tr('hyperBots.secret.saved') : request.status === 'declined' ? tr('hyperBots.secret.declined') : tr('hyperBots.secret.ended')}</span>
  </div>;

  const answer = async (decision: 'save' | 'decline') => {
    if (!api || !form.current || submitting.current) return;
    const fields = request.fields.flatMap(({ name }) => {
      const input = form.current?.elements.namedItem(name);
      return input instanceof HTMLInputElement ? [{ name, input, value: input.value }] : [];
    });
    const values = decision === 'save' ? Object.fromEntries(fields.map(({ name, value }) => [name, value])) : {};
    for (const field of fields) field.input.value = '';
    submitting.current = true;
    setShown([]); setBusy(true); setError('');
    let failed = false;
    try {
      const result = await api.answerSecretRequest({ requestId, runId, botId, decision, values });
      if (!result.ok) { failed = true; setError(result.message); }
    } catch { failed = true; setError('hyperBots.secret.saveError'); }
    finally {
      if (failed) {
        for (const field of fields) if (field.input.isConnected) field.input.value = field.value;
        submitting.current = false;
        setBusy(false);
      }
    }
  };
  const submit = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); void answer('save'); };
  const openSite = async () => {
    try { const result = await api?.openSecretSite({ requestId }); if (!result?.ok) setError('hyperBots.secret.siteError'); }
    catch { setError('hyperBots.secret.siteError'); }
  };

  return <form ref={form} className="hb-secret-card" autoComplete="off" onSubmit={submit} aria-label={request.label}>
    <h3 className="hb-secret-title" dir="auto"><KeyRound size={16} aria-hidden="true" /><span>{request.label}</span></h3>
    <p dir="auto">{request.reason}</p>
    {request.site && <Button type="button" variant="outline" size="sm" onClick={() => void openSite()} disabled={!api}>{tr('hyperBots.secret.open')} <bdi dir="ltr">{new URL(request.site).host}</bdi></Button>}
    {request.fields.map(field => {
      const visible = shown.includes(field.name);
      const id = requestId + '-' + field.name;
      return <div className="hb-secret-field" key={field.name}><label htmlFor={id}><bdi dir="auto">{field.label}</bdi></label><span className={'hb-secret-input' + (field.masked ? ' hb-secret-input--masked' : '')}>
        <Input id={id} name={field.name} type={field.masked && !visible ? 'password' : 'text'} dir={field.masked ? 'ltr' : 'auto'} autoComplete="off" data-1p-ignore="true"
          data-lpignore="true" data-bwignore="true" maxLength={field.name === 'username' ? 200 : 4096} required disabled={busy} />
        {field.masked && <Button type="button" size="icon-sm" variant="ghost" aria-label={visible ? tr('hyperBots.secret.hide', { namedArgs: { label: field.label } }) : tr('hyperBots.secret.show', { namedArgs: { label: field.label } })}
          aria-pressed={visible} onClick={() => setShown(current => visible ? current.filter(name => name !== field.name) : [...current, field.name])}>{visible ? <EyeOff /> : <Eye />}</Button>}
      </span></div>;
    })}
    <p className="hb-secret-privacy">{tr('hyperBots.secret.privacy')}</p>
    {error && <p role="alert" className="card__error">{tr(error)}</p>}
    <div className="hb-file-actions"><Button type="button" size="sm" variant="ghost" disabled={busy || !api} onClick={() => void answer('decline')}>{tr('hyperBots.secret.decline')}</Button>
      <Button type="submit" size="sm" disabled={busy || !api}>{tr('hyperBots.secret.save')}</Button></div>
  </form>;
}
