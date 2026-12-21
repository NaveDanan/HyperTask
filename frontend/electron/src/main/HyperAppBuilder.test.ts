import { HyperBotsOpenAIEngine } from './HyperBotsEngine';
import { expect, it, vi } from 'vitest';
import { HYPER_APP_LIMIT, hyperCalculate, parseHyperApp } from '@shared/HyperAppProgram';
import { buildHyperApp } from './HyperAppBuilder';

const header = 'root = HyperApp("Focus","clock","mint","One thing at a time",[work,list])';
const timer = 'work = HyperTimer("Focus",25)';
const list = 'list = HyperList("Today",["Plan","Review"],true)';
const source = [header, timer, list].join('\n');

it('previews complete widgets without accepting incomplete apps', () => {
  const partial = source.slice(0, -5);
  expect(parseHyperApp(partial, true).widgets).toEqual([{ id: 'work', name: 'HyperTimer', title: 'Focus' }]);
  expect(() => parseHyperApp(partial)).toThrow();
  expect(parseHyperApp(source).source).toBe(source);
});

it.each(['list = HyperTimer("Invalid",0)', 'list = HyperNote("Title",@OpenUrl("https://example.com"))',
  'list = HyperCalc("Calc",["X"],"a.constructor","")', 'list = HyperApp("Cycle","box","iris","",[list])',
  'list = HyperNote("Title","Text")\nwork = HyperTimer("Override",20)'])('rejects %s', line => {
  expect(() => parseHyperApp([header, timer, line].join('\n'))).toThrow();
});

it('uses OpenUI arithmetic with numeric inputs', () => {
  expect(hyperCalculate('a * (1 + b / 100)', [80, 25])).toBe(100);
  expect(hyperCalculate('a / b', [500, 0])).toBeUndefined();
  expect(hyperCalculate('a / (b - 2) + 3', [500, 2])).toBeUndefined();
});

it('requests one repair for a missing project widget and preserves the existing widgets', async () => {
  const updatedHeader = header.replace('[work,list]', '[work,list,project]');
  const fixed = [updatedHeader, timer, list, 'project = HyperProject("This week","upcoming")'].join('\n');
  const stream = vi.fn<HyperBotsOpenAIEngine['stream']>();
  stream.mockImplementationOnce(async (_, __, emit) => emit(source))
    .mockImplementationOnce(async (_, __, emit) => { emit(updatedHeader + '\n'); emit(fixed.slice(updatedHeader.length + 1)); });
  const updates = vi.fn();
  expect(await buildHyperApp({ ...endpointInput, request: 'Add my project', linked: true, previous: source }, updates, new AbortController().signal, { stream })).toEqual(fixed);
  expect(stream.mock.calls[1]![1]).toContain('Include a HyperProject');
  expect(updates).toHaveBeenLastCalledWith(fixed, true, 'finish');
});

it('repairs a program that only exceeds the size limit after serialization', async () => {
  const ids = ['l0', 'l1', 'l2', 'l3', 'l4', 'l5'];
  const items = JSON.stringify(Array(30).fill('x'.repeat(62)));
  const compact = [
    'root=HyperApp("Test","clock","mint","",[' + ids.join(',') + ',count])',
    ...ids.map(id => id + '=HyperList("List",' + items + ',false)'),
    'count=HyperCounter("Count",1e-6,1e-6,"",true)',
  ].join('\n');
  expect(compact.length).toBeLessThan(HYPER_APP_LIMIT);
  const stream = vi.fn<HyperBotsOpenAIEngine['stream']>().mockImplementationOnce(async (_, __, emit) => emit(compact))
    .mockImplementationOnce(async (_, __, emit) => emit(source));
  const app = await buildHyperApp(endpointInput, vi.fn(), new AbortController().signal, { stream });
  expect(parseHyperApp(app).source).toBe(source);
});

it('preserves all eight slots with a host project panel and passes the chosen language to the model', async () => {
  const ids = Array.from({ length: 8 }, (_, i) => 'note' + i);
  const full = ['root = HyperApp("Notes","book","ocean","",[' + ids.join(',') + '])',
    ...ids.map(id => id + ' = HyperNote("Notes","")')].join('\n');
  const stream = vi.fn<HyperBotsOpenAIEngine['stream']>().mockImplementation(async (_, __, emit) => emit(full));
  const input = { ...endpointInput, previous: full, linked: true, locale: 'he' as const };
  expect(await buildHyperApp(input, vi.fn(), new AbortController().signal, { stream })).toEqual(full);
  expect(stream).toHaveBeenCalledOnce();
  expect(stream.mock.calls[0]![1]).toContain('Use Hebrew in every visible label');
});
const endpointInput = { id: 'new', request: 'Focus', linked: false, transport: { kind: 'endpoint' as const, model: 'chat' } };
function endpointEngine(fetch: typeof globalThis.fetch) {
  return new HyperBotsOpenAIEngine({ endpoint: async () => ({ baseUrl: 'https://model.test/v1', defaultModel: 'chat', apiKey: '' }), fetch });
}
function event(text: string) {
  return 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\r\n\r\n';
}
it('streams an endpoint build across arbitrary chunk boundaries and repairs invalid output once', async () => {
  const requests: string[] = [];
  const engine = endpointEngine(async (_, init) => {
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({ model: 'chat', stream: true });
    requests.push(body.messages[0].content);
    const wire = (requests.length === 1 ? event('invalid') : event(header + '\n') + event(timer + '\n' + list)) + 'data: [DONE]\n\n';
    return new Response(new ReadableStream({ start(controller) {
      for (let i = 0; i < wire.length; i += 7) controller.enqueue(new TextEncoder().encode(wire.slice(i, i + 7)));
      controller.close();
    } }));
  });
  const update = vi.fn();
  expect(await buildHyperApp(endpointInput, update, new AbortController().signal, engine)).toBe(source);
  expect(requests).toHaveLength(2);
  expect(requests[1]).toContain(requests[0] + '\nYour last output was rejected.');
  expect(update).toHaveBeenCalledWith('', true);
  expect(update).toHaveBeenCalledWith(header + '\n', true);
  expect(update).toHaveBeenLastCalledWith(source, true, 'finish');
});
it('cancels a pending endpoint reader without retrying', async () => {
  const abort = new AbortController();
  const cancel = vi.fn();
  const fetch = vi.fn(async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode(event(header))); }, cancel,
  })));
  await expect(buildHyperApp(endpointInput, () => abort.abort(), abort.signal, endpointEngine(fetch))).rejects.toThrow();
  expect(cancel).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledOnce();
});
it('enforces the same app size limit on streamed endpoint output', async () => {
  const engine = endpointEngine(async () => new Response(event('x'.repeat(HYPER_APP_LIMIT + 1))));
  await expect(buildHyperApp(endpointInput, vi.fn(), new AbortController().signal, engine)).rejects.toThrow('too large');
});

it('requires a terminal event after streamed text even when an interrupted design parses', async () => {
  const incomplete = endpointEngine(async () => new Response(event(source)));
  await expect(buildHyperApp(endpointInput, vi.fn(), new AbortController().signal, incomplete)).rejects.toThrow(/incomplete/);
  const stopped = endpointEngine(async () => new Response(event(source) +
    'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\n'));
  expect(await buildHyperApp(endpointInput, vi.fn(), new AbortController().signal, stopped)).toBe(source);
});

it('checks the nested response status before accepting a completed event', async () => {
  const endpoint = endpointEngine(async url => String(url).endsWith('/responses')
    ? new Response([
      { type: 'response.output_text.delta', delta: source },
      { type: 'response.completed', response: { status: 'incomplete' } },
    ].map(value => 'data: ' + JSON.stringify(value) + '\n\n').join('')) : new Response('', { status: 404 }));
  await expect(buildHyperApp(endpointInput, vi.fn(), new AbortController().signal, endpoint)).rejects.toThrow(/incomplete/);
});

it.each(['length', 'content_filter'])('never accepts a parseable app from a Chat stream stopped for %s', async finish_reason => {
  const progress = vi.fn();
  const endpoint = endpointEngine(async () => new Response(event(source) +
    'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason }] }) + '\n\ndata: [DONE]\n\n'));
  await expect(buildHyperApp(endpointInput, progress, new AbortController().signal, endpoint)).rejects.toThrow(/incomplete/);
  expect(progress.mock.calls.some(([, , activity]) => activity === 'finish')).toBe(false);
});

it('never finishes a valid-looking app_finish function call from an incomplete Responses payload', async () => {
  const progress = vi.fn();
  const endpoint = endpointEngine(async url => String(url).endsWith('/responses')
    ? Response.json({ status: 'incomplete', output: [{ type: 'function_call', name: 'app_finish', call_id: 'a',
      arguments: JSON.stringify({ revision: 0, source }) }] }) : new Response('', { status: 404 }));
  await expect(buildHyperApp({ ...endpointInput, transport: { ...endpointInput.transport, tools: true } },
    progress, new AbortController().signal, endpoint)).rejects.toThrow(/incomplete/);
  expect(progress.mock.calls.some(([, , activity]) => activity === 'finish')).toBe(false);
});

it('rejects an incomplete Responses item even when a completion event follows', async () => {
  const endpoint = endpointEngine(async url => String(url).endsWith('/responses')
    ? new Response([
      { type: 'response.output_text.delta', delta: source },
      { type: 'response.output_item.done', item: { type: 'message', status: 'incomplete' } },
      { type: 'response.completed' },
    ].map(value => 'data: ' + JSON.stringify(value) + '\n\n').join('')) : new Response('', { status: 404 }));
  await expect(buildHyperApp(endpointInput, vi.fn(), new AbortController().signal, endpoint)).rejects.toThrow(/incomplete/);
});

it('streams Responses output text after a refused chat route, ignoring reasoning events', async () => {
  const engine = endpointEngine(async (url, init) => {
    if (String(url).endsWith('/chat/completions')) return new Response('', { status: 404 });
    expect(JSON.parse(String(init?.body))).toMatchObject({ stream: true, store: false });
    return new Response([
      { type: 'response.reasoning_summary_text.delta', delta: 'private' },
      { type: 'response.output_text.delta', delta: source },
      { type: 'response.completed' },
    ].map(item => 'data: ' + JSON.stringify(item) + '\n\n').join(''));
  });
  expect(await buildHyperApp(endpointInput, vi.fn(), new AbortController().signal, engine)).toBe(source);
});
