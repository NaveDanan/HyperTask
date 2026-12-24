import * as React from 'react';
import { hyperToast } from '../HyperTheatreOverlayStore';
import { hyperHebrew } from '../HyperTheatreState';
import { hyperErrorCode, hyperInvoke, hyperInvokeToast, hyperOn, hyperQuietCode } from './HyperAppInvoke';

/**
 * SDK of the data capability (docs/HYPER_CAPABILITIES.md): the person's HyperTask tasks, events, projects and
 * contacts. Nothing here throws: a refusal or a failure gives empty items, 0 or false, after a message.
 */

type Kind = 'tasks' | 'events' | 'projects' | 'contacts';
/** Pages of 100 are read until this many items; a hook is for what an app shows, not for exporting everything. */
const MAX_ITEMS = 500, PAGE = 100, BATCH = 25;

const STRINGS = {
  en: {
    readFailed: 'Could not read your HyperTask data.', writeFailed: 'Could not change your HyperTask data.',
    unavailable: 'HyperTask data is not available here. Open the workspace this app belongs to.',
    notChanged: 'Nothing was changed in HyperTask.', simulated: 'The app is being edited, so nothing was changed in HyperTask.',
    partial: 'Some changes could not be made: {count}.',
    unconfirmed: 'HyperTask did not confirm {count} changes. They may have been made, so check HyperTask before trying again.',
  },
  he: {
    readFailed: 'לא ניתן לקרוא את נתוני HyperTask שלך.', writeFailed: 'לא ניתן לשנות את נתוני HyperTask שלך.',
    unavailable: 'נתוני HyperTask לא זמינים כאן. צריך לפתוח את סביבת העבודה שהאפליקציה הזו שייכת אליה.',
    notChanged: 'שום דבר לא השתנה ב-HyperTask.', simulated: 'האפליקציה בעריכה, ולכן שום דבר לא השתנה ב-HyperTask.',
    partial: 'חלק מהשינויים לא בוצעו: {count}.',
    unconfirmed: 'HyperTask לא אישר {count} שינויים. ייתכן שהם בוצעו, אז כדאי לבדוק ב-HyperTask לפני שמנסים שוב.',
  },
} as const;
const text = (key: keyof typeof STRINGS.en, count?: number) => STRINGS[hyperHebrew() ? 'he' : 'en'][key].replace('{count}', String(count ?? ''));
function failure(error: unknown, fallback: 'readFailed' | 'writeFailed') {
  const code = hyperErrorCode(error);
  // Cancelled, or the card closed without an answer: the person knows, so nothing is said.
  if (hyperQuietCode(code)) return;
  if (code === 'unavailable') hyperToast(text('unavailable'));
  else if (code === 'denied' && fallback === 'writeFailed') hyperToast(text('notChanged'));
  else if (code === 'failed' || !hyperInvokeToast(error)) hyperToast(text(fallback), { tone: 'danger' });
}

// Text is sent as the person will read it on the card: one line for titles, no hidden or direction characters,
// and no coworker mention markup.
const HIDDEN = /[\p{Bidi_Control}\u200B-\u200D\u2028\u2029\uFEFF]|(?![\t\n\r])\p{Cc}/gu;
// Cut between whole characters, never inside an emoji's pair of code units.
const cut = (value: string, max: number) => value.length <= max ? value : Array.from(value.slice(0, max + 1)).reduce((kept, char) => kept.length + char.length > max ? kept : kept + char, '');
const plain = (value: unknown, max: number) => cut(String(value ?? '').replace(HIDDEN, '').replace(/@\[/g, '@ ['), max);
/** A description as HyperTask can hold it: at most 4,000 characters and 10,000 bytes, cut between characters. */
const block = (value: unknown) => {
  let text = plain(value, 4000);
  while (new TextEncoder().encode(text).length > 10_000) text = Array.from(text).slice(0, -Math.max(1, Math.ceil((new TextEncoder().encode(text).length - 10_000) / 4))).join('');
  return text;
};
const oneLine = (value: unknown, max: number) => cut(plain(value, max * 2).replace(/\s+/g, ' ').trim(), max);
const optional = (value: unknown, max: number) => value === undefined || value === null ? undefined : oneLine(value, max) || undefined;
const idOf = (value: unknown) => typeof value === 'string' && /^[\w-]+(?::[\w-]+)?$/.test(value) && value.length <= 300 ? value : undefined;
const compact = <T extends Record<string, unknown>>(value: T) => Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;

/**
 * A date-time as ISO text in this computer's time zone, with its offset (`2027-01-12T00:00:00.000+02:00`), so a day
 * keeps its local midnight: a Date, a timestamp, an ISO string, or a `YYYY-MM-DD` day. `minute` rounds down (or up) to
 * a whole minute, so a read window made from `new Date()` on every render does not read again each time, and still
 * covers the times asked for.
 */
function iso(value: unknown, minute?: 'down' | 'up'): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const day = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim()) : null;
  let time = day ? new Date(+day[1]!, +day[2]! - 1, +day[3]!).getTime() : value instanceof Date ? value.getTime() : new Date(value as string | number).getTime();
  // Rounded as a moment, not on the clock: in the hour a clock repeats in autumn, local minutes are ambiguous.
  if (minute) time = (minute === 'up' ? Math.ceil : Math.floor)(time / 60_000) * 60_000;
  const date = new Date(time);
  if (!Number.isFinite(date.getTime()) || date.getFullYear() < 1 || date.getFullYear() > 9999) return undefined;
  const pad = (n: number, width = 2) => String(Math.abs(n)).padStart(width, '0');
  const offset = -date.getTimezoneOffset();
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`
    + `${offset < 0 ? '-' : '+'}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`;
}

export interface HyperDataState<T> { items: T[]; ready: boolean; blocked: boolean; reload(): void }

const EMPTY = { for: '', items: [] as never[], ready: false, blocked: false };

/**
 * Reads one kind page by page; reloads after a write from any window of this app. Other arguments start again from
 * empty and not ready, so items of an earlier query never show as the answer to a new one; a reload keeps them.
 */
function useHyperData<T>(kind: Kind, args: Record<string, unknown>): HyperDataState<T> {
  const key = JSON.stringify(compact(args)), id = kind + key;
  const [state, setState] = React.useState<{ for: string; items: T[]; ready: boolean; blocked: boolean }>(EMPTY);
  const [version, setVersion] = React.useState(0);
  const reload = React.useCallback(() => setVersion(value => value + 1), []);
  React.useEffect(() => hyperOn('data.changed', data => {
    const kinds = (data as { kinds?: unknown } | null)?.kinds;
    if (Array.isArray(kinds) && kinds.includes(kind)) reload();
  }), [kind, reload]);
  React.useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const items: T[] = [];
      let offset: number | null = 0;
      try {
        while (offset !== null && items.length < MAX_ITEMS) {
          const page: { items?: unknown; nextOffset?: unknown } | null = await hyperInvoke('data.read', { kind, ...JSON.parse(key), offset, limit: PAGE }, { signal: controller.signal });
          if (Array.isArray(page?.items)) items.push(...page.items as T[]);
          offset = typeof page?.nextOffset === 'number' && page.nextOffset > offset ? page.nextOffset : null;
        }
        if (!controller.signal.aborted) setState({ for: id, items: items.slice(0, MAX_ITEMS), ready: true, blocked: false });
      } catch (error) {
        if (controller.signal.aborted) return;
        // Refused, or the card closed without an answer (reload asks again): the app shows that it has no access.
        if (hyperErrorCode(error) === 'denied' || hyperErrorCode(error) === 'dismissed') { setState({ for: id, items: [], ready: true, blocked: true }); return; }
        setState(previous => ({ ...(previous.for === id ? previous : EMPTY), for: id, ready: true }));
        failure(error, 'readFailed');
      }
    })();
    return () => controller.abort();
  }, [kind, key, id, version]);
  const current = state.for === id ? state : EMPTY;
  return React.useMemo(() => ({ items: current.items, ready: current.ready, blocked: current.blocked, reload }), [current, reload]);
}

export interface HyperTask { id: string; title: string; status: string | null; done: boolean; due: string; projectId: string | null; assignees: string[] }
export interface HyperEvent { id: string; title: string; start: string; end: string; allDay: boolean; projectId: string | null }
export interface HyperProject { id: string; name: string }
export interface HyperContact { id: string; name: string; email: string; phone: string; company: string; jobTitle: string; department: string }

export function useHyperTasks(options?: { query?: unknown; projectId?: unknown }) {
  return useHyperData<HyperTask>('tasks', { query: optional(options?.query, 200), projectId: idOf(options?.projectId) });
}
export function useHyperEvents(options?: { from?: unknown; to?: unknown; query?: unknown; projectId?: unknown }) {
  // Without dates: from today for a month.
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const from = iso(options?.from, 'down') ?? iso(today)!;
  let to = iso(options?.to, 'up') ?? iso(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 31))!;
  if (Date.parse(to) <= Date.parse(from)) to = iso(Date.parse(from) + 86_400_000)!;
  return useHyperData<HyperEvent>('events', { from, to, query: optional(options?.query, 200), projectId: idOf(options?.projectId) });
}
export function useHyperProjects() {
  return useHyperData<HyperProject>('projects', {});
}
export function useHyperContacts(query?: unknown) {
  return useHyperData<HyperContact>('contacts', { query: optional(query, 200) });
}

/** Sends changes in batches of 25 (one confirmation each) and returns how many were made. */
async function write(changes: Record<string, unknown>[], skipped: number): Promise<number> {
  let applied = 0, failed = skipped, unconfirmed = 0, simulated = false;
  for (let start = 0; start < changes.length; start += BATCH) {
    const chunk = changes.slice(start, start + BATCH);
    try {
      const result = await hyperInvoke<{ applied?: unknown; failed?: unknown; simulated?: unknown } | null>('data.write', { changes: chunk });
      applied += Array.isArray(result?.applied) ? result.applied.length : 0;
      // A change HyperTask did not confirm may have been made: it is told apart, so the person checks before trying again.
      for (const item of Array.isArray(result?.failed) ? result.failed as { error?: unknown }[] : []) if (item?.error === 'unconfirmed') unconfirmed++; else failed++;
      simulated ||= result?.simulated === true;
    } catch (error) {
      // A batch that ran out of time may have been partly made: like an unconfirmed change, the person checks first.
      if (hyperErrorCode(error) === 'timeout') {
        if (failed) hyperToast(text('partial', failed), { tone: 'danger' });
        hyperToast(text('unconfirmed', unconfirmed + chunk.length), { tone: 'danger' });
        return applied;
      }
      // A refusal or a failure stops the remaining batches: the person answered for this write. When earlier batches
      // were made, the message says what was left out rather than that nothing changed.
      if (!applied) failure(error, 'writeFailed');
      else if (!hyperQuietCode(hyperErrorCode(error))) hyperToast(text('partial', failed + changes.length - start), { tone: 'danger' });
      if (unconfirmed) hyperToast(text('unconfirmed', unconfirmed), { tone: 'danger' });
      return applied;
    }
  }
  if (simulated) hyperToast(text('simulated'));
  if (failed) hyperToast(text('partial', failed), { tone: 'danger' });
  if (unconfirmed) hyperToast(text('unconfirmed', unconfirmed), { tone: 'danger' });
  return applied;
}
const list = (value: unknown) => Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : [];

export async function addTasks(tasks: unknown): Promise<number> {
  const items = list(tasks) as Record<string, unknown>[];
  const changes = items.map(task => compact({
    type: 'task.create', title: oneLine(task?.title, 300), description: task?.description === undefined ? undefined : block(task.description),
    status: optional(task?.status, 100), projectId: idOf(task?.projectId),
  })).filter(change => change.title);
  if (!changes.length) return 0;
  return write(changes, items.length - changes.length);
}
export async function updateTask(id: unknown, patch: unknown): Promise<boolean> {
  const value = (patch ?? {}) as Record<string, unknown>, task = idOf(id);
  const change = compact({
    type: 'task.update', id: task, title: value.title === undefined ? undefined : oneLine(value.title, 300) || undefined,
    description: value.description === undefined ? undefined : block(value.description), status: optional(value.status, 100),
  });
  if (!task || Object.keys(change).length < 3) return false;
  return await write([change], 0) === 1;
}
export async function addEvents(events: unknown): Promise<number> {
  const items = list(events) as Record<string, unknown>[];
  const changes = items.map(event => {
    const start = iso(event?.start), end = iso(event?.end);
    return compact({
      type: 'event.create', title: oneLine(event?.title, 300), start, end: end && start && Date.parse(end) >= Date.parse(start) ? end : undefined,
      allDay: typeof event?.allDay === 'boolean' ? event.allDay : undefined, description: event?.description === undefined ? undefined : block(event.description),
      projectId: idOf(event?.projectId),
    });
  }).filter(change => change.title && change.start);
  if (!changes.length) return 0;
  return write(changes, items.length - changes.length);
}

export const sdk: Record<string, unknown> = {
  useHyperTasks, useHyperEvents, useHyperProjects, useHyperContacts, addTasks, updateTask, addEvents,
};
