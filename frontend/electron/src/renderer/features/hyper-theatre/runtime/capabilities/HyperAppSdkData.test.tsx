// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { overlay } from '../HyperTheatreOverlayStore';
import { addEvents, addTasks, updateTask, useHyperContacts, useHyperTasks } from './HyperAppSdkData';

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
});

it('says when a write was only simulated while editing', async () => {
  invoke.mockResolvedValue({ applied: [{ index: 0, id: 'draft:0' }], failed: [], simulated: true });
  expect(await addEvents([{ title: 'Review', start: '2027-01-04', end: '2027-01-03' }, { title: 'No date' }])).toBe(1);
  const change = invoke.mock.calls[0]![1].changes[0];
  // A day is local midnight; an end before the start is dropped.
  expect(change).toEqual({ type: 'event.create', title: 'Review', start: new Date(2027, 0, 4).toISOString() });
  expect(toasts()).toEqual(['The app is being edited, so nothing was changed in HyperTask.', 'Some changes could not be made: 1.']);
});

async function mount(hook: () => unknown) {
  let value: any;
  function Probe() { value = hook(); return null; }
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(<Probe />));
  return { get value() { return value; }, unmount: () => act(async () => root.unmount()) };
}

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
});
