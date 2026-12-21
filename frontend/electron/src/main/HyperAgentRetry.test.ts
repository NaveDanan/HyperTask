import { expect, it, vi } from 'vitest';
import { HyperBotsEngineError, HyperBotsOpenAIEngine, hyperParseAgentSample } from './HyperBotsEngine';
import { createHyperAgentModel, hyperAgentOutputCap, type HyperAgentSampleInput } from './HyperAgentModel';
import { classifyHyperAgentError, hyperAgentRetryAfter, waitHyperAgentRetry } from './HyperAgentRetry';

const input: HyperAgentSampleInput = { model: 'encoded-selection', messages: [{ role: 'user', content: 'Build' }], tools: [{ type: 'function', function: { name: 'write', description: 'Write', parameters: { type: 'object' } } }], toolChoice: 'required', maxOutputTokens: 32000, reasoning: true, stream: false };
const sig = () => new AbortController().signal;
const response = (finish = 'stop') => ({ choices: [{ finish_reason: finish, message: { role: 'assistant', content: 'done' } }], usage: { prompt_tokens: 300, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 100 } } });
it.each([
  [{ status: 401 }, 'never'], [{ status: 400, body: 'bad format' }, 'never'], [{ kind: 'redirect' }, 'never'],
  [{ code: 'CERT_HAS_EXPIRED' }, 'never'], [{ status: 413 }, 'overflow'], [{ status: 400, body: 'context_length_exceeded' }, 'overflow'],
  [{ status: 400, body: 'Unsupported max_completion_tokens' }, 'downgrade'], [{ status: 400, body: 'Images are not supported' }, 'downgrade'],
  [{ status: 429, retryAfterMs: 2000 }, 'serverDirected'], [{ status: 503 }, 'backoff'], [{ kind: 'shape' }, 'backoff'],
  [{ status: 429, body: 'quota_exceeded: You have exceeded your monthly quota' }, 'never'],
  [{ kind: 'timeout' }, 'timeout'], [{ code: 'ECONNREFUSED' }, 'connection'],
])('classifies %j as %s', (error, kind) => expect(classifyHyperAgentError(error).kind).toBe(kind));

it('parses bounded Retry-After variants and context-window hints', () => {
  expect(hyperAgentRetryAfter(new Headers({ 'retry-after-ms': '1500' }))).toBe(1500);
  expect(hyperAgentRetryAfter(new Headers({ 'retry-after': '2' }))).toBe(2000);
  expect(hyperAgentRetryAfter(new Headers({ 'retry-after': 'Wed, 21 Oct 2015 07:28:00 GMT' }), Date.parse('2015-10-21T07:27:58Z'))).toBe(2000);
  expect(hyperAgentRetryAfter(new Headers({ 'retry-after': '999999' }))).toBe(900000);
  expect(classifyHyperAgentError({ status: 400, body: 'maximum context length is 200,000 tokens' })).toEqual({ kind: 'overflow', window: 200000 });
  expect(hyperAgentOutputCap(199000)).toBe(1024);
});

it.each([false, true])('retains length output but quarantines calls; strict complete still rejects (responses=%s)', async responses => {
  const body = responses ? { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [{ type: 'function_call', name: 'write', call_id: 'cut', arguments: '{"content":' }] }
    : { choices: [{ finish_reason: 'length', message: { role: 'assistant', content: 'partial', tool_calls: [{ id: 'cut', type: 'function', function: { name: 'write', arguments: '{"content":' } }] } }] };
  const sample = hyperParseAgentSample(JSON.stringify(body), 200, responses);
  expect(sample.finish).toBe('length'); expect(sample.incomplete).toEqual(['cut']);
  const engine = new HyperBotsOpenAIEngine({ endpoint: async () => ({ baseUrl: 'https://example.test/v1', defaultModel: 'm', apiKey: '' }), fetch: async url => responses && !String(url).endsWith('/responses') ? new Response('', { status: 404 }) : Response.json(body) });
  await expect(engine.complete(input, sig())).rejects.toThrow('incomplete');
});

it('learns output-field, forced-tool and vision refusals by resolved route and preserves schemas and effort', async () => {
  const bodies: Record<string, any>[] = [];
  const engine = new HyperBotsOpenAIEngine({ endpoint: async () => ({ baseUrl: 'https://example.test/v1', apiKey: 'secret', defaultModel: 'm', selection: { id: 'real-model', effort: 'high', fast: false } }), fetch: async (_url, init) => {
    const body = JSON.parse(String(init?.body)); bodies.push(body);
    if ('max_completion_tokens' in body) return new Response('Unsupported max_completion_tokens', { status: 400 });
    if (body.tool_choice === 'required') return new Response('Unsupported tool_choice required', { status: 400 });
    if (Array.isArray(body.messages[0].content)) return new Response('Images are not supported', { status: 400 });
    return Response.json(response());
  } });
  const request = { ...input, effort: 'medium', messages: [{ role: 'user' as const, content: 'Build', images: ['data:image/png;base64,AQID'] }] };
  const first = await engine.sample(request, sig());
  expect(first).toMatchObject({ finish: 'stop', vision: false, usage: { input: 300, output: 20, cachedInput: 100 } });
  await engine.sample(request, sig());
  expect(bodies).toHaveLength(5);
  expect(bodies.every(b => b.model === 'real-model' && b.reasoning_effort === 'medium')).toBe(true);
  expect(bodies.at(-1)).toMatchObject({ tool_choice: 'auto', max_tokens: 32000, messages: [{ role: 'user', content: 'Build' }] });
  expect(bodies.every(b => JSON.stringify(b.tools) === JSON.stringify(input.tools))).toBe(true);
});

it('bounds typed retries and excludes waits from active time', async () => {
  const sample = vi.fn().mockRejectedValueOnce(new HyperBotsEngineError('busy', 429, { retryAfterMs: 1500 })).mockResolvedValue({ message: { role: 'assistant', content: 'done' }, finish: 'stop', incomplete: [] });
  const wait = vi.fn(async () => {}), active = vi.fn(), retry = vi.fn();
  const model = createHyperAgentModel({ sample, complete: vi.fn() }, { wait, active, retry });
  await model.sample(input, sig());
  expect(wait).toHaveBeenCalledWith(1500, expect.any(AbortSignal)); expect(active).toHaveBeenCalledTimes(2);
  expect(retry).toHaveBeenCalledWith(expect.objectContaining({ attempt: 1, max: 6, reason: 'rate' }));
  sample.mockRejectedValue(new HyperBotsEngineError('bad', 400));
  await expect(model.sample(input, sig())).rejects.toThrow('bad');
  expect(wait).toHaveBeenCalledTimes(1);
});

it('cancels a long retry wait immediately and treats body-cap as length', async () => {
  const abort = new AbortController();
  const wait = waitHyperAgentRetry(900000, abort.signal); abort.abort();
  await expect(wait).rejects.toMatchObject({ name: 'AbortError' });
  const sample = vi.fn().mockRejectedValue(new HyperBotsEngineError('large', null, { kind: 'body-cap' }));
  await expect(createHyperAgentModel({ sample, complete: vi.fn() }).sample(input, sig())).resolves.toMatchObject({ finish: 'length' });
  expect(sample).toHaveBeenCalledTimes(1);
});
