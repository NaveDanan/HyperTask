// @vitest-environment happy-dom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const toasts = vi.hoisted(() => [] as string[]);
vi.mock('../HyperTheatreOverlayStore', () => ({ hyperToast: (text: string) => { toasts.push(text); } }));
const { useReminders } = await import('./HyperAppSdkReminders');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
type Reminders = ReturnType<typeof useReminders>;
type Invoke = (method: string, args: any) => Promise<unknown>;
const win = window as unknown as { hyper?: { invoke: Invoke; on(event: string, listener: (data: unknown) => void): () => void } };

let root: Root, reminders!: Reminders, invoke: ReturnType<typeof vi.fn<Invoke>>;
let listeners: Map<string, (data: unknown) => void>;
let stored: { key: string; at: number; title: string }[];
function Probe() { reminders = useReminders(); return null; }
const refuse = (code: string) => Promise.reject(Object.assign(new Error(code), { code }));

beforeEach(async () => {
  toasts.length = 0; stored = []; listeners = new Map();
  invoke = vi.fn<Invoke>(async (method, args) => {
    if (method === 'remind.list') return stored.map(item => ({ ...item }));
    if (method === 'remind.set') { stored = [...stored.filter(item => item.key !== args.key), { key: args.key, at: args.at, title: args.title }]; return true; }
    if (method === 'remind.cancel') { const before = stored.length; stored = stored.filter(item => item.key !== args.key); return before - stored.length; }
    return null;
  });
  win.hyper = { invoke, on: (event, listener) => { listeners.set(event, listener); return () => listeners.delete(event); } };
  root = createRoot(document.createElement('div'));
  await act(async () => { root.render(React.createElement(Probe)); });
});
afterEach(async () => { await act(async () => { root.unmount(); }); delete win.hyper; vi.useRealTimers(); });

it('reads the app’s reminders, sets one from a Date and removes it', async () => {
  expect(reminders).toMatchObject({ items: [], ready: true });
  const at = new Date(Date.now() + 60 * 60_000);
  let ok!: boolean;
  await act(async () => { ok = await reminders.set('rent', { at, title: 'Pay rent', body: '  ', repeat: 'monthly' }); });
  expect(ok).toBe(true);
  expect(invoke).toHaveBeenCalledWith('remind.set', { key: 'rent', at: at.getTime(), title: 'Pay rent', repeat: 'monthly' }, undefined);
  expect(reminders.items).toEqual([{ key: 'rent', at: at.getTime(), title: 'Pay rent' }]);
  await act(async () => { ok = await reminders.remove('rent'); });
  expect(ok).toBe(true);
  expect(invoke).toHaveBeenLastCalledWith('remind.list', {}, undefined);
  expect(reminders.items).toEqual([]);
  expect(toasts).toEqual([]);
});

it('resolves false after a message when the host refuses, and for a time it cannot read', async () => {
  invoke.mockImplementationOnce(() => refuse('tooManyReminders'));
  let ok!: boolean;
  await act(async () => { ok = await reminders.set('a', { at: Date.now() + 1000, title: 'A' }); });
  expect(ok).toBe(false);
  await act(async () => { ok = await reminders.set('a', { at: 'not a date', title: 'A' }); });
  expect(ok).toBe(false);
  // The checkers' stand-in answers null for what the host would refuse.
  invoke.mockImplementationOnce(async () => null);
  await act(async () => { ok = await reminders.set('a', { at: Date.now() + 1000, title: 'A' }); });
  expect(ok).toBe(false);
  invoke.mockImplementationOnce(() => refuse('cancelled'));
  await act(async () => { ok = await reminders.set('a', { at: Date.now() + 1000, title: 'A' }); });
  expect(ok).toBe(false);
  invoke.mockImplementationOnce(() => refuse('dismissed'));
  await act(async () => { ok = await reminders.set('a', { at: Date.now() + 1000, title: 'A' }); });
  expect(ok).toBe(false);
  expect(toasts).toEqual([
    'This app already has 50 reminders. Remove one first.', 'Pick a time in the future, at most 5 years ahead.', 'Something went wrong. Try again.',
  ]);
});

it('reads again when another window changes them, and after the soonest one comes due', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  stored = [{ key: 'x', at: Date.now() + 5000, title: 'X' }];
  await act(async () => { listeners.get('remind.changed')!(null); });
  expect(reminders.items).toHaveLength(1);
  stored = [];
  const reads = invoke.mock.calls.filter(([method]) => method === 'remind.list').length;
  await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
  expect(invoke.mock.calls.filter(([method]) => method === 'remind.list').length).toBe(reads + 1);
  expect(reminders.items).toEqual([]);
});

it('keeps reading while a due reminder waits for room', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  stored = [{ key: 'held', at: Date.now() - 1000, title: 'Held' }];
  await act(async () => { listeners.get('remind.changed')!(null); });
  const reads = () => invoke.mock.calls.filter(([method]) => method === 'remind.list').length;
  const before = reads();
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(reads()).toBe(before + 2);
  stored = [];
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(reminders.items).toEqual([]);
});

it('shows no reminders where the host does not serve them', async () => {
  invoke.mockImplementation(() => refuse('notInPreview'));
  await act(async () => { listeners.get('remind.changed')!(null); });
  expect(reminders).toMatchObject({ items: [], ready: true });
  expect(toasts).toEqual([]);
});
