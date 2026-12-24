import { readFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';
import { crc32, deflateSync } from 'node:zlib';

/**
 * Worker thread of the vision capability (docs/HYPER_CAPABILITIES.md): runs the background removal model with
 * onnxruntime-web (WebAssembly) and writes the cut-out PNG. Main decodes the image and hands over its pixels; this
 * thread reads only the model path and writes only the output path main names. Node built-ins only besides the runtime.
 */

/** Pixels as Electron's nativeImage gives them: BGRA, premultiplied by alpha, rows top to bottom. */
export interface HyperVisionBitmap { width: number; height: number; pixels: Uint8Array }
export interface HyperVisionJob {
  model: string;
  /** The whole image, as decoded (before its EXIF orientation). */
  image: HyperVisionBitmap;
  /** The same image squeezed to the model's square side. */
  small: HyperVisionBitmap;
  /** EXIF orientation 1-8 (1 = as stored). */
  orientation: number;
  output: string;
}
export type HyperVisionRequest = { id: number; job: HyperVisionJob };
export type HyperVisionReply = { id: number; ok: true; size: number; width: number; height: number } | { id: number; ok: false; detail: string };
export interface HyperVisionWorkerData { hyperAppVision: { runtime: string; threads: number } }

/** Turns a bitmap by its EXIF orientation, as browsers show the image. 5 to 8 swap width and height. */
export function hyperVisionOrient(bitmap: HyperVisionBitmap, orientation: number): HyperVisionBitmap {
  if (!(orientation >= 2 && orientation <= 8)) return bitmap;
  const { width: w, height: h, pixels } = bitmap;
  const swap = orientation >= 5, width = swap ? h : w, height = swap ? w : h;
  const aligned = pixels.byteOffset % 4 ? pixels.slice() : pixels;
  const out = new Uint8Array(pixels.length), source = new Uint32Array(aligned.buffer, aligned.byteOffset, w * h), target = new Uint32Array(out.buffer);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    // Where the shown pixel (x, y) is stored.
    let sx: number, sy: number;
    switch (orientation) {
      case 2: sx = w - 1 - x; sy = y; break;
      case 3: sx = w - 1 - x; sy = h - 1 - y; break;
      case 4: sx = x; sy = h - 1 - y; break;
      case 5: sx = y; sy = x; break;
      case 6: sx = y; sy = h - 1 - x; break;
      case 7: sx = w - 1 - y; sy = h - 1 - x; break;
      default: sx = w - 1 - y; sy = x; break;
    }
    target[y * width + x] = source[sy * w + sx]!;
  }
  return { width, height, pixels: out };
}

/** The model's input: RGB in [0, 1] minus 0.5 (IS-Net's normalisation), planar NCHW. */
export function hyperVisionTensor(small: HyperVisionBitmap): Float32Array {
  const plane = small.width * small.height, tensor = new Float32Array(3 * plane), p = small.pixels;
  for (let i = 0; i < plane; i++) {
    const alpha = p[i * 4 + 3]!, scale = alpha ? 1 / alpha : 0;
    // Straight colour from premultiplied; a fully transparent pixel counts as black.
    tensor[i] = p[i * 4 + 2]! * scale - 0.5;
    tensor[plane + i] = p[i * 4 + 1]! * scale - 0.5;
    tensor[2 * plane + i] = p[i * 4]! * scale - 0.5;
  }
  return tensor;
}

/** The model's output stretched to [0, 1], as its authors do. A flat output keeps its values. */
export function hyperVisionNormalize(mask: Float32Array): Float32Array {
  let low = Infinity, high = -Infinity;
  for (const value of mask) { if (value < low) low = value; if (value > high) high = value; }
  const out = new Float32Array(mask.length);
  const range = high - low;
  for (let i = 0; i < mask.length; i++) out[i] = range > 1e-6 ? (mask[i]! - low) / range : Math.min(1, Math.max(0, mask[i]!));
  return out;
}

/**
 * Straight RGBA of the image with the mask (side x side, scaled up bilinearly) multiplied into its alpha. Pixels that
 * end up fully transparent are cleared, so nothing hidden stays in the file.
 */
export function hyperVisionCompose(image: HyperVisionBitmap, mask: Float32Array, side: number): Uint8Array {
  const { width, height, pixels } = image, out = new Uint8Array(width * height * 4);
  const fx = side / width, fy = side / height;
  for (let y = 0; y < height; y++) {
    const my = Math.min(side - 1, Math.max(0, (y + 0.5) * fy - 0.5)), y0 = Math.floor(my), y1 = Math.min(side - 1, y0 + 1), ty = my - y0;
    for (let x = 0; x < width; x++) {
      const mx = Math.min(side - 1, Math.max(0, (x + 0.5) * fx - 0.5)), x0 = Math.floor(mx), x1 = Math.min(side - 1, x0 + 1), tx = mx - x0;
      const top = mask[y0 * side + x0]! * (1 - tx) + mask[y0 * side + x1]! * tx;
      const bottom = mask[y1 * side + x0]! * (1 - tx) + mask[y1 * side + x1]! * tx;
      const m = top * (1 - ty) + bottom * ty;
      const at = (y * width + x) * 4, a0 = pixels[at + 3]!, alpha = Math.round(m * a0);
      if (!alpha) continue;
      const unpremultiply = 255 / a0;
      out[at] = Math.min(255, Math.round(pixels[at + 2]! * unpremultiply));
      out[at + 1] = Math.min(255, Math.round(pixels[at + 1]! * unpremultiply));
      out[at + 2] = Math.min(255, Math.round(pixels[at]! * unpremultiply));
      out[at + 3] = alpha;
    }
  }
  return out;
}

/** An 8-bit RGBA PNG (each row with the Sub filter). */
export function hyperVisionPng(rgba: Uint8Array, width: number, height: number): Buffer {
  const stride = width * 4, rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const from = y * stride, to = y * (stride + 1);
    rows[to] = 1;
    for (let i = 0; i < stride; i++) rows[to + 1 + i] = (rgba[from + i]! - (i >= 4 ? rgba[from + i - 4]! : 0)) & 255;
  }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0); head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(data, crc32(head.subarray(4))) >>> 0, 0);
    return [head, data, crc];
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ...chunk('IHDR', header), ...chunk('IDAT', deflateSync(rows, { level: 6 })), ...chunk('IEND', Buffer.alloc(0))]);
}

/* ------------------------------------------------------------------------------------------------------- The runtime */

type Ort = typeof import('onnxruntime-web');
type Session = Awaited<ReturnType<Ort['InferenceSession']['create']>>;
let ort: Promise<Ort> | undefined;
let loaded: { model: string; session: Promise<Session> } | undefined;

/** onnxruntime-web, told where its WebAssembly files are (`runtime`, a folder main names) and how many threads to use. */
function runtime(settings: HyperVisionWorkerData['hyperAppVision']) {
  return ort ??= import('onnxruntime-web').then(module => {
    const value = ((module as { default?: Ort }).default ?? module) as Ort;
    value.env.wasm.numThreads = settings.threads;
    value.env.wasm.wasmPaths = { mjs: pathToFileURL(path.join(settings.runtime, 'ort-wasm-simd-threaded.mjs')).href };
    value.env.wasm.wasmBinary = readFileSync(path.join(settings.runtime, 'ort-wasm-simd-threaded.wasm'));
    return value;
  });
}

async function session(settings: HyperVisionWorkerData['hyperAppVision'], model: string): Promise<Session> {
  if (loaded?.model !== model) {
    const ready = runtime(settings).then(async value => value.InferenceSession.create(await fsp.readFile(model), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }));
    loaded = { model, session: ready };
    ready.catch(() => { if (loaded?.session === ready) loaded = undefined; });
  }
  return loaded.session;
}

/** One cut-out: the model's mask over the image, written as a PNG to `job.output`. */
export async function hyperVisionCutout(settings: HyperVisionWorkerData['hyperAppVision'], job: HyperVisionJob) {
  const value = await runtime(settings), model = await session(settings, job.model);
  const small = hyperVisionOrient(job.small, job.orientation), side = small.width;
  if (small.height !== side) throw new Error('The model input must be square.');
  const input = new value.Tensor('float32', hyperVisionTensor(small), [1, 3, side, side]);
  const result = await model.run({ [model.inputNames[0]!]: input });
  const output = result[model.outputNames[0]!]!;
  if (output.type !== 'float32' || output.data.length < side * side) throw new Error(`Unexpected model output ${output.type} ${output.dims.join('x')}`);
  const mask = hyperVisionNormalize((output.data as Float32Array).subarray(0, side * side));
  for (const tensor of Object.values(result)) tensor.dispose();
  const image = hyperVisionOrient(job.image, job.orientation);
  const png = hyperVisionPng(hyperVisionCompose(image, mask, side), image.width, image.height);
  await fsp.writeFile(job.output, png, { flag: 'wx' });
  return { size: png.length, width: image.width, height: image.height };
}

const settings = (workerData as Partial<HyperVisionWorkerData> | null)?.hyperAppVision;
if (parentPort && settings) {
  const port = parentPort;
  port.on('message', ({ id, job }: HyperVisionRequest) => {
    hyperVisionCutout(settings, job).then(
      done => port.postMessage({ id, ok: true, ...done } satisfies HyperVisionReply),
      error => port.postMessage({ id, ok: false, detail: error instanceof Error ? error.message : String(error) } satisfies HyperVisionReply),
    );
  });
}
