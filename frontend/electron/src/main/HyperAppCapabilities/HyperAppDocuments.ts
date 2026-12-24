import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { HyperAppBytes, HyperAppError } from '@shared/HyperAppCapabilities/HyperAppCapability';
import { HYPER_APP_DOCUMENT_TEXT, HYPER_APP_SHEET_CELLS_IN, HYPER_APP_SHEET_CELLS_OUT, hyperAppDocuments } from '@shared/HyperAppCapabilities/HyperAppDocumentsContract';
import { hyperAppRetry } from './HyperAppGrants';
import { hyperAppMain, type HyperAppCall } from './HyperAppMain';
import type { HyperAppDocumentJob, HyperAppDocumentLimits, HyperAppDocumentReply } from './HyperAppDocumentWorker';

/** Replies stay well under the bridge's 16 MiB: at most 8 Mi characters of sheet text, or 8 MiB of HTML. */
const LIMITS: HyperAppDocumentLimits = { cellsIn: HYPER_APP_SHEET_CELLS_IN, cellsOut: HYPER_APP_SHEET_CELLS_OUT, chars: 8 * 1024 * 1024, text: HYPER_APP_DOCUMENT_TEXT, html: 8 * 1024 * 1024 };
/** A made file stays in the session's scratch folder until the app has read it back; then it is removed. */
const OUTPUT_LIFETIME_MS = 10 * 60_000;
const WORKER_MEMORY_MB = 512;
type Job = HyperAppDocumentJob extends infer J ? J extends unknown ? Omit<J, 'limits'> : never : never;

/**
 * Runs one job in its own worker thread (512 MB, ended on cancel or the method's time limit), so a hostile or huge
 * file can only fail its own call. The worker reads and writes only the paths main hands it.
 */
export async function hyperAppRunDocumentJob(job: Job, signal: AbortSignal, log: (message: string, error?: unknown) => void = () => {}): Promise<unknown> {
  signal.throwIfAborted();
  const entry = process.env.VITEST ? 'HyperAppDocumentWorker.ts' : 'HyperAppDocumentWorker.js';
  const worker = new Worker(path.join(__dirname, entry), {
    workerData: { ...job, limits: LIMITS },
    resourceLimits: { maxOldGenerationSizeMb: WORKER_MEMORY_MB, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
  });
  try {
    return await new Promise<unknown>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      const settle = (finish: () => void) => { signal.removeEventListener('abort', abort); finish(); };
      worker.once('message', (reply: HyperAppDocumentReply & { detail?: string }) => settle(() => {
        if (reply.ok) return resolve(reply.value);
        if (reply.detail) log('a documents job failed', reply.detail);
        reject(new HyperAppError(reply.error));
      }));
      worker.once('error', error => settle(() => {
        if ((error as NodeJS.ErrnoException).code === 'ERR_WORKER_OUT_OF_MEMORY') return reject(new HyperAppError('documentTooLarge'));
        log('a documents worker failed', error);
        reject(new HyperAppError('failed'));
      }));
      worker.once('exit', () => settle(() => reject(new HyperAppError('failed'))));
    });
  } finally { await worker.terminate().catch(() => {}); }
}

/** A path in the session's scratch folder for a file this call makes. */
async function outputPath(call: HyperAppCall) {
  await fsp.mkdir(call.tmp, { recursive: true });
  return path.join(call.tmp, 'document-' + randomUUID());
}

/** The made file as bytes for the app; removed after a while (the session's folder goes when it closes anyway). */
async function made(output: string, type: string, signal: AbortSignal) {
  try {
    signal.throwIfAborted();
    const { size } = await fsp.stat(output);
    setTimeout(() => void hyperAppRetry(() => fsp.rm(output, { force: true })).catch(() => {}), OUTPUT_LIFETIME_MS).unref();
    return { data: new HyperAppBytes(output, size, type) };
  } catch (error) {
    await fsp.rm(output, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * The documents capability in main: Excel, CSV and Word, read and made in a worker. Every method is private to
 * the app (silent), runs the same way in the draft and the preview, and keeps nothing: the app gets the result.
 */
export const hyperAppDocumentsMain = hyperAppMain(hyperAppDocuments, () => {
  const log = (message: string, error?: unknown) => console.warn('[hyper-apps] ' + message, error);
  return {
    handlers: {
      'documents.readSheet': {
        permission: 'silent', draft: 'run', preview: 'run',
        run: ({ data, name }, call) => hyperAppRunDocumentJob({ op: 'readSheet', input: data.path, name }, call.signal, log),
      },
      'documents.makeSheet': {
        permission: 'silent', draft: 'run', preview: 'run',
        async run({ format, sheets }, call) {
          const output = await outputPath(call);
          try {
            const { type } = await hyperAppRunDocumentJob({ op: 'makeSheet', output, format, sheets }, call.signal, log) as { type: string };
            return await made(output, type, call.signal);
          } catch (error) { await fsp.rm(output, { force: true }).catch(() => {}); throw error; }
        },
      },
      'documents.readDocument': {
        permission: 'silent', draft: 'run', preview: 'run',
        run: ({ data, name }, call) => hyperAppRunDocumentJob({ op: 'readDocument', input: data.path, name }, call.signal, log),
      },
      'documents.makeDocument': {
        permission: 'silent', draft: 'run', preview: 'run',
        async run({ blocks, rtl, title }, call) {
          const output = await outputPath(call);
          const jobBlocks = blocks.map(block => 'image' in block ? { ...block, image: { path: block.image.path, size: block.image.size } } : block);
          try {
            const { type } = await hyperAppRunDocumentJob({ op: 'makeDocument', output, blocks: jobBlocks, rtl, title }, call.signal, log) as { type: string };
            return await made(output, type, call.signal);
          } catch (error) { await fsp.rm(output, { force: true }).catch(() => {}); throw error; }
        },
      },
    },
  };
});
