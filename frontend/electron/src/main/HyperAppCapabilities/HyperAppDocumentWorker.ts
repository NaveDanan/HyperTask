// Worker thread of the documents capability (docs/HYPER_CAPABILITIES.md). One job per worker: main starts it with
// the paths of the staged input and the output, the limits, and the arguments; it answers one message and exits.
// It runs as TypeScript under vitest, so it imports only relative `.ts` files and packages (type-only from @shared).
import { readFile, writeFile } from 'node:fs/promises';
import { parentPort, workerData } from 'node:worker_threads';
import { inflateRawSync } from 'node:zlib';
import type { HyperAppDocumentBlock, HyperAppSheet } from '@shared/HyperAppCapabilities/HyperAppDocumentsContract';
import { hyperBotCanonicalOfficeZip, hyperBotOfficeZip } from '../HyperBotOfficeZip.ts';
import { hyperBotCheckImage } from '../HyperBotImageLimits.ts';
import { PdfRefusal, editPdf, openPdf, renderPage, type HyperAppPdfJob } from './HyperAppDocumentPdf.ts';

export type HyperAppDocumentCell = string | number | boolean | null;
/** `chars` bounds the text of a read sheet (cells can repeat one long shared string), so a reply stays small. */
export interface HyperAppDocumentLimits { cellsIn: number; cellsOut: number; chars: number; text: number; html: number; pages: number; side: number }
/** A block as main hands it over: images become the path of their staged bytes. */
export type HyperAppDocumentJobBlock = Exclude<HyperAppDocumentBlock, { image: unknown }> | { image: { path: string; size: number }; width?: number; alt?: string };
export type HyperAppDocumentJob =
  | { op: 'readSheet'; input: string; name?: string; limits: HyperAppDocumentLimits }
  | { op: 'makeSheet'; output: string; format: 'xlsx' | 'csv'; sheets: HyperAppSheet[]; limits: HyperAppDocumentLimits }
  | { op: 'readDocument'; input: string; name?: string; limits: HyperAppDocumentLimits }
  | { op: 'makeDocument'; output: string; blocks: HyperAppDocumentJobBlock[]; rtl?: boolean; title?: string; limits: HyperAppDocumentLimits }
  | HyperAppPdfJob;
export type HyperAppDocumentReply = { ok: true; value: unknown } | { ok: false; error: string };

/** A failure the app is told about by its code. */
class Refusal extends Error { code: string; constructor(code: string) { super(code); this.code = code; } }
const refuse = (code: string): never => { throw new Refusal(code); };

// ---------- Text ----------

/** Characters XML 1.0 cannot carry (Excel and Word refuse a file that has them), and unpaired surrogates. */
const XML_BAD = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
export const xmlSafe = (text: string) => text.replace(XML_BAD, '');

/**
 * Bytes of a text file as a string: UTF-8 (with or without a byte order mark), UTF-16 with a byte order mark (Excel's
 * "Unicode text"), and otherwise Windows-1255, which Hebrew Excel uses for CSV. Binary data is refused.
 */
export function decodeText(bytes: Uint8Array): string {
  let text: string;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder('utf-16le').decode(bytes.subarray(2));
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) text = new TextDecoder('utf-16be').decode(bytes.subarray(2));
  else {
    const body = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
    try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body); } catch { text = new TextDecoder('windows-1255').decode(body); }
  }
  if (/[\x00-\x08\x0E-\x1A\x1C-\x1F]/.test(text.slice(0, 1 << 20))) refuse('unreadableDocument');
  return text;
}

const RTL = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;
/** Whether the first letter of `text` belongs to a right-to-left script (undefined when it has no letter). */
export function firstStrongRtl(text: string): boolean | undefined {
  const letter = /\p{L}/u.exec(text);
  return letter ? RTL.test(letter[0]) : undefined;
}

// ---------- Sheets ----------

const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
/** A CSV cell: plain decimal numbers become numbers when that keeps every digit; everything else stays text. */
function csvValue(raw: string): HyperAppDocumentCell {
  if (raw === '') return null;
  if (NUMBER.test(raw) && raw.replace(/^-|\./g, '').length <= 15 && !/\.\d*0$/.test(raw)) return Number(raw);
  return raw;
}

/** Splits delimited text into rows (RFC 4180 quotes; CRLF, LF or CR ends a row). Stops at `maxCells`. */
export function parseDelimited(text: string, delimiter: string, maxCells: number): string[][] {
  const rows: string[][] = [], n = text.length;
  let row: string[] = [], cells = 0, at = 0;
  const end = (from: number) => { let k = from; while (k < n) { const c = text.charCodeAt(k); if (c === 10 || c === 13 || text[k] === delimiter) break; k++; } return k; };
  while (at < n) {
    let value: string;
    if (text[at] === '"') {
      let j = at + 1, parts = '';
      for (;;) {
        const quote = text.indexOf('"', j);
        // A quote that never closes would swallow every later row into one cell.
        if (quote < 0) return refuse('unreadableDocument');
        parts += text.slice(j, quote);
        if (text[quote + 1] === '"') { parts += '"'; j = quote + 2; continue; }
        j = quote + 1; break;
      }
      const stop = end(j);
      value = parts + text.slice(j, stop); at = stop;
    } else {
      const stop = end(at);
      value = text.slice(at, stop); at = stop;
    }
    row.push(value);
    if (++cells > maxCells) refuse('documentTooLarge');
    if (at >= n) break;
    if (text[at] === delimiter) {
      at++;
      if (at === n) { row.push(''); }
      continue;
    }
    at += text[at] === '\r' && text[at + 1] === '\n' ? 2 : 1;
    rows.push(row); row = [];
  }
  if (row.length) rows.push(row);
  return rows;
}

/** The delimiter of a CSV-like text: `sep=` on the first line, a tab for .tsv, else the most common of , ; and tab. */
function delimiterOf(text: string, name: string | undefined): { delimiter: string; skip: number } {
  const sep = /^sep=(.)\r?\n/i.exec(text);
  if (sep) return { delimiter: sep[1]!, skip: sep[0].length };
  if (/\.(?:tsv|tab)$/i.test(name ?? '')) return { delimiter: '\t', skip: 0 };
  // The first record with text, quoted fields (which may hold line breaks) left out.
  const first = text.slice(0, 65_536).replace(/"(?:[^"]|"")*"/g, '""').split(/\r\n|\n|\r/).find(line => line.trim()) ?? '';
  const count = (c: string) => first.split(c).length - 1;
  const best = [',', ';', '\t'].map(c => [c, count(c)] as const).sort((a, b) => b[1] - a[1])[0]!;
  return { delimiter: best[1] > 0 ? best[0] : ',', skip: 0 };
}

/**
 * A grid as the app sees a sheet: blank rows dropped, the first row as unique column names, rows padded to them.
 * The padded cells and their text count against `budget`, shared by every sheet of a file.
 */
export function toSheet(name: string, grid: HyperAppDocumentCell[][], rtl: boolean, budget: { cells: number; chars: number }) {
  const blank = (cell: HyperAppDocumentCell) => cell === null || (typeof cell === 'string' && !cell.trim());
  const rows = grid.filter(row => row && row.some(cell => !blank(cell)));
  let width = 0;
  for (const row of rows) for (let c = row.length - 1; c >= width; c--) if (!blank(row[c] ?? null)) { width = c + 1; break; }
  if ((budget.cells -= rows.length * width) < 0) refuse('documentTooLarge');
  for (const row of rows) for (const cell of row) if (typeof cell === 'string' && (budget.chars -= cell.length) < 0) refuse('documentTooLarge');
  const [head = [], ...body] = rows;
  const taken = new Set<string>();
  const columns = Array.from({ length: width }, (_, c) => {
    const base = String(head[c] ?? '').replace(/\s+/g, ' ').trim().slice(0, 255) || `Column ${c + 1}`;
    let unique = base;
    for (let i = 2; taken.has(unique.toLowerCase()); i++) unique = `${base} (${i})`;
    taken.add(unique.toLowerCase());
    return unique;
  });
  return { name, columns, rows: body.map(row => Array.from({ length: width }, (_, c) => row[c] ?? null)), rtl };
}

const pad = (n: number, size = 2) => String(n).padStart(size, '0');
/** A date cell as text: `YYYY-MM-DD`, with `THH:mm` (and `:ss`) when it has a time. Excel dates carry no zone. */
export function dateText(date: Date): HyperAppDocumentCell {
  if (Number.isNaN(date.getTime())) return null;
  const day = `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
  const h = date.getUTCHours(), m = date.getUTCMinutes(), s = date.getUTCSeconds();
  return h || m || s ? `${day}T${pad(h)}:${pad(m)}${s ? ':' + pad(s) : ''}` : day;
}

function excelValue(value: unknown, depth = 0): HyperAppDocumentCell {
  if (value === null || value === undefined || depth > 4) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (value instanceof Date) return dateText(value);
  if (typeof value === 'object') {
    const v = value as Record<string, unknown>;
    if ('result' in v) return excelValue(v.result, depth + 1);
    if ('formula' in v || 'sharedFormula' in v) return null;
    if (Array.isArray(v.richText)) return v.richText.map(part => String((part as { text?: unknown })?.text ?? '')).join('');
    if ('text' in v) return excelValue(v.text, depth + 1);
    if ('error' in v) return String(v.error);
  }
  return null;
}

/** After the archive check refused an .xlsx or .docx: whether that was its size (rather than damage). */
export function officeTooLarge(bytes: Buffer, cellsIn: number): boolean {
  try {
    let end = bytes.length - 22;
    while (end >= 0 && bytes.readUInt32LE(end) !== 0x06054b50) end--;
    if (end < 0) return false;
    const count = bytes.readUInt16LE(end + 10);
    let cursor = bytes.readUInt32LE(end + 16), total = 0, cells = 0;
    for (let i = 0; i < count && cursor + 46 <= bytes.length; i++) {
      const method = bytes.readUInt16LE(cursor + 10), compressed = bytes.readUInt32LE(cursor + 20), size = bytes.readUInt32LE(cursor + 24);
      const nameLength = bytes.readUInt16LE(cursor + 28), start = bytes.readUInt32LE(cursor + 42);
      const name = bytes.toString('utf8', cursor + 46, cursor + 46 + nameLength).toLowerCase();
      cursor += 46 + nameLength + bytes.readUInt16LE(cursor + 30) + bytes.readUInt16LE(cursor + 32);
      total += size;
      if (size > 16 * 1024 * 1024 || total > 48 * 1024 * 1024) return true;
      if (name.startsWith('xl/worksheets/') && name.endsWith('.xml') && start + 30 <= bytes.length) {
        const offset = start + 30 + bytes.readUInt16LE(start + 26) + bytes.readUInt16LE(start + 28);
        const raw = bytes.subarray(offset, offset + compressed);
        const xml = (method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: Math.max(1, size) })).toString('utf8');
        cells += xml.match(/<(?:[\w.-]+:)?c[\s>/]/g)?.length ?? 0;
        if (cells > cellsIn) return true;
      }
    }
  } catch { /* damaged: not a size problem */ }
  return false;
}

const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const isZip = (bytes: Buffer) => bytes.length >= 4 && bytes.readUInt32LE(0) === 0x04034b50;
const isPdf = (bytes: Buffer) => bytes.subarray(0, 5).toString('latin1') === '%PDF-';
/** A legacy .xls/.doc is another kind of file; any other OLE container is a password-protected .xlsx or .docx. */
const refuseOle = (bytes: Buffer, name: string | undefined) => {
  if (bytes.subarray(0, 8).equals(OLE)) refuse(/\.(?:xls|doc|ppt)$/i.test(name ?? '') ? 'unsupportedType' : 'unreadableDocument');
};

/** A file named as an Office or legacy document that is not a zip archive: never read it as text. */
const refuseNamed = (name: string | undefined) => {
  if (/\.(?:xls|doc|ppt)$/i.test(name ?? '')) refuse('unsupportedType');
  if (/\.(?:xlsx|xlsm|docx|docm|pptx)$/i.test(name ?? '')) refuse('unreadableDocument');
};

/** An Office archive of the expected kind, rebuilt from its verified records; anything else is refused by its reason. */
function office(bytes: Buffer, expected: 'xlsx' | 'docx', cellsIn: number): Buffer {
  let kind: string;
  try { kind = hyperBotOfficeZip(bytes); } catch { return refuse(officeTooLarge(bytes, cellsIn) ? 'documentTooLarge' : 'unreadableDocument'); }
  if (kind !== expected) refuse('unsupportedType');
  try { return hyperBotCanonicalOfficeZip(bytes, expected); } catch { return refuse('unreadableDocument'); }
}

const stem = (name: string | undefined, fallback: string) => (name ?? '').replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '').trim().slice(0, 100) || fallback;

async function readSheet(job: Extract<HyperAppDocumentJob, { op: 'readSheet' }>) {
  const bytes = await readFile(job.input);
  refuseOle(bytes, job.name);
  if (isPdf(bytes)) refuse('unsupportedType');
  const budget = { cells: job.limits.cellsIn, chars: job.limits.chars };
  if (!isZip(bytes)) {
    refuseNamed(job.name);
    const text = decodeText(bytes);
    const { delimiter, skip } = delimiterOf(text, job.name);
    const grid = parseDelimited(text.slice(skip), delimiter, job.limits.cellsIn).map(row => row.map(csvValue));
    const sheet = toSheet(stem(job.name, 'Sheet1'), grid, false, budget);
    sheet.rtl = firstStrongRtl(sheet.columns.join(' ') + ' ' + sheet.rows.slice(0, 20).flat().filter(cell => typeof cell === 'string').join(' ')) ?? false;
    return { sheets: [sheet] };
  }
  const canonical = office(bytes, 'xlsx', job.limits.cellsIn);
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  try { await workbook.xlsx.load(new Uint8Array(canonical).buffer); } catch { refuse('unreadableDocument'); }
  let cells = 0;
  const sheets = [];
  for (const worksheet of workbook.worksheets) {
    if (worksheet.state === 'veryHidden') continue;
    const grid: HyperAppDocumentCell[][] = [];
    worksheet.eachRow(row => {
      const out: HyperAppDocumentCell[] = [];
      row.eachCell((cell, col) => {
        if (++cells > job.limits.cellsIn) refuse('documentTooLarge');
        // A formula's cached result of 0 or false is only on `result`; its `value` drops it.
        out[col - 1] = excelValue(cell.type === ExcelJS.ValueType.Formula ? cell.result : cell.value);
      });
      grid.push(out);
    });
    sheets.push(toSheet(worksheet.name, grid, worksheet.views?.some(view => view.rightToLeft) ?? false, budget));
  }
  return { sheets };
}

const SHEET_NAME_BAD = /[\\/*?:[\]\x00-\x1F]/g;
const DATE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/;
/** A `YYYY-MM-DD` (or `YYYY-MM-DDTHH:mm`) text as a date with no zone, or undefined when it is not a real date. */
function asDate(text: string): Date | undefined {
  const match = DATE.exec(text);
  if (!match) return undefined;
  const [y, mo, d, h = 0, mi = 0, s = 0] = match.slice(1).map(part => part === undefined ? undefined : Number(part)) as number[];
  const date = new Date(Date.UTC(y!, mo! - 1, d!, h, mi, s));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo! - 1 && date.getUTCDate() === d && h < 24 && mi < 60 && s < 60 && y! >= 1900 ? date : undefined;
}

async function makeSheet(job: Extract<HyperAppDocumentJob, { op: 'makeSheet' }>) {
  const cells = job.sheets.reduce((sum, sheet) => sum + sheet.columns.length + sheet.rows.reduce((n, row) => n + row.length, 0), 0);
  if (cells > job.limits.cellsOut) refuse('documentTooLarge');
  if (job.format === 'csv') {
    const sheet = job.sheets[0]!;
    const quote = (cell: HyperAppDocumentCell) => {
      let text = cell === null ? '' : typeof cell === 'boolean' ? (cell ? 'TRUE' : 'FALSE') : String(cell);
      // Text Excel would run as a formula gets a leading ', the same rule files.save uses (hyperBotSafeCsv).
      if (typeof cell === 'string' && /^[\s\uFEFF]*[=+@-]|^sep\s*=/i.test(text) && !/^-(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) text = "'" + text;
      return /[",;\t\r\n]|^\s|\s$/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
    };
    const lines = [...(sheet.columns.length ? [sheet.columns] : []), ...sheet.rows].map(row => row.map(quote).join(','));
    // A byte order mark, so Excel reads Hebrew and other non-Latin text as UTF-8.
    await writeFile(job.output, '\uFEFF' + lines.map(line => line + '\r\n').join(''), { flag: 'wx' });
    return { type: 'text/csv' };
  }
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'HyperTask';
  const names = new Set<string>();
  for (const [index, sheet] of job.sheets.entries()) {
    const base = xmlSafe(sheet.name).replace(SHEET_NAME_BAD, ' ').replace(/^'+|'+$/g, '').trim().slice(0, 31) || `Sheet${index + 1}`;
    let name = base;
    for (let i = 2; names.has(name.toLowerCase()) || name.toLowerCase() === 'history'; i++) name = `${base.slice(0, 31 - String(i).length - 3)} (${i})`;
    names.add(name.toLowerCase());
    // The content decides the direction, the name only when the content has no letters (apps often keep "Sheet1").
    const sample = [...sheet.columns, ...sheet.rows.slice(0, 20).flat().filter(cell => typeof cell === 'string')].join(' ');
    const rtl = sheet.rtl ?? firstStrongRtl(sample) ?? firstStrongRtl(name) ?? false;
    const header = sheet.columns.length > 0;
    const worksheet = workbook.addWorksheet(name, { views: [header ? { state: 'frozen', ySplit: 1, xSplit: 0, rightToLeft: rtl } : { rightToLeft: rtl }] });
    if (header) {
      worksheet.addRow(sheet.columns.map(xmlSafe)).font = { bold: true };
      worksheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: sheet.columns.length } };
    }
    const widths: number[] = sheet.columns.map(column => column.length);
    for (const [r, values] of sheet.rows.entries()) {
      const row = worksheet.addRow(values.map(value => {
        if (typeof value === 'string') return asDate(value) ?? xmlSafe(value);
        return typeof value === 'number' && !Number.isFinite(value) ? null : value;
      }));
      values.forEach((value, c) => {
        if (typeof value === 'string' && asDate(value)) row.getCell(c + 1).numFmt = value.length > 10 ? 'yyyy-mm-dd hh:mm' : 'yyyy-mm-dd';
        if (r < 500) widths[c] = Math.max(widths[c] ?? 0, value === null ? 0 : String(value).length);
      });
    }
    widths.forEach((width, c) => { worksheet.getColumn(c + 1).width = Math.min(60, Math.max(8, width + 2)); });
  }
  await writeFile(job.output, new Uint8Array(await workbook.xlsx.writeBuffer()), { flag: 'wx' });
  return { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
}

// ---------- Documents ----------

const DROP = new Set(['script', 'style', 'template', 'iframe', 'frame', 'frameset', 'object', 'embed', 'noscript', 'link', 'meta', 'base', 'form',
  'input', 'button', 'textarea', 'select', 'option', 'svg', 'math', 'video', 'audio', 'source', 'track', 'canvas', 'portal', 'head', 'title']);
const KEEP = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'strong', 'b', 'em', 'i', 'u', 's', 'sub', 'sup', 'ul', 'ol', 'li',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'img', 'blockquote', 'pre', 'code']);
const BLOCK = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'td', 'th', 'caption', 'blockquote', 'pre', 'table', 'ul', 'ol']);
const VOID = new Set(['br', 'hr', 'img']);
const IMAGE = /^data:image\/(?:png|jpeg|gif|webp|bmp);base64,[A-Za-z0-9+/=\s]+$/;
const escape = (text: string) => text.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

interface Html { nodeName: string; tagName?: string; value?: string; attrs?: { name: string; value: string }[]; childNodes?: Html[]; content?: Html }

/**
 * Document HTML rebuilt from an allowlist: headings, paragraphs, lists, tables, inline emphasis and embedded images
 * only. Links become their text, every block gets the direction of its first letter (Word's right-to-left survives that way), and nothing
 * that can load, run or navigate is kept. Also returns the plain text, and stops at the limits.
 */
export async function sanitizeDocumentHtml(source: string, limits: { text: number; html: number }) {
  const { parseFragment } = await import('parse5');
  const out: string[] = [], text: string[] = [];
  let size = 0, chars = 0, truncated = false, cells = 0;
  const emit = (part: string) => { out.push(part); size += part.length; };
  const say = (part: string) => {
    if (chars >= limits.text) { truncated = true; return; }
    const piece = part.slice(0, limits.text - chars);
    text.push(piece); chars += piece.length;
    if (piece.length < part.length) truncated = true;
  };
  /** The direction of the first letter under a node, as `dir="auto"` would find it if it looked into children with their own dir. */
  const direction = (node: Html, budget = { left: 10_000 }): boolean | undefined => {
    if (budget.left-- <= 0) return undefined;
    if (node.nodeName === '#text') return firstStrongRtl(node.value ?? '');
    if (DROP.has(node.tagName?.toLowerCase() ?? '')) return undefined;
    for (const child of node.childNodes ?? []) { const found = direction(child, budget); if (found !== undefined) return found; }
    return undefined;
  };
  const walk = (node: Html) => {
    if (size > limits.html) { truncated = true; return; }
    if (node.nodeName === '#text') {
      let value = xmlSafe(node.value ?? ''), html = escape(value);
      if (size + html.length > limits.html) {
        // Cut by escaped size, whole characters and entities only.
        let room = limits.html - size, keep = 0;
        for (const c of value) { const width = escape(c).length; if (width > room) break; room -= width; keep += c.length; }
        value = value.slice(0, keep); html = escape(value); truncated = true;
      }
      emit(html); say(value); return;
    }
    const tag = node.tagName?.toLowerCase();
    if (!tag) { for (const child of node.childNodes ?? []) walk(child); return; }
    if (DROP.has(tag)) return;
    if (!KEEP.has(tag)) { for (const child of node.childNodes ?? []) walk(child); return; }
    const attrs = new Map((node.attrs ?? []).map(attr => [attr.name.toLowerCase(), attr.value]));
    let open = '<' + tag;
    if (tag === 'img') {
      const src = attrs.get('src') ?? '';
      if (!IMAGE.test(src) || size + src.length > limits.html) { if (src) truncated ||= IMAGE.test(src); return; }
      open += ` src="${escape(src)}" alt="${escape((attrs.get('alt') ?? '').slice(0, 500))}"`;
    }
    if (tag === 'td' || tag === 'th') for (const name of ['colspan', 'rowspan']) {
      const span = Number(attrs.get(name));
      if (Number.isInteger(span) && span > 1 && span <= 1000) open += ` ${name}="${span}"`;
    }
    if (BLOCK.has(tag)) { const rtl = direction(node); if (rtl !== undefined) open += rtl ? ' dir="rtl"' : ' dir="ltr"'; }
    emit(open + '>');
    if (tag === 'br') say('\n');
    if (VOID.has(tag)) return;
    const cell = tag === 'td' || tag === 'th';
    if (cell) cells++;
    for (const child of node.childNodes ?? []) walk(child);
    if (cell) cells--;
    emit(`</${tag}>`);
    if (cell) say('\t');
    else if (cells && BLOCK.has(tag)) say(' ');
    else if (tag === 'tr' || tag === 'li') say('\n');
    else if (tag === 'ul' || tag === 'ol' || tag === 'table') say('\n');
    else if (BLOCK.has(tag)) say('\n\n');
  };
  walk(parseFragment(source) as unknown as Html);
  return { html: out.join(''), text: text.join('').replace(/ +\t/g, '\t').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(), truncated };
}

/** A small Markdown subset (headings, lists, quotes, paragraphs, **bold**, *italic*, `code`) as HTML, for .md files. */
export function markdownHtml(source: string) {
  const inline = (line: string) => escape(line)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
  const html: string[] = [];
  let list: 'ul' | 'ol' | undefined, paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) html.push(`<p>${paragraph.map(inline).join('<br>')}</p>`);
    paragraph = [];
  };
  const close = () => { if (list) html.push(`</${list}>`); list = undefined; };
  for (const line of source.split(/\r\n|\n|\r/)) {
    const heading = /^(#{1,6})\s+(.*)$/.exec(line), item = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/.exec(line), quote = /^>\s?(.*)$/.exec(line);
    if (heading) { flush(); close(); html.push(`<h${heading[1]!.length}>${inline(heading[2]!)}</h${heading[1]!.length}>`); }
    else if (item) {
      flush();
      const kind = item[1] ? 'ul' : 'ol';
      if (list !== kind) { close(); html.push(`<${kind}>`); list = kind; }
      html.push(`<li>${inline(item[3]!)}</li>`);
    } else if (quote) { flush(); close(); html.push(`<blockquote>${inline(quote[1]!)}</blockquote>`); }
    else if (!line.trim()) { flush(); close(); }
    else { close(); paragraph.push(line); }
  }
  flush(); close();
  return html.join('');
}

async function readDocument(job: Extract<HyperAppDocumentJob, { op: 'readDocument' }>) {
  const bytes = await readFile(job.input);
  refuseOle(bytes, job.name);
  if (isPdf(bytes)) refuse('unsupportedType');
  const limits = { text: job.limits.text, html: job.limits.html };
  if (!isZip(bytes)) {
    refuseNamed(job.name);
    const source = decodeText(bytes);
    const html = /\.(?:md|markdown)$/i.test(job.name ?? '') ? markdownHtml(source)
      : source.replace(/\r\n?/g, '\n').split(/\n{2,}/).filter(part => part.trim()).map(part => `<p>${escape(part).replace(/\n/g, '<br>')}</p>`).join('');
    const clean = await sanitizeDocumentHtml(html, limits);
    const text = source.length > limits.text ? source.slice(0, limits.text) : source;
    return { text: xmlSafe(text).trim(), html: clean.html, truncated: clean.truncated || source.length > limits.text };
  }
  const canonical = office(bytes, 'docx', job.limits.cellsIn);
  const mammoth = await import('mammoth');
  let html: string;
  // externalFileAccess: a linked picture must never make mammoth read a file of this computer.
  try { html = (await mammoth.convertToHtml({ buffer: canonical }, { externalFileAccess: false } as never)).value; } catch { return refuse('unreadableDocument'); }
  return sanitizeDocumentHtml(html, limits);
}

/** Size and kind of a .png, .jpg or .gif, after the image checks HyperTask uses for attachments. */
export function imageInfo(data: Buffer): { type: 'png' | 'jpg' | 'gif'; width: number; height: number } {
  if (data.length > 24 && data.readUInt32BE(0) === 0x89504e47) {
    try { hyperBotCheckImage(data, 'image/png'); } catch { refuse('unreadableDocument'); }
    return { type: 'png', width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  }
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    try { hyperBotCheckImage(data, 'image/jpeg'); } catch { refuse('unreadableDocument'); }
    for (let at = 2; at + 9 < data.length;) {
      if (data[at] !== 0xff) break;
      if (data[at + 1] === 0xff) { at++; continue; } // a fill byte before the marker
      const marker = data[at + 1]!, size = data.readUInt16BE(at + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { type: 'jpg', width: data.readUInt16BE(at + 7), height: data.readUInt16BE(at + 5) };
      at += 2 + size;
    }
    return refuse('unreadableDocument');
  }
  if (/^GIF8[79]a$/.test(data.subarray(0, 6).toString('latin1'))) {
    try { hyperBotCheckImage(data, 'image/gif'); } catch { refuse('unreadableDocument'); }
    return { type: 'gif', width: data.readUInt16LE(6), height: data.readUInt16LE(8) };
  }
  return refuse('unsupportedType');
}

async function makeDocument(job: Extract<HyperAppDocumentJob, { op: 'makeDocument' }>) {
  const docx = await import('docx');
  const { AlignmentType, Document, HeadingLevel, ImageRun, LevelFormat, Packer, PageBreak, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } = docx;
  const direction = (text: string) => firstStrongRtl(text) ?? job.rtl ?? false;
  const runs = (text: string, rtl: boolean, style: { bold?: boolean; italics?: boolean } = {}) =>
    xmlSafe(text).split(/\r\n|\n|\r/).map((line, i) => new TextRun({ text: line, rightToLeft: rtl, break: i ? 1 : undefined, ...style }));
  const cellText = (cell: HyperAppDocumentCell) => cell === null ? '' : String(cell);
  const levels = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3];
  const children: (InstanceType<typeof Paragraph> | InstanceType<typeof Table>)[] = [];
  let lists = 0;
  for (const block of job.blocks) {
    if ('heading' in block) {
      const rtl = direction(block.heading);
      children.push(new Paragraph({ heading: levels[(block.level ?? 1) - 1], bidirectional: rtl, children: runs(block.heading, rtl) }));
    } else if ('text' in block) {
      const rtl = direction(block.text);
      // start and end follow the paragraph's direction (Word lays out `end` of a Hebrew paragraph on the left).
      const alignment = block.align === 'center' ? AlignmentType.CENTER : block.align === 'end' ? AlignmentType.END : block.align === 'start' ? AlignmentType.START : undefined;
      children.push(new Paragraph({ bidirectional: rtl, alignment, children: runs(block.text, rtl, { bold: block.bold, italics: block.italic }) }));
    } else if ('list' in block) {
      const instance = ++lists;
      for (const item of block.list) {
        const rtl = direction(item);
        children.push(new Paragraph({
          bidirectional: rtl, children: runs(item, rtl),
          ...(block.numbered ? { numbering: { reference: 'hyper-numbered', level: 0, instance } } : { bullet: { level: 0 } }),
        }));
      }
    } else if ('table' in block) {
      const width = Math.max(0, ...block.table.map(row => row.length));
      if (!width) continue;
      const header = block.header ?? true;
      const rtl = direction(block.table.flat().filter(cell => typeof cell === 'string').join(' '));
      children.push(new Table({
        width: { size: 100, type: WidthType.PERCENTAGE }, visuallyRightToLeft: rtl,
        rows: block.table.map((row, r) => new TableRow({
          tableHeader: header && r === 0,
          children: Array.from({ length: width }, (_, c) => {
            const text = cellText(row[c] ?? null), cellRtl = firstStrongRtl(text) ?? rtl;
            return new TableCell({ children: [new Paragraph({ bidirectional: cellRtl, children: runs(text, cellRtl, { bold: header && r === 0 }) })] });
          }),
        })),
      }));
    } else if ('image' in block) {
      const data = await readFile(block.image.path);
      const info = imageInfo(data);
      const width = Math.min(block.width ?? info.width, 600), height = Math.max(1, Math.round(info.height * width / info.width));
      const alt = xmlSafe(block.alt ?? '');
      children.push(new Paragraph({ bidirectional: job.rtl ?? false, children: [new ImageRun({ type: info.type, data, transformation: { width, height }, altText: { name: alt || 'Image', description: alt, title: alt } })] }));
    } else if ('pageBreak' in block) {
      children.push(new Paragraph({ children: [new PageBreak()] }));
    }
  }
  const document = new Document({
    creator: 'HyperTask', title: xmlSafe(job.title ?? ''),
    numbering: { config: [{ reference: 'hyper-numbered', levels: [{ level: 0, format: LevelFormat.DECIMAL, text: '%1.', alignment: AlignmentType.START }] }] },
    sections: [{ properties: {}, children }],
  });
  await writeFile(job.output, await Packer.toBuffer(document), { flag: 'wx' });
  return { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
}

export async function hyperAppDocumentJob(job: HyperAppDocumentJob): Promise<HyperAppDocumentReply> {
  try {
    switch (job.op) {
      case 'readSheet': return { ok: true, value: await readSheet(job) };
      case 'makeSheet': return { ok: true, value: await makeSheet(job) };
      case 'readDocument': return { ok: true, value: await readDocument(job) };
      case 'makeDocument': return { ok: true, value: await makeDocument(job) };
      case 'openPdf': return { ok: true, value: await openPdf(job) };
      case 'renderPage': return { ok: true, value: await renderPage(job) };
      case 'editPdf': return { ok: true, value: await editPdf(job) };
    }
  } catch (error) {
    if (error instanceof Refusal || error instanceof PdfRefusal) return { ok: false, error: error.code };
    if (error instanceof RangeError && /memory|allocation|Invalid (?:string|array) length/i.test(error.message)) return { ok: false, error: 'documentTooLarge' };
    return { ok: false, error: 'failed', detail: String((error as Error)?.stack ?? error).slice(0, 2000) } as HyperAppDocumentReply;
  }
  return { ok: false, error: 'badRequest' };
}

if (parentPort && workerData) void hyperAppDocumentJob(workerData as HyperAppDocumentJob).then(reply => parentPort!.postMessage(reply));
