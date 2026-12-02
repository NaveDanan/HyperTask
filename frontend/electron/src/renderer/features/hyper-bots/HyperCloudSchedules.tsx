import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Clock, Plus } from 'lucide-react';
import type { HyperBotConfig } from '@shared/HyperBots';
import type { HyperCloudResponses, HyperCloudScheduleInput, HyperCloudSchedulePatch, HyperCloudTrigger } from '@shared/HyperCloud';
import { Button } from '@/components/ui/button';
import { cloudInputClass, cloudStatusLabel, HyperCloudBotSelect, HyperCloudNotice, hyperCloudError } from './HyperCloudControls';

type Schedule = HyperCloudResponses['schedules'][number];

const systemZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
function localInputTime(value?: string) {
  if (!value) return '';
  const time = new Date(value);
  return new Date(time.getTime() - time.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
function formatTime(value: string, timeZone?: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(value));
}
function describeTrigger(trigger: HyperCloudTrigger) {
  if (trigger.kind === 'once') return 'Once';
  if (trigger.kind === 'interval') return 'Every ' + trigger.seconds.toLocaleString() + (trigger.seconds === 1 ? ' second' : ' seconds');
  return 'Cron · ' + trigger.timeZone;
}

export function HyperCloudSchedules({ workspaceId, bots }: { workspaceId: string; bots: HyperBotConfig[] }) {
  const api = window.hypertask.hyperCloud;
  const [rows, setRows] = useState<Schedule[]>([]);
  const [editing, setEditing] = useState<Schedule | 'new' | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestIds = useRef(new Map<string, string>());
  const loadVersion = useRef(0);

  const load = useCallback(async () => {
    const version = ++loadVersion.current;
    try {
      const result = await api.act({ type: 'schedules', workspaceId });
      if (version === loadVersion.current) { setRows(result); setError(null); }
    } catch (reason) { if (version === loadVersion.current) setError(hyperCloudError(reason)); }
    finally { if (version === loadVersion.current) setLoading(false); }
  }, [api, workspaceId]);

  useEffect(() => {
    void load();
    return api.onEvent(event => {
      if (event.type === 'connection' ||
        (event.type === 'schedule_fired' && event.workspaceId === workspaceId) ||
        (event.type === 'worker_run_status' && event.run.workspaceId === workspaceId && event.run.scheduleId)) void load();
    });
  }, [api, load, workspaceId]);

  async function mutate(scheduleId: string, action: () => Promise<unknown>) {
    setBusy(scheduleId);
    setError(null);
    try { await action(); await load(); return true; }
    catch (reason) { setError(hyperCloudError(reason)); return false; }
    finally { setBusy(null); }
  }

  return <section aria-label="Schedules" className="min-h-0 flex-1 overflow-auto p-4">
    <div className="mx-auto max-w-3xl space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">Schedules</h2>
        <Button type="button" size="sm" onClick={() => setEditing('new')} disabled={!bots.length || !!editing || !!busy}><Plus /> New schedule</Button>
      </header>
      <HyperCloudNotice loading={loading} error={error} retry={() => void load()} />
      {editing && <HyperCloudScheduleForm key={editing === 'new' ? editing : editing.id}
        original={editing === 'new' ? undefined : editing} bots={bots} workspaceId={workspaceId}
        onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />}
      {!rows.length && !loading && !error && !editing && <p className="text-sm text-muted-foreground">
        {bots.length ? 'Create a schedule to run one of your bots automatically.' : 'Create a bot in Private chats to schedule a run.'}
      </p>}
      <ul className="divide-y border-y">
        {rows.map(schedule => {
          const key = { workspaceId, scheduleId: schedule.id };
          const bot = bots.find(row => row.id === schedule.botId);
          const timeZone = schedule.trigger.kind === 'cron' ? schedule.trigger.timeZone : undefined;
          return <li key={schedule.id} className="space-y-2 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="break-words text-sm font-medium" dir="auto">{schedule.name}</h3>
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Clock className="size-3.5" />
                  <bdi>{bot?.name ?? schedule.botId}</bdi> · {describeTrigger(schedule.trigger)} · {schedule.enabled ? 'Enabled' : 'Paused'}
                </p>
              </div>
              <div className="flex flex-wrap gap-1">
                <Button type="button" variant="outline" size="sm" disabled={!!busy} onClick={() => {
                  const clientRequestId = requestIds.current.get(schedule.id) ?? crypto.randomUUID();
                  requestIds.current.set(schedule.id, clientRequestId);
                  void mutate(schedule.id, async () => {
                    await api.act({ type: 'runNow', ...key, input: { clientRequestId } });
                    requestIds.current.delete(schedule.id);
                  });
                }}>Run now</Button>
                <Button type="button" variant="ghost" size="sm" disabled={!!busy || !!editing} onClick={() => setEditing(schedule)}>Edit</Button>
                <Button type="button" variant="ghost" size="sm" disabled={!!busy} onClick={() => void mutate(schedule.id,
                  () => api.act({ type: 'updateSchedule', ...key, input: { enabled: !schedule.enabled } }))}>{schedule.enabled ? 'Pause' : 'Resume'}</Button>
                <Button type="button" variant="ghost" size="sm" disabled={!!busy} onClick={() => setDeleting(schedule.id)}>Delete</Button>
              </div>
            </div>
            <dl className="flex flex-wrap gap-x-6 gap-y-1 text-xs">
              <div><dt className="inline text-muted-foreground">Next run </dt><dd className="inline">
                {schedule.enabled && schedule.nextRunAt ? <time dateTime={schedule.nextRunAt}>{formatTime(schedule.nextRunAt, timeZone)}</time>
                  : schedule.enabled ? 'No upcoming run' : 'Paused'}
              </dd></div>
              <div><dt className="inline text-muted-foreground">Last run </dt><dd className="inline">{schedule.lastRunStatus ? cloudStatusLabel[schedule.lastRunStatus] : 'No runs yet'}</dd></div>
            </dl>
            {deleting === schedule.id && <div role="group" aria-label="Confirm schedule deletion" className="flex flex-wrap items-center gap-2 text-sm">
              Delete this schedule?
              <Button type="button" variant="ghost" size="sm" onClick={() => setDeleting(null)}>Cancel</Button>
              <Button type="button" variant="destructive" size="sm" disabled={!!busy} onClick={async () => {
                if (await mutate(schedule.id, () => api.act({ type: 'deleteSchedule', ...key }))) setDeleting(null);
              }}>Delete schedule</Button>
            </div>}
          </li>;
        })}
      </ul>
    </div>
  </section>;
}

function HyperCloudScheduleForm({ original, workspaceId, bots, onCancel, onSaved }: {
  original?: Schedule; workspaceId: string; bots: HyperBotConfig[]; onCancel(): void; onSaved(): void;
}) {
  const initial = original?.trigger;
  const [name, setName] = useState(original?.name ?? '');
  const [botId, setBotId] = useState(original?.botId ?? '');
  const [prompt, setPrompt] = useState(original?.prompt ?? '');
  const [kind, setKind] = useState<HyperCloudTrigger['kind']>(initial?.kind ?? 'once');
  const [at, setAt] = useState(localInputTime(initial?.kind === 'once' ? initial.at : undefined));
  const [startsAt, setStartsAt] = useState(localInputTime(initial?.kind === 'interval' ? initial.startsAt : undefined));
  const [seconds, setSeconds] = useState(String(initial?.kind === 'interval' ? initial.seconds : 3600));
  const [expression, setExpression] = useState(initial?.kind === 'cron' ? initial.expression : '');
  const [timeZone, setTimeZone] = useState(initial?.kind === 'cron' ? initial.timeZone : systemZone);
  const [missedRunPolicy, setMissedRunPolicy] = useState<HyperCloudScheduleInput['missedRunPolicy']>(original?.missedRunPolicy ?? 'run_once');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      let trigger: HyperCloudTrigger;
      if (kind === 'once') {
        const previous = initial?.kind === 'once' && at === localInputTime(initial.at) ? initial.at : undefined;
        trigger = { kind, at: previous ?? new Date(at).toISOString() };
      } else if (kind === 'interval') {
        const previous = initial?.kind === 'interval' && startsAt === localInputTime(initial.startsAt) ? initial.startsAt : undefined;
        trigger = { kind, seconds: Number(seconds), ...(startsAt ? { startsAt: previous ?? new Date(startsAt).toISOString() } : {}) };
      } else {
        const zone = timeZone.trim();
        new Intl.DateTimeFormat(undefined, { timeZone: zone });
        trigger = { kind, expression: expression.trim(), timeZone: zone };
      }
      const fields = { name, botId, prompt, missedRunPolicy };
      const api = window.hypertask.hyperCloud;
      if (original) {
        const update: HyperCloudSchedulePatch = { ...fields, ...(JSON.stringify(initial) === JSON.stringify(trigger) ? {} : { trigger }) };
        await api.act({ type: 'updateSchedule', workspaceId, scheduleId: original.id, input: update });
      } else {
        await api.act({ type: 'createSchedule', workspaceId, input: { ...fields, trigger } });
      }
      onSaved();
    } catch (reason) {
      setError(reason instanceof RangeError ? 'Enter a valid date, time or time zone.' : hyperCloudError(reason));
    } finally { setBusy(false); }
  }

  return <form className="space-y-3 rounded-lg border p-3" onSubmit={submit}>
    <h3 className="text-sm font-semibold">{original ? 'Edit schedule' : 'New schedule'}</h3>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="grid gap-1 text-xs">Name<input required maxLength={120} className={cloudInputClass} value={name} onChange={event => setName(event.target.value)} dir="auto" /></label>
      <label className="grid gap-1 text-xs">Bot<HyperCloudBotSelect bots={bots} value={botId} onChange={setBotId} /></label>
      <label className="grid gap-1 text-xs sm:col-span-2">Prompt
        <textarea required maxLength={16_384} rows={3} className={cloudInputClass} value={prompt} onChange={event => setPrompt(event.target.value)} dir="auto" />
      </label>
      <label className="grid gap-1 text-xs">Trigger
        <select className={cloudInputClass} value={kind} onChange={event => setKind(event.target.value as HyperCloudTrigger['kind'])}>
          <option value="once">Once</option><option value="interval">Interval</option><option value="cron">Cron</option>
        </select>
      </label>
      <label className="grid gap-1 text-xs">Missed runs
        <select className={cloudInputClass} value={missedRunPolicy} onChange={event => setMissedRunPolicy(event.target.value as HyperCloudScheduleInput['missedRunPolicy'])}>
          <option value="run_once">Run once after a miss</option><option value="skip">Skip missed runs</option>
        </select>
      </label>
      {kind === 'once' && <label className="grid gap-1 text-xs">Run at ({systemZone()})
        <input required type="datetime-local" className={cloudInputClass} value={at} onChange={event => setAt(event.target.value)} />
      </label>}
      {kind === 'interval' && <>
        <label className="grid gap-1 text-xs">Interval in seconds
          <input required type="number" min={1} max={31_536_000} className={cloudInputClass} value={seconds} onChange={event => setSeconds(event.target.value)} />
        </label>
        <label className="grid gap-1 text-xs">Start time (optional, {systemZone()})
          <input type="datetime-local" className={cloudInputClass} value={startsAt} onChange={event => setStartsAt(event.target.value)} />
        </label>
      </>}
      {kind === 'cron' && <>
        <label className="grid gap-1 text-xs">Cron expression
          <input required maxLength={120} className={cloudInputClass} value={expression} onChange={event => setExpression(event.target.value)} placeholder="0 9 * * 1-5" dir="ltr" />
        </label>
        <label className="grid gap-1 text-xs">Time zone
          <input required maxLength={100} className={cloudInputClass} value={timeZone} onChange={event => setTimeZone(event.target.value)} dir="ltr" />
        </label>
      </>}
    </div>
    <HyperCloudNotice error={error} />
    <div className="flex justify-end gap-2">
      <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={busy}>Cancel</Button>
      <Button type="submit" size="sm" disabled={busy || !botId || !name.trim() || !prompt.trim()}>{busy ? 'Saving…' : 'Save schedule'}</Button>
    </div>
  </form>;
}
