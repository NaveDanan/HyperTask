import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { HyperAppBytes, HyperAppError } from '@shared/HyperAppCapabilities/HyperAppCapability';
import { HYPER_APP_DOCUMENT_TEXT, HYPER_APP_PDF_OPENED, HYPER_APP_PDF_PAGES, HYPER_APP_PDF_RENDER_SIDE, HYPER_APP_SHEET_CELLS_IN, HYPER_APP_SHEET_CELLS_OUT, hyperAppDocuments } from '@shared/HyperAppCapabilities/HyperAppDocumentsContract';
import { hyperAppPrintPdf } from './HyperAppDocumentPrint';
import { hyperAppRetry } from './HyperAppGrants';
import { hyperAppMain, type HyperAppCall } from './HyperAppMain';
import type { HyperAppPdfFonts } from './HyperAppDocumentPdf';
import type { HyperAppDocumentJob, HyperAppDocumentLimits, HyperAppDocumentReply } from './HyperAppDocumentWorker';

/** Replies stay well under the bridge's 16 MiB: at most 8 Mi characters of sheet text, or 8 MiB of HTML. */
const LIMITS: HyperAppDocumentLimits = {
  cellsIn: HYPER_APP_SHEET_CELLS_IN, cellsOut: HYPER_APP_SHEET_CELLS_OUT, chars: 8 * 1024 * 1024, text: HYPER_APP_DOCUMENT_TEXT, html: 8 * 1024 * 1024,
  pages: HYPER_APP_PDF_PAGES, side: HYPER_APP_PDF_RENDER_SIDE,
};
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

let heebo: Promise<HyperAppPdfFonts> | undefined;
/** Heebo regular and bold (OFL, see notices/documents.md) for Hebrew and Latin text written into PDFs. */
function pdfFonts(): Promise<HyperAppPdfFonts> {
  heebo ??= (async () => {
    const require = createRequire(__filename);
    const [regular, bold] = await Promise.all(['400Regular/Heebo_400Regular.ttf', '700Bold/Heebo_700Bold.ttf']
      .map(file => fsp.readFile(require.resolve('@expo-google-fonts/heebo/' + file))));
    return { regular: new Uint8Array(regular!), bold: new Uint8Array(bold!) };
  })().catch(error => { heebo = undefined; throw error; });
  return heebo;
}

/** Where `openPdf` keeps a PDF for later `renderPage` and `editPdf` calls of the same session. */
const openedPath = (call: HyperAppCall, id: string) => path.join(call.tmp, 'pdf-' + id);
async function opened(call: HyperAppCall, id: string) {
  const file = openedPath(call, id);
  try { await fsp.access(file); } catch { throw new HyperAppError('notFound'); }
  return file;
}

/** Keeps the session's newest `keep` opened PDFs; older ones are removed (their ids then read as notFound). */
export async function hyperAppForgetOldPdfs(dir: string, keep = HYPER_APP_PDF_OPENED) {
  const names = (await fsp.readdir(dir)).filter(name => name.startsWith('pdf-'));
  if (names.length <= keep) return;
  const dated = await Promise.all(names.map(async name => ({ name, at: (await fsp.stat(path.join(dir, name)).catch(() => null))?.mtimeMs ?? 0 })));
  dated.sort((a, b) => a.at - b.at);
  await Promise.all(dated.slice(0, dated.length - keep).map(({ name }) => fsp.rm(path.join(dir, name), { force: true })));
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
      'documents.pdf': {
        permission: 'silent', draft: 'run', preview: 'run',
        async run({ html, pageSize, landscape }, call) {
          const output = await outputPath(call);
          try {
            await fsp.writeFile(output, await hyperAppPrintPdf(html.path, { pageSize, landscape }, call.signal), { flag: 'wx' });
            return await made(output, 'application/pdf', call.signal);
          } catch (error) { await fsp.rm(output, { force: true }).catch(() => {}); throw error; }
        },
      },
      'documents.openPdf': {
        permission: 'silent', draft: 'run', preview: 'run',
        async run({ data }, call) {
          const id = randomUUID();
          // Read under another name first, so a PDF still being read never counts among the opened ones.
          const staged = path.join(call.tmp, 'opening-' + id), file = openedPath(call, id);
          await fsp.mkdir(call.tmp, { recursive: true });
          await fsp.copyFile(data.path, staged);
          try {
            const value = await hyperAppRunDocumentJob({ op: 'openPdf', input: staged }, call.signal, log) as Record<string, unknown>;
            const now = new Date();
            await fsp.utimes(staged, now, now); // a copy keeps the source's time; the order of opening counts
            await fsp.rename(staged, file);
            await hyperAppForgetOldPdfs(call.tmp);
            return { id, ...value };
          } catch (error) { await fsp.rm(staged, { force: true }).catch(() => {}); throw error; }
        },
      },
      'documents.renderPage': {
        permission: 'silent', draft: 'run', preview: 'run',
        async run({ id, page, scale }, call) {
          const input = await opened(call, id);
          const output = await outputPath(call);
          try {
            await hyperAppRunDocumentJob({ op: 'renderPage', input, page, scale, output }, call.signal, log);
            return await made(output, 'image/png', call.signal);
          } catch (error) { await fsp.rm(output, { force: true }).catch(() => {}); throw error; }
        },
      },
      'documents.editPdf': {
        permission: 'silent', draft: 'run', preview: 'run',
        async run({ sources, pages, values, overlays, flatten }, call) {
          const paths = await Promise.all(sources.map(source => 'id' in source ? opened(call, source.id) : source.data.path));
          const jobOverlays = overlays?.map(overlay => 'image' in overlay ? { ...overlay, image: { path: overlay.image.path } } : overlay);
          const output = await outputPath(call);
          try {
            await hyperAppRunDocumentJob({ op: 'editPdf', sources: paths, pages, values, overlays: jobOverlays, flatten, output, fonts: await pdfFonts() }, call.signal, log);
            return await made(output, 'application/pdf', call.signal);
          } catch (error) { await fsp.rm(output, { force: true }).catch(() => {}); throw error; }
        },
      },
    },
  };
});
