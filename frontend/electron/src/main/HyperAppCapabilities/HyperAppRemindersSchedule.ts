import { existsSync } from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { HyperAppError } from '@shared/HyperAppCapabilities/HyperAppCapability';
import {
  HYPER_APP_REMINDER_LIMITS, HYPER_APP_REMINDER_REPEATS, type HyperAppReminderItem, type HyperAppReminderRepeat,
} from '@shared/HyperAppCapabilities/HyperAppRemindersContract';
import { hyperAppWriteJson } from './HyperAppGrants';

/** One scheduled reminder as `<accountDir>/reminders.json` keeps it. `app` is the app's store key, `<workspace hash>/<appId>`. */
export interface HyperAppReminderEntry extends HyperAppReminderItem {
  app: string; appId: string; workspaceId: string; appName: string; locale: 'he' | 'en-US';
  /** The first time asked for: a repeating reminder keeps its wall-clock time and day of the month from it. */
  anchor: number;
}
/** What one notification shows: one reminder, or several of one app that came due together. */
export interface HyperAppReminderNotice {
  appId: string; workspaceId: string; appName: string; locale: 'he' | 'en-US';
  items: HyperAppReminderItem[];
  /** They came due while HyperTask was not running for this account. */
  missed: boolean;
}

const FILE = 'reminders.json';
const APP = /^[0-9a-f]{32}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const entrySchema = z.strictObject({
  app: z.string().regex(APP), appId: z.string().max(80), workspaceId: z.string().min(1).max(200), appName: z.string().max(200), locale: z.enum(['he', 'en-US']),
  key: z.string().min(1).max(HYPER_APP_REMINDER_LIMITS.key), at: z.number().finite(), anchor: z.number().finite(),
  title: z.string().max(HYPER_APP_REMINDER_LIMITS.title), body: z.string().max(HYPER_APP_REMINDER_LIMITS.body).optional(),
  repeat: z.enum(HYPER_APP_REMINDER_REPEATS).optional(),
});
const fileSchema = z.object({ version: z.literal(1), reminders: z.array(z.unknown()) });

/** What an app sees of an entry. */
const item = ({ key, at, title, body, repeat }: HyperAppReminderEntry): HyperAppReminderItem => ({ key, at, title, ...(body ? { body } : {}), ...(repeat ? { repeat } : {}) });

/** Text an app gave, made safe to show: no control or formatting characters; a title is one line. */
export function hyperAppReminderText(text: string, lines: boolean): string {
  const plain = text.replace(/\r\n?/g, '\n').replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, char => lines && char === '\n' ? '\n' : ' ');
  return lines ? plain.split('\n').map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n') : plain.replace(/\s+/g, ' ').trim();
}

/**
 * The next time a repeating reminder comes due after `after`, counted from `anchor` in local time: the same wall-clock
 * time each day or week (also across a clock change), the same day each month or that month's last day.
 */
export function hyperAppReminderNext(anchor: number, repeat: HyperAppReminderRepeat, after: number): number {
  const base = new Date(anchor);
  // Built in one step from the anchor's fields, so no step lands on a time a clock change skips.
  const at = (month: number, day: number) => new Date(base.getFullYear(), month, day, base.getHours(), base.getMinutes(), base.getSeconds(), base.getMilliseconds()).getTime();
  const occurrence = (n: number) => {
    if (repeat !== 'monthly') return at(base.getMonth(), base.getDate() + n * (repeat === 'weekly' ? 7 : 1));
    const month = base.getMonth() + n;
    return at(month, Math.min(base.getDate(), new Date(base.getFullYear(), month + 1, 0).getDate()));
  };
  const step = (repeat === 'monthly' ? 31 : repeat === 'weekly' ? 7 : 1) * 24 * 60 * 60_000;
  // Starts a little before the answer and walks forward, so years of missed days take a few steps, not thousands.
  let n = Math.max(1, Math.floor((after - anchor) / step) - 1);
  while (occurrence(n) <= after) n++;
  return occurrence(n);
}

/**
 * Whether reminders of an app may still be shown: the app exists, is not being deleted, and still allows `notify`.
 * null when that cannot be told right now (the grants file is busy): try again later.
 */
export async function hyperAppReminderAllowed(accountDir: string, app: string): Promise<boolean | null> {
  const dir = path.join(accountDir, ...app.split('/'));
  if (existsSync(path.join(dir, '.deleted'))) return false;
  let raw: string;
  try { raw = await fsp.readFile(path.join(dir, 'grants.json'), 'utf8'); } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? false : null;
  }
  try { return (JSON.parse(raw) as { grants?: Record<string, { state?: unknown }> }).grants?.notify?.state === 'allow'; } catch { return false; }
}

export interface HyperAppRemindersScheduleOptions {
  /** Shows a notification. */
  notify(notice: HyperAppReminderNotice): void;
  allowed?: typeof hyperAppReminderAllowed;
  now?: () => number;
  log?: (message: string, error: unknown) => void;
}
type Work<T> = (entries: HyperAppReminderEntry[]) => { entries?: HyperAppReminderEntry[]; value: T } | Promise<{ entries?: HyperAppReminderEntry[]; value: T }>;

/**
 * The reminders of the signed-in account (`<accountDir>/reminders.json`) and the timer that shows them. It runs only
 * while HyperTask does: reminders that came due while it was closed are reported as missed by `start`. Changes go
 * through one queue per account file; a file of another account (a delete finished at sign-in) is changed on disk.
 */
export class HyperAppRemindersSchedule {
  private active: { dir: string; generation: number } | null = null;
  private generation = 0;
  /** The active account's reminders, once read. */
  private entries: HyperAppReminderEntry[] | null = null;
  private readonly queues = new Map<string, Promise<unknown>>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** When the pending timer fires. */
  private deadline = 0;
  /** When each app last showed notifications, for the hourly limit. */
  private readonly shown = new Map<string, number[]>();
  private readonly now: () => number;
  private readonly allowed: typeof hyperAppReminderAllowed;
  private readonly log: (message: string, error: unknown) => void;

  constructor(private readonly options: HyperAppRemindersScheduleOptions) {
    this.now = options.now ?? Date.now;
    this.allowed = options.allowed ?? hyperAppReminderAllowed;
    this.log = options.log ?? ((message, error) => console.warn('[hyper-apps] ' + message, error));
  }

  private async read(dir: string): Promise<HyperAppReminderEntry[]> {
    let raw: string;
    try { raw = await fsp.readFile(path.join(dir, FILE), 'utf8'); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    let parsed: z.infer<typeof fileSchema>;
    try { parsed = fileSchema.parse(JSON.parse(raw)); } catch (error) { this.log('reminders.json could not be read; starting empty', error); return []; }
    // One unreadable entry costs only itself.
    return parsed.reminders.flatMap(item => { const entry = entrySchema.safeParse(item); return entry.success ? [entry.data as HyperAppReminderEntry] : []; });
  }

  /** Runs `work` on the account's reminders, one change at a time per file; what it returns as `entries` is stored first. */
  private change<T>(dir: string, work: Work<T>): Promise<T> {
    const run = async () => {
      const own = this.active?.dir === dir ? this.active.generation : null;
      const current = own !== null && this.entries ? this.entries : await this.read(dir);
      if (own !== null && this.active?.generation === own) this.entries = current;
      const result = await work(current.slice());
      if (result.entries) {
        await hyperAppWriteJson(path.join(dir, FILE), { version: 1, reminders: result.entries });
        if (own !== null && this.active?.generation === own) this.entries = result.entries;
      }
      return result.value;
    };
    const next = (this.queues.get(dir) ?? Promise.resolve()).then(run, run);
    const settled = next.catch(() => {});
    this.queues.set(dir, settled);
    void settled.then(() => { if (this.queues.get(dir) === settled) this.queues.delete(dir); });
    return next;
  }

  /** An account signed in: report what came due while HyperTask was not running for it, then keep time. */
  start(dir: string) {
    this.stop();
    const generation = ++this.generation;
    this.active = { dir, generation };
    return this.tick(true).catch(error => this.log('could not start reminders', error)).finally(() => { if (this.active?.generation === generation) this.arm(); });
  }
  /** Quit or account switch: nothing more is shown until the next start. */
  stop() {
    this.generation++;
    this.active = null; this.entries = null;
    clearTimeout(this.timer); this.timer = undefined;
    this.shown.clear();
  }
  /** The computer woke up: show what came due meanwhile. */
  resume() { if (this.active) void this.tick(false).catch(error => this.log('reminders failed', error)).finally(() => this.arm()); }

  /**
   * Wakes at the next due time, and at least every minute (the clock may have changed). A pending check that comes
   * sooner is kept, so setting reminders again and again cannot push back one that is waiting.
   */
  private arm() {
    const active = this.active;
    if (!active) { clearTimeout(this.timer); this.timer = undefined; return; }
    const now = this.now();
    const next = Math.min(...(this.entries ?? []).filter(entry => entry.at > now).map(entry => entry.at));
    const delay = Math.min(HYPER_APP_REMINDER_LIMITS.tickMs, Math.max(250, next - now));
    if (this.timer && this.deadline <= now + delay) return;
    clearTimeout(this.timer);
    this.deadline = now + delay;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.active !== active) return;
      void this.tick(false).catch(error => this.log('reminders failed', error)).finally(() => { if (this.active === active) this.arm(); });
    }, delay);
    this.timer.unref?.();
  }

  /**
   * Shows what is due, one notification per app, at most `perHour` per app per hour; the rest waits for room. A
   * notification is shown once the file says so: after a failed write nothing shows, and the next check tries again.
   */
  private async tick(missed: boolean): Promise<void> {
    const active = this.active;
    if (!active) return;
    const { notices, taken } = await this.change(active.dir, async entries => {
      // Read in the queue: the time the file is changed, for the hourly limit too.
      const now = this.now();
      const due = new Map<string, HyperAppReminderEntry[]>();
      for (const entry of entries) if (entry.at <= now) due.set(entry.app, [...(due.get(entry.app) ?? []), entry]);
      const shown: { app: string; notice: HyperAppReminderNotice }[] = [];
      /** The reminders shown, as they were before. */
      const taken: HyperAppReminderEntry[] = [];
      let kept = entries;
      for (const [app, list] of due) {
        const allowed = await this.allowed(active.dir, app).catch(() => null);
        // Stopped meanwhile: change nothing, so what was not shown is reported as missed at the next start.
        if (this.active !== active) return { value: { notices: [], taken: [] } };
        if (allowed === null) continue;
        if (allowed) {
          const recent = (this.shown.get(app) ?? []).filter(at => at > now - HYPER_APP_REMINDER_LIMITS.hourMs && at <= now);
          this.shown.set(app, recent);
          if (recent.length >= HYPER_APP_REMINDER_LIMITS.perHour) continue;
          const first = list[0]!;
          taken.push(...list);
          shown.push({ app, notice: {
            appId: first.appId, workspaceId: first.workspaceId, appName: first.appName, locale: first.locale, missed,
            items: list.sort((a, b) => a.at - b.at).map(item),
          } });
        }
        // Shown, or no longer allowed: a one-time reminder is done, a repeating one moves to its next time.
        const done = new Set(list);
        kept = kept.flatMap(entry => !done.has(entry) ? [entry] : allowed && entry.repeat ? [{ ...entry, at: hyperAppReminderNext(entry.anchor, entry.repeat, now) }] : []);
      }
      const value = { notices: shown, taken };
      return kept === entries ? { value } : { entries: kept, value };
    });
    if (this.active !== active) {
      // Stopped while the file was written: put back what was not shown, so the next start reports it as missed.
      if (taken.length) await this.change(active.dir, entries => ({
        entries: [...entries.filter(entry => !taken.some(old => old.app === entry.app && old.key === entry.key)), ...taken], value: undefined,
      }));
      return;
    }
    for (const { app, notice } of notices) {
      // Counted when shown.
      this.shown.set(app, [...(this.shown.get(app) ?? []), this.now()]);
      try { this.options.notify(notice); } catch (error) { this.log('could not show a reminder', error); }
    }
  }

  /** Adds or replaces the reminder `entry.key` of `entry.app`; refuses past the per-app and per-account limits. */
  async set(dir: string, entry: HyperAppReminderEntry, signal?: AbortSignal) {
    await this.change(dir, entries => {
      // A call cancelled while it waited its turn changes nothing.
      signal?.throwIfAborted();
      const others = entries.filter(item => !(item.app === entry.app && item.key === entry.key));
      if (others.filter(item => item.app === entry.app).length >= HYPER_APP_REMINDER_LIMITS.perApp) throw new HyperAppError('tooManyReminders');
      if (others.length >= HYPER_APP_REMINDER_LIMITS.perAccount) throw new HyperAppError('tooManyRemindersTotal');
      // The app's other reminders take its current name, workspace and language too.
      const renamed = others.map(item => item.app === entry.app ? { ...item, appName: entry.appName, workspaceId: entry.workspaceId, locale: entry.locale } : item);
      return { entries: [...renamed, entry], value: undefined };
    });
    if (this.active?.dir === dir) this.arm();
  }

  /** The app's reminders, soonest first. */
  list(dir: string, app: string): Promise<HyperAppReminderItem[]> {
    return this.change(dir, entries => ({
      value: entries.filter(entry => entry.app === app).sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1))
        .map(item),
    }));
  }

  /** Cancels one reminder of the app, or all of them without a key. Resolves how many were cancelled. */
  cancel(dir: string, app: string, key?: string, signal?: AbortSignal): Promise<number> {
    return this.change(dir, entries => {
      signal?.throwIfAborted();
      const kept = entries.filter(entry => entry.app !== app || (key !== undefined && entry.key !== key));
      return kept.length === entries.length ? { value: 0 } : { entries: kept, value: entries.length - kept.length };
    });
  }
}
