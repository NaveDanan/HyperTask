// @vitest-environment happy-dom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const toasts = vi.hoisted(() => [] as string[]);
vi.mock('../HyperTheatreOverlayStore', () => ({ hyperToast: (text: string) => { toasts.push(text); } }));
const { useAI } = await import('./HyperAppSdkAi');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
type AI = ReturnType<typeof useAI>;
type Invoke = (method: string, args: any, options: { signal: AbortSignal; onEvent(data: unknown): void }) => Promise<unknown>;
const win = window as unknown as { hyper?: { invoke: Invoke; ai?: { run(): void } } };

let root: Root, ai!: AI, invoke: ReturnType<typeof vi.fn<Invoke>>;
function Probe() { ai = useAI(); return null; }
beforeEach(async () => {
  toasts.length = 0;
  invoke = vi.fn<Invoke>();
  win.hyper = { invoke, ai: { run() {} } };
  root = createRoot(document.createElement('div'));
  await act(async () => { root.render(React.createElement(Probe)); });
});
afterEach(async () => { await act(async () => { root.unmount(); }); delete win.hyper; });

it('asks with the material as JSON, streams partial text and resolves the answer', async () => {
  let stream!: (data: unknown) => void, finish!: (value: unknown) => void;
  invoke.mockImplementation((_method, _args, options) => { stream = options.onEvent; return new Promise(resolve => { finish = resolve; }); });
  let answer!: Promise<string | null>;
  await act(async () => { answer = ai.ask('  Summarise  ', { input: { when: new Date(Date.UTC(2025, 0, 2)), skip: () => 1 } }); });
  expect(invoke).toHaveBeenCalledWith('ai.run', { prompt: 'Summarise', input: { when: '2025-01-02T00:00:00.000Z' } }, expect.anything());
  expect(ai.busy).toBe(true);
  await act(async () => { stream('Hel'); });
  expect(ai.partial).toBe('Hel');
  await act(async () => { finish('Hello'); });
  expect(await answer).toBe('Hello');
  expect(ai).toMatchObject({ busy: false, partial: 'Hello', available: true });
  expect(toasts).toEqual([]);
});

it('extracts in a shape and resolves null after a message when the host refuses', async () => {
  invoke.mockResolvedValueOnce({ total: 3 }).mockRejectedValueOnce(Object.assign(new Error('budget'), { code: 'budget' }));
  let first!: unknown, second!: unknown;
  await act(async () => { first = await ai.extract('Total?', { total: 'number' }); });
  expect(invoke.mock.calls[0]![1]).toEqual({ prompt: 'Total?', shape: { total: 'number' } });
  expect(first).toEqual({ total: 3 });
  await act(async () => { second = await ai.extract('Total?', { total: 'number' }); });
  expect(second).toBeNull();
  expect(toasts).toEqual(['This app has made many AI requests just now. Try again in a few minutes.']);
});

it('stops quietly: the call is aborted and resolves null without a message', async () => {
  invoke.mockImplementation((_method, _args, options) => new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { code: 'cancelled' })))));
  let answer!: Promise<string | null>;
  await act(async () => { answer = ai.ask('Hi'); });
  await act(async () => { ai.stop(); });
  expect(await answer).toBeNull();
  expect(invoke.mock.calls[0]![2].signal.aborted).toBe(true);
  expect(ai.busy).toBe(false);
  expect(toasts).toEqual([]);
});

it('checks the limits before sending', async () => {
  let results: unknown[] = [];
  await act(async () => {
    results = [await ai.ask('x'.repeat(20_001)), await ai.ask('Hi', { input: 'y'.repeat(200_001) }), await ai.ask('Hi', { images: [1, 2, 3, 4, 5] }), await ai.ask('   ')];
  });
  expect(results).toEqual([null, null, null, null]);
  expect(invoke).not.toHaveBeenCalled();
  expect(toasts).toEqual([
    'This is too much for one AI request. Send less text or fewer images.', 'This is too much for one AI request. Send less text or fewer images.',
    'Send at most 4 images in one AI request.', 'The app sent an AI request that HyperTask could not use.',
  ]);
});

it('stops running requests when the component goes away, and reports when AI is not served', async () => {
  invoke.mockImplementation((_method, _args, options) => new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { code: 'cancelled' })))));
  let answer!: Promise<string | null>;
  await act(async () => { answer = ai.ask('Hi'); });
  await act(async () => { root.unmount(); });
  expect(await answer).toBeNull();
  delete win.hyper!.ai;
  root = createRoot(document.createElement('div'));
  await act(async () => { root.render(React.createElement(Probe)); });
  expect(ai.available).toBe(false);
});
