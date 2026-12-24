// @vitest-environment happy-dom
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { hyperAppMockScript } from '@shared/HyperAppCapabilities/HyperAppCapabilityIndex';
import type { HyperTable, HyperTotals } from './HyperAppSdkDatabase';

/**
 * The SDK against the checkers' stand-in (which a parity test holds to the real database), through the same
 * `window.hyper` bridge an app frame has.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
let listeners: Map<string, Set<(data: unknown) => void>>;
let calls: { method: string; args: any }[];
beforeEach(() => {
  vi.resetModules();
  const mock = new Function(`${hyperAppMockScript()}return hyperMock;`)() as (method: string, args: unknown) => unknown;
  listeners = new Map(); calls = [];
  (window as any).hyper = {
    invoke: async (method: string, args: unknown) => { calls.push({ method, args }); return mock(method, args); },
    on: (event: string, listener: (data: unknown) => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(listener);
      return () => listeners.get(event)!.delete(listener);
    },
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); delete (window as any).hyper; });

async function sdk() {
  const database = await import('./HyperAppSdkDatabase');
  const state = await import('../HyperTheatreState');
  const overlay = await import('../HyperTheatreOverlayStore');
  return { ...database, report: state.hyperReport, overlay: overlay.overlay };
}
const settle = () => act(async () => { for (let index = 0; index < 10; index++) await new Promise(resolve => setTimeout(resolve, 0)); });

it('lists, adds, updates, searches and removes rows, seeding only a new table', async () => {
  const { useTable, report, overlay } = await sdk();
  let table!: HyperTable<{ name: string; city: string }>;
  let search = '';
  function App() {
    table = useTable<{ name: string; city: string }>('clients', { fields: { name: 'text', city: 'text' }, search, orderBy: 'name', seed: [{ name: 'Seeded', city: 'Haifa' }] });
    return null;
  }
  act(() => root.render(<App />));
  await settle();
  expect(table.ready).toBe(true);
  expect(table.rows.map(row => row.name)).toEqual(['Seeded']);
  expect(report().schema).toMatchObject({ 'db:clients': { name: 'text', city: 'text' } });

  let id: string | null = null;
  await act(async () => { id = await table.add({ name: 'Acme', city: 'Tel Aviv' }); });
  await settle();
  expect(typeof id).toBe('string');
  expect(table.rows.map(row => row.name)).toEqual(['Acme', 'Seeded']);
  expect(table.total).toBe(2);

  await act(async () => { expect(await table.update(id!, row => ({ city: `${row.city}!` }))).toBe(true); });
  await settle();
  expect(table.rows.find(row => row.id === id)?.city).toBe('Tel Aviv!');

  search = 'tel';
  act(() => root.render(<App />));
  await settle();
  expect(table.rows.map(row => row.name)).toEqual(['Acme']);

  search = '';
  act(() => root.render(<App />));
  await act(async () => { expect(await table.remove(id!)).toBe(true); });
  await settle();
  expect(table.rows.map(row => row.name)).toEqual(['Seeded']);
  const toast = overlay.toasts.at(-1)!;
  expect(toast.undo).toBeTypeOf('function');
  await act(async () => { toast.undo!(); });
  await settle();
  expect(table.rows.map(row => row.name)).toEqual(['Acme', 'Seeded']);

  // A second mount of the same table does not seed again.
  act(() => root.unmount());
  root = createRoot(host);
  act(() => root.render(<App />));
  await settle();
  expect(table.rows).toHaveLength(2);
  expect(calls.filter(call => call.method === 'db.write' && call.args.ops.some((op: any) => op.row?.name === 'Seeded'))).toHaveLength(1);
});

it('keeps totals over the whole table and refreshes them after changes, also from other windows', async () => {
  const { useTable, useTotals } = await sdk();
  let table!: HyperTable<{ amount: number; day: string }>, totals!: HyperTotals;
  function App() {
    table = useTable('expenses', { fields: { amount: 'number', day: 'date' }, limit: 1 });
    totals = useTotals('expenses', { groupBy: 'day', period: 'month', sum: ['amount'] });
    return null;
  }
  act(() => root.render(<App />));
  await settle();
  await act(async () => { await table.addMany([{ amount: 10, day: '2026-01-05' }, { amount: '2.5' as unknown as number, day: '2026-01-20' }, { amount: 4, day: '2026-02-01' }]); });
  await settle();
  expect(table.rows).toHaveLength(1);
  expect(table.total).toBe(3);
  expect(totals).toMatchObject({ count: 3, sums: { amount: 16.5 }, groups: [{ key: '2026-01', count: 2, sums: { amount: 12.5 } }, { key: '2026-02', count: 1 }], ready: true });

  // Another window wrote: the host's event makes both hooks read again.
  await (window as any).hyper.invoke('db.write', { table: 'expenses', ops: [{ op: 'add', row: { amount: 1, day: '2026-03-01' } }] });
  act(() => { for (const listener of listeners.get('db.changed') ?? []) listener({ table: 'expenses' }); });
  await settle();
  expect(totals.count).toBe(4);
  expect(table.total).toBe(4);
});

it('reports a mistake in the app code to the checker and keeps the app running', async () => {
  const { useTable, report } = await sdk();
  let table!: HyperTable<{ name: string }>;
  function App() {
    table = useTable('clients', { fields: { name: 'text' }, where: { nmae: 'x' } });
    return null;
  }
  act(() => root.render(<App />));
  await settle();
  expect(table.ready).toBe(true);
  expect(table.rows).toEqual([]);
  expect(report().errors).toContainEqual(expect.objectContaining({ code: 'runtime-error', detail: expect.stringContaining('unknownField') }));
  // A value the person typed that does not fit is their mistake to fix, not a finding.
  let id: string | null = 'unset';
  await act(async () => { id = await table.add({ name: 'A', age: 3 }); await table.update(id!, { age: 'three' } as never); });
  expect(id).toEqual(expect.any(String));
  expect(report().errors.filter(error => error.detail.includes('badValue'))).toEqual([]);
});

it('adds many rows a batch at a time, runs function updates on the stored row, and never throws', async () => {
  const { useTable, report, overlay } = await sdk();
  let table!: HyperTable<{ name: string; count: number }>;
  function App() {
    table = useTable('counters', { fields: { name: 'text', count: 'number' } });
    return null;
  }
  act(() => root.render(<App />));
  await settle();
  // 1,001 rows go in two writes: the first is saved, the second is refused and the call says how many were saved.
  const rows = Array.from({ length: 1001 }, (_, index) => ({ name: `Row ${index}`, count: index === 1000 ? 'many' as unknown as number : index }));
  let ids: string[] | null = [];
  await act(async () => { ids = await table.addMany(rows); });
  await settle();
  expect(ids).toHaveLength(1000);
  expect(table.total).toBe(1000);
  expect(overlay.toasts.at(-1)?.text).toBe('Only 1000 records were saved; the rest were not.');
  await act(async () => { ids = await table.addMany([{ name: 'Bad', count: 'none' as unknown as number }]); });
  expect(ids).toBeNull();
  await act(async () => { await table.clear(); });

  let id: string | null = null;
  await act(async () => { id = await table.add({ name: 'Visits', count: 0 }); });
  await act(async () => {
    expect(await table.update(id!, row => ({ count: row.count + 1 }))).toBe(true);
    expect(await table.update(id!, row => ({ count: row.count + 1 }))).toBe(true);
  });
  await act(async () => { await Promise.all([table.update(id!, row => ({ count: row.count + 1 })), table.update(id!, row => ({ count: row.count + 1 }))]); });
  await settle();
  expect(table.rows[0].count).toBe(4);

  let result: boolean | undefined;
  await act(async () => { result = await table.update(id!, () => { throw new Error('oops'); }); });
  expect(result).toBe(false);
  expect(report().errors).toContainEqual(expect.objectContaining({ code: 'runtime-error', detail: expect.stringContaining('oops') }));
});

it('drops an offered Undo once the whole database changed (Save app, Cancel or Delete data)', async () => {
  const { useTable, overlay } = await sdk();
  let table!: HyperTable<{ name: string }>;
  function App() {
    table = useTable('notes', { fields: { name: 'text' } });
    return null;
  }
  act(() => root.render(<App />));
  await settle();
  let id: string | null = null;
  await act(async () => { id = await table.add({ name: 'Draft only' }); });
  await act(async () => { await table.remove(id!); });
  const toast = overlay.toasts.at(-1)!;
  act(() => { for (const listener of listeners.get('db.changed') ?? []) listener({ table: null }); });
  await act(async () => { toast.undo!(); });
  await settle();
  expect(table.total).toBe(0);
  expect(calls.filter(call => call.method === 'db.write' && call.args.ops.some((op: any) => op.op === 'add'))).toHaveLength(1);

  // A remove or a function update still waiting when that happens does not run against the new records.
  await act(async () => { id = await table.add({ name: 'Kept' }); });
  let results: boolean[] = [];
  await act(async () => {
    const pending = [table.remove(id!), table.update(id!, () => ({ name: 'Changed' })), table.update(id!, () => ({ name: 'Changed' }))];
    for (const listener of listeners.get('db.changed') ?? []) listener({ table: null });
    results = await Promise.all(pending);
  });
  await settle();
  expect(results).toEqual([false, false, false]);
  expect(table.rows.map(row => row.name)).toEqual(['Kept']);
});

it('stops an import between batches when the whole database changed', async () => {
  const { useTable } = await sdk();
  const invoke = (window as any).hyper.invoke;
  (window as any).hyper.invoke = async (method: string, args: any) => {
    const value = await invoke(method, args);
    // Delete data finishes while the first batch's answer is on its way.
    if (method === 'db.write' && args.ops.length === 1000) for (const listener of listeners.get('db.changed') ?? []) listener({ table: null });
    return value;
  };
  let table!: HyperTable<{ n: number }>;
  function App() {
    table = useTable('imports', { fields: { n: 'number' } });
    return null;
  }
  act(() => root.render(<App />));
  await settle();
  let ids: string[] | null = [];
  await act(async () => { ids = await table.addMany(Array.from({ length: 1001 }, (_, n) => ({ n }))); });
  expect(ids).toBeNull();
  expect(calls.filter(call => call.method === 'db.write')).toHaveLength(1);
});

it('runs function updates from different hooks on the same row one after another', async () => {
  const { useTable } = await sdk();
  let first!: HyperTable<{ count: number }>, second!: HyperTable<{ count: number }>;
  function App() {
    first = useTable('counters', { fields: { count: 'number' } });
    second = useTable('counters', { fields: { count: 'number' } });
    return null;
  }
  act(() => root.render(<App />));
  await settle();
  let id: string | null = null;
  await act(async () => { id = await first.add({ count: 0 }); });
  await act(async () => { await Promise.all([first.update(id!, row => ({ count: row.count + 1 })), second.update(id!, row => ({ count: row.count + 1 }))]); });
  await settle();
  expect(first.rows[0].count).toBe(2);
});

it('saves every change of a loop over rows, although HyperTask answers busy past 32 calls at once', async () => {
  const { useTable, overlay } = await sdk();
  const invoke = (window as any).hyper.invoke;
  let open = 0, most = 0;
  // Like the app window's forwarder: at most 32 calls on their way, each answered a moment later.
  (window as any).hyper.invoke = async (method: string, args: any) => {
    if (open >= 32) throw Object.assign(new Error('busy'), { code: 'busy' });
    open++; most = Math.max(most, open);
    try { await new Promise(resolve => setTimeout(resolve, 0)); return await invoke(method, args); } finally { open--; }
  };
  let table!: HyperTable<{ n: number; done: boolean }>;
  function App() {
    table = useTable('items', { fields: { n: 'number', done: 'boolean' }, limit: 100 });
    return null;
  }
  act(() => root.render(<App />));
  await settle();
  const items = Array.from({ length: 40 }, (_, n) => ({ n, done: false }));
  let ids: (string | null)[] = [];
  await act(async () => { ids = await Promise.all(items.map(item => table.add(item))); });
  await settle();
  expect(ids.every(id => typeof id === 'string')).toBe(true);
  expect(table.total).toBe(40);
  // Marking a page done and removing it, one call per row, works the same way.
  let marked: boolean[] = [];
  await act(async () => { marked = await Promise.all(table.rows.map(row => table.update(row.id, { done: true }))); });
  await settle();
  expect(marked.every(Boolean)).toBe(true);
  expect(table.rows.every(row => row.done)).toBe(true);
  let removed: boolean[] = [];
  await act(async () => { removed = await Promise.all(table.rows.map(row => table.remove(row.id))); });
  await settle();
  expect(removed.every(Boolean)).toBe(true);
  expect(table.total).toBe(0);
  expect(overlay.toasts.some(toast => /busy/.test(toast.text))).toBe(false);
  expect(most).toBeLessThan(32);
});

it('reports a record or a list of records stored in one field as a mistake in the app code, naming the field', async () => {
  const { useTable, report } = await sdk();
  let bills!: HyperTable<{ vendor: string; total: number }>;
  function App() {
    bills = useTable('bills', { fields: { vendor: 'text', total: 'number' } });
    return null;
  }
  act(() => root.render(<App />));
  await settle();
  let id: string | null = 'unset';
  // What ai.extract gives for {vendor, total, lines: [{item, amount}]}, written as it is.
  await act(async () => { id = await bills.add({ vendor: 'Acme', total: 12, lines: [{ item: 'Pens', amount: 12 }] } as never); });
  expect(id).toBeNull();
  expect(report().errors).toContainEqual(expect.objectContaining({ code: 'runtime-error', detail: expect.stringMatching(/"bills".*"lines".*its own table/) }));
  await act(async () => { id = await bills.add({ vendor: 'Acme', address: { city: 'Haifa' } } as never); });
  expect(report().errors).toContainEqual(expect.objectContaining({ code: 'runtime-error', detail: expect.stringContaining('"address"') }));
  // An empty list of lines is fine.
  await act(async () => { id = await bills.addMany([{ vendor: 'B', lines: [] }, { vendor: 'C', lines: ['x'] }] as never) as never; });
  expect(id).toHaveLength(2);
});

it('drops queued changes quietly once the whole database changed, without a burst of reads', async () => {
  const { useTable, overlay } = await sdk();
  const invoke = (window as any).hyper.invoke;
  let open = 0, refused = 0;
  (window as any).hyper.invoke = async (method: string, args: any) => {
    if (open >= 32) { refused++; throw Object.assign(new Error('busy'), { code: 'busy' }); }
    open++;
    try { await new Promise(resolve => setTimeout(resolve, 0)); return await invoke(method, args); } finally { open--; }
  };
  let table!: HyperTable<{ n: number }>;
  function App() {
    table = useTable('items', { fields: { n: 'number' } });
    return null;
  }
  act(() => root.render(<App />));
  await settle();
  let ids: (string | null)[] = [];
  await act(async () => {
    const pending = Array.from({ length: 40 }, (_, n) => table.add({ n }));
    // Delete data finishes while the first add is on its way.
    await new Promise(resolve => setTimeout(resolve, 0));
    for (const listener of listeners.get('db.changed') ?? []) listener({ table: null });
    ids = await Promise.all(pending);
  });
  await settle();
  expect(ids.filter(Boolean).length).toBeLessThanOrEqual(1);
  expect(refused).toBe(0);
  expect(calls.filter(call => call.method === 'db.write')).toHaveLength(ids.filter(Boolean).length || 1);
  expect(overlay.toasts.some(toast => /busy/.test(toast.text))).toBe(false);
});

it('reports records in a field of the seed too', async () => {
  const { useTable, report } = await sdk();
  function App() {
    useTable('bills', { fields: { vendor: 'text' }, seed: [{ vendor: 'Acme', lines: [{ item: 'Pens' }] }] as never });
    return null;
  }
  act(() => root.render(<App />));
  await settle();
  expect(report().errors).toContainEqual(expect.objectContaining({ code: 'runtime-error', detail: expect.stringContaining('field "lines"') }));
});
