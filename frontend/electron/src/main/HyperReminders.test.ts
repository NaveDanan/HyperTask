import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hyperReminderSnoozeMs, type HyperReminderInput } from '@shared/HyperReminders';
import { HyperReminders } from './HyperReminders';
import type { HyperCloudReminder, HyperCloudReminderChange } from '../../../../hypercloud/server/src/HyperCloudReminderProtocol';

const workspace = '28c261bb-78f1-4156-9aa4-96b8e4d12050';
const otherWorkspace = '44c261bb-78f1-4156-9aa4-96b8e4d12050';
const start = Date.parse('2026-03-01T10:00:00Z');
const dueAt = new Date(start + 60_000).toISOString();
const input: HyperReminderInput = { kind: 'task', title: 'Review progress', target: { viewId: 'view', itemId: 'row' },
  dueAt, timeZone: 'Asia/Jerusalem', email: false };

describe('desktop reminders', () => {
  let directory: string;
  let services: HyperReminders[];
  const notify = vi.fn();
  const focus = vi.fn();

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'hypertask-reminders-test-'));
    services = [];
    vi.useFakeTimers();
    vi.setSystemTime(start);
    vi.clearAllMocks();
  });

  afterEach(() => {
    for (const service of services) service.invalidate();
    vi.useRealTimers();
    rmSync(directory, { recursive: true, force: true });
  });

  function open(account = 'account') {
    const service = new HyperReminders({ directory, notify, focus, changed: vi.fn() });
    service.activate(account, '1');
    services.push(service);
    return service;
  }

  function snapshot(service: HyperReminders, workspaceId = workspace) {
    const result = service.snapshot(workspaceId);
    if (!result.ok) throw new Error(result.code);
    return result.value;
  }

  it('fires at the due time, routes the native click and acknowledges delivery once', () => {
    const service = open();
    expect(service.act(workspace, { type: 'save', input }).ok).toBe(true);
    vi.advanceTimersByTime(59_999);
    expect(notify).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(notify).toHaveBeenCalledOnce();
    const first = snapshot(service);
    expect(first.fired).toEqual([expect.objectContaining({ state: 'fired', missed: false })]);
    expect(snapshot(service).fired).toEqual(first.fired);
    notify.mock.calls[0][2]();
    service.acknowledge(first.receipt);
    expect(focus).toHaveBeenCalledOnce();
    const clicked = snapshot(service);
    expect(clicked.open).toEqual({ workspaceId: workspace, target: input.target });
    expect(clicked.fired).toEqual([]);
    service.acknowledge(clicked.receipt);
    expect(snapshot(service).open).toBeNull();
    service.fireDue();
    expect(notify).toHaveBeenCalledOnce();
  });

  it('fires overdue reminders once as missed after a restart', () => {
    const original = open();
    original.act(workspace, { type: 'save', input });
    original.invalidate();
    vi.setSystemTime(start + 61_000);
    const restarted = open();
    expect(snapshot(restarted).fired[0]).toMatchObject({ missed: true, state: 'fired' });
    restarted.invalidate();
    expect(snapshot(open()).fired).toEqual([]);
    expect(notify).toHaveBeenCalledOnce();
  });

  it('persists snoozing and dismisses without rescheduling', () => {
    const original = open();
    original.act(workspace, { type: 'save', input });
    vi.advanceTimersByTime(60_000);
    const { id, revision } = snapshot(original).reminders[0];
    expect(original.act(workspace, { type: 'snooze', id }).ok).toBe(true);
    const snoozed = snapshot(original).reminders[0];
    expect(original.act(workspace, { type: 'snooze', id, firedRevision: revision }).ok).toBe(true);
    expect(snapshot(original).reminders[0]).toEqual(snoozed);
    expect(snapshot(original).fired).toEqual([]);
    original.invalidate();
    const restarted = open();
    expect(snapshot(restarted).reminders[0]).toMatchObject({ state: 'snoozed', missed: false });
    vi.advanceTimersByTime(hyperReminderSnoozeMs - 1);
    expect(notify).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(restarted.act(workspace, { type: 'dismiss', id, firedRevision: revision }).ok).toBe(true);
    expect(snapshot(restarted).reminders[0].state).toBe('fired');
    expect(restarted.act(workspace, { type: 'dismiss', id }).ok).toBe(true);
    expect(restarted.act(workspace, { type: 'snooze', id, firedRevision: snoozed.revision }).ok).toBe(true);
    expect(snapshot(restarted).reminders).toEqual([]);
  });

  it('snoozes until a chosen future time', () => {
    const reminders = open();
    reminders.act(workspace, { type: 'save', input });
    vi.advanceTimersByTime(60_000);
    const { id } = snapshot(reminders).reminders[0];
    expect(reminders.act(workspace, { type: 'snooze', id, until: new Date(Date.now()).toISOString() })).toEqual({ ok: false, code: 'invalid' });
    const until = new Date(Date.now() + 3_600_000).toISOString();
    expect(reminders.act(workspace, { type: 'snooze', id, until }).ok).toBe(true);
    expect(snapshot(reminders).reminders[0]).toMatchObject({ state: 'snoozed', input: { dueAt: until } });
  });

  it.each([
    ['save', dueAt, false],
    ['save', null, true],
    ['snooze', dueAt, false],
    ['snooze', null, true],
  ] as const)('resets email delivery state only when %s changes the due time (%s, %s)', (type, emailedAt, emailUncertain) => {
    const id = '1dc261bb-78f1-4156-9aa4-96b8e4d12050';
    const stamp = new Date(start).toISOString();
    const emailInput = { ...input, email: true };
    writeFileSync(join(directory, 'account.json'), JSON.stringify({ version: 1, reminders: [{
      id, workspaceId: workspace, input: emailInput, state: 'pending', missed: false, revision: start,
      createdAt: stamp, updatedAt: stamp, emailedAt, emailUncertain, deleted: false,
      cloud: { origin: 'https://example.test', userId: otherWorkspace, dirty: false },
    }] }));
    const service = open();
    const reschedule = (time: string) => service.act(workspace, type === 'save'
      ? { type, id, input: { ...emailInput, dueAt: time } }
      : { type, id, until: time });

    expect(reschedule(dueAt).ok).toBe(true);
    expect(snapshot(service).reminders[0]).toMatchObject({ emailedAt, emailUncertain });
    const later = new Date(start + 3_600_000).toISOString();
    expect(reschedule(later).ok).toBe(true);
    expect(snapshot(service).reminders[0]).toMatchObject({ input: { dueAt: later }, emailedAt: null, emailUncertain: false });
  });

  it('syncs email scheduling independently of the desktop firing state', async () => {
    let remote: HyperCloudReminder | undefined;
    const write = vi.fn(async (_workspaceId: string, change: HyperCloudReminderChange) => {
      remote = { ...change, createdAt: new Date(start).toISOString(), updatedAt: new Date().toISOString(),
        emailedAt: remote?.emailedAt ?? null, emailUncertain: false };
      return remote;
    });
    const service = new HyperReminders({ directory, notify, focus, changed: vi.fn(), cloud: {
      identity: () => ({ origin: 'https://example.test', userId: '44c261bb-78f1-4156-9aa4-96b8e4d12050', accountId: '1' }),
      list: async () => ({ emailAvailable: true, reminders: remote ? [remote] : [] }), write,
    } });
    service.activate('account', '1');
    services.push(service);
    snapshot(service);
    await vi.advanceTimersByTimeAsync(0);
    expect(snapshot(service).email).toBe('available');
    expect(service.act(workspace, { type: 'save', input: { ...input, email: true } }).ok).toBe(true);
    expect(snapshot(service).reminders[0].emailSyncPending).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(snapshot(service).fired[0]).toMatchObject({ state: 'fired' });
    expect(write).toHaveBeenCalledOnce();
    remote = { ...remote!, emailedAt: dueAt };
    service.requestSync();
    await vi.advanceTimersByTimeAsync(0);
    expect(snapshot(service).reminders[0]).toMatchObject({ state: 'fired', emailedAt: dueAt, emailSyncPending: false });
    expect(notify).toHaveBeenCalledOnce();
  });

  it('refuses a change approved against an older revision, checked with the write', () => {
    const service = open();
    service.act(workspace, { type: 'save', input });
    const { id, revision } = snapshot(service).reminders[0];
    vi.advanceTimersByTime(1);
    // The panel edits the reminder; a bot change approved against the earlier revision must not overwrite it.
    expect(service.act(workspace, { type: 'save', id, input: { ...input, title: 'Panel edit' } }).ok).toBe(true);
    expect(service.act(workspace, { type: 'save', id, input: { ...input, title: 'Bot edit' } }, { revision })).toEqual({ ok: false, code: 'changed' });
    expect(service.act(workspace, { type: 'delete', id }, { revision })).toEqual({ ok: false, code: 'changed' });
    expect(snapshot(service).reminders[0]).toMatchObject({ id, input: { title: 'Panel edit' } });
    const current = snapshot(service).reminders[0].revision;
    expect(service.act(workspace, { type: 'delete', id }, { revision: current }).ok).toBe(true);
    expect(snapshot(service).reminders).toEqual([]);
  });

  it('reports whether HyperCloud acknowledged a removal, and never for another account', async () => {
    let acknowledge = false;
    const write = vi.fn(async (_workspaceId: string, change: HyperCloudReminderChange): Promise<HyperCloudReminder> => {
      if (!acknowledge) throw new Error('offline');
      return { ...change, createdAt: new Date(start).toISOString(), updatedAt: new Date().toISOString(), emailedAt: null, emailUncertain: false };
    });
    const service = new HyperReminders({ directory, notify, focus, changed: vi.fn(), cloud: {
      identity: () => ({ origin: 'https://example.test', userId: '44c261bb-78f1-4156-9aa4-96b8e4d12050', accountId: '1' }),
      list: async () => ({ emailAvailable: true, reminders: [] }), write,
    } });
    service.activate('account', '1');
    services.push(service);
    snapshot(service);
    await vi.advanceTimersByTimeAsync(0);
    service.act(workspace, { type: 'save', input: { ...input, email: true } });
    const { id } = snapshot(service).reminders[0];
    service.act(workspace, { type: 'delete', id });
    const account = service.activeAccount();
    expect(service.cloudState(id, account)).toBe('pending');
    const offline = service.settle(id, 1_000, account);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(offline).resolves.toBe('pending');
    acknowledge = true;
    const online = service.settle(id, 1_000, account);
    await vi.advanceTimersByTimeAsync(0);
    await expect(online).resolves.toBe('confirmed');
    // Another account (or the same one activated again) never reports this account's acknowledgement.
    service.invalidate();
    service.activate('account', '1');
    expect(service.cloudState(id, account)).toBe('pending');
    expect(service.cloudState('ffffffff-ffff-4fff-bfff-ffffffffffff')).toBe('none');
  });

  it('partitions reminders by account and workspace and validates email availability', () => {
    const service = open();
    expect(service.act(workspace, { type: 'save', input: { ...input, email: true } })).toEqual({ ok: false, code: 'email_unavailable' });
    service.act(workspace, { type: 'save', input });
    const { id } = snapshot(service).reminders[0];
    expect(snapshot(service, otherWorkspace).reminders).toEqual([]);
    expect(service.act(otherWorkspace, { type: 'delete', id })).toEqual({ ok: false, code: 'missing' });
    service.invalidate();
    expect(snapshot(open('other')).reminders).toEqual([]);
  });
});
