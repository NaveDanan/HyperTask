import { useId, useState, type FormEvent } from 'react';
import { Bell } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useTr } from '@/i18n';
import { hyperReminderInput } from '@shared/HyperReminders';
import { useHyperReminderDirection } from './useHyperReminderDirection';
import { useHyperReminderStore, type HyperReminderDraft } from './HyperReminderStore';

type Preset = 'short' | 'hour' | 'tomorrow' | 'event' | 'custom';

function localInput(date: Date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 19);
}


export function HyperReminderEditor({ draft, workspaceId }: { draft: HyperReminderDraft; workspaceId: string }) {
  const { tr } = useTr();
  const dir = useHyperReminderDirection();
  const capability = useHyperReminderStore(state => state.email);
  const id = useId();
  const [title, setTitle] = useState(draft.title);
  const [preset, setPreset] = useState<Preset>(draft.existing ? 'custom' : 'short');
  const [custom, setCustom] = useState(() => localInput(draft.existing ? new Date(draft.existing.input.dueAt) : new Date(Date.now() + 15 * 60_000)));
  const [offset, setOffset] = useState('15');
  const [email, setEmail] = useState(draft.existing?.input.email ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const eventStart = draft.kind === 'event' ? draft.eventStart : undefined;
  const presets: Preset[] = eventStart ? ['short', 'hour', 'tomorrow', 'event', 'custom'] : ['short', 'hour', 'tomorrow', 'custom'];
  const close = () => useHyperReminderStore.setState({ draft: null });
  const choose = (value: Preset) => { setPreset(value); setError(''); };

  function dueTime(now: number): number {
    switch (preset) {
      case 'short': return now + 15 * 60_000;
      case 'hour': return now + 60 * 60_000;
      case 'tomorrow': {
        const date = new Date(now);
        date.setDate(date.getDate() + 1);
        return date.setHours(9, 0, 0, 0);
      }
      case 'event': return eventStart && offset !== '' ? eventStart.getTime() - Number(offset) * 60_000 : NaN;
      case 'custom': return new Date(custom).getTime();
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const now = Date.now();
    const due = dueTime(now);
    if (!Number.isFinite(due) || due <= now) { setError(tr('reminders.future')); return; }
    const input = hyperReminderInput.safeParse({
      kind: draft.kind, target: draft.target, title, email, dueAt: new Date(due).toISOString(),
      timeZone: preset === 'event' && draft.kind === 'event' ? draft.eventTimeZone ?? timeZone : timeZone,
    });
    if (!input.success) { setError(tr('reminders.titleRequired')); return; }
    setBusy(true);
    setError('');
    try {
      const result = await window.hypertask.reminders.act(workspaceId, { type: 'save', id: draft.existing?.id, input: input.data });
      if (result.ok) close();
      else setError(tr(result.code === 'email_unavailable' ? 'reminders.emailChanged' : 'reminders.saveFailed'));
    } catch { setError(tr('reminders.saveFailed')); }
    finally { setBusy(false); }
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <DialogContent dir={dir} showCloseButton={false} className="max-h-[calc(100dvh-2rem)] overflow-y-auto bg-popover text-start sm:max-w-md">
      <DialogHeader className="text-start">
        <DialogTitle className="flex items-center gap-2"><Bell className="size-4 text-muted-foreground" />{tr(draft.existing ? 'reminders.edit' : 'reminders.new')}</DialogTitle>
        <DialogDescription className={draft.kind === 'message' ? 'sr-only' : 'truncate'} dir="auto">
          {draft.kind === 'message' ? tr('reminders.message') : draft.title}
        </DialogDescription>
      </DialogHeader>
      <form className="grid gap-4" onSubmit={save}>
        {draft.kind === 'message' && <label className="grid gap-1.5 font-medium" htmlFor={id + '-message'}>
          {tr('reminders.message')}
          <Textarea id={id + '-message'} required value={title} onChange={event => setTitle(event.target.value)} maxLength={500}
            dir={title.trim() ? 'auto' : dir} className="min-h-16 font-normal" autoFocus />
        </label>}
        <fieldset className="grid gap-2" disabled={busy}>
          <legend className="mb-2 font-medium">{tr('reminders.when')}</legend>
          <div className="flex flex-wrap gap-1.5">
            {presets.map(value => <Button key={value} type="button" size="sm" variant={preset === value ? 'default' : 'outline'}
              aria-pressed={preset === value} onClick={() => choose(value)}>{tr('reminders.preset.' + value)}</Button>)}
          </div>
          {preset === 'custom' && <label className="grid gap-1.5" htmlFor={id + '-date'}>
            {tr('reminders.dateTime')} <span className="text-xs text-muted-foreground" dir="ltr">{timeZone}</span>
            <Input required type="datetime-local" step="1" id={id + '-date'} value={custom} dir="ltr" onChange={event => setCustom(event.target.value)} />
          </label>}
          {preset === 'event' && <label className="grid gap-1.5" htmlFor={id + '-offset'}>
            {tr('reminders.minutesBefore')}
            <Input required type="number" step="1" min="0" max="10080" id={id + '-offset'} value={offset} className="w-24" onChange={event => setOffset(event.target.value)} />
          </label>}
        </fieldset>
        <div className="grid gap-2 border-t pt-3">
          {capability === 'available' ? <label className="flex items-center gap-2">
            <input type="checkbox" checked={email} onChange={event => setEmail(event.target.checked)} className="size-4 accent-primary" />
            {tr('reminders.email')}
          </label> : <>
            <p className="text-xs text-muted-foreground">{tr('reminders.emailStatus.' + capability)}</p>
            {email && <Button type="button" variant="outline" size="sm" className="justify-self-start" onClick={() => setEmail(false)}>
              {tr('reminders.turnOffEmail')}
            </Button>}
          </>}
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={close}>{tr('reminders.cancel')}</Button>
          <Button type="submit" disabled={busy}>{tr('reminders.save')}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}
