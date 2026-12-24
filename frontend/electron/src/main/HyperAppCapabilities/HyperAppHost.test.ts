import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { HyperAppBytes, HyperAppError, hyperAppBytes, hyperAppContract, type HyperAppCapabilityEvent } from '@shared/HyperAppCapabilities/HyperAppCapability';
import { createHyperAppHost, type HyperAppIdentity, type HyperAppSender } from './HyperAppHost';
import { hyperAppMain, type HyperAppCall, type HyperAppNeed, type HyperAppServices } from './HyperAppMain';

const n = z.strictObject({ n: z.number().optional() });
const card = { title: { key: 'hyperApps.access.asks', values: {} } };
const label = { key: 'hyperApps.access.allowed', values: {} };
const once = (grant = 'test:one'): HyperAppNeed => ({ ask: 'once', grant, label, card });

type Run = (args: any, call: HyperAppCall) => unknown;
const behavior: { run: Run; started: number } = { run: () => 'done', started: 0 };
const ran = vi.fn();
const hook = () => vi.fn(async (..._args: any[]): Promise<void> => {});
const lifecycle = { commit: hook(), discard: hook(), forget: hook(), revoked: hook(), act: hook(), panel: vi.fn(async (..._args: any[]): Promise<never[]> => []), start: vi.fn(), stop: vi.fn() };

const contract = hyperAppContract({
  id: 'ai',
  concurrency: 1,
  methods: {
    'test.once': { args: n }, 'test.every': { args: n }, 'test.never': { args: n }, 'test.silent': { args: n },
    'test.slow': { args: n, timeoutMs: 60 }, 'test.forever': { args: n, timeoutMs: 0 },
    'test.bytes': { args: z.strictObject({ data: hyperAppBytes(1000), copy: z.boolean().optional() }) },
    'test.simulate': { args: n }, 'test.refuse': { args: n },
    'test.small': { args: z.strictObject({ text: z.string() }), jsonBytes: 40 }, 'test.shared': { args: n }, 'test.wait': { args: z.strictObject({ text: z.string() }) },
  },
  manifest: [], prompt: '', mock: {} as never,
});
const run = (args: unknown, call: HyperAppCall) => { ran(call.name, call.mode); behavior.started++; return behavior.run(args, call); };
const handler = (permission: any, extra: object = {}) => ({ permission, draft: 'run' as const, preview: 'run' as const, run, ...extra });
const module = hyperAppMain(contract, () => ({
  ...lifecycle,
  handlers: {
    'test.once': handler((args: { n?: number }) => once(args.n === 2 ? 'test:two' : 'test:one')),
    'test.every': handler(() => ({ ask: 'every', card })),
    'test.never': handler(() => ({ ask: 'never', gesture: { ms: 1000, on: 'call' } })),
    'test.silent': handler('silent'),
    'test.slow': handler('silent'),
    'test.forever': handler(() => once()),
    'test.bytes': handler('silent'),
    'test.small': handler('silent'),
    'test.shared': handler(() => ({ ask: 'every', card, share: 'download' })),
    'test.wait': handler(() => once()),
    'test.simulate': handler(() => once(), { draft: () => 'simulated', preview: () => 'simulated' }),
    'test.refuse': handler(() => once(), { preview: 'refuse' }),
  },
}));

class FakeSender extends EventEmitter implements HyperAppSender {
  events: HyperAppCapabilityEvent[] = [];
  destroyed = false;
  constructor(readonly id: number) { super(); }
  send(_channel: string, payload: unknown) { this.events.push(payload as HyperAppCapabilityEvent); }
  isDestroyed() { return this.destroyed; }
  asks() { return this.events.filter(event => event.type === 'ask'); }
}

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);
const tick = () => new Promise(resolve => setTimeout(resolve, 5));
async function until(check: () => unknown, ms = 2000) {
  const end = Date.now() + ms;
  while (!check()) { if (Date.now() > end) throw new Error('timed out waiting'); await tick(); }
}
const aborted = (call: HyperAppCall) => new Promise((_, reject) => call.signal.addEventListener('abort', () => reject(call.signal.reason), { once: true }));

let dir: string;
let who: HyperAppIdentity | null;
let trusted: boolean;
let host: ReturnType<typeof createHyperAppHost>;
let sender: FakeSender;
const appId = randomUUID();

beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'hyper-app-host-'));
  who = { authType: 1, userId: '7', workspaceId: 'w1' };
  trusted = true;
  behavior.run = () => 'done'; behavior.started = 0;
  vi.clearAllMocks();
  host = createHyperAppHost({
    modules: [module], services: { supportDirectory: dir } as HyperAppServices, trusted: { isTrustedSender: () => trusted },
    identity: async () => who, graceMs: 60, log: () => {},
  });
  sender = new FakeSender(1);
});
afterEach(async () => {
  await host.stop();
  await fsp.rm(dir, { recursive: true, force: true });
});

const op = (raw: unknown, from: FakeSender = sender) => host.handle({ sender: from }, raw);
async function open(from: FakeSender = sender, app = appId) {
  const reply = await op({ op: 'open', appId: app, name: 'Test', workspaceId: 'w1', locale: 'en-US' }, from);
  expect(reply).toMatchObject({ ok: true });
  return (reply as { value: { session: string } }).value.session;
}
const call = (session: string, method: string, args: unknown = {}, extra: object = {}, from: FakeSender = sender) =>
  op({ op: 'call', session, id: randomUUID(), mode: 'saved', method, args, blobs: [], gestureAgeMs: 0, ...extra }, from);
async function answer(session: string, value: 'allow' | 'deny' | 'other' | 'dismiss', from: FakeSender = sender, index = 0) {
  await until(() => from.asks()[index]);
  const ask = from.asks()[index] as Extract<HyperAppCapabilityEvent, { type: 'ask' }>;
  await op({ op: 'answer', session, ask: ask.ask, answer: value }, from);
}
const appDir = (app = appId) => path.join(dir, 'hyper_apps', hash([1, '7']), hash('w1'), app);
const stored = async () => JSON.parse(await fsp.readFile(path.join(appDir(), 'grants.json'), 'utf8')).grants;
const draftDir = (app = appId) => path.join(dir, 'hyper_apps', '.staging', hash([1, '7']), hash('w1'), app);

describe('permission', () => {
  it('asks once, stores the answer and does not ask again', async () => {
    const session = await open();
    const first = call(session, 'test.once');
    await answer(session, 'allow');
    expect(await first).toEqual({ ok: true, value: 'done', blobs: [] });
    expect(await call(session, 'test.once')).toMatchObject({ ok: true, value: 'done' });
    expect(sender.asks()).toHaveLength(1);
    expect(await stored()).toMatchObject({ 'test:one': { state: 'allow', label } });
  });

  it('remembers a refusal without running the handler', async () => {
    const session = await open();
    const first = call(session, 'test.once');
    await answer(session, 'deny');
    expect(await first).toEqual({ ok: false, error: 'denied' });
    expect(await call(session, 'test.once')).toEqual({ ok: false, error: 'denied' });
    expect(sender.asks()).toHaveLength(1);
    expect(ran).not.toHaveBeenCalled();
  });

  it('answers closing the card with dismissed and stores nothing', async () => {
    const session = await open();
    const first = call(session, 'test.once');
    await answer(session, 'dismiss');
    expect(await first).toEqual({ ok: false, error: 'dismissed' });
    expect(existsSync(path.join(appDir(), 'grants.json'))).toBe(false);
    const second = call(session, 'test.once');
    await answer(session, 'allow', sender, 1);
    expect(await second).toMatchObject({ ok: true });
  });

  it('shows one card for parallel every-time calls that share a key, and stores nothing', async () => {
    const session = await open();
    const calls = [call(session, 'test.shared'), call(session, 'test.shared'), call(session, 'test.shared')];
    await answer(session, 'allow');
    for (const reply of await Promise.all(calls)) expect(reply).toMatchObject({ ok: true, value: 'done' });
    expect(sender.asks()).toHaveLength(1);
    // Nothing stored: the next call asks again.
    const later = call(session, 'test.shared');
    await answer(session, 'deny', sender, 1);
    expect(await later).toEqual({ ok: false, error: 'denied' });
    expect(existsSync(path.join(appDir(), 'grants.json'))).toBe(false);
  });

  it('asks for every call when the need is every, and passes the third answer on', async () => {
    behavior.run = (_args, context) => context.answer;
    const session = await open();
    const first = call(session, 'test.every');
    await answer(session, 'allow');
    expect(await first).toMatchObject({ ok: true, value: 'allow' });
    const second = call(session, 'test.every');
    await answer(session, 'other', sender, 1);
    expect(await second).toMatchObject({ ok: true, value: 'other' });
    expect(sender.asks()).toHaveLength(2);
  });

  it('runs the third answer on a once card without storing it', async () => {
    behavior.run = (_args, context) => context.answer;
    const session = await open();
    const first = call(session, 'test.once');
    await answer(session, 'other');
    expect(await first).toMatchObject({ ok: true, value: 'other' });
    expect(existsSync(path.join(appDir(), 'grants.json'))).toBe(false);
  });

  it('lists a grant allowed on this call in call.granted', async () => {
    behavior.run = (_args, context) => context.granted('test:');
    const session = await open();
    const first = call(session, 'test.once');
    await answer(session, 'allow');
    expect(await first).toMatchObject({ ok: true, value: ['test:one'] });
  });

  it('gives a call its own card after a queued card for the same grant was given up', async () => {
    const session = await open();
    const first = call(session, 'test.once');
    await until(() => sender.asks()[0]);
    const id = randomUUID();
    const queued = op({ op: 'call', session, id, mode: 'saved', method: 'test.once', args: { n: 2 }, blobs: [], gestureAgeMs: 0 });
    // Long enough for each call to reach its card, queued behind the first.
    await new Promise(resolve => setTimeout(resolve, 60));
    await op({ op: 'cancel', session, id });
    expect(await queued).toEqual({ ok: false, error: 'cancelled' });
    const again = call(session, 'test.once', { n: 2 });
    await new Promise(resolve => setTimeout(resolve, 60));
    await answer(session, 'allow');
    expect(await first).toMatchObject({ ok: true });
    await answer(session, 'allow', sender, 1);
    expect(await again).toMatchObject({ ok: true });
    expect(await stored()).toMatchObject({ 'test:two': { state: 'allow' } });
  });

  it('shows one card for calls waiting on the same grant', async () => {
    const session = await open();
    const both = Promise.all([call(session, 'test.once'), call(session, 'test.once')]);
    await answer(session, 'allow');
    expect((await both).map(reply => reply.ok)).toEqual([true, true]);
    expect(sender.asks()).toHaveLength(1);
  });

  it('needs a recent click for gesture methods', async () => {
    const session = await open();
    expect(await call(session, 'test.never', {}, { gestureAgeMs: undefined })).toEqual({ ok: false, error: 'needsClick' });
    expect(await call(session, 'test.never', {}, { gestureAgeMs: 5000 })).toEqual({ ok: false, error: 'needsClick' });
    expect(await call(session, 'test.never', {}, { gestureAgeMs: 10 })).toMatchObject({ ok: true });
    expect(sender.asks()).toHaveLength(0);
  });

  it('never asks in preview', async () => {
    const session = await open();
    expect(await call(session, 'test.once', {}, { mode: 'preview' })).toEqual({ ok: false, error: 'notInPreview' });
    expect(await call(session, 'test.refuse', {}, { mode: 'preview' })).toEqual({ ok: false, error: 'notInPreview' });
    expect(await call(session, 'test.simulate', {}, { mode: 'preview' })).toEqual({ ok: true, value: 'simulated', blobs: [] });
    expect(await call(session, 'test.silent', {}, { mode: 'preview' })).toMatchObject({ ok: true, value: 'done' });
    expect(sender.asks()).toHaveLength(0);
    expect(ran).toHaveBeenCalledTimes(1);
  });

  it('holds draft answers in memory until Save app and drops them on Cancel', async () => {
    const session = await open();
    const first = call(session, 'test.once', {}, { mode: 'draft' });
    await answer(session, 'allow');
    expect(await first).toMatchObject({ ok: true });
    expect(existsSync(path.join(appDir(), 'grants.json'))).toBe(false);
    expect(sender.events).toContainEqual({ type: 'dirty', appId, value: true });
    expect(await call(session, 'test.once', {}, { mode: 'draft' })).toMatchObject({ ok: true });
    expect(sender.asks()).toHaveLength(1);

    expect(await op({ op: 'commit', appId, workspaceId: 'w1' })).toEqual({ ok: true, value: true });
    expect(await stored()).toMatchObject({ 'test:one': { state: 'allow' } });
    expect(sender.events.at(-1)).toEqual({ type: 'dirty', appId, value: false });
    expect(lifecycle.commit).toHaveBeenCalledTimes(1);

    await op({ op: 'revoke', appId, workspaceId: 'w1', grant: 'test:one' });
    const third = call(session, 'test.once', {}, { mode: 'draft' });
    await answer(session, 'allow', sender, 1);
    await third;
    expect(await op({ op: 'discard', appId, workspaceId: 'w1' })).toEqual({ ok: true, value: true });
    expect(await stored()).toEqual({});
    expect(lifecycle.discard).toHaveBeenCalled();
  });

  it('drops the draft when the window reloads', async () => {
    const session = await open();
    const first = call(session, 'test.once', {}, { mode: 'draft' });
    await answer(session, 'allow');
    await first;
    sender.emit('did-navigate');
    await until(() => lifecycle.discard.mock.calls.length);
    const again = await open();
    const second = call(again, 'test.once', {}, { mode: 'draft' });
    await answer(again, 'allow', sender, 1);
    expect(await second).toMatchObject({ ok: true });
    expect(await call(session, 'test.silent')).toEqual({ ok: false, error: 'unavailable' });
  });
});

describe('calls', () => {
  it('cancels a running call', async () => {
    behavior.run = (_args, context) => aborted(context);
    const session = await open();
    const id = randomUUID();
    const pending = op({ op: 'call', session, id, mode: 'saved', method: 'test.silent', args: {}, blobs: [] });
    await until(() => behavior.started);
    await op({ op: 'cancel', session, id });
    expect(await pending).toEqual({ ok: false, error: 'cancelled' });
  });

  it('stops a call that runs past its time limit, but not while it waits for the person', async () => {
    behavior.run = (_args, context) => aborted(context);
    const session = await open();
    expect(await call(session, 'test.slow')).toEqual({ ok: false, error: 'timeout' });
    behavior.run = async () => { await new Promise(resolve => setTimeout(resolve, 100)); return 'late'; };
    const waiting = call(session, 'test.forever');
    await new Promise(resolve => setTimeout(resolve, 120));
    await answer(session, 'allow');
    expect(await waiting).toMatchObject({ ok: true, value: 'late' });
  });

  it('sends progress to the caller and events to every session of the app', async () => {
    behavior.run = (_args, context) => { context.progress({ fraction: 0.5, data: { step: 1 } }); context.emit('changed', { at: 2 }); return 'ok'; };
    const other = new FakeSender(2);
    const session = await open(), second = await open(other);
    const id = randomUUID();
    await op({ op: 'call', session, id, mode: 'saved', method: 'test.silent', args: {}, blobs: [] });
    expect(sender.events).toContainEqual({ type: 'progress', session, id, fraction: 0.5, label: undefined, data: { step: 1 } });
    expect(sender.events).toContainEqual({ type: 'event', session, event: 'changed', data: { at: 2 } });
    expect(other.events).toContainEqual({ type: 'event', session: second, event: 'changed', data: { at: 2 } });
    expect(other.events.some(event => event.type === 'progress')).toBe(false);
  });

  it('refuses a session used from another window', async () => {
    const session = await open();
    expect(await call(session, 'test.silent', {}, {}, new FakeSender(2))).toEqual({ ok: false, error: 'unavailable' });
  });

  it('refuses calls after the account or workspace changed', async () => {
    const session = await open();
    who = { authType: 1, userId: '7', workspaceId: 'w2' };
    expect(await call(session, 'test.silent')).toEqual({ ok: false, error: 'unavailable' });
    who = { authType: 1, userId: '8', workspaceId: 'w1' };
    expect(await call(session, 'test.silent')).toEqual({ ok: false, error: 'unavailable' });
    who = null;
    expect(await call(session, 'test.silent')).toEqual({ ok: false, error: 'unavailable' });
  });

  it('runs one call at a time in a capability with concurrency 1', async () => {
    let release!: () => void;
    behavior.run = () => new Promise<string>(resolve => { release = () => resolve('first'); });
    const session = await open();
    const first = call(session, 'test.silent');
    await until(() => behavior.started === 1);
    behavior.run = () => 'second';
    const second = call(session, 'test.silent');
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(behavior.started).toBe(1);
    release();
    expect([(await first).ok, (await second).ok]).toEqual([true, true]);
    expect(behavior.started).toBe(2);
  });

  it('answers every malformed request instead of throwing', async () => {
    const session = await open();
    const bad: unknown[] = [
      undefined, null, 1, 'x', [], {}, { op: 'nope' }, { op: 'open' }, { op: 'call', session },
      { op: 'call', session, id: 'x', mode: 'saved', method: 'test.silent', args: {}, blobs: [] },
      { op: 'call', session, id: randomUUID(), mode: 'live', method: 'test.silent', args: {}, blobs: [] },
      { op: 'call', session, id: randomUUID(), mode: 'saved', method: 'Test.Silent', args: {}, blobs: [] },
      { op: 'call', session, id: randomUUID(), mode: 'saved', method: 'test.silent', args: {}, blobs: [], extra: 1 },
      { op: 'put', session, type: 'x', bytes: 'not bytes' },
      { op: 'read', session, handle: randomUUID(), offset: -1 },
      { op: 'answer', session, ask: randomUUID(), answer: 'maybe' },
    ];
    for (const raw of bad) expect(await op(raw)).toEqual({ ok: false, error: 'badRequest' });
    expect(await call(session, 'test.missing')).toEqual({ ok: false, error: 'unavailable' });
    expect(await call(session, 'test.silent', { n: 'x' })).toEqual({ ok: false, error: 'badRequest' });
    expect(await call(session, 'test.silent', { n: 1, more: 2 })).toEqual({ ok: false, error: 'badRequest' });
    expect(await call(randomUUID(), 'test.silent')).toEqual({ ok: false, error: 'unavailable' });
    expect(await op({ op: 'read', session, handle: randomUUID(), offset: 0 })).toEqual({ ok: false, error: 'badRequest' });
    trusted = false;
    expect(await call(session, 'test.silent')).toEqual({ ok: false, error: 'denied' });
  });

  it('maps unexpected handler errors to failed and own codes to themselves', async () => {
    const session = await open();
    behavior.run = () => { throw new Error('secret detail'); };
    expect(await call(session, 'test.silent')).toEqual({ ok: false, error: 'failed' });
    behavior.run = () => { throw new HyperAppError('quotaFull'); };
    expect(await call(session, 'test.silent')).toEqual({ ok: false, error: 'quotaFull' });
  });
});

describe('bytes', () => {
  it('measures arguments in UTF-8 bytes, not string length', async () => {
    const session = await open();
    // 26 characters but 41 bytes: Hebrew letters take two bytes each.
    expect(await call(session, 'test.small', { text: 'א'.repeat(15) })).toEqual({ ok: false, error: 'tooLarge' });
    expect(await call(session, 'test.small', { text: 'a'.repeat(15) })).toMatchObject({ ok: true });
  });

  it('answers busy while calls already hold the in-flight budget, and frees it when they end', async () => {
    const small = createHyperAppHost({
      modules: [module], services: { supportDirectory: dir } as HyperAppServices, trusted: { isTrustedSender: () => true },
      identity: async () => who, graceMs: 60, log: () => {}, inflightBytes: 100,
    });
    try {
      const opened = await small.handle({ sender }, { op: 'open', appId, name: 'Test', workspaceId: 'w1', locale: 'en-US' }) as { value: { session: string } };
      const session = opened.value.session;
      // {"text":"x…x"} with 60 x is 71 bytes: one fits in 100, two do not.
      const ids: Record<string, string> = { a: randomUUID(), b: randomUUID(), c: randomUUID() };
      const send = (id: string) => small.handle({ sender }, { op: 'call', session, id: ids[id], mode: 'saved', method: 'test.wait', args: { text: 'x'.repeat(60) }, blobs: [], gestureAgeMs: 0 });
      const first = send('a');
      await until(() => sender.asks().length);
      expect(await send('b')).toEqual({ ok: false, error: 'busy' });
      await small.handle({ sender }, { op: 'cancel', session, id: ids.a });
      expect(await first).toEqual({ ok: false, error: 'cancelled' });
      const again = send('c');
      await until(() => sender.asks().length > 1);
      await small.handle({ sender }, { op: 'cancel', session, id: ids.c });
      expect(await again).toEqual({ ok: false, error: 'cancelled' });
    } finally { await small.stop(); }
  });
  it('moves a Blob into a handler and a result back out', async () => {
    behavior.run = async ({ data, copy }: { data: HyperAppBytes; copy?: boolean }, context) => {
      const text = await fsp.readFile(data.path, 'utf8');
      if (!copy) return text;
      const out = path.join(context.tmp, 'out.txt');
      await fsp.writeFile(out, text.toUpperCase());
      return { copy: new HyperAppBytes(out, text.length, 'text/plain'), size: text.length };
    };
    const session = await open();
    const put = await op({ op: 'put', session, type: 'text/plain', bytes: new TextEncoder().encode('hello ') }) as { value: { upload: string } };
    const upload = put.value.upload;
    expect(await op({ op: 'put', session, upload, type: 'text/plain', bytes: new TextEncoder().encode('world') })).toEqual({ ok: true, value: { upload, size: 11 } });
    const reply = await call(session, 'test.bytes', { data: null, copy: true }, { blobs: [{ path: ['data'], upload }] });
    expect(reply).toMatchObject({ ok: true, value: { copy: null, size: 11 }, blobs: [{ path: ['copy'], size: 11, type: 'text/plain' }] });
    const handle = (reply as { blobs: { handle: string }[] }).blobs[0].handle;
    const read = await op({ op: 'read', session, handle, offset: 0 }) as { value: Uint8Array };
    expect(new TextDecoder().decode(read.value)).toBe('HELLO WORLD');
    expect(await op({ op: 'read', session, handle, offset: 11 })).toEqual({ ok: false, error: 'badRequest' });
    // The upload belonged to that call only.
    expect(await call(session, 'test.bytes', { data: null }, { blobs: [{ path: ['data'], upload }] })).toEqual({ ok: false, error: 'badRequest' });
  });

  it('refuses forged bytes and blob paths that do not point at an empty slot', async () => {
    const session = await open();
    const forged = path.join(dir, 'secret.txt');
    await fsp.writeFile(forged, 'secret');
    expect(await call(session, 'test.bytes', { data: { path: forged, size: 6, type: '' } })).toEqual({ ok: false, error: 'badRequest' });
    const upload = async () => ((await op({ op: 'put', session, type: '', bytes: new Uint8Array([1]) })) as { value: { upload: string } }).value.upload;
    expect(await call(session, 'test.bytes', { data: null }, { blobs: [{ path: ['__proto__'], upload: await upload() }] })).toEqual({ ok: false, error: 'badRequest' });
    expect(await call(session, 'test.bytes', { data: 'x' }, { blobs: [{ path: ['data'], upload: await upload() }] })).toEqual({ ok: false, error: 'badRequest' });
    expect(await call(session, 'test.bytes', { data: null }, { blobs: [{ path: ['other'], upload: await upload() }] })).toEqual({ ok: false, error: 'badRequest' });
    expect(await call(session, 'test.bytes', { data: null }, { blobs: [{ path: ['data'], upload: randomUUID() }] })).toEqual({ ok: false, error: 'badRequest' });
    expect(ran).not.toHaveBeenCalled();
  });

  it('answers tooLarge for a Blob over the method limit', async () => {
    const session = await open();
    const put = await op({ op: 'put', session, type: '', bytes: new Uint8Array(1001) }) as { value: { upload: string } };
    expect(await call(session, 'test.bytes', { data: null }, { blobs: [{ path: ['data'], upload: put.value.upload }] })).toEqual({ ok: false, error: 'tooLarge' });
  });
});

describe('lifecycle', () => {
  it('aborts running and queued calls that rely on a revoked grant', async () => {
    const session = await open();
    behavior.run = (_args, context) => aborted(context);
    const first = call(session, 'test.forever');
    await answer(session, 'allow');
    await until(() => behavior.started === 1);
    const queued = call(session, 'test.forever');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(behavior.started).toBe(1);
    await op({ op: 'revoke', appId, workspaceId: 'w1', grant: 'test:one' });
    expect(await first).toEqual({ ok: false, error: 'denied' });
    expect(await queued).toEqual({ ok: false, error: 'denied' });
    expect(behavior.started).toBe(1);
  });

  it('lets a running call finish within the grace time before Save app, and cancels one that does not', async () => {
    const session = await open();
    behavior.run = () => new Promise(resolve => setTimeout(() => resolve('finished'), 20));
    const quick = call(session, 'test.silent', {}, { mode: 'draft' });
    await until(() => behavior.started === 1);
    await op({ op: 'commit', appId, workspaceId: 'w1' });
    expect(await quick).toMatchObject({ ok: true, value: 'finished' });

    behavior.run = (_args, context) => aborted(context);
    const stuck = call(session, 'test.forever', {}, { mode: 'draft' });
    await answer(session, 'allow');
    await until(() => behavior.started === 2);
    const started = Date.now();
    await op({ op: 'commit', appId, workspaceId: 'w1' });
    expect(Date.now() - started).toBeGreaterThanOrEqual(50);
    expect(await stuck).toEqual({ ok: false, error: 'cancelled' });
  });

  it('closes the app and removes its folder on Delete', async () => {
    const session = await open();
    const first = call(session, 'test.once');
    await answer(session, 'allow');
    await first;
    expect(existsSync(appDir())).toBe(true);
    expect(await op({ op: 'forget', appId, workspaceId: 'w1' })).toEqual({ ok: true, value: true });
    expect(existsSync(appDir())).toBe(false);
    expect(lifecycle.forget).toHaveBeenCalledTimes(1);
    expect(await call(session, 'test.silent')).toEqual({ ok: false, error: 'unavailable' });
    // Another workspace's app cannot be deleted from here.
    expect(await op({ op: 'forget', appId, workspaceId: 'w2' })).toEqual({ ok: false, error: 'denied' });
  });

  it('finishes an interrupted Delete when the account starts', async () => {
    await fsp.mkdir(appDir(), { recursive: true });
    await fsp.writeFile(path.join(appDir(), '.deleted'), '1');
    await fsp.writeFile(path.join(appDir(), 'grants.json'), '{}');
    expect(await op({ op: 'open', appId, name: 'Test', workspaceId: 'w1', locale: 'en-US' })).toEqual({ ok: false, error: 'unavailable' });
    await host.start();
    expect(existsSync(appDir())).toBe(false);
    expect(lifecycle.start).toHaveBeenCalledTimes(1);
    await open();
  });

  it('lists stored answers in the access panel', async () => {
    const session = await open();
    const first = call(session, 'test.once');
    await answer(session, 'deny');
    await first;
    const panel = await op({ op: 'panel', appId, workspaceId: 'w1' });
    expect(panel).toMatchObject({ ok: true, value: { usage: 0, grants: [{ grant: 'test:one', state: 'deny', label }], sections: [] } });
  });

  it('gives lifecycle hooks and act an emit that reaches the app', async () => {
    const session = await open();
    lifecycle.commit.mockImplementationOnce(async app => { app.emit('saved', 1); });
    lifecycle.act.mockImplementationOnce(async app => { app.emit('acted', 2); });
    expect(await op({ op: 'commit', appId, workspaceId: 'w1' })).toEqual({ ok: true, value: true });
    expect(await op({ op: 'act', appId, workspaceId: 'w1', capability: 'ai', row: 'r', action: 'a' })).toEqual({ ok: true, value: true });
    expect(sender.events).toContainEqual({ type: 'event', session, event: 'saved', data: 1 });
    expect(sender.events).toContainEqual({ type: 'event', session, event: 'acted', data: 2 });
  });

  it('lists answers given while editing as not saved yet, and passes the panel its language', async () => {
    const session = await open();
    const drafted = call(session, 'test.once', {}, { mode: 'draft' });
    await answer(session, 'deny');
    await drafted;
    expect(await op({ op: 'panel', appId, workspaceId: 'w1', locale: 'he' })).toMatchObject({ ok: true, value: { grants: [{ grant: 'test:one', state: 'deny', label, draft: true }] } });
    expect(lifecycle.panel).toHaveBeenLastCalledWith(expect.objectContaining({ appId }), 'he');
    expect(await op({ op: 'revoke', appId, workspaceId: 'w1', grant: 'test:one' })).toEqual({ ok: true, value: true });
    expect(await op({ op: 'panel', appId, workspaceId: 'w1' })).toMatchObject({ ok: true, value: { grants: [] } });
  });

  it('tells the window when main closed its session', async () => {
    const session = await open();
    await host.stop();
    expect(sender.events).toContainEqual({ type: 'closed', session });
  });

  it('refuses a draft call whose upload began before Save app', async () => {
    const session = await open();
    const put = (await op({ op: 'put', session, type: '', bytes: new Uint8Array([1]) })) as { value: { upload: string } };
    await op({ op: 'commit', appId, workspaceId: 'w1' });
    expect(await call(session, 'test.bytes', { data: null }, { mode: 'draft', blobs: [{ path: ['data'], upload: put.value.upload }] })).toEqual({ ok: false, error: 'cancelled' });
    expect(ran).not.toHaveBeenCalled();
  });

  it('refuses a draft call that waited for Save app or Cancel to finish', async () => {
    for (const step of ['commit', 'discard'] as const) {
      let finish!: () => void;
      lifecycle[step].mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
      const session = await open();
      const saving = op({ op: step, appId, workspaceId: 'w1' });
      await until(() => finish);
      const late = call(session, 'test.silent', {}, { mode: 'draft' });
      await tick();
      finish();
      await saving;
      expect(await late).toEqual({ ok: false, error: 'cancelled' });
    }
    expect(ran).not.toHaveBeenCalled();
    // The next draft call, made after them, runs.
    expect(await call(await open(), 'test.silent', {}, { mode: 'draft' })).toMatchObject({ ok: true });
  });

  it('drops the draft when its window goes away, also through a session it already replaced', async () => {
    const first = await open();
    const drafted = call(first, 'test.once', {}, { mode: 'draft' });
    await answer(first, 'allow');
    await drafted;
    await op({ op: 'close', session: first });
    await open();
    await host.closeSender(sender.id);
    expect(lifecycle.discard).toHaveBeenCalled();
    const again = await open();
    const asked = call(again, 'test.once', {}, { mode: 'draft' });
    await answer(again, 'allow', sender, 1);
    expect(await asked).toMatchObject({ ok: true });
  });

  it('refuses a draft call that was still reading its grants when Save app ended the draft', async () => {
    let release: (() => void) | undefined;
    const read = fsp.readFile.bind(fsp) as (...args: unknown[]) => Promise<unknown>;
    const spy = vi.spyOn(fsp, 'readFile').mockImplementation((async (...args: unknown[]) => {
      if (String(args[0]).endsWith('grants.json') && !release) await new Promise<void>(resolve => { release = resolve; });
      return read(...args);
    }) as never);
    try {
      const session = await open();
      const pending = call(session, 'test.simulate', {}, { mode: 'draft' });
      await until(() => release);
      await op({ op: 'commit', appId, workspaceId: 'w1' });
      release!();
      expect(await pending).toEqual({ ok: false, error: 'cancelled' });
    } finally { spy.mockRestore(); }
  });

  it('keeps the windows that wrote a draft when Save app fails, so closing one still drops it', async () => {
    const session = await open();
    const drafted = call(session, 'test.once', {}, { mode: 'draft' });
    await answer(session, 'allow');
    await drafted;
    lifecycle.commit.mockRejectedValueOnce(new Error('disk'));
    expect(await op({ op: 'commit', appId, workspaceId: 'w1' })).toMatchObject({ ok: false });
    await host.closeSender(sender.id);
    expect(lifecycle.discard).toHaveBeenCalled();
    const again = await open();
    const asked = call(again, 'test.once', {}, { mode: 'draft' });
    await answer(again, 'allow', sender, 1);
    expect(await asked).toMatchObject({ ok: true });
  });

  it('lets a Cancel already running finish before stop() removes drafts', async () => {
    let finish: (() => void) | undefined;
    lifecycle.discard.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    await open();
    const cancelling = op({ op: 'discard', appId, workspaceId: 'w1' });
    await until(() => finish);
    let stopped = false;
    const stopping = host.stop().then(() => { stopped = true; });
    await tick();
    expect(stopped).toBe(false);
    finish!();
    await cancelling; await stopping;
    expect(stopped).toBe(true);
  });

  it('refuses a session that finishes opening after stop() or during Delete', async () => {
    let release: (() => void) | undefined;
    const mkdir = fsp.mkdir.bind(fsp) as (...args: unknown[]) => Promise<unknown>;
    const spy = vi.spyOn(fsp, 'mkdir').mockImplementation((async (...args: unknown[]) => {
      if (String(args[0]).includes(path.join('.staging', 'sessions')) && !release) await new Promise<void>(resolve => { release = resolve; });
      return mkdir(...args);
    }) as never);
    try {
      const opening = op({ op: 'open', appId, name: 'Test', workspaceId: 'w1', locale: 'en-US' });
      await until(() => release);
      const stopping = host.stop();
      release!();
      expect(await opening).toEqual({ ok: false, error: 'unavailable' });
      await stopping;
    } finally { spy.mockRestore(); }
    let finish: (() => void) | undefined;
    lifecycle.forget.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    await open();
    const deleting = op({ op: 'forget', appId, workspaceId: 'w1' });
    await until(() => finish);
    expect(await op({ op: 'open', appId, name: 'Test', workspaceId: 'w1', locale: 'en-US' })).toEqual({ ok: false, error: 'unavailable' });
    finish!();
    expect(await deleting).toEqual({ ok: true, value: true });
  });

  it('keeps the grants of a Save app that was running when stop() began', async () => {
    const session = await open();
    const drafted = call(session, 'test.once', {}, { mode: 'draft' });
    await answer(session, 'allow');
    await drafted;
    let finish: (() => void) | undefined;
    lifecycle.commit.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const committing = op({ op: 'commit', appId, workspaceId: 'w1' });
    await until(() => finish);
    const stopping = host.stop();
    finish!();
    expect(await committing).toEqual({ ok: true, value: true });
    await stopping;
    expect(await stored()).toMatchObject({ 'test:one': { state: 'allow' } });
  });

  it('refuses a session whose account check was still running when stop() began', async () => {
    let release: (() => void) | undefined;
    const slow = createHyperAppHost({
      modules: [module], services: { supportDirectory: dir } as HyperAppServices, trusted: { isTrustedSender: () => true },
      identity: () => release ? Promise.resolve(who) : new Promise(resolve => { release = () => resolve(who); }), graceMs: 60, log: () => {},
    });
    const opening = slow.handle({ sender }, { op: 'open', appId, name: 'Test', workspaceId: 'w1', locale: 'en-US' });
    await until(() => release);
    const stopping = slow.stop();
    release!();
    expect(await opening).toEqual({ ok: false, error: 'unavailable' });
    await stopping;
  });

  it('refuses a session whose window navigated away while it was opening', async () => {
    let release: (() => void) | undefined;
    const mkdir = fsp.mkdir.bind(fsp) as (...args: unknown[]) => Promise<unknown>;
    const spy = vi.spyOn(fsp, 'mkdir').mockImplementation((async (...args: unknown[]) => {
      if (String(args[0]).includes(path.join('.staging', 'sessions')) && !release) await new Promise<void>(resolve => { release = resolve; });
      return mkdir(...args);
    }) as never);
    try {
      const opening = op({ op: 'open', appId, name: 'Test', workspaceId: 'w1', locale: 'en-US' });
      await until(() => release);
      sender.emit('did-navigate');
      await tick();
      release!();
      expect(await opening).toEqual({ ok: false, error: 'unavailable' });
    } finally { spy.mockRestore(); }
  });

  it.each(['stop', 'navigate'])('refuses a session that waited for an earlier stop() when another %s came meanwhile', async what => {
    await open();
    let finish: (() => void) | undefined;
    lifecycle.discard.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const first = host.stop();
    await until(() => finish);
    const opening = op({ op: 'open', appId, name: 'Test', workspaceId: 'w1', locale: 'en-US' });
    await tick();
    const second = what === 'stop' ? host.stop() : (sender.emit('did-navigate'), Promise.resolve());
    finish!();
    await first;
    expect(await opening).toEqual({ ok: false, error: 'unavailable' });
    await second;
  });

  it('removes draft folders when stopped', async () => {
    const session = await open();
    await call(session, 'test.silent', {}, { mode: 'draft' });
    await fsp.mkdir(draftDir(), { recursive: true });
    await fsp.writeFile(path.join(draftDir(), 'staged'), 'x');
    await host.stop();
    expect(existsSync(draftDir())).toBe(false);
    expect(lifecycle.discard).toHaveBeenCalled();
  });

  it('never overwrites a grants file it cannot read', async () => {
    await fsp.mkdir(appDir(), { recursive: true });
    await fsp.writeFile(path.join(appDir(), 'grants.json'), '{not json');
    expect(await op({ op: 'revoke', appId, workspaceId: 'w1', grant: 'test:one' })).toMatchObject({ ok: false });
    expect(await fsp.readFile(path.join(appDir(), 'grants.json'), 'utf8')).toBe('{not json');
  });

  it('closes sessions and drops drafts when stopped', async () => {
    const session = await open();
    await host.start();
    behavior.run = (_args, context) => aborted(context);
    const pending = call(session, 'test.silent');
    await until(() => behavior.started);
    void host.stop();
    expect(await pending).toEqual({ ok: false, error: 'cancelled' });
    expect(lifecycle.stop).toHaveBeenCalledTimes(1);
  });
});
