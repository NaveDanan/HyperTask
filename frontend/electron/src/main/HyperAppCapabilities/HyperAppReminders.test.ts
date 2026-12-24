import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HyperAppCapabilityEvent } from '@shared/HyperAppCapabilities/HyperAppCapability';
import type { HyperAppHostOptions, HyperAppSender } from './HyperAppHost';
import type { HyperAppServices } from './HyperAppMain';

const electron = vi.hoisted(() => ({
  shown: [] as { title: string; body: string; emit(event: string): void; closed: boolean }[],
  resume: [] as (() => void)[],
}));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  class Notification extends EventEmitter {
    static isSupported() { return true; }
    closed = false;
    constructor(readonly options: { title: string; body: string }) { super(); }
    get title() { return this.options.title; }
    get body() { return this.options.body; }
    show() { electron.shown.push(this); }
    close() { this.closed = true; this.emit('close'); }
  }
  return { Notification, powerMonitor: { on: (_event: string, listener: () => void) => electron.resume.push(listener) } };
});
const { createHyperAppHost } = await import('./HyperAppHost');
const { hyperAppRemindersMain, hyperAppReminderNotification } = await import('./HyperAppReminders');
const { hyperAppMockScript } = await import('@shared/HyperAppCapabilities/HyperAppCapabilityIndex');

class FakeSender extends EventEmitter implements HyperAppSender {
  events: HyperAppCapabilityEvent[] = [];
  constructor(readonly id: number) { super(); }
  send(_channel: string, payload: unknown) { this.events.push(payload as HyperAppCapabilityEvent); }
  isDestroyed() { return false; }
}

describe('notification text', () => {
  const base = { appId: 'a', workspaceId: 'w', appName: 'Bills', locale: 'en-US' as const, missed: false };
  it('reads HyperTask · app · title, in the reminder’s language, and joins reminders due together', () => {
    expect(hyperAppReminderNotification({ ...base, items: [{ key: 'k', at: 0, title: 'Pay rent', body: 'Transfer to the landlord' }] }))
      .toEqual({ title: 'HyperTask · Bills · Pay rent', body: 'Transfer to the landlord' });
    expect(hyperAppReminderNotification({ ...base, items: [{ key: 'a', at: 0, title: 'One' }, { key: 'b', at: 0, title: 'Two' }] }))
      .toEqual({ title: 'HyperTask · Bills · 2 reminders', body: '• One\n• Two' });
    const missed = hyperAppReminderNotification({ ...base, locale: 'he', appName: 'חשבונות', missed: true, items: [{ key: 'k', at: Date.UTC(2026, 11, 24, 7), title: 'לשלם' }] });
    expect(missed.title).toBe('HyperTask · חשבונות · לשלם');
    expect(missed.body).toMatch(/^הוחמצה: הייתה אמורה להופיע ב-.+, כש-HyperTask היה סגור\.$/);
    const several = hyperAppReminderNotification({ ...base, missed: true, items: [{ key: 'a', at: 0, title: 'One' }, { key: 'b', at: 0, title: 'Two' }] });
    expect(several.title).toBe('HyperTask · Bills · 2 missed reminders');
    expect(several.body).toMatch(/^The first was due .+, while HyperTask was closed\.\n• One\n• Two$/);
  });
});

describe('reminders through the host', () => {
  let dir: string, support: string;
  const sender = new FakeSender(1);
  let appId: string;
  let opened: [string, string][];
  let host: ReturnType<typeof createHyperAppHost>;

  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'hyper-app-remind-'));
    support = path.join(dir, 'support');
    appId = randomUUID(); opened = []; sender.events = []; electron.shown.length = 0;
  });
  afterEach(async () => { await host?.stop(); await fsp.rm(dir, { recursive: true, force: true }); });

  function setup() {
    host = createHyperAppHost({
      modules: [hyperAppRemindersMain],
      services: { supportDirectory: support, openApp: (workspaceId: string, id: string) => opened.push([workspaceId, id]) } as unknown as HyperAppServices,
      trusted: { isTrustedSender: () => true }, identity: async () => ({ authType: 1, userId: '1', workspaceId: 'w' }), log: () => {},
    } satisfies HyperAppHostOptions);
    const op = (raw: object) => host.handle({ sender }, raw) as Promise<any>;
    let session = '';
    const open = async () => { session = (await op({ op: 'open', appId, name: 'Bills', workspaceId: 'w', locale: 'en-US' })).value.session; return session; };
    const call = (method: string, args: object, extra: object = {}) =>
      op({ op: 'call', session, id: randomUUID(), mode: 'saved', method, args, blobs: [], gestureAgeMs: 10, ...extra });
    const asked = async () => {
      await vi.waitFor(() => expect(sender.events.some(event => event.type === 'ask')).toBe(true));
      return sender.events.find(event => event.type === 'ask') as Extract<HyperAppCapabilityEvent, { type: 'ask' }>;
    };
    const answer = async (ask: string, value: 'allow' | 'deny' | 'dismiss') => { await op({ op: 'answer', session, ask, answer: value }); sender.events = []; };
    const accountFile = async () => {
      const account = (await fsp.readdir(path.join(support, 'hyper_apps'))).find(name => /^[0-9a-f]{32}$/.test(name))!;
      return path.join(support, 'hyper_apps', account, 'reminders.json');
    };
    /** Sets one reminder, allowing the card when it shows. */
    const allowFirst = async (args: object) => {
      const pending = call('remind.set', args);
      await answer((await asked()).ask, 'allow');
      return pending;
    };
    return { op, open, call, asked, answer, accountFile, allowFirst };
  }

  it('asks once, with a click, before the first reminder; then sets, lists and cancels silently', async () => {
    const { open, call, asked, answer, accountFile } = setup();
    await open();
    const at = Date.now() + 60 * 60_000;
    // No recent click: nothing is asked and nothing is set.
    expect(await call('remind.set', { key: 'rent', at, title: 'Pay rent' }, { gestureAgeMs: 400_000 })).toEqual({ ok: false, error: 'needsClick' });
    const first = call('remind.set', { key: 'rent', at, title: 'Pay\u202e rent', body: 'Monthly', repeat: 'monthly' });
    const ask = await asked();
    expect(ask.card.title).toEqual({ key: 'hyperApps.cap.reminders.ask.title' });
    expect(ask.card.rows![0]!.value).toMatch(/^Pay rent · /);
    await answer(ask.ask, 'allow');
    expect(await first).toEqual({ ok: true, value: true, blobs: [] });
    expect(sender.events).toContainEqual({ type: 'event', session: expect.any(String), event: 'remind.changed', data: null });
    // Stored: no card and no click needed for the next ones.
    expect(await call('remind.set', { key: 'call', at: at + 1000, title: 'Call' }, { gestureAgeMs: 10_000_000 })).toMatchObject({ ok: true, value: true });
    expect(sender.events.some(event => event.type === 'ask')).toBe(false);
    expect(await call('remind.list', {}, { gestureAgeMs: undefined })).toEqual({ ok: true, blobs: [], value: [
      { key: 'rent', at, title: 'Pay rent', body: 'Monthly', repeat: 'monthly' }, { key: 'call', at: at + 1000, title: 'Call' },
    ] });
    const stored = JSON.parse(await fsp.readFile(await accountFile(), 'utf8')).reminders;
    expect(stored[0]).toMatchObject({ appId, workspaceId: 'w', appName: 'Bills', locale: 'en-US', anchor: at, app: expect.stringMatching(new RegExp(`/${appId}$`)) });
    expect(await call('remind.cancel', { key: 'call' })).toMatchObject({ ok: true, value: 1 });
    expect(await call('remind.cancel', {})).toMatchObject({ ok: true, value: 1 });
    expect(await call('remind.list', {})).toMatchObject({ ok: true, value: [] });
  });

  it('refuses a time it could never use before asking, and remembers Don’t allow', async () => {
    const { open, call, asked, answer } = setup();
    await open();
    expect(await call('remind.set', { key: 'k', at: Date.now() - 5 * 60_000, title: 'Late' })).toEqual({ ok: false, error: 'badTime' });
    expect(await call('remind.set', { key: 'k', at: 1e300, title: 'Far' })).toEqual({ ok: false, error: 'badTime' });
    expect(await call('remind.set', { key: 'k', at: Date.now() + 1000, title: '   ' })).toEqual({ ok: false, error: 'badRequest' });
    expect(await call('remind.set', { key: 'k', at: Date.now() + 1000, title: 'x', repeat: 'hourly' })).toEqual({ ok: false, error: 'badRequest' });
    expect(await call('remind.set', { key: 'k'.repeat(81), at: Date.now() + 1000, title: 'x' })).toEqual({ ok: false, error: 'badRequest' });
    expect(sender.events.some(event => event.type === 'ask')).toBe(false);
    const first = call('remind.set', { key: 'k', at: Date.now() + 60_000, title: 'x' });
    await answer((await asked()).ask, 'deny');
    expect(await first).toEqual({ ok: false, error: 'denied' });
    expect(await call('remind.set', { key: 'k', at: Date.now() + 60_000, title: 'x' })).toEqual({ ok: false, error: 'denied' });
    expect(await call('remind.list', {})).toMatchObject({ ok: true, value: [] });
  });

  it('only pretends while the app is edited, and refuses in preview', async () => {
    const { open, call, allowFirst, op } = setup();
    await open();
    const at = Date.now() + 60 * 60_000;
    await allowFirst({ key: 'saved', at, title: 'Saved one' });
    expect(await call('remind.set', { key: 'draft', at: at - 1000, title: 'Draft one' }, { mode: 'draft' })).toMatchObject({ ok: true, value: true });
    expect(await call('remind.cancel', { key: 'saved' }, { mode: 'draft' })).toMatchObject({ ok: true, value: 1 });
    expect(await call('remind.list', {}, { mode: 'draft' })).toMatchObject({ value: [{ key: 'draft', at: at - 1000, title: 'Draft one' }] });
    // The saved app still has its reminder, and the draft's one was never scheduled.
    expect(await call('remind.list', {})).toMatchObject({ value: [{ key: 'saved' }] });
    expect(await call('remind.set', { key: 'p', at, title: 'p' }, { mode: 'preview' })).toEqual({ ok: false, error: 'notInPreview' });
    expect(await call('remind.cancel', {}, { mode: 'preview' })).toEqual({ ok: false, error: 'notInPreview' });
    expect(await call('remind.list', {}, { mode: 'preview' })).toMatchObject({ ok: true, value: [] });
    await op({ op: 'commit', appId, workspaceId: 'w' });
    expect(await call('remind.list', {}, { mode: 'draft' })).toMatchObject({ value: [{ key: 'saved' }] });
  });

  it('cancels the app’s reminders when access is removed, when the app is deleted, and from the access panel', async () => {
    const { open, call, allowFirst, op, accountFile } = setup();
    await open();
    const at = Date.now() + 60 * 60_000;
    await allowFirst({ key: 'a', at, title: 'A' });
    await call('remind.set', { key: 'b', at: at + 1, title: 'B' });
    sender.events = [];
    await op({ op: 'revoke', appId, workspaceId: 'w', grant: 'notify' });
    expect(await call('remind.list', {})).toMatchObject({ value: [] });
    expect(sender.events).toContainEqual(expect.objectContaining({ type: 'event', event: 'remind.changed' }));

    await allowFirst({ key: 'a', at, title: 'A' });
    let panel = (await op({ op: 'panel', appId, workspaceId: 'w' })).value;
    expect(panel.sections).toEqual([{ capability: 'reminders', rows: [expect.objectContaining({
      id: 'reminders', label: { key: 'hyperApps.cap.reminders.panel.summary', values: { count: 1 } }, actions: [expect.objectContaining({ id: 'cancel', danger: true })],
    })] }]);
    expect(await op({ op: 'act', appId, workspaceId: 'w', capability: 'reminders', row: 'reminders', action: 'confirm' })).toEqual({ ok: false, error: 'badRequest' });
    await op({ op: 'act', appId, workspaceId: 'w', capability: 'reminders', row: 'reminders', action: 'cancel' });
    panel = (await op({ op: 'panel', appId, workspaceId: 'w' })).value;
    expect(panel.sections[0].rows[0].label).toEqual({ key: 'hyperApps.cap.reminders.panel.confirm', values: { count: 1 } });
    await op({ op: 'act', appId, workspaceId: 'w', capability: 'reminders', row: 'reminders', action: 'confirm' });
    expect((await op({ op: 'panel', appId, workspaceId: 'w' })).value.sections).toEqual([]);

    await call('remind.set', { key: 'c', at, title: 'C' });
    expect(JSON.parse(await fsp.readFile(await accountFile(), 'utf8')).reminders).toHaveLength(1);
    expect(await op({ op: 'forget', appId, workspaceId: 'w' })).toEqual({ ok: true, value: true });
    expect(JSON.parse(await fsp.readFile(await accountFile(), 'utf8')).reminders).toEqual([]);
  });

  it('shows a due reminder as a notification that opens the app, and reports missed ones at the next start', async () => {
    const { open, call, allowFirst, accountFile } = setup();
    await host.start();
    await open();
    await allowFirst({ key: 'soon', at: Date.now() + 300, title: 'Stretch', body: 'Two minutes' });
    await vi.waitFor(() => expect(electron.shown).toHaveLength(1), { timeout: 3000 });
    expect(electron.shown[0]).toMatchObject({ title: 'HyperTask · Bills · Stretch', body: 'Two minutes' });
    electron.shown[0]!.emit('click');
    expect(opened).toEqual([['w', appId]]);
    expect(await call('remind.list', {})).toMatchObject({ value: [] });

    // Quit with one pending; it comes due while HyperTask is closed.
    await call('remind.set', { key: 'later', at: Date.now() + 200, title: 'Water plants', repeat: 'daily' });
    await host.stop();
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(electron.shown).toHaveLength(1);
    await host.start();
    await vi.waitFor(() => expect(electron.shown).toHaveLength(2));
    expect(electron.shown[1]!.title).toBe('HyperTask · Bills · Water plants');
    expect(electron.shown[1]!.body).toMatch(/^Missed: due .+, while HyperTask was closed\.$/);
    // A daily one moves to the next day.
    const [stored] = JSON.parse(await fsp.readFile(await accountFile(), 'utf8')).reminders;
    expect(stored.at).toBeGreaterThan(Date.now() + 23 * 60 * 60_000);
    expect(electron.resume).toHaveLength(1);
    // Signing out or switching accounts takes its notifications away.
    await host.stop();
    expect(electron.shown[1]!.closed).toBe(true);
  });

  it('has a checker stand-in that refuses what the host refuses', async () => {
    const { open, call, allowFirst } = setup();
    await open();
    await allowFirst({ key: 'first', at: Date.now() + 60_000, title: 'First' });
    const mock = new Function(`${hyperAppMockScript()}; return hyperMock;`)() as (method: string, args: unknown) => unknown;
    mock('remind.set', { key: 'first', at: Date.now() + 60_000, title: 'First' });
    const soon = Date.now() + 60 * 60_000;
    const cases: [string, unknown][] = [
      ['remind.set', { key: 'a', at: soon, title: 'Fine', body: 'b', repeat: 'weekly' }],
      ['remind.set', { key: 'a', at: Date.now() - 5 * 60_000, title: 'Late' }],
      ['remind.set', { key: 'a', at: Date.now() + 6 * 366 * 24 * 60 * 60_000, title: 'Far' }],
      ['remind.set', { key: 'a', at: '2026-01-01', title: 'Text time' }],
      ['remind.set', { key: '', at: soon, title: 'No key' }],
      ['remind.set', { key: 'k'.repeat(81), at: soon, title: 'Long key' }],
      ['remind.set', { key: 'a', at: soon, title: ' ' }],
      ['remind.set', { key: 'a', at: soon, title: 't'.repeat(81) }],
      ['remind.set', { key: 'a', at: soon, title: 't', body: 'b'.repeat(201) }],
      ['remind.set', { key: 'a', at: soon, title: 't', repeat: 'yearly' }],
      ['remind.set', { key: 'a', at: soon, title: 't', extra: 1 }],
      ['remind.cancel', { key: 'a' }],
      ['remind.cancel', { key: 5 }],
      ['remind.cancel', {}],
      ['remind.list', {}],
      ['remind.list', { key: 'a' }],
    ];
    for (const [method, args] of cases) {
      const real = await call(method, args as object);
      const fake = mock(method, structuredClone(args));
      // A refusal answers null in the checker (so set resolves false); anything else answers what the host does.
      expect({ method, args, value: fake }).toEqual({ method, args, value: real.ok ? real.value : null });
    }
    // The per-app limit too.
    for (let i = 0; i < 50; i++) mock('remind.set', { key: `k${i}`, at: soon, title: 't' });
    expect(mock('remind.set', { key: 'one more', at: soon, title: 't' })).toBeNull();
  });
});
