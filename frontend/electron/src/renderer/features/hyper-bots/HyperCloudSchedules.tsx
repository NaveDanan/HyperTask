import { useTr, useI18nStore } from '@/i18n';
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
function formatTime(value: string, locale: string, timeZone?: string) {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(value));
}
function describeTrigger(trigger: HyperCloudTrigger, locale: string, { tr, plural }: ReturnType<typeof useTr>) {
  if (trigger.kind === 'once') return tr('hyperBots.schedules.once');
  if (trigger.kind === 'interval') return plural('hyperBots.schedules.everySeconds', trigger.seconds, {
    namedArgs: { count: new Intl.NumberFormat(locale).format(trigger.seconds) },
  });
  return tr('hyperBots.schedules.cronZone', { namedArgs: { zone: trigger.timeZone } });
}

export function HyperCloudSchedules({ workspaceId, bots }: { workspaceId: string; bots: HyperBotConfig[] }) {
  const { tr, plural } = useTr();
  const locale = useI18nStore(state => state.locale);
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

  return <section aria-label={tr('hyperBots.cloud.tabs.schedules')} className="min-h-0 flex-1 overflow-auto p-4">
    <div className="mx-auto max-w-3xl space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{tr('hyperBots.cloud.tabs.schedules')}</h2>
        <Button type="button" size="sm" onClick={() => setEditing('new')} disabled={!bots.length || !!editing || !!busy}><Plus /> {tr('hyperBots.schedules.new')}</Button>
      </header>
      <HyperCloudNotice loading={loading} error={error} retry={() => void load()} />
      {editing && <HyperCloudScheduleForm key={editing === 'new' ? editing : editing.id}
        original={editing === 'new' ? undefined : editing} bots={bots} workspaceId={workspaceId}
        onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />}
      {!rows.length && !loading && !error && !editing && <p className="text-sm text-muted-foreground">
        {bots.length ? tr('hyperBots.schedules.empty') : tr('hyperBots.schedules.createBotFirst')}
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
                  <bdi>{bot?.name ?? schedule.botId}</bdi> · {describeTrigger(schedule.trigger, locale, { tr, plural })} · {schedule.enabled ? tr('hyperBots.schedules.enabled') : tr('hyperBots.schedules.paused')}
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
                }}>{tr('hyperBots.schedules.runNow')}</Button>
                <Button type="button" variant="ghost" size="sm" disabled={!!busy || !!editing} onClick={() => setEditing(schedule)}>{tr('button.edit')}</Button>
                <Button type="button" variant="ghost" size="sm" disabled={!!busy} onClick={() => void mutate(schedule.id,
                  () => api.act({ type: 'updateSchedule', ...key, input: { enabled: !schedule.enabled } }))}>{schedule.enabled ? tr('hyperBots.schedules.pause') : tr('hyperBots.schedules.resume')}</Button>
                <Button type="button" variant="ghost" size="sm" disabled={!!busy} onClick={() => setDeleting(schedule.id)}>{tr('button.delete')}</Button>
              </div>
            </div>
            <dl className="flex flex-wrap gap-x-6 gap-y-1 text-xs">
              <div><dt className="inline text-muted-foreground">{tr('hyperBots.schedules.nextRun')} </dt><dd className="inline">
                {schedule.enabled && schedule.nextRunAt ? <time dateTime={schedule.nextRunAt}>{formatTime(schedule.nextRunAt, locale, timeZone)}</time>
                  : schedule.enabled ? tr('hyperBots.schedules.noNextRun') : tr('hyperBots.schedules.paused')}
              </dd></div>
              <div><dt className="inline text-muted-foreground">{tr('hyperBots.schedules.lastRun')} </dt><dd className="inline">{schedule.lastRunStatus ? cloudStatusLabel(schedule.lastRunStatus, tr) : tr('hyperBots.schedules.noRuns')}</dd></div>
            </dl>
            {deleting === schedule.id && <div role="group" aria-label={tr('hyperBots.schedules.confirmDelete')} className="flex flex-wrap items-center gap-2 text-sm">
              {tr('hyperBots.schedules.deleteQuestion')}
              <Button type="button" variant="ghost" size="sm" onClick={() => setDeleting(null)}>{tr('button.cancel')}</Button>
              <Button type="button" variant="destructive" size="sm" disabled={!!busy} onClick={async () => {
                if (await mutate(schedule.id, () => api.act({ type: 'deleteSchedule', ...key }))) setDeleting(null);
              }}>{tr('hyperBots.schedules.delete')}</Button>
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
  const { tr } = useTr();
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
      setError(reason instanceof RangeError ? 'hyperBots.cloud.error.invalidTime' : hyperCloudError(reason));
    } finally { setBusy(false); }
  }

  return <form className="space-y-3 rounded-lg border p-3" onSubmit={submit}>
    <h3 className="text-sm font-semibold">{original ? tr('hyperBots.schedules.edit') : tr('hyperBots.schedules.new')}</h3>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="grid gap-1 text-xs">{tr('hyperBots.schedules.name')}<input required maxLength={120} className={cloudInputClass} value={name} onChange={event => setName(event.target.value)} dir="auto" /></label>
      <label className="grid gap-1 text-xs">{tr('hyperBots.approval.bot')}<HyperCloudBotSelect bots={bots} value={botId} onChange={setBotId} /></label>
      <label className="grid gap-1 text-xs sm:col-span-2">{tr('hyperBots.schedules.prompt')}
        <textarea required maxLength={16_384} rows={3} className={cloudInputClass} value={prompt} onChange={event => setPrompt(event.target.value)} dir="auto" />
      </label>
      <label className="grid gap-1 text-xs">{tr('hyperBots.schedules.trigger')}
        <select className={cloudInputClass} value={kind} onChange={event => setKind(event.target.value as HyperCloudTrigger['kind'])}>
          <option value="once">{tr('hyperBots.schedules.once')}</option><option value="interval">{tr('hyperBots.schedules.interval')}</option><option value="cron">{tr('hyperBots.schedules.cronTrigger')}</option>
        </select>
      </label>
      <label className="grid gap-1 text-xs">{tr('hyperBots.schedules.missed')}
        <select className={cloudInputClass} value={missedRunPolicy} onChange={event => setMissedRunPolicy(event.target.value as HyperCloudScheduleInput['missedRunPolicy'])}>
          <option value="run_once">{tr('hyperBots.schedules.runMissed')}</option><option value="skip">{tr('hyperBots.schedules.skipMissed')}</option>
        </select>
      </label>
      {kind === 'once' && <label className="grid gap-1 text-xs">{tr('hyperBots.schedules.runAt', { namedArgs: { zone: systemZone() } })}
        <input required type="datetime-local" dir="ltr" className={cloudInputClass} value={at} onChange={event => setAt(event.target.value)} />
      </label>}
      {kind === 'interval' && <>
        <label className="grid gap-1 text-xs">{tr('hyperBots.schedules.intervalSeconds')}
          <input required type="number" dir="ltr" min={1} max={31_536_000} className={cloudInputClass} value={seconds} onChange={event => setSeconds(event.target.value)} />
        </label>
        <label className="grid gap-1 text-xs">{tr('hyperBots.schedules.startTime', { namedArgs: { zone: systemZone() } })}
          <input type="datetime-local" dir="ltr" className={cloudInputClass} value={startsAt} onChange={event => setStartsAt(event.target.value)} />
        </label>
      </>}
      {kind === 'cron' && <>
        <label className="grid gap-1 text-xs">{tr('hyperBots.schedules.cron')}
          <input required maxLength={120} className={cloudInputClass} value={expression} onChange={event => setExpression(event.target.value)} placeholder="0 9 * * 1-5" dir="ltr" />
        </label>
        <label className="grid gap-1 text-xs">{tr('hyperBots.schedules.zone')}
          <input required maxLength={100} className={cloudInputClass} value={timeZone} onChange={event => setTimeZone(event.target.value)} dir="ltr" />
        </label>
      </>}
    </div>
    <HyperCloudNotice error={error} />
    <div className="flex justify-end gap-2">
      <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={busy}>{tr('button.cancel')}</Button>
      <Button type="submit" size="sm" disabled={busy || !botId || !name.trim() || !prompt.trim()}>{busy ? tr('hyperBots.common.saving') : tr('hyperBots.schedules.save')}</Button>
    </div>
  </form>;
}
