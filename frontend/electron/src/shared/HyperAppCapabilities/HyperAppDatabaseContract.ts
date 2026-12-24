import { z } from 'zod';
import { hyperAppContract, type HyperAppMock } from './HyperAppCapability';

/**
 * Limits of an app's database. The worker gets them from main; the checker's stand-in below repeats the numbers
 * (it must be self-contained), and a test keeps the two in step.
 */
export const HYPER_APP_DB_LIMITS = {
  bytes: 100 * 1024 * 1024,
  tables: 20,
  fields: 60,
  rowBytes: 64 * 1024,
  page: 500,
  ops: 1000,
  inValues: 500,
  groups: 500,
  replyBytes: 8 * 1024 * 1024,
} as const;

/** Codes the database answers with besides the core ones (docs/HYPER_CAPABILITIES.md section 8). */
export const HYPER_APP_DB_ERRORS = [
  'badName', 'badType', 'badValue', 'badQuery', 'unknownField', 'duplicateId', 'rowTooLarge', 'tooManyTables', 'tooManyFields', 'dbFull', 'dbQueryTooLarge', 'appEditing',
] as const;

/** The event every open window of the app gets after a change: `{table}`, or `{table: null}` when everything went. */
export const HYPER_APP_DB_CHANGED = 'db.changed';

/**
 * The checkers' stand-in for all three methods: an in-memory database with the same rules, answers and error
 * codes as the worker (HyperAppDatabaseWorker.ts). A refusal answers `{error: code}`, which the SDK treats like a
 * refused call. It tells the methods apart by their arguments: `ops` is a write, `fields` a schema, anything
 * else a query. It is turned into source text, so it uses nothing from outside itself.
 */
const hyperAppDbMock: HyperAppMock = (input, state, method) => {
  const L = { bytes: 104857600, tables: 20, fields: 60, rowBytes: 65536, page: 500, ops: 1000, inValues: 500, groups: 500, replyBytes: 8388608 };
  const TYPES = ['text', 'number', 'date', 'boolean', 'list'];
  const BUILT_IN: Record<string, string> = { id: 'text', createdAt: 'number', updatedAt: 'number' };
  const NAME = /^[\p{L}_$][\p{L}\p{N}_$]{0,39}$/u;
  const FORBIDDEN = ['__proto__', 'constructor', 'prototype', 'hasOwnProperty', 'toString', 'valueOf'];
  const DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
  const NUMBER = /^\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?\s*$/;
  const PERIOD: Record<string, number> = { day: 10, month: 7, year: 4 };
  const fail = (code: string): never => { throw { refusal: code }; };
  const has = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key);
  const isPlain = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value);
  const fold = (text: string) => text.replace(/[A-Z]/g, letter => letter.toLowerCase());
  const utf8 = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
  const round = (value: number) => Number(value.toPrecision(15));
  const checkName = (name: unknown) => (typeof name !== 'string' || !NAME.test(name) || FORBIDDEN.includes(name) ? fail('badName') : name as string);
  const store = (type: string, value: unknown): unknown => {
    if (value === undefined) return undefined;
    if (value === null) return null;
    if (type === 'text') {
      if (typeof value === 'string') return value;
      if (typeof value === 'number' && Number.isFinite(value)) return String(value);
      if (typeof value === 'boolean') return String(value);
      return fail('badValue');
    }
    if (type === 'number') {
      if (typeof value === 'number') return Number.isFinite(value) ? value : fail('badValue');
      if (typeof value === 'string') return value.trim() === '' ? null : NUMBER.test(value) && Number.isFinite(Number(value)) ? Number(value) : fail('badValue');
      return fail('badValue');
    }
    if (type === 'boolean') {
      if (typeof value === 'boolean') return value ? 1 : 0;
      if (value === 0 || value === 1) return value;
      // A sheet writes TRUE and FALSE, and an empty cell for no value.
      if (typeof value === 'string') {
        const word = value.trim().toLowerCase();
        if (word === '') return null;
        if (word === 'true' || word === 'false') return word === 'true' ? 1 : 0;
      }
      return fail('badValue');
    }
    if (type === 'date') {
      if (typeof value === 'number') return Number.isFinite(value) && Math.abs(value) <= 8.64e15 ? new Date(value).toISOString() : fail('badValue');
      if (typeof value !== 'string') return fail('badValue');
      if (value.trim() === '') return null;
      const match = DATE.exec(value);
      if (!match) return fail('badValue');
      const [, year, month, day, hour, minute, second] = match.map(Number);
      const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
      const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
      if (month < 1 || month > 12 || day < 1 || day > days || (hour || 0) > 23 || (minute || 0) > 59 || (second || 0) > 59) fail('badValue');
      return value;
    }
    // A sheet writes a list as JSON text, and an empty cell for no value.
    let list = value;
    if (typeof value === 'string') {
      if (value.trim() === '') return null;
      try { list = JSON.parse(value); } catch { return fail('badValue'); }
    }
    if (!Array.isArray(list)) return fail('badValue');
    for (const item of list) if (!(typeof item === 'string' || (typeof item === 'number' && Number.isFinite(item)))) fail('badValue');
    return JSON.stringify(list);
  };
  const load = (type: string, value: unknown) => {
    if (value === null || value === undefined) return null;
    if (type === 'boolean') return value === 1;
    if (type === 'list') { try { return JSON.parse(String(value)); } catch { return []; } }
    return value;
  };
  const infer = (value: unknown) => {
    if (value === null || value === undefined) return undefined;
    if (typeof value === 'string') return 'text';
    if (typeof value === 'number') return 'number';
    if (typeof value === 'boolean') return 'boolean';
    if (Array.isArray(value)) return 'list';
    return fail('badValue');
  };
  // SQLite's order: NULL first, then numbers, then text (byte order, or ASCII case folded for NOCASE).
  const compare = (a: unknown, b: unknown, nocase: boolean) => {
    if (a === null || a === undefined) return b === null || b === undefined ? 0 : -1;
    if (b === null || b === undefined) return 1;
    if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : a > b ? 1 : 0;
    if (typeof a === 'number') return -1;
    if (typeof b === 'number') return 1;
    const x = nocase ? fold(String(a)) : String(a), y = nocase ? fold(String(b)) : String(b);
    return x < y ? -1 : x > y ? 1 : 0;
  };

  const db: { tables: Record<string, { fields: Record<string, string>; rows: Record<string, any>[] }> } = state.db ??= { tables: Object.create(null) };
  const args = JSON.parse(JSON.stringify(input ?? {}));
  if (!isPlain(args)) return { error: 'badRequest' };
  const kind = method === 'db.write' ? 'write' : method === 'db.schema' ? 'schema' : 'query';
  const allowed = kind === 'write' ? ['table', 'ops'] : kind === 'schema' ? ['table', 'fields'] : ['table', 'where', 'search', 'orderBy', 'limit', 'offset', 'totals'];
  if (Object.keys(args).some(key => !allowed.includes(key))) return { error: 'badRequest' };

  const rowOf = (table: { fields: Record<string, string> }, raw: Record<string, any>) => {
    const row: Record<string, unknown> = { id: raw.id, createdAt: raw.createdAt, updatedAt: raw.updatedAt };
    for (const name of Object.keys(table.fields)) row[name] = load(table.fields[name], raw[name]);
    return row;
  };
  const fieldOf = (table: { fields: Record<string, string> }, name: unknown) => {
    if (typeof name !== 'string') return fail('badQuery');
    if (has(BUILT_IN, name)) return { name, type: BUILT_IN[name] };
    return has(table.fields, name) ? { name, type: table.fields[name] } : fail('unknownField');
  };
  const ensureTable = (tables: typeof db.tables, name: string) => {
    if (has(tables, name)) return { table: tables[name], created: false };
    if (Object.keys(tables).length >= L.tables) fail('tooManyTables');
    tables[name] = { fields: {}, rows: [] };
    return { table: tables[name], created: true };
  };
  const ensureField = (table: { fields: Record<string, string> }, name: string, type: string) => {
    if (has(table.fields, name)) return table.fields[name];
    if (Object.keys(table.fields).length >= L.fields) fail('tooManyFields');
    table.fields[name] = type;
    return type;
  };
  const fieldsCopy = (fields: Record<string, string>) => Object.assign({}, fields);
  // Writes work on a copy that replaces the database only when everything succeeded (a transaction).
  const transaction = <T>(work: (tables: typeof db.tables) => T): T => {
    const copy: typeof db.tables = Object.create(null);
    for (const name of Object.keys(db.tables)) copy[name] = { fields: fieldsCopy(db.tables[name].fields), rows: db.tables[name].rows.map(row => Object.assign({}, row)) };
    const result = work(copy);
    let bytes = 0;
    for (const name of Object.keys(copy)) for (const row of copy[name].rows) bytes += utf8(row);
    if (bytes > L.bytes) fail('dbFull');
    db.tables = copy;
    return result;
  };

  const matcher = (table: { fields: Record<string, string> }, where: unknown, search: unknown) => {
    const tests: ((row: Record<string, any>) => boolean)[] = [];
    if (where !== undefined && where !== null) {
      if (!isPlain(where)) fail('badQuery');
      const entries = Object.entries(where);
      if (entries.length > 20) fail('dbQueryTooLarge');
      for (const [name, condition] of entries) {
        const field = fieldOf(table, name);
        const value = (operand: unknown) => {
          const stored = store(field.type, operand);
          return stored === undefined || stored === null ? fail('badQuery') : stored;
        };
        if (!isPlain(condition)) {
          if (field.type === 'list') fail('badQuery');
          if (condition === null) { tests.push(row => row[name] === null || row[name] === undefined); continue; }
          const wanted = value(condition);
          tests.push(row => row[name] === wanted);
          continue;
        }
        const keys = Object.keys(condition);
        if (!keys.length || keys.some(key => !['gt', 'gte', 'lt', 'lte', 'contains', 'in', 'not'].includes(key))) fail('badQuery');
        for (const key of keys) {
          const operand = condition[key];
          if (field.type === 'list' && key !== 'contains') fail('badQuery');
          if (key === 'contains') {
            if (field.type === 'list') {
              if (!(typeof operand === 'string' || (typeof operand === 'number' && Number.isFinite(operand)))) fail('badQuery');
              tests.push(row => typeof row[name] === 'string' && (JSON.parse(row[name]) as unknown[]).some(item => item === operand));
            } else if (field.type === 'text' || field.type === 'date') {
              if (typeof operand !== 'string' && typeof operand !== 'number') fail('badQuery');
              const needle = fold(String(operand));
              tests.push(row => typeof row[name] === 'string' && fold(row[name]).includes(needle));
            } else fail('badQuery');
          } else if (key === 'in') {
            if (!Array.isArray(operand)) fail('badQuery');
            const values = (operand as unknown[]).filter(item => item !== null && item !== undefined);
            if (values.length > L.inValues) fail('dbQueryTooLarge');
            const set = values.map(value);
            tests.push(row => set.includes(row[name]));
          } else if (key === 'not') {
            if (operand === null) { tests.push(row => row[name] !== null && row[name] !== undefined); continue; }
            const other = value(operand);
            tests.push(row => row[name] !== other);
          } else {
            const bound = value(operand), sign = { gt: [1], gte: [0, 1], lt: [-1], lte: [-1, 0] }[key as 'gt'];
            tests.push(row => row[name] !== null && row[name] !== undefined && sign.includes(compare(row[name], bound, false)));
          }
        }
      }
    }
    if (search !== undefined && search !== null && search !== '') {
      if (typeof search !== 'string' || search.length > 200) fail('badQuery');
      const needle = fold(String(search).trim());
      if (needle) {
        const searched = Object.keys(table.fields).filter(name => table.fields[name] !== 'number' && table.fields[name] !== 'boolean');
        tests.push(row => searched.some(name => {
          const value = row[name];
          if (typeof value !== 'string') return false;
          if (table.fields[name] !== 'list') return fold(value).includes(needle);
          return (JSON.parse(value) as unknown[]).some(item => fold(String(item)).includes(needle));
        }));
      }
    }
    return (row: Record<string, any>) => tests.every(test => test(row));
  };
  const sorter = (table: { fields: Record<string, string> }, orderBy: unknown) => {
    const list = orderBy === undefined || orderBy === null ? [] : Array.isArray(orderBy) ? orderBy : [orderBy];
    if (list.length > 5) fail('badQuery');
    const terms = list.map(item => {
      if (typeof item !== 'string') return fail('badQuery');
      const descending = item.startsWith('-'), field = fieldOf(table, descending ? item.slice(1) : item);
      if (field.type === 'list') fail('badQuery');
      return { name: field.name, nocase: field.type === 'text', sign: descending ? -1 : 1 };
    });
    const newest = list.find(item => item === 'createdAt' || item === '-createdAt') === '-createdAt';
    terms.push({ name: 'createdAt', nocase: false, sign: 1 }, { name: '#seq', nocase: false, sign: newest ? -1 : 1 });
    return (a: Record<string, any>, b: Record<string, any>) => {
      for (const term of terms) { const order = compare(a[term.name], b[term.name], term.nocase) * term.sign; if (order) return order; }
      return 0;
    };
  };
  const count = (value: unknown, fallback: number, max: number, tooLarge: boolean) => {
    if (value === undefined || value === null) return fallback;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return fail('badQuery');
    return value > max ? fail(tooLarge ? 'dbQueryTooLarge' : 'badQuery') : value;
  };
  // SQLite sums REAL values with Kahan-Babuska-Neumaier compensation.
  const sumOf = (values: unknown[]) => {
    let sum = 0, carry = 0;
    for (const value of values) {
      if (typeof value !== 'number') continue;
      const next = sum + value;
      carry += Math.abs(sum) > Math.abs(value) ? (sum - next) + value : (value - next) + sum;
      sum = next;
    }
    return round(sum + carry);
  };

  try {
    if (kind === 'schema') {
      const name = checkName(args.table);
      if (!isPlain(args.fields)) fail('badType');
      const wanted: [string, string][] = [];
      for (const [field, type] of Object.entries(args.fields)) {
        if (has(BUILT_IN, field)) continue;
        checkName(field);
        if (typeof type !== 'string' || !TYPES.includes(type)) fail('badType');
        wanted.push([field, type as string]);
      }
      if (wanted.length > L.fields) fail('tooManyFields');
      const current = has(db.tables, name) ? db.tables[name] : undefined;
      if (current && wanted.every(([field]) => has(current.fields, field))) return { table: name, fields: fieldsCopy(current.fields), created: false };
      return transaction(tables => {
        const { table, created } = ensureTable(tables, name);
        for (const [field, type] of wanted) ensureField(table, field, type);
        return { table: name, fields: fieldsCopy(table.fields), created };
      });
    }
    if (kind === 'query') {
      const name = checkName(args.table);
      const totals = args.totals;
      if (totals !== undefined && !isPlain(totals)) fail('badQuery');
      const limit = count(args.limit, L.page, L.page, true);
      const offset = count(args.offset, 0, 1e9, false);
      const table = has(db.tables, name) ? db.tables[name] : undefined;
      if (!table) {
        if (!totals) return { rows: [], total: 0 };
        const sum = (totals as { sum?: unknown }).sum;
        return { count: 0, sums: Object.fromEntries((Array.isArray(sum) ? sum : []).filter(item => typeof item === 'string').map(item => [item, 0])), groups: [], more: false };
      }
      const matches = table.rows.filter(matcher(table, args.where, args.search));
      if (totals) {
        if (Object.keys(totals).some(key => !['groupBy', 'period', 'sum'].includes(key))) fail('badQuery');
        const sumList = totals.sum === undefined ? [] : Array.isArray(totals.sum) ? totals.sum : fail('badQuery');
        if (sumList.length > 10) fail('badQuery');
        const sums = sumList.map((item: unknown) => { const field = fieldOf(table, item); return field.type === 'number' ? field.name : fail('badQuery'); });
        const sumsOf = (rows: Record<string, any>[]) => Object.fromEntries(sums.map((field: string) => [field, sumOf(rows.map(row => row[field]))]));
        const result = { count: matches.length, sums: sumsOf(matches), groups: [] as { key: unknown; count: number; sums: Record<string, number> }[], more: false };
        if (totals.groupBy === undefined || totals.groupBy === null) {
          if (totals.period !== undefined) fail('badQuery');
          return result;
        }
        const group = fieldOf(table, totals.groupBy);
        if (group.type === 'list') fail('badQuery');
        let size = 0;
        if (totals.period !== undefined) {
          if (group.type !== 'date' || typeof totals.period !== 'string' || !has(PERIOD, totals.period)) fail('badQuery');
          size = PERIOD[totals.period];
        }
        const buckets = new Map<unknown, Record<string, any>[]>();
        for (const row of matches) {
          const raw = row[group.name];
          const key = raw === undefined ? null : size && typeof raw === 'string' ? raw.slice(0, size) : raw;
          if (!buckets.has(key)) buckets.set(key, []);
          buckets.get(key)!.push(row);
        }
        const keys = [...buckets.keys()].sort((a, b) => compare(a, b, false));
        result.more = keys.length > L.groups;
        result.groups = keys.slice(0, L.groups).map(key => ({ key: load(group.type, key), count: buckets.get(key)!.length, sums: sumsOf(buckets.get(key)!) }));
        return result;
      }
      const sorted = matches.slice().sort(sorter(table, args.orderBy));
      const rows = sorted.slice(offset, offset + limit).map(row => rowOf(table, row));
      if (utf8(rows) > L.replyBytes) fail('dbQueryTooLarge');
      return { rows, total: matches.length };
    }
    const name = checkName(args.table);
    if (!Array.isArray(args.ops)) fail('badQuery');
    if (args.ops.length > L.ops) fail('dbQueryTooLarge');
    if (!args.ops.length) return { ids: [], changed: 0 };
    const now = Date.now();
    return transaction(tables => {
      const { table } = ensureTable(tables, name);
      const ids: string[] = [];
      let changed = 0;
      const values = (row: Record<string, unknown>) => {
        const set: [string, unknown][] = [];
        for (const [key, value] of Object.entries(row)) {
          if (has(BUILT_IN, key)) continue;
          checkName(key);
          let type = has(table.fields, key) ? table.fields[key] : undefined;
          if (!type) {
            const inferred = infer(value);
            if (!inferred) continue;
            type = ensureField(table, key, inferred);
          }
          const stored = store(type, value);
          if (stored !== undefined) set.push([key, stored]);
        }
        return set;
      };
      const measure = (raw: Record<string, any>) => { if (utf8(rowOf(table, raw)) > L.rowBytes) fail('rowTooLarge'); };
      for (const op of args.ops as unknown[]) {
        if (!isPlain(op)) fail('badQuery');
        const record = op as Record<string, any>;
        if (record.op === 'add') {
          const row = record.row;
          if (!isPlain(row)) fail('badValue');
          const given = row.id;
          let id: string;
          if (given === undefined || given === null) id = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `id-${now.toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
          else if (typeof given === 'string' && given.length >= 1 && given.length <= 100) id = given;
          else if (typeof given === 'number' && Number.isFinite(given)) id = String(given);
          else return fail('badValue');
          const created = typeof row.createdAt === 'number' && Number.isFinite(row.createdAt) && Math.abs(row.createdAt) <= 8.64e15 ? Math.round(row.createdAt) : now;
          const set = values(row);
          const raw: Record<string, any> = { id, createdAt: created, updatedAt: now };
          for (const [key, value] of set) raw[key] = value;
          measure(raw);
          if (table.rows.some(item => item.id === id)) fail('duplicateId');
          raw['#seq'] = table.rows.reduce((max, item) => Math.max(max, item['#seq']), 0) + 1;
          table.rows.push(raw);
          ids.push(id); changed++;
        } else if (record.op === 'update') {
          if (typeof record.id !== 'string' && typeof record.id !== 'number') fail('badQuery');
          if (!isPlain(record.set)) fail('badValue');
          const set = values(record.set);
          const target = table.rows.find(item => item.id === String(record.id));
          if (!target) continue;
          const raw = Object.assign({}, target, { updatedAt: now });
          for (const [key, value] of set) raw[key] = value;
          measure(raw);
          Object.assign(target, raw);
          changed++;
        } else if (record.op === 'remove') {
          if (typeof record.id !== 'string' && typeof record.id !== 'number') fail('badQuery');
          const before = table.rows.length;
          table.rows = table.rows.filter(item => item.id !== String(record.id));
          changed += before - table.rows.length;
        } else if (record.op === 'clear') {
          changed += table.rows.length;
          table.rows = [];
        } else fail('badQuery');
      }
      return { ids, changed };
    });
  } catch (error) {
    const code = (error as { refusal?: unknown } | null)?.refusal;
    return { error: typeof code === 'string' ? code : 'failed' };
  }
};

const anything = z.unknown().optional();
const FIELD_TYPES = "'text'|'number'|'date'|'boolean'|'list'";

/**
 * The database capability (docs/HYPER_CAPABILITIES.md): one SQLite database per app, on this computer.
 * Silent (the app's own data). Draft writes go to a copy made real by Save app; preview writes are thrown away.
 * Arguments are loosely typed on purpose: the worker checks them and answers precise codes, as the mock does.
 */
export const hyperAppDatabase = hyperAppContract({
  id: 'database',
  // One worker thread runs every request in turn: a call waits here (where cancelling or a time limit drops it)
  // rather than in the worker's queue, where it would still run.
  concurrency: 1,
  methods: {
    /** `{table, fields:{name: type}}` -> `{table, fields, created}`: creates what is missing, changes nothing else. */
    'db.schema': { args: z.strictObject({ table: anything, fields: anything }) },
    /** `{table, where?, search?, orderBy?, limit?, offset?}` -> `{rows, total}`; with `totals` -> `{count, sums, groups, more}`. */
    'db.query': { args: z.strictObject({ table: anything, where: anything, search: anything, orderBy: anything, limit: anything, offset: anything, totals: anything }) },
    /** `{table, ops:[{op:'add', row} | {op:'update', id, set} | {op:'remove', id} | {op:'clear'}]}` -> `{ids, changed}`, all or nothing. */
    'db.write': { args: z.strictObject({ table: anything, ops: anything }), jsonBytes: 16 * 1024 * 1024 },
  },
  manifest: [
    {
      name: 'useTable',
      signature: `useTable<T>(name, {fields:{[field]:${FIELD_TYPES}}, search?, where?, orderBy?:'field'|'-field'|string[], limit?:500, offset?, seed?}) -> {rows:(T & {id, createdAt, updatedAt})[], total, ready, add(row):Promise<id|null>, addMany(rows):Promise<ids|null>, update(id, patch|(row)=>patch):Promise<boolean>, remove(id):Promise<boolean>, clear():Promise<boolean>, find({where?, search?, orderBy?, limit?, offset?}):Promise<{rows, total}>}`,
    },
    {
      name: 'useTotals',
      signature: "useTotals(name, {where?, search?, groupBy?, period?:'day'|'month'|'year', sum?:string[]}) -> {count, sums:{[field]:number}, groups:{key, count, sums}[], more, ready}",
    },
  ],
  prompt: [
    "Database: `useTable(name, {fields})` keeps records in this app's own database on this computer. Use it for anything that grows: records, entries, contacts, inventory, logs. Keep useCollection for a short list and useStored for settings.",
    "- Names: a table or field name is a letter followed by letters, digits or _ (at most 40). Every row also has `id`, `createdAt` and `updatedAt` (ms): never declare them.",
    `- fields: {name: ${FIELD_TYPES}}. date is 'YYYY-MM-DD' (or a full ISO time); list is an array of text or numbers; nested objects are refused, so a list of records (such as invoice lines) goes in its own table with the parent's id in a field. Convert form input before writing (Number(value) for a number, checked for a boolean). Values read from a sheet fit as they are: TRUE/FALSE for a boolean, JSON text such as '["a","b"]' for a list. An empty number, date, boolean or list stores null; text keeps ''.`,
    '- Declare every field in `fields`, in every useTable call for that table. Adding fields later is safe: old rows keep their values and are empty in the new field. A field keeps the type it was created with: to change a type, add a new field. Never rename or drop a field to tidy up.',
    "- Reading: `rows` is one page of rows: your fields (null when empty) plus id, createdAt and updatedAt. `orderBy`: 'price' ascending, '-price' descending, or an array of those; text ignores case, empty values count as lowest, rows written together keep their order (newest first with '-createdAt'). Without orderBy, oldest first. Set `limit` to your page size (at most 500) and page with `offset`: `total` counts every match, so show Previous/Next when total > limit. Never load everything.",
    "- `search` finds text in text, date and list fields (ignores case). `where: {field: value}` matches exactly (null = empty), or use {gt, gte, lt, lte, contains, in:[...], not}; a list field takes only {contains: item}. Every key in `where` must match (for either-or, run two queries). Keep search text and filters in state and pass them in: the table filters, not the browser.",
    "- Writing: `add(row)` resolves the new id, `addMany(rows)` the ids (any number, in batches of up to 1,000 rows or 15 MB, each saved all or nothing; when a batch is refused the rest stop and it resolves the ids saved so far, or null), `update(id, patch)` changes only the given fields (patch may be `row => patch`), `remove(id)` offers Undo, `clear()` empties the table with no undo, so ask with confirmAction first. They never throw: on failure the person already saw why, and they resolve null or false. `rows` refreshes by itself after every change, also in other windows. Changes to one table run one after another, so a loop of add, update or remove over many rows is safe; addMany is faster for many new rows.",
    "- Totals: `useTotals(name, {where?, search?, groupBy?, period?, sum?: [numberFields]})` -> {count, sums, groups:[{key, count, sums}]}. Never add up `rows` in the browser: they are one page. `sum` adds stored number fields, so keep a derived amount (value = quantity * price) as its own field and set it in the same add or update as its parts. A group's key is the field's value (null when empty); `period` ('day'|'month'|'year') groups a date field with keys 'YYYY-MM-DD', 'YYYY-MM' or 'YYYY'. Groups are ordered by key, at most 500 (`more` says there were more). Before the table exists every total is 0.",
    '- Pass `seed` next to `fields`: its rows are added only when the table is created, never again. `find(query)` reads another page or filter without rendering it, for example to export every row page by page.',
    '- Export and import: export the columns the person needs, usually without id, createdAt and updatedAt. To import rows back, leave those three out and addMany them, or update(id, patch) the rows whose id still exists: add with an id that already exists is refused.',
    '- Limits: 100 MB per app, 20 tables, 60 fields per table, 64 KB per row. Keep files out of rows.',
  ].join('\n'),
  aliases: {
    useDatabase: 'useTable', useDb: 'useTable', useSqlite: 'useTable', useSQL: 'useTable', useQuery: 'useTable', useRows: 'useTable', useTableData: 'useTable',
    useAggregate: 'useTotals', useSummary: 'useTotals', useSum: 'useTotals', useStats: 'useTotals', useGroupBy: 'useTotals',
  },
  packageHints: [[
    /^(?:sql\.js|better-sqlite3|sqlite3?|dexie|idb|idb-keyval|localforage|pouchdb(?:-browser)?|lowdb|@electric-sql\/pglite|alasql|wa-sqlite|@sqlite\.org\/sqlite-wasm)$/,
    "Use useTable(name, {fields}) from 'hyper': every app has its own database.",
  ]],
  keys: { useTable: 'db:', useTotals: 'db:' },
  mock: { 'db.schema': hyperAppDbMock, 'db.query': hyperAppDbMock, 'db.write': hyperAppDbMock },
});
