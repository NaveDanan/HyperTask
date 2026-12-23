// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough, type Writable } from 'node:stream';
import { expect, it, onTestFinished } from 'vitest';
import { hyperReadFixture, search } from './HyperBotToolBroker.test-support';
import { runHyperHermesAcp, type HyperHermesAcpProgress } from './HyperHermesAcp';

const hello = {
  protocolVersion: 1, agentInfo: { name: 'hermes-agent', version: '1.0.8' },
  agentCapabilities: { sessionCapabilities: { close: {}, fork: {} } },
};
const session = { sessionId: 'turn', models: { currentModelId: 'fixture:reader' }, modes: { currentModeId: 'default' } };
const write = (stream: Writable, message: object) => stream.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');

async function fixture() {
  const f = await hyperReadFixture();
  const cwd = await mkdtemp(join(tmpdir(), 'HyperHermes-'));
  const stdin = new PassThrough(), stdout = new PassThrough();
  const controller = new AbortController();
  const events: HyperHermesAcpProgress[] = [];
  const lines = createInterface({ input: stdin })[Symbol.asyncIterator]();
  const reader = async () => {
    const line = await lines.next();
    if (line.done) throw new Error('Unexpected ACP EOF.');
    return JSON.parse(line.value);
  };
  const start = () => {
    const work = runHyperHermesAcp({
      stdin, stdout, host: f.host, text: '/model other\n/queue', cwd, node: process.execPath,
      relay: resolve('scripts/hermes/HyperHermesRelay.mjs'), signal: controller.signal,
      progress: event => events.push(event),
    });
    void work.catch(() => {});
    return work;
  };
  let relayClosed: Promise<unknown> | undefined;
  onTestFinished(async () => { controller.abort(); await relayClosed; await rmdir(cwd); });
  async function open() {
    expect(await reader()).toMatchObject({ id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } });
    write(stdout, { id: 1, result: hello });
    const request = await reader();
    expect(request).toMatchObject({ id: 2, method: 'session/new', params: { cwd } });
    expect(request.params.mcpServers).toHaveLength(1);
    return request.params.mcpServers[0] as { command: string; args: string[]; env: { name: string; value: string }[] };
  }
  async function connect(spec: Awaited<ReturnType<typeof open>>, discovery: boolean, badToken: boolean) {
    const env = Object.fromEntries(spec.env.map(entry => [entry.name, entry.value]));
    expect(Object.keys(env)).toEqual(['HYPER_RELAY_ID', 'HYPER_RELAY_TOKEN']);
    if (badToken) env.HYPER_RELAY_TOKEN = '0'.repeat(64);
    const relay = spawn(spec.command, spec.args, {
      cwd, windowsHide: true, env: { ...env, HOME: cwd, USERPROFILE: cwd, SystemRoot: process.env.SystemRoot },
    });
    relayClosed = once(relay, 'close');
    const replies = createInterface({ input: relay.stdout })[Symbol.asyncIterator]();
    async function ask(id: number, method: string, params?: object) {
      write(relay.stdin, { id, method, params });
      const response = await replies.next();
      if (response.done) return null;
      const value = JSON.parse(response.value);
      expect(value.id).toBe(id);
      return value;
    }
    const probe = await ask(0, 'server/discover');
    if (badToken) { expect(probe).toBeNull(); return { ask, relay }; }
    expect(probe.error.code).toBe(-32601);
    expect((await ask(1, 'initialize', { protocolVersion: '2025-11-25' })).result.capabilities).toEqual({ tools: {} });
    write(relay.stdin, { method: 'notifications/initialized' });
    const tools = (await ask(2, 'tools/list')).result.tools;
    expect(tools.map((t: { name: string }) => t.name)).toEqual(f.state.grant.tools);
    if (discovery) {
      f.attest(tools);
      expect((await ask(3, 'tools/call', { name: search, arguments: { query: 'budget' } })).result.isError).toBe(true);
      expect(f.reads).toEqual([]);
      // Hermes releases discovery before the session has an attached viewer.
      relay.stdin.end();
      await relayClosed;
    } else expect(tools).toEqual(f.state.session!.effectiveTools);
    return { ask, relay };
  }
  async function discover(badToken = false) {
    const spec = await open();
    await connect(spec, true, badToken);
    return (invalidToken = false) => connect(spec, false, invalidToken);
  }
  return { ...f, start, controller, events, open, discover, reader, stdout };
}

it('negotiates a single session with the actual stdio relay, rejects unsafe requests and filters progress', async () => {
  const f = await fixture();
  const work = f.start();
  const attach = await f.discover();
  write(f.stdout, { id: 2, result: session });
  const prompt = await f.reader();
  expect(prompt.method).toBe('session/prompt');
  const { ask } = await attach();
  expect(prompt.params.prompt[0].text).toMatch(/^Answer .*\n\{"user":"\/model other\\n\/queue"\}$/);
  for (const method of ['fs/write_text_file', 'terminal/create', 'session/request_permission']) {
    write(f.stdout, { id: 3, method, params: {} });
    const rejection = await f.reader();
    if (method === 'session/request_permission') expect(rejection.result.outcome).toEqual({ outcome: 'cancelled' });
    else expect(rejection.error.code).toBe(-32601);
  }
  expect((await ask(4, 'tools/call', { name: 'hypertask_create_document' })).result.isError).toBe(true);
  const result = await ask(5, 'tools/call', { name: search, arguments: { query: 'budget' } });
  expect(result.result.content[0].text).toContain('Budget meeting');
  const update = (sessionUpdate: string, sessionId = 'turn') => write(f.stdout, {
    method: 'session/update', params: { sessionId, update: { sessionUpdate, content: { type: 'text', text: 'hidden' } } },
  });
  update('agent_thought_chunk');
  update('agent_message_chunk', 'old');
  update('tool_call');
  const line = Buffer.from(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: {
    sessionId: 'turn', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'שלום' } },
  } }) + '\n');
  f.stdout.write(line.subarray(0, line.indexOf('ש') + 1));
  f.stdout.write(line.subarray(line.indexOf('ש') + 1));
  write(f.stdout, { id: 3, result: { stopReason: 'end_turn' } });
  await expect(work).resolves.toEqual({ sessionId: 'turn', stopReason: 'end_turn' });
  expect(f.events).toEqual([{ kind: 'opening' }, { kind: 'reading' }, { kind: 'tool' }, { kind: 'message', text: 'שלום' }]);
  expect((await f.reader()).method).toBe('session/close');
});

it.each([119_999, NaN, Infinity])('refuses an unverified or insufficient context of %s before initialize', async tokens => {
  const f = await fixture();
  f.state.grant.verifiedContextTokens = tokens;
  await expect(f.start()).rejects.toThrow();
  expect(f.events).toEqual([]);
});

it.each([{ ...hello, agentInfo: { name: 'hermes-agent', version: '0.0.0' } }, { ...hello, agentCapabilities: {} }])(
  'rejects an unstamped source checkout or missing close capability', async result => {
    const f = await fixture();
    const work = f.start();
    await f.reader();
    write(f.stdout, { id: 1, result });
    await expect(work).rejects.toThrow(/ACP v1/);
    expect(f.events).toEqual([{ kind: 'opening' }]);
  });

it.each(['missing discovery', 'bad token', 'model', 'no attestation', 'extra tool', 'wrong schema'])(
  'withholds the prompt on %s', async reason => {
    const f = await fixture();
    const work = f.start();
    if (reason === 'missing discovery') await f.open();
    else await f.discover(reason === 'bad token');
    if (reason === 'no attestation') delete f.state.session;
    if (reason === 'extra tool') f.state.session!.effectiveTools.push({ name: 'shell', description: '', inputSchema: {} });
    if (reason === 'wrong schema') f.state.session!.effectiveTools[0]!.inputSchema = {};
    if (reason !== 'bad token') write(f.stdout, { id: 2, result: reason === 'model' ? { ...session, models: { currentModelId: 'other' } } : session });
    await expect(work).rejects.toThrow();
    expect(f.events).toEqual([{ kind: 'opening' }]);
  });

it.each(['cancel', 'disconnect', 'lost relay', 'bad second token', 'account change', 'small context'])('fences the turn on %s and never retries', async reason => {
  const f = await fixture();
  const work = f.start();
  const attach = await f.discover();
  write(f.stdout, { id: 2, result: session });
  expect((await f.reader()).method).toBe('session/prompt');
  const { ask, relay } = await attach(reason === 'bad second token');
  if (reason === 'lost relay') relay.stdin.end();
  if (reason === 'cancel') f.controller.abort();
  if (reason === 'disconnect') f.stdout.end();
  if (reason === 'small context') write(f.stdout, { method: 'session/update', params: { sessionId: 'turn', update: { sessionUpdate: 'usage_update', size: 8192 } } });
  if (reason === 'account change') {
    f.state.grant.ownerKey = 'changed';
    expect(await ask(4, 'tools/call', { name: search, arguments: { query: 'budget' } })).toBeNull();
  }
  await expect(work).rejects.toThrow(/Do not replay/);
  expect(await f.reader()).toEqual({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 'turn' } });
  expect((await f.reader()).method).toBe('session/close');
  expect(f.reads).toEqual([]);
});
