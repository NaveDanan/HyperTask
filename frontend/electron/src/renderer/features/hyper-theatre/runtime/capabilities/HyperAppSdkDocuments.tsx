import * as React from 'react';
import { cn } from '../HyperTheatreFormat';
import { hyperHebrew } from '../HyperTheatreState';
import { hyperErrorCode, hyperInvoke } from './HyperAppInvoke';
import { hyperFileBlob } from './HyperAppSdkFiles';
import './HyperAppSdkDocuments.css';

/** SDK of the documents capability (docs/HYPER_CAPABILITIES.md): Excel, CSV and Word, read and made on this computer. */

export type HyperCell = string | number | boolean | null;
export interface HyperSheet { name: string; columns: string[]; rows: Record<string, HyperCell>[]; rtl: boolean }
type Block = Record<string, unknown>;

const STRINGS = {
  en: {
    unavailable: 'Reading and making documents is not available in this version of HyperTask.',
    unsupportedType: 'This kind of file is not supported here. Use .xlsx, .csv or .tsv for sheets and .docx, .txt or .md for documents.',
    unreadableDocument: 'This file could not be read. It may be damaged, protected with a password, or not the kind of file its name says.',
    documentTooLarge: 'This document is too large. Files can be up to 32 MB, with up to 100,000 cells read or 200,000 cells written.',
    tooLarge: 'This file is too large. Files can be up to 32 MB.',
    badRequest: 'The app sent document data HyperTask could not use.',
    unsupportedImage: 'This picture cannot be used in a document. Use a PNG, JPEG, GIF or WebP picture.',
    tooManyImages: 'A document can hold up to 64 pictures.',
    timeout: 'This document took too long and was stopped.',
    busy: 'HyperTask is busy with other documents. Try again in a moment.',
    cancelled: 'Stopped.',
    failed: 'Something went wrong with this document. Try again.',
  },
  he: {
    unavailable: 'קריאה ויצירה של מסמכים לא זמינות בגרסה הזו של HyperTask.',
    unsupportedType: 'סוג הקובץ הזה לא נתמך כאן. לגיליונות אפשר להשתמש ב-.xlsx, .csv או .tsv, ולמסמכים ב-.docx, .txt או .md.',
    unreadableDocument: 'לא ניתן לקרוא את הקובץ. ייתכן שהוא פגום, מוגן בסיסמה או שאינו מהסוג שהשם שלו מציין.',
    documentTooLarge: 'המסמך גדול מדי. אפשר לעבוד עם קבצים של עד 32 MB, לקרוא עד 100,000 תאים ולכתוב עד 200,000 תאים.',
    tooLarge: 'הקובץ גדול מדי. אפשר לעבוד עם קבצים של עד 32 MB.',
    badRequest: 'האפליקציה שלחה נתוני מסמך ש-HyperTask לא יכול להשתמש בהם.',
    unsupportedImage: 'אי אפשר להשתמש בתמונה הזו במסמך. אפשר להשתמש בתמונת PNG, JPEG, GIF או WebP.',
    tooManyImages: 'מסמך יכול להכיל עד 64 תמונות.',
    timeout: 'העבודה על המסמך לקחה יותר מדי זמן והופסקה.',
    busy: 'HyperTask עסוק במסמכים אחרים. כדאי לנסות שוב בעוד רגע.',
    cancelled: 'הופסק.',
    failed: 'משהו השתבש במסמך. כדאי לנסות שוב.',
  },
} as const;
type Code = keyof typeof STRINGS.en;

/** An Error with a ready, localized sentence as its message and the host's code as `code`. */
function documentError(code: string): Error {
  const strings = STRINGS[hyperHebrew() ? 'he' : 'en'];
  const known = (Object.hasOwn(strings, code) ? code : 'failed') as Code;
  return Object.assign(new Error(strings[known]), { code });
}
async function call<T>(method: string, args: unknown): Promise<T> {
  let value: T;
  try { value = await hyperInvoke<T>(method, args); } catch (error) { throw documentError(hyperErrorCode(error)); }
  if (value === null || value === undefined) throw documentError('failed');
  return value;
}

/** The bytes and name of a file a 'hyper' hook gives, a File or a Blob. Text is refused: it is an id or a name, not a file. */
async function source(file: unknown) {
  if (typeof file === 'string') throw documentError('badRequest');
  const name = file && typeof file === 'object' && typeof (file as { name?: unknown }).name === 'string' ? (file as { name: string }).name : undefined;
  let data: Blob;
  try { data = await hyperFileBlob(file, name ?? ''); } catch (error) { throw documentError(hyperErrorCode(error) === 'failed' ? 'unreadableDocument' : hyperErrorCode(error)); }
  return { data, ...(name ? { name: name.slice(0, 260) } : {}) };
}

const IMAGE_SIDE = 1600, MAX_IMAGES = 64;

/**
 * A picture for a document, decoded and drawn again at most 1600 px on its longest side (a page shows at most 600):
 * PNG and GIF as PNG (keeping transparency), anything else as JPEG. So WebP, large photos and resized copies all fit.
 */
async function documentImage(file: unknown): Promise<Blob> {
  const { data } = await source(file);
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(data); } catch { throw documentError('unsupportedImage'); }
  try {
    const scale = Math.min(1, IMAGE_SIDE / Math.max(bitmap.width, bitmap.height, 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw documentError('unsupportedImage');
    const png = data.type === 'image/png' || data.type === 'image/gif';
    if (!png) { context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height); }
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(documentError('unsupportedImage')), png ? 'image/png' : 'image/jpeg', 0.9));
  } finally { bitmap.close(); }
}

const pad = (n: number) => String(n).padStart(2, '0');
/** A value as a sheet cell. Dates become `YYYY-MM-DD` (with `THH:mm` when they have a time of day). */
function cellOf(value: unknown): HyperCell {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const day = `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
    return value.getHours() || value.getMinutes() ? `${day}T${pad(value.getHours())}:${pad(value.getMinutes())}` : day;
  }
  if (typeof value === 'bigint') return String(value);
  try { return JSON.stringify(value) ?? null; } catch { return String(value); }
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Blob);

/** One sheet for the host: rows as arrays in column order. Record rows take their columns from the keys, in order. */
function sheetOf(input: Record<string, unknown>, index: number) {
  const rows = Array.isArray(input.rows) ? input.rows : [];
  let columns = Array.isArray(input.columns) ? input.columns.map(column => String(column)) : undefined;
  if (!columns && rows.some(isRecord)) {
    const seen = new Set<string>();
    for (const row of rows) if (isRecord(row)) for (const key of Object.keys(row)) seen.add(key);
    columns = [...seen];
  }
  return {
    name: typeof input.name === 'string' && input.name.trim() ? input.name : `Sheet${index + 1}`,
    columns: columns ?? [],
    rows: rows.map(row => Array.isArray(row) ? row.map(cellOf) : isRecord(row) ? columns!.map(column => cellOf(row[column])) : [cellOf(row)]),
    ...(typeof input.rtl === 'boolean' ? { rtl: input.rtl } : {}),
  };
}

/** Reads every sheet of an .xlsx, .csv or .tsv. Rows are objects keyed by the column names (the first non-empty row). */
export async function readSheet(file: unknown): Promise<HyperSheet[]> {
  const { sheets } = await call<{ sheets: { name: string; columns: string[]; rows: HyperCell[][]; rtl: boolean }[] }>('documents.readSheet', await source(file));
  return sheets.map(sheet => ({
    name: sheet.name, columns: sheet.columns, rtl: sheet.rtl,
    rows: sheet.rows.map(row => Object.fromEntries(sheet.columns.map((column, c) => [column, row[c] ?? null]))),
  }));
}

/**
 * Makes an .xlsx (every sheet) or a .csv (the first sheet) from rows of records or arrays, or from a list of
 * `{name, rows, columns?, rtl?}` sheets. The extension of `name` picks the format.
 */
export async function makeSheet(name: unknown, data: unknown): Promise<Blob> {
  const fileName = String(name ?? '');
  const format = /\.csv$/i.test(fileName) ? 'csv' : /\.xlsx$/i.test(fileName) || !/\.[a-z0-9]{1,8}$/i.test(fileName) ? 'xlsx' : undefined;
  if (!format) throw documentError('unsupportedType');
  const list = Array.isArray(data) ? data : [];
  const sheets = list.length && list.every(item => isRecord(item) && Array.isArray(item.rows))
    ? list.map((sheet, index) => sheetOf(sheet as Record<string, unknown>, index))
    : [sheetOf({ rows: list }, 0)];
  const { data: blob } = await call<{ data: Blob }>('documents.makeSheet', { format, sheets });
  return blob;
}

/** Reads the text of a .docx, .txt or .md, and its HTML for `<DocumentView html={html} />`. */
export async function readDocument(file: unknown): Promise<{ text: string; html: string; truncated: boolean }> {
  const result = await call<{ text: string; html: string; truncated: boolean }>('documents.readDocument', await source(file));
  return { text: String(result.text ?? ''), html: String(result.html ?? ''), truncated: !!result.truncated };
}

/** Makes a .docx from blocks: headings, text, lists, tables, images and page breaks. */
export async function makeDocument(name: unknown, blocks: unknown, options?: { rtl?: boolean; title?: string }): Promise<Blob> {
  const fileName = String(name ?? '');
  if (/\.[a-z0-9]{1,8}$/i.test(fileName) && !/\.docx$/i.test(fileName)) throw documentError('unsupportedType');
  const text = (value: unknown) => value === null || value === undefined ? '' : String(value);
  const list: Block[] = [];
  if ((Array.isArray(blocks) ? blocks : []).filter(block => isRecord(block) && 'image' in block).length > MAX_IMAGES) throw documentError('tooManyImages');
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (typeof block === 'string' || typeof block === 'number') { list.push({ text: String(block) }); continue; }
    if (!isRecord(block)) continue;
    if ('image' in block) {
      list.push({ image: await documentImage(block.image), ...(typeof block.width === 'number' ? { width: block.width } : {}), ...(typeof block.alt === 'string' ? { alt: block.alt } : {}) });
    } else if ('heading' in block) list.push({ heading: text(block.heading), ...(block.level === 1 || block.level === 2 || block.level === 3 ? { level: block.level } : {}) });
    else if ('list' in block) list.push({ list: Array.isArray(block.list) ? block.list.map(text) : [text(block.list)], ...(block.numbered ? { numbered: true } : {}) });
    else if ('table' in block) list.push({ table: Array.isArray(block.table) ? block.table.map(row => Array.isArray(row) ? row.map(cellOf) : [cellOf(row)]) : [], ...(block.header === false ? { header: false } : {}) });
    else if ('pageBreak' in block) list.push({ pageBreak: true });
    else if ('text' in block) list.push({
      text: text(block.text), ...(block.bold ? { bold: true } : {}), ...(block.italic ? { italic: true } : {}),
      ...(block.align === 'start' || block.align === 'center' || block.align === 'end' ? { align: block.align } : {}),
    });
  }
  const { data } = await call<{ data: Blob }>('documents.makeDocument', {
    blocks: list, ...(typeof options?.rtl === 'boolean' ? { rtl: options.rtl } : {}), ...(typeof options?.title === 'string' ? { title: options.title.slice(0, 200) } : {}),
  });
  return data;
}

const KEEP = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'strong', 'b', 'em', 'i', 'u', 's', 'sub', 'sup', 'ul', 'ol', 'li',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'img', 'blockquote', 'pre', 'code']);
const DROP = new Set(['script', 'style', 'template', 'iframe', 'frame', 'object', 'embed', 'noscript', 'link', 'meta', 'base', 'form', 'input',
  'button', 'textarea', 'select', 'svg', 'math', 'video', 'audio', 'canvas', 'head', 'title']);
const BLOCK = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'td', 'th', 'caption', 'blockquote', 'pre', 'table', 'ul', 'ol']);
const IMAGE = /^data:image\/(?:png|jpeg|gif|webp|bmp);base64,[A-Za-z0-9+/=\s]+$/;
const RTL = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;
/** The direction of the first letter in an element's text (dir="auto" skips children with their own dir; this does not). */
const directionOf = (element: Element) => { const letter = /\p{L}/u.exec(element.textContent ?? ''); return letter ? (RTL.test(letter[0]) ? 'rtl' : 'ltr') : undefined; };
const escape = (text: string) => text.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** Document HTML from the same allowlist main uses, so HTML an app builds itself cannot navigate or run either. */
export function hyperDocumentHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 3) { out.push(escape(node.nodeValue ?? '')); return; }
    if (node.nodeType !== 1) return;
    const element = node as Element, tag = element.tagName.toLowerCase();
    if (DROP.has(tag)) return;
    if (!KEEP.has(tag)) { element.childNodes.forEach(walk); return; }
    let open = '<' + tag;
    if (tag === 'img') {
      const src = element.getAttribute('src') ?? '';
      if (!IMAGE.test(src)) return;
      open += ` src="${escape(src)}" alt="${escape((element.getAttribute('alt') ?? '').slice(0, 500))}"`;
    }
    if (tag === 'td' || tag === 'th') for (const name of ['colspan', 'rowspan']) {
      const span = Number(element.getAttribute(name));
      if (Number.isInteger(span) && span > 1 && span <= 1000) open += ` ${name}="${span}"`;
    }
    const dir = BLOCK.has(tag) ? directionOf(element) : undefined;
    if (dir) open += ` dir="${dir}"`;
    out.push(open + '>');
    if (tag === 'br' || tag === 'hr' || tag === 'img') return;
    element.childNodes.forEach(walk);
    out.push(`</${tag}>`);
  };
  doc.body.childNodes.forEach(walk);
  return out.join('');
}

/** Shows document HTML from `readDocument` (or HTML the app builds) with readable typography. */
export function DocumentView({ html, className, ...rest }: { html?: unknown; className?: string } & Omit<React.HTMLAttributes<HTMLDivElement>, 'dangerouslySetInnerHTML' | 'children'>) {
  const clean = React.useMemo(() => hyperDocumentHtml(typeof html === 'string' ? html : ''), [html]);
  // Blocks without letters (a picture) follow the document's own direction.
  const dir = React.useMemo(() => directionOf(new DOMParser().parseFromString(clean, 'text/html').body), [clean]);
  return <div dir={dir} {...rest} className={cn('hy-document', className)} dangerouslySetInnerHTML={{ __html: clean }} />;
}

export const sdk: Record<string, unknown> = { readSheet, makeSheet, readDocument, makeDocument, DocumentView };
