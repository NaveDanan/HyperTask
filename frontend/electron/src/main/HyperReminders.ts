import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import {
  hyperReminderIsUpcoming, hyperReminderRecord, hyperReminderSnoozeMs, type HyperReminder,
  type HyperReminderCommand, type HyperReminderDestination, type HyperReminderEmail,
  type HyperRemindersResult, type HyperRemindersSnapshot,
} from '@shared/HyperReminders';
import type { HyperCloudReminder, HyperCloudReminderChange } from '../../../../hypercloud/server/src/HyperCloudReminderProtocol';

type CloudIdentity = { origin: string; userId: string; accountId: string };
const cloudBinding = z.strictObject({ origin: z.string(), userId: z.uuid(), dirty: z.boolean() });
const storedReminder = hyperReminderRecord.extend({ deleted: z.boolean(), cloud: cloudBinding.nullable() });
const reminderFile = z.strictObject({ version: z.literal(1), reminders: z.array(storedReminder) });
type StoredReminder = z.infer<typeof storedReminder>;
type ActiveAccount = { key: string; accountId: string; file: string };
type ReminderCloud = {
  identity(): CloudIdentity | null;
  list(workspaceId: string): Promise<{ emailAvailable: boolean; reminders: HyperCloudReminder[] }>;
  write(workspaceId: string, change: HyperCloudReminderChange): Promise<HyperCloudReminder>;
};

interface Options {
  directory: string;
  cloud?: ReminderCloud;
  changed(): void;
  notify(reminder: HyperReminder, locale: string, onClick: () => void): void;
  focus(): void;
  now?: () => number;
}

const success = <T>(value: T): HyperRemindersResult<T> => ({ ok: true, value });
const failure = <T>(code: Extract<HyperRemindersResult<T>, { ok: false }>['code']): HyperRemindersResult<T> => ({ ok: false, code });
const iso = (ms: number) => new Date(ms).toISOString();
const bindingMatches = (binding: StoredReminder['cloud'], identity: CloudIdentity) =>
  binding?.origin === identity.origin && binding.userId === identity.userId;

function view({ deleted: _deleted, cloud, ...record }: StoredReminder): HyperReminder {
  return { ...record, emailSyncPending: Boolean(cloud?.dirty) };
}

export class HyperReminders {
  private account: ActiveAccount | null = null;
  private records = new Map<string, StoredReminder>();
  private timer?: ReturnType<typeof setTimeout>;
  private cloudRefresh?: ReturnType<typeof setInterval>;
  private syncing?: Promise<void>;
  private syncAgain = false;
  private workspaceId?: string;
  private locale = 'en-US';
  private fires: { receipt: number; reminder: HyperReminder }[] = [];
  private destination: { receipt: number; value: HyperReminderDestination } | null = null;
  private receipt = 0;
  private email = new Map<string, HyperReminderEmail>();
  private readonly now: () => number;
  private readonly startedAt: number;
  private activations = 0;

  constructor(private readonly options: Options) {
    this.now = options.now ?? Date.now;
    this.startedAt = this.now();
  }

  activate(key: string, accountId: string) {
    if (this.account?.key === key) return;
    this.invalidate();
    const file = join(this.options.directory, key + '.json');
    let reminders: StoredReminder[] = [];
    try {
      reminders = reminderFile.parse(JSON.parse(readFileSync(file, 'utf8'))).reminders;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    this.records = new Map(reminders.map(reminder => [reminder.id, reminder]));
    this.account = { key, accountId, file };
    this.fireDueSafely(this.activations++ === 0 ? this.startedAt : this.now());
    this.cloudRefresh = setInterval(() => this.requestSync(), 30_000);
    this.cloudRefresh.unref();
  }

  setLocale(locale: string) { this.locale = locale; }

  invalidate() {
    clearTimeout(this.timer);
    clearInterval(this.cloudRefresh);
    this.account = null;
    this.workspaceId = undefined;
    this.records.clear();
    this.email.clear();
    this.fires = [];
    this.destination = null;
  }

  snapshot(workspaceId: string): HyperRemindersResult<HyperRemindersSnapshot> {
    if (!this.account) return failure('unavailable');
    const changedWorkspace = this.workspaceId !== workspaceId;
    this.workspaceId = workspaceId;
    if (changedWorkspace) this.requestSync();
    const reminders = [...this.records.values()]
      .filter(record => !record.deleted && record.workspaceId === workspaceId && record.state !== 'dismissed')
      .sort((a, b) => a.input.dueAt.localeCompare(b.input.dueAt)).map(view);
    const fired = this.fires.map(fire => fire.reminder).filter(fire => {
      const current = this.records.get(fire.id);
      return current?.state === 'fired' && !current.deleted && current.revision === fire.revision;
    });
    return success({ reminders, fired, open: this.destination?.value ?? null, email: this.emailStatus(workspaceId), receipt: this.receipt });
  }

  acknowledge(receipt: number) {
    this.fires = this.fires.filter(fire => fire.receipt > receipt);
    if (this.destination && this.destination.receipt <= receipt) this.destination = null;
  }

  act(workspaceId: string, command: HyperReminderCommand): HyperRemindersResult<null> {
    if (!this.account) return failure('unavailable');
    const old = command.id ? this.records.get(command.id) : undefined;
    if ('firedRevision' in command && command.firedRevision !== undefined &&
      (!old || old.deleted || old.workspaceId !== workspaceId || old.state !== 'fired' || old.revision !== command.firedRevision)) return success(null);
    if (command.id && (!old || old.deleted || old.workspaceId !== workspaceId)) return failure('missing');

    const now = this.now();
    const stamp = iso(now);
    let next: StoredReminder;
    if (command.type === 'save') {
      if (Date.parse(command.input.dueAt) <= now) return failure('invalid');
      const identity = this.cloudIdentity();
      const emailIsNew = command.input.email && !old?.input.email;
      if (emailIsNew && (!identity || this.emailStatus(workspaceId) !== 'available')) return failure('email_unavailable');
      const cloud = old?.cloud ?? (command.input.email && identity ? { origin: identity.origin, userId: identity.userId, dirty: true } : null);
      next = {
        id: old?.id ?? randomUUID(), workspaceId, input: command.input,
        state: 'pending', missed: false, createdAt: old?.createdAt ?? stamp, updatedAt: stamp,
        revision: Math.max(now, (old?.revision ?? 0) + 1), deleted: false,
        emailedAt: old?.emailedAt ?? null, emailUncertain: old?.emailUncertain ?? false,
        cloud: cloud && { ...cloud, dirty: true },
      };
    } else {
      if (!old) return failure('missing');
      next = { ...old, updatedAt: stamp };
      if (command.type === 'dismiss') {
        if (old.state !== 'fired') return failure('invalid');
        next.state = 'dismissed';
      } else {
        next.revision = Math.max(now, old.revision + 1);
        next.cloud = old.cloud && { ...old.cloud, dirty: true };
        if (command.type === 'delete') next.deleted = true;
        else {
          const until = command.type === 'snooze' && command.until ? Date.parse(command.until) : now + hyperReminderSnoozeMs;
          if (until <= now) return failure('invalid');
          next.state = 'snoozed';
          next.missed = false;
          next.input = { ...old.input, dueAt: iso(until) };
        }
      }
    }
    if (old && next.input.dueAt !== old.input.dueAt) {
      next.emailedAt = null;
      next.emailUncertain = false;
    }
    const records = new Map(this.records);
    if (next.deleted && !next.cloud) records.delete(next.id);
    else records.set(next.id, next);
    this.commit(records);
    this.arm();
    this.options.changed();
    if (command.type !== 'dismiss' && next.cloud?.dirty) this.requestSync();
    return success(null);
  }

  fireDue(missedBefore = -Infinity) {
    const account = this.account;
    if (!account) return;
    const now = this.now();
    const records = new Map(this.records);
    const due: HyperReminder[] = [];
    for (const [id, record] of records) {
      const at = Date.parse(record.input.dueAt);
      if (record.deleted || !hyperReminderIsUpcoming(record) || at > now) continue;
      const next = { ...record, state: 'fired' as const, updatedAt: iso(now), missed: at <= missedBefore };
      records.set(id, next);
      due.push(view(next));
    }
    if (due.length) {
      this.commit(records);
      this.fires.push(...due.map(reminder => ({ receipt: ++this.receipt, reminder })));
      for (const reminder of due) {
        this.options.notify(reminder, this.locale, () => {
          const current = this.records.get(reminder.id);
          if (this.account !== account || !current || current.deleted) return;
          this.destination = { receipt: ++this.receipt, value: { workspaceId: current.workspaceId, target: current.input.target } };
          this.options.focus();
          this.options.changed();
        });
      }
      this.options.changed();
    }
    this.arm();
  }

  private commit(records: Map<string, StoredReminder>) {
    const file = this.account!.file;
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file + '.tmp', JSON.stringify({ version: 1, reminders: [...records.values()] }), { mode: 0o600, flush: true });
    renameSync(file + '.tmp', file);
    this.records = records;
  }

  private arm() {
    clearTimeout(this.timer);
    const next = [...this.records.values()].reduce((time, reminder) => reminder.deleted || !hyperReminderIsUpcoming(reminder)
      ? time : Math.min(time, Date.parse(reminder.input.dueAt)), Infinity);
    if (!Number.isFinite(next)) return;
    this.timer = setTimeout(() => this.fireDueSafely(), Math.min(60_000, Math.max(0, next - this.now())));
    this.timer.unref();
  }

  fireDueSafely(missedBefore = -Infinity) {
    try { this.fireDue(missedBefore); } catch {
      console.error('[hyper-reminders] Could not persist reminder delivery.');
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.fireDueSafely(missedBefore), 5000);
      this.timer.unref();
    }
  }

  private cloudIdentity() {
    const identity = this.options.cloud?.identity();
    return identity?.accountId === this.account?.accountId ? identity : null;
  }

  private emailStatus(workspaceId: string): HyperReminderEmail {
    return this.cloudIdentity() ? this.email.get(workspaceId) ?? 'checking' : 'sign_in';
  }

  requestSync() {
    if (!this.account) return;
    if (this.syncing) { this.syncAgain = true; return; }
    this.syncing = this.sync().catch(() => {
      console.error('[hyper-reminders] Could not sync reminder changes.');
    }).finally(() => {
      this.syncing = undefined;
      if (this.syncAgain) { this.syncAgain = false; this.requestSync(); }
    });
  }

  private async sync() {
    const account = this.account;
    const cloud = this.options.cloud;
    const identity = this.cloudIdentity();
    const workspaceId = this.workspaceId;
    if (!account || !cloud || !identity || !workspaceId) {
      if (this.email.size) { this.email.clear(); this.options.changed(); }
      return;
    }
    const isCurrent = () => {
      const current = this.cloudIdentity();
      return this.account === account && current?.origin === identity.origin && current.userId === identity.userId;
    };
    const workspaces = new Set([workspaceId]);
    for (const record of this.records.values()) {
      if (bindingMatches(record.cloud, identity)) workspaces.add(record.workspaceId);
    }
    for (const workspace of workspaces) {
      if (!isCurrent()) return;
      try {
        const remote = await cloud.list(workspace);
        if (!isCurrent()) return;
        this.setEmail(workspace, remote.emailAvailable ? 'available' : 'unavailable');
        this.merge(workspace, identity, remote.reminders);
        for (const record of this.records.values()) {
          if (!isCurrent()) return;
          if (record.workspaceId !== workspace || !record.cloud?.dirty || !bindingMatches(record.cloud, identity)) continue;
          const saved = await cloud.write(workspace, { id: record.id, revision: record.revision, input: record.input, deleted: record.deleted });
          if (!isCurrent()) return;
          this.merge(workspace, identity, [saved]);
        }
      } catch (error) {
        if (!isCurrent()) return;
        const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
        this.setEmail(workspace, code === 'workspace_access_denied' ? 'unavailable' : 'offline');
      }
    }
  }

  private setEmail(workspaceId: string, status: HyperReminderEmail) {
    if (this.email.get(workspaceId) === status) return;
    this.email.set(workspaceId, status);
    this.options.changed();
  }

  private merge(workspaceId: string, identity: CloudIdentity, incoming: HyperCloudReminder[]) {
    const records = new Map(this.records);
    let changed = false;
    for (const remote of incoming) {
      const local = records.get(remote.id);
      if ((local && (local.workspaceId !== workspaceId || !bindingMatches(local.cloud, identity) || local.revision > remote.revision)) ||
        (!local && remote.deleted)) continue;
      if (local && local.revision === remote.revision && !local.cloud?.dirty && local.emailedAt === remote.emailedAt &&
        local.emailUncertain === remote.emailUncertain) continue;
      const sameDue = local?.input.dueAt === remote.input.dueAt;
      records.set(remote.id, {
        id: remote.id, workspaceId, input: remote.input, revision: remote.revision,
        createdAt: local?.createdAt ?? remote.createdAt, updatedAt: local?.revision === remote.revision ? local.updatedAt : remote.updatedAt,
        state: sameDue && local ? local.state : 'pending', missed: Boolean(sameDue && local?.missed),
        emailedAt: remote.emailedAt, emailUncertain: remote.emailUncertain, deleted: remote.deleted,
        cloud: { origin: identity.origin, userId: identity.userId, dirty: false },
      });
      changed = true;
    }
    if (!changed) return;
    this.commit(records);
    this.fireDueSafely();
    this.options.changed();
  }
}
