import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HYPER_APP_REMINDER_LIMITS } from '@shared/HyperAppCapabilities/HyperAppRemindersContract';
import {
  HyperAppRemindersSchedule, hyperAppReminderAllowed, hyperAppReminderNext, hyperAppReminderText,
  type HyperAppReminderEntry, type HyperAppReminderNotice,
} from './HyperAppRemindersSchedule';

const local = (year: number, month: number, day: number, hour = 9, minute = 0) => new Date(year, month - 1, day, hour, minute).getTime();
const wall = (ms: number) => { const date = new Date(ms); return [date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes()]; };

describe('next occurrence', () => {
  it('keeps the wall-clock time each day and week, also across a clock change', () => {
    const anchor = local(2026, 3, 20, 9, 30);
    // Daylight saving starts in late March in most places that use it: 09:30 stays 09:30.
    expect(wall(hyperAppReminderNext(anchor, 'daily', anchor))).toEqual([2026, 3, 21, 9, 30]);
    expect(wall(hyperAppReminderNext(anchor, 'daily', local(2026, 4, 2, 10)))).toEqual([2026, 4, 3, 9, 30]);
    expect(wall(hyperAppReminderNext(anchor, 'weekly', local(2026, 4, 2, 10)))).toEqual([2026, 4, 3, 9, 30]);
    expect(wall(hyperAppReminderNext(anchor, 'weekly', local(2026, 4, 3, 9, 30)))).toEqual([2026, 4, 10, 9, 30]);
  });

  it('takes the same day each month, or the month’s last day, without drifting', () => {
    const anchor = local(2027, 1, 31, 8);
    expect(wall(hyperAppReminderNext(anchor, 'monthly', anchor))).toEqual([2027, 2, 28, 8, 0]);
    expect(wall(hyperAppReminderNext(anchor, 'monthly', local(2027, 2, 28, 8)))).toEqual([2027, 3, 31, 8, 0]);
    expect(wall(hyperAppReminderNext(anchor, 'monthly', local(2027, 4, 1)))).toEqual([2027, 4, 30, 8, 0]);
    expect(wall(hyperAppReminderNext(local(2027, 12, 15), 'monthly', local(2027, 12, 20)))).toEqual([2028, 1, 15, 9, 0]);
  });

  it('jumps over years of missed times in a few steps', () => {
    const anchor = local(2020, 1, 1, 7);
    expect(wall(hyperAppReminderNext(anchor, 'daily', local(2026, 6, 10, 12)))).toEqual([2026, 6, 11, 7, 0]);
    expect(wall(hyperAppReminderNext(anchor, 'monthly', local(2026, 6, 10, 12)))).toEqual([2026, 7, 1, 7, 0]);
  });
});

it('keeps text to plain characters, a title on one line', () => {
  expect(hyperAppReminderText(' Pay\u202e rent\n\tnow\u0007 ', false)).toBe('Pay rent now');
  expect(hyperAppReminderText('Line one  \r\n\r\n  line\u200b two\u2028three', true)).toBe('Line one\nline two three');
});

describe('schedule', () => {
  let dir: string, account: string, now: number;
  let shown: HyperAppReminderNotice[];
  let allowed: Map<string, boolean | null>;
  const appA = `${'a'.repeat(32)}/${randomUUID()}`, appB = `${'b'.repeat(32)}/${randomUUID()}`;
  const entry = (app: string, key: string, at: number, extra: Partial<HyperAppReminderEntry> = {}): HyperAppReminderEntry => ({
    app, appId: app.split('/')[1]!, workspaceId: 'w', appName: app === appA ? 'Bills' : 'Plants', locale: 'en-US', key, at, anchor: at, title: key, ...extra,
  });
  const file = async () => JSON.parse(await fsp.readFile(path.join(account, 'reminders.json'), 'utf8'));
  let schedule: HyperAppRemindersSchedule;
  /** Lets a timer's check finish: it runs ahead of a read in the same queue, and re-arms right after. */
  const settle = async () => { await schedule.list(account, appA); await new Promise(resolve => setImmediate(resolve)); };

  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'hyper-app-reminders-'));
    account = path.join(dir, 'account');
    now = local(2026, 12, 24, 9);
    shown = []; allowed = new Map();
    schedule = new HyperAppRemindersSchedule({
      notify: notice => shown.push(notice), now: () => now, log: () => {},
      allowed: async (_dir, app) => allowed.has(app) ? allowed.get(app)! : true,
    });
  });
  afterEach(async () => { schedule.stop(); vi.useRealTimers(); await fsp.rm(dir, { recursive: true, force: true }); });

  it('adds, replaces, lists soonest first and cancels, per app, in the account file', async () => {
    await schedule.set(account, entry(appA, 'b', now + 2000));
    await schedule.set(account, entry(appA, 'a', now + 5000));
    await schedule.set(account, entry(appB, 'a', now + 1000));
    await schedule.set(account, entry(appA, 'a', now + 1000, { title: 'moved', body: 'note', repeat: 'weekly' }));
    expect(await schedule.list(account, appA)).toEqual([
      { key: 'a', at: now + 1000, title: 'moved', body: 'note', repeat: 'weekly' }, { key: 'b', at: now + 2000, title: 'b' },
    ]);
    expect((await file()).reminders).toHaveLength(3);
    expect(await schedule.cancel(account, appA, 'missing')).toBe(0);
    expect(await schedule.cancel(account, appA, 'b')).toBe(1);
    expect(await schedule.cancel(account, appA)).toBe(1);
    expect(await schedule.list(account, appA)).toEqual([]);
    expect(await schedule.list(account, appB)).toHaveLength(1);
  });

  it('holds at most 50 per app and 300 per account; replacing one counts once', async () => {
    for (let i = 0; i < HYPER_APP_REMINDER_LIMITS.perApp; i++) await schedule.set(account, entry(appA, `k${i}`, now + 1000));
    await expect(schedule.set(account, entry(appA, 'one more', now + 1000))).rejects.toMatchObject({ code: 'tooManyReminders' });
    await schedule.set(account, entry(appA, 'k0', now + 9000));
    const apps = Array.from({ length: 5 }, () => `${'c'.repeat(32)}/${randomUUID()}`);
    for (const app of apps) for (let i = 0; i < 50; i++) await schedule.set(account, entry(app, `k${i}`, now + 1000));
    await expect(schedule.set(account, entry(appB, 'x', now + 1000))).rejects.toMatchObject({ code: 'tooManyRemindersTotal' });
    expect((await file()).reminders).toHaveLength(300);
  });

  it('reports what came due while it was not running as missed, once per app, and keeps the rest', async () => {
    await schedule.set(account, entry(appA, 'rent', now - 3 * 60 * 60_000, { repeat: 'monthly', anchor: local(2026, 11, 24, 6) }));
    await schedule.set(account, entry(appA, 'call', now - 60_000));
    await schedule.set(account, entry(appB, 'water', now - 10_000));
    await schedule.set(account, entry(appB, 'later', now + 60 * 60_000));
    await schedule.start(account);
    expect(shown).toEqual([
      { appId: appA.split('/')[1], workspaceId: 'w', appName: 'Bills', locale: 'en-US', missed: true, items: [
        { key: 'rent', at: now - 3 * 60 * 60_000, title: 'rent', repeat: 'monthly' }, { key: 'call', at: now - 60_000, title: 'call' },
      ] },
      expect.objectContaining({ appName: 'Plants', missed: true, items: [expect.objectContaining({ key: 'water' })] }),
    ]);
    // The one-time ones are done; the monthly one moved to its next day, at its own time.
    expect(await schedule.list(account, appA)).toEqual([{ key: 'rent', at: local(2027, 1, 24, 6), title: 'rent', repeat: 'monthly' }]);
    expect((await schedule.list(account, appB)).map(item => item.key)).toEqual(['later']);
  });

  it('shows due reminders on time, together when due together, at most 5 per app per hour', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await schedule.start(account);
    for (let i = 0; i < 7; i++) await schedule.set(account, entry(appA, `r${i}`, now + (i + 1) * 60_000));
    await schedule.set(account, entry(appA, 'r6b', now + 7 * 60_000));
    for (let minute = 1; minute <= 7; minute++) {
      now += 60_000;
      await vi.advanceTimersByTimeAsync(60_000);
      await settle();
    }
    // Five notifications this hour; the sixth and seventh minutes wait for room.
    expect(shown.map(notice => notice.items.map(item => item.key))).toEqual([['r0'], ['r1'], ['r2'], ['r3'], ['r4']]);
    expect(shown.every(notice => !notice.missed)).toBe(true);
    now += 54 * 60_000 + 1;
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(shown.at(-1)!.items.map(item => item.key)).toEqual(['r5', 'r6', 'r6b']);
    expect(await schedule.list(account, appA)).toEqual([]);
  });

  it('drops reminders of an app that no longer allows them, and waits when that cannot be told', async () => {
    await schedule.set(account, entry(appA, 'gone', now - 1000));
    await schedule.set(account, entry(appB, 'unknown', now - 1000));
    allowed.set(appA, false); allowed.set(appB, null);
    await schedule.start(account);
    expect(shown).toEqual([]);
    expect(await schedule.list(account, appA)).toEqual([]);
    expect(await schedule.list(account, appB)).toHaveLength(1);
  });

  it('shows nothing after stop, and changes another account’s file on disk', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await schedule.start(account);
    await schedule.set(account, entry(appA, 'soon', now + 30_000));
    schedule.stop();
    now += 120_000;
    await vi.advanceTimersByTimeAsync(120_000);
    await settle();
    expect(shown).toEqual([]);
    // Not running: the file still changes (a delete finished at sign-in removes the app's reminders).
    expect(await schedule.cancel(account, appA)).toBe(1);
    expect((await file()).reminders).toEqual([]);
  });

  it('keeps what a stop interrupted, and reports it as missed at the next start', async () => {
    await schedule.set(account, entry(appA, 'due', now - 1000));
    let release!: () => void, asked!: () => void;
    const reading = new Promise<void>(resolve => { release = resolve; }), asking = new Promise<void>(resolve => { asked = resolve; });
    schedule = new HyperAppRemindersSchedule({ notify: notice => shown.push(notice), now: () => now, log: () => {}, allowed: async () => { asked(); await reading; return true; } });
    const started = schedule.start(account);
    // Stopped while the app's answer is being read.
    await asking;
    schedule.stop();
    release();
    await started;
    expect(shown).toEqual([]);
    expect(await schedule.list(account, appA)).toHaveLength(1);
    await schedule.start(account);
    expect(shown).toEqual([expect.objectContaining({ missed: true, items: [expect.objectContaining({ key: 'due' })] })]);
  });

  it('puts back what a stop during the file write kept from showing', async () => {
    await schedule.set(account, entry(appA, 'due', now - 1000, { repeat: 'daily' }));
    schedule.stop();
    // Stops once the answer was read, while the file is being written.
    const stopping: HyperAppRemindersSchedule = schedule = new HyperAppRemindersSchedule({
      notify: notice => shown.push(notice), now: () => now, log: () => {}, allowed: async () => { setImmediate(() => stopping.stop()); return true; },
    });
    await schedule.start(account);
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(shown).toEqual([]);
    expect(await schedule.list(account, appA)).toEqual([expect.objectContaining({ key: 'due', at: now - 1000 })]);
  });

  it('lets a restart during the file write see the reminder back, and report it as missed', async () => {
    await schedule.set(account, entry(appA, 'due', now - 1000));
    schedule.stop();
    let first = true, restarted: Promise<unknown> | undefined;
    const restarting: HyperAppRemindersSchedule = schedule = new HyperAppRemindersSchedule({
      notify: notice => shown.push(notice), now: () => now, log: () => {},
      allowed: async () => { if (first) { first = false; setImmediate(() => { restarting.stop(); restarted = restarting.start(account); }); } return true; },
    });
    await schedule.start(account);
    await vi.waitFor(() => expect(restarted).toBeDefined());
    await restarted;
    expect(shown).toEqual([expect.objectContaining({ missed: true, items: [expect.objectContaining({ key: 'due' })] })]);
    expect(await schedule.list(account, appA)).toEqual([]);
  });

  it('does not let new reminders push back a check that is already waiting', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await schedule.set(account, entry(appA, 'waiting', now - 1000));
    allowed.set(appA, null);
    await schedule.start(account);
    expect(shown).toEqual([]);
    allowed.delete(appA);
    for (let step = 1; step <= 3; step++) {
      now += 30_000;
      await vi.advanceTimersByTimeAsync(30_000);
      await settle();
      await schedule.set(account, entry(appB, `far${step}`, now + 24 * 60 * 60_000));
    }
    expect(shown.map(notice => notice.items[0]!.key)).toEqual(['waiting']);
  });

  it('changes nothing for a call cancelled while it waited its turn', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(schedule.set(account, entry(appA, 'x', now + 1000), controller.signal)).rejects.toThrow();
    expect(await schedule.list(account, appA)).toEqual([]);
  });

  it('starts empty from a file it cannot read, and skips entries it cannot use', async () => {
    await fsp.mkdir(account, { recursive: true });
    await fsp.writeFile(path.join(account, 'reminders.json'), '{oops');
    await schedule.start(account);
    expect(await schedule.list(account, appA)).toEqual([]);
    await fsp.writeFile(path.join(account, 'reminders.json'), JSON.stringify({ version: 1, reminders: [
      entry(appA, 'fine', now + 1000), { ...entry(appA, 'bad', now + 1000), app: '../../elsewhere' }, { nonsense: true },
    ] }));
    const fresh = new HyperAppRemindersSchedule({ notify: () => {}, now: () => now, log: () => {} });
    expect((await fresh.list(account, appA)).map(item => item.key)).toEqual(['fine']);
  });
});

describe('whether an app still allows reminders', () => {
  it('reads the app’s stored answer, and refuses a deleted or missing app', async () => {
    const account = await fsp.mkdtemp(path.join(os.tmpdir(), 'hyper-app-reminders-allowed-'));
    try {
      const app = `${'d'.repeat(32)}/${randomUUID()}`, dir = path.join(account, ...app.split('/'));
      expect(await hyperAppReminderAllowed(account, app)).toBe(false);
      await fsp.mkdir(dir, { recursive: true });
      const grants = (state: string) => fsp.writeFile(path.join(dir, 'grants.json'), JSON.stringify({ version: 1, grants: { notify: { state, at: 1, label: { key: 'k' } } } }));
      await grants('allow');
      expect(await hyperAppReminderAllowed(account, app)).toBe(true);
      await grants('deny');
      expect(await hyperAppReminderAllowed(account, app)).toBe(false);
      await grants('allow');
      await fsp.writeFile(path.join(dir, '.deleted'), '1');
      expect(await hyperAppReminderAllowed(account, app)).toBe(false);
    } finally { await fsp.rm(account, { recursive: true, force: true }); }
  });
});
