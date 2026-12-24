import { describe, expect, it, vi } from 'vitest';
import type { HyperAppCapabilityEvent, HyperAppCapabilityOp, HyperAppCard } from '@shared/HyperAppCapabilities/HyperAppCapability';
import type { HyperAppCapabilityResult } from '@shared/HyperApps';
import { HyperAppForwarder, hyperAppSplitBlobs, type HyperAppForwarderState, type HyperAppIdentity } from './HyperAppForwarder';

type Reply = HyperAppCapabilityResult | Promise<HyperAppCapabilityResult> | undefined;
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; };
const app: HyperAppIdentity = { id: 'app-1', name: 'Budget', mode: 'draft', workspaceId: 'ws-1' };
const card: HyperAppCard = { title: { key: 'hyperApps.cap.files.name' } };

/** A main process stand-in: one session, uploads kept as bytes, calls answered by `handle` or echoed. */
function setup(options: { handle?: (op: HyperAppCapabilityOp) => Reply; app?: HyperAppIdentity | undefined; slice?: number; inflight?: number; noApi?: boolean; gestureAge?: () => number | undefined } = {}) {
  const listeners = new Set<(event: HyperAppCapabilityEvent) => void>();
  const uploads = new Map<string, number[]>();
  const capability = vi.fn(async (op: HyperAppCapabilityOp): Promise<HyperAppCapabilityResult> => {
    const custom = options.handle?.(op);
    if (custom !== undefined) return custom;
    switch (op.op) {
      case 'open': return { ok: true, value: { session: 's1' } };
      case 'put': {
        const id = op.upload ?? 'u' + (uploads.size + 1);
        const bytes = [...(uploads.get(id) ?? []), ...op.bytes];
        uploads.set(id, bytes);
        return { ok: true, value: { upload: id, size: bytes.length } };
      }
      case 'call': return { ok: true, value: { echo: op.args }, blobs: [] };
      default: return { ok: true, value: true };
    }
  });
  const onCapability = vi.fn((listener: (event: HyperAppCapabilityEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; });
  const post = vi.fn(), onState = vi.fn<(state: HyperAppForwarderState) => void>();
  const channel = crypto.randomUUID();
  const forwarder = new HyperAppForwarder({
    api: options.noApi ? { onCapability } : { capability, onCapability }, channel, post, onState,
    app: () => 'app' in options ? options.app : app, locale: () => 'he', gestureAge: options.gestureAge ?? (() => 1234), slice: options.slice, inflight: options.inflight,
  });
  const ops = (name?: HyperAppCapabilityOp['op']) => capability.mock.calls.map(call => call[0]).filter(op => !name || op.op === name);
  const emit = (event: HyperAppCapabilityEvent) => { for (const listener of listeners) listener(event); };
  const replies = () => post.mock.calls.map(call => call[0]).filter(message => 'ok' in message);
  return { forwarder, capability, ops, emit, post, replies, onState, channel, uploads, listeners };
}
const request = (method: string, args: unknown = {}) => ({ id: crypto.randomUUID(), method, args });
const text = (blob: Blob) => blob.text();

describe('hyperAppSplitBlobs', () => {
  it('replaces every Blob by null and lists it by its path, nested arrays included', () => {
    const a = new Blob(['a']), b = new Blob(['b']), c = new Blob(['c']);
    const { json, blobs } = hyperAppSplitBlobs({ name: 'x', data: a, list: [1, b, { deep: [c] }], keep: true });
    expect(json).toEqual({ name: 'x', data: null, list: [1, null, { deep: [null] }], keep: true });
    expect(blobs).toEqual([{ path: ['data'], blob: a }, { path: ['list', 1], blob: b }, { path: ['list', 2, 'deep', 0], blob: c }]);
  });
  it('drops prototype keys and keeps JSON plain', () => {
    const hidden = new Blob(['h']);
    const value = JSON.parse('{"__proto__":{"x":1},"constructor":2,"prototype":3,"ok":4}');
    value.data = hidden;
    const { json, blobs } = hyperAppSplitBlobs({ ...value, ['__proto__']: { data: hidden }, nested: { ['__proto__']: hidden } });
    expect(Object.keys(json as object).sort()).toEqual(['data', 'nested', 'ok']);
    expect(Object.keys((json as { nested: object }).nested)).toEqual([]);
    expect(blobs).toEqual([{ path: ['data'], blob: hidden }]);
    expect(hyperAppSplitBlobs({ at: new Date(0), bad: new Date(NaN), n: Infinity, gone: undefined, list: [undefined] }).json)
      .toEqual({ at: '1970-01-01T00:00:00.000Z', bad: null, n: null, list: [null] });
    expect(hyperAppSplitBlobs(undefined).json).toEqual({});
  });
  it('refuses cycles, functions and deep nesting', () => {
    const cycle: Record<string, unknown> = {}; cycle.self = cycle;
    expect(() => hyperAppSplitBlobs(cycle)).toThrow('badRequest');
    expect(() => hyperAppSplitBlobs({ f: () => 1 })).toThrow('badRequest');
    let deep: unknown = 1; for (let i = 0; i < 40; i++) deep = [deep];
    expect(() => hyperAppSplitBlobs(deep)).toThrow('badRequest');
    const shared = { x: 1 };
    expect(hyperAppSplitBlobs({ a: shared, b: shared }).json).toEqual({ a: { x: 1 }, b: { x: 1 } });
  });
});

describe('HyperAppForwarder', () => {
  it('opens one session for the app, however many calls it makes', async () => {
    const t = setup();
    t.forwarder.start();
    await Promise.all([t.forwarder.call(request('files.save')), t.forwarder.call(request('files.save'))]);
    expect(t.ops('open')).toEqual([{ op: 'open', appId: 'app-1', name: 'Budget', workspaceId: 'ws-1', locale: 'he' }]);
  });

  it('uploads each Blob in slices before the call names it', async () => {
    const t = setup({ slice: 4 });
    const req = request('files.save', { name: 'a.txt', data: new Blob(['abcdefghij'], { type: 'text/plain' }), empty: [new Blob([])] });
    await t.forwarder.call(req);
    const puts = t.ops('put') as Extract<HyperAppCapabilityOp, { op: 'put' }>[];
    expect(puts.map(put => [put.upload, new TextDecoder().decode(put.bytes), put.type])).toEqual([
      [undefined, 'abcd', 'text/plain'], ['u1', 'efgh', 'text/plain'], ['u1', 'ij', 'text/plain'], [undefined, '', ''],
    ]);
    expect(new TextDecoder().decode(new Uint8Array(t.uploads.get('u1')!))).toBe('abcdefghij');
    expect(t.ops('call')).toEqual([{
      op: 'call', session: 's1', id: req.id, mode: 'draft', method: 'files.save', args: { name: 'a.txt', data: null, empty: [null] },
      blobs: [{ path: ['data'], upload: 'u1' }, { path: ['empty', 0], upload: 'u2' }], gestureAgeMs: 1234,
    }]);
    expect(t.replies()).toEqual([{ version: 1, channel: t.channel, id: req.id, ok: true, value: { echo: { name: 'a.txt', data: null, empty: [null] } } }]);
  });

  it('names the call its progress belongs to, so the bar can cancel it', async () => {
    const pending = deferred<HyperAppCapabilityResult>();
    const t = setup({ handle: op => op.op === 'call' ? pending.promise : undefined });
    const asked = request('files.save');
    const running = t.forwarder.call(asked);
    await flush();
    t.emit({ type: 'progress', session: 's1', id: asked.id, fraction: 0.5, label: { key: 'hyperApps.access.sending' } });
    expect(t.onState.mock.calls.at(-1)![0].progress).toEqual({ id: asked.id, fraction: 0.5, label: { key: 'hyperApps.access.sending' } });
    t.forwarder.cancel(asked.id);
    expect(t.ops('cancel')).toEqual([{ op: 'cancel', session: 's1', id: asked.id }]);
    pending.resolve({ ok: false, error: 'cancelled' }); await running;
  });

  it('shows a large upload in the bar and clears it when done', async () => {
    const t = setup({ slice: 4 });
    await t.forwarder.call(request('files.save', { data: new Blob(['x'.repeat(20)]) }));
    const states = t.onState.mock.calls.map(call => call[0]);
    // The bar reads one shared object, so check the label on each update and the fraction at the end.
    const shown = states.filter(state => state.progress);
    expect(shown).toHaveLength(5);
    for (const state of shown) expect(state.progress?.label).toEqual({ key: 'hyperApps.access.sending' });
    expect(shown.at(-1)?.progress?.fraction).toBe(1);
    expect(states.at(-1)).toEqual({ ask: undefined, progress: undefined });
    const small = setup({ slice: 4 });
    await small.forwarder.call(request('files.save', { data: new Blob(['x'.repeat(16)]) }));
    expect(small.onState.mock.calls.some(call => call[0].progress)).toBe(false);
  });

  it('reads reply bytes back into a Blob at their path', async () => {
    const content = new TextEncoder().encode('abcdefghij');
    const t = setup({ slice: 4, handle: op => {
      if (op.op === 'call') return { ok: true, value: { file: { name: 'x.txt', data: null }, other: 1 }, blobs: [{ path: ['file', 'data'], handle: 'h1', size: 10, type: 'text/plain' }] };
      if (op.op === 'read') return { ok: true, value: content.slice(op.offset, op.offset + 4) };
    } });
    const req = request('vision.cutout');
    await t.forwarder.call(req);
    expect((t.ops('read') as Extract<HyperAppCapabilityOp, { op: 'read' }>[]).map(read => [read.session, read.handle, read.offset])).toEqual([['s1', 'h1', 0], ['s1', 'h1', 4], ['s1', 'h1', 8]]);
    const reply = t.replies()[0];
    expect(reply).toMatchObject({ id: req.id, ok: true, value: { file: { name: 'x.txt' }, other: 1 } });
    const blob = reply.value.file.data as Blob;
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe('text/plain');
    expect(await text(blob)).toBe('abcdefghij');
  });

  it('refuses reply blobs placed on a prototype key, and a read that returns nothing', async () => {
    const t = setup({ handle: op => {
      if (op.op === 'call') return { ok: true, value: {}, blobs: [{ path: ['__proto__', 'polluted'], handle: 'h1', size: 1, type: '' }] };
      if (op.op === 'read') return { ok: true, value: new Uint8Array([1]) };
    } });
    await t.forwarder.call(request('vision.cutout'));
    expect(t.replies()[0]).toMatchObject({ ok: true, value: {} });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    const empty = setup({ handle: op => {
      if (op.op === 'call') return { ok: true, value: { data: null }, blobs: [{ path: ['data'], handle: 'h1', size: 4, type: '' }] };
      if (op.op === 'read') return { ok: true, value: new Uint8Array() };
    } });
    await empty.forwarder.call(request('vision.cutout'));
    expect(empty.replies()[0]).toMatchObject({ ok: false, error: 'failed' });
  });

  it('passes host errors through and answers unexpected failures as failed', async () => {
    const t = setup({ handle: op => op.op === 'call' ? { ok: false, error: 'denied' } : undefined });
    await t.forwarder.call(request('files.save'));
    expect(t.replies()[0]).toMatchObject({ ok: false, error: 'denied' });
    const thrown = setup({ handle: op => op.op === 'call' ? Promise.reject(new Error('ipc')) : undefined });
    await thrown.forwarder.call(request('files.save'));
    expect(thrown.replies()[0]).toMatchObject({ ok: false, error: 'failed' });
    const cycle: Record<string, unknown> = {}; cycle.self = cycle;
    await t.forwarder.call(request('files.save', cycle));
    expect(t.replies()[1]).toMatchObject({ ok: false, error: 'badRequest' });
    const put = setup({ handle: op => op.op === 'put' ? { ok: false, error: 'diskFull' } : undefined });
    await put.forwarder.call(request('files.save', { data: new Blob(['x']) }));
    expect(put.replies()[0]).toMatchObject({ ok: false, error: 'diskFull' });
    expect(put.ops('call')).toEqual([]);
  });

  it('cancels a call that reached main, and one still uploading without asking main', async () => {
    const pending = deferred<HyperAppCapabilityResult>();
    const t = setup({ handle: op => op.op === 'call' ? pending.promise : undefined });
    const req = request('files.save');
    const running = t.forwarder.call(req);
    await flush();
    expect(t.ops('call')).toHaveLength(1);
    const cancel = request('host.cancel', { id: req.id });
    await t.forwarder.call(cancel);
    expect(t.replies()).toEqual([{ version: 1, channel: t.channel, id: cancel.id, ok: true, value: true }]);
    expect(t.ops('cancel')).toEqual([{ op: 'cancel', session: 's1', id: req.id }]);
    pending.resolve({ ok: false, error: 'cancelled' });
    await running;
    expect(t.replies()[1]).toMatchObject({ id: req.id, ok: false, error: 'cancelled' });

    const slow = deferred<HyperAppCapabilityResult>();
    const u = setup({ slice: 4, handle: op => op.op === 'put' && op.upload === undefined ? slow.promise : undefined });
    const upload = request('files.save', { data: new Blob(['abcdefgh']) });
    const uploading = u.forwarder.call(upload);
    await flush();
    await u.forwarder.call(request('host.cancel', { id: upload.id }));
    slow.resolve({ ok: true, value: { upload: 'u1', size: 4 } });
    await uploading;
    expect(u.ops('put')).toHaveLength(1);
    expect(u.ops('call')).toEqual([]);
    expect(u.ops('cancel')).toEqual([]);
    expect(u.replies().at(-1)).toMatchObject({ id: upload.id, ok: false, error: 'cancelled' });
    // A cancel naming no running call is still answered.
    const stray = request('host.cancel', { id: 'nothing' });
    await u.forwarder.call(stray);
    expect(u.replies().at(-1)).toMatchObject({ id: stray.id, ok: true });
  });

  it('answers the 33rd concurrent call and a repeated id with busy', async () => {
    const pending = deferred<HyperAppCapabilityResult>();
    const t = setup({ handle: op => op.op === 'call' ? pending.promise : undefined });
    const first = request('files.save');
    const running = [t.forwarder.call(first), ...Array.from({ length: 31 }, () => t.forwarder.call(request('files.save')))];
    const extra = request('files.save');
    await t.forwarder.call(extra);
    await t.forwarder.call({ ...request('files.save'), id: first.id });
    expect(t.replies()).toEqual([
      { version: 1, channel: t.channel, id: extra.id, ok: false, error: 'busy' },
      { version: 1, channel: t.channel, id: first.id, ok: false, error: 'busy' },
    ]);
    pending.resolve({ ok: true, value: 1, blobs: [] });
    await Promise.all(running);
    expect(t.replies()).toHaveLength(34);
  });

  it('answers unavailable without an app, without the capability API, or when the session will not open', async () => {
    const none = setup({ app: undefined });
    await none.forwarder.call(request('files.save'));
    expect(none.replies()[0]).toMatchObject({ ok: false, error: 'unavailable' });
    expect(none.capability).not.toHaveBeenCalled();
    const noApi = setup({ noApi: true });
    await noApi.forwarder.call(request('files.save'));
    expect(noApi.replies()[0]).toMatchObject({ ok: false, error: 'unavailable' });
    let refuse = true;
    const closed = setup({ handle: op => op.op === 'open' && refuse ? { ok: false, error: 'denied' } : undefined });
    await closed.forwarder.call(request('files.save'));
    expect(closed.replies()[0]).toMatchObject({ ok: false, error: 'unavailable' });
    refuse = false;
    await closed.forwarder.call(request('files.save'));
    expect(closed.replies()[1]).toMatchObject({ ok: true });
    expect(closed.ops('open')).toHaveLength(2);
  });

  it('drives the consent card from ask events and sends the answer', async () => {
    const t = setup();
    t.forwarder.start(); await flush();
    t.forwarder.answer('allow');
    expect(t.ops('answer')).toEqual([]);
    t.emit({ type: 'ask', session: 's1', ask: 'a1', card });
    expect(t.onState).toHaveBeenLastCalledWith({ ask: { id: 'a1', card }, progress: undefined });
    t.emit({ type: 'askClose', session: 's1', ask: 'other' });
    expect(t.onState).toHaveBeenCalledOnce();
    t.emit({ type: 'askClose', session: 's1', ask: 'a1' });
    expect(t.onState).toHaveBeenLastCalledWith({ ask: undefined, progress: undefined });
    t.emit({ type: 'ask', session: 's1', ask: 'a2', card });
    t.forwarder.answer('deny');
    expect(t.onState).toHaveBeenLastCalledWith({ ask: undefined, progress: undefined });
    expect(t.ops('answer')).toEqual([{ op: 'answer', session: 's1', ask: 'a2', answer: 'deny' }]);
  });

  it('forwards progress data and app events to the frame, but not reserved names or other sessions', async () => {
    const pending = deferred<HyperAppCapabilityResult>();
    const t = setup({ handle: op => op.op === 'call' ? pending.promise : undefined });
    const req = request('ai.ask');
    const running = t.forwarder.call(req);
    await flush();
    t.emit({ type: 'progress', session: 's1', id: req.id, data: { words: 3 } });
    expect(t.post).toHaveBeenLastCalledWith({ type: 'hyper-event', channel: t.channel, event: 'progress', id: req.id, data: { words: 3 } });
    t.emit({ type: 'progress', session: 's1', id: req.id, label: { key: 'hyperApps.access.receiving' }, fraction: 0.5 });
    expect(t.onState).toHaveBeenLastCalledWith({ ask: undefined, progress: { id: req.id, label: { key: 'hyperApps.access.receiving' }, fraction: 0.5 } });
    const posts = t.post.mock.calls.length;
    t.emit({ type: 'progress', session: 's1', id: 'unknown', data: 1 });
    t.emit({ type: 'event', session: 's1', event: 'theme', data: 'dark' });
    t.emit({ type: 'event', session: 's1', event: 'progress', data: 1 });
    t.emit({ type: 'event', session: 's2', event: 'changed', data: 1 });
    t.emit({ type: 'ask', session: 's2', ask: 'a9', card });
    t.emit({ type: 'dirty', appId: 'app-1', value: true });
    expect(t.post.mock.calls.length).toBe(posts);
    t.emit({ type: 'event', session: 's1', event: 'changed', data: { rows: 2 } });
    expect(t.post).toHaveBeenLastCalledWith({ type: 'hyper-event', channel: t.channel, event: 'changed', data: { rows: 2 } });
    expect(t.onState.mock.calls.some(call => call[0].ask)).toBe(false);
    pending.resolve({ ok: true, value: true, blobs: [] });
    await running;
    expect(t.onState).toHaveBeenLastCalledWith({ ask: undefined, progress: undefined });
  });

  it('answers waiting calls with cancelled on close, closes the session and goes quiet', async () => {
    const pending = deferred<HyperAppCapabilityResult>();
    const t = setup({ handle: op => op.op === 'call' ? pending.promise : undefined });
    const req = request('files.save');
    const running = t.forwarder.call(req);
    await flush();
    t.forwarder.close();
    expect(t.replies()).toEqual([{ version: 1, channel: t.channel, id: req.id, ok: false, error: 'cancelled' }]);
    await flush();
    expect(t.ops('close')).toEqual([{ op: 'close', session: 's1' }]);
    expect(t.listeners.size).toBe(0);
    pending.resolve({ ok: true, value: 1, blobs: [] });
    await running;
    t.forwarder.close();
    expect(t.replies()).toHaveLength(1);
    expect(t.ops('close')).toHaveLength(1);
  });

  it('closes a session that opens after the forwarder closed', async () => {
    const opening = deferred<HyperAppCapabilityResult>();
    const t = setup({ handle: op => op.op === 'open' ? opening.promise : undefined });
    t.forwarder.start();
    t.forwarder.close();
    opening.resolve({ ok: true, value: { session: 's7' } });
    await flush();
    expect(t.ops('close')).toEqual([{ op: 'close', session: 's7' }]);
  });

  it('opens a new session after main closed the old one', async () => {
    let next = 0;
    const { forwarder, ops, emit, replies } = setup({ handle: op => op.op === 'open' ? { ok: true, value: { session: 's' + ++next } } : undefined });
    await forwarder.call(request('files.save'));
    emit({ type: 'closed', session: 's2' });
    emit({ type: 'closed', session: 's1' });
    await forwarder.call(request('files.save'));
    expect(ops('open')).toHaveLength(2);
    expect(ops('call').map(op => (op as { session: string }).session)).toEqual(['s1', 's2']);
    expect(replies().map(reply => reply.ok)).toEqual([true, true]);
  });

  it('measures arguments in UTF-8 bytes against the message limit, before sending anything', async () => {
    const t = setup();
    // 9 million characters, 18 MB: over the 16 MiB a message may carry although its string length is not.
    await t.forwarder.call(request('files.save', { name: 'a.txt', note: 'א'.repeat(9_000_000), data: new Blob(['x']) }));
    expect(t.replies()[0]).toMatchObject({ ok: false, error: 'tooLarge' });
    expect(t.ops('put')).toEqual([]); expect(t.ops('call')).toEqual([]);
  });

  it('answers busy while calls in flight hold the byte budget, and frees it when they end', async () => {
    const pending = deferred<HyperAppCapabilityResult>();
    const t = setup({ inflight: 100, handle: op => op.op === 'call' && (op.args as { n: number }).n === 1 ? pending.promise : undefined });
    const first = t.forwarder.call(request('files.save', { n: 1, pad: 'x'.repeat(60) }));
    await flush();
    await t.forwarder.call(request('files.save', { n: 2, pad: 'x'.repeat(60) }));
    expect(t.replies()[0]).toMatchObject({ ok: false, error: 'busy' });
    expect(t.ops('call')).toHaveLength(1);
    pending.resolve({ ok: true, value: 'done', blobs: [] }); await first;
    await t.forwarder.call(request('files.save', { n: 3, pad: 'x'.repeat(60) }));
    expect(t.replies().map(reply => reply.ok)).toEqual([false, true, true]);
  });

  it('shares the byte budget with the other apps open in this window', async () => {
    const pending = deferred<HyperAppCapabilityResult>();
    const a = setup({ inflight: 100, handle: op => op.op === 'call' ? pending.promise : undefined });
    const b = setup({ inflight: 100 });
    const first = a.forwarder.call(request('files.save', { pad: 'x'.repeat(60) }));
    await flush();
    await b.forwarder.call(request('files.save', { pad: 'x'.repeat(60) }));
    expect(b.replies()[0]).toMatchObject({ ok: false, error: 'busy' });
    pending.resolve({ ok: true, value: 'done', blobs: [] }); await first;
    await b.forwarder.call(request('files.save', { pad: 'x'.repeat(60) }));
    expect(b.replies().map(reply => reply.ok)).toEqual([false, true]);
  });

  it('gives back a result it did not read to the end, so main frees its room', async () => {
    const t = setup({ handle: op => op.op === 'call' ? { ok: true, value: { f: null }, blobs: [{ path: ['f'], handle: 'h1', size: 100, type: '' }] }
      : op.op === 'read' ? { ok: false, error: 'failed' } : undefined });
    await t.forwarder.call(request('library.get', { id: 'f1' }));
    expect(t.replies()[0]).toMatchObject({ ok: false, error: 'failed' });
    expect(t.ops('release')).toEqual([{ op: 'release', session: 's1', uploads: ['h1'] }]);
  });

  it('gives back unread results in batches main accepts', async () => {
    const blobs = Array.from({ length: 65 }, (_, index) => ({ path: ['list', index], handle: 'h' + index, size: 1, type: '' }));
    const t = setup({ handle: op => op.op === 'call' ? { ok: true, value: { list: blobs.map(() => null) }, blobs }
      : op.op === 'read' ? { ok: false, error: 'failed' } : undefined });
    await t.forwarder.call(request('library.list', {}));
    expect(t.ops('release').map(op => (op as { uploads: string[] }).uploads.length)).toEqual([64, 1]);
  });

  it('passes busy from main on to the app, for a result main has no room to offer', async () => {
    const t = setup({ handle: op => op.op === 'call' ? { ok: false, error: 'busy' } : undefined });
    await t.forwarder.call(request('library.get', { id: 'f1' }));
    expect(t.replies()[0]).toMatchObject({ ok: false, error: 'busy' });
  });

  it('sends the press age from when the app asked, not from after the upload', async () => {
    let age = 50_000;
    const t = setup({ slice: 2, gestureAge: () => age, handle: op => { if (op.op === 'put') age = 10; return undefined; } });
    await t.forwarder.call(request('files.save', { data: new Blob(['abcd']) }));
    expect(t.ops('call')[0]).toMatchObject({ gestureAgeMs: 50_000 });
  });

  it('asks main to delete uploads a call gave up on before naming them', async () => {
    let puts = 0;
    const t = setup({ slice: 2, handle: op => op.op === 'put' && ++puts === 3 ? { ok: false, error: 'tooLarge' } : undefined });
    const req = request('files.save', { data: new Blob(['abcdef']) });
    await t.forwarder.call(req);
    expect(t.replies()).toEqual([{ version: 1, channel: t.channel, id: req.id, ok: false, error: 'tooLarge' }]);
    expect(t.ops('release')).toEqual([{ op: 'release', session: 's1', uploads: ['u1'] }]);
    // A call main ran leaves its uploads to main; one main turned away releases them.
    await t.forwarder.call(request('files.save', { data: new Blob(['ab']) }));
    expect(t.ops('release')).toHaveLength(1);
    const refused = setup({ handle: op => op.op === 'call' ? { ok: false, error: 'badRequest' } : undefined });
    await refused.forwarder.call(request('files.save', { data: new Blob(['ab']) }));
    expect(refused.ops('release')).toEqual([{ op: 'release', session: 's1', uploads: ['u1'] }]);
  });

  it('does not run a draft call whose draft ended while its bytes were uploading', async () => {
    const current: HyperAppIdentity = { ...app, mode: 'draft' };
    const t = setup({ slice: 2, app: current, handle: op => { if (op.op === 'put') current.mode = 'saved'; return undefined; } });
    const req = request('files.save', { data: new Blob(['abcd']) });
    await t.forwarder.call(req);
    expect(t.replies()).toEqual([{ version: 1, channel: t.channel, id: req.id, ok: false, error: 'cancelled' }]);
    expect(t.ops('call')).toEqual([]);
    expect(t.ops('release')).toHaveLength(1);
  });

  it('does not run a draft call from an edit that Cancel ended, even when the next edit has begun', async () => {
    const current: HyperAppIdentity = { ...app, mode: 'draft', draft: 1 };
    const t = setup({ slice: 2, app: current, handle: op => { if (op.op === 'put') current.draft = 2; return undefined; } });
    const req = request('files.save', { data: new Blob(['abcd']) });
    await t.forwarder.call(req);
    expect(t.replies()).toEqual([{ version: 1, channel: t.channel, id: req.id, ok: false, error: 'cancelled' }]);
    expect(t.ops('call')).toEqual([]);
  });

  it('refuses a Blob as the whole arguments or more Blobs than main takes, before uploading', async () => {
    const t = setup();
    const root = request('files.save', new Blob(['ab']));
    const many = request('files.save', { list: Array.from({ length: 65 }, () => new Blob(['x'])) });
    await t.forwarder.call(root); await t.forwarder.call(many);
    expect(t.replies().map(reply => reply.error)).toEqual(['badRequest', 'badRequest']);
    expect(t.ops('put')).toEqual([]);
  });
});
