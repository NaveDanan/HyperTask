// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HYPER_THEATRE_ERROR_LIMIT } from '@shared/HyperTheatre/HyperTheatreMessages';
import { HYPER_THEATRE_MANIFEST } from '@shared/HyperTheatre/HyperTheatreManifest';
import { HYPER_THEATRE_WORLD } from '@shared/HyperTheatre/HyperTheatreWorlds';
import { HYPER_THEATRE_WORLDS, type HyperTheatreBoot } from '@shared/HyperTheatre/HyperTheatreContract';

/**
 * The runtime as the document runs it: boot, hand-written CommonJS modules (what the compiler
 * emits), mount, then the report. Each test imports a fresh runtime.
 */
type Factory = (require: (path: string) => any, module: { exports: any }, exports: any) => void;
type Runtime = { __hyperBoot(boot: HyperTheatreBoot): void; __hyperDefine(path: string, factory: Factory): void; __hyperMount(): Promise<void>; __hyperReport(): { errors: { code: string; detail: string }[]; schema: unknown; ready: boolean } };
const win = window as unknown as Runtime & Record<string, any>;

const boot = (keys: string[] = []): HyperTheatreBoot => ({
  meta: { name: 'Test', subtitle: '', world: 'paper' }, channel: 'test-channel', hostOrigin: '*', locale: 'en-US', keys, icons: {},
});

/** A storage bridge whose reads of the `hold` keys wait until `release()`; writes are recorded in order. */
function bridge(stored: Record<string, unknown>, { hold = [] as string[] } = {}) {
  const writes: [string, unknown][] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  win.hyper = {
    storage: {
      get: async (key: string) => { if (hold.includes(key)) await gate; return key in stored ? JSON.parse(JSON.stringify(stored[key])) : null; },
      set: async (key: string, value: unknown) => { writes.push([key, JSON.parse(JSON.stringify(value))]); stored[key] = value; return true; },
    },
    context: async () => ({ locale: 'en-US', project: null }),
  };
  return { writes, release: () => release?.() };
}

async function load() {
  vi.resetModules();
  await import('./index');
  const { storeResetForTests } = await import('./HyperTheatreStore');
  storeResetForTests();
}

const settle = async (rounds = 8) => { for (let i = 0; i < rounds; i++) await new Promise(resolve => setTimeout(resolve, 5)); };
const host = () => document.getElementById('hyper-root')!;

beforeEach(async () => {
  document.body.innerHTML = '';
  delete win.hyper;
  await load();
});
afterEach(() => { vi.restoreAllMocks(); });

/** Defines App.tsx; `body(require, React, jsx, hyper)` returns the App component. */
function app(body: (require: (path: string) => any, React: any, jsx: any, hyper: any) => unknown) {
  win.__hyperDefine('App.tsx', (require, module) => {
    const { jsx } = require('react/jsx-runtime');
    module.exports = { __esModule: true, default: body(require, require('react'), jsx, require('hyper')) };
  });
}

it('never writes a collection before its stored value has loaded, and keeps unknown fields on update', async () => {
  const { writes, release } = bridge({ todos: [{ id: 'a', title: 'Old', extra: 1, createdAt: 5 }] }, { hold: ['todos'] });
  app((_require, _React, jsx, hyper) => function App() {
    win.todos = hyper.useCollection('todos', { fields: { title: 'text' } });
    return jsx('p', { children: win.todos.items.length });
  });
  win.__hyperBoot(boot());
  const mounted = win.__hyperMount();
  await settle();
  win.todos.add({ title: 'New' });
  await settle();
  expect(writes).toEqual([]);

  release();
  await mounted;
  await settle();
  const saved = writes.at(-1)!;
  expect(saved[0]).toBe('todos');
  expect(saved[1]).toEqual([{ id: 'a', title: 'Old', extra: 1, createdAt: 5 }, expect.objectContaining({ title: 'New', id: expect.any(String), createdAt: expect.any(Number) })]);

  win.todos.update('a', { title: 'Renamed' });
  await settle();
  expect((writes.at(-1)![1] as any[])[0]).toEqual({ id: 'a', title: 'Renamed', extra: 1, createdAt: 5 });
});

it('applies a seed once when the key is missing, never when it exists', async () => {
  const missing = bridge({});
  app((_require, _React, jsx, hyper) => function App() {
    const list = hyper.useCollection('habits', { seed: [{ name: 'Water' }, { name: 'Read' }] });
    return jsx('p', { id: 'count', children: list.items.map((item: any) => item.name).join(',') });
  });
  win.__hyperBoot(boot(['habits']));
  await win.__hyperMount();
  await settle();
  expect(document.getElementById('count')!.textContent).toBe('Water,Read');
  expect(missing.writes.filter(([key]) => key === 'habits')).toHaveLength(1);

  document.body.innerHTML = '';
  await load();
  const existing = bridge({ habits: [] });
  app((_require, _React, jsx, hyper) => function App() {
    const list = hyper.useCollection('habits', { seed: [{ name: 'Water' }] });
    return jsx('p', { id: 'count', children: String(list.items.length) });
  });
  win.__hyperBoot(boot(['habits']));
  await win.__hyperMount();
  await settle();
  expect(document.getElementById('count')!.textContent).toBe('0');
  expect(existing.writes).toEqual([]);
});

it('backs up a non-array value before a collection overwrites it', async () => {
  const { writes } = bridge({ notes: { legacy: true } });
  app((_require, _React, jsx, hyper) => function App() {
    win.notes = hyper.useCollection('notes');
    return jsx('p', { children: 'ok' });
  });
  win.__hyperBoot(boot(['notes']));
  await win.__hyperMount();
  win.notes.add({ text: 'hi' });
  await settle();
  expect(writes.map(([key]) => key)).toEqual(['_backup:notes', 'notes']);
  expect(writes[0][1]).toEqual({ legacy: true });
});

it('useStored does not write its initial value', async () => {
  const { writes } = bridge({});
  app((_require, _React, jsx, hyper) => function App() {
    const [value] = hyper.useStored('volume', 7);
    return jsx('p', { id: 'value', children: String(value) });
  });
  win.__hyperBoot(boot(['volume']));
  await win.__hyperMount();
  await settle();
  expect(document.getElementById('value')!.textContent).toBe('7');
  expect(writes).toEqual([]);
});

it('renders a chip for an undefined component and a slot for a missing module, and reports both', async () => {
  bridge({});
  app((require, _React, jsx) => {
    const missing = require('./parts/Nope');
    return function App() {
      return jsx('div', { children: [jsx(undefined, { 'data-hyper-at': 'App.tsx:4' }), jsx(missing.Panel, {})] });
    };
  });
  win.__hyperBoot(boot());
  await win.__hyperMount();
  await settle();
  const codes = win.__hyperReport().errors.map(error => error.code);
  expect(codes).toContain('missing-component');
  expect(codes).toContain('missing-module');
  expect(host().querySelector('.hy-missing-chip, [data-hyper-missing]') ?? host().textContent).toBeTruthy();
  expect(win.__hyperReport().ready).toBe(true);
});

it('submits a form once by clicking its button and once by pressing Enter', async () => {
  bridge({});
  const submitted = vi.fn();
  app((_require, _React, jsx) => function App() {
    return jsx('form', {
      onSubmit: (event: Event) => { event.preventDefault(); submitted(); },
      children: [jsx('input', { id: 'name', defaultValue: 'x' }), jsx('button', { id: 'go', type: 'submit', children: 'Save' })],
    });
  });
  win.__hyperBoot(boot());
  await win.__hyperMount();
  (document.getElementById('go') as HTMLButtonElement).click();
  await settle(2);
  expect(submitted).toHaveBeenCalledTimes(1);
  document.getElementById('name')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await settle(2);
  expect(submitted).toHaveBeenCalledTimes(2);
});

it('answers native confirm with false and reports it', async () => {
  bridge({});
  expect(window.confirm('Delete?')).toBe(false);
  expect(win.__hyperReport().errors.map(error => error.code)).toContain('native-dialog');
});

it(`posts at most ${HYPER_THEATRE_ERROR_LIMIT} errors per load but keeps them all in the report`, async () => {
  const post = vi.fn();
  const parent = Object.getOwnPropertyDescriptor(window, 'parent');
  Object.defineProperty(window, 'parent', { configurable: true, value: { postMessage: post } });
  try {
    const { hyperRecord } = await import('./HyperTheatreState');
    for (let i = 0; i < 8; i++) hyperRecord('runtime-error', `Broken ${i}`);
    expect(post.mock.calls.filter(([message]) => message?.type === 'hyper-theatre-error')).toHaveLength(HYPER_THEATRE_ERROR_LIMIT);
    expect(win.__hyperReport().errors).toHaveLength(8);
  } finally {
    if (parent) Object.defineProperty(window, 'parent', parent);
  }
});

it('exports exactly the manifest names from the hyper module', async () => {
  const { hyperSdk } = await import('./HyperTheatreSdk');
  expect(Object.keys(hyperSdk).sort()).toEqual(HYPER_THEATRE_MANIFEST.map(entry => entry.name).sort());
});

it('keeps its copies of shared constants in step', async () => {
  const { HYPER_THEATRE_RUNTIME_ERROR_LIMIT, HYPER_THEATRE_RUNTIME_WORLDS } = await import('./HyperTheatreState');
  expect(HYPER_THEATRE_RUNTIME_ERROR_LIMIT).toBe(HYPER_THEATRE_ERROR_LIMIT);
  for (const world of HYPER_THEATRE_WORLDS) {
    expect(HYPER_THEATRE_RUNTIME_WORLDS[world].backdrop, world).toBe(HYPER_THEATRE_WORLD[world].backdrop);
    expect(HYPER_THEATRE_RUNTIME_WORLDS[world].spring, world).toEqual(HYPER_THEATRE_WORLD[world].spring);
  }
});

it('saves files through the bridge and stays calm when saving is unavailable', async () => {
  const { hyperCan, hyperRemoveBackground, hyperDataUrlToBlob, hyperReadBlob } = await import('./HyperTheatreFiles');
  const { hyperSaveFile } = await import('./capabilities/HyperAppSdkFiles');
  const { overlay } = await import('./HyperTheatreOverlayStore');
  expect(hyperCan).toEqual({ saveFile: false, removeBackground: false });
  expect(await hyperSaveFile('notes.txt', 'hello')).toBe(false);
  await expect(hyperRemoveBackground('data:image/png;base64,AA==')).rejects.toThrow();

  const save = vi.fn(async (_method: string, _args: unknown) => ({ saved: true, name: 'report.csv' }));
  const cutout = vi.fn(async ({ data }: { data: Blob }) => ({ data: new Blob([await data.arrayBuffer()], { type: 'image/png' }) }));
  // As the client builds it: invoke, plus one function per method the host serves.
  win.hyper = { invoke: save, files: { save: (args: unknown) => save('files.save', args), read: async () => ({ id: 'f', type: 'text/plain', dataUrl: 'data:text/plain;base64,aGk=' }) }, vision: { cutout } };
  expect(hyperCan).toEqual({ saveFile: true, removeBackground: true });
  expect(await hyperSaveFile('report.csv', 'a,b')).toBe(true);
  expect(save.mock.calls[0][0]).toBe('files.save');
  const sent = save.mock.calls[0][1] as { name: string; data: Blob };
  expect(sent.name).toBe('report.csv');
  expect(sent.data.type).toBe('text/csv');
  expect(await sent.data.text()).toBe('a,b');
  // A composer attachment saves by its id.
  expect(await hyperSaveFile('copy.txt', { id: 'f', name: 'hi.txt', type: 'text/plain', size: 2, attached: true })).toBe(true);
  expect(await (save.mock.calls[1][1] as { data: Blob }).data.text()).toBe('hi');
  // Each host code gets its own message; a cancel stays silent.
  for (const [code, text] of [['needsClick', 'Click the save button again'], ['notInPreview', 'Not available in the preview'], ['unsupportedType', 'cannot be saved']] as const) {
    save.mockRejectedValueOnce(Object.assign(new Error(code), { code }));
    expect(await hyperSaveFile('report.csv', 'a,b')).toBe(false);
    expect(overlay.toasts.at(-1)?.text).toContain(text);
  }
  const before = overlay.toasts.length;
  save.mockRejectedValueOnce(Object.assign(new Error('cancelled'), { code: 'cancelled' }));
  expect(await hyperSaveFile('report.csv', 'a,b')).toBe(false);
  expect(overlay.toasts.length).toBe(before);
  expect((await hyperRemoveBackground('data:image/png;base64,AAEC')).type).toBe('image/png');
  expect(cutout).toHaveBeenCalledOnce();
  cutout.mockRejectedValueOnce(Object.assign(new Error('unavailable'), { code: 'unavailable' }));
  await expect(hyperRemoveBackground('data:image/png;base64,AAEC')).rejects.toThrow();
  expect(overlay.toasts.at(-1)?.text).toContain('not available');
  expect(await hyperDataUrlToBlob('data:text/plain;base64,aGVsbG8=').text()).toBe('hello');
  expect(await (await hyperReadBlob('f')).text()).toBe('hi');
});

it('never writes a key that was still loading when the first render stopped waiting for it', async () => {
  const { writes, release } = bridge({ note: 'Saved text' }, { hold: ['note'] });
  const { storePreload, storeMutate, storeSnapshot } = await import('./HyperTheatreStore');
  await storePreload(['note'], 10);
  // An edit made over the initial value while the saved text was still on its way.
  storeMutate('note', () => 'Typed over the initial value');
  release();
  await settle();
  expect(storeSnapshot('note').value).toBe('Typed over the initial value');
  expect(writes).toEqual([]);
});

it('keeps asking for attachments and project tasks while the host is still loading them', async () => {
  bridge({});
  let listCalls = 0, contextCalls = 0;
  win.hyper.files = { list: async () => { if (++listCalls === 1) throw new Error('Loading…'); return [{ id: 'f1', name: 'a.png', type: 'image/png', size: 3 }]; }, read: async () => null, pick: async () => [] };
  win.hyper.context = async () => (++contextCalls === 1 ? { project: { id: 'p' }, projectLoading: true } : { project: { id: 'p' }, projectLoading: false });
  win.hyper.project = { tasks: async () => [{ id: 't1' }] };
  app((_require, _React, jsx, hyper) => function App() {
    const { files } = hyper.useAttachments();
    const project = hyper.useProjectTasks();
    return jsx('p', { id: 'out', children: `${files.length} ${project.linked} ${project.tasks.length} ${project.loading}` });
  });
  win.__hyperBoot(boot());
  await win.__hyperMount();
  await vi.waitFor(() => expect(document.getElementById('out')!.textContent).toBe('1 true 1 false'), { timeout: 3000 });
});

it('says why the host refused to add files instead of failing silently', async () => {
  bridge({});
  win.hyper.files = { list: async () => [], read: async () => null, pick: async () => { throw new Error('Not available while the app is being built.'); } };
  // The hook alone, without the overlay, so the toast starts no animation after the test.
  const [React, { createRoot }, { useAttachments }, { overlay }] = await Promise.all([import('react'), import('react-dom/client'), import('./HyperTheatreData'), import('./HyperTheatreOverlayStore')]);
  let pick: () => Promise<unknown[]> = async () => [];
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  React.act(() => root.render(React.createElement(function Probe() { pick = useAttachments().pick; return null; })));
  await settle();
  expect(await pick()).toEqual([]);
  root.unmount();
  expect(overlay.toasts.map(toast => toast.text)).toContain('Not available while the app is being built.');
});

it('draws a chart whose data shrank under the pointer', async () => {
  bridge({});
  app((_require, React, jsx, hyper) => function App() {
    const [rows, setRows] = React.useState([{ label: 'A', value: 1 }, { label: 'B', value: 2 }, { label: 'C', value: 3 }]);
    win.setRows = setRows;
    return jsx(hyper.Chart, { type: 'donut', data: rows, label: 'Split' });
  });
  win.__hyperBoot(boot());
  await win.__hyperMount();
  await settle();
  const last = host().querySelectorAll('.hy-chart__legend li')[2]!;
  last.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
  await settle(2);
  expect(last.hasAttribute('data-active')).toBe(true);
  win.setRows([{ label: 'A', value: 1 }]);
  await settle(2);
  expect(host().querySelectorAll('.hy-chart__legend li')).toHaveLength(1);
  expect(win.__hyperReport().errors).toEqual([]);
});

it('shows a saved attachment whose first read failed while the files were still loading', async () => {
  bridge({});
  let listCalls = 0, readCalls = 0;
  win.hyper.files = {
    list: async () => { if (++listCalls === 1) throw new Error('Loading…'); return [{ id: 'f1', name: 'a.png', type: 'image/png', size: 3 }]; },
    read: async () => { if (++readCalls === 1) throw new Error('Loading…'); return { dataUrl: 'data:image/png;base64,AAAA' }; },
    pick: async () => [],
  };
  app((_require, _React, jsx, hyper) => function App() {
    const { url } = hyper.useAttachments();
    return jsx('p', { id: 'out', children: url('f1') ?? 'blank' });
  });
  win.__hyperBoot(boot());
  await win.__hyperMount();
  await vi.waitFor(() => expect(document.getElementById('out')!.textContent).toBe('data:image/png;base64,AAAA'), { timeout: 3000 });
});

it('submits once through requestSubmit and shows a zero total on an all-zero donut', async () => {
  bridge({});
  const submitted = vi.fn();
  app((_require, _React, jsx, hyper) => function App() {
    return jsx('div', { children: [
      jsx('form', { id: 'f', onSubmit: (event: Event) => { event.preventDefault(); submitted(); }, children: jsx('input', { defaultValue: 'x' }) }),
      jsx(hyper.Chart, { type: 'donut', data: [{ label: 'A', value: 0 }, { label: 'B', value: 0 }], label: 'Split' }),
    ] });
  });
  win.__hyperBoot(boot());
  await win.__hyperMount();
  await settle();
  (document.getElementById('f') as HTMLFormElement).requestSubmit();
  await settle(2);
  expect(submitted).toHaveBeenCalledTimes(1);
  expect(host().querySelector('.hy-chart__total')!.textContent).toBe('0');
});

it('refuses a database table name in a key-value hook, even when it is built at run time', async () => {
  bridge({ 'db:books': [] });
  const errors: string[] = [];
  app((_require, _React, jsx, hyper) => function App() {
    const key = ['db', 'books'].join(':');
    for (const hook of [hyper.useCollection, hyper.useStored]) {
      try { hook(key); } catch (error) { errors.push((error as Error).message); }
    }
    return jsx('p', { children: 'ok' });
  });
  win.__hyperBoot(boot([]));
  await win.__hyperMount();
  expect(errors.slice(0, 2)).toEqual([
    "\"db:books\" is the saved name of useTable('books'). Read it with useTable('books', { fields }), not useCollection.",
    "\"db:books\" is the saved name of useTable('books'). Read it with useTable('books', { fields }), not useStored.",
  ]);
});

it('saves a collection under a long key without a backup key past the bridge limit', async () => {
  const key = 'k'.repeat(115);
  const { writes } = bridge({ [key]: { legacy: true } });
  app((_require, _React, jsx, hyper) => function App() {
    win.long = hyper.useCollection(key);
    return jsx('p', { children: 'ok' });
  });
  win.__hyperBoot(boot([key]));
  await win.__hyperMount();
  win.long.add({ text: 'hi' });
  await settle();
  expect(writes.map(([name]) => name)).toEqual([key]);
});

it('repaints a finished count when only its formatter changes', async () => {
  bridge({});
  app((_require, React, jsx, hyper) => function App() {
    const [unit, setUnit] = React.useState('USD');
    win.setUnit = setUnit;
    return jsx(hyper.CountUp, { id: 'count', value: 5, format: (n: number) => `${n} ${unit}` });
  });
  win.__hyperBoot(boot());
  await win.__hyperMount();
  await vi.waitFor(() => expect(document.getElementById('count')!.textContent).toBe('5 USD'), { timeout: 3000 });
  // Past the longest count (1.4 s), so no running frame can pick up the new formatter.
  await new Promise(resolve => setTimeout(resolve, 1600));
  win.setUnit('EUR');
  await settle(2);
  expect(document.getElementById('count')!.textContent).toBe('5 EUR');
});
