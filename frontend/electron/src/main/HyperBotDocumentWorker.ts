import path from 'node:path';
import { createRequire, findPackageJSON } from 'node:module';
import { parentPort, workerData } from 'node:worker_threads';
import type { HyperBotFileType } from '@shared/HyperBotFiles';
import { hyperBotCanonicalOfficeZip, hyperBotOfficeZip } from './HyperBotOfficeZip.ts';

const TEXT_LIMIT = 200_000;
const PDF_PAGES = 60;
const SHEETS = 16;
const ROWS = 500;
const COLUMNS = 48;
const SLIDES = 100;
export type HyperBotExtracted = {
  text: string; truncated: boolean; paragraphs?: number; sheets?: number; slides?: number; extractionWarnings?: number;
};

function collected() {
  let text = '';
  let truncated = false;
  return {
    add(chunk: string) {
      const free = TEXT_LIMIT - text.length;
      text += chunk.slice(0, free);
      truncated ||= chunk.length > free;
      return text.length < TEXT_LIMIT;
    },
    finish: (cut = false): HyperBotExtracted => ({ text: text.trim(), truncated: truncated || cut }),
  };
}

async function extractPdf(data: Buffer, signal: AbortSignal): Promise<HyperBotExtracted> {
  const { getDocument, VerbosityLevel } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  // PDF.js uses its in-process worker on Node. No PDF rendering, network resources or user fonts are needed.
  const task = getDocument({ data: new Uint8Array(data), verbosity: VerbosityLevel.ERRORS,
    useSystemFonts: false, useWasm: false, useWorkerFetch: false, maxImageSize: 1 });
  let destroyed: Promise<void> | undefined;
  const destroy = () => { destroyed ??= task.destroy().catch(() => {}); };
  signal.addEventListener('abort', destroy, { once: true });
  const result = collected();
  try {
    signal.throwIfAborted();
    const pdf = await task.promise;
    for (let i = 1; i <= Math.min(pdf.numPages, PDF_PAGES); i++) {
      signal.throwIfAborted();
      const page = await pdf.getPage(i);
      let hasText = false;
      const reader = page.streamTextContent().getReader();
      try {
        for (;;) {
          signal.throwIfAborted();
          const { value, done } = await reader.read();
          if (done) break;
          for (const item of value.items) {
            if (!('str' in item) || (!hasText && !item.str.trim())) continue;
            if (!hasText && !result.add('Page ' + i + '\n')) return result.finish(true);
            hasText = true;
            if (!result.add(item.str + (item.hasEOL ? '\n' : ' '))) return result.finish(true);
          }
        }
      } finally { await reader.cancel().catch(() => {}); }
      if (hasText) result.add('\n\n');
    }
    return result.finish(pdf.numPages > PDF_PAGES);
  } finally {
    signal.removeEventListener('abort', destroy);
    destroy();
    await destroyed;
  }
}

async function extractWord(data: Buffer) {
  const { extractRawText } = await import('mammoth');
  const { value, messages } = await extractRawText({ buffer: data });
  const result = collected();
  result.add(value);
  const paragraphs = value.split(/\n{2,}/).filter(paragraph => paragraph.trim()).length;
  return { ...result.finish(), paragraphs, extractionWarnings: messages.length };
}

async function extractExcel(data: Buffer, signal: AbortSignal) {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(new Uint8Array(data).buffer);
  const result = collected();
  const sheets = workbook.worksheets.length;
  const finish = (cut: boolean) => ({ ...result.finish(cut), sheets });
  let cut = sheets > SHEETS;
  for (const sheet of workbook.worksheets.slice(0, SHEETS)) {
    if (!result.add('Sheet: ' + sheet.name + '\n')) return finish(true);
    const rows = sheet.rowCount, columns = sheet.columnCount;
    cut ||= rows > ROWS || columns > COLUMNS;
    for (let rowNumber = 1; rowNumber <= Math.min(rows, ROWS); rowNumber++) {
      signal.throwIfAborted();
      const row = sheet.getRow(rowNumber);
      const cells = Array.from({ length: Math.min(columns, COLUMNS) }, (_, index) => {
        const cell = row.getCell(index + 1);
        const value = cell.text || (cell.formula ? '=' + cell.formula : '');
        cut ||= value.length > 1000;
        return '"' + value.slice(0, 1000).replace(/"/g, '""') + '"';
      });
      if (!result.add(cells.join(',') + '\n')) return finish(true);
    }
    result.add('\n');
  }
  return finish(cut);
}

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', apos: "'", quot: '"' };
function xmlText(text: string) {
  return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|apos|quot);/gi, (whole, entity: string) => {
    if (!entity.startsWith('#')) return entities[entity] ?? whole;
    const value = entity[1]?.toLowerCase() === 'x' ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : '';
  });
}

function attributes(tag: string) {
  return Object.fromEntries([...tag.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(([, key, a, b]) => [key, xmlText(a ?? b ?? '')]));
}

function relationshipTargets(xml: string, kind: string, base: string): Map<string, string> {
  return new Map([...xml.matchAll(/<(?:[\w.-]+:)?Relationship\s+([^>]*?)\/?>/g)].flatMap(([, value]) => {
    const { Id, Type, Target, TargetMode } = attributes(value ?? '');
    if (!Id || !Type?.endsWith('/' + kind) || !Target || TargetMode === 'External') return [];
    return [[Id, Target.startsWith('/') ? Target.slice(1) : path.posix.normalize(path.posix.join(base, Target))]];
  }));
}

function* slideText(xml: string) {
  for (const paragraph of xml.matchAll(/<(?:[\w.-]+:)?p(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?p\s*>/g)) {
    const text = [...paragraph[1]!.matchAll(/<(?:[\w.-]+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?t\s*>|<(?:[\w.-]+:)?br(?=\s|\/?>)[^>]*>/g)]
      .map(match => match[1] === undefined ? '\n' : xmlText(match[1])).join('');
    if (text.trim()) yield text;
  }
}

async function extractPowerPoint(data: Buffer, signal: AbortSignal) {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(data);
  const foldAscii = (name: string) => name.replace(/[A-Z]/g, letter => letter.toLowerCase());
  const parts = new Map(Object.keys(zip.files).map(name => [foldAscii(name), name]));
  const xml = (name: string) => {
    const exact = parts.get(foldAscii(name));
    return (exact && zip.file(exact)?.async('string')) || Promise.resolve('');
  };
  const rels = relationshipTargets(await xml('ppt/_rels/presentation.xml.rels'), 'slide', 'ppt');
  const presentation = await xml('ppt/presentation.xml');
  const slides = [...presentation.matchAll(/<(?:[\w.-]+:)?sldId\s+([^>]*?)\/?>/g)].flatMap(([, value]) => {
    const id = Object.entries(attributes(value ?? '')).find(([key]) => key.endsWith(':id'))?.[1];
    const target = id && rels.get(id);
    return target && /^ppt\/slides\/[^/]+\.xml$/i.test(target) ? [target] : [];
  });
  const result = collected();
  const finish = (cut: boolean) => ({ ...result.finish(cut), slides: slides.length });
  for (const [i, slide] of slides.slice(0, SLIDES).entries()) {
    signal.throwIfAborted();
    if (!result.add('Slide ' + (i + 1) + '\n')) return finish(true);
    for (const line of slideText(await xml(slide))) if (!result.add(line + '\n')) return finish(true);
    const base = path.posix.dirname(slide);
    const notes = relationshipTargets(await xml(base + '/_rels/' + path.posix.basename(slide) + '.rels'), 'notesSlide', base);
    for (const note of notes.values()) {
      if (!/^ppt\/notesSlides\/[^/]+\.xml$/i.test(note)) continue;
      if (!result.add('Speaker notes\n')) return finish(true);
      for (const line of slideText(await xml(note))) if (!result.add(line + '\n')) return finish(true);
    }
    result.add('\n');
  }
  return finish(slides.length > SLIDES);
}

async function extractDocument(data: Buffer, type: HyperBotFileType, signal: AbortSignal): Promise<HyperBotExtracted> {
  signal.throwIfAborted();
  try {
    if (type === 'pdf') return await extractPdf(data, signal);
    if (type === 'docx') return await extractWord(data);
    if (type === 'xlsx') return await extractExcel(data, signal);
    if (type === 'pptx') return await extractPowerPoint(data, signal);
    if (type !== 'text') throw new Error('Images can be read when attached to a message.');
    const result = collected();
    result.add(data.toString('utf8'));
    return result.finish();
  } catch (error) {
    signal.throwIfAborted();
    if (type.startsWith('image/')) throw error;
    throw new Error('The file could not be read. It may be damaged, encrypted, or use an unsupported document feature.');
  }
}

const parsers: Partial<Record<HyperBotFileType, () => Promise<unknown>>> = {
  pdf: () => import('pdfjs-dist/legacy/build/pdf.mjs'), docx: () => import('mammoth'),
  xlsx: () => import('exceljs'), pptx: () => import('jszip'),
};
const { data, type, action, resolver } = workerData as { data: Uint8Array; type: HyperBotFileType; action: 'validate' | 'extract'; resolver: string };
const office = type === 'docx' || type === 'xlsx' || type === 'pptx' ? type : undefined;

async function validate(bytes: Buffer) {
  if (office) {
    parentPort!.postMessage('loaded');
    let actual: string;
    try { actual = hyperBotOfficeZip(bytes); } catch {
      return { error: 'This Office archive is damaged, uses an unsupported format, or exceeds the unpacked size limit.' };
    }
    return actual === office ? true : { error: 'The file contents do not match its format.' };
  }
  try {
    // Use the native decoder already installed with PDF.js. Buffers keep this a local decode.
    const manifest = findPackageJSON('pdfjs-dist', resolver);
    if (!manifest) throw new Error('Missing PDF.js');
    const { loadImage } = createRequire(manifest)('@napi-rs/canvas') as {
      loadImage: (data: Buffer) => Promise<{ width: number; height: number }>;
    };
    parentPort!.postMessage('loaded');
    const image = await loadImage(bytes);
    if (image.width > 0 && image.height > 0) return true;
  } catch { /* report a format error without exposing decoder details */ }
  return { error: 'This image could not be decoded.' };
}

// Loading a parser inside Electron can take seconds, so the parent starts the parse deadline only after 'loaded'.
async function extract(bytes: Buffer) {
  await parsers[type]?.();
  parentPort!.postMessage('loaded');
  return extractDocument(office ? hyperBotCanonicalOfficeZip(bytes, office) : bytes, type, new AbortController().signal);
}

void (action === 'validate' ? validate(Buffer.from(data)) : extract(Buffer.from(data)))
  .then(result => parentPort!.postMessage(result), () => parentPort!.postMessage(null));
