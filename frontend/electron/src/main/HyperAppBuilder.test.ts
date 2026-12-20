import { HyperBotsOpenAIEngine } from './HyperBotsEngine';
import { expect, it, vi } from 'vitest';
import { HYPER_APP_LIMIT, hyperCalculate, parseHyperApp } from '@shared/HyperAppProgram';
import { buildHyperApp } from './HyperAppBuilder';
import { streamHyperAppOpenCode } from './HyperAppOpenCode';

vi.mock('./HyperAppOpenCode', () => ({ streamHyperAppOpenCode: vi.fn() }));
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

it('requests one repair for a missing project widget and streams the replacement', async () => {
  const fixed = source.replace(timer, 'work = HyperProject("This week","upcoming")');
  const stream = vi.mocked(streamHyperAppOpenCode);
  stream.mockImplementationOnce(async (_, emit) => emit(source))
    .mockImplementationOnce(async (_, emit) => { emit(header + '\n'); emit(fixed.slice(header.length + 1)); });
  const updates = vi.fn();
  expect(await buildHyperApp({ id: 'new', request: 'Add my project', linked: true, previous: source }, updates, new AbortController().signal)).toEqual(fixed);
  expect(stream.mock.calls[1]![0]).toContain('Include a HyperProject');
  expect(updates).toHaveBeenLastCalledWith(fixed, true);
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
  vi.mocked(streamHyperAppOpenCode).mockImplementationOnce(async (_, emit) => emit(compact))
    .mockImplementationOnce(async (_, emit) => emit(source));
  const app = await buildHyperApp({ id: 'test', request: 'Focus', linked: false }, vi.fn(), new AbortController().signal);
  expect(parseHyperApp(app).source).toBe(source);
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
  expect(update).toHaveBeenLastCalledWith(source, true);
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
