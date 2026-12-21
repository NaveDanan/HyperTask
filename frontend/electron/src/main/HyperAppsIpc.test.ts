import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { HyperAppsChannel as channels } from '@shared/HyperApps';
import { HyperBotsOpenAIEngine } from './HyperBotsEngine';
import { registerHyperAppsIpc } from './HyperAppsIpc';

const handlers = vi.hoisted(() => new Map<string, (event: unknown, args: unknown) => Promise<unknown>>());
vi.mock('electron', () => ({ ipcMain: {
  handle: (name: string, handler: (event: unknown, args: unknown) => Promise<unknown>) => handlers.set(name, handler),
} }));

const source = 'root = HyperApp("Focus","clock","mint","",[work])\nwork = HyperTimer("Focus",25)';
const input = { id: randomUUID(), request: 'Build a timer', linked: false, transport: { kind: 'endpoint', model: 'local-app' } };

function setup(fetch: typeof globalThis.fetch) {
  const sender = Object.assign(new EventEmitter(), { send: vi.fn() });
  const event = { sender };
  const engine = new HyperBotsOpenAIEngine({ endpoint: async () => ({
    baseUrl: 'http://127.0.0.1:9999/v1', defaultModel: 'local-app', apiKey: '',
  }), fetch });
  registerHyperAppsIpc({ isTrustedSender: value => Object.is(value, event), broadcast: vi.fn(), webContents: () => [] }, engine);
  return { sender, build: (args: unknown = input) => handlers.get(channels.build)!(event, args) };
}

it.each(['chat', 'responses'])('drives a real %s tool exchange for an endpoint with unknown capabilities', async route => {
  let turn = 0;
  const h = setup(async (url, init) => {
    const responses = String(url).endsWith('/responses');
    if (route === 'responses' && !responses) return new Response('', { status: 404 });
    const body = JSON.parse(String(init!.body));
    expect(body).toMatchObject({ model: 'local-app', stream: false, tool_choice: 'auto' });
    expect(body.tools).toHaveLength(4);
    turn++;
    if (turn === 2) {
      const output = (responses ? body.input : body.messages).at(-1);
      expect(output).toMatchObject(responses
        ? { type: 'function_call_output', call_id: 'inspect' }
        : { role: 'tool', tool_call_id: 'inspect' });
      expect(JSON.parse(responses ? output.output : output.content)).toEqual({ source: '', revision: 0, linked: false });
    }
    const id = turn === 1 ? 'inspect' : 'finish';
    const fn = { name: 'app_' + id, arguments: JSON.stringify(turn === 1 ? {} : { revision: 0, source }) };
    return Response.json(responses
      ? { output: [{ type: 'function_call', call_id: id, ...fn }] }
      : { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: fn }] } }] });
  });
  expect(await h.build()).toEqual({ ok: true, value: source });
  expect(turn).toBe(2);
  expect(h.sender.send.mock.calls.map(([channel, progress]) => [channel, progress.id, progress.activity])).toEqual(
    ['generate', 'inspect', 'finish'].map(step => [channels.progress, input.id, step]));
  expect(h.sender.listenerCount('destroyed')).toBe(0);
});

it('honors an explicitly text-only provider and keeps foreign payloads out of model requests', async () => {
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init!.body));
    expect(body.stream).toBe(true);
    expect(body.tools).toBeUndefined();
    return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: source } }] }) + '\n\ndata: [DONE]\n\n');
  });
  const h = setup(fetch);
  expect(await handlers.get(channels.build)!({}, input)).toMatchObject({ ok: false });
  expect(await h.build({ ...input, files: ['secret-record'] })).toMatchObject({ ok: false });
  expect(await h.build({ ...input, transport: { ...input.transport, tools: 'true' } })).toMatchObject({ ok: false });
  expect(await h.build({ ...input, previous: 'invalid' })).toMatchObject({ ok: false });
  expect(fetch).not.toHaveBeenCalled();
  expect(await h.build({ ...input, transport: { ...input.transport, tools: false } })).toEqual({ ok: true, value: source });
  expect(fetch).toHaveBeenCalledOnce();
  expect(h.sender.send.mock.calls.at(-1)?.[1]).toMatchObject({ source, activity: 'finish' });
});

it('drops late results when the app window navigates away and releases the run slot', async () => {
  const fetch = vi.fn(async () => {
    h.sender.emit('did-start-loading');
    return Response.json({ choices: [{ message: { role: 'assistant', content: source } }] });
  });
  const h = setup(fetch);
  expect(await h.build()).toMatchObject({ ok: false });
  expect(await h.build()).toMatchObject({ ok: false });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(h.sender.send.mock.calls.every(([, update]) => update.activity === 'generate' && !update.source)).toBe(true);
  expect(h.sender.listenerCount('did-start-loading')).toBe(0);
});
