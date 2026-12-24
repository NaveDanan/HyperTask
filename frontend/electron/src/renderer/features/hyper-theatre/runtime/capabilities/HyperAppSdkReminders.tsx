import * as React from 'react';
import { hyperToast } from '../HyperTheatreOverlayStore';
import { hyperHebrew } from '../HyperTheatreState';
import { hyperErrorCode, hyperInvoke, hyperInvokeToast, hyperOn } from './HyperAppInvoke';

/**
 * SDK of the reminders capability (docs/HYPER_CAPABILITIES.md): `useReminders`, notifications at a set time while
 * HyperTask runs. Nothing here throws to the app: a refused change resolves false after a message.
 * Names match HYPER_APP_REMINDERS_CHANGED in the contract (not imported: the frame bundle carries no zod).
 */
const CHANGED = 'remind.changed';

const STRINGS = {
  en: {
    badTime: 'Pick a time in the future, at most 5 years ahead.',
    tooManyReminders: 'This app already has 50 reminders. Remove one first.',
    tooManyRemindersTotal: 'HyperTask already holds 300 reminders across its apps. Remove some first.',
    needsClick: 'Click the button again to set the reminder.',
    denied: 'Reminders are not allowed for this app. You can change this under Access.',
    badRequest: 'The app sent a reminder that HyperTask could not use.',
    unavailable: 'Reminders are not available in this version of HyperTask.',
  },
  he: {
    badTime: 'צריך לבחור זמן עתידי, עד 5 שנים קדימה.',
    tooManyReminders: 'לאפליקציה הזו כבר יש 50 תזכורות. צריך להסיר אחת קודם.',
    tooManyRemindersTotal: 'ב-HyperTask כבר יש 300 תזכורות בכל האפליקציות. צריך להסיר כמה קודם.',
    needsClick: 'צריך ללחוץ שוב על הכפתור כדי לקבוע את התזכורת.',
    denied: 'לאפליקציה הזו אין הרשאה להציג תזכורות. אפשר לשנות את זה בהרשאות.',
    badRequest: 'האפליקציה שלחה תזכורת ש-HyperTask לא יכול להשתמש בה.',
    unavailable: 'תזכורות לא זמינות בגרסה הזו של HyperTask.',
  },
} as const;
type Key = keyof typeof STRINGS.en;
const failure = (code: string) => Object.assign(new Error(code), { code });

function report(error: unknown) {
  const code = hyperErrorCode(error);
  // Stopped, or a question closed without an answer: nothing to say.
  if (code === 'cancelled' || code === 'dismissed') return;
  const strings = STRINGS[hyperHebrew() ? 'he' : 'en'];
  if (Object.hasOwn(strings, code)) hyperToast(strings[code as Key], { tone: code === 'badRequest' ? 'danger' : undefined });
  else hyperInvokeToast(error);
}

export type HyperReminderRepeat = 'daily' | 'weekly' | 'monthly';
export interface HyperReminder { key: string; at: number; title: string; body?: string; repeat?: HyperReminderRepeat }
export interface HyperReminderInput { at: Date | number | string; title: string; body?: string; repeat?: HyperReminderRepeat }

/** A Date, a ms timestamp or a date text as ms; NaN when it is none of them. */
const msOf = (at: unknown) => at instanceof Date ? at.getTime() : typeof at === 'number' ? at : typeof at === 'string' && at.trim() ? new Date(at).getTime() : NaN;
const isItem = (value: unknown): value is HyperReminder => !!value && typeof value === 'object'
  && typeof (value as HyperReminder).key === 'string' && typeof (value as HyperReminder).at === 'number' && typeof (value as HyperReminder).title === 'string';
/** setTimeout cannot wait longer than this. */
const LONGEST_WAIT = 2 ** 31 - 1;
const OVERDUE_RETRY_MS = 30_000;

/**
 * `const reminders = useReminders()`: `items` is this app's reminders, soonest first, refreshed after every change (also
 * from other windows) and after one comes due; `set(key, {at, title, body?, repeat?})` and `remove(key)` resolve
 * true when done and false after a message.
 */
export function useReminders() {
  const [state, setState] = React.useState<{ items: HyperReminder[]; ready: boolean }>({ items: [], ready: false });
  const mounted = React.useRef(true);
  /** Only the latest read lands, so an older answer cannot replace a newer one. */
  const reads = React.useRef(0);

  const load = React.useCallback(async () => {
    const turn = ++reads.current;
    let items: HyperReminder[] = [];
    try {
      const value = await hyperInvoke('remind.list', {});
      items = Array.isArray(value) ? value.filter(isItem) : [];
    } catch { /* not served here, or the app is a preview: no reminders */ }
    if (mounted.current && turn === reads.current) setState({ items, ready: true });
  }, []);

  React.useEffect(() => {
    mounted.current = true;
    void load();
    const off = hyperOn(CHANGED, () => { void load(); });
    return () => { mounted.current = false; off(); };
  }, [load]);

  // Read again shortly after the soonest one comes due: it was shown, or moved to its next time. One still due after
  // that waits for room under the hourly limit: read again every half minute until it goes.
  const { items } = state;
  React.useEffect(() => {
    if (!items.length) return;
    const wait = Math.min(...items.map(item => item.at)) - Date.now();
    const timer = setTimeout(() => { void load(); }, wait > 0 ? Math.min(LONGEST_WAIT, wait + 2000) : OVERDUE_RETRY_MS);
    return () => clearTimeout(timer);
  }, [items, load]);

  const set = React.useCallback(async (key: string, input: HyperReminderInput): Promise<boolean> => {
    try {
      const at = msOf(input?.at);
      if (!Number.isFinite(at)) throw failure('badTime');
      const args: Record<string, unknown> = { key: String(key), at, title: String(input.title ?? '') };
      if (input.body !== undefined && input.body !== null && String(input.body).trim()) args.body = String(input.body);
      if (input.repeat) args.repeat = input.repeat;
      // Anything but true is a refusal (the checkers' stand-in answers null for what the host would refuse).
      if (await hyperInvoke('remind.set', args) !== true) throw failure('failed');
      await load();
      return true;
    } catch (error) {
      report(error);
      return false;
    }
  }, [load]);

  const remove = React.useCallback(async (key: string): Promise<boolean> => {
    try {
      if (typeof await hyperInvoke('remind.cancel', { key: String(key) }) !== 'number') throw failure('failed');
      await load();
      return true;
    } catch (error) {
      report(error);
      return false;
    }
  }, [load]);

  return { items: state.items, ready: state.ready, set, remove };
}

export const sdk: Record<string, unknown> = { useReminders };
