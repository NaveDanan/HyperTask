import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { hyperBotFileExtension, hyperBotIsTextFile, type HyperBotFileType } from '@shared/HyperBotFiles';
import { hyperBotCheckImage } from './HyperBotImageLimits';

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const ole = Buffer.from([208, 207, 17, 224, 161, 177, 26, 225]);
const extensionType: Partial<Record<string, HyperBotFileType>> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  pdf: 'pdf', docx: 'docx', xlsx: 'xlsx', pptx: 'pptx',
};
const signature = (data: Buffer, pattern: Buffer | string, offset = 0) => {
  const bytes = typeof pattern === 'string' ? Buffer.from(pattern) : pattern;
  return data.subarray(offset, offset + bytes.length).equals(bytes);
};

export function hyperBotIdentifyDocument(name: string, data: Buffer): HyperBotFileType {
  const extension = hyperBotFileExtension(name);
  if (['doc', 'xls', 'ppt'].includes(extension) || signature(data, ole)) {
    throw new Error('Legacy or encrypted Office files are unsupported. Save the document as .docx, .xlsx, or .pptx first.');
  }
  const expected = extensionType[extension] ?? (hyperBotIsTextFile(name) ? 'text' : undefined);
  if (!expected) throw new Error('Choose a supported image, PDF, Word, Excel, PowerPoint, or UTF-8 text file.');
  const detected: HyperBotFileType | undefined =
    data.length >= 24 && signature(data, png) ? 'image/png' :
    data[0] === 255 && data[1] === 216 && data[2] === 255 ? 'image/jpeg' :
    signature(data, 'RIFF') && signature(data, 'WEBP', 8) ? 'image/webp' :
    data.length >= 13 && (signature(data, 'GIF87a') || signature(data, 'GIF89a')) ? 'image/gif' :
    signature(data, '%PDF-') ? 'pdf' :
    signature(data, 'PK\x03\x04') && ['docx', 'xlsx', 'pptx'].includes(expected) ? expected : undefined;
  if (detected === expected) {
    if (detected?.startsWith('image/')) hyperBotCheckImage(data, detected);
    return detected;
  }
  if ((!detected || detected === 'pdf') && expected === 'text') {
    try {
      const decoded = new TextDecoder('utf-8', { fatal: true }).decode(data);
      if (!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(decoded)) return 'text';
    } catch { /* not UTF-8 */ }
  }
  throw new Error('The file contents do not match its format.');
}

export type HyperBotExtracted = {
  text: string; truncated: boolean; paragraphs?: number; sheets?: number; slides?: number; extractionWarnings?: number;
};

const failed = () => new Error('The file could not be read. It may be damaged, encrypted, or use an unsupported document feature.');
let parsing = 0;
const waiting: (() => void)[] = [];

export async function hyperBotValidateContent(data: Buffer, type: HyperBotFileType, signal: AbortSignal) {
  signal.throwIfAborted();
  if (['docx', 'xlsx', 'pptx', 'image/jpeg', 'image/webp'].includes(type)) await runWorker(data, type, 'validate', signal);
}

export async function hyperBotValidateDocument(name: string, data: Buffer, signal = new AbortController().signal) {
  const type = hyperBotIdentifyDocument(name, data);
  await hyperBotValidateContent(data, type, signal);
  return type;
}

export async function hyperBotExtractDocument(data: Buffer, type: HyperBotFileType, signal: AbortSignal): Promise<HyperBotExtracted> {
  signal.throwIfAborted();
  if (type === 'text') {
    const text = data.toString('utf8');
    return { text: text.slice(0, 200_000).trim(), truncated: text.length > 200_000 };
  }
  if (type.startsWith('image/')) throw new Error('Images can be read when attached to a message.');
  const result = await runWorker(data, type, 'extract', signal);
  if (result === true) throw failed();
  return result;
}

async function runWorker(data: Buffer, type: HyperBotFileType, action: 'extract' | 'validate', signal: AbortSignal) {
  if (parsing >= 2) await new Promise<void>((resolve, reject) => {
    const next = () => { signal.removeEventListener('abort', abort); resolve(); };
    const abort = () => { const index = waiting.indexOf(next); if (index !== -1) waiting.splice(index, 1); reject(signal.reason); };
    signal.addEventListener('abort', abort, { once: true });
    waiting.push(next);
  });
  else parsing++;
  try {
    signal.throwIfAborted();
    const entry = process.env.VITEST ? 'HyperBotDocumentWorker.ts' : 'HyperBotDocumentWorker.js';
    const worker = new Worker(path.join(__dirname, entry), {
      workerData: { data, type, action, resolver: __filename }, resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 },
    });
    try {
      return await new Promise<HyperBotExtracted | true>((resolve, reject) => {
        const abort = () => settle(() => reject(signal.reason));
        const timedOut = () => settle(() => reject(new Error('Reading the document timed out.')));
        let timer = setTimeout(timedOut, 30_000);
        const settle = (finish: () => void) => { clearTimeout(timer); signal.removeEventListener('abort', abort); finish(); };
        signal.addEventListener('abort', abort, { once: true });
        worker.on('message', (result: HyperBotExtracted | 'loaded' | true | null | { error: string }) => {
          // The parser module has loaded; parsing itself still gets 10 s.
          if (result === 'loaded') { clearTimeout(timer); timer = setTimeout(timedOut, 10_000); return; }
          settle(() => {
            if (!result) reject(failed());
            else if (result !== true && 'error' in result) reject(new Error(result.error));
            else resolve(result);
          });
        });
        worker.once('error', () => settle(() => reject(failed())));
        worker.once('exit', () => settle(() => reject(failed())));
      });
    } finally { await worker.terminate(); }
  } finally {
    const next = waiting.shift();
    if (next) next();
    else parsing--;
  }
}
