import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HyperAppCapabilityEvent } from '@shared/HyperAppCapabilities/HyperAppCapability';
import { hyperAppVision } from '@shared/HyperAppCapabilities/HyperAppVisionContract';
import { createHyperAppHost, type HyperAppSender } from './HyperAppHost';
import type { HyperAppServices } from './HyperAppMain';
import { hyperVisionCompose, hyperVisionNormalize, hyperVisionOrient, hyperVisionPng, hyperVisionTensor, type HyperVisionJob } from './HyperAppVisionWorker';

const electron = vi.hoisted(() => ({ showOpenDialog: vi.fn() }));
vi.mock('electron', () => ({
  dialog: { showOpenDialog: electron.showOpenDialog },
  // Decodes only what the tests make: the size from a PNG header, every pixel opaque grey.
  nativeImage: {
    createFromBuffer: (data: Buffer) => {
      const width = data.readUInt32BE(16), height = data.readUInt32BE(20);
      const bitmap = (w: number, h: number) => Buffer.alloc(w * h * 4, 0x80).map((value, index) => index % 4 === 3 ? 255 : value);
      return { isEmpty: () => false, getSize: () => ({ width, height }), toBitmap: () => bitmap(width, height), resize: (to: { width: number; height: number }) => ({ toBitmap: () => bitmap(to.width, to.height) }) };
    },
  },
}));
const { HyperVisionModels, HyperVisionRunner, hyperAppVisionModule, hyperVisionInspect } = await import('./HyperAppVision');

/** A PNG decoder for the tests: 8-bit RGBA, any filter. */
function readPng(png: Buffer) {
  expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20), stride = width * 4;
  const chunks: Buffer[] = [];
  for (let at = 8; at < png.length;) {
    const size = png.readUInt32BE(at), type = png.toString('latin1', at + 4, at + 8);
    if (type === 'IDAT') chunks.push(png.subarray(at + 8, at + 8 + size));
    at += size + 12;
  }
  const raw = inflateSync(Buffer.concat(chunks)), out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    for (let i = 0; i < stride; i++) {
      const value = raw[y * (stride + 1) + 1 + i]!, left = i >= 4 ? out[y * stride + i - 4]! : 0, up = y ? out[(y - 1) * stride + i]! : 0;
      const corner = i >= 4 && y ? out[(y - 1) * stride + i - 4]! : 0;
      const paeth = () => { const p = left + up - corner, a = Math.abs(p - left), b = Math.abs(p - up), c = Math.abs(p - corner); return a <= b && a <= c ? left : b <= c ? up : corner; };
      out[y * stride + i] = (value + [0, left, up, (left + up) >> 1, paeth()][filter]!) & 255;
    }
  }
  return { width, height, rgba: out };
}
const pngOf = (width: number, height: number, rgba?: Uint8Array) => hyperVisionPng(rgba ?? new Uint8Array(width * height * 4).fill(200), width, height);

describe('pixels', () => {
  it('writes a PNG that reads back pixel for pixel', () => {
    const rgba = new Uint8Array(3 * 2 * 4).map((_, index) => (index * 37) & 255);
    expect(readPng(hyperVisionPng(rgba, 3, 2))).toEqual({ width: 3, height: 2, rgba });
  });

  it('turns an image by its EXIF orientation, as browsers show it', () => {
    // A 2x1 image: A then B.
    const bitmap = { width: 2, height: 1, pixels: new Uint8Array([1, 1, 1, 1, 2, 2, 2, 2]) };
    const order = (orientation: number) => { const out = hyperVisionOrient(bitmap, orientation); return [out.width, out.height, ...[...out.pixels].filter((_, i) => i % 4 === 0)]; };
    expect(order(1)).toEqual([2, 1, 1, 2]);
    expect(order(2)).toEqual([2, 1, 2, 1]);
    expect(order(3)).toEqual([2, 1, 2, 1]);
    expect(order(6)).toEqual([1, 2, 1, 2]); // turned clockwise: A on top
    expect(order(8)).toEqual([1, 2, 2, 1]); // turned counter-clockwise: B on top
  });

  it('feeds the model straight colour minus one half, in planes', () => {
    // Premultiplied BGRA: blue 0, green 64 at half alpha (so 128 straight), red 255.
    const tensor = hyperVisionTensor({ width: 1, height: 1, pixels: new Uint8Array([0, 64, 255, 128]) });
    expect([...tensor].map(value => Math.round(value * 100) / 100)).toEqual([1.49, 0, -0.5]);
  });

  it('stretches the mask to the full range, and keeps a flat one', () => {
    expect([...hyperVisionNormalize(new Float32Array([0.2, 0.6, 0.4]))].map(value => Math.round(value * 10) / 10)).toEqual([0, 1, 0.5]);
    expect([...hyperVisionNormalize(new Float32Array([0.7, 0.7]))].map(value => Math.round(value * 10) / 10)).toEqual([0.7, 0.7]);
  });

  it('multiplies the mask into the alpha and clears what it hides', () => {
    // Two premultiplied BGRA pixels: opaque, and half transparent.
    const image = { width: 2, height: 1, pixels: new Uint8Array([10, 20, 30, 255, 50, 50, 50, 128]) };
    expect([...hyperVisionCompose(image, new Float32Array([1, 1, 1, 1]), 2)]).toEqual([30, 20, 10, 255, 100, 100, 100, 128]);
    expect([...hyperVisionCompose(image, new Float32Array([0, 0, 0, 0]), 2)]).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    // A 2x2 mask over a 2x1 image: the left column is kept, the right one is gone.
    expect([...hyperVisionCompose(image, new Float32Array([1, 0, 1, 0]), 2)].filter((_, i) => i % 4 === 3)).toEqual([255, 0]);
  });
});

/** A minimal JPEG: SOI, an EXIF segment with `orientation`, a frame header of `width` x `height`, a scan, EOI. */
function jpeg(width: number, height: number, orientation?: number) {
  const parts = [Buffer.from([0xff, 0xd8])];
  if (orientation) {
    const tiff = Buffer.alloc(8 + 2 + 12 + 4);
    tiff.write('MM', 0, 'latin1'); tiff.writeUInt16BE(42, 2); tiff.writeUInt32BE(8, 4);
    tiff.writeUInt16BE(1, 8); tiff.writeUInt16BE(0x0112, 10); tiff.writeUInt16BE(3, 12); tiff.writeUInt32BE(1, 14); tiff.writeUInt16BE(orientation, 18);
    const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]), head = Buffer.from([0xff, 0xe1, 0, 0]);
    head.writeUInt16BE(body.length + 2, 2);
    parts.push(head, body);
  }
  const frame = Buffer.from([0xff, 0xc0, 0, 11, 8, 0, 0, 0, 0, 1, 1, 0x11, 0]);
  frame.writeUInt16BE(height, 5); frame.writeUInt16BE(width, 7);
  parts.push(frame, Buffer.from([0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 1, 2, 3, 0xff, 0xd9]));
  return Buffer.concat(parts);
}

describe('hyperVisionInspect', () => {
  it('reads PNG and JPEG sizes and the JPEG orientation from the bytes', () => {
    expect(hyperVisionInspect(pngOf(5, 3))).toEqual({ type: 'png', width: 5, height: 3, orientation: 1 });
    expect(hyperVisionInspect(jpeg(640, 480))).toEqual({ type: 'jpeg', width: 640, height: 480, orientation: 1 });
    expect(hyperVisionInspect(jpeg(640, 480, 6))).toEqual({ type: 'jpeg', width: 640, height: 480, orientation: 6 });
  });

  it('refuses other files, and images over 4096 px on a side', () => {
    for (const data of [Buffer.from('GIF89a......'), Buffer.from('RIFF\0\0\0\0WEBPVP8 '), Buffer.from('<svg/>'), Buffer.alloc(0), jpeg(0, 10), Buffer.from([0xff, 0xd8, 0x00, 0x01])]) {
      expect(() => hyperVisionInspect(data)).toThrow(expect.objectContaining({ code: 'unsupportedImage' }));
    }
    expect(() => hyperVisionInspect(jpeg(4097, 10))).toThrow(expect.objectContaining({ code: 'imageTooLarge' }));
    expect(() => hyperVisionInspect(pngOf(1, 1).fill(0xff, 16, 20))).toThrow(expect.objectContaining({ code: 'imageTooLarge' }));
    expect(hyperVisionInspect(jpeg(4096, 4096)).width).toBe(4096);
  });
});

/* ------------------------------------------------------------------------------------------------------------- Model */

const modelBytes = Buffer.from('a stand-in for the model file '.repeat(4000));
const spec = { name: 'Test model', licence: 'MIT', url: 'https://models.example.test/model.onnx', host: 'models.example.test', size: modelBytes.length, sha256: createHash('sha256').update(modelBytes).digest('hex') };
/** A response that sends `bytes` in 8 slices, waiting for `gate` before the last ones. */
function slowly(bytes: Buffer, gate?: Promise<void>, init: ResponseInit = {}) {
  const step = Math.ceil(bytes.length / 8);
  return new Response(new ReadableStream<Uint8Array>({ async start(controller) {
    for (let at = 0; at < bytes.length; at += step) {
      if (at >= step * 4 && gate) await gate;
      controller.enqueue(new Uint8Array(bytes.subarray(at, at + step)));
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    controller.close();
  } }), { headers: { 'content-length': String(bytes.length) }, ...init });
}

let dir: string, support: string;
beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'hyper-app-vision-'));
  support = path.join(dir, 'support');
  await fsp.mkdir(support);
  electron.showOpenDialog.mockReset();
});
afterEach(() => fsp.rm(dir, { recursive: true, force: true }));

describe('HyperVisionModels', () => {
  const models = (fetcher: typeof fetch = vi.fn()) => new HyperVisionModels(path.join(dir, 'models'), fetcher, spec, async () => Infinity);
  const left = async () => (await fsp.readdir(path.join(dir, 'models')).catch(() => [])).sort();

  it('downloads into a folder of its own, checks the hash, and keeps the file by its hash', async () => {
    const fetcher = vi.fn(async () => slowly(modelBytes));
    const store = models(fetcher as unknown as typeof fetch);
    expect(await store.ready()).toBe(false);
    const seen: number[] = [];
    await store.download(new AbortController().signal, done => seen.push(done));
    expect(fetcher).toHaveBeenCalledWith(spec.url, expect.objectContaining({ redirect: 'follow' }));
    expect(seen.at(-1)).toBe(spec.size);
    expect(await left()).toEqual([spec.sha256 + '.onnx']);
    expect(await store.ready()).toBe(true);
  });

  it('keeps nothing when the bytes are not the pinned file, the server fails, or the download is stopped', async () => {
    const wrong = Buffer.from(modelBytes).fill(0x41, 0, 10);
    await expect(models(vi.fn(async () => slowly(wrong)) as unknown as typeof fetch).download(new AbortController().signal, () => {})).rejects.toMatchObject({ code: 'modelMismatch' });
    await expect(models(vi.fn(async () => slowly(Buffer.concat([modelBytes, Buffer.from('x')]), undefined, { headers: {} })) as unknown as typeof fetch)
      .download(new AbortController().signal, () => {})).rejects.toMatchObject({ code: 'modelMismatch' });
    await expect(models(vi.fn(async () => new Response('gone', { status: 404 })) as unknown as typeof fetch).download(new AbortController().signal, () => {})).rejects.toMatchObject({ code: 'modelDownloadFailed' });
    await expect(models(vi.fn(async () => { throw new TypeError('offline'); }) as unknown as typeof fetch).download(new AbortController().signal, () => {})).rejects.toMatchObject({ code: 'modelDownloadFailed' });
    const stop = new AbortController();
    const running = models(vi.fn(async () => slowly(modelBytes, new Promise(() => {}))) as unknown as typeof fetch).download(stop.signal, done => { if (done) stop.abort(new Error('stopped')); });
    await expect(running).rejects.toThrow('stopped');
    expect(await left()).toEqual([]);
  });

  it('copies a chosen file only when it is the same file', async () => {
    const chosen = path.join(dir, 'chosen.onnx');
    await fsp.writeFile(chosen, Buffer.concat([modelBytes, Buffer.from('!')]));
    await expect(models().adopt(chosen, new AbortController().signal, () => {})).rejects.toMatchObject({ code: 'modelMismatch' });
    await fsp.writeFile(chosen, Buffer.from(modelBytes).fill(0x42, 0, 1));
    await expect(models().adopt(chosen, new AbortController().signal, () => {})).rejects.toMatchObject({ code: 'modelMismatch' });
    expect(await left()).toEqual([]);
    await fsp.writeFile(chosen, modelBytes);
    await models().adopt(chosen, new AbortController().signal, () => {});
    expect(await left()).toEqual([spec.sha256 + '.onnx']);
    expect(existsSync(chosen)).toBe(true);
  });

  it('drops a damaged model, refuses a download without room, and sweeps unfinished downloads', async () => {
    const store = models();
    await fsp.mkdir(path.join(dir, 'models', '.incoming-old'), { recursive: true });
    await fsp.writeFile(path.join(dir, 'models', '.incoming-old', 'model.onnx'), 'partial');
    await fsp.writeFile(store.file, Buffer.from(modelBytes).fill(0x43, 0, 1));
    expect(await store.ready()).toBe(false);
    expect(existsSync(store.file)).toBe(false);
    await fsp.writeFile(store.file, modelBytes.subarray(1));
    expect(await store.ready()).toBe(false);
    expect(existsSync(store.file)).toBe(false);
    await store.sweep();
    expect(await left()).toEqual([]);
    const full = new HyperVisionModels(path.join(dir, 'models'), vi.fn() as unknown as typeof fetch, spec, async () => spec.size);
    await expect(full.download(new AbortController().signal, () => {})).rejects.toMatchObject({ code: 'diskFull' });
  });
});

/* ------------------------------------------------------------------------------------------------------ Through the host */

class FakeSender extends EventEmitter implements HyperAppSender {
  events: HyperAppCapabilityEvent[] = [];
  constructor(readonly id: number) { super(); }
  send(_channel: string, payload: unknown) { this.events.push(payload as HyperAppCapabilityEvent); }
  isDestroyed() { return false; }
}

describe('vision.cutout through the host', () => {
  const sender = new FakeSender(1);
  const appId = randomUUID();
  let gate: Promise<void> | undefined;
  let jobs: HyperVisionJob[];

  function setup(fetcher: (url: string, init: RequestInit) => Promise<Response> = async () => slowly(modelBytes, gate)) {
    sender.events = []; jobs = [];
    const fetch = vi.fn(fetcher);
    const runner = {
      run: vi.fn(async (job: HyperVisionJob, signal: AbortSignal) => {
        signal.throwIfAborted();
        jobs.push(job);
        const png = pngOf(job.image.width, job.image.height);
        await fsp.writeFile(job.output, png);
        return { size: png.length, width: job.image.width, height: job.image.height };
      }),
      stop: vi.fn(),
    };
    const vision = hyperAppVisionModule({ model: spec, runner });
    // Counts calls whose question is decided, so a test can answer a card only once every call waits on it.
    let checked = 0;
    const module = { ...vision, create: (services: HyperAppServices) => {
      const main = vision.create(services), handler = main.handlers['vision.cutout'], permission = handler.permission;
      if (typeof permission === 'function') handler.permission = async (...args) => { try { return await permission(...args); } finally { checked++; } };
      return main;
    } };
    const host = createHyperAppHost({
      modules: [module],
      services: { supportDirectory: support, fetch, window: () => ({ isDestroyed: () => false }) } as unknown as HyperAppServices,
      trusted: { isTrustedSender: () => true }, identity: async () => ({ authType: 1, userId: '1', workspaceId: 'w' }), log: () => {},
    });
    const op = (raw: object) => host.handle({ sender }, raw) as Promise<any>;
    let session = '';
    const open = async () => { session = (await op({ op: 'open', appId, name: 'Cutter', workspaceId: 'w', locale: 'en-US' })).value.session; };
    const call = async (image: Buffer = pngOf(4, 3), extra: object = {}) => {
      const upload = (await op({ op: 'put', session, type: 'image/png', bytes: new Uint8Array(image) })).value.upload as string;
      const id = randomUUID();
      return { id, reply: op({ op: 'call', session, id, mode: 'saved', method: 'vision.cutout', args: { data: null }, blobs: [{ path: ['data'], upload }], gestureAgeMs: 10, ...extra }) };
    };
    const asks = () => sender.events.filter((event): event is Extract<HyperAppCapabilityEvent, { type: 'ask' }> => event.type === 'ask');
    const asked = async () => { await vi.waitFor(() => expect(asks().length).toBeGreaterThan(0)); return asks()[0]!; };
    const answer = (ask: string, value: 'allow' | 'deny' | 'other' | 'dismiss') => op({ op: 'answer', session, ask, answer: value });
    const read = async (value: any) => {
      const reply = await value;
      expect(reply).toMatchObject({ ok: true });
      const blob = reply.blobs[0];
      expect(blob).toMatchObject({ path: ['data'], type: 'image/png' });
      return readPng(Buffer.from((await op({ op: 'read', session, handle: blob.handle, offset: 0 })).value));
    };
    const waiting = async (count: number) => { await vi.waitFor(() => expect(checked).toBe(count)); await new Promise(resolve => setImmediate(resolve)); };
    return { host, op, open, call, asks, asked, answer, read, fetch, runner, waiting, session: () => session };
  }
  const models = () => path.join(support, 'hyper_apps', 'models');

  it('asks once for calls made together, downloads once with progress, then cuts out without asking', async () => {
    let release!: () => void;
    gate = new Promise(resolve => { release = resolve; });
    const { open, call, asked, asks, answer, read, fetch, waiting } = setup();
    await open();
    const first = await call(), second = await call(pngOf(2, 5));
    await waiting(2);
    const ask = await asked();
    expect(ask.card).toMatchObject({
      title: { key: 'hyperApps.cap.vision.ask.title' }, allow: { key: 'hyperApps.cap.vision.ask.download' }, other: { key: 'hyperApps.cap.vision.ask.choose' },
      rows: [{ value: '0 MB' }, { value: 'models.example.test' }, { value: 'Test model (MIT)' }],
    });
    await answer(ask.ask, 'allow');
    await vi.waitFor(() => expect(sender.events.some(event => event.type === 'progress' && event.fraction! > 0)).toBe(true));
    release();
    expect((await read(first.reply)).width).toBe(4);
    expect((await read(second.reply)).height).toBe(5);
    expect(asks()).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    const progress = sender.events.filter(event => event.type === 'progress');
    expect(progress.some(event => event.label?.key === 'hyperApps.cap.vision.progress.download')).toBe(true);
    expect(progress.some(event => event.label?.key === 'hyperApps.cap.vision.progress.working')).toBe(true);
    expect(jobs.map(job => [job.image.width, job.image.height, job.small.width, job.orientation, job.model])).toEqual([[4, 3, 1024, 1, path.join(models(), spec.sha256 + '.onnx')], [2, 5, 1024, 1, path.join(models(), spec.sha256 + '.onnx')]]);
    sender.events = [];
    await read((await call()).reply);
    expect(asks()).toHaveLength(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((await fsp.readdir(models())).sort()).toEqual([spec.sha256 + '.onnx']);
  });

  it('cancels: the download stops and nothing is left behind', async () => {
    gate = new Promise(() => {});
    let signal: AbortSignal | undefined;
    const { open, call, asked, answer, op, session } = setup(async (_url, init) => { signal = init.signal!; return slowly(modelBytes, gate); });
    await open();
    const first = await call();
    const ask = await asked();
    await answer(ask.ask, 'allow');
    await vi.waitFor(() => expect(sender.events.some(event => event.type === 'progress' && event.fraction! > 0)).toBe(true));
    await op({ op: 'cancel', session: session(), id: first.id });
    expect(await first.reply).toEqual({ ok: false, error: 'cancelled' });
    await vi.waitFor(() => expect(signal?.aborted).toBe(true));
    await vi.waitFor(async () => expect(await fsp.readdir(models())).toEqual([]));
  });

  it('shows progress before the first bytes, and gives a call made during the download the same outcome', async () => {
    let release!: () => void;
    const answered = new Promise<void>(resolve => { release = resolve; });
    const { open, call, asked, asks, answer, waiting } = setup(async () => { await answered; throw new Error('offline'); });
    await open();
    const first = await call();
    await answer((await asked()).ask, 'allow');
    await vi.waitFor(() => expect(sender.events.some(event => event.type === 'progress' && event.fraction === 0)).toBe(true));
    const second = await call();
    await waiting(2);
    release();
    expect(await first.reply).toEqual({ ok: false, error: 'modelDownloadFailed' });
    expect(await second.reply).toEqual({ ok: false, error: 'modelDownloadFailed' });
    expect(asks()).toHaveLength(1);
  });

  it('copies a model file the person chooses, and refuses when they close the file dialog', async () => {
    const { open, call, asked, answer, read, fetch, waiting } = setup();
    await open();
    electron.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    const first = await call(), second = await call();
    await waiting(2);
    await answer((await asked()).ask, 'other');
    expect(await first.reply).toEqual({ ok: false, error: 'dismissed' });
    expect(await second.reply).toEqual({ ok: false, error: 'dismissed' });
    expect(electron.showOpenDialog).toHaveBeenCalledTimes(1);
    sender.events = [];
    const chosen = path.join(dir, 'isnet.onnx');
    await fsp.writeFile(chosen, modelBytes);
    electron.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [chosen] });
    const third = await call();
    await answer((await asked()).ask, 'other');
    expect((await read(third.reply)).width).toBe(4);
    expect(fetch).not.toHaveBeenCalled();
    expect(await fsp.readdir(models())).toEqual([spec.sha256 + '.onnx']);
  });

  it('refuses a bad image before asking, needs a click to ask, and never asks in the preview', async () => {
    const { open, call, asks } = setup();
    await open();
    expect(await (await call(Buffer.from('GIF89a......'))).reply).toEqual({ ok: false, error: 'unsupportedImage' });
    expect(await (await call(jpeg(5000, 10))).reply).toEqual({ ok: false, error: 'imageTooLarge' });
    expect(await (await call(undefined, { gestureAgeMs: undefined })).reply).toEqual({ ok: false, error: 'needsClick' });
    expect(await (await call(undefined, { mode: 'preview' })).reply).toEqual({ ok: false, error: 'notInPreview' });
    expect(asks()).toHaveLength(0);
    // With the model here, the preview and a call without a recent click both work.
    await fsp.mkdir(models(), { recursive: true });
    await fsp.writeFile(path.join(models(), spec.sha256 + '.onnx'), modelBytes);
    expect((await (await call(undefined, { mode: 'preview', gestureAgeMs: undefined })).reply).ok).toBe(true);
    expect((await (await call(undefined, { gestureAgeMs: undefined })).reply).ok).toBe(true);
    expect(asks()).toHaveLength(0);
  });

  it('declares the limits the brief sets', () => {
    expect(hyperAppVision.concurrency).toBe(1);
    expect(hyperAppVision.methods['vision.cutout'].timeoutMs).toBe(0);
    expect(hyperAppVision.manifest.find(entry => entry.name === 'removeBackground')?.hidden).toBeFalsy();
    const blob = { size: 3 };
    expect(hyperAppVision.mock['vision.cutout']({ data: blob }, {}, 'vision.cutout')).toEqual({ data: blob });
  });
});

/* ------------------------------------------------------------------------------------------------- With the real model */

const realModel = process.env.HYPER_VISION_MODEL;
describe.skipIf(!realModel)('the real model in its worker', () => {
  it('keeps a dark disc and drops the white around it', async () => {
    const runner = new HyperVisionRunner(path.join(__dirname, 'HyperAppVisionWorker.ts'), {
      runtime: path.resolve(__dirname, '../../../node_modules/onnxruntime-web/dist'), threads: 4,
    });
    // A 600x400 white picture with a dark disc in the middle, as premultiplied BGRA; the model's copy at 1024.
    const draw = (width: number, height: number) => {
      const pixels = new Uint8Array(width * height * 4);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const inside = (x - width / 2) ** 2 / (width / 4) ** 2 + (y - height / 2) ** 2 / (height / 4) ** 2 < 1;
        pixels.set(inside ? [40, 30, 160, 255] : [255, 255, 255, 255], (y * width + x) * 4);
      }
      return { width, height, pixels };
    };
    const output = path.join(dir, 'out.png');
    try {
      const done = await runner.run({ model: realModel!, image: draw(600, 400), small: draw(1024, 1024), orientation: 1, output }, new AbortController().signal);
      expect(done).toMatchObject({ width: 600, height: 400 });
      const { rgba } = readPng(await fsp.readFile(output));
      const alpha = (x: number, y: number) => rgba[(y * 600 + x) * 4 + 3]!;
      expect(alpha(300, 200)).toBeGreaterThan(200);
      expect(alpha(5, 5)).toBeLessThan(30);
      expect(alpha(595, 395)).toBeLessThan(30);
    } finally { runner.stop(); }
  }, 120_000);
});
