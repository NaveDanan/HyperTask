// Worker thread of the database capability (docs/HYPER_CAPABILITIES.md): one SQLite file per app, opened with
// node:sqlite. Main sends one request at a time per message; the thread answers them in order, so every file
// operation (copy, swap, delete) is serialised with the queries.
//
// No SQL text ever comes from an app. Table and field names are looked up in this file's own catalogue and map to
// generated identifiers (`t3`, `c7`); every value is a bound parameter.
//
// This file runs as a worker without a bundler under vitest (Node strips the types), so it imports only `node:`
// modules and uses only erasable TypeScript.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';

export type HyperDbType = 'text' | 'number' | 'date' | 'boolean' | 'list';
export interface HyperDbLimits {
  /** Largest database file. */
  bytes: number;
  tables: number;
  /** Fields a table may declare (id, createdAt and updatedAt do not count). */
  fields: number;
  /** UTF-8 bytes of one row as JSON. */
  rowBytes: number;
  /** Rows in one page of a query. */
  page: number;
  /** Changes in one write. */
  ops: number;
  /** Values in one `in` list. */
  inValues: number;
  /** Groups in one totals reply. */
  groups: number;
  /** UTF-8 bytes of the rows of one reply. */
  replyBytes: number;
}
/** Which file a call reads and writes, by mode. Paths come from main, never from an app. */
export interface HyperDbTarget { mode: 'saved' | 'draft' | 'preview'; saved: string; draft: string; preview?: string }

const TYPES: readonly HyperDbType[] = ['text', 'number', 'date', 'boolean', 'list'];
const SQL_TYPE: Record<HyperDbType, string> = { text: 'TEXT', number: 'REAL', date: 'TEXT', boolean: 'INTEGER', list: 'TEXT' };
const BUILT_IN: Record<string, HyperDbType> = { id: 'text', createdAt: 'number', updatedAt: 'number' };
const NAME = /^[\p{L}_$][\p{L}\p{N}_$]{0,39}$/u;
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype', 'hasOwnProperty', 'toString', 'valueOf']);
const DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const NUMBER = /^\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?\s*$/;
const CONDITIONS = new Set(['gt', 'gte', 'lt', 'lte', 'contains', 'in', 'not']);
const PERIOD: Record<string, number> = { day: 10, month: 7, year: 4 };

/** A refusal with a stable code; anything else is reported as `failed`. */
export class HyperDbError extends Error {
  code: string;
  constructor(code: string) { super(code); this.code = code; this.name = 'HyperDbError'; }
}
const fail = (code: string): never => { throw new HyperDbError(code); };

const isPlain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
/** SQLite's lower() and NOCASE fold ASCII letters only; JS must fold exactly the same. */
export const hyperDbFold = (text: string) => text.replace(/[A-Z]/g, letter => letter.toLowerCase());
const utf8 = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');
/** Sums are rounded the same way here and in the checker's stand-in. */
export const hyperDbRound = (value: number) => Number(value.toPrecision(15));

function checkName(name: unknown): string {
  if (typeof name !== 'string' || !NAME.test(name) || FORBIDDEN.has(name)) fail('badName');
  return name as string;
}

/** A value as it is stored for a field type. `undefined` means "leave out". */
export function hyperDbStore(type: HyperDbType, value: unknown): SQLInputValue | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  switch (type) {
    case 'text':
      if (typeof value === 'string') return value;
      if (typeof value === 'number' && Number.isFinite(value)) return String(value);
      if (typeof value === 'boolean') return String(value);
      return fail('badValue');
    case 'number':
      if (typeof value === 'number') return Number.isFinite(value) ? value : fail('badValue');
      if (typeof value === 'string') return value.trim() === '' ? null : NUMBER.test(value) && Number.isFinite(Number(value)) ? Number(value) : fail('badValue');
      return fail('badValue');
    case 'boolean':
      if (typeof value === 'boolean') return value ? 1 : 0;
      if (value === 0 || value === 1) return value;
      // A sheet writes TRUE and FALSE, and an empty cell for no value.
      if (typeof value === 'string') {
        const word = value.trim().toLowerCase();
        if (word === '') return null;
        if (word === 'true' || word === 'false') return word === 'true' ? 1 : 0;
      }
      return fail('badValue');
    case 'date': {
      if (typeof value === 'number') return Number.isFinite(value) && Math.abs(value) <= 8.64e15 ? new Date(value).toISOString() : fail('badValue');
      if (typeof value !== 'string') return fail('badValue');
      if (value.trim() === '') return null;
      const match = DATE.exec(value);
      if (!match) return fail('badValue');
      const [, year, month, day, hour, minute, second] = match.map(Number);
      const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
      const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
      if (month < 1 || month > 12 || day < 1 || day > days || (hour ?? 0) > 23 || (minute ?? 0) > 59 || (second ?? 0) > 59) fail('badValue');
      return value;
    }
    case 'list': {
      // A sheet writes a list as JSON text, and an empty cell for no value.
      let list = value;
      if (typeof value === 'string') {
        if (value.trim() === '') return null;
        try { list = JSON.parse(value); } catch { return fail('badValue'); }
      }
      if (!Array.isArray(list)) return fail('badValue');
      for (const item of list) if (!(typeof item === 'string' || (typeof item === 'number' && Number.isFinite(item)))) fail('badValue');
      return JSON.stringify(list);
    }
  }
}
/** A stored value as the app gets it. */
function load(type: HyperDbType, value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (type === 'boolean') return value === 1 || value === 1n;
  if (type === 'list') { try { return JSON.parse(String(value)); } catch { return []; } }
  if (typeof value === 'bigint') return Number(value);
  return value;
}
/** The type a field gets when a write names it before it was declared. */
function infer(value: unknown): HyperDbType | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') return 'text';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (Array.isArray(value)) return 'list';
  return fail('badValue');
}

interface Field { name: string; type: HyperDbType; column: string }
interface Table { id: number; name: string; sql: string; fields: Map<string, Field> }
interface Connection { db: DatabaseSync; file: string; tables: Map<string, Table>; used: number }

const MAX_OPEN = 8;

/**
 * The database engine. Tests drive it in-thread; in the app it runs in the worker below.
 * Every public method takes absolute paths that main computed from the app's folders.
 */
export class HyperAppDatabaseEngine {
  private open = new Map<string, Connection>();
  private clock = 0;
  limits: HyperDbLimits;
  now: () => number;
  constructor(limits: HyperDbLimits, now: () => number = Date.now) { this.limits = limits; this.now = now; }

  // ------------------------------------------------------------------ files

  private connect(file: string): Connection {
    const known = this.open.get(file);
    if (known) { known.used = ++this.clock; return known; }
    if (this.open.size >= MAX_OPEN) {
      const oldest = [...this.open.entries()].sort((a, b) => a[1].used - b[1].used)[0];
      this.close(oldest[0]);
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new DatabaseSync(longPath(file), { enableForeignKeyConstraints: false, timeout: 2000 });
    try {
      // One connection per file in one thread: a rollback journal keeps every closed database a single file.
      db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;');
      // Removed records give their room back (see reclaim): a new file gets incremental auto_vacuum before its first
      // table, and a file written before that is rebuilt with it once. Copies (VACUUM INTO) keep it.
      if (Number((db.prepare('PRAGMA auto_vacuum').get() as { auto_vacuum: number }).auto_vacuum) !== 2) {
        db.exec('PRAGMA auto_vacuum=INCREMENTAL');
        if (Number((db.prepare('PRAGMA page_count').get() as { page_count: number }).page_count) > 0) {
          try { db.exec('VACUUM'); } catch { /* no room to rebuild now: it stays as it was, and works the same */ }
        }
      }
      const pageSize = Number((db.prepare('PRAGMA page_size').get() as { page_size: number }).page_size);
      db.exec(`PRAGMA max_page_count=${Math.max(16, Math.floor(this.limits.bytes / pageSize))}`);
      db.exec(`CREATE TABLE IF NOT EXISTS hyper_tables(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
        CREATE TABLE IF NOT EXISTS hyper_fields(tbl INTEGER NOT NULL, id INTEGER NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL, PRIMARY KEY(tbl, id), UNIQUE(tbl, name));`);
    } catch (error) { db.close(); throw this.translate(error, file); }
    const connection: Connection = { db, file, tables: new Map(), used: ++this.clock };
    this.catalogue(connection);
    this.open.set(file, connection);
    return connection;
  }
  private catalogue(connection: Connection) {
    connection.tables.clear();
    for (const row of connection.db.prepare('SELECT id, name FROM hyper_tables').all() as { id: number; name: string }[]) {
      connection.tables.set(row.name, { id: row.id, name: row.name, sql: `t${row.id}`, fields: new Map() });
    }
    for (const row of connection.db.prepare('SELECT tbl, id, name, type FROM hyper_fields ORDER BY tbl, id').all() as { tbl: number; id: number; name: string; type: HyperDbType }[]) {
      const table = [...connection.tables.values()].find(item => item.id === row.tbl);
      if (table && TYPES.includes(row.type)) table.fields.set(row.name, { name: row.name, type: row.type, column: `c${row.id}` });
    }
  }
  close(file: string) {
    const connection = this.open.get(file);
    if (!connection) return;
    this.open.delete(file);
    try { connection.db.close(); } catch { /* already closed */ }
  }
  /** Closes every connection to a file inside `dir`. */
  closeUnder(dir: string) {
    const prefix = path.resolve(dir) + path.sep;
    for (const file of [...this.open.keys()]) if (path.resolve(file).startsWith(prefix)) this.close(file);
  }
  closeAll() { for (const file of [...this.open.keys()]) this.close(file); }

  private static files = (file: string) => [file, `${file}-journal`, `${file}-wal`, `${file}-shm`];
  /** Deletes a database file and its journal. */
  remove(file: string) {
    this.close(file);
    for (const item of HyperAppDatabaseEngine.files(file)) retry(() => fs.rmSync(item, { force: true }));
  }
  /** Deletes every database file inside `dir` (the folder itself stays). */
  removeUnder(dir: string) {
    this.closeUnder(dir);
    let names: string[];
    try { names = fs.readdirSync(dir); } catch { return; }
    for (const name of names) if (/\.db(-journal|-wal|-shm)?$/.test(name)) retry(() => fs.rmSync(path.join(dir, name), { force: true }));
  }
  /** A consistent copy of `from` at `to` (replaced). False when `from` does not exist. */
  copy(from: string, to: string): boolean {
    this.remove(to);
    if (!fs.existsSync(from)) return false;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    const source = this.connect(from).db;
    try { source.prepare('VACUUM INTO ?').run(longPath(to)); } catch (error) { this.remove(to); throw this.translate(error, to); }
    return true;
  }
  /** Save app: the draft file replaces the saved one. False (and nothing changes) when there is no draft. */
  swap(draft: string, saved: string): boolean {
    if (!fs.existsSync(draft)) { this.close(draft); this.close(saved); return false; }
    // Opening the draft lets SQLite roll back a write a crash left half done (its journal would not follow the rename).
    this.connect(draft);
    this.close(draft); this.close(saved);
    // A journal left by a crash belongs to the file being replaced; with no open connection there is none otherwise.
    for (const item of HyperAppDatabaseEngine.files(saved).slice(1)) retry(() => fs.rmSync(item, { force: true }));
    fs.mkdirSync(path.dirname(saved), { recursive: true });
    retry(() => fs.renameSync(draft, saved));
    return true;
  }
  /** Bytes on disk of a database and its journal. */
  size(file: string) {
    let total = 0;
    for (const item of HyperAppDatabaseEngine.files(file)) { try { total += fs.statSync(item).size; } catch { /* absent */ } }
    return total;
  }
  info(file: string): { tables: number; rows: number; bytes: number } | null {
    if (!fs.existsSync(file)) return null;
    const connection = this.connect(file);
    let rows = 0;
    for (const table of connection.tables.values()) rows += Number((connection.db.prepare(`SELECT count(*) AS n FROM ${table.sql}`).get() as { n: number }).n);
    return { tables: connection.tables.size, rows, bytes: this.size(file) };
  }

  /**
   * The file a call works on. Saved mode uses the saved file. Draft mode reads the saved file until its first
   * change, which first copies it to the draft. Preview does the same with its own throwaway copy of the draft
   * (or, without one, of the saved file).
   */
  private resolve(target: HyperDbTarget, write: boolean): string | null {
    if (target.mode === 'saved') return write || fs.existsSync(target.saved) ? target.saved : null;
    const own = target.mode === 'draft' ? target.draft : target.preview;
    if (!own) return fail('failed');
    if (fs.existsSync(own)) return own;
    const source = target.mode === 'preview' && fs.existsSync(target.draft) ? target.draft : target.saved;
    if (!write) return fs.existsSync(source) ? source : null;
    this.copy(source, own);
    return own;
  }

  // ------------------------------------------------------------------ schema

  /** SQLITE_FULL means the file reached its page limit, or the disk itself is (nearly) full. */
  private translate(error: unknown, file: string | null): Error {
    if (error instanceof HyperDbError) return error;
    const code = (error as { errcode?: number } | null)?.errcode;
    if (code !== undefined && (code & 0xff) === 13) {
      let free = Infinity;
      try { const stats = fs.statfsSync(path.dirname(file ?? '.')); free = stats.bavail * stats.bsize; } catch { /* unknown: assume the limit */ }
      return new HyperDbError(free < 64 * 1024 * 1024 ? 'diskFull' : 'dbFull');
    }
    return error instanceof Error ? error : new Error(String(error));
  }

  /** Inside a transaction: the table, created when missing. */
  private ensureTable(connection: Connection, name: string): { table: Table; created: boolean } {
    const known = connection.tables.get(name);
    if (known) return { table: known, created: false };
    if (connection.tables.size >= this.limits.tables) fail('tooManyTables');
    const id = Number(connection.db.prepare('INSERT INTO hyper_tables(name) VALUES (?)').run(name).lastInsertRowid);
    const table: Table = { id, name, sql: `t${id}`, fields: new Map() };
    connection.db.exec(`CREATE TABLE ${table.sql}(id TEXT PRIMARY KEY NOT NULL, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL)`);
    connection.tables.set(name, table);
    return { table, created: true };
  }
  /** Inside a transaction: adds a field. An existing field keeps its type. */
  private ensureField(connection: Connection, table: Table, name: string, type: HyperDbType): Field {
    const known = table.fields.get(name);
    if (known) return known;
    if (table.fields.size >= this.limits.fields) fail('tooManyFields');
    const id = 1 + Number((connection.db.prepare('SELECT coalesce(max(id), 0) AS n FROM hyper_fields WHERE tbl = ?').get(table.id) as { n: number }).n);
    connection.db.prepare('INSERT INTO hyper_fields(tbl, id, name, type) VALUES (?, ?, ?, ?)').run(table.id, id, name, type);
    const field: Field = { name, type, column: `c${id}` };
    connection.db.exec(`ALTER TABLE ${table.sql} ADD COLUMN ${field.column} ${SQL_TYPE[type]}`);
    table.fields.set(name, field);
    return field;
  }
  private transaction<T>(connection: Connection, work: () => T): T {
    connection.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      connection.db.exec('COMMIT');
      return result;
    } catch (error) {
      try { connection.db.exec('ROLLBACK'); } catch { /* no transaction left */ }
      // The catalogue may hold tables or fields the rollback removed.
      this.catalogue(connection);
      throw this.translate(error, connection.file);
    }
  }
  private fieldsOf(table: Table | undefined) {
    return Object.fromEntries([...(table?.fields.values() ?? [])].map(field => [field.name, field.type]));
  }

  /** Declares a table and its fields: creates what is missing, never changes or removes anything. */
  schema(target: HyperDbTarget, args: { table: unknown; fields: unknown }) {
    const name = checkName(args.table);
    if (!isPlain(args.fields)) fail('badType');
    const wanted: [string, HyperDbType][] = [];
    for (const [field, type] of Object.entries(args.fields as Record<string, unknown>)) {
      if (Object.hasOwn(BUILT_IN, field)) continue;
      checkName(field);
      if (typeof type !== 'string' || !TYPES.includes(type as HyperDbType)) fail('badType');
      wanted.push([field, type as HyperDbType]);
    }
    if (wanted.length > this.limits.fields) fail('tooManyFields');
    const readFile = this.resolve(target, false);
    const current = readFile ? this.connect(readFile).tables.get(name) : undefined;
    if (current && wanted.every(([field]) => current.fields.has(field))) return { table: name, fields: this.fieldsOf(current), created: false };
    // While the app is being edited, a new saved table would get its seed refused (see 'write') and stay empty.
    if (!current && target.mode === 'saved' && fs.existsSync(target.draft)) fail('appEditing');
    const connection = this.connect(this.resolve(target, true)!);
    return this.transaction(connection, () => {
      const { table, created } = this.ensureTable(connection, name);
      for (const [field, type] of wanted) this.ensureField(connection, table, field, type);
      return { table: name, fields: this.fieldsOf(table), created };
    });
  }

  // ------------------------------------------------------------------ queries

  private rowOf(table: Table, raw: Record<string, unknown>) {
    const row: Record<string, unknown> = { id: raw.id, createdAt: Number(raw.createdAt), updatedAt: Number(raw.updatedAt) };
    for (const field of table.fields.values()) row[field.name] = load(field.type, raw[field.column]);
    return row;
  }
  private field(table: Table, name: unknown): Field {
    if (typeof name !== 'string') return fail('badQuery');
    if (Object.hasOwn(BUILT_IN, name)) return { name, type: BUILT_IN[name], column: name };
    return table.fields.get(name) ?? fail('unknownField');
  }
  /** WHERE text and parameters for `where` and `search`. */
  private filter(table: Table, where: unknown, search: unknown): { sql: string; params: SQLInputValue[] } {
    const parts: string[] = [], params: SQLInputValue[] = [];
    if (where !== undefined && where !== null) {
      if (!isPlain(where)) fail('badQuery');
      const entries = Object.entries(where as Record<string, unknown>);
      if (entries.length > 20) fail('dbQueryTooLarge');
      for (const [name, condition] of entries) {
        const field = this.field(table, name), column = field.column;
        const value = (input: unknown) => {
          const stored = hyperDbStore(field.type, input);
          return stored === undefined || stored === null ? fail('badQuery') : stored;
        };
        if (!isPlain(condition)) {
          if (field.type === 'list') fail('badQuery');
          if (condition === null) { parts.push(`${column} IS NULL`); continue; }
          parts.push(`${column} = ?`); params.push(value(condition));
          continue;
        }
        const keys = Object.keys(condition);
        if (!keys.length || keys.some(key => !CONDITIONS.has(key))) fail('badQuery');
        for (const key of keys) {
          const operand = condition[key];
          if (field.type === 'list' && key !== 'contains') fail('badQuery');
          if (key === 'contains') {
            if (field.type === 'list') {
              if (!(typeof operand === 'string' || (typeof operand === 'number' && Number.isFinite(operand)))) fail('badQuery');
              parts.push(`EXISTS (SELECT 1 FROM json_each(${column}) WHERE json_each.value = ?)`); params.push(operand as SQLInputValue);
            } else if (field.type === 'text' || field.type === 'date') {
              if (typeof operand !== 'string' && typeof operand !== 'number') fail('badQuery');
              parts.push(`instr(lower(${column}), ?) > 0`); params.push(hyperDbFold(String(operand)));
            } else fail('badQuery');
          } else if (key === 'in') {
            if (!Array.isArray(operand)) fail('badQuery');
            const values = (operand as unknown[]).filter(item => item !== null && item !== undefined);
            if (values.length > this.limits.inValues) fail('dbQueryTooLarge');
            if (!values.length) { parts.push('0'); continue; }
            parts.push(`${column} IN (${values.map(() => '?').join(', ')})`); params.push(...values.map(value));
          } else if (key === 'not') {
            if (operand === null) { parts.push(`${column} IS NOT NULL`); continue; }
            parts.push(`${column} IS NOT ?`); params.push(value(operand));
          } else {
            parts.push(`${column} ${{ gt: '>', gte: '>=', lt: '<', lte: '<=' }[key as 'gt']} ?`); params.push(value(operand));
          }
        }
      }
    }
    if (search !== undefined && search !== null && search !== '') {
      if (typeof search !== 'string' || search.length > 200) fail('badQuery');
      const needle = hyperDbFold((search as string).trim());
      if (needle) {
        const searched = [...table.fields.values()].filter(field => field.type !== 'number' && field.type !== 'boolean');
        const any = searched.map(field => field.type === 'list'
          ? `EXISTS (SELECT 1 FROM json_each(${field.column}) WHERE instr(lower(json_each.value), ?) > 0)`
          : `instr(lower(${field.column}), ?) > 0`);
        parts.push(any.length ? `(${any.join(' OR ')})` : '0');
        params.push(...searched.map(() => needle));
      }
    }
    return { sql: parts.length ? ` WHERE ${parts.join(' AND ')}` : '', params };
  }
  private order(table: Table, orderBy: unknown): string {
    const list = orderBy === undefined || orderBy === null ? [] : Array.isArray(orderBy) ? orderBy : [orderBy];
    if (list.length > 5) fail('badQuery');
    const terms = list.map(item => {
      if (typeof item !== 'string') return fail('badQuery');
      const descending = item.startsWith('-'), field = this.field(table, descending ? item.slice(1) : item);
      if (field.type === 'list') fail('badQuery');
      return `${field.column}${field.type === 'text' ? ' COLLATE NOCASE' : ''} ${descending ? 'DESC' : 'ASC'}`;
    });
    // Rows written together share createdAt: they follow the order they were written in, reversed for newest first.
    const newest = list.find(item => item === 'createdAt' || item === '-createdAt') === '-createdAt';
    return ` ORDER BY ${[...terms, 'createdAt ASC', newest ? 'rowid DESC' : 'rowid ASC'].join(', ')}`;
  }
  private count(value: unknown, fallback: number, max: number, tooLarge: boolean) {
    if (value === undefined || value === null) return fallback;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return fail('badQuery');
    return value > max ? fail(tooLarge ? 'dbQueryTooLarge' : 'badQuery') : value;
  }

  query(target: HyperDbTarget, args: { table: string; where?: unknown; search?: unknown; orderBy?: unknown; limit?: unknown; offset?: unknown; totals?: unknown }) {
    const name = checkName(args.table);
    const totals = args.totals;
    if (totals !== undefined && !isPlain(totals)) fail('badQuery');
    const limit = this.count(args.limit, this.limits.page, this.limits.page, true);
    const offset = this.count(args.offset, 0, 1e9, false);
    const file = this.resolve(target, false);
    const table = file ? this.connect(file).tables.get(name) : undefined;
    if (!table) {
      if (!totals) return { rows: [], total: 0 };
      const sum = (totals as { sum?: unknown }).sum;
      return { count: 0, sums: Object.fromEntries((Array.isArray(sum) ? sum : []).filter(item => typeof item === 'string').map(item => [item, 0])), groups: [], more: false };
    }
    const connection = this.connect(file!);
    const filter = this.filter(table, args.where, args.search);
    if (totals) return this.totals(connection, table, filter, totals as Record<string, unknown>);
    const columns = ['id', 'createdAt', 'updatedAt', ...[...table.fields.values()].map(field => field.column)].join(', ');
    const raw = connection.db.prepare(`SELECT ${columns} FROM ${table.sql}${filter.sql}${this.order(table, args.orderBy)} LIMIT ? OFFSET ?`)
      .all(...filter.params, limit, offset) as Record<string, unknown>[];
    const rows = raw.map(item => this.rowOf(table, item));
    if (utf8(rows) > this.limits.replyBytes) fail('dbQueryTooLarge');
    const total = Number((connection.db.prepare(`SELECT count(*) AS n FROM ${table.sql}${filter.sql}`).get(...filter.params) as { n: number }).n);
    return { rows, total };
  }

  private totals(connection: Connection, table: Table, filter: { sql: string; params: SQLInputValue[] }, totals: Record<string, unknown>) {
    const extra = Object.keys(totals).filter(key => !['groupBy', 'period', 'sum'].includes(key));
    if (extra.length) fail('badQuery');
    const sumList = totals.sum === undefined ? [] : Array.isArray(totals.sum) ? totals.sum : fail('badQuery');
    if (sumList.length > 10) fail('badQuery');
    const sums = sumList.map(name => {
      const field = this.field(table, name);
      return field.type === 'number' ? field : fail('badQuery');
    });
    const sumSql = sums.map((field, index) => `, sum(${field.column}) AS s${index}`).join('');
    const sumsOf = (row: Record<string, unknown>) => Object.fromEntries(sums.map((field, index) => [field.name, hyperDbRound(Number(row[`s${index}`] ?? 0))]));
    const overall = connection.db.prepare(`SELECT count(*) AS n${sumSql} FROM ${table.sql}${filter.sql}`).get(...filter.params) as Record<string, unknown>;
    const result = { count: Number(overall.n), sums: sumsOf(overall), groups: [] as { key: unknown; count: number; sums: Record<string, number> }[], more: false };
    if (totals.groupBy === undefined || totals.groupBy === null) {
      if (totals.period !== undefined) fail('badQuery');
      return result;
    }
    const group = this.field(table, totals.groupBy);
    if (group.type === 'list') fail('badQuery');
    let key = group.column;
    if (totals.period !== undefined) {
      if (group.type !== 'date' || typeof totals.period !== 'string' || !Object.hasOwn(PERIOD, totals.period)) fail('badQuery');
      key = `substr(${group.column}, 1, ${PERIOD[totals.period as string]})`;
    }
    const rows = connection.db.prepare(`SELECT ${key} AS k, count(*) AS n${sumSql} FROM ${table.sql}${filter.sql} GROUP BY k ORDER BY k LIMIT ?`)
      .all(...filter.params, this.limits.groups + 1) as Record<string, unknown>[];
    result.more = rows.length > this.limits.groups;
    result.groups = rows.slice(0, this.limits.groups).map(row => ({ key: load(group.type, row.k), count: Number(row.n), sums: sumsOf(row) }));
    return result;
  }

  // ------------------------------------------------------------------ writes

  /** Adds, changes and removes rows in one transaction. Fields a row names that are not declared yet are added. */
  write(target: HyperDbTarget, args: { table: string; ops: unknown[] }) {
    const name = checkName(args.table);
    if (!Array.isArray(args.ops)) fail('badQuery');
    if (args.ops.length > this.limits.ops) fail('dbQueryTooLarge');
    if (!args.ops.length) return { ids: [], changed: 0 };
    const connection = this.connect(this.resolve(target, true)!);
    const now = this.now();
    const result = this.transaction(connection, () => {
      const { table } = this.ensureTable(connection, name);
      const ids: string[] = [];
      let changed = 0;
      const values = (row: Record<string, unknown>) => {
        const set: [Field, SQLInputValue][] = [];
        for (const [key, value] of Object.entries(row)) {
          if (Object.hasOwn(BUILT_IN, key)) continue;
          checkName(key);
          let field = table.fields.get(key);
          if (!field) {
            const type = infer(value);
            if (!type) continue;
            field = this.ensureField(connection, table, key, type);
          }
          const stored = hyperDbStore(field.type, value);
          if (stored !== undefined) set.push([field, stored]);
        }
        return set;
      };
      const measure = (raw: Record<string, unknown>) => { if (utf8(this.rowOf(table, raw)) > this.limits.rowBytes) fail('rowTooLarge'); };
      for (const op of args.ops) {
        if (!isPlain(op)) fail('badQuery');
        const kind = (op as { op?: unknown }).op;
        if (kind === 'add') {
          const row = (op as { row?: unknown }).row;
          if (!isPlain(row)) fail('badValue');
          const given = (row as Record<string, unknown>).id;
          let id: string;
          if (given === undefined || given === null) id = randomUUID();
          else if (typeof given === 'string' && given.length >= 1 && given.length <= 100) id = given;
          else if (typeof given === 'number' && Number.isFinite(given)) id = String(given);
          else return fail('badValue');
          const createdAt = (row as Record<string, unknown>).createdAt;
          const created = typeof createdAt === 'number' && Number.isFinite(createdAt) && Math.abs(createdAt) <= 8.64e15 ? Math.round(createdAt) : now;
          const set = values(row as Record<string, unknown>);
          const raw: Record<string, unknown> = { id, createdAt: created, updatedAt: now };
          for (const [field, value] of set) raw[field.column] = value;
          measure(raw);
          if (connection.db.prepare(`SELECT 1 FROM ${table.sql} WHERE id = ?`).get(id)) fail('duplicateId');
          const columns = ['id', 'createdAt', 'updatedAt', ...set.map(([field]) => field.column)];
          connection.db.prepare(`INSERT INTO ${table.sql}(${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
            .run(id, created, now, ...set.map(([, value]) => value));
          ids.push(id); changed++;
        } else if (kind === 'update') {
          const id = (op as { id?: unknown }).id, patch = (op as { set?: unknown }).set;
          if (typeof id !== 'string' && typeof id !== 'number') fail('badQuery');
          if (!isPlain(patch)) fail('badValue');
          const set = values(patch as Record<string, unknown>);
          const columns = ['id', 'createdAt', 'updatedAt', ...[...table.fields.values()].map(field => field.column)].join(', ');
          const before = connection.db.prepare(`SELECT ${columns} FROM ${table.sql} WHERE id = ?`).get(String(id)) as Record<string, unknown> | undefined;
          if (!before) continue;
          const raw: Record<string, unknown> = { ...before, updatedAt: now };
          for (const [field, value] of set) raw[field.column] = value;
          measure(raw);
          connection.db.prepare(`UPDATE ${table.sql} SET ${['updatedAt = ?', ...set.map(([field]) => `${field.column} = ?`)].join(', ')} WHERE id = ?`)
            .run(now, ...set.map(([, value]) => value), String(id));
          changed++;
        } else if (kind === 'remove') {
          const id = (op as { id?: unknown }).id;
          if (typeof id !== 'string' && typeof id !== 'number') fail('badQuery');
          changed += Number(connection.db.prepare(`DELETE FROM ${table.sql} WHERE id = ?`).run(String(id)).changes);
        } else if (kind === 'clear') {
          changed += Number(connection.db.prepare(`DELETE FROM ${table.sql}`).run().changes);
        } else fail('badQuery');
      }
      return { ids, changed };
    });
    this.reclaim(connection);
    return result;
  }
  /** Gives the pages that removed or shrunk records left free back to the disk, so the app's used space goes down. */
  private reclaim(connection: Connection) {
    try {
      if (Number((connection.db.prepare('PRAGMA freelist_count').get() as { freelist_count: number }).freelist_count) > 0) connection.db.exec('PRAGMA incremental_vacuum');
    } catch { /* the room stays in the file and is used again by later records */ }
  }
}

/**
 * SQLite opens files with the plain Windows path, which stops at 260 characters; app folders under a deep
 * profile can pass that. The `\\?\` form has no such limit (Node's own file calls already use it).
 */
function longPath(file: string) {
  return process.platform === 'win32' && path.isAbsolute(file) && !file.startsWith('\\\\') ? `\\\\?\\${path.resolve(file)}` : file;
}

/** Windows may hold a file for a moment after it closes (antivirus, indexing): retry a few times. */
function retry(work: () => void) {
  for (let attempt = 1; ; attempt++) {
    try { work(); return; } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (attempt >= 6 || !['EPERM', 'EBUSY', 'EACCES'].includes(code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40 * attempt);
    }
  }
}

/** One request from main. */
export type HyperDbRequest =
  | { op: 'schema' | 'query' | 'write'; target: HyperDbTarget; args: any }
  | { op: 'swap'; from: string; to: string }
  | { op: 'remove' | 'info' | 'size'; file: string }
  | { op: 'removeUnder'; dir: string }
  | { op: 'drop'; file: string; dir: string }
  | { op: 'closeAll' };

export function hyperDbHandle(engine: HyperAppDatabaseEngine, request: HyperDbRequest): unknown {
  switch (request.op) {
    case 'schema': return engine.schema(request.target, request.args);
    case 'query': return engine.query(request.target, request.args);
    case 'write':
      // Save app moves the draft copy over the saved file, so a saved change made meanwhile (in another window of
      // the app) would be lost: refuse it until the edit is saved or cancelled.
      if (request.target.mode === 'saved' && fs.existsSync(request.target.draft)) fail('appEditing');
      return engine.write(request.target, request.args);
    case 'swap': return engine.swap(request.from, request.to);
    case 'remove': engine.remove(request.file); return true;
    case 'info': return engine.info(request.file);
    case 'size': return engine.size(request.file);
    case 'removeUnder': engine.removeUnder(request.dir); return true;
    // The saved file and every draft or preview copy in one step, so a Save app between them cannot bring data back.
    case 'drop': engine.remove(request.file); engine.removeUnder(request.dir); return true;
    case 'closeAll': engine.closeAll(); return true;
  }
}

if (!isMainThread && parentPort && (workerData as { hyperAppDatabase?: HyperDbLimits } | null)?.hyperAppDatabase) {
  const engine = new HyperAppDatabaseEngine((workerData as { hyperAppDatabase: HyperDbLimits }).hyperAppDatabase);
  const port = parentPort;
  port.on('message', (message: { id: number; request: HyperDbRequest }) => {
    try {
      port.postMessage({ id: message.id, ok: true, value: hyperDbHandle(engine, message.request) });
    } catch (error) {
      const code = error instanceof HyperDbError ? error.code : 'failed';
      port.postMessage({ id: message.id, ok: false, code, detail: code === 'failed' ? String((error as Error)?.stack ?? error).slice(0, 2000) : undefined });
    }
  });
}
