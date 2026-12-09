import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
const mock = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: mock.spawn }));
import { existsSync, readFileSync } from 'node:fs';
import { HyperOutlookBackgroundWaitMs, HyperOutlookBridge, HyperOutlookLost, HyperOutlookPauseMaxMs } from './HyperOutlookBridge';
import { hyperOutlookBackground, hyperOutlookIsBackground } from './HyperOutlookBackground';
import { HyperPeopleResolver } from './HyperPeopleResolver';
import { HyperVoiceCommandParser } from './HyperVoiceCommandParser';
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const status = { available: true, userName: 'Test', email: 'test@example.invalid' };
let bridge: HyperOutlookBridge;
function child() { return Object.assign(new EventEmitter(), { stdin: Object.assign(new EventEmitter(), { write: vi.fn() }), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() }); }
function requests(process: ReturnType<typeof child>) { return process.stdin.write.mock.calls.map(([line]) => JSON.parse(line)); }
beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); Object.defineProperty(process, 'platform', { ...platform, value: 'win32' }); bridge = new HyperOutlookBridge(); });
afterEach(() => { bridge.stop(); vi.useRealTimers(); Object.defineProperty(process, 'platform', platform); });
it('matches replies by id, buffers split UTF-8 lines and reuses a single hidden STA host', async () => {
  const process = child(); mock.spawn.mockReturnValue(process);
  const first = bridge.request('status', undefined), second = bridge.request('status', undefined);
  // One request at a time: the second is sent once the first is answered.
  const [a] = requests(process); expect(requests(process)).toHaveLength(1);
  const bytes = Buffer.from(JSON.stringify({ id: a.id, ok: true, value: status }) + '\n'); process.stdout.write(bytes.subarray(0, 20)); process.stdout.write(bytes.subarray(20));
  expect(await first).toEqual(status);
  const [, b] = requests(process);
  process.stdout.write(JSON.stringify({ id: b.id, ok: true, value: { ...status, userName: 'Návé' } }) + '\n');
  expect((await second).userName).toBe('Návé'); expect(mock.spawn).toHaveBeenCalledOnce();
  expect(mock.spawn.mock.calls[0][1]).toContain('-Sta'); expect(mock.spawn.mock.calls[0][2].windowsHide).toBe(true);
});
it('times out all in-flight calls, kills the host, and reconnects only for a new request', async () => {
  const process = child(); mock.spawn.mockReturnValue(process);
  const call = bridge.request('status', undefined), failed = expect(call).rejects.toThrow('timed out');
  await vi.advanceTimersByTimeAsync(30000); await failed; expect(process.kill).toHaveBeenCalled(); expect(mock.spawn).toHaveBeenCalledOnce();
  const next = child(); mock.spawn.mockReturnValue(next); const retry = bridge.request('status', undefined); const [request] = requests(next);
  next.stdout.write(JSON.stringify({ id: request.id, ok: true, value: status }) + '\n'); expect(await retry).toEqual(status); expect(mock.spawn).toHaveBeenCalledTimes(2);
});
it('allows 60 seconds for list and fails pending work on exit without replay', async () => {
  const process = child(); mock.spawn.mockReturnValue(process);
  const call = bridge.request('list', { start: '2026-11-01T00:00:00Z', end: '2026-12-01T00:00:00Z' }), failed = expect(call).rejects.toThrow('Classic Outlook');
  await vi.advanceTimersByTimeAsync(30000); expect(process.kill).not.toHaveBeenCalled(); process.emit('close', 1); await failed;
  const next = child(); mock.spawn.mockReturnValue(next); const retry = bridge.request('status', undefined); const [request] = requests(next);
  next.stdout.write(JSON.stringify({ id: request.id, ok: true, value: status }) + '\n'); await retry;
});
it.each(['not json\n', JSON.stringify({ id: 'x', ok: true, value: {}, injected: true }) + '\n'])('rejects malformed or unexpected protocol frames', async frame => {
  const process = child(); mock.spawn.mockReturnValue(process); const call = bridge.request('status', undefined), failed = expect(call).rejects.toThrow('invalid response'); process.stdout.write(frame); await failed;
});
it('validates operation payloads and maps stale writes to the renderer conflict message', async () => {
  const process = child(); mock.spawn.mockReturnValue(process);
  const call = bridge.request('status', undefined), failed = expect(call).rejects.toThrow('invalid response'); const [request] = requests(process);
  process.stdout.write(JSON.stringify({ id: request.id, ok: true, value: { available: 'yes' } }) + '\n'); await failed;
  const next = child(); mock.spawn.mockReturnValue(next); const conflict = bridge.request('update', { id: 'ABCD', expectedLastModified: '2026-11-16T08:00:00Z', patch: { subject: 'Test' }, send: false }); const rejected = expect(conflict).rejects.toThrow('Changed in Outlook — reloaded');
  const [update] = requests(next); next.stdout.write(JSON.stringify({ id: update.id, ok: false, kind: 'conflict', message: 'hyper_conflict' }) + '\n'); await rejected;
});
it('guards unsupported platforms and rejects invalid input before spawning', async () => {
  Object.defineProperty(process, 'platform', { ...platform, value: 'linux' }); await expect(bridge.request('status', undefined)).rejects.toMatchObject({ kind: 'unsupported' });
  await expect(bridge.request('open', { id: '../unsafe' })).rejects.toMatchObject({ kind: 'format' }); expect(mock.spawn).not.toHaveBeenCalled();
});
it('turns a colour id into the Outlook category write and reads the categories back', async () => {
  const process = child(); mock.spawn.mockReturnValue(process);
  const event = { id: 'ABCD', subject: 'Planning', start: '2026-11-16T08:00:00Z', end: '2026-11-16T09:00:00Z', allDay: false, location: '', body: '', organizer: '', isOrganizer: true, responseStatus: 1, attendees: [], attendeeCount: 0, busyStatus: 2, isRecurring: false, recurrenceState: 0, isCancelled: false, isPrivate: false, joinUrl: null, lastModified: '2026-11-16T07:30:00Z', categories: ['HyperTask Blue'] };
  const call = bridge.request('update', { id: 'ABCD', expectedLastModified: '2026-11-16T07:00:00Z', patch: { color: 'blue' }, send: false });
  const [request] = requests(process);
  expect(request.args.patch).toEqual({ color: { name: 'HyperTask Blue', outlook: 8, owned: expect.arrayContaining(['HyperTask Red', 'HyperTask Gray']) } });
  process.stdout.write(JSON.stringify({ id: request.id, ok: true, value: event }) + '\n'); expect(await call).toMatchObject({ categories: ['HyperTask Blue'] });
  const clear = bridge.request('update', { id: 'ABCD', expectedLastModified: '2026-11-16T07:30:00Z', patch: { color: null }, send: false }), [cleared] = requests(process).slice(1);
  expect(cleared.args.patch.color).toMatchObject({ name: null, outlook: 0 }); process.stdout.write(JSON.stringify({ id: cleared.id, ok: true, value: { ...event, categories: [] } }) + '\n'); await clear;
});

it('starts a request\'s timeout when it is sent: a short request queued behind a long one cannot time it out', async () => {
  const process = child(); mock.spawn.mockReturnValue(process);
  const create = bridge.request('create', { subject: 'Teams', start: '2026-11-18T10:00:00Z', end: '2026-11-18T10:30:00Z', allDay: false, location: '', body: '', attendees: [], send: false, onlineMeeting: 'teams' });
  const probe = bridge.request('status', undefined);
  await vi.advanceTimersByTimeAsync(40000);
  expect(process.kill).not.toHaveBeenCalled(); expect(requests(process)).toHaveLength(1);
  const [made] = requests(process);
  const event = { id: 'AB', subject: 'Teams', start: '2026-11-18T10:00:00.000Z', end: '2026-11-18T10:30:00.000Z', allDay: false, location: 'Microsoft Teams Meeting', body: '', organizer: 'Nave', isOrganizer: true, responseStatus: 1,
    attendees: [], attendeeCount: 0, busyStatus: 2, isRecurring: false, recurrenceState: 0, isCancelled: false, isPrivate: false, joinUrl: null, categories: [], lastModified: '2026-11-17T06:00:00.000Z' };
  process.stdout.write(JSON.stringify({ id: made.id, ok: true, value: event }) + '\n');
  expect(await create).toMatchObject({ id: 'AB' });
  const [, asked] = requests(process); process.stdout.write(JSON.stringify({ id: asked.id, ok: true, value: status }) + '\n');
  expect(await probe).toEqual(status);
});
it('gives a second voice recipient a directory budget after the first spends 3.5 seconds', async () => {
  const host = child(); mock.spawn.mockReturnValue(host);
  const parser = new HyperVoiceCommandParser({ peopleResolver: new HyperPeopleResolver(bridge) });
  const plan = parser.parse({ text: 'send an email to Aaron Mitchell and Dana Cohen', settings: null, signedIn: false });
  const reply = (id: string, name: string, email: string) => {
    const person = { name, email, title: '', department: '', phone: '', office: '', company: '', source: 'ad' };
    host.stdout.write(JSON.stringify({ id, ok: true, value: { people: [person], cutShort: false } }) + '\n');
  };

  expect(requests(host)).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(3500);
  reply(requests(host)[0].id, 'Aaron Mitchell', 'aaron@example.com');
  expect(requests(host)).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1000);
  reply(requests(host)[1].id, 'Dana Cohen', 'dana@example.com');

  expect((await plan).people.map(slot => slot.selected?.email)).toEqual([
    'aaron@example.com',
    'dana@example.com',
  ]);
});

it('caps the directory phase of a voice command at 10 seconds', async () => {
  const host = child(); mock.spawn.mockReturnValue(host);
  const parser = new HyperVoiceCommandParser({ peopleResolver: new HyperPeopleResolver(bridge) });
  const plan = parser.parse({
    text: 'send an email to Aaron Mitchell and Dana Cohen cc Lee Levi',
    settings: null,
    signedIn: false,
  });

  for (let index = 0; index < 2; index++) {
    await vi.advanceTimersByTimeAsync(3500);
    const { id } = requests(host)[index];
    host.stdout.write(JSON.stringify({ id, ok: true, value: { people: [], cutShort: false } }) + '\n');
  }
  expect(requests(host)[2].args.budgetMs).toBe(2850);
  await vi.advanceTimersByTimeAsync(3000);
  expect((await plan).people[2]).toMatchObject({ query: 'Lee Levi', cutShort: true, status: 'unresolved' });
  expect(host.kill).toHaveBeenCalledOnce();
});

it('a write that failed after Outlook began it is an unknown outcome; queued requests that never left are definitely not done', async () => {
  const process = child(); mock.spawn.mockReturnValue(process);
  const send = bridge.request('mail.send', { to: ['a@corp.example'], cc: [], subject: 'x', body: 'y', delivery: 'send', account: 'nave@corp.example' });
  const [sent] = requests(process);
  process.stdout.write(JSON.stringify({ id: sent.id, ok: false, kind: 'unknown', message: 'Outlook failed after it began saving or sending.' }) + '\n');
  await expect(send).rejects.toBeInstanceOf(HyperOutlookLost);
  const running = bridge.request('mail.account', undefined), queued = bridge.request('status', undefined);
  const lost = expect(running).rejects.toBeInstanceOf(HyperOutlookLost);
  const notSent = queued.then(() => null, error => error);
  process.emit('close', 1); await lost;
  const error = await notSent;
  expect(error).not.toBeInstanceOf(HyperOutlookLost); expect(error.message).toMatch(/not sent to Outlook/);
});
it('writes the host script as ASCII with a byte order mark, so any Windows code page reads it alike', () => {
  mock.spawn.mockReturnValue(child()); void bridge.request('status', undefined).catch(() => {});
  const args = mock.spawn.mock.calls[0][1] as string[], text = readFileSync(args[args.length - 1], 'utf8');
  expect(text.charCodeAt(0)).toBe(0xfeff);
  expect(/[^\x00-\x7f]/.test(text.slice(1))).toBe(false);
  expect(text).toContain('GetDefaultFolder(10)');
  expect(text).toContain('Hyper-OutlookPeople');
});

it('fails immediately while presence is closed, resets only the helper, and reconnects on the next new request', async () => {
  const first = child(); mock.spawn.mockReturnValue(first);
  const listeners = vi.fn(), off = bridge.onAvailability(listeners);
  const pending = bridge.request('status', undefined), rejected = expect(pending).rejects.toBeInstanceOf(HyperOutlookLost);
  const queued = bridge.request('status', undefined), notSent = expect(queued).rejects.toThrow('not sent to Outlook');
  bridge.setRunning(false); await rejected; await notSent;
  expect(first.kill).toHaveBeenCalledOnce(); await expect(bridge.request('status', undefined)).rejects.toThrow('Outlook is closed'); expect(mock.spawn).toHaveBeenCalledOnce();
  const next = child(); mock.spawn.mockReturnValue(next); bridge.setRunning(true);
  const retry = bridge.request('status', undefined); const [request] = requests(next);
  // Late output from the old helper cannot satisfy or reset a new request.
  first.stdout.write('invalid old host data\n');
  next.stdout.write(JSON.stringify({ id: request.id, ok: true, value: status }) + '\n');
  expect(await retry).toEqual(status); expect(listeners.mock.calls).toEqual([[false], [true]]); off();
});
it('drops a disconnected COM host without replaying work, then attaches for the next request', async () => {
  const first = child(); mock.spawn.mockReturnValue(first);
  const call = bridge.request('open', { id: 'ABCD' }), rejected = expect(call).rejects.toThrow('0x80010108'); const [sent] = requests(first);
  const queued = bridge.request('status', undefined), unsent = expect(queued).rejects.toThrow('not sent to Outlook');
  first.stdout.write(JSON.stringify({ id: sent.id, ok: false, kind: 'state', message: 'COM 0x80010108 RPC_E_DISCONNECTED' }) + '\n');
  await rejected; await unsent; expect(first.kill).toHaveBeenCalledOnce(); expect(mock.spawn).toHaveBeenCalledOnce();
  const next = child(); mock.spawn.mockReturnValue(next); const retry = bridge.request('status', undefined); const [request] = requests(next);
  next.stdout.write(JSON.stringify({ id: request.id, ok: true, value: status }) + '\n'); expect(await retry).toEqual(status);
});
it('retains the unknown outcome of an in-progress write when presence detects Outlook closing', async () => {
  const host = child(); mock.spawn.mockReturnValue(host);
  const write = bridge.request('mail.send', { to: ['a@corp.example'], cc: [], subject: 'x', body: 'y', delivery: 'send', account: 'nave@corp.example' });
  const unknown = expect(write).rejects.toBeInstanceOf(HyperOutlookLost); bridge.setRunning(false); await unknown;
  expect(mock.spawn).toHaveBeenCalledOnce(); expect(requests(host)).toHaveLength(1);
});

it('rechecks Hub access before a queued open reaches Outlook and continues with the next request', async () => {
  const host = child(); mock.spawn.mockReturnValue(host);
  const busy = bridge.request('status', undefined);
  const controller = new AbortController();
  const open = bridge.request('mail.open', { storeId: 'AA', entryId: 'BB', folder: 'inbox' }, () => controller.signal.throwIfAborted());
  const refused = expect(open).rejects.toThrow();
  const next = bridge.request('status', undefined);
  controller.abort();
  const reply = (id: string) => host.stdout.write(JSON.stringify({ id, ok: true, value: status }) + '\n');
  reply(requests(host)[0].id);
  await busy; await refused;
  expect(requests(host).map(r => r.op)).toEqual(['status', 'status']);
  reply(requests(host)[1].id); await next;
});
it('holds background work while the owner is busy in Outlook, sends the owner\'s requests first and marks background lines', async () => {
  const host = child(); mock.spawn.mockReturnValue(host);
  let busy = true; bridge.setBackgroundGate(() => busy);
  const reply = (id: string) => host.stdout.write(JSON.stringify({ id, ok: true, value: status }) + '\n');
  const background = hyperOutlookBackground(() => bridge.request('status', undefined));
  expect(requests(host)).toHaveLength(0);
  // The owner's own request is not held, and goes ahead of the waiting background request.
  const owner = bridge.request('status', undefined);
  expect(requests(host)).toHaveLength(1); expect(requests(host)[0].background).toBeUndefined();
  reply(requests(host)[0].id); await owner;
  await vi.advanceTimersByTimeAsync(5000); expect(requests(host)).toHaveLength(1);
  busy = false; await vi.advanceTimersByTimeAsync(1000);
  expect(requests(host)).toHaveLength(2); expect(requests(host)[1]).toMatchObject({ op: 'status', background: true });
  reply(requests(host)[1].id); await background;
});
it('runs held background work after the longest wait even while the owner stays busy', async () => {
  const host = child(); mock.spawn.mockReturnValue(host);
  bridge.setBackgroundGate(() => true);
  const background = hyperOutlookBackground(() => bridge.request('status', undefined));
  await vi.advanceTimersByTimeAsync(HyperOutlookBackgroundWaitMs - 1000); expect(requests(host)).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1000); expect(requests(host)).toHaveLength(1);
  host.stdout.write(JSON.stringify({ id: requests(host)[0].id, ok: true, value: status }) + '\n'); await background;
});
it('sends the owner\'s request ahead of queued background work and tells a running background scan to stop pausing', async () => {
  const host = child(); mock.spawn.mockReturnValue(host);
  const reply = (id: string) => host.stdout.write(JSON.stringify({ id, ok: true, value: status }) + '\n');
  const scan = hyperOutlookBackground(() => bridge.request('status', undefined));
  const queued = hyperOutlookBackground(() => bridge.request('status', undefined));
  const [sent] = requests(host);
  expect(sent).toMatchObject({ background: true, pauseMs: HyperOutlookPauseMaxMs, urgent: expect.stringMatching(/\.urgent$/) });
  expect(existsSync(sent.urgent)).toBe(false);
  // The owner's request waits for the running scan, which finds the urgent file at its next pause and stops pausing.
  const owner = bridge.request('status', undefined);
  expect(requests(host)).toHaveLength(1); expect(existsSync(sent.urgent)).toBe(true);
  reply(sent.id); await scan;
  // It then goes ahead of the background request queued before it, and the file is gone for that one.
  expect(requests(host)).toHaveLength(2); expect(requests(host)[1].background).toBeUndefined(); expect(existsSync(sent.urgent)).toBe(false);
  reply(requests(host)[1].id); await owner;
  expect(requests(host)[2]).toMatchObject({ background: true }); reply(requests(host)[2].id); await queued;
});
it('adds the pause budget to a background request\'s timeout, so pauses alone never time it out', async () => {
  const host = child(); mock.spawn.mockReturnValue(host);
  const span = { storeId: 'AA', start: '2026-11-01T00:00:00Z', end: '2026-12-01T00:00:00Z' };
  const scan = hyperOutlookBackground(() => bridge.request('hub.calendar', span)), lost = expect(scan).rejects.toBeInstanceOf(HyperOutlookLost);
  await vi.advanceTimersByTimeAsync(60_000 + HyperOutlookPauseMaxMs - 1); expect(host.kill).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1); await lost; expect(host.kill).toHaveBeenCalledOnce();
  // The owner's own scan never pauses: it keeps the plain timeout.
  const next = child(); mock.spawn.mockReturnValue(next);
  const owner = bridge.request('hub.calendar', span), failed = expect(owner).rejects.toThrow('timed out');
  await vi.advanceTimersByTimeAsync(60_000); await failed; expect(next.kill).toHaveBeenCalledOnce();
});
it('starts the host outside a background caller\'s context, so its replies and reports are not background work', async () => {
  const host = child(); let spawnedInBackground: boolean | undefined;
  mock.spawn.mockImplementation(() => { spawnedInBackground = hyperOutlookIsBackground(); return host; });
  const call = hyperOutlookBackground(() => bridge.request('status', undefined));
  expect(spawnedInBackground).toBe(false);
  host.stdout.write(JSON.stringify({ id: requests(host)[0].id, ok: true, value: status }) + '\n'); await call;
});
