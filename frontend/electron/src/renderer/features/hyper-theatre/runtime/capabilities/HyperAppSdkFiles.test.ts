// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';
import type { HyperTheatreBoot } from '@shared/HyperTheatre/HyperTheatreContract';

/**
 * The files SDK in the runtime, over a fake host that keeps a library the way main does (ids, names, " (2)",
 * restore). Each test imports a fresh runtime.
 */
type Factory = (require: (path: string) => any, module: { exports: any }, exports: any) => void;
const win = window as unknown as Record<string, any> & { __hyperBoot(boot: HyperTheatreBoot): void; __hyperDefine(path: string, factory: Factory): void; __hyperMount(): Promise<void> };
const boot = (): HyperTheatreBoot => ({ meta: { name: 'Test', subtitle: '', world: 'paper' }, channel: 'c', hostOrigin: '*', locale: 'en-US', keys: [], icons: {} });
// Toasts animate; happy-dom's Web Animations finish after a test has cleared the page, so motion runs its own timers here.
Object.defineProperty(Element.prototype, 'animate', { value: undefined, configurable: true });
const settle = async (rounds = 8) => { for (let i = 0; i < rounds; i++) await new Promise(resolve => setTimeout(resolve, 5)); };

interface Kept { id: string; name: string; type: string; size: number; createdAt: number; modifiedAt: number; data: Blob }
function host() {
  const files: Kept[] = [], trash: Kept[] = [], calls: [string, any][] = [];
  const listeners = new Map<string, (data: unknown) => void>();
  let clock = 1;
  const fail = (code: string) => Promise.reject(Object.assign(new Error(code), { code }));
  const plain = ({ data: _, ...file }: Kept) => file;
  const free = (name: string, except?: string) => {
    let next = name;
    for (let n = 2; files.some(file => file.id !== except && file.name.toLowerCase() === next.toLowerCase()); n++) next = name.replace(/(\.[^.]*)?$/, ` (${n})$1`);
    return next;
  };
  const invoke = vi.fn(async (method: string, args: any) => {
    calls.push([method, args]);
    if (method === 'library.list') return files.map(plain);
    if (method === 'library.put') {
      if (args.data.size > 50) return fail('filesFull');
      if (args.name === 'closed.txt') return fail('dismissed');
      const old = files.find(file => file.id === args.replaceId);
      const file = { id: old?.id ?? crypto.randomUUID(), name: free(args.name ?? old!.name, old?.id), type: args.data.type, size: args.data.size, createdAt: old?.createdAt ?? clock, modifiedAt: clock++, data: args.data };
      if (old) files.splice(files.indexOf(old), 1, file); else files.push(file);
      return plain(file);
    }
    const at = files.findIndex(file => file.id === args.id);
    if (method === 'library.get') return at < 0 ? fail('notFound') : { data: files[at].data };
    if (method === 'library.rename') { files[at] = { ...files[at], name: free(args.name, args.id), modifiedAt: clock++ }; return plain(files[at]); }
    if (method === 'library.delete') { if (at >= 0) trash.push(...files.splice(at, 1)); return true; }
    if (method === 'library.restore') { const back = trash.splice(trash.findIndex(file => file.id === args.id), 1)[0]; files.push(back); return plain(back); }
    if (method === 'files.save') return { saved: true, name: args.name };
    return fail('unavailable');
  });
  win.hyper = {
    invoke, on: (event: string, listener: (data: unknown) => void) => { listeners.set(event, listener); return () => listeners.delete(event); },
    files: { list: async () => [{ id: 'chat-1', name: 'brief.pdf', type: 'application/pdf', size: 3 }], read: async () => ({ dataUrl: 'data:text/plain;base64,aGk=' }), save: () => {} },
    storage: { get: async () => null, set: async () => true },
    context: async () => ({ locale: 'en-US', project: null }),
  };
  return { files, calls, invoke, emit: (event: string) => listeners.get(event)?.({}) };
}

async function mount(render: (hyper: any, jsx: any) => unknown) {
  win.__hyperDefine('App.tsx', (require, module) => {
    const { jsx } = require('react/jsx-runtime');
    module.exports = { __esModule: true, default: () => render(require('hyper'), jsx) };
  });
  win.__hyperBoot(boot());
  await win.__hyperMount();
  await settle();
}

let overlay: { toasts: { text: string; undo?: () => void }[] };
beforeEach(async () => {
  document.body.innerHTML = '';
  delete win.hyper;
  vi.resetModules();
  await import('../index');
  overlay = (await import('../HyperTheatreOverlayStore')).overlay;
});

it('lists kept files with chat attachments after them, and keeps every useFiles in step', async () => {
  const { files } = host();
  files.push({ id: crypto.randomUUID(), name: 'kept.txt', type: 'text/plain', size: 2, createdAt: 0, modifiedAt: 0, data: new Blob(['hi']) });
  await mount((hyper, jsx) => {
    win.one = hyper.useFiles(); win.two = hyper.useFiles();
    return jsx('p', { id: 'names', children: win.one.files.map((file: any) => `${file.name}:${file.attached}`).join(',') });
  });
  expect(win.one.ready).toBe(true);
  expect(document.getElementById('names')!.textContent).toBe('kept.txt:false,brief.pdf:true');
  const added = await win.one.add(new File(['abc'], 'photo.png', { type: 'image/png' }));
  expect(added).toMatchObject({ name: 'photo.png', size: 3, attached: false });
  await settle();
  expect(win.two.files.map((file: any) => file.name)).toEqual(['kept.txt', 'photo.png', 'brief.pdf']);
  expect((await win.two.add('notes', 'photo.png')).name).toBe('photo (2).png');
  expect(await (await win.one.blob(added.id)).text()).toBe('abc');
  expect(await (await win.one.blob('chat-1')).text()).toBe('hi');
});

it('replaces, renames, removes with Undo, and refuses to change a chat attachment', async () => {
  const { calls } = host();
  await mount(hyper => { win.lib = hyper.useFiles(); return null; });
  const file = await win.lib.add('one', 'a.txt');
  expect((await win.lib.replace(file.id, 'two!')).size).toBe(4);
  expect((await win.lib.rename(file.id, 'b.txt')).name).toBe('b.txt');
  await win.lib.remove(file.id);
  await settle();
  expect(win.lib.files.map((item: any) => item.name)).toEqual(['brief.pdf']);
  const toast = overlay.toasts.at(-1)!;
  expect(toast.text).toBe('Deleted b.txt');
  toast.undo!();
  await settle();
  expect(win.lib.files.map((item: any) => item.name)).toEqual(['b.txt', 'brief.pdf']);
  await expect(win.lib.remove('chat-1')).rejects.toMatchObject({ code: 'attachedReadOnly' });
  await expect(win.lib.rename('chat-1', 'x')).rejects.toMatchObject({ code: 'attachedReadOnly' });
  expect(overlay.toasts.at(-1)!.text).toContain('only be read');
  expect(calls.filter(([, args]) => args?.id === 'chat-1')).toEqual([]);
});

it('encodes a canvas for the new name it replaces a file with', async () => {
  const { calls } = host();
  await mount(hyper => { win.lib = hyper.useFiles(); return null; });
  const file = await win.lib.add(new Blob(['png'], { type: 'image/png' }), 'photo.png');
  const canvas = document.createElement('canvas');
  canvas.toBlob = (done: BlobCallback, type?: string) => done(new Blob(['pixels'], { type }));
  await win.lib.replace(file.id, canvas, 'photo.jpg');
  expect(calls.at(-1)![1]).toMatchObject({ replaceId: file.id, name: 'photo.jpg' });
  expect(calls.at(-1)![1].data.type).toBe('image/jpeg');
});

it('replaces from the chooser with the chosen name, and resolves undefined when cancelled', async () => {
  host();
  await mount(hyper => { win.lib = hyper.useFiles(); return null; });
  const file = await win.lib.add('one', 'a.txt');
  let chosen: File[] = [new File(['three'], 'c.txt', { type: 'text/plain' })];
  const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
    expect(this.multiple).toBe(false);
    Object.defineProperty(this, 'files', { value: chosen, configurable: true });
    this.dispatchEvent(new Event(chosen.length ? 'change' : 'cancel'));
  });
  try {
    expect(await win.lib.replace(file.id)).toMatchObject({ id: file.id, name: 'c.txt', size: 5 });
    expect(await win.lib.replace(file.id, { accept: '.pdf' })).toBeUndefined();
    expect(overlay.toasts.at(-1)!.text).toContain('c.txt');
    chosen = [];
    expect(await win.lib.replace(file.id)).toBeUndefined();
    const copy = await win.lib.add(win.lib.files.find((item: any) => item.id === file.id));
    expect(copy).toMatchObject({ name: 'c (2).txt', size: 5 });
  } finally { click.mockRestore(); }
});

it('shortens a long name before its extension', async () => {
  host();
  await mount(hyper => { win.lib = hyper.useFiles(); return null; });
  const file = await win.lib.add('x', 'a'.repeat(200) + '.pdf');
  expect(file.name).toHaveLength(120);
  expect(file.name.endsWith('a.pdf')).toBe(true);
});

it('says why a file was refused and rejects', async () => {
  host();
  await mount(hyper => { win.lib = hyper.useFiles(); return null; });
  await expect(win.lib.add('x'.repeat(60), 'big.txt')).rejects.toMatchObject({ code: 'filesFull' });
  expect(overlay.toasts.at(-1)!.text).toContain('no room for more files');
});

it('says nothing when the person closed the storage card without answering', async () => {
  host();
  await mount(hyper => { win.lib = hyper.useFiles(); return null; });
  const before = overlay.toasts.length;
  await expect(win.lib.add('hi', 'closed.txt')).rejects.toMatchObject({ code: 'dismissed' });
  expect(overlay.toasts.length).toBe(before);
});

it('lists again when another window changed the files', async () => {
  const { files, emit } = host();
  await mount(hyper => { win.lib = hyper.useFiles(); return null; });
  files.push({ id: crypto.randomUUID(), name: 'elsewhere.txt', type: 'text/plain', size: 1, createdAt: 9, modifiedAt: 9, data: new Blob(['e']) });
  emit('files.changed');
  await settle(30);
  expect(win.lib.files.map((item: any) => item.name)).toEqual(['elsewhere.txt', 'brief.pdf']);
});

it('stores dropped files that match accept and reports the stored ones', async () => {
  host();
  const got = vi.fn();
  await mount((hyper, jsx) => jsx(hyper.FileDrop, { accept: '.png,text/*', onFiles: got }));
  const zone = document.querySelector('[data-hyper-kind="FileDrop"]')!;
  expect(zone.getAttribute('role')).toBe('button');
  expect(zone.textContent).toContain('Drop files here');
  const drop = new Event('drop', { bubbles: true, cancelable: true }) as Event & { dataTransfer: unknown };
  drop.dataTransfer = { files: [new File(['p'], 'a.png', { type: 'image/png' }), new File(['z'], 'b.zip', { type: 'application/zip' }), new File(['t'], 'c.md', { type: 'text/markdown' })], types: ['Files'] };
  zone.dispatchEvent(drop);
  await settle(20);
  expect(got).toHaveBeenCalledOnce();
  expect(got.mock.calls[0][0].map((file: any) => file.name)).toEqual(['a.png', 'c.md']);
  expect(overlay.toasts.some(toast => toast.text.includes('b.zip'))).toBe(true);
});

it('waits for the library to load before deciding where an id belongs', async () => {
  const { files } = host();
  const kept = { id: crypto.randomUUID(), name: 'kept.txt', type: 'text/plain', size: 4, createdAt: 0, modifiedAt: 0, data: new Blob(['kept']) };
  files.push(kept);
  const invoke = win.hyper.invoke;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  win.hyper.invoke = async (method: string, args: any) => { if (method === 'library.list') await gate; return invoke(method, args); };
  await mount(hyper => { win.lib = hyper.useFiles(); return null; });
  expect(win.lib.ready).toBe(false);
  const read = win.lib.blob(kept.id);
  const renamed = win.lib.rename(kept.id, 'later.txt');
  release();
  expect(await (await read).text()).toBe('kept');
  expect((await renamed).name).toBe('later.txt');
});

it('resolves a stored id given where a file is expected', async () => {
  const { calls } = host();
  await mount(hyper => { win.lib = hyper.useFiles(); win.saveFile = hyper.saveFile; return null; });
  const file = await win.lib.add('kept', 'kept.txt');
  expect(await win.saveFile('copy.txt', file.id)).toBe(true);
  expect(calls.at(-1)).toEqual(['files.save', { name: 'copy.txt', id: file.id }]);
  expect(await win.saveFile('chat.txt', 'chat-1')).toBe(true);
  expect(await (calls.at(-1)![1].data as Blob).text()).toBe('hi');
  // Other text is still saved as text.
  expect(await win.saveFile('note.txt', 'just words')).toBe(true);
  expect(await (calls.at(-1)![1].data as Blob).text()).toBe('just words');
});

it('shows a file whose first read was refused once it may ask again', async () => {
  const { files } = host();
  files.push({ id: 'photo', name: 'photo.png', type: 'image/png', size: 2, createdAt: 0, modifiedAt: 0, data: new Blob(['hi'], { type: 'image/png' }) });
  const read = win.hyper.invoke;
  let busy = 1;
  win.hyper.invoke = (method: string, args: any) => method === 'library.get' && busy-- > 0 ? Promise.reject(Object.assign(new Error('busy'), { code: 'busy' })) : read(method, args);
  // The wait before asking again, run when the test says.
  const later: (() => void)[] = [];
  const timeout = globalThis.setTimeout;
  const wait = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number, ...rest: unknown[]) =>
    ms === 5000 ? (later.push(run), 0) : timeout(run, ms, ...rest)) as never);
  try {
    await mount((hyper, jsx) => jsx('p', { id: 'url', children: hyper.useFiles().url('photo') ? 'shown' : 'blank' }));
    expect(document.getElementById('url')!.textContent).toBe('blank');
    for (const run of later.splice(0)) run();
    await settle();
    expect(document.getElementById('url')!.textContent).toBe('shown');
  } finally { wait.mockRestore(); }
});

it('saves a kept file by its id, and other data as a Blob', async () => {
  const { calls } = host();
  await mount(hyper => { win.lib = hyper.useFiles(); win.saveFile = hyper.saveFile; return null; });
  const file = await win.lib.add('kept', 'kept.txt');
  expect(await win.saveFile('copy.txt', file)).toBe(true);
  expect(calls.at(-1)).toEqual(['files.save', { name: 'copy.txt', id: file.id }]);
  expect(await win.saveFile('made.txt', 'made')).toBe(true);
  expect(calls.at(-1)![1].data).toBeInstanceOf(Blob);
});

it('turns ready only once the chat attachments are listed too', async () => {
  const { files } = host();
  files.push({ id: 'kept', name: 'kept.txt', type: 'text/plain', size: 2, createdAt: 0, modifiedAt: 0, data: new Blob(['hi']) });
  let answer!: (value: unknown) => void;
  win.hyper.files.list = () => new Promise(resolve => { answer = resolve; });
  // An app that reads its files once, when they are ready.
  const seen: number[] = [];
  win.__hyperDefine('App.tsx', (require, module) => {
    const React = require('react'), { useFiles } = require('hyper');
    module.exports = { __esModule: true, default: () => {
      const lib = win.lib = useFiles();
      React.useEffect(() => { if (lib.ready) seen.push(lib.files.length); }, [lib.ready]);
      return null;
    } };
  });
  win.__hyperBoot(boot());
  await win.__hyperMount();
  await settle();
  expect(win.lib.ready).toBe(false);
  answer([{ id: 'chat-1', name: 'sheet.xlsx', type: 'application/octet-stream', size: 3 }, { id: 'chat-2', name: 'photo.png', type: 'image/png', size: 3 }]);
  await settle();
  expect(win.lib.ready).toBe(true);
  expect(seen).toEqual([3]);
});

it('turns ready without attachments when the chat list keeps failing or is not there', async () => {
  host();
  win.hyper.files.list = () => Promise.reject(new Error('Still loading'));
  // The waits between asks, run at once.
  const timeout = globalThis.setTimeout;
  const wait = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number, ...rest: unknown[]) =>
    timeout(run, ms === 500 ? 0 : ms, ...rest)) as never);
  try {
    await mount(hyper => { win.lib = hyper.useFiles(); return null; });
    await settle(60);
    expect(win.lib.ready).toBe(true);
    expect(win.lib.files).toEqual([]);
  } finally { wait.mockRestore(); }
});

it('turns ready when the host has no chat files at all', async () => {
  host();
  delete win.hyper.files;
  await mount(hyper => { win.lib = hyper.useFiles(); return null; });
  expect(win.lib.ready).toBe(true);
});
