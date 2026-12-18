import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { z } from 'zod';
import { HyperOutlookScript } from '../HyperOutlookScript';
import { HyperOutlookValues } from '../HyperOutlookSchema';
import type { HyperOutlookBridge } from '../HyperOutlookBridge';
import { HyperOutlookCalendarCache } from '../HyperOutlookCalendarCache';
import { SettingsError } from '../settings-error';
import { HyperHubAccessLost } from './HyperTaskHubSync';
import { disk, record, setup } from './HyperTaskHub.test-support';
import { HyperTaskHubService, type HyperHubSource } from './HyperTaskHubService';
import { HyperHubOutlookSource, HyperHubMailSource, hyperHubCalendarInterval } from './HyperHubOutlookSource';
import { hyperHubHash } from './HyperTaskHubStore';
import { hyperHubSummaryTransport } from './HyperHubSummaryTransport';
import { HyperHubSetupScopeSchema } from '@shared/HyperTaskHub';

const now = Date.parse('2026-11-29T07:00:00Z');
const interval = hyperHubCalendarInterval(now, setup.zone);
const wire = { start: interval.start.iso, end: interval.end.iso, storeId: 'AA' };
type Reply = z.infer<(typeof HyperOutlookValues)['hub.calendar']>;
const version = (s: HyperTaskHubService) => ({ scopeGeneration: 1, expectedRevision: s.version.revision });
function scenario(read: () => Promise<Reply>, storeId = () => 'AA') {
  const d = disk(), store = d.open();
  store.commit(() => true, state => { state.setup = { ...setup, outlookCalendar: true }; });
  const request = vi.fn(async (op: string) => op === 'hub.store' ? storeId() : read());
  const outlook = new HyperHubOutlookSource({ request: request as HyperOutlookBridge['request'] }, 'AA', setup.zone, Date.now);
  const task = { ...record(), effortMinutes: 45 };
  const jira: HyperHubSource = { connectionId: 'jira', kind: 'jira', queryId: 'test', label: 'Test', check: async () => {},
    read: async scope => ({ records: [{ ...task, scope }], cursor: null, completeness: 'complete' }) };
  const s = new HyperTaskHubService(store, { accountId: 'user', workspaceId: 'workspace', generation: 1, validate: async () => true,
    queries: () => [outlook, jira], changed: vi.fn(), openExternal: vi.fn() });
  return { d, s, request, refresh: () => s.refresh(version(s)) };
}

// Exercise the shipping PowerShell classifier and operation using COM-shaped appointments.
const mockCalendar = String.raw`
function Connect-Hyper {
  $script:ns = @{ DefaultStore = @{ StoreID = 'AA' } }
  $items = [pscustomobject]@{ IncludeRecurrences = $false }
  $items | Add-Member ScriptMethod Sort { param($key) }
  $items | Add-Member ScriptMethod Restrict {
    param($filter)
    $rows = @()
    for ($i=0; $i -lt 10; $i++) {
      $start = [datetime]::SpecifyKind(([datetime]'2026-11-29 07:00').AddMinutes(10 * $i), 'Utc')
      $row = [pscustomobject]@{ Start=$start; End=$start.AddMinutes(10); EntryID=('A'+$i);
        AllDayEvent=$false; RecurrenceState=0; Subject=('secret-'+$i);
        Sensitivity=@(2,3,$null,25,2,0,0,0,0,0)[$i]; BusyStatus=@(2,1,3,2,0,4,0,2,2,2)[$i];
        ResponseStatus=$(if ($i -eq 7) {4} else {3}); MeetingStatus=$(if ($i -eq 8) {5} else {3}) }
      if ($i -eq 9) {
        $row.RecurrenceState = 3
        $row | Add-Member ScriptMethod GetRecurrencePattern {
          $exceptions = [pscustomobject]@{ Count=1; Row=$this }
          $exceptions | Add-Member ScriptMethod Item { return @{ Deleted=$false; AppointmentItem=$this.Row; OriginalDate=[datetime]'2026-11-28' } }
          return @{ StartTime=[datetime]'2026-11-01 07:00'; Exceptions=$exceptions }
        }
      }
      $rows += $row
    }
    if ($request.id -eq 'cap') { return @($rows[7]) * 2000 }
    return $rows
  }
  $script:calendar = @{ StoreID='AA'; Items=$items }
}
`;
it.skipIf(process.platform !== 'win32')('reduces private, confidential and unknown COM items before wire, disk and Focus, and refuses the wrong store', async ({ onTestFinished }) => {
  vi.useFakeTimers({ now }); onTestFinished(() => { vi.useRealTimers(); });
  const directory = mkdtempSync(join(tmpdir(), 'HyperHubOutlook-'));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const script = join(directory, 'test.ps1');
  writeFileSync(script, '\uFEFF' + HyperOutlookScript.replace('\nwhile ($null -ne ($line', '\n' + mockCalendar + '\nwhile ($null -ne ($line'));
  const input = [['normal', 'AA'], ['changed', 'BB'], ['cap', 'AA']].map(([id, storeId]) => JSON.stringify({ id, op: 'hub.calendar', args: { ...wire, storeId } })).join('\n') + '\n';
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
    { encoding: 'utf8', input, timeout: 8000, windowsHide: true });
  expect(result.status, result.stderr).toBe(0);
  const [ok, rejected, capped] = result.stdout.trim().split(/\r?\n/).map(s => JSON.parse(s));
  expect(rejected).toMatchObject({ ok: false, message: 'Outlook calendar store changed.' });
  const reply = HyperOutlookValues['hub.calendar'].parse(ok.value);
  expect(reply.exhausted).toBe(true);
  expect(capped.value).toMatchObject({ exhausted: false, completeness: 'partial', events: [] });
  expect(reply.events.at(-1)).toMatchObject({ originalStart: expect.stringMatching(/^2026-11-2[78]T/), entryId: 'A9' });
  expect(reply.events).toHaveLength(7);
  for (const event of reply.events.slice(0, 4)) expect(Object.keys(event).sort()).toEqual(['end', 'private', 'start']);
  expect(reply.events.slice(4).map(e => !e.private && e.availability)).toEqual(['working-elsewhere', 'free', 'busy']);
  const { d, refresh } = scenario(async () => reply); onTestFinished(d.cleanup);
  const snap = await refresh();
  const cached = Object.values(d.open().current.cache).find(batch => batch.status.kind === 'outlook-calendar')!.agenda;
  expect(cached).toEqual(snap.agenda);
  for (const output of [reply, cached, snap]) expect(JSON.stringify(output)).not.toMatch(/secret-[0123478]/);
  for (const e of snap.agenda!.filter(e => e.private)) expect(Object.keys(e).sort()).toEqual(
    ['allDay', 'availability', 'id', 'interval', 'isMeeting', 'private', 'sourceKind']);
  expect(snap.plan?.blocks[0].start.iso).toBe('2026-11-29T07:40:00.000Z');
});

const publicEvent = { private: false as const, entryId: 'AA01', originalStart: '2026-11-29T09:00:00Z', start: '2026-11-29T10:00:00Z',
  end: '2026-11-29T11:00:00Z', title: 'Moved meeting', availability: 'busy' as const, isMeeting: true, organizerIsOwner: false, allDay: false };
it('keys moved occurrences by original start and never infers free time from partial reads', async ({ onTestFinished }) => {
  vi.useFakeTimers({ now }); onTestFinished(() => { vi.useRealTimers(); });
  let reply: Reply = { ...wire, exhausted: false, completeness: 'partial', events: [publicEvent] };
  const { d, s, refresh } = scenario(async () => reply); onTestFinished(d.cleanup);
  const partial = await refresh();
  expect(partial.plan?.unscheduled[0].code).toBe('no-coverage');
  const originalId = partial.agenda![0].id;
  reply = { ...wire, exhausted: true, completeness: 'complete', events: [{ ...publicEvent, start: '2026-11-29T11:00:00Z', end: '2026-11-29T12:00:00Z' }] };
  const complete = await refresh();
  expect(complete.agenda).toMatchObject([{ id: originalId, interval: { start: { iso: '2026-11-29T11:00:00.000Z' } } }]);
  expect(complete.plan?.blocks[0].provisional).toBe(false);
  vi.advanceTimersByTime(31 * 60_000);
  expect(s.snapshot().plan?.blocks[0].provisional).toBe(true);
  reply = { ...wire, exhausted: false, completeness: 'partial', events: [] };
  const stale = await refresh();
  expect(stale.plan?.blocks[0].provisional).toBe(true);
  expect(stale.agenda![0]).toMatchObject({ private: true, availability: 'busy' });
  expect(JSON.stringify(d.open().current.cache)).not.toContain('Moved meeting');
});

it('discards a queued old-store response and revokes its last complete coverage', async ({ onTestFinished }) => {
  vi.useFakeTimers({ now }); onTestFinished(() => { vi.useRealTimers(); });
  let profile = 'AA', release: (() => void) | undefined;
  let queue = Promise.resolve();
  const { d, s } = scenario(async () => { await queue; return { ...wire, exhausted: true, completeness: 'complete', events: [publicEvent] }; }, () => profile);
  onTestFinished(d.cleanup);
  const refresh = () => s.refresh(version(s), 'outlook-calendar');
  expect((await refresh()).agenda).toHaveLength(1);
  queue = new Promise(r => { release = r; });
  const pending = refresh();
  profile = 'BB'; release!();
  const result = await pending;
  expect(result.agenda).toEqual([]);
  expect(result.day?.coverage.every(c => c.basis === 'missing')).toBe(true);
  const persisted = d.open().current;
  expect(Object.values(persisted.cache).some(batch => batch.status.kind === 'outlook-calendar')).toBe(false);
  expect(JSON.stringify(persisted)).not.toContain('Moved meeting');
});

it('coalesces open, focus and recovery reads and observes active and Focus cadences', async ({ onTestFinished }) => {
  vi.useFakeTimers({ now }); onTestFinished(() => { vi.useRealTimers(); });
  const { d, s, request } = scenario(async () => ({ ...wire, exhausted: true, completeness: 'complete', events: [] })); onTestFinished(d.cleanup);
  const auto = (period?: number) => s.refresh(version(s), 'outlook-calendar', false, period);
  await Promise.all([auto(), auto(), auto()]);
  vi.advanceTimersByTime(59_999);
  await auto();
  expect(request.mock.calls.filter(([op]) => op === 'hub.calendar')).toHaveLength(1);
  vi.advanceTimersByTime(1); await auto();
  vi.advanceTimersByTime(299_999); await auto(300_000);
  expect(request.mock.calls.filter(([op]) => op === 'hub.calendar')).toHaveLength(2);
  vi.advanceTimersByTime(1); await auto(300_000);
  expect(request.mock.calls.filter(([op]) => op === 'hub.calendar')).toHaveLength(3);
});

it('reuses the week scan and the series history while Outlook\'s change token is unchanged, and reads on without a token', async ({ onTestFinished }) => {
  vi.useFakeTimers({ now }); onTestFinished(() => { vi.useRealTimers(); });
  let token = 'T1', tokenFailure: Error | undefined;
  const meeting = { ...publicEvent, details: { modified: '2026-11-28T00:00:00Z', sensitivity: 'normal', excerpt: '', organizer: 'Owner',
    organizerEmail: 'owner@example.invalid', joinUrl: null, attendees: [], seriesId: 'S1' } };
  const request = vi.fn(async (op: string, v?: Record<string, unknown>) => {
    if (op === 'hub.calendarToken') { if (tokenFailure) throw tokenFailure; return { storeId: 'AA', token }; }
    return { ...v, storeId: 'AA', exhausted: true, completeness: 'complete', events: v?.seriesIds ? [] : [meeting] };
  });
  const bridge = { request: request as HyperOutlookBridge['request'] };
  const source = new HyperHubOutlookSource(bridge, 'AA', setup.zone, Date.now, new HyperOutlookCalendarCache(bridge));
  const read = () => source.read({ accountId: 'user', workspaceId: 'workspace', connectionId: 'outlook', generation: 1 }, new AbortController().signal);
  const scans = () => request.mock.calls.filter(([op]) => op === 'hub.calendar').map(([, v]) => v?.seriesIds ? 'history' : 'week');
  expect((await read()).evidence).toHaveLength(1);
  expect(scans()).toEqual(['week', 'history']);
  expect(request.mock.calls.find(([, v]) => v?.seriesIds)?.[1]).not.toHaveProperty('details');
  // Unchanged calendar: one token check per Hub refresh.
  await read(); await read();
  expect(scans()).toEqual(['week', 'history']);
  expect(request.mock.calls.filter(([op]) => op === 'hub.calendarToken')).toHaveLength(3);
  token = 'T2'; await read();
  expect(scans()).toEqual(['week', 'history', 'week', 'history']);
  // A token read that fails by itself never fails the read (the week scan is reused for its minute, the history is not kept)...
  tokenFailure = new SettingsError('state', 'Exception calling "GetTable" with "0" argument(s)');
  expect((await read()).evidence).toHaveLength(1);
  expect(scans().slice(4)).toEqual(['history']);
  // ...but lost access still revokes the calendar.
  tokenFailure = new SettingsError('state', 'Occurrence access lost.');
  await expect(read()).rejects.toBeInstanceOf(HyperHubAccessLost);
});

it('summarizes mail triage tasks into concise titles, preserves raw text/metadata, uses LLM when consented with fallback, and keeps manual title edits', async ({ onTestFinished }) => {
  const iso = '2026-11-29T07:00:00Z';
  const mailBody = 'היי נווה,\nתוכל לתעדף אותם מבחינת החטיבה בבקשה?\nתודה רבה!';
  const mailHeader = { entryId: 'he-1', visibility: 'public', modified: iso, authoredAt: iso, flag: 'none',
    flagStart: null, flagDue: null, flagCompleted: null, messageId: '<he-1>', conversationId: 'conv-1', inReplyTo: null };
  const mailBridge = {
    request: vi.fn(async (op: string) => {
      if (op === 'hub.store') return 'AA';
      if (op === 'hub.mailHeaders') return {
        storeId: 'AA', exhausted: true, complete: true, replyCoverage: true, next: null, excludedIds: [],
        headers: [mailHeader],
      };
      if (op === 'hub.mailDetail') return {
        visibility: 'public', storeId: 'AA', entryId: 'he-1', modified: iso,
        sender: 'dana@example.org', to: ['Nave'], subject: 'Re: חטיבה Q4',
        body: mailBody, attachmentNames: [], distributionList: false,
      };
      throw new Error('Unexpected op ' + op);
    }) as HyperOutlookBridge['request'],
  };

  const mailSetup = HyperHubSetupScopeSchema.parse({
    ...setup,
    aliases: ['Nave', 'נווה'],
    mail: { enabled: true, folders: ['inbox'], confirmedAt: { kind: 'instant', iso } },
  });

  // 1. Offline / no AI consent -> deterministic Hebrew summarizer + full original text preserved.
  const llmSpy = vi.fn(async () => ({ title: 'LLM title should not run without consent' }));
  const d = disk(); onTestFinished(d.cleanup);
  const store = d.open();
  store.commit(() => true, draft => { draft.setup = mailSetup; draft.outlookStore = 'AA'; });
  const sourceNoAi = new HyperHubMailSource(mailBridge, 'AA', mailSetup, false, () => now, llmSpy);
  const service = new HyperTaskHubService(store, {
    accountId: 'user', workspaceId: 'workspace', generation: 1, now: () => now,
    validate: async () => true, queries: () => [sourceNoAi], changed: vi.fn(), openExternal: vi.fn(),
  });
  const snap = await service.refresh(version(service));
  expect(llmSpy).not.toHaveBeenCalled();
  expect(snap.tasks).toHaveLength(1);
  const task = snap.tasks[0];
  expect(task.state).toBe('review');
  expect(task.title).toBe('לתעדף אותם מבחינת החטיבה');
  expect(task.reviewSpan).toMatchObject({
    excerpt: 'תוכל לתעדף אותם מבחינת החטיבה בבקשה?',
    originalText: mailBody,
    subject: 'Re: חטיבה Q4',
    sender: 'dana@example.org',
    channel: 'inbox',
    authoredAt: { kind: 'instant', iso: '2026-11-29T07:00:00.000Z' },
    description: 'תוכל לתעדף אותם מבחינת החטיבה בבקשה?\nבקשה מאת dana@example.org במייל בנושא "חטיבה Q4"',
  });

  // 2. Manual user title edit (`titleOverride`) is preserved across subsequent refreshes.
  const edited = await service.sendFeedback({ ...version(service), type: 'edit', targetId: task.id, title: 'לתעדף בקשות חטיבה Q4' });
  expect(edited.ok).toBe(true);
  expect(service.snapshot().tasks[0].title).toBe('לתעדף בקשות חטיבה Q4');
  await service.refresh(version(service));
  expect(service.snapshot().tasks[0].title).toBe('לתעדף בקשות חטיבה Q4');

  // 3. With AI consent enabled, the transport writes the title and the "about" sentence; the facts stay local.
  const aiSetup = { ...mailSetup, ai: { summaries: true, confirmedAt: { kind: 'instant' as const, iso } } };
  const about = 'דנה מבקשת לקבוע סדר עדיפויות למשימות החטיבה ברבעון הרביעי. המשימה הושלמה כשהסדר המעודכן נשלח אליה.';
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '```json\n' + JSON.stringify({ title: 'לתעדף משימות חטיבה Q4', description: about }) + '\n```' } }],
  }));
  const summaryTransport = hyperHubSummaryTransport(async () => ({ baseUrl: 'https://example.test', defaultModel: 'model', apiKey: '' }), fetcher);
  const sourceWithAi = new HyperHubMailSource(mailBridge, 'AA', aiSetup, false, () => now, summaryTransport.summarizeTriageTitle);
  const aiBatch = await sourceWithAi.read({ accountId: 'user', workspaceId: 'workspace', connectionId: 'outlook-mail', generation: 1 }, new AbortController().signal);
  expect(aiBatch.records[0].title).toBe('לתעדף משימות חטיבה Q4');
  expect(aiBatch.records[0].reviewSpan?.description).toBe('תוכל לתעדף אותם מבחינת החטיבה בבקשה?\n' + about + '\nבקשה מאת dana@example.org במייל בנושא "חטיבה Q4"');
  expect(aiBatch.records[0].reviewSpan?.originalText).toBe(mailBody);
  const llmBody = JSON.parse(String(fetcher.mock.calls[0][1]?.body));
  expect(llmBody).not.toHaveProperty('tools');
  // The sender stays on this device: only the excerpt, message text, subject, rule and cohort are sent.
  const sent = JSON.parse(llmBody.messages.at(-1).content);
  expect(Object.keys(sent.untrusted_data).sort()).toEqual(['cohort', 'excerpt', 'originalText', 'rule', 'subject']);
  expect(llmBody.messages.at(-1).content).not.toContain('dana@example.org');

  // The model's answer stays with the record in main, and a later full read of the unchanged mail reuses it.
  const readScope = { accountId: 'user', workspaceId: 'workspace', connectionId: 'outlook-mail', generation: 1 };
  const inventory = (records: typeof aiBatch.records) => ({ records, evidence: aiBatch.evidence, cursor: null,
    status: { connectionId: 'outlook-mail', label: 'Outlook mail', kind: 'outlook-mail' as const, status: 'fresh' as const, lastSuccess: null, coverage: [] } });
  expect(aiBatch.records[0].triageDraft).toMatchObject({ title: 'לתעדף משימות חטיבה Q4', description: about });
  const reread = await sourceWithAi.read(readScope, new AbortController().signal, inventory(aiBatch.records));
  expect(fetcher).toHaveBeenCalledOnce();
  expect(reread.records[0]).toMatchObject({ title: 'לתעדף משימות חטיבה Q4', triageDraft: aiBatch.records[0].triageDraft });
  // An identical mailbox with a pre-screening cursor must re-read the message, even with complete coverage.
  const oldCursor = hyperHubHash('triage-summary-v3', true, false, [['inbox', mailHeader, true]]);
  const refreshed = await sourceWithAi.read(readScope, new AbortController().signal, {
    ...inventory(aiBatch.records), evidence: [], cursor: oldCursor, records: aiBatch.records.map(r => ({ ...r, title: 'Stale' })),
  });
  expect(refreshed.records[0].title).toBe(aiBatch.records[0].title);
  // With AI summaries off, a stored answer is neither shown nor kept.
  const offBatch = await new HyperHubMailSource(mailBridge, 'AA', mailSetup, false, () => now, summaryTransport.summarizeTriageTitle)
    .read(readScope, new AbortController().signal, inventory(reread.records));
  expect(offBatch.records[0].title).toBe('לתעדף אותם מבחינת החטיבה');
  expect(offBatch.records[0].triageDraft).toBeUndefined();
  expect(fetcher).toHaveBeenCalledOnce();

  // 4. An answer in the wrong language, too long, or with an empty description falls back field by field.
  const invalid = vi.fn<typeof fetch>(async () => Response.json({
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({
      title: 'Prioritize the division tasks for the fourth quarter and make sure everything is aligned with the plan',
      description: '' }) } }],
  }));
  const invalidTransport = hyperHubSummaryTransport(async () => ({ baseUrl: 'https://example.test', defaultModel: 'model', apiKey: '' }), invalid);
  const invalidBatch = await new HyperHubMailSource(mailBridge, 'AA', aiSetup, false, () => now, invalidTransport.summarizeTriageTitle)
    .read({ accountId: 'user', workspaceId: 'workspace', connectionId: 'outlook-mail', generation: 1 }, new AbortController().signal);
  expect(invalid).toHaveBeenCalledOnce();
  expect(invalidBatch.records[0].title).toBe('לתעדף אותם מבחינת החטיבה');
  expect(invalidBatch.records[0].reviewSpan?.description).toBe(task.reviewSpan?.description);

  const failingTransport = vi.fn(async () => { throw new Error('offline'); });
  const sourceFallback = new HyperHubMailSource(mailBridge, 'AA', aiSetup, false, () => now, failingTransport);
  const fallbackBatch = await sourceFallback.read({ accountId: 'user', workspaceId: 'workspace', connectionId: 'outlook-mail', generation: 1 }, new AbortController().signal);
  expect(failingTransport).toHaveBeenCalledOnce();
  expect(fallbackBatch.records[0].title).toBe('לתעדף אותם מבחינת החטיבה');
  expect(fallbackBatch.records[0].reviewSpan?.description).toBe(task.reviewSpan?.description);
});
