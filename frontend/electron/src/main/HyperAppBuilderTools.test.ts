import { expect, it, vi } from 'vitest';
import type { HyperAppRequest } from '@shared/HyperApps';
import { buildHyperApp } from './HyperAppBuilder';
import { HyperBotsEngineError, HyperBotsOpenAIEngine, type HyperBotsToolCall } from './HyperBotsEngine';

const header = 'root = HyperApp("Focus","clock","mint","One thing at a time",[work,list])';
const timer = 'work = HyperTimer("Focus",25)';
const list = 'list = HyperList("Today",["Plan","Review"],true)';
const previous = [header, timer, list].join('\n');
const next = previous.replace(',25)', ',40)');
const input: HyperAppRequest = { id: 'app', linked: false, request: 'Set the timer to 40 minutes', previous,
  locale: 'en-US', transport: { kind: 'endpoint', model: 'local/instruct', tools: true } };
const call = (id: string, name: string, args: unknown): HyperBotsToolCall => ({
  id, type: 'function', function: { name, arguments: JSON.stringify(args) },
});
const calls = (...tool_calls: HyperBotsToolCall[]) => ({
  message: { role: 'assistant' as const, content: null, tool_calls }, finishReason: 'tool_calls',
});
const answer = (content: string) => ({ message: { role: 'assistant' as const, content }, finishReason: 'stop' });
const edit = (id: string, revision: number, statement: string) =>
  call(id, 'app_edit', { revision, changes: [{ id: 'work', statement }] });

function harness() {
  const stream = vi.fn<HyperBotsOpenAIEngine['stream']>();
  const complete = vi.fn<HyperBotsOpenAIEngine['complete']>();
  const progress = vi.fn();
  const controller = new AbortController();
  const run = (request = input) => buildHyperApp(request, progress, controller.signal, { stream, complete });
  return { run, progress, complete, stream, controller };
}

it('scopes the assistant to one design and edits only the named statement before validating and finishing', async () => {
  const h = harness();
  h.complete.mockResolvedValueOnce(calls(call('a', 'app_inspect', {})))
    .mockResolvedValueOnce(calls(edit('b', 0, 'work = HyperTimer("Focus",40)')))
    .mockResolvedValueOnce(calls(call('c', 'app_validate', { revision: 1 })))
    .mockResolvedValueOnce(calls(call('d', 'app_finish', { revision: 1 })));
  const request = { ...input, secret: 'private-token', data: { x: 'private-record' }, files: ['private-file'] };
  expect(await h.run(request)).toBe(next);
  expect(h.stream).not.toHaveBeenCalled();
  const last = h.complete.mock.calls.at(-1)![0];
  expect(last.model).toBe(input.transport.model);
  expect(last.tools.map(t => t.function.name).sort()).toEqual(['app_edit', 'app_finish', 'app_inspect', 'app_validate']);
  expect(JSON.stringify(last)).not.toMatch(/private-|No tools/);
  expect(last.messages.filter(m => m.role === 'tool').map(m => m.tool_call_id)).toEqual(['a', 'b', 'c']);
  expect(h.progress.mock.calls.map(([, , activity]) => activity)).toEqual(expect.arrayContaining(['inspect', 'edit', 'validate', 'finish']));
});

it('repairs invalid atomic edits, leaves the old revision intact, and never previews the rejected change', async () => {
  const h = harness();
  h.complete.mockResolvedValueOnce(calls(call('a', 'app_edit', { revision: 0, changes: [
    { id: 'list', statement: 'list = HyperList("Wrong",[],false)' },
    { id: 'work', statement: 'work = HyperTimer("Focus",0)' },
  ] }), call('b', 'app_finish', { revision: 0 })))
    .mockResolvedValueOnce(calls(edit('c', 0, 'work = HyperTimer("Focus",40)')))
    .mockResolvedValueOnce(calls(edit('d', 0, 'work = HyperTimer("Focus",90)')))
    .mockResolvedValueOnce(calls(call('e', 'app_finish', { revision: 1 })));
  expect(await h.run()).toBe(next);
  expect(h.progress.mock.calls.some(([, repairing, stage]) => repairing && stage === 'repair')).toBe(true);
  expect(JSON.stringify(h.progress.mock.calls)).not.toMatch(/Wrong|,90\)/);
  const results = h.complete.mock.calls.at(-1)![0].messages.filter(m => m.role === 'tool');
  expect(results.map(m => m.tool_call_id)).toEqual(['a', 'b', 'c', 'd']);
  expect(results[0]!.content).toContain('HyperTimer');
  expect(results[2]!.content).toContain('"revision":1');
  expect(results[3]!.content).toMatch(/revision/i);
});

it('creates an app atomically, using only the linked project capability and returning the canonical program', async () => {
  const h = harness();
  const project = 'work = HyperProject("Tasks","open")';
  h.complete.mockResolvedValueOnce(calls(call('a', 'app_edit', { revision: 0, changes: [
    { id: 'root', statement: header }, { id: 'work', statement: project }, { id: 'list', statement: list },
  ] }))).mockResolvedValueOnce(calls(call('b', 'app_finish', { revision: 1 })));
  expect(await h.run({ ...input, previous: undefined, linked: true })).toBe([header, project, list].join('\n'));
});

it.each([
  ['invalid source', 'arbitrary prose'],
  ['lost widget', previous.replace(',list]', ']').replace('\n' + list, '')],
  ['changed widget type', previous.replace(timer, 'work = HyperNote("Note","")')],
  ['incompatible log', previous.replace(timer, 'work = HyperLog("Items",["Item:text"],"Add","")')],
  ['new project in standalone', previous.replace(timer, 'work = HyperProject("Notes","all")')],
])('rejects %s even on direct completion and stops within budget', async (kind, source) => {
  const h = harness();
  const base = kind === 'incompatible log' ? source.replace('Item:text', 'Value:number') : previous;
  h.complete.mockResolvedValue(answer(source));
  await expect(h.run({ ...input, previous: base })).rejects.toThrow();
  expect(h.complete.mock.calls.length).toBeLessThanOrEqual(6);
  expect(h.stream).not.toHaveBeenCalled();
  expect(h.progress.mock.calls.some(([, , stage]) => stage === 'finish')).toBe(false);
});

it('rejects invented tools and duplicate call ids without dispatching externally', async () => {
  const h = harness();
  h.complete.mockResolvedValueOnce(calls(call('a', 'shell', { command: 'irrelevant' })))
    .mockResolvedValueOnce(calls(call('a', 'app_finish', { revision: 0, source: next })));
  await expect(h.run()).rejects.toThrow();
  expect(h.stream).not.toHaveBeenCalled();
});

it('cancels between the model response and an edit, without a retry or preview', async () => {
  const h = harness();
  h.complete.mockImplementationOnce(async (_, signal) => {
    expect(signal).toBe(h.controller.signal);
    h.controller.abort();
    return calls(edit('a', 0, 'work = HyperTimer("Focus",40)'));
  });
  await expect(h.run()).rejects.toThrow();
  expect(h.complete).toHaveBeenCalledOnce();
  expect(h.stream).not.toHaveBeenCalled();
  expect(h.progress.mock.calls.some(([source]) => source === next)).toBe(false);
});

it('limits a model that never finishes and refuses truncated output even if the text happens to parse', async () => {
  const h = harness();
  let n = 0;
  h.complete.mockImplementation(async () => calls(call(String(++n), 'app_inspect', {})));
  await expect(h.run()).rejects.toThrow(/six steps/);
  expect(h.complete).toHaveBeenCalledTimes(6);
  h.complete.mockResolvedValueOnce({ ...answer(next), finishReason: 'length' });
  await expect(h.run()).rejects.toThrow(/incomplete/);
  expect(h.stream).not.toHaveBeenCalled();
});

it('refuses cross-widget edits and unsolicited fields, and keeps validation separate from committing', async () => {
  const h = harness();
  h.complete.mockResolvedValueOnce(calls(edit('a', 0, 'list = HyperList("Wrong",[],false)')))
    .mockResolvedValueOnce(calls(call('b', 'app_edit', { revision: 0, changes: [{ id: 'work', statement: timer }], path: 'forbidden' })))
    .mockResolvedValueOnce(calls(call('c', 'app_validate', { revision: 0, source: next })))
    .mockResolvedValueOnce(calls(call('d', 'app_inspect', {})))
    .mockResolvedValueOnce(calls(call('e', 'app_finish', { revision: 0, source: next })));
  expect(await h.run()).toBe(next);
  const outputs = h.complete.mock.calls.at(-1)![0].messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content));
  expect(outputs).toMatchObject([
    { error: expect.any(String), revision: 0 }, { error: expect.any(String), revision: 0 },
    { valid: true, revision: 0 }, { source: previous, revision: 0 },
  ]);
});

it('falls back only on an explicit tools refusal and keeps the selected model', async () => {
  const h = harness();
  h.complete.mockRejectedValueOnce(new HyperBotsEngineError('Model does not support tools', 400));
  h.stream.mockImplementationOnce(async (_, __, emit) => emit(next));
  expect(await h.run()).toBe(next);
  expect(h.stream.mock.calls[0]![0]).toBe(input.transport.model);
  h.complete.mockRejectedValueOnce(new HyperBotsEngineError('Model not authorized', 403));
  await expect(h.run()).rejects.toThrow(/authorized/);
  expect(h.stream).toHaveBeenCalledOnce();
});

it('uses a text-only local endpoint that returns plain JSON instead of a stream', async () => {
  const h = harness();
  h.stream.mockResolvedValue(undefined);
  h.complete.mockResolvedValueOnce(answer(next));
  expect(await h.run({ ...input, transport: { ...input.transport, tools: false } })).toBe(next);
  expect(h.complete.mock.calls[0]![0].tools).toEqual([]);
});
