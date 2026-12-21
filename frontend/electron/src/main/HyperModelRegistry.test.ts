import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { hyperEditedOverride, hyperEncode, hyperOverride, hyperRegistry, hyperResolveModel, type HyperModel } from '@shared/HyperModels';
import { hyperCatalog, hyperRouteModel, readHyperRegistry, saveHyperRegistry } from './HyperModelRegistry';
import { HyperBotsOpenAIEngine } from './HyperBotsEngine';
import { createHyperAgentModel } from './HyperAgentModel';

let directory: string;
const primary = { base_url: 'https://primary.test/v1', model: 'same', protected_key: 'first',
  enabled: true, embedding_model: 'embed', image_model: 'image' };
const extra = { id: randomUUID(), name: 'Studio', baseUrl: 'https://studio.test/v1', protectedKey: 'second',
  enabled: true, model: 'same', discovered: ['same', 'hidden'], overrides: [] as HyperModel[] };
const override: HyperModel = { id: 'same', name: 'Studio Pro', efforts: ['low', 'high'], defaultEffort: 'high', fast: true, tools: true, images: true };
const unlock = vi.fn(async (key: string) => key + '-secret');
const route = (value: string) => hyperRouteModel(directory, unlock, value);
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'hyper-model-test-'));
  await mkdir(join(directory, 'local_ai'));
  await writeFile(join(directory, 'local_ai/openai-endpoint.json'), JSON.stringify(primary));
  unlock.mockClear();
});
afterEach(() => rm(directory, { recursive: true, force: true }));

it('adopts the old single endpoint without rewriting any Rust settings or decrypting to list models', async () => {
  const registry = await readHyperRegistry(directory);
  expect(registry).toEqual(hyperRegistry());
  expect(await hyperCatalog(directory)).toEqual([{ id: 'primary', name: '', defaultModel: 'same', models: [{ id: 'same' }] }]);
  await saveHyperRegistry(directory, { ...registry, endpoints: [extra] });
  expect(await readFile(join(directory, 'local_ai/openai-endpoint.json'), 'utf8')).toBe(JSON.stringify(primary));
  expect(unlock).not.toHaveBeenCalled();
  expect(await route('unlisted:legacy')).toMatchObject({ baseUrl: primary.base_url, selection: { id: 'unlisted:legacy' } });
});

it('round trips custom models, discovered overrides and hidden flags without duplicating IDs or exposing keys', async () => {
  const custom = { id: 'local', custom: true, name: 'Local' };
  const overrides = hyperOverride([custom, { id: 'hidden', hidden: true }, { id: 'same' }], override);
  await saveHyperRegistry(directory, { ...hyperRegistry(), endpoints: [{ ...extra, overrides }] });
  const groups = await hyperCatalog(directory);
  expect(groups[1].models).toEqual([custom, override, { id: 'hidden', hidden: true }]);
  expect(JSON.stringify(groups)).not.toContain('second');
  expect((await readHyperRegistry(directory)).endpoints[0].overrides).toEqual(overrides);
});

it('keeps discovered reasoning levels live when changing a display name, while respecting deliberate overrides', () => {
  const initial = hyperResolveModel('office', undefined, { efforts: ['low', 'high'], defaultEffort: 'low' });
  const renamed = hyperEditedOverride(initial, { ...initial, name: 'Office AI' });
  expect(renamed).toEqual({ id: 'office', name: 'Office AI' });
  const fresh: Parameters<typeof hyperResolveModel>[2] = { efforts: ['low', 'high', 'max'], defaultEffort: 'max' };
  expect(hyperResolveModel('office', renamed, fresh)).toMatchObject(fresh);
  const limited = hyperEditedOverride(initial, { ...initial, efforts: ['low'] });
  expect(hyperResolveModel('office', limited, fresh).efforts).toEqual(['low']);
  const preferred = hyperEditedOverride(initial, { ...initial, defaultEffort: 'high' });
  expect(hyperResolveModel('office', preferred, fresh)).toMatchObject({ efforts: fresh.efforts, defaultEffort: 'high' });
  expect(hyperEditedOverride(initial, { ...initial, name: 'Offline' }, { id: 'office', efforts: ['low', 'high'] }))
    .toMatchObject({ efforts: ['low', 'high'] });
});

it('routes duplicate IDs with the right key and gates parameters on supported selections on both APIs', async () => {
  await saveHyperRegistry(directory, { ...hyperRegistry(), endpoints: [{ ...extra, overrides: [override] }] });
  const calls: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
  const engine = new HyperBotsOpenAIEngine({ endpoint: route, fetch: async (url, init) => {
    calls.push({ url: String(url), headers: new Headers(init!.headers), body: JSON.parse(String(init!.body)) });
    if (calls.length === 2) return new Response('', { status: 404 });
    return Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }], output: [] });
  } });
  const send = (model: string) => engine.complete({ model, tools: [], messages: [] }, new AbortController().signal);
  await send(hyperEncode({ endpoint: 'primary', id: 'same', effort: 'low', fast: true }));
  expect(calls[0].headers.get('authorization')).toBe('Bearer first-secret');
  expect(calls[0].body).toEqual({ model: 'same', messages: [], stream: false });
  await send(hyperEncode({ endpoint: extra.id, id: 'same', effort: 'low', fast: true }));
  expect(calls[1].url).toBe(extra.baseUrl + '/chat/completions');
  expect(calls[1].headers.get('authorization')).toBe('Bearer second-secret');
  expect(calls[1].body).toMatchObject({ model: 'same', reasoning_effort: 'low', service_tier: 'priority' });
  expect(calls[2].body).toMatchObject({ reasoning: { effort: 'low' }, service_tier: 'priority' });
  expect(calls[2].body).not.toHaveProperty('reasoning_effort');
  await send(hyperEncode({ endpoint: extra.id, id: 'same' }));
  expect(calls[3].body.reasoning).toEqual({ effort: 'high' });
  expect(calls[3].body).not.toHaveProperty('service_tier');
  expect(unlock.mock.calls).toEqual([['first'], ['second'], ['second']]);
});

it('never falls back to primary after an endpoint is disabled or removed', async () => {
  const value = hyperEncode({ endpoint: extra.id, id: 'same' });
  await expect(route(value)).rejects.toThrow();
  await saveHyperRegistry(directory, { ...hyperRegistry(), endpoints: [{ ...extra, enabled: false }] });
  await expect(route(value)).rejects.toThrow();
  expect(await hyperCatalog(directory)).toHaveLength(1);
  expect(unlock).not.toHaveBeenCalled();
});

it('discovers enabled endpoints independently and keeps saved entries when one discovery fails', async () => {
  const disabled = { ...extra, id: randomUUID(), enabled: false };
  await saveHyperRegistry(directory, { ...hyperRegistry(), endpoints: [{ ...extra, overrides: [override] }, disabled] });
  const discover = vi.fn(async ({ baseUrl }: { baseUrl: string }) => {
    if (baseUrl === primary.base_url) throw new Error('offline');
    return ['same', 'fresh'];
  });
  const groups = await hyperCatalog(directory, discover);
  expect(discover).toHaveBeenCalledTimes(2);
  expect(groups[0].models).toEqual([{ id: primary.model }]);
  expect(groups[1].models).toEqual([override, { id: 'hidden' }, { id: 'fresh' }]);
});

it('uses endpoint-specific reported levels in picker, runtime and offline retries, including explicit opt-out', async () => {
  const model = 'gpt-6.1-sol';
  await saveHyperRegistry(directory, { ...hyperRegistry(), endpoints: [{ ...extra, model,
    overrides: [{ ...override, id: model, efforts: ['low', 'max'], defaultEffort: 'low' }] }] });
  const groups = await hyperCatalog(directory, async ({ baseUrl }) => ({
    discovered: [model],
    reported: [{ id: model, efforts: baseUrl === extra.baseUrl ? ['high', 'max'] : [] }],
  }));
  expect(groups[0].models.find(m => m.id === model)?.efforts).toEqual([]);
  expect(groups[1].models.find(m => m.id === model)?.efforts).toEqual(['max']);
  const offline = await hyperCatalog(directory, async () => { throw new Error('offline'); });
  expect(offline[1].models.find(m => m.id === model)?.efforts).toEqual(['max']);
  const selected = hyperEncode({ endpoint: extra.id, id: model, effort: 'max' });
  expect((await route(selected)).selection).toEqual({ id: model, effort: 'max', fast: false, contextWindow: 500000, maxOutputTokens: 128000 });
  expect((await route(hyperEncode({ endpoint: 'primary', id: model, effort: 'max' }))).selection?.effort).toBeUndefined();
  expect((await route(hyperEncode({ endpoint: extra.id, id: model, effort: 'low' }))).selection?.effort).toBeUndefined();
});

it('matches ID-only models exactly, leaves the provider default unset and respects explicitly disabled levels', async () => {
  const discovered = ['openai/gpt-5.4-mini-2026-03-17', 'gpt-5.2-pro', 'gpt-6.1-terra', 'gpt-5', 'gpt-5-chat-latest', 'gpt-4o', 'gpt-6.1-sol'];
  const overrides: HyperModel[] = [{ id: 'gpt-6.1-sol', efforts: [] }];
  await saveHyperRegistry(directory, { ...hyperRegistry(), endpoints: [{ ...extra, discovered, overrides }] });
  const [, group] = await hyperCatalog(directory);
  expect(group.models.slice(1).map(m => m.efforts)).toEqual([
    ['none', 'low', 'medium', 'high', 'xhigh'], ['medium', 'high', 'xhigh'],
    ['none', 'low', 'medium', 'high', 'xhigh', 'max'], ['minimal', 'low', 'medium', 'high'], undefined, undefined, [],
  ]);
  const pick = (id: string, effort?: 'none' | 'max') => route(hyperEncode({ endpoint: extra.id, id, effort }));
  expect((await pick('gpt-6.1-terra')).selection?.effort).toBeUndefined();
  expect((await pick('gpt-6.1-terra', 'none')).selection?.effort).toBe('none');
  expect((await pick('gpt-5.2-pro', 'none')).selection?.effort).toBeUndefined();
  expect((await pick('gpt-6.1-sol', 'max')).selection?.effort).toBeUndefined();
});

it('saves ID-only discovery for offline pickers and retries without introducing a provider default', async () => {
  await saveHyperRegistry(directory, { ...hyperRegistry(), endpoints: [extra] });
  const id = 'gpt-oss-20b';
  const live = await hyperCatalog(directory, async ({ baseUrl }) => baseUrl === extra.baseUrl
    ? { discovered: [id, 'hidden', id, '', '   ', 'x'.repeat(201)], reported: [] } : [id, id]);
  const saved = await readHyperRegistry(directory);
  expect(saved.primary.discovered).toEqual([id]);
  expect(saved.endpoints[0].discovered).toEqual([...extra.discovered, id]);
  expect(await hyperCatalog(directory)).toEqual(live);
  const offline = await hyperCatalog(directory, async () => { throw new Error('offline'); });
  expect(offline).toEqual(live);
  expect(offline[1].models.find(m => m.id === id)?.efforts).toEqual(['low', 'medium', 'high']);
  expect((await route(hyperEncode({ endpoint: extra.id, id }))).selection?.effort).toBeUndefined();
  expect((await route(hyperEncode({ endpoint: extra.id, id, effort: 'high' }))).selection?.effort).toBe('high');
});

it('retains endpoint capabilities across partial and ID-only reports, respecting explicit opt-out', async () => {
  const id = 'local';
  await hyperCatalog(directory, async () => ({ discovered: [id], reported: [{ id, efforts: ['medium', 'high'], defaultEffort: 'medium' }] }));
  await hyperCatalog(directory, async () => ({ discovered: [id, 'other'], reported: [] }));
  await hyperCatalog(directory, async () => ({ discovered: ['other'], reported: [{ id: 'other', efforts: ['low'] }] }));
  expect((await route(id)).selection?.effort).toBe('medium');
  expect((await hyperCatalog(directory))[0].models.find(m => m.id === id)?.efforts).toEqual(['medium', 'high']);
  await hyperCatalog(directory, async () => ({ discovered: [id], reported: [{ id, efforts: [] }] }));
  expect((await route(id)).selection?.effort).toBeUndefined();
  expect((await hyperCatalog(directory))[0].models.find(m => m.id === id)?.efforts).toEqual([]);
});

it('discards stale ID-only discovery when settings change during the request', async () => {
  const groups = await hyperCatalog(directory, async () => {
    await saveHyperRegistry(directory, { ...hyperRegistry(), endpoints: [extra] });
    return ['stale-id'];
  });
  expect(groups).toEqual(await hyperCatalog(directory));
  expect((await readHyperRegistry(directory)).primary.discovered).toEqual([]);
});

it('does not overwrite a settings change during discovery', async () => {
  await hyperCatalog(directory, async () => {
    await saveHyperRegistry(directory, { ...hyperRegistry(), endpoints: [extra] });
    return { discovered: ['same'], reported: [{ id: 'same', efforts: ['high'] }] };
  });
  const registry = await readHyperRegistry(directory);
  expect(registry.endpoints).toEqual([extra]);
  expect(registry.primary.reported).toBeUndefined();
});

it('routes two configured OpenCode models and their selected efforts through shared agent turns and bot chat', async () => {
  const baseUrl = 'https://opencode.ai/inference/openai/v1';
  const model = 'gpt-6.1-sol';
  const other = 'qwen3.8-max';
  await saveHyperRegistry(directory, { ...hyperRegistry(), endpoints: [{ ...extra, name: 'OpenCode', baseUrl, model,
    discovered: [other], overrides: [{ id: other, efforts: ['low', 'high'] }] }] });
  const groups = await hyperCatalog(directory);
  expect(groups[1].models[0].efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
  const source = 'root = HyperApp("Focus","clock","mint","Focus timer",[work])\nwork = HyperTimer("Focus",25)';
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  const engine = new HyperBotsOpenAIEngine({ endpoint: route, fetch: async (url, init) => {
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer second-secret');
    requests.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    if (String(url).endsWith('/responses')) return Response.json({output:[{type:'message',role:'assistant',content:[{type:'output_text',text:source}]}]});
    return Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] });
  } });
  const signal = new AbortController().signal;
  const transport = { kind: 'endpoint' as const, model: hyperEncode({ endpoint: extra.id, id: model, effort: 'max' }) };
  expect(await createHyperAgentModel(engine).sample({ model: transport.model, messages: [{role:'user',content:'Timer'}], tools: [], toolChoice: 'auto', maxOutputTokens: 16000, reasoning: true, stream: false }, signal)).toMatchObject({message: {content: source}});
  await engine.complete({ model: hyperEncode({ endpoint: extra.id, id: other, effort: 'low' }), tools: [], messages: [] }, signal);
  expect(requests).toMatchObject([
    { url: baseUrl + '/responses', body: { model, stream: false, reasoning: { effort: 'max' } } },
    { url: baseUrl + '/chat/completions', body: { model: other, stream: false, reasoning_effort: 'low' } },
  ]);
  expect(requests[0].body).not.toHaveProperty('reasoning_effort');
  expect(requests[1].body).not.toHaveProperty('reasoning');
});
