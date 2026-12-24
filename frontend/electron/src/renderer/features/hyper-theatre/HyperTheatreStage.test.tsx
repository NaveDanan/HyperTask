// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HyperAppSession } from '@/features/hyper-apps/HyperAppSession';
import { HYPER_THEATRE_ERROR_LIMIT } from '@shared/HyperTheatre/HyperTheatreMessages';
import { HYPER_THEATRE_SWAP_MS, HyperTheatreStage } from './HyperTheatreStage';
import type { HyperTheatreFocus } from './HyperTheatreStudio';

const app = (text: string) => JSON.stringify({ format: 'hyper-app-code', version: 3, name: 'Stage', subtitle: '',
  files: { 'App.tsx': `export default function App() { return <p>${text}</p>; }\n` } });
const session = { data: {}, change: vi.fn(), project: { tasks: [], projects: [], loading: false },
  files: { files: [], loading: false, failed: false, add: vi.fn(), working: false } } as unknown as HyperAppSession;

let opened: { channel: string; source: string }[];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  opened = [];
  vi.stubGlobal('hypertask', { hyperApps: { openSandbox: vi.fn(async ({ source }: { source: string }) => {
    const channel = crypto.randomUUID(); opened.push({ channel, source });
    return { ok: true, value: { url: 'hyper-app://sandbox/' + channel, channel } };
  }) } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function mount() {
  const container = document.createElement('div'); container.className = 'hyper-apps'; document.body.append(container);
  const root = createRoot(container);
  const windows = new Map<HTMLIFrameElement, { postMessage: ReturnType<typeof vi.fn> }>();
  // happy-dom does not load frames; give each iframe a stable Window identity once it exists.
  const frames = () => [...container.querySelectorAll('iframe')].map(frame => {
    if (!windows.has(frame)) { const child = { postMessage: vi.fn() }; windows.set(frame, child); Object.defineProperty(frame, 'contentWindow', { value: child, configurable: true }); }
    return { frame, child: windows.get(frame)!, channel: frame.src.slice('hyper-app://sandbox/'.length) };
  });
  const post = (source: unknown, data: unknown, origin = 'null') => act(async () => {
    dispatchEvent(new MessageEvent('message', { origin, source: source as MessageEventSource, data }));
  });
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  return { container, root, frames, post, settle, done: () => { act(() => root.unmount()); container.remove(); } };
}

it('loads the next streaming take hidden and swaps it in on ready, so the preview never goes blank', async () => {
  const { container, root, frames, post, settle, done } = mount();
  try {
    await act(async () => root.render(<HyperTheatreStage source={app('one')} session={session} locale="en-US" streaming writable={false} />));
    await settle();
    const [first] = frames();
    expect(frames()).toHaveLength(1);
    await act(async () => root.render(<HyperTheatreStage source={app('two')} session={session} locale="en-US" streaming writable={false} />));
    await settle();
    const [, second] = frames();
    expect(second).toBeDefined();
    const pending = container.querySelector('.ht-layer[data-pending]')!;
    expect(pending.contains(second!.frame)).toBe(true);
    expect(pending.getAttribute('aria-hidden')).toBe('true');
    expect(pending.hasAttribute('inert')).toBe(true);
    // A ready from another window, the wrong origin or another channel does not swap.
    await post(first!.child, { type: 'hyper-theatre-ready', channel: second!.channel });
    await post(second!.child, { type: 'hyper-theatre-ready', channel: second!.channel }, 'file://');
    await post(second!.child, { type: 'hyper-theatre-ready', channel: first!.channel });
    expect(frames()).toHaveLength(2);
    await post(second!.child, { type: 'hyper-theatre-ready', channel: second!.channel });
    expect(frames()).toHaveLength(1);
    expect(frames()[0]!.frame).toBe(second!.frame);
    expect(container.querySelector('[data-pending]')).toBeNull();
  } finally { done(); }
});

it('swaps after five seconds when the next take never reports ready', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { root, frames, done } = mount();
  try {
    await act(async () => root.render(<HyperTheatreStage source={app('one')} session={session} locale="en-US" streaming writable={false} />));
    await act(async () => root.render(<HyperTheatreStage source={app('two')} session={session} locale="en-US" streaming writable={false} />));
    await act(async () => { await Promise.resolve(); });
    expect(frames()).toHaveLength(2);
    const second = frames()[1]!.frame;
    await act(async () => { vi.advanceTimersByTime(HYPER_THEATRE_SWAP_MS - 1); });
    expect(frames()).toHaveLength(2);
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(frames().map(entry => entry.frame)).toEqual([second]);
  } finally { done(); }
});

it('uses one instance when writable', async () => {
  const { root, frames, settle, done } = mount();
  try {
    await act(async () => root.render(<HyperTheatreStage source={app('one')} session={session} locale="en-US" />));
    await settle();
    const [first] = frames();
    await act(async () => root.render(<HyperTheatreStage source={app('two')} session={session} locale="en-US" />));
    await settle();
    expect(frames()).toHaveLength(1);
    expect(frames()[0]!.frame).toBe(first!.frame);
    expect(opened.at(-1)?.source).toBe(app('two'));
  } finally { done(); }
});

it('counts runtime errors against the limit and hands them to Fix it', async () => {
  const { container, root, frames, post, settle, done } = mount();
  const onFix = vi.fn();
  try {
    await act(async () => root.render(<HyperTheatreStage source={app('one')} session={session} locale="en-US" onFix={onFix} />));
    await settle();
    const [{ child, channel }] = frames() as [ReturnType<typeof frames>[number]];
    await post(window, { type: 'hyper-theatre-error', channel, message: 'Spoofed' });
    expect(container.querySelector('.ht-fix')).toBeNull();
    await post(child, { type: 'hyper-theatre-error', channel, message: 'x is not defined', at: 'App.tsx:3' });
    await post(child, { type: 'hyper-theatre-error', channel, message: 'x is not defined', at: 'App.tsx:3' });
    for (let index = 0; index < HYPER_THEATRE_ERROR_LIMIT + 3; index++) await post(child, { type: 'hyper-theatre-error', channel, message: 'Error ' + index });
    const bar = container.querySelector('.ht-fix')!;
    expect(bar.querySelector('[role=alert]')?.textContent).toBe('x is not defined App.tsx:3');
    // Two of the five counted messages were the same error; later ones are past the limit.
    expect(bar.textContent).toContain('and 3 more');
    await act(async () => [...bar.querySelectorAll('button')].find(button => button.textContent === 'Fix it')!.click());
    // Only the error the bar shows goes with the request: the app wrote the others, and nobody has read them.
    expect(onFix).toHaveBeenCalledWith(['x is not defined (App.tsx:3)']);
    expect(container.querySelector('.ht-fix')).toBeNull();
  } finally { done(); }
});

it('hides Fix it while streaming and when no handler is given', async () => {
  const { container, root, frames, post, settle, done } = mount();
  try {
    await act(async () => root.render(<HyperTheatreStage source={app('one')} session={session} locale="en-US" />));
    await settle();
    const [{ child, channel }] = frames() as [ReturnType<typeof frames>[number]];
    await post(child, { type: 'hyper-theatre-error', channel, message: 'Boom' });
    expect(container.querySelector('.ht-fix')).toBeNull();
  } finally { done(); }
});

it('turns Point on after ready, reports the picked element and cancels with Escape', async () => {
  const { container, root, frames, post, settle, done } = mount();
  const picked: HyperTheatreFocus[] = [];
  const ended = vi.fn();
  function Host() {
    const [picking, setPicking] = useState(true);
    return <HyperTheatreStage source={app('one')} session={session} locale="en-US" picking={picking}
      onPicked={focus => { picked.push(focus); setPicking(false); }} onPickEnd={() => { ended(); setPicking(false); }} />;
  }
  try {
    await act(async () => root.render(<Host />));
    await settle();
    const [{ child, channel }] = frames() as [ReturnType<typeof frames>[number]];
    expect(child.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'hyper-theatre-pick' }), '*');
    expect(container.querySelector('.ht-stage')?.hasAttribute('data-picking')).toBe(true);
    expect(container.querySelector('.ht-pick-hint[role=status]')).not.toBeNull();
    await post(child, { type: 'hyper-theatre-ready', channel });
    expect(child.postMessage).toHaveBeenLastCalledWith({ type: 'hyper-theatre-pick', channel, on: true }, '*');
    // Malformed picks never reach the composer, even while Point is on.
    await post(child, { type: 'hyper-theatre-picked', channel, at: 'x'.repeat(161), tag: 'p', text: '' });
    expect(picked).toEqual([]);
    await post(child, { type: 'hyper-theatre-picked', channel, at: 'App.tsx:31', tag: 'button', text: 'Add' });
    expect(picked).toEqual([{ at: 'App.tsx:31', tag: 'button', text: 'Add' }]);
    expect(child.postMessage).toHaveBeenLastCalledWith({ type: 'hyper-theatre-pick', channel, on: false }, '*');
    expect(container.querySelector('.ht-pick-hint')).toBeNull();
    // A pick nobody asked for (Point is off) never reaches the composer.
    await post(child, { type: 'hyper-theatre-picked', channel, at: 'App.tsx:9', tag: 'p', text: 'Unasked' });
    expect(picked).toHaveLength(1);
    expect(ended).not.toHaveBeenCalled();
  } finally { done(); }
});

it('leaves Point mode with Escape from the studio', async () => {
  const { container, root, settle, done } = mount();
  const ended = vi.fn();
  try {
    await act(async () => root.render(<HyperTheatreStage source={app('one')} session={session} locale="en-US" picking onPickEnd={ended} />));
    await settle();
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(ended).toHaveBeenCalledOnce();
    await act(async () => container.querySelector<HTMLButtonElement>('.ht-pick-hint button')!.click());
    expect(ended).toHaveBeenCalledTimes(2);
  } finally { done(); }
});

it('serves capability calls for the app from every layer it shows', async () => {
  const capability = vi.fn(async (op: { op: string }) => op.op === 'open' ? { ok: true, value: { session: crypto.randomUUID() } } : { ok: true, value: { saved: false } });
  const hyperApps = (globalThis as unknown as { hypertask: { hyperApps: Record<string, unknown> } }).hypertask.hyperApps;
  hyperApps.capability = capability; hyperApps.onCapability = () => () => {};
  const { root, frames, post, settle, done } = mount();
  const identity = { id: crypto.randomUUID(), name: 'Stage', workspaceId: 'ws', mode: 'preview' as const };
  try {
    await act(async () => root.render(<HyperTheatreStage app={identity} source={app('one')} session={session} locale="en-US" streaming writable={false} />));
    await settle();
    await act(async () => root.render(<HyperTheatreStage app={identity} source={app('two')} session={session} locale="en-US" streaming writable={false} />));
    await settle();
    for (const layer of frames()) {
      await post(layer.child, { version: 1, channel: layer.channel, id: crypto.randomUUID(), method: 'files.save', args: { name: 'a.txt', data: 'x' } });
      await settle(); await settle();
    }
    const calls = capability.mock.calls.map(([op]) => op as { op: string; appId?: string; mode?: string; method?: string });
    expect(calls.filter(op => op.op === 'open').map(op => op.appId)).toEqual([identity.id, identity.id]);
    expect(calls.filter(op => op.op === 'call').map(op => [op.method, op.mode])).toEqual([['files.save', 'preview'], ['files.save', 'preview']]);
  } finally { done(); }
});
