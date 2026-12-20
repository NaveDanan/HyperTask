import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { hyperEncode, hyperOverride, hyperRegistry, type HyperModel } from '@shared/HyperModels';
import { hyperCatalog, hyperRouteModel, readHyperRegistry, saveHyperRegistry } from './HyperModelRegistry';
import { HyperBotsOpenAIEngine } from './HyperBotsEngine';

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
