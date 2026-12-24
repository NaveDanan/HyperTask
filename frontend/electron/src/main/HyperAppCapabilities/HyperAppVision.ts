import { dialog, nativeImage } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Worker } from 'node:worker_threads';
import { HyperAppBytes, HyperAppError } from '@shared/HyperAppCapabilities/HyperAppCapability';
import { HYPER_APP_VISION_GESTURE_MS, HYPER_APP_VISION_LIMITS, HYPER_APP_VISION_MODEL, hyperAppVision } from '@shared/HyperAppCapabilities/HyperAppVisionContract';
import { hyperAppRetry } from './HyperAppGrants';
import { hyperAppMain, type HyperAppCall, type HyperAppNeed } from './HyperAppMain';
import { hyperAppFreeSpace } from './HyperAppTransfer';
import type { HyperVisionJob, HyperVisionReply, HyperVisionWorkerData } from './HyperAppVisionWorker';

/** The model file a download or a chosen file must be. */
export interface HyperVisionModelSpec { name: string; licence: string; url: string; host: string; size: number; sha256: string }
/** A download that receives nothing for this long has failed. */
const STALL_MS = 60_000;
/** The worker (and the model's memory) goes after this long without work. */
const IDLE_MS = 120_000;
/** A cut-out stays in the session's scratch folder until the app has read it back; then it is removed. */
const OUTPUT_LIFETIME_MS = 10 * 60_000;
const log = (message: string, error?: unknown) => console.warn('[hyper-apps] ' + message, error ?? '');

/* ------------------------------------------------------------------------------------------------------------ Images */

export interface HyperVisionImage { type: 'png' | 'jpeg'; width: number; height: number; orientation: number }

/** The EXIF orientation in a JPEG APP1 segment (`at` is where "Exif\0\0" starts), or 1. */
function exifOrientation(data: Buffer, at: number, end: number) {
  const tiff = at + 6;
  if (end - tiff < 8) return 1;
  const order = data.toString('latin1', tiff, tiff + 2);
  if (order !== 'II' && order !== 'MM') return 1;
  const u16 = (offset: number) => order === 'II' ? data.readUInt16LE(offset) : data.readUInt16BE(offset);
  const u32 = (offset: number) => order === 'II' ? data.readUInt32LE(offset) : data.readUInt32BE(offset);
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > end) return 1;
  const count = u16(ifd);
  for (let entry = 0; entry < count; entry++) {
    const offset = ifd + 2 + entry * 12;
    if (offset + 12 > end) return 1;
    if (u16(offset) === 0x0112 && u16(offset + 2) === 3) {
      const value = u16(offset + 8);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

/**
 * What an image is, read from its bytes (never from the type the app gave): PNG or JPEG, its size in pixels and, for
 * JPEG, its EXIF orientation. Anything else answers `unsupportedImage`; a side over the limit `imageTooLarge`.
 */
export function hyperVisionInspect(data: Buffer): HyperVisionImage {
  const refuse = (): never => { throw new HyperAppError('unsupportedImage'); };
  let image: HyperVisionImage | undefined;
  if (data.length >= 33 && data.readUInt32BE(0) === 0x89504e47 && data.readUInt32BE(4) === 0x0d0a1a0a && data.toString('latin1', 12, 16) === 'IHDR') {
    image = { type: 'png', width: data.readUInt32BE(16), height: data.readUInt32BE(20), orientation: 1 };
  } else if (data.length > 4 && data[0] === 0xff && data[1] === 0xd8) {
    let orientation = 1;
    for (let at = 2; at + 4 <= data.length;) {
      if (data[at] !== 0xff) refuse();
      while (data[at] === 0xff && at < data.length) at++;
      const marker = data[at++]!;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (marker === 0xd9 || marker === 0xda || at + 2 > data.length) break;
      const size = data.readUInt16BE(at), end = at + size;
      if (size < 2 || end > data.length) refuse();
      if (marker === 0xe1 && size >= 8 && data.toString('latin1', at + 2, at + 8) === 'Exif\0\0') orientation = exifOrientation(data, at + 2, end);
      // Start of frame (baseline, progressive, ...; not DHT 0xc4, JPG 0xc8 or DAC 0xcc).
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        if (size < 8) refuse();
        image = { type: 'jpeg', height: data.readUInt16BE(at + 3), width: data.readUInt16BE(at + 5), orientation };
      }
      at = end;
    }
    if (image) image.orientation = orientation;
  }
  if (!image || !image.width || !image.height) return refuse();
  if (Math.max(image.width, image.height) > HYPER_APP_VISION_LIMITS.side) throw new HyperAppError('imageTooLarge');
  return image;
}

/** Decodes the image with Electron (premultiplied BGRA) and makes the model's square copy. */
function decode(data: Buffer, image: HyperVisionImage): Pick<HyperVisionJob, 'image' | 'small'> {
  const decoded = nativeImage.createFromBuffer(data);
  const size = decoded.getSize();
  if (decoded.isEmpty() || size.width !== image.width || size.height !== image.height) throw new HyperAppError('unsupportedImage');
  const side = HYPER_APP_VISION_LIMITS.modelSide;
  // Copies, so each starts at offset 0 of its own buffer and can be moved to the worker.
  const pixels = new Uint8Array(decoded.toBitmap()), small = new Uint8Array(decoded.resize({ width: side, height: side, quality: 'best' }).toBitmap());
  if (pixels.length !== size.width * size.height * 4 || small.length !== side * side * 4) throw new HyperAppError('unsupportedImage');
  return { image: { width: size.width, height: size.height, pixels }, small: { width: side, height: side, pixels: small } };
}

/* ------------------------------------------------------------------------------------------------------------- Model */

type Progress = (done: number) => void;

/**
 * The model on disk: `<support>/hyper_apps/models/<sha256>.onnx`, written only after its size and SHA-256 matched. A
 * download or a chosen file is first copied into a new, empty `.incoming-<id>` folder of its own and checked there.
 */
export class HyperVisionModels {
  private checked: { key: string; ok: Promise<boolean> } | undefined;
  private readonly incoming = new Set<string>();
  constructor(readonly dir: string, private readonly fetcher: typeof fetch, readonly spec: HyperVisionModelSpec = HYPER_APP_VISION_MODEL,
    private readonly freeSpace = hyperAppFreeSpace) {}

  get file() { return path.join(this.dir, this.spec.sha256 + '.onnx'); }

  /** Whether the model is here and whole. Its hash is checked once per process (again if the file changes). */
  async ready(): Promise<boolean> {
    const stat = await fsp.stat(this.file).catch(() => null);
    if (!stat?.isFile()) return false;
    if (stat.size !== this.spec.size) {
      this.checked = undefined;
      log('the background removal model was damaged; it is removed');
      await fsp.rm(this.file, { force: true }).catch(() => {});
      return false;
    }
    const key = `${stat.size}:${stat.mtimeMs}:${stat.ino}`;
    if (this.checked?.key !== key) {
      const ok = sha256(createReadStream(this.file)).then(async hash => {
        if (hash === this.spec.sha256) return true;
        log('the background removal model was damaged; it is removed');
        await fsp.rm(this.file, { force: true }).catch(() => {});
        return false;
      }, () => false);
      this.checked = { key, ok };
      void ok.then(value => { if (!value && this.checked?.ok === ok) this.checked = undefined; });
    }
    return this.checked.ok;
  }

  /** Downloads the model from its pinned address. */
  download(signal: AbortSignal, progress: Progress) {
    return this.store(signal, async (target, own) => {
      const stall = new AbortController();
      let timer = setTimeout(() => stall.abort(), STALL_MS);
      const both = AbortSignal.any([own, stall.signal]);
      try {
        let response: Response;
        try { response = await this.fetcher(this.spec.url, { signal: both, redirect: 'follow', cache: 'no-store' }); } catch (error) {
          if (own.aborted) throw own.reason;
          log('the background removal model could not be downloaded', error);
          throw new HyperAppError('modelDownloadFailed');
        }
        if (!response.ok || !response.body) {
          log('the background removal model could not be downloaded', `HTTP ${response.status}`);
          await response.body?.cancel().catch(() => {});
          throw new HyperAppError('modelDownloadFailed');
        }
        const declared = Number(response.headers.get('content-length'));
        if (Number.isFinite(declared) && declared > 0 && declared !== this.spec.size) { await response.body.cancel().catch(() => {}); throw new HyperAppError('modelMismatch'); }
        try {
          return await copy(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>), target, this.spec.size, both, done => {
            clearTimeout(timer); timer = setTimeout(() => stall.abort(), STALL_MS);
            progress(done);
          });
        } catch (error) {
          if (error instanceof HyperAppError || own.aborted) throw own.aborted ? own.reason : error;
          log('the background removal model download stopped', error);
          throw new HyperAppError('modelDownloadFailed');
        }
      } finally { clearTimeout(timer); }
    });
  }

  /** Copies a model file the person chose. It must be the same file as the pinned download. */
  adopt(source: string, signal: AbortSignal, progress: Progress) {
    return this.store(signal, async (target, own) => {
      const stat = await fsp.stat(source).catch(() => { throw new HyperAppError('modelUnreadable'); });
      if (!stat.isFile() || stat.size !== this.spec.size) throw new HyperAppError('modelMismatch');
      try { return await copy(createReadStream(source), target, this.spec.size, own, progress); } catch (error) {
        if (error instanceof HyperAppError || own.aborted) throw own.aborted ? own.reason : error;
        log('the chosen model file could not be read', error);
        throw new HyperAppError('modelUnreadable');
      }
    });
  }

  /** Runs `fill` into a new empty folder, checks size and hash, then moves the file into place. */
  private async store(signal: AbortSignal, fill: (target: string, signal: AbortSignal) => Promise<{ size: number; hash: string }>) {
    signal.throwIfAborted();
    await fsp.mkdir(this.dir, { recursive: true });
    if (await this.freeSpace(this.dir) < this.spec.size + 256 * 1024 * 1024) throw new HyperAppError('diskFull');
    const folder = path.join(this.dir, '.incoming-' + randomUUID());
    this.incoming.add(folder);
    try {
      await fsp.mkdir(folder);
      const target = path.join(folder, 'model.onnx');
      const { size, hash } = await fill(target, signal);
      signal.throwIfAborted();
      if (size !== this.spec.size || hash !== this.spec.sha256) throw new HyperAppError('modelMismatch');
      await hyperAppRetry(() => fsp.rename(target, this.file));
      // Checked just now: the next ready() need not hash it again.
      const stat = await fsp.stat(this.file);
      this.checked = { key: `${stat.size}:${stat.mtimeMs}:${stat.ino}`, ok: Promise.resolve(true) };
    } finally {
      await hyperAppRetry(() => fsp.rm(folder, { recursive: true, force: true })).catch(() => {});
      this.incoming.delete(folder);
    }
  }

  /** Removes folders of downloads that never finished (for example after a crash). */
  async sweep() {
    for (const name of await fsp.readdir(this.dir).catch(() => [] as string[])) {
      const folder = path.join(this.dir, name);
      if (name.startsWith('.incoming-') && !this.incoming.has(folder)) await hyperAppRetry(() => fsp.rm(folder, { recursive: true, force: true })).catch(() => {});
    }
  }
}

async function sha256(stream: NodeJS.ReadableStream) {
  const hash = createHash('sha256');
  for await (const chunk of stream) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** Streams into a new file, hashing as it goes, and stops past the model's size. */
async function copy(source: Readable, target: string, max: number, signal: AbortSignal, progress: Progress) {
  const hash = createHash('sha256');
  let size = 0;
  const count = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      if (size > max) return done(new HyperAppError('modelMismatch'));
      hash.update(chunk);
      progress(size);
      done(null, chunk);
    },
  });
  await pipeline(source, count, createWriteStream(target, { flags: 'wx' }), { signal });
  return { size, hash: hash.digest('hex') };
}

/* ------------------------------------------------------------------------------------------------------------ Worker */

/** The model's thread: kept between calls, ended when a call is cancelled (WebAssembly cannot be interrupted) or idle. */
export class HyperVisionRunner {
  private worker?: Worker;
  private idle?: ReturnType<typeof setTimeout>;
  private next = 0;
  private readonly pending = new Map<number, { resolve(reply: HyperVisionReply): void; reject(error: unknown): void }>();

  constructor(private readonly entry: string, private readonly data: HyperVisionWorkerData['hyperAppVision']) {}

  private start() {
    if (this.worker) return this.worker;
    const worker = new Worker(this.entry, { workerData: { hyperAppVision: this.data } satisfies HyperVisionWorkerData });
    const gone = (error: unknown) => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      clearTimeout(this.idle);
      if (error) log('the background removal worker stopped', error);
      for (const [id, waiter] of this.pending) { this.pending.delete(id); waiter.reject(new HyperAppError('failed')); }
    };
    worker.on('message', (reply: HyperVisionReply) => { const waiter = this.pending.get(reply.id); this.pending.delete(reply.id); waiter?.resolve(reply); });
    worker.on('error', gone);
    worker.on('exit', code => gone(code ? new Error(`exit ${code}`) : null));
    worker.unref();
    return this.worker = worker;
  }

  async run(job: HyperVisionJob, signal: AbortSignal): Promise<{ size: number; width: number; height: number }> {
    signal.throwIfAborted();
    clearTimeout(this.idle);
    const worker = this.start(), id = ++this.next;
    try {
      const reply = await new Promise<HyperVisionReply>((resolve, reject) => {
        const abort = () => {
          this.pending.delete(id);
          reject(signal.reason);
          // The model cannot stop mid-run: end the thread; the next call starts a new one.
          if (this.worker === worker) this.stop();
        };
        signal.addEventListener('abort', abort, { once: true });
        this.pending.set(id, {
          resolve: value => { signal.removeEventListener('abort', abort); resolve(value); },
          reject: error => { signal.removeEventListener('abort', abort); reject(error); },
        });
        worker.postMessage({ id, job }, [job.image.pixels.buffer as ArrayBuffer, job.small.pixels.buffer as ArrayBuffer]);
      });
      if (!reply.ok) { log('background removal failed', reply.detail); throw new HyperAppError('failed'); }
      return reply;
    } finally {
      if (this.worker === worker && !this.pending.size) this.idle = setTimeout(() => this.stop(), IDLE_MS);
    }
  }

  stop() {
    clearTimeout(this.idle);
    const worker = this.worker;
    this.worker = undefined;
    for (const [id, waiter] of this.pending) { this.pending.delete(id); waiter.reject(new HyperAppError('cancelled')); }
    void worker?.terminate().catch(() => {});
  }
}

/* ------------------------------------------------------------------------------------------------------------ Module */

/** Where onnxruntime-web's WebAssembly files are: copied next to the built main process, or the package in tests. */
const runtimeDir = () => process.env.VITEST ? path.resolve(__dirname, '../../../node_modules/onnxruntime-web/dist') : path.join(__dirname, 'ort');
const workerEntry = () => path.join(__dirname, process.env.VITEST ? 'HyperAppVisionWorker.ts' : 'HyperAppVisionWorker.js');

/** The model question answered by one card; calls that shared the card share what came of it. */
interface Round { outcome?: Promise<void> }
/** Getting the model (a download or a chosen file), followed by every call waiting for it. */
interface Fetching { promise: Promise<void>; controller: AbortController; waiters: Set<HyperAppCall>; last?: Parameters<HyperAppCall['progress']>[0] }

const megabytes = (bytes: number) => Math.round(bytes / 1024 / 1024);

/**
 * The vision capability in main: `vision.cutout`, background removal with IS-Net on this computer. Silent when the
 * model is here; otherwise every call asks (Download, or Choose a model file) until it is. Keeps nothing per app.
 */
export const hyperAppVisionModule = (options: { model?: HyperVisionModelSpec; runner?: Pick<HyperVisionRunner, 'run' | 'stop'> } = {}) => hyperAppMain(hyperAppVision, services => {
  const models = new HyperVisionModels(path.join(services.supportDirectory, 'hyper_apps', 'models'), services.fetch, options.model);
  const MODEL = models.spec;
  const runner = options.runner ?? new HyperVisionRunner(workerEntry(), {
    runtime: runtimeDir(),
    threads: Math.max(1, Math.min(4, Math.floor(os.availableParallelism() / 2))),
  });
  /** The open model question per app (the host shares a card within one app). */
  const rounds = new Map<string, Round>();
  let fetching: Fetching | undefined;
  /** Calls checked while the model was being fetched: they share that fetch's outcome. */
  const joined = new WeakMap<object, Promise<void>>();

  async function read(data: HyperAppBytes) {
    const bytes = await fsp.readFile(data.path);
    return { bytes, image: hyperVisionInspect(bytes) };
  }

  function begin(kind: 'download' | 'file'): Fetching {
    const controller = new AbortController();
    const job: Fetching = { controller, waiters: new Set(), promise: Promise.resolve() };
    const report = (done: number) => {
      job.last = { fraction: done / MODEL.size, label: { key: kind === 'download' ? 'hyperApps.cap.vision.progress.download' : 'hyperApps.cap.vision.progress.copy', values: { done: megabytes(done), total: megabytes(MODEL.size) } } };
      for (const call of job.waiters) call.progress(job.last);
    };
    // Progress and Cancel show at once, before the first bytes arrive.
    if (kind === 'download') report(0);
    job.promise = (async () => {
      if (kind === 'download') return models.download(controller.signal, report);
      const window = services.window();
      if (!window || window.isDestroyed()) throw new HyperAppError('unavailable');
      const chosen = await dialog.showOpenDialog(window, {
        filters: [{ name: 'ONNX', extensions: ['onnx'] }], properties: ['openFile', 'dontAddToRecent'],
      });
      controller.signal.throwIfAborted();
      // Closed without a choice: like a card closed without an answer.
      if (chosen.canceled || !chosen.filePaths[0]) throw new HyperAppError('dismissed');
      return models.adopt(chosen.filePaths[0], controller.signal, report);
    })().finally(() => { if (fetching === job) fetching = undefined; });
    // Followers handle the outcome; this keeps an unfollowed failure from being reported as unhandled.
    job.promise.catch(() => {});
    return fetching = job;
  }

  /** Waits for the model with the call's progress; the last call to stop waiting stops getting it. */
  function follow(job: Fetching, call: HyperAppCall): Promise<void> {
    job.waiters.add(call);
    if (job.last) call.progress(job.last);
    return new Promise((resolve, reject) => {
      const stop = () => {
        job.waiters.delete(call);
        if (!job.waiters.size) {
          job.controller.abort(new HyperAppError('cancelled'));
          // An open file chooser cannot be closed from here: later calls ask again instead of waiting for it.
          if (fetching === job) fetching = undefined;
        }
        reject(call.signal.reason);
      };
      if (call.signal.aborted) return stop();
      call.signal.addEventListener('abort', stop, { once: true });
      job.promise.then(resolve, reject).finally(() => { call.signal.removeEventListener('abort', stop); job.waiters.delete(call); });
    });
  }

  async function obtain(call: HyperAppCall, prepared: Round | undefined, data: HyperAppBytes) {
    if (await models.ready()) return;
    call.signal.throwIfAborted();
    if (prepared?.outcome) {
      // Another call that shared this card already started (or finished) getting the model.
      if (fetching?.promise === prepared.outcome) return follow(fetching, call);
      return prepared.outcome;
    }
    const outcome = joined.get(data);
    if (outcome) return fetching?.promise === outcome ? follow(fetching, call) : outcome;
    if (fetching) return follow(fetching, call);
    // The model was here when the call was checked, and is gone now.
    if (!prepared || !call.answer) throw new HyperAppError('modelUnavailable');
    if (rounds.get(call.key) === prepared) rounds.delete(call.key);
    const job = begin(call.answer === 'other' ? 'file' : 'download');
    prepared.outcome = job.promise;
    return follow(job, call);
  }

  return {
    handlers: {
      'vision.cutout': {
        async permission({ data }, call): Promise<HyperAppNeed | null> {
          // A file that is not an image, or too large, is refused before anyone is asked anything.
          await read(data);
          if (await models.ready()) return null;
          if (fetching) { joined.set(data, fetching.promise); return null; }
          const round = rounds.get(call.key) ?? {};
          rounds.set(call.key, round);
          return {
            ask: 'every', share: 'model', prepared: round, gesture: { ms: HYPER_APP_VISION_GESTURE_MS, on: 'prompt' },
            card: {
              title: { key: 'hyperApps.cap.vision.ask.title' },
              body: [{ key: 'hyperApps.cap.vision.ask.what' }, { key: 'hyperApps.cap.vision.ask.once' }],
              rows: [
                { label: { key: 'hyperApps.cap.vision.ask.size' }, value: `${megabytes(MODEL.size)} MB` },
                { label: { key: 'hyperApps.cap.vision.ask.source' }, value: MODEL.host },
                { label: { key: 'hyperApps.cap.vision.ask.model' }, value: `${MODEL.name} (${MODEL.licence})` },
              ],
              allow: { key: 'hyperApps.cap.vision.ask.download' },
              other: { key: 'hyperApps.cap.vision.ask.choose' },
            },
          };
        },
        // Nothing is kept per app, so the draft and the preview work like the saved app (the preview never asks).
        draft: 'run',
        preview: 'run',
        async run({ data }, call, prepared: Round | undefined) {
          const { bytes, image } = await read(data);
          await obtain(call, prepared, data);
          call.signal.throwIfAborted();
          call.progress({ label: { key: 'hyperApps.cap.vision.progress.working' } });
          const pixels = decode(bytes, image);
          await fsp.mkdir(call.tmp, { recursive: true });
          const output = path.join(call.tmp, 'cutout-' + randomUUID() + '.png');
          try {
            const done = await runner.run({ model: models.file, orientation: image.orientation, output, ...pixels }, call.signal);
            call.signal.throwIfAborted();
            setTimeout(() => void hyperAppRetry(() => fsp.rm(output, { force: true })).catch(() => {}), OUTPUT_LIFETIME_MS).unref();
            return { data: new HyperAppBytes(output, done.size, 'image/png') };
          } catch (error) {
            await fsp.rm(output, { force: true }).catch(() => {});
            throw error;
          }
        },
      },
    },
    start: () => { void models.sweep(); },
    stop: () => { runner.stop(); fetching?.controller.abort(new HyperAppError('cancelled')); rounds.clear(); },
  };
});
export const hyperAppVisionMain = hyperAppVisionModule();
