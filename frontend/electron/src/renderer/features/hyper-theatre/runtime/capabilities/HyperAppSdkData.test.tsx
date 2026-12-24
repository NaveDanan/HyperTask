// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { overlay } from '../HyperTheatreOverlayStore';
import { addEvents, addTasks, updateTask, useHyperContacts, useHyperEvents, useHyperTasks } from './HyperAppSdkData';

/** A stand-in for the app client's bridge: `invoke` answers with `answer`, `on` keeps listeners. */
const listeners = new Map<string, (data: unknown) => void>();
let invoke: ReturnType<typeof vi.fn>;
beforeEach(() => {
  invoke = vi.fn();
  listeners.clear();
  overlay.toasts = [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  (window as unknown as { hyper: unknown }).hyper = { invoke, on: (event: string, listener: (data: unknown) => void) => { listeners.set(event, listener); return () => listeners.delete(event); } };
});
afterEach(() => { delete (window as unknown as { hyper?: unknown }).hyper; vi.unstubAllGlobals(); });
const refusal = (code: string) => Object.assign(new Error(code), { code });
const toasts = () => overlay.toasts.map(toast => toast.text);

it('sends tasks as the card will show them, 25 per confirmation, and returns how many were added', async () => {
  invoke.mockImplementation(async (_method: string, args: { changes: unknown[] }) => ({ applied: args.changes.map((_, index) => ({ index, id: 'v:' + index })), failed: [] }));
  const tasks = Array.from({ length: 30 }, (_, index) => ({ title: `Task ${index}`, projectId: 'p1' }));
  tasks[0] = { title: ' Pay\u202E the\n bill ', description: 'Line 1\nLine 2 @[Dana](mailto:d@x)', status: ' Done ', projectId: 'p1', extra: true } as never;
  expect(await addTasks([...tasks, { title: '' }])).toBe(30);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke.mock.calls[0]![1].changes).toHaveLength(25);
  expect(invoke.mock.calls[1]![1].changes).toHaveLength(5);
  expect(invoke.mock.calls[0]![1].changes[0]).toEqual({ type: 'task.create', title: 'Pay the bill', description: 'Line 1\nLine 2 @ [Dana](mailto:d@x)', status: 'Done', projectId: 'p1' });
  // The empty title was not sent and is reported.
  expect(toasts()).toEqual(['Some changes could not be made: 1.']);
});

it('stops and says nothing changed when the person refuses, and never throws', async () => {
  invoke.mockRejectedValue(refusal('denied'));
  expect(await addTasks(Array.from({ length: 30 }, () => ({ title: 'A' })))).toBe(0);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(toasts()).toEqual(['Nothing was changed in HyperTask.']);
  invoke.mockRejectedValue(refusal('failed'));
  expect(await updateTask('v:r', { status: 'Done' })).toBe(false);
  expect(await updateTask('../x', { status: 'Done' })).toBe(false);
  expect(await updateTask('v:r', {})).toBe(false);
  expect(invoke).toHaveBeenCalledTimes(2);
  // A card closed without an answer says nothing: the person closed it.
  invoke.mockReset().mockRejectedValue(refusal('dismissed'));
  const before = toasts().length;
  expect(await addEvents([{ title: 'E', start: '2027-01-04T09:00:00Z' }])).toBe(0);
  expect(toasts()).toHaveLength(before);
});

it('says when a write was only simulated while editing', async () => {
  invoke.mockResolvedValue({ applied: [{ index: 0, id: 'draft:0' }], failed: [], simulated: true });
  expect(await addEvents([{ title: 'Review', start: '2027-01-04', end: '2027-01-03' }, { title: 'No date' }])).toBe(1);
  const change = invoke.mock.calls[0]![1].changes[0];
  // A day is local midnight, sent with this computer's offset so the day stays the same; an end before the start is dropped.
  expect(change).toEqual({ type: 'event.create', title: 'Review', start: expect.stringMatching(/^2027-01-04T00:00:00\.000[+-]\d{2}:\d{2}$/) });
  expect(Date.parse(change.start)).toBe(new Date(2027, 0, 4).getTime());
  expect(toasts()).toEqual(['The app is being edited, so nothing was changed in HyperTask.', 'Some changes could not be made: 1.']);
});

it('tells changes HyperTask did not confirm apart from ones that were not made', async () => {
  invoke.mockResolvedValue({ applied: [{ index: 0, id: 'v:0' }], failed: [{ index: 1, error: 'unconfirmed' }, { index: 2, error: 'filtered' }] });
  expect(await addTasks([{ title: 'A' }, { title: 'B' }, { title: 'C' }])).toBe(1);
  expect(toasts()).toEqual(['Some changes could not be made: 1.', 'HyperTask did not confirm 1 changes. They may have been made, so check HyperTask before trying again.']);
});

it('trims a description to what HyperTask holds, by bytes as well as characters', async () => {
  invoke.mockResolvedValueOnce({ applied: [{ index: 0, id: 'v:1' }], failed: [] });
  await addTasks([{ title: 'T', description: '中'.repeat(3999) + '😀' }]);
  const sent = invoke.mock.calls.at(-1)![1].changes[0].description as string;
  expect(new TextEncoder().encode(sent).length).toBeLessThanOrEqual(10_000);
  expect(sent.length).toBeGreaterThan(3300);
  expect(sent).toBe('中'.repeat(sent.length));
  // An emoji at the character limit is left out whole, never cut in half.
  invoke.mockResolvedValueOnce({ applied: [{ index: 0, id: 'v:1' }], failed: [] });
  await addTasks([{ title: 'T'.repeat(299) + '😀', description: 'a'.repeat(3999) + '😀' }]);
  const change = invoke.mock.calls.at(-1)![1].changes[0] as { title: string; description: string };
  expect(change.description).toBe('a'.repeat(3999));
  expect(change.title).toBe('T'.repeat(299));
});

it('treats a batch that ran out of time as possibly made', async () => {
  invoke.mockResolvedValueOnce({ applied: Array.from({ length: 25 }, (_, index) => ({ index, id: 'v:' + index })), failed: [] }).mockRejectedValueOnce(refusal('timeout'));
  expect(await addTasks(Array.from({ length: 30 }, () => ({ title: 'A' })))).toBe(25);
  expect(toasts()).toEqual(['HyperTask did not confirm 5 changes. They may have been made, so check HyperTask before trying again.']);
});

it('says what was left out when a later batch is refused after earlier ones were made', async () => {
  invoke.mockResolvedValueOnce({ applied: Array.from({ length: 25 }, (_, index) => ({ index, id: 'v:' + index })), failed: [] }).mockRejectedValueOnce(refusal('denied'));
  expect(await addTasks(Array.from({ length: 30 }, () => ({ title: 'A' })))).toBe(25);
  expect(toasts()).toEqual(['Some changes could not be made: 5.']);
});

async function mount<P>(hook: (props: P) => unknown, props: P = undefined as P) {
  let value: any;
  function Probe(current: { props: P }) { value = hook(current.props); return null; }
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(<Probe props={props} />));
  return {
    get value() { return value; },
    rerender: (next: P) => act(async () => root.render(<Probe props={next} />)),
    unmount: () => act(async () => root.unmount()),
  };
}

it('starts again from empty for another query, so old items never answer a new one', async () => {
  let release!: (value: unknown) => void;
  invoke.mockResolvedValueOnce({ items: [{ id: 'a:1', title: 'Report' }], nextOffset: null }).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const probe = await mount((query: string) => useHyperTasks({ query }), 'report' as string);
  await act(async () => { await vi.waitFor(() => expect(probe.value.ready).toBe(true)); });
  await probe.rerender('invoice');
  expect(probe.value).toMatchObject({ items: [], ready: false, blocked: false });
  await act(async () => { release({ items: [{ id: 'a:2', title: 'Invoice' }], nextOffset: null }); });
  expect(probe.value).toMatchObject({ items: [{ id: 'a:2' }], ready: true });
  await probe.unmount();
});

it('does not read again when a window made from the current time moves by seconds', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(new Date(2027, 0, 4, 10, 0, 5));
    invoke.mockResolvedValue({ items: [], nextOffset: null });
    const probe = await mount(() => useHyperEvents({ from: new Date(), to: new Date(Date.now() + 86_400_000) }));
    vi.setSystemTime(new Date(2027, 0, 4, 10, 0, 40));
    await probe.rerender(undefined);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(Date.parse(invoke.mock.calls[0]![1].from)).toBe(new Date(2027, 0, 4, 10, 0).getTime());
    await probe.unmount();
    // A short window keeps covering the times asked for: its end rounds up.
    const short = await mount(() => useHyperEvents({ from: new Date(2027, 0, 4, 10, 0, 10), to: new Date(2027, 0, 4, 10, 0, 50) }));
    const args = invoke.mock.calls.at(-1)![1];
    expect([Date.parse(args.from), Date.parse(args.to)]).toEqual([new Date(2027, 0, 4, 10, 0).getTime(), new Date(2027, 0, 4, 10, 1).getTime()]);
    await short.unmount();
  } finally { vi.useRealTimers(); }
});

it('rounds a window as moments, so the hour a clock repeats in autumn keeps the end asked for', async () => {
  const zone = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    invoke.mockResolvedValue({ items: [], nextOffset: null });
    const probe = await mount(() => useHyperEvents({ from: '2027-11-07T00:00:00-04:00', to: '2027-11-07T01:30:30-05:00' }));
    const args = invoke.mock.calls.at(-1)![1];
    expect(Date.parse(args.to)).toBe(Date.parse('2027-11-07T01:31:00-05:00'));
    expect(args.to).toMatch(/-05:00$/);
    await probe.unmount();
  } finally {
    if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
  }
});

it('reads every page, and reloads after a write from any window of the app', async () => {
  invoke.mockImplementation(async (_method: string, args: { offset: number }) => args.offset === 0
    ? { items: [{ id: 'a:1', title: 'One' }], nextOffset: 1 } : { items: [{ id: 'a:2', title: 'Two' }], nextOffset: null });
  const probe = await mount(() => useHyperTasks({ query: '  report ', projectId: 'p1' }));
  await act(async () => { await vi.waitFor(() => expect(probe.value.ready).toBe(true)); });
  expect(probe.value.items.map((item: { id: string }) => item.id)).toEqual(['a:1', 'a:2']);
  expect(probe.value.blocked).toBe(false);
  expect(invoke.mock.calls[0]!.slice(0, 2)).toEqual(['data.read', { kind: 'tasks', query: 'report', projectId: 'p1', offset: 0, limit: 100 }]);
  await act(async () => { listeners.get('data.changed')!({ kinds: ['events'] }); });
  expect(invoke).toHaveBeenCalledTimes(2);
  await act(async () => { listeners.get('data.changed')!({ kinds: ['tasks'] }); });
  await act(async () => { await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(4)); });
  await probe.unmount();
});

it('is blocked, with no message, when the person did not allow reading', async () => {
  invoke.mockRejectedValue(refusal('denied'));
  const probe = await mount(() => useHyperContacts('dana'));
  await act(async () => { await vi.waitFor(() => expect(probe.value.ready).toBe(true)); });
  expect(probe.value).toMatchObject({ items: [], blocked: true });
  expect(toasts()).toEqual([]);
  await probe.unmount();
  invoke.mockRejectedValue(refusal('dismissed'));
  const closed = await mount(() => useHyperTasks());
  await act(async () => { await vi.waitFor(() => expect(closed.value.ready).toBe(true)); });
  expect(closed.value).toMatchObject({ items: [], blocked: true });
  expect(toasts()).toEqual([]);
  await closed.unmount();
});
