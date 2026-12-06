import { useEffect, useId, useState, type FormEvent } from 'react';
import { Bell, Mail } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useTr } from '@/i18n';
import { hyperReminderInput, hyperReminderShownTitle } from '@shared/HyperReminders';
import { hyperReminderAlign, useHyperReminderDirection } from './useHyperReminderDirection';
import { useHyperReminderStore, type HyperReminderDraft } from './HyperReminderStore';
import {
  hyperReminderDue, hyperReminderTimeOfDay, hyperReminderTomorrowMorning, hyperReminderZoneName, useHyperReminderClock,
} from './HyperReminderTime';

type Preset = 'short' | 'hour' | 'tomorrow' | 'event' | 'custom';

/** A datetime-local value, to the minute. */
function localInput(time: number) {
  const date = new Date(time);
  return new Date(time - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/** The next quarter hour that is at least 15 minutes away. */
const nextQuarterHour = (now: number) => Math.ceil((now + 15 * 60_000) / 900_000) * 900_000;

export function HyperReminderEditor({ draft, workspaceId }: { draft: HyperReminderDraft; workspaceId: string }) {
  const { tr } = useTr();
  const dir = useHyperReminderDirection();
  const clock = useHyperReminderClock();
  const capability = useHyperReminderStore(state => state.email);
  const id = useId();
  const [now, setNow] = useState(Date.now);
  const eventStart = draft.kind === 'event' ? draft.eventStart : undefined;
  const eventAhead = Boolean(eventStart && eventStart.getTime() > now);
  const [title, setTitle] = useState(draft.title);
  const [preset, setPreset] = useState<Preset>(draft.existing ? 'custom' : eventAhead ? 'event' : 'short');
  const [custom, setCustom] = useState(() => localInput(draft.existing ? Date.parse(draft.existing.input.dueAt) : nextQuarterHour(now)));
  const [offset, setOffset] = useState('15');
  const [email, setEmail] = useState(draft.existing?.input.email ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const presets: Preset[] = eventStart ? ['event', 'short', 'hour', 'tomorrow', 'custom'] : ['short', 'hour', 'tomorrow', 'custom'];
  const close = () => useHyperReminderStore.setState(state => state.draft === draft ? { draft: null } : {});
  const choose = (value: Preset) => { setPreset(value); setError(''); };

  // The editor unmounts with its draft instead of closing through a trigger, so it hands focus back itself.
  const [opener] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  useEffect(() => () => {
    setTimeout(() => {
      if (opener?.isConnected && (!document.activeElement || document.activeElement === document.body)) opener.focus();
    });
  }, [opener]);

  // Relative presets and the preview follow the clock while the dialog stays open.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);

  function dueTime(at: number): number {
    switch (preset) {
      case 'short': return at + 15 * 60_000;
      case 'hour': return at + 60 * 60_000;
      case 'tomorrow': return hyperReminderTomorrowMorning(at);
      case 'event': return eventStart && offset !== '' ? eventStart.getTime() - Number(offset) * 60_000 : NaN;
      // An untouched time keeps the stored instant, seconds included, instead of the minute shown.
      case 'custom': return draft.existing && custom === localInput(Date.parse(draft.existing.input.dueAt)) ? Date.parse(draft.existing.input.dueAt) : new Date(custom).getTime();
    }
  }

  const due = dueTime(now);
  const past = !Number.isFinite(due) || due <= now;
  const label = (value: Preset) => value === 'tomorrow'
    ? tr('reminders.preset.tomorrow', { namedArgs: { time: hyperReminderTimeOfDay(hyperReminderTomorrowMorning(now), clock) } })
    : tr('reminders.preset.' + value);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const at = Date.now();
    const dueAt = dueTime(at);
    // The live preview under the presets already says why a past time can't be saved.
    if (!Number.isFinite(dueAt) || dueAt <= at) { setNow(at); return; }
    const input = hyperReminderInput.safeParse({
      kind: draft.kind, target: draft.target, title, email, dueAt: new Date(dueAt).toISOString(),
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

  const draftTitle = hyperReminderShownTitle(draft, kind => tr('reminders.kind.' + kind));
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <DialogContent dir={dir} showCloseButton={false}
      className="max-h-[calc(100dvh-2rem)] overflow-x-hidden overflow-y-auto bg-popover text-start sm:max-w-md">
      <DialogHeader className="min-w-0 text-start">
        <DialogTitle className="flex items-center gap-2"><Bell className="size-4 text-muted-foreground" />{tr(draft.existing ? 'reminders.edit' : 'reminders.new')}</DialogTitle>
        <DialogDescription className={draft.kind === 'message' ? 'sr-only' : 'line-clamp-2 break-words ' + hyperReminderAlign(dir)}
          dir={draft.kind === 'message' ? undefined : 'auto'} title={draft.kind === 'message' ? undefined : draftTitle}>
          {draft.kind === 'message' ? tr('reminders.message') : draftTitle}
        </DialogDescription>
      </DialogHeader>
      <form className="grid min-w-0 gap-4" onSubmit={save}>
        {draft.kind === 'message' && <label className="grid gap-1.5 text-sm font-medium" htmlFor={id + '-message'}>
          {tr('reminders.message')}
          <Textarea id={id + '-message'} required value={title} onChange={event => setTitle(event.target.value)} maxLength={500}
            dir={title.trim() ? 'auto' : dir} className="min-h-16 font-normal" autoFocus />
        </label>}
        <fieldset className="grid min-w-0 gap-2" disabled={busy}>
          <legend className="mb-2 text-sm font-medium">{tr('reminders.when')}</legend>
          <div className="flex flex-wrap gap-1.5">
            {presets.map(value => <Button key={value} type="button" size="sm" variant={preset === value ? 'default' : 'outline'}
              aria-pressed={preset === value} onClick={() => choose(value)}>{label(value)}</Button>)}
          </div>
          {preset === 'custom' && <div className="grid gap-1.5 pt-1">
            <label className="text-sm" htmlFor={id + '-date'}>{tr('reminders.dateTime')}</label>
            <Input required type="datetime-local" step="60" id={id + '-date'} value={custom} min={localInput(now)} dir="ltr"
              aria-describedby={id + '-zone'} aria-invalid={past} className="w-full min-w-0"
              onChange={event => { setCustom(event.target.value); setError(''); }} />
            <p id={id + '-zone'} className="text-xs text-muted-foreground">
              {tr('reminders.timeZone', { namedArgs: { zone: hyperReminderZoneName(timeZone, clock.locale) } })}
            </p>
          </div>}
          {preset === 'event' && <div className="flex flex-wrap items-center gap-2 pt-1 text-sm">
            <Input required type="number" inputMode="numeric" step="1" min="0" max="10080" id={id + '-offset'} value={offset}
              className="w-20" onChange={event => { setOffset(event.target.value); setError(''); }} />
            <label htmlFor={id + '-offset'}>{tr('reminders.minutesBefore')}</label>
          </div>}
          <p aria-live="polite" className={past ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
            {past ? tr('reminders.future') : tr('reminders.at', { namedArgs: { time: hyperReminderDue(due, clock) } })}
          </p>
        </fieldset>
        <div className="grid gap-1.5 border-t pt-3">
          <label className="flex items-center gap-2 text-sm has-data-disabled:text-muted-foreground">
            <Checkbox checked={email} disabled={busy || (capability !== 'available' && !email)}
              onCheckedChange={checked => setEmail(checked === true)} />
            <Mail className="size-4 text-muted-foreground" />
            {tr('reminders.email')}
          </label>
          {capability !== 'available' && <p className="ps-6 text-xs text-muted-foreground">
            {tr('reminders.emailStatus.' + capability)}{email && ' ' + tr('reminders.emailOffHint')}
          </p>}
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={close}>{tr('reminders.cancel')}</Button>
          <Button type="submit" disabled={busy}>{tr('reminders.save')}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}
