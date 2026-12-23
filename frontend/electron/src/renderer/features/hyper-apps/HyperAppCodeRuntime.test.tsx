// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { HyperAppCodeRuntime } from './HyperAppCodeRuntime';
import { HyperAppRuntime } from './HyperAppRuntime';
import { parseHyperApp } from '@shared/HyperAppProgram';
import type { HyperAppSession } from './HyperAppSession';
const tr = (key: string) => key;
vi.mock('./HyperAppResources', () => ({ HyperAppResources: () => null }));
vi.mock('@/i18n', () => ({ useTr: () => ({ tr: (key: string) => tr(key) }) }));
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
