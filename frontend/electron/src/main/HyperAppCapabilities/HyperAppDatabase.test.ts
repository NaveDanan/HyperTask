import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HyperAppCapabilityEvent, HyperAppPanel } from '@shared/HyperAppCapabilities/HyperAppCapability';
import { HYPER_APP_DB_LIMITS, hyperAppDatabase } from '@shared/HyperAppCapabilities/HyperAppDatabaseContract';
import { hyperAppMockScript } from '@shared/HyperAppCapabilities/HyperAppCapabilityIndex';
import { hyperAppDatabaseMain } from './HyperAppDatabase';
import { HyperAppDatabaseEngine, HyperDbError, hyperDbStore, type HyperDbTarget } from './HyperAppDatabaseWorker';
import { createHyperAppHost, type HyperAppIdentity, type HyperAppSender } from './HyperAppHost';
import type { HyperAppCall, HyperAppHooked, HyperAppServices } from './HyperAppMain';

const NOW = Date.UTC(2026, 11, 24, 9, 0, 0);
let dir: string;
beforeEach(async () => { dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'hyper-app-db-')); });
const engines: HyperAppDatabaseEngine[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const engine of engines.splice(0)) engine.closeAll();
  await fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
});

/** The engine in this thread, answering like the host does: a value or `{error}`. */
function engineOf(limits = HYPER_APP_DB_LIMITS) {
  const engine = new HyperAppDatabaseEngine({ ...limits });
  engines.push(engine);
  const target: HyperDbTarget = { mode: 'saved', saved: path.join(dir, 'app', 'data.db'), draft: path.join(dir, 'draft', 'data.db') };
  const run = (method: string, args: any): unknown => {
    try {
      if (method === 'db.schema') return engine.schema(target, args);
      if (method === 'db.write') return engine.write(target, args);
      return engine.query(target, args);
    } catch (error) {
      if (error instanceof HyperDbError) return { error: error.code };
      throw error;
    }
  };
  return { engine, target, run };
}
/** The checkers' stand-in, exactly as the checker page runs it: from source text. */
function mockOf() {
  const mock = new Function(`${hyperAppMockScript()}return hyperMock;`)() as (method: string, args: unknown) => unknown;
  return (method: string, args: unknown) => mock(method, args);
}
function both() {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  const real = engineOf(), mock = mockOf();
  const same = (method: string, args: any) => {
    const expected = real.run(method, args), actual = mock(method, args);
    expect({ method, args, result: actual }).toEqual({ method, args, result: expected });
    return expected as any;
  };
  return { real, mock, same };
}

describe('the checker stand-in answers like the real database', () => {
  it('follows a scripted session: schema growth, coercion, filters, sorting, totals and every refusal', () => {
    const { real, same } = both();
    same('db.schema', { table: 'expenses', fields: { title: 'text', amount: 'number', day: 'date', paid: 'boolean', tags: 'list', id: 'text' } });
    same('db.schema', { table: 'expenses', fields: { title: 'text' } });
    same('db.schema', { table: 'expenses', fields: { title: 'number', vendor: 'text' } });
    for (const [table, fields] of [['1bad', {}], ['ok', { 'bad-name': 'text' }], ['ok', { x: 'money' }], ['__proto__', {}], ['ok', []], ['ok', { constructor: 'text' }]] as const) {
      same('db.schema', { table, fields });
    }
    const rows = [
      { id: 'a', createdAt: 1000, title: 'Taxi to airport', amount: '12.50', day: '2026-03-02', paid: true, tags: ['travel', 'work'], vendor: 'Cab Co' },
      { id: 'b', createdAt: 1000, title: 'lunch', amount: 30, day: '2026-04-01T12:30:00Z', paid: 'false', tags: ['food'] },
      { id: 'c', createdAt: 900, title: 'Laptop', amount: 1299.99, day: '2026-04-15', paid: 1, tags: [] },
      { id: 'd', createdAt: 1100, title: 'Coffee', amount: 4.2, day: '', paid: null, tags: ['food', 3] },
      { id: 7, createdAt: 1200, title: 42, amount: -7, notes: 'added by a write', extra: null },
      { id: 'f', createdAt: 1300, title: 'BOOKS', amount: '0.1', day: 1767225600000, paid: false, tags: ['work'] },
    ];
    same('db.write', { table: 'expenses', ops: rows.map(row => ({ op: 'add', row })) });
    // a and b share createdAt: written order, reversed for newest first.
    const ties = (orderBy: string) => same('db.query', { table: 'expenses', orderBy }).rows.map((row: { id: string }) => row.id).filter((id: string) => id === 'a' || id === 'b');
    expect(ties('createdAt')).toEqual(['a', 'b']);
    expect(ties('-createdAt')).toEqual(['b', 'a']);
    // A field may be called seq: the stand-in's own order key does not clash with it.
    same('db.schema', { table: 'counters', fields: { seq: 'number' } });
    same('db.write', { table: 'counters', ops: [{ op: 'add', row: { id: 's1', seq: 44 } }, { op: 'add', row: { id: 's2', seq: 3 } }] });
    same('db.query', { table: 'counters', orderBy: '-createdAt' });
    for (const bad of [{ amount: 'twelve' }, { amount: '1e999' }, { day: '2026-02-30' }, { day: '2025-02-29' }, { day: '2026-04-31' }, { day: '2026-13-01' }, { day: '2026-02-30T25:00' }, { paid: 'yes' }, { tags: 'x' }, { tags: [{}] }, { title: { a: 1 } }, { title: ['a'] }, { meta: { a: 1 } }, { 'bad name': 1 }]) {
      expect(same('db.write', { table: 'expenses', ops: [{ op: 'add', row: { id: 'z', ...bad } }] })).toHaveProperty('error');
    }
    expect(hyperDbStore('date', '2024-02-29')).toBe('2024-02-29');
    same('db.write', { table: 'expenses', ops: [{ op: 'add', row: { id: 'a' } }] });
    same('db.write', { table: 'expenses', ops: [{ op: 'add', row: { id: 'big', title: 'x'.repeat(70_000) } }] });
    same('db.write', { table: 'expenses', ops: [{ op: 'add', row: { id: 'g', title: 'kept?' } }, { op: 'add', row: { id: 'h', amount: 'oops' } }] });
    same('db.query', { table: 'expenses', where: { id: 'g' } });
    same('db.write', { table: 'expenses', ops: [{ op: 'update', id: 'b', set: { amount: 31, paid: true, id: 'zz', createdAt: 5 } }, { op: 'update', id: 'missing', set: { amount: 1 } }, { op: 'remove', id: 'nothing' }] });
    same('db.write', { table: 'expenses', ops: [{ op: 'update', id: 'b', set: { title: 'y'.repeat(70_000) } }] });
    same('db.write', { table: 'expenses', ops: [{ op: 'nope' }] });
    same('db.write', { table: 'expenses', ops: 'x' });
    same('db.write', { table: 'expenses', ops: [] });
    same('db.write', { table: 'expenses', ops: Array.from({ length: 1001 }, () => ({ op: 'clear' })) });
    const queries: any[] = [
      {}, { orderBy: 'title' }, { orderBy: '-title' }, { orderBy: ['paid', '-amount'] }, { orderBy: 'day' }, { orderBy: '-day' }, { orderBy: 'createdAt' }, { orderBy: '-id' },
      { search: 'TAXI' }, { search: 'food' }, { search: '2026-04' }, { search: '3' }, { search: '  ' }, { search: 'zzz' }, { search: 5 }, { search: 'x'.repeat(201) },
      { where: { paid: true } }, { where: { paid: null } }, { where: { title: 'lunch' } }, { where: { title: 'LUNCH' } }, { where: { amount: '30' } }, { where: { amount: 31 } },
      { where: { amount: { gt: 10 } } }, { where: { amount: { gte: 31, lt: 2000 } } }, { where: { amount: { lte: 0 } } }, { where: { day: { gte: '2026-04-01', lt: '2026-05-01' } } },
      { where: { title: { contains: 'O' } } }, { where: { tags: { contains: 'food' } } }, { where: { tags: { contains: 3 } } }, { where: { tags: { contains: '3' } } },
      { where: { title: { in: ['lunch', 'Laptop', null] } } }, { where: { amount: { in: [] } } }, { where: { paid: { not: true } } }, { where: { paid: { not: null } } }, { where: { title: { not: 'lunch' } } },
      { where: { id: 7 } }, { where: { createdAt: { gt: 1000 } } }, { where: { notes: { contains: 'WRITE' } } }, { where: { amount: { in: Array.from({ length: 501 }, (_, i) => i) } } },
      { where: { tags: 'food' } }, { where: { tags: { in: ['food'] } } }, { where: { amount: { contains: 1 } } }, { where: { title: { between: 1 } } }, { where: { title: {} } }, { where: { nope: 1 } },
      { where: { amount: 'abc' } }, { where: { amount: '' } }, { where: { amount: { gt: null } } }, { where: [] }, { where: 'x' },
      { orderBy: 'tags' }, { orderBy: 'nope' }, { orderBy: [1] }, { orderBy: ['a', 'b', 'c', 'd', 'e', 'f'] },
      { limit: 2 }, { limit: 2, offset: 2 }, { limit: 0 }, { offset: 99 }, { limit: 500 }, { limit: 501 }, { limit: 1.5 }, { limit: -1 }, { offset: 2e9 },
      { totals: {} }, { totals: { sum: ['amount'] } }, { totals: { groupBy: 'paid', sum: ['amount'] } }, { totals: { groupBy: 'day', period: 'month', sum: ['amount'] } },
      { totals: { groupBy: 'day', period: 'year' } }, { totals: { groupBy: 'title' } }, { totals: { groupBy: 'createdAt' } }, { where: { paid: true }, totals: { sum: ['amount'] } },
      { totals: { groupBy: 'tags' } }, { totals: { groupBy: 'title', period: 'day' } }, { totals: { sum: ['title'] } }, { totals: { sum: ['nope'] } }, { totals: { period: 'day' } }, { totals: { extra: 1 } },
      { totals: { groupBy: 'day', period: 'week' } }, { totals: 'x' }, { totals: { sum: 'amount' } },
    ];
    for (const query of queries) same('db.query', { table: 'expenses', ...query });
    same('db.query', { table: 'missing' });
    same('db.query', { table: 'missing', totals: { sum: ['amount', 3] } });
    same('db.query', { table: 'bad name' });
    // Row ids are reused after the last row goes, like SQLite's rowid: order stays the same in both.
    same('db.write', { table: 'order', ops: ['x', 'y', 'z'].map(id => ({ op: 'add', row: { id, createdAt: 1 } })) });
    same('db.write', { table: 'order', ops: [{ op: 'remove', id: 'z' }, { op: 'add', row: { id: 'w', createdAt: 1 } }, { op: 'remove', id: 'x' }, { op: 'add', row: { id: 'v', createdAt: 1 } }] });
    same('db.query', { table: 'order' });
    same('db.write', { table: 'expenses', ops: [{ op: 'clear' }] });
    same('db.query', { table: 'expenses', totals: { sum: ['amount'] } });
    // 20 tables at most, 60 fields at most.
    for (let index = 0; index < 19; index++) same('db.schema', { table: `t${index}`, fields: {} });
    same('db.schema', { table: 'one_too_many', fields: {} });
    same('db.write', { table: 'one_too_many', ops: [{ op: 'add', row: { a: 1 } }] });
    same('db.schema', { table: 't0', fields: Object.fromEntries(Array.from({ length: 61 }, (_, i) => [`f${i}`, 'text'])) });
    same('db.schema', { table: 't0', fields: Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`f${i}`, 'text'])) });
    same('db.schema', { table: 't0', fields: { f60: 'text' } });
    same('db.write', { table: 't0', ops: [{ op: 'add', row: { f61: 'x' } }] });
    real.engine.closeAll();
  });

  it('takes back a table exported as a sheet: TRUE/FALSE in any case, lists as JSON text, empty cells', () => {
    const { real, same } = both();
    same('db.schema', { table: 'tasks', fields: { title: 'text', done: 'boolean', tags: 'list' } });
    const cells = [
      { done: 'TRUE', tags: '["home","work"]' }, { done: 'False', tags: '[]' }, { done: ' true ', tags: '[1,"x"]' }, { done: '', tags: '' },
      { done: 'FALSE', tags: ' ["a"] ' },
    ];
    same('db.write', { table: 'tasks', ops: cells.map((row, index) => ({ op: 'add', row: { id: `r${index}`, title: `Task ${index}`, ...row } })) });
    const rows = same('db.query', { table: 'tasks', orderBy: 'title' }).rows;
    expect(rows.map((row: any) => [row.done, row.tags])).toEqual([[true, ['home', 'work']], [false, []], [true, [1, 'x']], [null, null], [false, ['a']]]);
    same('db.write', { table: 'tasks', ops: [{ op: 'update', id: 'r3', set: { done: 'TRUE', tags: '["later"]' } }] });
    same('db.query', { table: 'tasks', where: { done: 'true' } });
    for (const bad of [{ done: 'yes' }, { done: 'TRUE!' }, { tags: 'home' }, { tags: '[{"a":1}]' }, { tags: '{"a":1}' }, { tags: '["a"' }, { tags: '[["a"]]' }, { tags: '[null]' }]) {
      expect(same('db.write', { table: 'tasks', ops: [{ op: 'add', row: { id: 'z', ...bad } }] })).toHaveProperty('error', 'badValue');
    }
    real.engine.closeAll();
  });

  it('agrees on random data and random queries', () => {
    const { real, same } = both();
    let seed = 7;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)];
    const words = ['alpha', 'Beta', 'gamma', 'DELTA', 'שלום', 'Échelle', 'tea', 'Tea', 'b', 'B'];
    same('db.schema', { table: 'items', fields: { name: 'text', price: 'number', day: 'date', done: 'boolean', tags: 'list' } });
    const ops = Array.from({ length: 400 }, (_, index) => ({ op: 'add', row: {
      id: `r${index}`, createdAt: 1000 + Math.floor(random() * 50),
      name: random() < 0.1 ? null : `${pick(words)} ${pick(words)}`,
      price: random() < 0.1 ? null : Math.round(random() * 100000) / 100,
      day: random() < 0.1 ? null : `2026-${String(1 + Math.floor(random() * 12)).padStart(2, '0')}-${String(1 + Math.floor(random() * 28)).padStart(2, '0')}`,
      done: random() < 0.1 ? null : random() < 0.5,
      tags: Array.from({ length: Math.floor(random() * 3) }, () => pick(words)),
    } }));
    same('db.write', { table: 'items', ops });
    same('db.write', { table: 'items', ops: Array.from({ length: 40 }, () => ({ op: 'remove', id: `r${Math.floor(random() * 400)}` })) });
    const fields = ['name', 'price', 'day', 'done', 'createdAt', 'id'];
    let refused = 0;
    for (let index = 0; index < 250; index++) {
      const where: Record<string, unknown> = {};
      if (random() < 0.4) where.price = pick([{ gt: Math.round(random() * 1000) }, { lte: 500 }, { not: null }, null]);
      if (random() < 0.3) where.done = pick([true, false, null, { not: true }]);
      if (random() < 0.3) where.day = pick([{ gte: '2026-06-01' }, { lt: '2026-03-15', gt: '2026-01-10' }, { contains: '-0' }]);
      if (random() < 0.2) where.tags = { contains: pick(words) };
      if (random() < 0.2) where.name = pick([{ contains: pick(words).slice(0, 2) }, { in: [`${pick(words)} ${pick(words)}`, 'alpha alpha'] }]);
      const query: Record<string, unknown> = { table: 'items', where };
      if (random() < 0.3) query.search = pick(words).slice(0, 3);
      if (random() < 0.5) query.totals = { groupBy: pick(['day', 'done', 'name', 'price']), sum: ['price'], ...(random() < 0.3 ? { period: 'month' } : {}) };
      else {
        query.orderBy = Array.from({ length: 1 + Math.floor(random() * 2) }, () => `${random() < 0.5 ? '-' : ''}${pick(fields)}`);
        query.limit = Math.floor(random() * 60);
        query.offset = Math.floor(random() * 50);
      }
      if ((same('db.query', query) as { error?: string }).error) refused++;
    }
    // Most random queries are valid, so the answers compared are mostly rows and totals.
    expect(refused).toBeLessThan(40);
    real.engine.closeAll();
  });

  it('refuses arguments the host would refuse, before looking at them', () => {
    const mock = mockOf();
    for (const [method, args] of [['db.query', { table: 'a', fields: {}, where: {} }], ['db.write', { table: 'a', ops: [], extra: 1 }], ['db.query', 'text'], ['db.query', { table: 'a', ops: [{ op: 'clear' }] }], ['db.schema', { table: 'a', ops: [] }]] as const) {
      expect(hyperAppDatabase.methods[method].args.safeParse(args).success).toBe(false);
      expect(mock(method, args)).toEqual({ error: 'badRequest' });
    }
    expect(hyperAppDatabase.methods['db.query'].args.safeParse({ table: 'a', where: { x: 1 }, limit: 5 }).success).toBe(true);
  });
});

describe('database engine', () => {
  it('refuses a database that would pass its size limit, and keeps what it had', () => {
    const { engine, target, run } = engineOf({ ...HYPER_APP_DB_LIMITS, bytes: 512 * 1024 });
    run('db.schema', { table: 'notes', fields: { body: 'text' } });
    let full: unknown;
    for (let batch = 0; batch < 40 && !full; batch++) {
      const result = run('db.write', { table: 'notes', ops: Array.from({ length: 5 }, () => ({ op: 'add', row: { body: 'x'.repeat(30_000) } })) }) as { error?: string };
      if (result.error) full = result.error;
    }
    expect(full).toBe('dbFull');
    const { total } = run('db.query', { table: 'notes', limit: 0 }) as { total: number };
    expect(total).toBeGreaterThan(0);
    expect(total % 5).toBe(0);
    expect(engine.size(target.saved)).toBeLessThanOrEqual(512 * 1024);
    engine.closeAll();
  });

  it('gives the room back when records are removed, also in a draft copy and in a file from before', () => {
    const { engine, target, run } = engineOf();
    const fill = (mode: 'saved' | 'draft') => {
      const where = { ...target, mode };
      for (let batch = 0; batch < 4; batch++) engine.write(where, { table: 'notes', ops: Array.from({ length: 250 }, () => ({ op: 'add', row: { body: 'x'.repeat(2000) } })) });
    };
    run('db.schema', { table: 'notes', fields: { body: 'text' } });
    fill('saved');
    const full = engine.size(target.saved);
    expect(full).toBeGreaterThan(2_000_000);
    run('db.write', { table: 'notes', ops: [{ op: 'clear' }] });
    expect(engine.size(target.saved)).toBeLessThan(full / 10);
    // A draft is a copy (VACUUM INTO) of the saved file: it gives room back the same way.
    fill('saved');
    engine.write({ ...target, mode: 'draft' }, { table: 'notes', ops: [{ op: 'clear' }] });
    expect(engine.size(target.draft)).toBeLessThan(full / 10);
    // A database written before this (no auto_vacuum) is converted when it is opened.
    engine.closeAll();
    const old = new DatabaseSync(target.saved);
    old.exec('PRAGMA auto_vacuum=NONE; VACUUM;');
    expect((old.prepare('PRAGMA auto_vacuum').get() as { auto_vacuum: number }).auto_vacuum).toBe(0);
    old.close();
    run('db.write', { table: 'notes', ops: [{ op: 'clear' }] });
    expect(engine.size(target.saved)).toBeLessThan(full / 10);
    engine.closeAll();
  });

  it('keeps 10,000 rows quick to page, search, sort and total', () => {
    const { engine, run } = engineOf();
    run('db.schema', { table: 'contacts', fields: { name: 'text', company: 'text', score: 'number', since: 'date' } });
    let started = performance.now();
    for (let batch = 0; batch < 10; batch++) {
      run('db.write', { table: 'contacts', ops: Array.from({ length: 1000 }, (_, index) => ({ op: 'add', row: {
        name: `Person ${batch * 1000 + index}`, company: `Company ${index % 37}`, score: index % 100, since: `2025-${String(1 + (index % 12)).padStart(2, '0')}-01`,
      } })) });
    }
    const writing = performance.now() - started;
    started = performance.now();
    const page = run('db.query', { table: 'contacts', search: 'company 3', orderBy: ['-score', 'name'], limit: 50, offset: 100 }) as { rows: unknown[]; total: number };
    const totals = run('db.query', { table: 'contacts', totals: { groupBy: 'since', period: 'month', sum: ['score'] } }) as { count: number; groups: unknown[] };
    const reading = performance.now() - started;
    expect(page.rows).toHaveLength(50);
    expect(page.total).toBe(10 * 8 * 27);
    expect(totals.count).toBe(10_000);
    expect(totals.groups).toHaveLength(12);
    expect(reading).toBeLessThan(500);
    expect(writing).toBeLessThan(10_000);
    engine.closeAll();
  });

  it('saves only what a draft had committed when a crash left a write half done', () => {
    const engine = new HyperAppDatabaseEngine({ ...HYPER_APP_DB_LIMITS });
    engines.push(engine);
    const working = path.join(dir, 'working', 'data.db'), draft = path.join(dir, 'draft', 'data.db'), saved = path.join(dir, 'app', 'data.db');
    const target: HyperDbTarget = { mode: 'saved', saved: working, draft: path.join(dir, 'unused', 'data.db') };
    engine.write(target, { table: 'notes', ops: Array.from({ length: 200 }, (_, n) => ({ op: 'add', row: { body: `kept ${n} ${'x'.repeat(500)}` } })) });
    engine.closeAll();
    // A write in progress: its pages already reached the file and its journal holds the old ones. Copying both now
    // leaves exactly what a crash leaves behind.
    const writer = new DatabaseSync(working);
    writer.exec('PRAGMA cache_size = 1; BEGIN');
    const table = (writer.prepare('SELECT id FROM hyper_tables').get() as { id: number }).id;
    const column = (writer.prepare('SELECT id FROM hyper_fields').get() as { id: number }).id;
    writer.exec(`UPDATE t${table} SET c${column} = 'half done'`);
    mkdirSync(path.dirname(draft), { recursive: true });
    copyFileSync(working, draft);
    copyFileSync(`${working}-journal`, `${draft}-journal`);
    writer.exec('ROLLBACK');
    writer.close();
    expect(engine.swap(draft, saved)).toBe(true);
    const { rows, total } = engine.query({ mode: 'saved', saved, draft }, { table: 'notes', search: 'half done' }) as { rows: unknown[]; total: number };
    expect(total).toBe(0);
    expect(rows).toEqual([]);
    expect((engine.query({ mode: 'saved', saved, draft }, { table: 'notes', limit: 0 }) as { total: number }).total).toBe(200);
  });

  it('works in app folders whose paths pass 260 characters', () => {
    const engine = new HyperAppDatabaseEngine({ ...HYPER_APP_DB_LIMITS });
    engines.push(engine);
    const deep = path.join(dir, 'a'.repeat(100), 'b'.repeat(100));
    const target: HyperDbTarget = { mode: 'saved', saved: path.join(deep, 'saved', 'data.db'), draft: path.join(deep, 'draft', 'data.db') };
    const preview = { ...target, mode: 'preview' as const, preview: path.join(deep, 'draft', `preview-${'c'.repeat(36)}.db`) };
    expect(preview.preview.length).toBeGreaterThan(260);
    engine.write(target, { table: 'notes', ops: [{ op: 'add', row: { body: 'saved' } }] });
    engine.write(preview, { table: 'notes', ops: [{ op: 'add', row: { body: 'preview' } }] });
    expect(engine.query(preview, { table: 'notes' })).toMatchObject({ total: 2 });
    expect(engine.query(target, { table: 'notes' })).toMatchObject({ total: 1 });
  });
});

class FakeSender extends EventEmitter implements HyperAppSender {
  events: HyperAppCapabilityEvent[] = [];
  constructor(readonly id: number) { super(); }
  send(_channel: string, payload: unknown) { this.events.push(payload as HyperAppCapabilityEvent); }
  isDestroyed() { return false; }
  changes() { return this.events.filter(event => event.type === 'event' && event.event === 'db.changed').map(event => (event as { data: unknown }).data); }
}

describe('the main module', () => {
  it('deletes the data for good even when Save app runs at the same moment', async () => {
    const main = hyperAppDatabaseMain.create({ supportDirectory: dir } as HyperAppServices);
    const app = { dir: path.join(dir, 'app'), draft: path.join(dir, 'draft'), emit: () => {} } as unknown as HyperAppHooked;
    const run = (mode: string, args: unknown) => main.handlers['db.write'].run(args as never, {
      ...app, mode, sessionId: 's1', signal: new AbortController().signal, emit: () => {},
    } as unknown as HyperAppCall, undefined);
    try {
      await run('saved', { table: 'notes', ops: [{ op: 'add', row: { body: 'saved' } }] });
      await run('draft', { table: 'notes', ops: [{ op: 'add', row: { body: 'draft' } }] });
      await main.act!(app, 'data', 'delete');
      // Delete data is confirmed in the access panel while the editing window clicks Save app.
      await Promise.all([main.act!(app, 'data', 'confirm'), main.commit!(app)]);
      expect(existsSync(path.join(app.dir, 'data.db'))).toBe(false);
      expect(existsSync(path.join(app.draft, 'data.db'))).toBe(false);
    } finally { main.stop?.(); }
  });
});

describe('through the capability host', () => {
  const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);
  const who: HyperAppIdentity = { authType: 1, userId: '7', workspaceId: 'w1' };
  const appId = randomUUID();
  let host: ReturnType<typeof createHyperAppHost>;
  let sender: FakeSender;
  const start = () => createHyperAppHost({
    modules: [hyperAppDatabaseMain], services: { supportDirectory: dir } as HyperAppServices, trusted: { isTrustedSender: () => true },
    identity: async () => who, graceMs: 60, log: () => {},
  });
  beforeEach(async () => { host = start(); await host.start(); sender = new FakeSender(1); });
  afterEach(async () => { await host.stop(); });

  const op = (raw: unknown) => host.handle({ sender }, raw) as Promise<any>;
  const open = async () => (await op({ op: 'open', appId, name: 'Records', workspaceId: 'w1', locale: 'en-US' })).value.session as string;
  const call = async (session: string, method: string, args: unknown, mode = 'saved') => {
    const reply = await op({ op: 'call', session, id: randomUUID(), mode, method, args, blobs: [] });
    return reply.ok ? reply.value : { error: reply.error };
  };
  const rows = async (session: string, mode = 'saved') => (await call(session, 'db.query', { table: 'clients', orderBy: 'name' }, mode)).rows.map((row: { name: string }) => row.name);
  const appDir = () => path.join(dir, 'hyper_apps', hash([1, '7']), hash('w1'), appId);
  const lifecycle = (name: 'commit' | 'discard' | 'forget' | 'panel') => op({ op: name, appId, workspaceId: 'w1' });

  it('keeps saved records across a restart and grows the schema without losing rows', async () => {
    let session = await open();
    expect(await call(session, 'db.schema', { table: 'clients', fields: { name: 'text' } })).toMatchObject({ created: true });
    await call(session, 'db.write', { table: 'clients', ops: [{ op: 'add', row: { name: 'Acme' } }, { op: 'add', row: { name: 'Globex' } }] });
    expect(sender.changes()).toEqual([{ table: 'clients' }]);
    await host.stop();
    host = start();
    await host.start();
    session = await open();
    expect(await call(session, 'db.schema', { table: 'clients', fields: { name: 'text', city: 'text' } })).toEqual({ table: 'clients', fields: { name: 'text', city: 'text' }, created: false });
    expect(await rows(session)).toEqual(['Acme', 'Globex']);
    expect((await call(session, 'db.query', { table: 'clients' })).rows[0].city).toBeNull();
    expect(await call(session, 'db.query', { table: 'clients', limit: 501 })).toEqual({ error: 'dbQueryTooLarge' });
    expect(await call(session, 'db.query', { table: 'clients', sql: 'DROP TABLE x' })).toEqual({ error: 'badRequest' });
  });

  it('keeps draft changes apart until Save app, and drops them on Cancel', async () => {
    const session = await open();
    await call(session, 'db.write', { table: 'clients', ops: [{ op: 'add', row: { name: 'Saved' } }] });
    expect(await call(session, 'db.query', { table: 'clients' }, 'draft')).toMatchObject({ total: 1 });
    expect(existsSync(path.join(appDir(), 'data.db'))).toBe(true);
    await call(session, 'db.write', { table: 'clients', ops: [{ op: 'add', row: { name: 'Draft' } }] }, 'draft');
    expect(sender.events).toContainEqual({ type: 'dirty', appId, value: true });
    expect(await rows(session, 'draft')).toEqual(['Draft', 'Saved']);
    expect(await rows(session)).toEqual(['Saved']);
    // The window stays open across Cancel and Save app, so each one tells it to read its tables again.
    await lifecycle('discard');
    expect(sender.changes().at(-1)).toEqual({ table: null });
    expect(await rows(session, 'draft')).toEqual(['Saved']);
    await lifecycle('discard');
    expect(sender.changes().filter(change => (change as { table: unknown }).table === null)).toHaveLength(1);
    await call(session, 'db.write', { table: 'clients', ops: [{ op: 'add', row: { name: 'Kept' } }] }, 'draft');
    expect(await lifecycle('commit')).toEqual({ ok: true, value: true });
    expect(sender.changes().at(-1)).toEqual({ table: null });
    expect(await rows(session)).toEqual(['Kept', 'Saved']);
    expect(sender.events.filter(event => event.type === 'dirty').at(-1)).toEqual({ type: 'dirty', appId, value: false });
  });

  it('refuses saved changes from another window while the app is being edited, so Save app loses nothing', async () => {
    const editing = await open(), other = await open();
    await call(other, 'db.write', { table: 'clients', ops: [{ op: 'add', row: { name: 'Before' } }] });
    await call(editing, 'db.write', { table: 'clients', ops: [{ op: 'add', row: { name: 'Draft' } }] }, 'draft');
    expect(await call(other, 'db.write', { table: 'clients', ops: [{ op: 'add', row: { name: 'Meanwhile' } }] })).toEqual({ error: 'appEditing' });
    expect(await rows(other)).toEqual(['Before']);
    // A new table could not get its seed, so it waits too; declaring an existing one still works.
    expect(await call(other, 'db.schema', { table: 'visits', fields: { day: 'date' } })).toEqual({ error: 'appEditing' });
    expect(await call(other, 'db.schema', { table: 'clients', fields: { name: 'text' } })).toMatchObject({ created: false });
    expect(await lifecycle('commit')).toEqual({ ok: true, value: true });
    expect(await rows(other)).toEqual(['Before', 'Draft']);
    await call(other, 'db.write', { table: 'clients', ops: [{ op: 'add', row: { name: 'After' } }] });
    expect(await rows(other)).toEqual(['After', 'Before', 'Draft']);
  });

  it('gives a preview a throwaway copy that never reaches the draft or the saved app', async () => {
    const session = await open();
    await call(session, 'db.write', { table: 'clients', ops: [{ op: 'add', row: { name: 'Saved' } }] });
    await call(session, 'db.write', { table: 'clients', ops: [{ op: 'add', row: { name: 'Draft' } }] }, 'draft');
    expect(await rows(session, 'preview')).toEqual(['Draft', 'Saved']);
    await call(session, 'db.write', { table: 'clients', ops: [{ op: 'clear' }] }, 'preview');
    expect(await rows(session, 'preview')).toEqual([]);
    expect(await rows(session, 'draft')).toEqual(['Draft', 'Saved']);
    expect(await rows(session)).toEqual(['Saved']);
    // Another preview session starts from the draft again.
    const other = await open();
    expect(await rows(other, 'preview')).toEqual(['Draft', 'Saved']);
    await lifecycle('commit');
    expect(await rows(session)).toEqual(['Draft', 'Saved']);
  });

  it('shows the database in the access panel and deletes its data only after a confirmation', async () => {
    expect(await lifecycle('panel')).toMatchObject({ ok: true, value: { sections: [] } });
    const session = await open();
    await call(session, 'db.write', { table: 'clients', ops: [{ op: 'add', row: { name: 'A' } }, { op: 'add', row: { name: 'B' } }] });
    const panel = (await lifecycle('panel')).value as HyperAppPanel;
    expect(panel.usage).toBeGreaterThan(0);
    expect(panel.sections).toEqual([{ capability: 'database', rows: [expect.objectContaining({ id: 'data', label: { key: 'hyperApps.cap.database.summary', values: { rows: 2, tables: 1 } } })] }]);
    const act = (action: string) => op({ op: 'act', appId, workspaceId: 'w1', capability: 'database', row: 'data', action });
    expect(await act('confirm')).toEqual({ ok: false, error: 'badRequest' });
    await act('delete');
    expect(((await lifecycle('panel')).value as HyperAppPanel).sections[0].rows[0].label.key).toBe('hyperApps.cap.database.confirm');
    await act('keep');
    expect(await rows(session)).toEqual(['A', 'B']);
    await act('delete');
    await act('confirm');
    expect(await rows(session)).toEqual([]);
    expect(sender.changes().at(-1)).toEqual({ table: null });
    expect(((await lifecycle('panel')).value as HyperAppPanel).sections).toEqual([]);
  });

  it('counts the records the app shows while it is being edited, and says Delete data removes unsaved changes too', async () => {
    const session = await open();
    const panel = async () => ((await lifecycle('panel')).value as HyperAppPanel).sections[0]?.rows[0]?.label;
    const act = (action: string) => op({ op: 'act', appId, workspaceId: 'w1', capability: 'database', row: 'data', action });
    // Never saved: the records exist only in the draft, and the panel still offers to delete them.
    await call(session, 'db.write', { table: 'clients', ops: [{ op: 'add', row: { name: 'Draft 1' } }, { op: 'add', row: { name: 'Draft 2' } }] }, 'draft');
    expect(await panel()).toEqual({ key: 'hyperApps.cap.database.summaryUnsaved', values: { rows: 2, tables: 1 } });
    await lifecycle('commit');
    expect(await panel()).toEqual({ key: 'hyperApps.cap.database.summary', values: { rows: 2, tables: 1 } });
    // Saved 2, then 3 more while editing: the draft copy holds all 5 (not 2 + 5).
    await call(session, 'db.write', { table: 'clients', ops: ['A', 'B', 'C'].map(name => ({ op: 'add', row: { name } })) }, 'draft');
    expect(await panel()).toEqual({ key: 'hyperApps.cap.database.summaryUnsaved', values: { rows: 5, tables: 1 } });
    await act('delete');
    expect(await panel()).toEqual({ key: 'hyperApps.cap.database.confirmUnsaved', values: { rows: 5 } });
    await act('confirm');
    expect(await rows(session)).toEqual([]);
    expect(await rows(session, 'draft')).toEqual([]);
    expect(await panel()).toBeUndefined();
  });

  it('drops the draft copy on quit or account switch, and keeps the saved records', async () => {
    const session = await open();
    await call(session, 'db.write', { table: 'clients', ops: [{ op: 'add', row: { name: 'Saved' } }] });
    await call(session, 'db.write', { table: 'clients', ops: [{ op: 'add', row: { name: 'Draft' } }] }, 'draft');
    const draft = path.join(dir, 'hyper_apps', '.staging', hash([1, '7']), hash('w1'), appId);
    expect(existsSync(path.join(draft, 'data.db'))).toBe(true);
    await host.stop();
    expect(existsSync(draft)).toBe(false);
    host = start();
    await host.start();
    const again = await open();
    expect(await rows(again, 'draft')).toEqual(['Saved']);
  });

  it('removes the database with the app', async () => {
    const session = await open();
    await call(session, 'db.write', { table: 'clients', ops: [{ op: 'add', row: { name: 'A' } }] });
    await call(session, 'db.write', { table: 'clients', ops: [{ op: 'add', row: { name: 'B' } }] }, 'draft');
    expect(await lifecycle('forget')).toEqual({ ok: true, value: true });
    expect(existsSync(appDir())).toBe(false);
    const again = await open();
    expect(await rows(again)).toEqual([]);
  });

  it('answers precise refusals from the worker', async () => {
    const session = await open();
    expect(await call(session, 'db.schema', { table: 'x y', fields: {} })).toEqual({ error: 'badName' });
    expect(await call(session, 'db.write', { table: 'clients', ops: [{ op: 'add', row: { amount: {} } }] })).toEqual({ error: 'badValue' });
    expect(await call(session, 'db.query', { table: 'clients', where: { nope: 1 } })).toEqual({ rows: [], total: 0 });
    await call(session, 'db.schema', { table: 'clients', fields: { name: 'text' } });
    expect(await call(session, 'db.query', { table: 'clients', where: { nope: 1 } })).toEqual({ error: 'unknownField' });
  });
});
