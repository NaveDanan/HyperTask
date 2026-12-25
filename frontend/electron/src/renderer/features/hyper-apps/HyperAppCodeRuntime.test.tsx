// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HyperAppCodeRuntime } from './HyperAppCodeRuntime';
import { HyperAppRuntime } from './HyperAppRuntime';
import { parseHyperApp } from '@shared/HyperAppProgram';
import type { HyperAppSession } from './HyperAppSession';
import type { HyperAppCapabilityEvent, HyperAppCapabilityOp } from '@shared/HyperAppCapabilities/HyperAppCapability';
const tr = (key: string) => key;
vi.mock('./HyperAppResources', () => ({ HyperAppResources: () => null }));
vi.mock('@/i18n', () => ({ useTr: () => ({ tr: (key: string) => tr(key) }), useI18nStore: (pick: (state: { locale: string }) => unknown) => pick({ locale: 'en-US' }) }));
afterEach(() => vi.unstubAllGlobals());
it('lets a draft read and mutate its private snapshot without changing saved values or opening host UI', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container), channel = crypto.randomUUID();
  const data = { hyperCodeStorage: { albums: [{ id: 'one' }, { id: 'two' }, { id: 'three' }], captions: { one: 'Family' } } };
  const before = JSON.stringify(data), change = vi.fn(), add = vi.fn();
  const session = { data, change, project: { tasks: [], projects: [], loading: false },
    files: { files: [], loading: false, failed: false, add, working: false } } as unknown as HyperAppSession;
  vi.stubGlobal('hypertask', { hyperApps: { openSandbox: vi.fn(async () => ({ ok: true, value: { url: 'hyper-app://sandbox/draft', channel } })) } });
  const source = JSON.stringify({ format: 'hyper-app-code', version: 1, name: 'Albums', subtitle: '', files: { 'index.html': '<main>Albums</main>' } });
  try {
    await act(async () => root.render(<HyperAppCodeRuntime source={source} session={session} locale="en-US" streaming />));
    const frame = container.querySelector('iframe')!, postMessage = vi.fn();
    Object.defineProperty(frame, 'contentWindow', { value: { postMessage } });
    const send = async (method: string, args = {}) => {
      await act(async () => { dispatchEvent(new MessageEvent('message', { origin: 'null', source: frame.contentWindow,
        data: { version: 1, channel, id: crypto.randomUUID(), method, args } })); await new Promise(resolve => setTimeout(resolve, 0)); });
      return postMessage.mock.calls.at(-1)?.[0];
    };
    expect((await send('storage.get', { key: 'albums' })).value).toHaveLength(3);
    await send('storage.set', { key: 'albums', value: [] });
    await send('storage.delete', { key: 'captions' });
    expect(change).not.toHaveBeenCalled();
    expect(JSON.stringify(data)).toBe(before);
    expect((await send('storage.get', { key: 'albums' })).value).toEqual([]);
    expect((await send('storage.get', { key: 'captions' })).value).toBeNull();
    expect((await send('files.pick')).ok).toBe(false);
    expect(add).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); container.remove(); }
});
it('renders legacy interactive widgets and isolates code apps while validating bridge writes', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container), channel = crypto.randomUUID();
  const change = vi.fn();
  const session = { data: {}, change, project: { tasks: [], projects: [], loading: false },
    files: { files: [], loading: false, failed: false, add: vi.fn(), working: false } } as unknown as HyperAppSession;
  const program = parseHyperApp('root = HyperApp("Legacy","clock","mint","",[note])\nnote = HyperNote("Notes","Write a note")');
  await act(async () => root.render(<HyperAppRuntime streaming={false} program={program} session={session} />));
  expect(container.querySelector('textarea')).not.toBeNull();
  const openSandbox = vi.fn(async () => ({ ok: true, value: { url: 'hyper-app://sandbox/example', channel } }));
  vi.stubGlobal('hypertask', { hyperApps: { openSandbox } });
  const source = JSON.stringify({ format: 'hyper-app-code', version: 1, name: 'Budget', subtitle: '', files: { 'index.html': '<main>Budget</main>' } });
  await act(async () => root.render(<HyperAppCodeRuntime source={source} session={session} locale="he" />));
  expect(openSandbox).toHaveBeenCalledTimes(1);
  await act(async () => root.render(<HyperAppCodeRuntime source={source} session={{ ...session }} locale="he" />));
  expect(openSandbox).toHaveBeenCalledTimes(1);
  const frame = container.querySelector('iframe')!;
  // happy-dom disables frame loading; provide the Window identity for host RPC tests.
  const child = { postMessage: vi.fn() } as unknown as Window;
  Object.defineProperty(frame, 'contentWindow', { value: child });
  await act(async () => { document.documentElement.dataset.theme = 'dark'; await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(openSandbox).toHaveBeenCalledTimes(1);
  expect(frame.src).toBe('hyper-app://sandbox/example');
  expect(vi.mocked(child.postMessage).mock.calls.at(-1)?.[0]).toMatchObject({ type: 'hyper-event', event: 'theme', mode: 'dark' });
  expect(container.querySelector('button')).toBeNull();
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
  expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
  // Unlike an HTML preview, an app may focus its own first field or canvas when it opens.
  expect(frame.getAttribute('allow')?.split(';').map(rule => rule.trim())).toContain('focus-without-user-activation *');
  expect(frame.src).toBe('hyper-app://sandbox/example');
  const message = { version: 1, channel, id: crypto.randomUUID(), method: 'storage.set', args: { key: 'captions', value: ['Family trip'] } };
  const send = async (origin: string, source: MessageEventSource | null, data: unknown) => act(async () => {
    dispatchEvent(new MessageEvent('message', { origin, source, data }));
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  await send('file://', frame.contentWindow, message);
  await send('null', window, message);
  expect(change).not.toHaveBeenCalled();
  await send('null', frame.contentWindow, message);
  expect(change).toHaveBeenCalledWith('hyperCodeStorage', { captions: ['Family trip'] });
  await send('null', frame.contentWindow, message);
  expect(change).toHaveBeenCalledOnce();
  await act(async () => root.render(<HyperAppCodeRuntime source={source} session={{ ...session, change: () => false }} locale="he" />));
  await send('null', frame.contentWindow, { ...message, id: crypto.randomUUID() });
  expect(vi.mocked(child.postMessage).mock.calls.at(-1)?.[0]).toMatchObject({ ok: false });
  await act(async () => root.unmount()); container.remove();
});
it('opens a version 3 app without reading its app.json as a kit manifest', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container), channel = crypto.randomUUID();
  const session = { data: {}, change: vi.fn(), project: { tasks: [], projects: [], loading: false },
    files: { files: [], loading: false, failed: false, add: vi.fn(), working: false } } as unknown as HyperAppSession;
  const openSandbox = vi.fn(async () => ({ ok: true, value: { url: 'hyper-app://sandbox/' + channel, channel } }));
  vi.stubGlobal('hypertask', { hyperApps: { openSandbox } });
  const source = JSON.stringify({ format: 'hyper-app-code', version: 3, name: 'Theatre', subtitle: '',
    files: { 'App.tsx': 'export default function App() { return null; }\n', 'app.json': '{"kit":2,"title":"app settings, not a kit manifest"}' } });
  try {
    await act(async () => root.render(<HyperAppCodeRuntime source={source} session={session} locale="en-US" />));
    expect(openSandbox).toHaveBeenCalledOnce();
    expect(container.querySelector('iframe')?.getAttribute('src')).toBe('hyper-app://sandbox/' + channel);
  } finally { await act(async () => root.unmount()); container.remove(); }
});
it('reports each assigned frame and channel to the theatre stage', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container), channels = [crypto.randomUUID(), crypto.randomUUID()];
  const session = { data: {}, change: vi.fn(), project: { tasks: [], projects: [], loading: false },
    files: { files: [], loading: false, failed: false, add: vi.fn(), working: false } } as unknown as HyperAppSession;
  const openSandbox = vi.fn(async () => { const channel = channels[openSandbox.mock.calls.length - 1]!; return { ok: true, value: { url: 'hyper-app://sandbox/' + channel, channel } }; });
  vi.stubGlobal('hypertask', { hyperApps: { openSandbox } });
  const source = JSON.stringify({ format: 'hyper-app-code', version: 3, name: 'Theatre', subtitle: '',
    files: { 'App.tsx': 'export default function App() { return null; }\n' } });
  const onFrame = vi.fn();
  try {
    await act(async () => root.render(<HyperAppCodeRuntime source={source} session={session} locale="en-US" onFrame={onFrame} />));
    const frame = container.querySelector('iframe')!;
    expect(onFrame).toHaveBeenCalledExactlyOnceWith(frame, channels[0]);
    await act(async () => root.render(<HyperAppCodeRuntime source={source} session={session} locale="he" onFrame={onFrame} />));
    expect(onFrame).toHaveBeenLastCalledWith(frame, channels[1]);
    expect(onFrame).toHaveBeenCalledTimes(2);
  } finally { await act(async () => root.unmount()); container.remove(); }
});

describe('capability calls from the frame', () => {
  const v3 = JSON.stringify({ format: 'hyper-app-code', version: 3, name: 'Saver', subtitle: '', files: { 'App.tsx': 'export default function App() { return null; }\n' } });
  const v1 = JSON.stringify({ format: 'hyper-app-code', version: 1, name: 'Saver', subtitle: '', files: { 'index.html': '<main>Saver</main>' } });
  const identity = { id: 'app-1', name: 'Saver', mode: 'saved' as const, workspaceId: 'ws-1' };
  async function mount(source: string, options: { app?: typeof identity; listProjectFiles?: () => Promise<unknown> } = {}) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.createElement('div'); document.body.append(container);
    const root = createRoot(container), channel = crypto.randomUUID();
    const listeners = new Set<(event: HyperAppCapabilityEvent) => void>();
    const capability = vi.fn(async (op: HyperAppCapabilityOp) => {
      if (op.op === 'open') return { ok: true, value: { session: 's1' } };
      if (op.op === 'call') return { ok: true, value: { saved: true, name: 'a.txt' }, blobs: [] };
      return { ok: true, value: true };
    });
    const onCapability = vi.fn((listener: (event: HyperAppCapabilityEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; });
    const openSandbox = vi.fn(async () => ({ ok: true, value: { url: 'hyper-app://sandbox/' + channel, channel } }));
    vi.stubGlobal('hypertask', { hyperApps: { openSandbox, capability, onCapability }, hyperBots: { listProjectFiles: options.listProjectFiles ?? vi.fn() } });
    const session = { data: {}, change: vi.fn(), project: { tasks: [], projects: [], loading: false, project: { id: 'p1' } },
      files: { files: [], loading: false, failed: false, add: vi.fn(), working: false } } as unknown as HyperAppSession;
    await act(async () => root.render(<HyperAppCodeRuntime source={source} session={session} locale="en-US" app={options.app} />));
    const frame = container.querySelector('iframe')!, postMessage = vi.fn();
    Object.defineProperty(frame, 'contentWindow', { value: { postMessage } });
    const send = async (method: string, args: unknown = {}, id = crypto.randomUUID()) => {
      await act(async () => {
        dispatchEvent(new MessageEvent('message', { origin: 'null', source: frame.contentWindow, data: { version: 1, channel, id, method, args } }));
        await new Promise(resolve => setTimeout(resolve, 0));
      });
      return id;
    };
    const replyTo = (id: string) => postMessage.mock.calls.map(call => call[0]).find(message => message?.id === id);
    const emit = async (event: HyperAppCapabilityEvent) => act(async () => { for (const listener of listeners) listener(event); });
    const unmount = async () => { await act(async () => root.unmount()); container.remove(); };
    return { container, capability, postMessage, send, replyTo, emit, unmount, channel };
  }

  it('forwards a version 3 app call to main and posts the reply back', async () => {
    const t = await mount(v3, { app: identity });
    try {
      expect(t.capability).toHaveBeenCalledWith({ op: 'open', appId: 'app-1', name: 'Saver', workspaceId: 'ws-1', locale: 'en-US' });
      const id = await t.send('files.save', { name: 'a.txt' });
      expect(t.capability).toHaveBeenCalledWith(expect.objectContaining({ op: 'call', session: 's1', id, mode: 'saved', method: 'files.save', args: { name: 'a.txt' }, blobs: [] }));
      expect(t.replyTo(id)).toEqual({ version: 1, channel: t.channel, id, ok: true, value: { saved: true, name: 'a.txt' } });
      // The host's consent bar appears above the frame for an ask, in the host page.
      await t.emit({ type: 'ask', session: 's1', ask: 'a1', card: { title: { key: 'hyperApps.cap.files.name' } } });
      // (The test translator returns keys, which card text hides as unknown, so the host's own labels show.)
      expect(t.container.querySelector('[role=alertdialog]')?.textContent).toContain('hyperApps.access.allow');
    } finally { await t.unmount(); }
    expect(t.capability).toHaveBeenCalledWith({ op: 'close', session: 's1' });
  });

  it('answers unavailable for version 1 apps and for frames without an app identity', async () => {
    for (const [source, app] of [[v1, identity], [v3, undefined]] as const) {
      const t = await mount(source, { app });
      try {
        const id = await t.send('files.save', { name: 'a.txt' });
        expect(t.replyTo(id)).toEqual({ version: 1, channel: t.channel, id, ok: false, error: 'unavailable' });
        expect(t.capability.mock.calls.filter(call => call[0].op === 'call')).toEqual([]);
        expect(t.container.querySelector('.ha-cap-bar')).toBeNull();
      } finally { await t.unmount(); }
    }
  });

  it('answers a request with a valid channel and id but invalid args instead of dropping it', async () => {
    const t = await mount(v1);
    try {
      const bad = await t.send('storage.get', { key: '' });
      expect(t.replyTo(bad)).toEqual({ version: 1, channel: t.channel, id: bad, ok: false, error: 'badRequest' });
      const name = await t.send('Not A Method', {});
      expect(t.replyTo(name)).toMatchObject({ id: name, ok: false, error: 'badRequest' });
    } finally { await t.unmount(); }
  });

  it('keeps a pending reply across a theme switch', async () => {
    let finish!: (value: unknown) => void;
    const listProjectFiles = vi.fn(() => new Promise(resolve => { finish = resolve; }));
    const t = await mount(v1, { listProjectFiles });
    try {
      const id = await t.send('project.files');
      expect(listProjectFiles).toHaveBeenCalledOnce();
      await act(async () => { document.documentElement.dataset.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; await new Promise(resolve => setTimeout(resolve, 0)); });
      expect(t.postMessage.mock.calls.at(-1)?.[0]).toMatchObject({ type: 'hyper-event', event: 'theme' });
      await act(async () => { finish({ ok: true, value: [{ name: 'plan.md' }] }); await new Promise(resolve => setTimeout(resolve, 0)); });
      expect(t.replyTo(id)).toEqual({ version: 1, channel: t.channel, id, ok: true, value: [{ name: 'plan.md' }] });
    } finally { await t.unmount(); delete document.documentElement.dataset.theme; }
  });

  it('answers a second file pick with busy while the first is open in a version 3 app', async () => {
    const t = await mount(v3, { app: identity });
    try {
      const first = await t.send('files.pick');
      expect(t.replyTo(first)).toBeUndefined();
      const second = await t.send('files.pick');
      expect(t.replyTo(second)).toEqual({ version: 1, channel: t.channel, id: second, ok: false, error: 'busy' });
    } finally { await t.unmount(); }
  });

  it('keeps version 1 requests in order behind an open file pick', async () => {
    const t = await mount(v1);
    try {
      const first = await t.send('files.pick');
      const context = await t.send('context');
      const second = await t.send('files.pick');
      expect([t.replyTo(first), t.replyTo(context), t.replyTo(second)]).toEqual([undefined, undefined, undefined]);
    } finally { await t.unmount(); }
  });
});
it('keeps the frame when a revision starts streaming and reloads it when the app is writable again', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container), channel = crypto.randomUUID();
  const change = vi.fn(() => true);
  const session = { data: { hyperCodeStorage: { habits: [{ id: 'one' }] } }, change, project: { tasks: [], projects: [], loading: false },
    files: { files: [], loading: false, failed: false, add: vi.fn(), working: false } } as unknown as HyperAppSession;
  const openSandbox = vi.fn(async () => ({ ok: true, value: { url: 'hyper-app://sandbox/' + channel, channel } }));
  vi.stubGlobal('hypertask', { hyperApps: { openSandbox } });
  const source = JSON.stringify({ format: 'hyper-app-code', version: 3, name: 'Habits', subtitle: '',
    files: { 'App.tsx': 'export default function App() { return null; }\n' } });
  const render = (writable: boolean) => act(async () => root.render(<HyperAppCodeRuntime source={source} session={{ ...session }} locale="en-US" streaming={!writable} writable={writable} />));
  try {
    await render(true);
    const frame = container.querySelector('iframe')!, postMessage = vi.fn();
    Object.defineProperty(frame, 'contentWindow', { value: { postMessage } });
    const send = async (method: string, args = {}) => {
      await act(async () => { dispatchEvent(new MessageEvent('message', { origin: 'null', source: frame.contentWindow,
        data: { version: 1, channel, id: crypto.randomUUID(), method, args } })); await new Promise(resolve => setTimeout(resolve, 0)); });
      return postMessage.mock.calls.at(-1)?.[0];
    };
    // The person saves another habit before the revision starts.
    session.data = { hyperCodeStorage: { habits: [{ id: 'one' }, { id: 'two' }] } };
    await render(true);
    await render(false);
    expect(openSandbox).toHaveBeenCalledOnce();
    expect(container.querySelector('iframe')).toBe(frame);
    // While the revision streams, the shown app reads the saved data and writes only to a draft.
    expect((await send('storage.get', { key: 'habits' })).value).toEqual([{ id: 'one' }, { id: 'two' }]);
    await send('storage.set', { key: 'habits', value: [] });
    expect(change).not.toHaveBeenCalled();
    expect((await send('storage.get', { key: 'habits' })).value).toEqual([]);
    await render(true);
    expect(openSandbox).toHaveBeenCalledTimes(2);
  } finally { await act(async () => root.unmount()); container.remove(); }
});
it('fails a saved-data write that waited in the queue while a revision started', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container), channel = crypto.randomUUID();
  const change = vi.fn(() => true);
  let open!: (value: unknown) => void;
  const openProjectFile = vi.fn(() => new Promise(resolve => { open = resolve; }));
  const session = { data: { hyperCodeStorage: { notes: 'a' } }, change, project: { tasks: [], projects: [], loading: false, project: { id: 'p1', name: 'P' } },
    files: { files: [], loading: false, failed: false, add: vi.fn(), working: false } } as unknown as HyperAppSession;
  const openSandbox = vi.fn(async () => ({ ok: true, value: { url: 'hyper-app://sandbox/' + channel, channel } }));
  vi.stubGlobal('hypertask', { hyperApps: { openSandbox }, hyperBots: { openProjectFile } });
  const source = JSON.stringify({ format: 'hyper-app-code', version: 1, name: 'Notes', subtitle: '', files: { 'index.html': '<main>Notes</main>' } });
  const render = (writable: boolean) => act(async () => root.render(<HyperAppCodeRuntime source={source} session={{ ...session }} locale="en-US" streaming={!writable} writable={writable} />));
  try {
    await render(true);
    const frame = container.querySelector('iframe')!, postMessage = vi.fn();
    Object.defineProperty(frame, 'contentWindow', { value: { postMessage } });
    const post = (id: string, method: string, args = {}) => act(async () => { dispatchEvent(new MessageEvent('message', { origin: 'null', source: frame.contentWindow,
      data: { version: 1, channel, id, method, args } })); await new Promise(resolve => setTimeout(resolve, 0)); });
    // Versions 1 and 2 answer in order, so the write waits behind a slow read of a project file.
    const write = crypto.randomUUID();
    await post(crypto.randomUUID(), 'project.read', { name: 'a.txt' });
    await post(write, 'storage.set', { key: 'notes', value: 'b' });
    expect(openProjectFile).toHaveBeenCalledOnce();
    await render(false);
    await act(async () => { open({ ok: false }); await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(change).not.toHaveBeenCalled();
    expect(postMessage.mock.calls.map(call => call[0]).find(reply => reply.id === write)).toMatchObject({ ok: false });
  } finally { await act(async () => root.unmount()); container.remove(); }
});
