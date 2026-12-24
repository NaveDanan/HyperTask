// @vitest-environment happy-dom
// The client defines `window.hyper` once per window, so the version 3 client (served methods given) has its own file.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { hyperAppClient } from './HyperAppKit';

type Hyper = {
  invoke(method: string, args?: unknown, options?: { signal?: AbortSignal; onEvent?: (data: unknown) => void }): Promise<unknown>;
  on(event: string, listener: (value: unknown) => void): () => void;
  files: { save(args: { name: string; data: Blob }): Promise<unknown>; list(): Promise<unknown> };
  vision: { cutout(args: { data: Blob }): Promise<unknown> };
  context(): Promise<unknown>;
};
const parentWindow = { postMessage: vi.fn() } as unknown as Window;
const posted = () => vi.mocked(parentWindow.postMessage).mock.calls;
const channel = crypto.randomUUID();
let hyper: Hyper, first: unknown[] = [], firstCount = 0;

beforeAll(() => {
  vi.useFakeTimers();
  vi.stubGlobal('parent', parentWindow);
  // happy-dom has no iterable document.images; the client's diagnostic summary reads it after 1.2 s.
  Object.defineProperty(document, 'images', { configurable: true, value: [] });
  hyperAppClient(channel, 'null', undefined, false, ['files.save', 'vision.cutout', 'files.list', 'hasOwnProperty.x', 'files.toString']);
  hyper = (window as unknown as { hyper: Hyper }).hyper;
  // Mock calls are cleared before each test, so keep what was posted while the client started.
  first = posted()[0]; firstCount = posted().filter(call => (call[0] as { type?: string }).type === 'hyper-app-gesture-port').length;
});
afterAll(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const fromHost = (data: unknown) => dispatchEvent(new MessageEvent('message', { source: parentWindow, origin: 'null', data }));
const lastRequest = () => posted().at(-1)![0] as { version: number; channel: string; id: string; method: string; args: unknown };
type HyperError = Error & { code?: string };
const unexpected = (): HyperError => { throw new Error('expected a rejection'); };
const settled = async <T,>(promise: Promise<T>) => {
  let state: { done: false } | { done: true; value?: T; error?: unknown } = { done: false };
  promise.then(value => { state = { done: true, value }; }, error => { state = { done: true, error }; });
  for (let i = 0; i < 5; i++) await Promise.resolve();
  return state;
};

it('hands the host a gesture port before any app code and exposes the capability methods', () => {
  const [message, target, transfer] = first as [unknown, string, unknown[]];
  expect(message).toEqual({ type: 'hyper-app-gesture-port', channel });
  expect(target).toBe('*');
  expect(transfer).toHaveLength(1);
  // A port (the environment's MessageChannel may not share happy-dom's MessagePort class).
  const port = transfer[0] as MessagePort;
  expect(typeof port.postMessage).toBe('function');
  expect(typeof port.close).toBe('function');
  expect(typeof hyper.invoke).toBe('function');
  expect(typeof hyper.files.save).toBe('function');
  expect(typeof hyper.vision.cutout).toBe('function');
  expect(firstCount).toBe(1);
});

it('adds one function per served method without replacing the original bridge or Object members', async () => {
  expect(Object.keys(hyper.files).sort()).toEqual(['list', 'pick', 'read', 'save']);
  const list = hyper.files.list();
  expect(lastRequest().method).toBe('files.list');
  // A served name that collides with a legacy key keeps the legacy call and its 30 s timer.
  vi.advanceTimersByTime(30_001);
  expect((await list.then(unexpected, (reason: HyperError) => reason)).message).toBe('Host request timed out.');
  expect(Object.hasOwn(hyper.files, 'toString')).toBe(false);
  const save = hyper.files.save({ name: 'a.txt', data: new Blob(['a']) });
  expect(lastRequest()).toMatchObject({ method: 'files.save', args: { name: 'a.txt' } });
  fromHost({ version: 1, channel, id: lastRequest().id, ok: true, value: { saved: true } });
  expect(await save).toEqual({ saved: true });
});

it('waits for the host with no client timer and resolves on the matching reply', async () => {
  const call = hyper.invoke('files.save', { name: 'a.txt' });
  const request = lastRequest();
  expect(request).toMatchObject({ version: 1, channel, method: 'files.save', args: { name: 'a.txt' } });
  vi.advanceTimersByTime(60_000);
  expect(await settled(call)).toEqual({ done: false });
  fromHost({ version: 1, channel, id: crypto.randomUUID(), ok: true, value: 'other call' });
  fromHost({ version: 1, channel: crypto.randomUUID(), id: request.id, ok: true, value: 'other channel' });
  expect(await settled(call)).toEqual({ done: false });
  fromHost({ version: 1, channel, id: request.id, ok: true, value: { saved: true, name: 'a.txt' } });
  expect(await call).toEqual({ saved: true, name: 'a.txt' });
});

it('rejects with an Error that carries the host code', async () => {
  const call = hyper.files.save({ name: 'a.txt', data: new Blob(['x']) });
  const request = lastRequest();
  expect(request.method).toBe('files.save');
  expect((request.args as { data: unknown }).data).toBeInstanceOf(Blob);
  fromHost({ version: 1, channel, id: request.id, ok: false, error: 'needsClick' });
  const error = await call.then(unexpected, (reason: HyperError) => reason);
  expect(error).toBeInstanceOf(Error);
  expect(error.code).toBe('needsClick');

  const cutout = hyper.vision.cutout({ data: new Blob(['y']) });
  const second = lastRequest();
  expect(second.method).toBe('vision.cutout');
  fromHost({ version: 1, channel, id: second.id, ok: false });
  expect((await cutout.then(unexpected, (reason: HyperError) => reason)).code).toBe('failed');
});

it('asks the host to cancel when the signal aborts, and rejects as cancelled', async () => {
  const controller = new AbortController();
  const call = hyper.invoke('files.save', {}, { signal: controller.signal });
  const request = lastRequest();
  controller.abort();
  const cancel = lastRequest();
  expect(cancel).toMatchObject({ version: 1, channel, method: 'host.cancel', args: { id: request.id } });
  expect(cancel.id).not.toBe(request.id);
  const error = await call.then(unexpected, (reason: HyperError) => reason);
  expect(error.code).toBe('cancelled');
  expect(error.name).toBe('AbortError');
  // A late reply for the cancelled call is ignored.
  fromHost({ version: 1, channel, id: request.id, ok: true, value: 1 });

  const before = posted().length;
  const aborted = new AbortController(); aborted.abort();
  expect((await hyper.invoke('files.save', {}, { signal: aborted.signal }).then(unexpected, (reason: HyperError) => reason)).code).toBe('cancelled');
  expect(posted()).toHaveLength(before);
});

it('routes progress to its call and other events to listeners', async () => {
  const onEvent = vi.fn();
  const call = hyper.invoke('files.save', {}, { onEvent });
  const request = lastRequest();
  const listener = vi.fn(), progressListener = vi.fn();
  const off = hyper.on('done', listener); hyper.on('progress', progressListener);
  fromHost({ type: 'hyper-event', channel, event: 'progress', id: request.id, data: { step: 1 } });
  fromHost({ type: 'hyper-event', channel, event: 'progress', id: crypto.randomUUID(), data: { step: 2 } });
  expect(onEvent).toHaveBeenCalledExactlyOnceWith({ step: 1 });
  expect(progressListener).not.toHaveBeenCalled();
  fromHost({ type: 'hyper-event', channel, event: 'done', data: { count: 3 } });
  fromHost({ type: 'hyper-event', channel: crypto.randomUUID(), event: 'done', data: { count: 4 } });
  expect(listener).toHaveBeenCalledExactlyOnceWith({ count: 3 });
  off();
  fromHost({ type: 'hyper-event', channel, event: 'done', data: { count: 5 } });
  expect(listener).toHaveBeenCalledOnce();
  fromHost({ version: 1, channel, id: request.id, ok: true, value: true });
  expect(await call).toBe(true);
});

it('still applies the theme', () => {
  const theme = vi.fn();
  hyper.on('theme', theme);
  fromHost({ type: 'hyper-event', channel, event: 'theme', mode: 'dark', color: 'mint' });
  expect(document.documentElement.dataset.theme).toBe('dark');
  expect(document.documentElement.dataset.color).toBe('mint');
  expect(theme).toHaveBeenCalledWith({ mode: 'dark', color: 'mint' });
});

it('keeps the legacy 30 second timer for the original bridge methods', async () => {
  const context = hyper.context();
  vi.advanceTimersByTime(30_001);
  expect((await context.then(unexpected, (reason: HyperError) => reason)).message).toBe('Host request timed out.');
});

describe('the served list decides the surface', () => {
  /** Installs another client on a stand-in window, so this file's own client stays in place. */
  const install = (served?: readonly string[]) => {
    const target = {} as Record<string, unknown>, sink = { postMessage: vi.fn() } as unknown as Window;
    vi.stubGlobal('window', target); vi.stubGlobal('parent', sink);
    try { hyperAppClient(crypto.randomUUID(), 'null', undefined, false, served); }
    finally { vi.stubGlobal('window', globalThis); vi.stubGlobal('parent', parentWindow); }
    const types = vi.mocked(sink.postMessage).mock.calls.map(call => (call[0] as { type?: string }).type);
    return { hyper: target.hyper as Record<string, any>, ports: types.filter(type => type === 'hyper-app-gesture-port').length };
  };
  it('serves only the methods named: files.save without vision', () => {
    const { hyper: api, ports } = install(['files.save']);
    expect(typeof api.files.save).toBe('function');
    expect(api.vision).toBeUndefined();
    expect(typeof api.invoke).toBe('function');
    expect(ports).toBe(1);
  });
  it('treats an empty list as version 3 and undefined as versions 1 and 2', () => {
    const empty = install([]);
    expect(typeof empty.hyper.invoke).toBe('function');
    expect(empty.hyper.files.save).toBeUndefined();
    expect(empty.ports).toBe(1);
    const classic = install(undefined);
    expect(classic.hyper.invoke).toBeUndefined();
    expect(Object.keys(classic.hyper.files).sort()).toEqual(['list', 'pick', 'read']);
    expect(classic.ports).toBe(0);
  });
});
