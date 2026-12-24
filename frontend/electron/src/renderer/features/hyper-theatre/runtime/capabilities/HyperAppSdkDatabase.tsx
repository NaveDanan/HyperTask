import * as React from 'react';
import { hyperToast } from '../HyperTheatreOverlayStore';
import { hyperDeclareFields, hyperHebrew, hyperRecord, hyperText } from '../HyperTheatreState';
import { hyperErrorCode, hyperInvoke, hyperInvokeToast, hyperOn, hyperQuietCode } from './HyperAppInvoke';

/**
 * SDK of the database capability (docs/HYPER_CAPABILITIES.md): `useTable` and `useTotals` over the app's own
 * SQLite database (`db.schema`, `db.query`, `db.write`). The numbers below repeat HYPER_APP_DB_LIMITS: this file
 * runs in the app frame and must not import the contract.
 */
/** A write request may carry 1,000 changes and 16 MiB; batches stay a little under the size. */
const OPS = 1000, BATCH_BYTES = 15 * 1024 * 1024;
const CHANGED = 'db.changed';

export type HyperDbFieldType = 'text' | 'number' | 'date' | 'boolean' | 'list';
export type HyperDbRow<T> = T & { id: string; createdAt: number; updatedAt: number };
export interface HyperDbQuery { where?: Record<string, unknown>; search?: string; orderBy?: string | string[]; limit?: number; offset?: number }
export interface HyperTableOptions<T> extends HyperDbQuery { fields?: Record<string, HyperDbFieldType>; seed?: Partial<T>[] }
export interface HyperTable<T> {
  rows: HyperDbRow<T>[];
  total: number;
  ready: boolean;
  add(row: Partial<T> & Record<string, unknown>): Promise<string | null>;
  addMany(rows: (Partial<T> & Record<string, unknown>)[]): Promise<string[] | null>;
  update(id: string, patch: Partial<T> | ((row: HyperDbRow<T>) => Partial<T>)): Promise<boolean>;
  remove(id: string): Promise<boolean>;
  clear(): Promise<boolean>;
  find(query?: HyperDbQuery): Promise<{ rows: HyperDbRow<T>[]; total: number }>;
}
export interface HyperTotalsOptions { where?: Record<string, unknown>; search?: string; groupBy?: string; period?: 'day' | 'month' | 'year'; sum?: string[] }
export interface HyperTotals { count: number; sums: Record<string, number>; groups: { key: unknown; count: number; sums: Record<string, number> }[]; more: boolean; ready: boolean }

const STRINGS = {
  en: {
    loadFailed: 'Could not load the records.', saveFailed: 'Could not save the change.',
    dbFull: 'This app’s database is full (100 MB). Delete some records to add more.',
    rowTooLarge: 'This record is too large to save. Keep it under 64 KB.',
    badValue: 'A value does not fit its field, for example text in a number field.',
    mistake: 'This app made a mistake with its records, so nothing was changed.',
    appEditing: 'This app is being edited in another window. Save or cancel the changes there first.',
    partly: 'Only {count} records were saved; the rest were not.',
  },
  he: {
    loadFailed: 'לא ניתן לטעון את הרשומות.', saveFailed: 'לא ניתן לשמור את השינוי.',
    dbFull: 'מסד הנתונים של האפליקציה מלא (100MB). צריך למחוק רשומות כדי להוסיף עוד.',
    rowTooLarge: 'הרשומה גדולה מדי לשמירה. הגודל המרבי הוא 64KB.',
    badValue: 'ערך מסוים לא מתאים לשדה שלו, למשל טקסט בשדה של מספר.',
    mistake: 'האפליקציה טעתה בטיפול ברשומות, ולכן שום דבר לא השתנה.',
    appEditing: 'האפליקציה נערכת בחלון אחר. צריך לשמור או לבטל את השינויים שם קודם.',
    partly: 'נשמרו רק {count} רשומות; השאר לא נשמרו.',
  },
} as const;
const text = (key: keyof typeof STRINGS.en) => STRINGS[hyperHebrew() ? 'he' : 'en'][key];

/** Mistakes in the app's code: reported to the checker and the model (in English), not only to the person. */
const MISTAKES: Record<string, string> = {
  badName: 'a table or field name is not allowed (a letter, then letters, digits or _, at most 40 characters)',
  badType: "a field type is not one of 'text', 'number', 'date', 'boolean', 'list'",
  badQuery: 'where, search, orderBy or totals does not fit its field (a list field takes only {contains}; sum takes number fields; period takes a date field)',
  unknownField: 'where, orderBy, groupBy or sum names a field the table does not have: declare it in useTable fields',
  duplicateId: 'add() was given an id that already exists',
  dbQueryTooLarge: 'limit is above 500, an `in` list has more than 500 values, or one page of rows is larger than 8 MB',
  tooManyTables: 'an app may have at most 20 tables',
  tooManyFields: 'a table may have at most 60 fields',
  badRequest: 'the arguments were not understood',
};

const coded = (code: string) => Object.assign(new Error(code), { code });

/**
 * A field of a refused write that holds a record or a list of records: no field type takes those, so the app's code
 * is at fault (a value the person typed is not). The host's refusal names no field, so it is looked for here.
 */
function nested(ops: Record<string, unknown>[]): string | null {
  const record = (value: unknown) => !!value && typeof value === 'object' && (Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype);
  for (const op of ops) {
    const values = (op.op === 'add' ? op.row : op.set) as Record<string, unknown> | undefined;
    if (!values || typeof values !== 'object') continue;
    for (const [field, value] of Object.entries(values)) {
      if (Array.isArray(value) ? value.some(record) : record(value)) return field;
    }
  }
  return null;
}
/** Calls a database method. The checkers' stand-in answers a refusal as `{error: code}`; treat it like the host's. */
async function call<T>(method: string, args: unknown): Promise<T> {
  const value = await hyperInvoke<T>(method, args);
  if (value === null || value === undefined || typeof value !== 'object') throw coded('failed');
  const refused = (value as { error?: unknown }).error;
  if (typeof refused === 'string') throw coded(refused);
  return value;
}

const shown = new Map<string, number>();
/** Tells the person why (once in a while per message) and the checker when the app's code is at fault. */
function report(error: unknown, table: string, writing: boolean, saved = 0) {
  const code = hyperErrorCode(error);
  if (hyperQuietCode(code)) return;
  const mistake = MISTAKES[code];
  if (mistake) {
    const detail = `Database table "${table}": ${code}: ${mistake}`;
    hyperRecord('runtime-error', detail);
    console.error(`[hyper] ${detail}`);
  } else if (code === 'badValue') console.warn(`[hyper] Database table "${table}": badValue: a value does not fit its field type`);
  const key = `${code}|${writing}|${saved > 0}`;
  if ((shown.get(key) ?? 0) > Date.now()) return;
  shown.set(key, Date.now() + 4000);
  if (saved > 0) hyperToast(text('partly').replace('{count}', String(saved)), { tone: 'danger' });
  else if (code === 'dbFull' || code === 'rowTooLarge' || code === 'badValue' || code === 'appEditing') hyperToast(text(code), { tone: 'danger' });
  else if (mistake) hyperToast(text('mistake'), { tone: 'danger' });
  else if (!hyperInvokeToast(error)) hyperToast(text(writing ? 'saveFailed' : 'loadFailed'), { tone: 'danger' });
}

/* ------------------------------------------------------------------ changes */

const listeners = new Map<string, Set<() => void>>();
let listening = false;
/** Counts whole-database changes (Save app, Cancel, Delete data): an Undo offered before one would write into other data. */
let era = 0;
/** Tells every hook on `table` (or on every table, for null) to read again. */
function changed(table: string | null) {
  if (table === null) { schemas.clear(); era++; }
  for (const [name, set] of listeners) if (table === null || name === table) for (const listener of set) listener();
}
function subscribe(table: string, listener: () => void) {
  if (!listening) {
    listening = true;
    // Changes from other windows of this app, and "Delete data" in the access panel.
    hyperOn(CHANGED, data => {
      const table = (data as { table?: unknown } | null)?.table;
      changed(typeof table === 'string' ? table : null);
    });
  }
  let set = listeners.get(table);
  if (!set) listeners.set(table, set = new Set());
  set.add(listener);
  return () => { set.delete(listener); };
}

/* ------------------------------------------------------------------ schema and writes */

/**
 * Changes waiting per table, shared by every hook: each runs after the one before it, so a loop of add, update or
 * remove over many rows never has more than one call on its way (HyperTask answers busy past 32), and a function
 * update reads what the last change stored.
 */
const lanes = new Map<string, Promise<unknown>>();
function inLane<T>(table: string, task: () => Promise<T>): Promise<T> {
  const result = (lanes.get(table) ?? Promise.resolve()).then(task, task);
  const tail = result.catch(() => {});
  lanes.set(table, tail);
  void tail.then(() => { if (lanes.get(table) === tail) lanes.delete(table); });
  return result;
}

/** Declared tables: `table\0fields` -> the schema call (and its seed). */
const schemas = new Map<string, Promise<void>>();
function ensure(table: string, fields: Record<string, unknown>, seed?: unknown[]): Promise<void> {
  const key = `${table}\u0000${JSON.stringify(fields)}`;
  let ready = schemas.get(key);
  if (!ready) {
    schemas.set(key, ready = (async () => {
      const result = await call<{ created?: unknown }>('db.schema', { table, fields });
      if (result.created === true && Array.isArray(seed) && seed.length) await writeRows(table, seed.filter(isRecord).map(row => ({ op: 'add', row: withId(row) })));
    })());
    ready.catch(() => { if (schemas.get(key) === ready) schemas.delete(key); });
  }
  return ready;
}
/** Waits for every declaration of `table` that is still running. */
const declared = (table: string) => Promise.allSettled([...schemas].filter(([key]) => key.startsWith(`${table}\u0000`)).map(([, ready]) => ready));

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const newId = () => {
  try { return crypto.randomUUID(); } catch { return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`; }
};
const withId = (row: Record<string, unknown>) => (row.id === undefined || row.id === null ? { ...row, id: newId() } : row);

/**
 * Writes changes in batches that fit one request (1,000 changes, 15 MB); each batch is all or nothing. A refused
 * batch stops the rest, and its error carries the ids the earlier batches added (`written`). Save app, Cancel or
 * Delete data in between stops the rest too (`cancelled`): the records the import was meant for are gone.
 */
async function writeRows(table: string, ops: Record<string, unknown>[], started = era): Promise<string[]> {
  const ids: string[] = [];
  const encoder = new TextEncoder();
  let batch: Record<string, unknown>[] = [], size = 0;
  const flush = async () => {
    if (!batch.length) return;
    if (era !== started) throw coded('cancelled');
    const result = await call<{ ids?: unknown }>('db.write', { table, ops: batch });
    if (Array.isArray(result.ids)) ids.push(...result.ids.map(String));
    batch = []; size = 0;
  };
  try {
    for (const op of ops) {
      const length = encoder.encode(JSON.stringify(op)).length + 1;
      if (batch.length >= OPS || (batch.length && size + length > BATCH_BYTES)) await flush();
      batch.push(op); size += length;
    }
    await flush();
  } catch (error) {
    const field = hyperErrorCode(error) === 'badValue' ? nested(batch) : null;
    if (field !== null) {
      const detail = `Database table "${table}": field "${field}" holds a record or a list of records, which no field type takes: keep text, numbers, dates, true/false or a list of text or numbers in a field, and put a list of records in its own table with this row's id in a field`;
      hyperRecord('runtime-error', detail);
      console.error(`[hyper] ${detail}`);
    }
    throw Object.assign(error instanceof Error ? error : coded('failed'), { written: era === started ? ids : [] });
  } finally { changed(table); }
  return ids;
}

function queryArgs(table: string, query: HyperDbQuery | undefined) {
  const args: Record<string, unknown> = { table };
  for (const key of ['where', 'search', 'orderBy', 'limit', 'offset'] as const) if (query?.[key] !== undefined && query[key] !== '') args[key] = query[key];
  return args;
}

/* ------------------------------------------------------------------ hooks */

/** One page of a table of the app's database, with ways to change it. Declares `fields` (additive) first. */
export function useTable<T = Record<string, unknown>>(name: string, options: HyperTableOptions<T> = {}): HyperTable<T> {
  const table = String(name);
  const fields = isRecord(options.fields) ? options.fields : {};
  hyperDeclareFields(`db:${table}`, fields);
  const fieldsKey = JSON.stringify(fields);
  const queryKey = JSON.stringify([options.where ?? null, options.search ?? '', options.orderBy ?? null, options.limit ?? null, options.offset ?? null]);
  const latest = React.useRef(options);
  latest.current = options;
  const [state, setState] = React.useState<{ rows: HyperDbRow<T>[]; total: number; ready: boolean }>({ rows: [], total: 0, ready: false });

  React.useEffect(() => {
    let live = true, sequence = 0, queued = false;
    const declaredFields = JSON.parse(fieldsKey) as Record<string, unknown>;
    const load = async () => {
      const mine = ++sequence;
      try {
        await ensure(table, declaredFields, latest.current.seed);
        const result = await call<{ rows?: unknown; total?: unknown }>('db.query', queryArgs(table, latest.current));
        if (!live || mine !== sequence) return;
        setState({ rows: (Array.isArray(result.rows) ? result.rows : []) as HyperDbRow<T>[], total: Number(result.total) || 0, ready: true });
      } catch (error) {
        if (!live || mine !== sequence) return;
        setState(previous => ({ ...previous, ready: true }));
        report(error, table, false);
      }
    };
    const refresh = () => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => { queued = false; if (live) void load(); });
    };
    void load();
    const off = subscribe(table, refresh);
    return () => { live = false; off(); };
  }, [table, fieldsKey, queryKey]);

  const api = React.useMemo(() => {
    const declaredFields = JSON.parse(fieldsKey) as Record<string, unknown>;
    /** Writes after the table's earlier changes; a change asked for before Save app, Cancel or Delete data is dropped. */
    const write = async (ops: Record<string, unknown>[], started = era) => {
      if (era !== started) return null;
      try { await ensure(table, declaredFields, latest.current.seed); } catch (error) { report(error, table, true); return null; }
      try { return await writeRows(table, ops, started); } catch (error) {
        // Earlier batches of a large addMany stay saved: say how many, and resolve their ids.
        const written = (error as { written?: string[] }).written ?? [];
        report(error, table, true, written.length);
        return written.length ? written : null;
      }
    };
    const find = async (query?: HyperDbQuery) => {
      try {
        await ensure(table, declaredFields, latest.current.seed);
        const result = await call<{ rows?: unknown; total?: unknown }>('db.query', queryArgs(table, query));
        return { rows: (Array.isArray(result.rows) ? result.rows : []) as HyperDbRow<T>[], total: Number(result.total) || 0 };
      } catch (error) { report(error, table, false); return { rows: [] as HyperDbRow<T>[], total: 0 }; }
    };
    const current = async (id: string) => (await find({ where: { id: String(id) }, limit: 1 })).rows[0];
    /** Queues `ops` behind the table's earlier changes. */
    const change = (ops: Record<string, unknown>[]) => {
      const started = era;
      return inLane(table, () => write(ops, started));
    };
    return {
      async add(row: Record<string, unknown>) {
        const item = withId(isRecord(row) ? row : { value: row });
        const ids = await change([{ op: 'add', row: item }]);
        return ids ? String(item.id) : null;
      },
      async addMany(rows: Record<string, unknown>[]) {
        if (!Array.isArray(rows)) return null;
        return change(rows.map(row => ({ op: 'add', row: withId(isRecord(row) ? row : { value: row }) })));
      },
      update(id: string, patch: unknown): Promise<boolean> {
        if (typeof patch !== 'function') return isRecord(patch) ? change([{ op: 'update', id: String(id), set: patch }]).then(ids => ids !== null) : Promise.resolve(false);
        // Runs on the stored row after the table's earlier changes, and not at all once Save app, Cancel or Delete
        // data replaced the records it was meant for.
        const scheduled = era;
        return inLane(table, async () => {
          if (era !== scheduled) return false;
          const row = await current(id);
          if (!row || era !== scheduled) return false;
          let next: unknown;
          try { next = (patch as (row: HyperDbRow<T>) => unknown)(row); } catch (error) {
            const detail = `Database table "${table}": the function given to update() threw: ${error instanceof Error ? error.message : String(error)}`;
            hyperRecord('runtime-error', detail);
            console.error(`[hyper] ${detail}`);
            return false;
          }
          if (!isRecord(next)) return false;
          return (await write([{ op: 'update', id: String(id), set: next }], scheduled)) !== null;
        });
      },
      remove(id: string) {
        const offered = era;
        return inLane(table, async () => {
          if (era !== offered) return false;
          const row = await current(id);
          if (era !== offered || (await write([{ op: 'remove', id: String(id) }], offered)) === null) return false;
          if (row && era === offered) hyperToast(hyperText('removed'), { undo: () => { if (era === offered) void change([{ op: 'add', row: { ...row } }]); } });
          return true;
        });
      },
      async clear() { return (await change([{ op: 'clear' }])) !== null; },
      find,
    };
  }, [table, fieldsKey]);

  return { ...state, ...api } as unknown as HyperTable<T>;
}

/** Counts and sums over a whole table (not one page), optionally grouped. Refreshes after every change. */
export function useTotals(name: string, options: HyperTotalsOptions = {}): HyperTotals {
  const table = String(name);
  hyperDeclareFields(`db:${table}`, {});
  const key = JSON.stringify([options.where ?? null, options.search ?? '', options.groupBy ?? null, options.period ?? null, options.sum ?? null]);
  const latest = React.useRef(options);
  latest.current = options;
  const [state, setState] = React.useState<HyperTotals>({ count: 0, sums: {}, groups: [], more: false, ready: false });
  React.useEffect(() => {
    let live = true, sequence = 0, queued = false;
    const load = async () => {
      const mine = ++sequence;
      // Let the useTable calls of the same render declare the table and its fields first.
      await new Promise(resolve => setTimeout(resolve, 0));
      await declared(table);
      const { where, search, groupBy, period, sum } = latest.current;
      const totals: Record<string, unknown> = {};
      if (groupBy !== undefined) totals.groupBy = groupBy;
      if (period !== undefined) totals.period = period;
      if (sum !== undefined) totals.sum = sum;
      try {
        const result = await call<Partial<HyperTotals>>('db.query', { ...queryArgs(table, { where, search }), totals });
        if (!live || mine !== sequence) return;
        setState({
          count: Number(result.count) || 0, sums: isRecord(result.sums) ? result.sums as Record<string, number> : {},
          groups: Array.isArray(result.groups) ? result.groups : [], more: result.more === true, ready: true,
        });
      } catch (error) {
        if (!live || mine !== sequence) return;
        setState(previous => ({ ...previous, ready: true }));
        report(error, table, false);
      }
    };
    const refresh = () => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => { queued = false; if (live) void load(); });
    };
    void load();
    const off = subscribe(table, refresh);
    return () => { live = false; off(); };
  }, [table, key]);
  return state;
}

export const sdk: Record<string, unknown> = { useTable, useTotals };
