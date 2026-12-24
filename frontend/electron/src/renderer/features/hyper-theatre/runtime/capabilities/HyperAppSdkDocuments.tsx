import * as React from 'react';
import { cn } from '../HyperTheatreFormat';
import { hyperToBlob } from '../HyperTheatreFiles';
import { hyperHebrew } from '../HyperTheatreState';
import { hyperErrorCode, hyperInvoke } from './HyperAppInvoke';
import { hyperFileBlob } from './HyperAppSdkFiles';
import './HyperAppSdkDocuments.css';

/** SDK of the documents capability (docs/HYPER_CAPABILITIES.md): Excel, CSV, Word and PDF, read and made on this computer. */

export type HyperCell = string | number | boolean | null;
export interface HyperSheet { name: string; columns: string[]; rows: Record<string, HyperCell>[]; rtl: boolean }
type Block = Record<string, unknown>;

const STRINGS = {
  en: {
    unavailable: 'Reading and making documents is not available in this version of HyperTask.',
    unsupportedType: 'This kind of file is not supported here. Use .xlsx, .csv or .tsv for sheets, .docx, .txt or .md for documents, and .pdf for PDFs.',
    unreadableDocument: 'This file could not be read. It may be damaged, protected with a password, or not the kind of file its name says.',
    documentTooLarge: 'This document is too large. Files can be up to 32 MB, with up to 100,000 cells read, 200,000 cells written or 2,000 PDF pages.',
    tooLarge: 'This file is too large. Files can be up to 32 MB.',
    badRequest: 'The app sent document data HyperTask could not use.',
    unsupportedImage: 'This picture cannot be used in a document. Use a PNG, JPEG, GIF or WebP picture.',
    tooManyImages: 'A document can hold up to 64 pictures.',
    printFailed: 'This page could not be printed to a PDF. Try again.',
    unknownField: 'This PDF has no form field with that name.',
    badValue: 'A form field of this PDF cannot take that value.',
    notFound: 'This PDF is no longer open. Open it again.',
    timeout: 'This document took too long and was stopped.',
    busy: 'HyperTask is busy with other documents. Try again in a moment.',
    cancelled: 'Stopped.',
    failed: 'Something went wrong with this document. Try again.',
  },
  he: {
    unavailable: 'קריאה ויצירה של מסמכים לא זמינות בגרסה הזו של HyperTask.',
    unsupportedType: 'סוג הקובץ הזה לא נתמך כאן. לגיליונות אפשר להשתמש ב-.xlsx, .csv או .tsv, למסמכים ב-.docx, .txt או .md, ול-PDF ב-.pdf.',
    unreadableDocument: 'לא ניתן לקרוא את הקובץ. ייתכן שהוא פגום, מוגן בסיסמה או שאינו מהסוג שהשם שלו מציין.',
    documentTooLarge: 'המסמך גדול מדי. אפשר לעבוד עם קבצים של עד 32 MB, לקרוא עד 100,000 תאים, לכתוב עד 200,000 תאים ועד 2,000 עמודי PDF.',
    tooLarge: 'הקובץ גדול מדי. אפשר לעבוד עם קבצים של עד 32 MB.',
    badRequest: 'האפליקציה שלחה נתוני מסמך ש-HyperTask לא יכול להשתמש בהם.',
    unsupportedImage: 'אי אפשר להשתמש בתמונה הזו במסמך. אפשר להשתמש בתמונת PNG, JPEG, GIF או WebP.',
    tooManyImages: 'מסמך יכול להכיל עד 64 תמונות.',
    printFailed: 'לא ניתן להדפיס את העמוד ל-PDF. כדאי לנסות שוב.',
    unknownField: 'אין ב-PDF הזה שדה טופס בשם הזה.',
    badValue: 'שדה טופס ב-PDF הזה לא יכול לקבל את הערך הזה.',
    notFound: 'ה-PDF הזה כבר לא פתוח. צריך לפתוח אותו שוב.',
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
/** HYPER_APP_PDF_HTML_BYTES of the contract (not imported, so the frame does not load the contract's schemas). */
const PDF_HTML_BYTES = 20 * 1024 * 1024;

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

/** Print CSS: still pages, header rows on every page, nothing cut through, scroll boxes opened to their full length. */
const PRINT_CSS = `*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}
html,body{background:#fff!important;color-scheme:light!important;height:auto!important;min-height:0!important;overflow:visible!important}
[data-hyper-print-open]{height:auto!important;max-height:none!important;overflow:visible!important}
thead{display:table-header-group}tr,img,svg,figure,[data-hyper-print-value]{break-inside:avoid}
[data-print=hidden]{display:none!important}`;

const dataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});
/**
 * A picture as a data: URL. The frame cannot fetch (connect-src 'none'): a blob: picture comes from the app's own
 * object URLs, and any other picture the frame shows is drawn as it is shown. One that cannot be read is left out.
 */
async function pictureUrl(image: HTMLImageElement): Promise<string | undefined> {
  const src = image.currentSrc || image.src;
  if (/^data:image\//i.test(src)) return src;
  if (src.startsWith('blob:')) {
    try { const blob = await hyperToBlob(src); if (blob.type.startsWith('image/')) return await dataUrl(blob); } catch { /* drawn below */ }
  }
  if (!image.complete || !image.naturalWidth) return undefined;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    canvas.getContext('2d')!.drawImage(image, 0, 0);
    return canvas.toDataURL('image/png');
  } catch { return undefined; }
}
/** The text of every style sheet of the page, in order (sheets from another origin cannot be read and are left out). */
function styleText(): string {
  const sheets = [...document.styleSheets, ...((document as Document & { adoptedStyleSheets?: CSSStyleSheet[] }).adoptedStyleSheets ?? [])];
  const out: string[] = [];
  for (const sheet of sheets) {
    try { for (const rule of sheet.cssRules) out.push(rule.cssText); } catch { /* a sheet from another origin */ }
  }
  return out.join('\n');
}

/**
 * A standalone page of what `element` shows: its copy with canvases and app pictures as data: pictures, form values as
 * text, its ancestors (for their styles), every style sheet, the light theme and print CSS. Main strips anything active.
 */
export async function hyperPrintPage(element: Element): Promise<string> {
  // In a holder, so the copied element itself can be swapped (a canvas or a field passed directly).
  const holder = document.createElement('div');
  const copy = holder.appendChild(element.cloneNode(true) as Element);
  const originals = [element, ...element.querySelectorAll('*')], copies = [copy, ...copy.querySelectorAll('*')];
  const swap = (at: Element, next: Element) => { for (const { name, value } of at.attributes) if (name === 'class' || name === 'style' || name === 'dir' || name === 'lang') next.setAttribute(name, value); at.replaceWith(next); };
  for (let i = 0; i < originals.length; i++) {
    const original = originals[i]!, clone = copies[i]!;
    const style = getComputedStyle(original);
    // What is not shown is not printed (and a hidden field's value never becomes visible text).
    if (original.getAttribute('data-print') === 'hidden' || (original as HTMLElement).hidden || style.display === 'none') { clone.remove(); continue; }
    // A field or canvas becomes a new element that its hiding styles no longer reach, so an unseen one is left out.
    const swapped = original instanceof HTMLCanvasElement || original instanceof HTMLInputElement || original instanceof HTMLTextAreaElement || original instanceof HTMLSelectElement;
    if (swapped && (style.visibility === 'hidden' || style.visibility === 'collapse' || parseFloat(style.opacity) === 0)) { clone.remove(); continue; }
    if (/auto|scroll|hidden/.test(style.overflowY + style.overflowX) && (original.scrollHeight > original.clientHeight + 1 || original.scrollWidth > original.clientWidth + 1)) clone.setAttribute('data-hyper-print-open', '');
    if (original instanceof HTMLCanvasElement) {
      const img = document.createElement('img');
      try { img.src = original.toDataURL('image/png'); } catch { clone.remove(); continue; }
      const box = original.getBoundingClientRect();
      img.setAttribute('width', String(Math.round(box.width) || original.width)); img.setAttribute('height', String(Math.round(box.height) || original.height));
      swap(clone, img);
    } else if (original instanceof HTMLImageElement) {
      clone.removeAttribute('srcset'); clone.removeAttribute('loading');
      const src = await pictureUrl(original);
      if (src) clone.setAttribute('src', src); else clone.removeAttribute('src');
    } else if (original instanceof HTMLInputElement) {
      if (original.type === 'hidden') { clone.remove(); continue; }
      const span = document.createElement('span');
      span.textContent = original.type === 'checkbox' ? (original.checked ? '☑' : '☐') : original.type === 'radio' ? (original.checked ? '◉' : '○')
        : original.type === 'password' ? '•'.repeat(original.value.length) : original.value || original.placeholder;
      span.setAttribute('data-hyper-print-value', '');
      swap(clone, span);
    } else if (original instanceof HTMLTextAreaElement || original instanceof HTMLSelectElement) {
      const span = document.createElement('span');
      span.textContent = original instanceof HTMLSelectElement ? [...original.selectedOptions].map(option => option.text).join(', ') : original.value;
      span.setAttribute('data-hyper-print-value', '');
      span.style.whiteSpace = 'pre-wrap';
      swap(clone, span);
    } else if (original instanceof HTMLVideoElement || original instanceof HTMLAudioElement || original instanceof HTMLIFrameElement) clone.remove();
  }
  const printed = holder.firstElementChild;
  let body: Element = printed ?? holder;
  for (let parent = element.parentElement; parent && parent !== document.body && parent !== document.documentElement; parent = parent.parentElement) {
    const shell = parent.cloneNode(false) as Element;
    shell.setAttribute('data-hyper-print-open', '');
    shell.append(body); body = shell;
  }
  const page = document.implementation.createHTMLDocument('');
  for (const { name, value } of document.documentElement.attributes) page.documentElement.setAttribute(name, value);
  page.documentElement.setAttribute('data-theme', 'light');
  if (element !== document.body) for (const { name, value } of document.body.attributes) page.body.setAttribute(name, value);
  const charset = page.createElement('meta'); charset.setAttribute('charset', 'utf-8');
  const styles = page.createElement('style'); styles.textContent = styleText();
  const print = page.createElement('style'); print.textContent = PRINT_CSS;
  page.head.append(charset, styles, print);
  if (element === document.body) page.body.append(...[...(printed ?? holder).childNodes].map(node => page.importNode(node, true)));
  else page.body.append(page.importNode(body, true));
  return '<!doctype html>' + page.documentElement.outerHTML;
}

/** A PDF of what `element` shows (null = the whole app), printed on light pages. */
export async function makePdf(element?: unknown, options?: { pageSize?: unknown; landscape?: unknown }): Promise<Blob> {
  const target = element ?? document.getElementById('hyper-root') ?? document.body;
  if (!(target instanceof Element)) throw documentError('badRequest');
  const html = new Blob([await hyperPrintPage(target)], { type: 'text/html' });
  if (html.size > PDF_HTML_BYTES) throw documentError('documentTooLarge');
  const { data } = await call<{ data: Blob }>('documents.pdf', { html, pageSize: options?.pageSize === 'Letter' ? 'Letter' : 'A4', landscape: options?.landscape === true });
  return data;
}

export interface HyperPdfField { name: string; type: 'text' | 'checkbox' | 'radio' | 'dropdown' | 'list'; value: string | boolean | string[] | null; options?: string[]; readOnly: boolean; page: number | null }
export interface HyperOpenedPdf { pages: { width: number; height: number; text: string }[]; fields: HyperPdfField[]; truncated: boolean; render(page: number, scale?: number): Promise<Blob> }
/** Opened PDFs and the host's id of each: editPdf takes the opened PDF itself, so an app never handles the id. */
const OPENED = new WeakMap<object, string>();

/** Reads a PDF: its pages (size and text), form fields, and `render(page, scale)` for a PNG of a page. */
export async function openPdf(file: unknown): Promise<HyperOpenedPdf> {
  const { data } = await source(file);
  const result = await call<{ id: string; pages: HyperOpenedPdf['pages']; fields: HyperPdfField[]; truncated: boolean }>('documents.openPdf', { data });
  const id = result.id;
  const opened: HyperOpenedPdf = {
    pages: result.pages, fields: result.fields, truncated: !!result.truncated,
    render: async (page, scale = 1) => (await call<{ data: Blob }>('documents.renderPage', { id, page, scale: typeof scale === 'number' && Number.isFinite(scale) ? Math.min(8, Math.max(0.1, scale)) : 1 })).data,
  };
  OPENED.set(opened, id);
  return opened;
}

const pick = (from: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.filter(key => from[key] !== undefined).map(key => [key, from[key]]));

/** A new PDF from one or more PDFs (files or opened PDFs): fields filled, pages picked and turned, text and pictures written on. */
export async function editPdf(input: unknown, options?: { values?: unknown; pages?: unknown; overlays?: unknown; flatten?: unknown }): Promise<Blob> {
  const list = Array.isArray(input) ? input : [input];
  const overlays = Array.isArray(options?.overlays) ? options.overlays : [];
  const files = list.filter(item => !(item && typeof item === 'object' && OPENED.has(item))).length;
  if (files + overlays.filter(overlay => isRecord(overlay) && 'image' in overlay).length > MAX_IMAGES) throw documentError('tooManyImages');
  const sources: ({ id: string } | { data: Blob })[] = [];
  for (const item of list) {
    const id = item && typeof item === 'object' ? OPENED.get(item) : undefined;
    sources.push(id ? { id } : { data: (await source(item)).data });
  }
  const marks: Record<string, unknown>[] = [];
  for (const overlay of overlays) {
    if (!isRecord(overlay)) throw documentError('badRequest');
    if ('image' in overlay) marks.push({ ...pick(overlay, ['page', 'x', 'y', 'width', 'height', 'opacity']), image: await documentImage(overlay.image) });
    else marks.push({ ...pick(overlay, ['page', 'x', 'y', 'size', 'bold', 'color', 'width', 'align', 'opacity']), text: overlay.text === null || overlay.text === undefined ? '' : String(overlay.text) });
  }
  const { data } = await call<{ data: Blob }>('documents.editPdf', {
    sources,
    ...(Array.isArray(options?.pages) ? { pages: options.pages.map(page => isRecord(page) ? pick(page, ['source', 'page', 'rotate']) : page) } : {}),
    ...(isRecord(options?.values) ? { values: options.values } : {}),
    ...(marks.length ? { overlays: marks } : {}),
    ...(typeof options?.flatten === 'boolean' ? { flatten: options.flatten } : {}),
  });
  return data;
}

export const sdk: Record<string, unknown> = { readSheet, makeSheet, readDocument, makeDocument, DocumentView, makePdf, openPdf, editPdf };
