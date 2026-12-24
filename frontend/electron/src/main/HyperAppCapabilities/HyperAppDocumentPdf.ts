// PDF work of the documents capability (docs/HYPER_CAPABILITIES.md), inside the documents worker thread: open a PDF
// (pages, text, form fields), render a page, and fill, write on, reorder and merge PDFs. Like the worker it runs as
// TypeScript under vitest, so it imports only packages and relative `.ts` files (type-only from @shared).
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire, findPackageJSON } from 'node:module';
import path from 'node:path';
import type { PDFTextField as PdfTextField, PDFDropdown as PdfDropdown, PDFOptionList as PdfOptionList, PDFDocument as PdfDocument } from 'pdf-lib';

/** A refusal with an app-facing error code (the worker reports it as the call's error). */
export class PdfRefusal extends Error {
  code: string;
  constructor(code: string) { super(code); this.code = code; }
}
const refuse = (code: string): never => { throw new PdfRefusal(code); };

export interface HyperAppPdfLimits { pages: number; text: number; side: number }
/** Heebo (Hebrew and Latin) regular and bold, as bytes main read for the worker. */
export interface HyperAppPdfFonts { regular: Uint8Array; bold: Uint8Array }
/** Text or a picture to draw (the contract's overlay, with a picture as the path main staged it at). */
export interface HyperAppPdfJobOverlay {
  page: number; x: number; y: number; opacity?: number;
  text?: string; size?: number; bold?: boolean; color?: string; width?: number; align?: 'start' | 'center' | 'end';
  image?: { path: string }; height?: number;
}
export type HyperAppPdfJob =
  | { op: 'openPdf'; input: string; limits: HyperAppPdfLimits }
  | { op: 'renderPage'; input: string; page: number; scale: number; output: string; limits: HyperAppPdfLimits }
  | { op: 'editPdf'; sources: string[]; pages?: { source: number; page: number; rotate?: 0 | 90 | 180 | 270 }[];
    values?: Record<string, string | boolean | string[]>; overlays?: HyperAppPdfJobOverlay[]; flatten?: boolean;
    output: string; fonts: HyperAppPdfFonts; limits: HyperAppPdfLimits };

export interface HyperAppPdfField {
  name: string; type: 'text' | 'checkbox' | 'radio' | 'dropdown' | 'list';
  value: string | boolean | string[] | null; options?: string[]; readOnly: boolean; page: number | null;
}

const isPdf = (bytes: Uint8Array) => bytes.length >= 5 && Buffer.from(bytes.subarray(0, 1024)).includes('%PDF-');
const RTL_LETTER = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/u;
const LETTER = /\p{L}/u;
/** True when the first letter of `text` is Hebrew or Arabic, false for another letter, undefined without letters. */
function firstStrongRtl(text: string): boolean | undefined {
  for (const char of text) if (LETTER.test(char)) return RTL_LETTER.test(char);
  return undefined;
}

/** PDF.js on Node: no system fonts, no XFA; its own standard fonts and character maps read from its package. */
async function pdfjs() {
  const lib = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const root = path.dirname(findPackageJSON('pdfjs-dist', import.meta.url)!);
  return { lib, root };
}
async function loadForReading(bytes: Uint8Array) {
  if (!isPdf(bytes)) refuse(bytes[0] === 0x50 && bytes[1] === 0x4b ? 'unsupportedType' : 'unreadableDocument');
  const { lib, root } = await pdfjs();
  // On Node, PDF.js reads these with fs.readFile(folder + name): plain paths, ending in '/'.
  const folder = (name: string) => path.join(root, name).replaceAll('\\', '/') + '/';
  const task = lib.getDocument({
    data: bytes, verbosity: lib.VerbosityLevel.ERRORS, useSystemFonts: false, enableXfa: false,
    useWorkerFetch: false, stopAtErrors: false,
    standardFontDataUrl: folder('standard_fonts'), cMapUrl: folder('cmaps'), cMapPacked: true, wasmUrl: folder('wasm'),
  });
  // A password, or bytes PDF.js cannot make sense of.
  try { return { pdf: await task.promise, close: () => task.destroy().catch(() => {}) }; } catch {
    await task.destroy().catch(() => {});
    return refuse('unreadableDocument');
  }
}

/** Pages (size in points as shown, and their text), form fields and whether the text was cut at the limit. */
export async function openPdf(job: Extract<HyperAppPdfJob, { op: 'openPdf' }>) {
  const bytes = new Uint8Array(await readFile(job.input));
  const { pdf, close } = await loadForReading(bytes);
  try {
    if (pdf.numPages > job.limits.pages) refuse('documentTooLarge');
    let chars = 0, truncated = false;
    const pages: { width: number; height: number; text: string }[] = [];
    // getFieldObjects gives a list's first choice only; its widgets hold them all.
    const chosen = new Map<string, unknown[]>();
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const { width, height } = page.getViewport({ scale: 1 });
      let text = '';
      if (chars < job.limits.text) {
        const content = await page.getTextContent();
        for (const item of content.items) if ('str' in item) text += item.str + (item.hasEOL ? '\n' : '');
        text = text.replace(/[ \t]+\n/g, '\n').trim();
        if (chars + text.length > job.limits.text) { text = text.slice(0, job.limits.text - chars); truncated = true; }
        chars += text.length;
      } else truncated = true;
      pages.push({ width: Math.round(width * 100) / 100, height: Math.round(height * 100) / 100, text });
      for (const annotation of await page.getAnnotations().catch(() => [])) {
        if (annotation.fieldType === 'Ch' && annotation.multiSelect && Array.isArray(annotation.fieldValue)) chosen.set(annotation.fieldName, annotation.fieldValue);
      }
      page.cleanup();
    }
    return { pages, fields: fieldsOf(await pdf.getFieldObjects().catch(() => null) as Map<string, PdfjsField[]> | null, chosen), truncated };
  } finally { await close(); }
}

type PdfjsField = { type?: string; value?: unknown; editable?: boolean; page?: number; exportValues?: unknown; items?: { exportValue?: unknown; displayValue?: unknown }[]; multipleSelection?: boolean; kidIds?: unknown };
/** The fillable fields as an app sees them, by their full name (what editPdf's `values` use). */
function fieldsOf(objects: Map<string, PdfjsField[]> | null, chosen: Map<string, unknown[]>): HyperAppPdfField[] {
  const out: HyperAppPdfField[] = [];
  for (const [name, widgets] of objects ?? []) {
    const first = widgets.find(widget => widget.type) ?? widgets[0];
    if (!first?.type || !name) continue;
    const readOnly = first.editable === false;
    const page = typeof first.page === 'number' && first.page >= 0 ? first.page : null;
    const text = (value: unknown) => typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value);
    switch (first.type) {
      case 'text': out.push({ name, type: 'text', value: text(first.value), readOnly, page }); break;
      case 'checkbox': out.push({ name, type: 'checkbox', value: !!first.value && first.value !== 'Off', readOnly, page }); break;
      case 'radiobutton': {
        const options = widgets.map(widget => text(widget.exportValues)).filter(Boolean);
        const chosen = widgets.map(widget => widget.value).find(value => typeof value === 'string' && value !== 'Off');
        out.push({ name, type: 'radio', value: typeof chosen === 'string' ? chosen : null, options: [...new Set(options)], readOnly, page });
        break;
      }
      case 'combobox': case 'listbox': {
        // Choices by their shown label, the way editPdf (pdf-lib) checks and writes them; a stored export value reads as its label.
        const items = first.items ?? [];
        const options = items.map(item => text(item.displayValue ?? item.exportValue));
        const label = (value: unknown) => { const item = items.find(entry => text(entry.exportValue) === text(value)); return item ? text(item.displayValue ?? item.exportValue) : text(value); };
        const raw = chosen.get(name) ?? first.value;
        const value = Array.isArray(raw) ? raw.map(label) : raw === null || raw === undefined ? null : label(raw);
        out.push({ name, type: first.type === 'combobox' ? 'dropdown' : 'list', value, options, readOnly, page });
        break;
      }
    }
  }
  return out;
}

/** One page as a PNG, at `scale` (1 = 72 dpi) and at most `side` pixels on its longest side. */
export async function renderPage(job: Extract<HyperAppPdfJob, { op: 'renderPage' }>) {
  const { pdf, close } = await loadForReading(new Uint8Array(await readFile(job.input)));
  try {
    if (job.page >= pdf.numPages) refuse('badRequest');
    const page = await pdf.getPage(job.page + 1);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(job.scale, job.limits.side / Math.max(base.width, base.height, 1));
    const viewport = page.getViewport({ scale });
    const { createCanvas } = createRequire(findPackageJSON('pdfjs-dist', import.meta.url)!)('@napi-rs/canvas') as {
      createCanvas: (width: number, height: number) => { getContext: (kind: '2d') => any; toBuffer: (type: 'image/png') => Buffer };
    };
    const width = Math.max(1, Math.ceil(viewport.width)), height = Math.max(1, Math.ceil(viewport.height));
    const canvas = createCanvas(width, height), context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    await page.render({ canvasContext: context, viewport, canvas: canvas as never }).promise;
    await writeFile(job.output, canvas.toBuffer('image/png'), { flag: 'wx' });
    return { type: 'image/png', width, height };
  } finally { await close(); }
}

/** Bidi in display order: the same letters, reordered (and brackets mirrored) the way they appear left to right. */
export async function visualOrder() {
  const { default: bidiFactory } = await import('bidi-js') as unknown as { default: () => any };
  const bidi = bidiFactory();
  const letters = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  return (text: string) => {
    if (!RTL_LETTER.test(text)) return text;
    const levels = bidi.getEmbeddingLevels(text, firstStrongRtl(text) ? 'rtl' : 'ltr');
    const chars = [...text.split('')];
    for (const [index, mirror] of bidi.getMirroredCharactersMap(text, levels.levels)) chars[index] = mirror;
    for (const [start, end] of bidi.getReorderSegments(text, levels)) {
      // Whole letters are turned around, so a vowel mark stays after its letter and an emoji stays in one piece.
      const part = [...letters.segment(chars.slice(start, end + 1).join(''))].map(letter => letter.segment).reverse().join('').split('');
      chars.splice(start, part.length, ...part);
    }
    return chars.join('');
  };
}

/**
 * pdf-lib draws letters in the order given, one line at a time. The embedded font puts each line it draws in display
 * order (so text is wrapped in typing order first, then each line is reordered), and lays it out left to right:
 * fontkit would otherwise turn a line whose first letter is Hebrew around again.
 */
function displayed<T>(font: T, display: (text: string) => string): T {
  const kit = (font as { embedder?: { font?: { layout?: (...args: unknown[]) => unknown } } }).embedder?.font;
  if (kit?.layout) {
    const layout = kit.layout.bind(kit);
    kit.layout = (text: unknown, features: unknown, script: unknown, language: unknown) => layout(display(String(text)), features, script, language, 'ltr');
  }
  return font;
}

const hex = (color: string | undefined) => {
  const value = /^#([0-9a-f]{6})$/i.exec(color ?? '')?.[1] ?? '000000';
  return [0, 2, 4].map(at => parseInt(value.slice(at, at + 2), 16) / 255) as [number, number, number];
};

/** Fills fields, combines pages from the sources, writes text and pictures on them, and saves one PDF. */
export async function editPdf(job: Extract<HyperAppPdfJob, { op: 'editPdf' }>) {
  const lib = await import('pdf-lib');
  const { default: fontkit } = await import('@pdf-lib/fontkit') as unknown as { default: unknown };
  const { PDFDocument, PDFTextField, PDFCheckBox, PDFRadioGroup, PDFDropdown, PDFOptionList, PDFButton, PDFBool, PDFName, PDFHexString, PDFRef, PDFArray, PDFDict, AnnotationFlags, TextAlignment, degrees, rgb } = lib;
  const display = await visualOrder();
  const docs: PdfDocument[] = [];
  for (const source of job.sources) {
    const bytes = new Uint8Array(await readFile(source));
    if (!isPdf(bytes)) refuse(bytes[0] === 0x50 && bytes[1] === 0x4b ? 'unsupportedType' : 'unreadableDocument');
    let doc;
    try { doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false }); } catch {
      // Includes a PDF protected with a password or permissions (pdf-lib cannot write those).
      return refuse('unreadableDocument');
    }
    if (doc.getPageCount() > job.limits.pages) refuse('documentTooLarge');
    doc.registerFontkit(fontkit as never);
    docs.push(doc);
  }
  const fonts = new Map<unknown, { regular: Awaited<ReturnType<typeof docs[0]['embedFont']>>; bold: Awaited<ReturnType<typeof docs[0]['embedFont']>> }>();
  const fontsOf = async (doc: typeof docs[0]) => {
    let pair = fonts.get(doc);
    if (!pair) {
      // Heebo: Hebrew and Latin, embedded as a subset of the letters used.
      pair = { regular: displayed(await doc.embedFont(job.fonts.regular, { subset: true }), display), bold: displayed(await doc.embedFont(job.fonts.bold, { subset: true }), display) };
      fonts.set(doc, pair);
    }
    return pair;
  };

  // A choice keeps its stored value (an option's export value, when it has one) and is drawn with its shown label.
  const V = PDFName.of('V');
  type Choice = PdfDropdown | PdfOptionList;
  const pairsOf = (field: Choice) => field.acroField.getOptions().map(option => [option.value.decodeText(), (option.display ?? option.value).decodeText()] as const);
  const store = (field: Choice, doc: PdfDocument, values: string[]) => {
    if (!values.length) field.acroField.dict.delete(V);
    else field.acroField.dict.set(V, values.length === 1 ? PDFHexString.fromText(values[0]!) : doc.context.obj(values.map(value => PDFHexString.fromText(value))));
  };
  const drawChoice = async (field: Choice, doc: PdfDocument) => {
    const stored = field.acroField.dict.get(V), pairs = pairsOf(field);
    store(field, doc, field.getSelected().map(value => pairs.find(([kept]) => kept === value)?.[1] ?? value));
    try { field.updateAppearances((await fontsOf(doc)).regular); } finally { if (stored) field.acroField.dict.set(V, stored); else field.acroField.dict.delete(V); }
  };

  // A password field is drawn as stars, never as the text it holds.
  const drawText = async (field: PdfTextField, doc: PdfDocument) => {
    if (!field.isPassword()) return field.updateAppearances((await fontsOf(doc)).regular);
    const stored = field.acroField.dict.get(V);
    field.acroField.dict.set(V, PDFHexString.fromText('*'.repeat([...(field.getText() ?? '')].length)));
    try { field.updateAppearances((await fontsOf(doc)).regular); } finally { if (stored) field.acroField.dict.set(V, stored); else field.acroField.dict.delete(V); }
  };
  const blank = (doc: PdfDocument, widget: { getRectangle(): { width: number; height: number }; setNormalAppearance(ref: never): void }) => {
    const { width, height } = widget.getRectangle();
    widget.setNormalAppearance(doc.context.register(doc.context.formXObject([], { BBox: [0, 0, width, height] })) as never);
  };
  // Each field's widgets get their own looks, so drawing or blanking one never changes a field that shared them.
  const AP = PDFName.of('AP');
  const ownLooks = (doc: PdfDocument) => {
    for (const field of doc.getForm().getFields()) for (const widget of field.acroField.getWidgets()) {
      const looks = widget.dict.get(AP);
      if (looks instanceof PDFRef) { const shared = doc.context.lookup(looks); if (shared instanceof PDFDict) widget.dict.set(AP, shared.clone(doc.context)); }
    }
  };
  // Whether a widget's layer (optional content) is shown when the PDF opens. A widget on anything other than a plain
  // layer (a combination of layers) is taken as not shown: flattening must never show what was hidden.
  const layerShown = (doc: PdfDocument, widget: { dict: { get(key: unknown): unknown } }) => {
    const oc = widget.dict.get(PDFName.of('OC'));
    if (!oc) return true;
    const group = doc.context.lookup(oc as never);
    if (!(group instanceof PDFDict) || group.get(PDFName.of('Type')) !== PDFName.of('OCG')) return false;
    const config = doc.catalog.lookupMaybe(PDFName.of('OCProperties'), PDFDict)?.lookupMaybe(PDFName.of('D'), PDFDict);
    const listed = (key: string) => (config?.lookupMaybe(PDFName.of(key), PDFArray)?.asArray() ?? []).some(entry => doc.context.lookup(entry) === group);
    return config?.get(PDFName.of('BaseState')) === PDFName.of('OFF') ? listed('ON') : !listed('OFF');
  };

  // Fields become plain drawing. A field without a look gets one first (so its value is kept), and so does a filled
  // field of a form that asks readers to draw its fields; one that cannot be drawn (an empty signature box) gets an
  // empty look; a form that still cannot be flattened is refused, never dropped.
  const flattenForm = async (doc: PdfDocument) => {
    const form = doc.getForm();
    const need = form.acroForm.dict.lookup(PDFName.of('NeedAppearances'));
    const redraw = need instanceof PDFBool && need.asBoolean();
    try {
      ownLooks(doc);
      for (const field of form.getFields()) {
        const drawn = () => field.acroField.getWidgets().every(widget => !!widget.getAppearances());
        const typed = field instanceof PDFTextField || field instanceof PDFDropdown || field instanceof PDFOptionList;
        // A password field is always drawn again (its stored look may show the text).
        const password = field instanceof PDFTextField && field.isPassword();
        let failed = false;
        if (!drawn() || (redraw && typed) || password) {
          try {
            if (field instanceof PDFCheckBox || field instanceof PDFRadioGroup) field.updateAppearances();
            else if (field instanceof PDFDropdown || field instanceof PDFOptionList) await drawChoice(field, doc);
            else if (field instanceof PDFTextField) await drawText(field, doc);
            else if (field instanceof PDFButton) field.updateAppearances((await fontsOf(doc)).regular);
          } catch { failed = true; }
        }
        // A hidden field stays hidden; a field that could not be drawn as it now is shows nothing, never an old look.
        // Flattening draws a look at its own size and without its layer, so one in an empty box or on a layer that is
        // off would appear: it shows nothing too.
        for (const widget of field.acroField.getWidgets()) {
          const { width, height } = widget.getRectangle();
          if (failed || !widget.getAppearances() || widget.hasFlag(AnnotationFlags.Hidden) || widget.hasFlag(AnnotationFlags.NoView)
            || width === 0 || height === 0 || !layerShown(doc, widget)) blank(doc, widget as never);
        }
      }
      form.flatten({ updateFieldAppearances: false });
    } catch { refuse('unreadableDocument'); }
  };

  // Values: every source with a field of that name gets it; a name no source has is a mistake of the app.
  const filled = new Set<string>();
  for (const doc of docs) {
    const form = doc.getForm();
    if (Object.keys(job.values ?? {}).length) ownLooks(doc);
    for (const [name, value] of Object.entries(job.values ?? {})) {
      const field = form.getFieldMaybe(name);
      if (!field) continue;
      filled.add(name);
      try {
        if (field instanceof PDFTextField) {
          const text = Array.isArray(value) ? value.join(', ') : typeof value === 'boolean' ? (value ? 'Yes' : '') : value;
          const max = field.getMaxLength();
          if (max !== undefined && text.length > max) refuse('badValue');
          if (firstStrongRtl(text) && field.getAlignment() === TextAlignment.Left) field.setAlignment(TextAlignment.Right);
          // The stored value stays as typed; the font draws each line in display order.
          field.setText(text);
          await drawText(field, doc);
        } else if (field instanceof PDFCheckBox) {
          if (value === true || value === 'true' || value === 'Yes') field.check(); else field.uncheck();
        } else if (field instanceof PDFRadioGroup) {
          if (typeof value !== 'string' || !field.getOptions().includes(value)) refuse('badValue');
          field.select(value as string);
        } else if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
          const chosen = Array.isArray(value) ? value : [String(value)];
          const options = field.getOptions();
          if (!(field instanceof PDFDropdown && field.isEditable()) && chosen.some(option => !options.includes(option))) refuse('badValue');
          field.select(field instanceof PDFDropdown ? chosen[0]! : chosen);
          const pairs = pairsOf(field);
          store(field, doc, (field instanceof PDFDropdown ? chosen.slice(0, 1) : chosen).map(label => pairs.find(([, shown]) => shown === label)?.[0] ?? label));
          await drawChoice(field, doc);
        } else refuse('badValue');
      } catch (error) {
        if (error instanceof PdfRefusal) throw error;
        refuse('badValue');
      }
    }
  }
  for (const name of Object.keys(job.values ?? {})) if (!filled.has(name)) refuse('unknownField');

  // Pages: one source as it is, or the chosen pages of all sources in a new PDF (forms are flattened: a merged
  // PDF cannot keep fields from several files).
  let out = docs[0]!;
  const combine = docs.length > 1 || !!job.pages;
  if (combine) {
    out = await PDFDocument.create({ updateMetadata: false });
    out.registerFontkit(fontkit as never);
    for (const doc of docs) await flattenForm(doc);
    const order: NonNullable<typeof job.pages> = job.pages ?? docs.flatMap((doc, source) => doc.getPageIndices().map((page: number) => ({ source, page })));
    if (order.length > job.limits.pages) refuse('documentTooLarge');
    for (const { source, page } of order) if (!docs[source] || page >= docs[source]!.getPageCount()) refuse('badRequest');
    // Each source's pages are copied in one go, so the fonts and pictures they share are copied once.
    const copies = new Map<string, Awaited<ReturnType<typeof out.copyPages>>[number]>();
    for (const [source, doc] of docs.entries()) {
      const wanted = [...new Set(order.filter(entry => entry.source === source).map(entry => entry.page))];
      (await out.copyPages(doc, wanted)).forEach((copy, at) => copies.set(source + ':' + wanted[at], copy));
    }
    const used = new Set<string>();
    for (const { source, page, rotate } of order) {
      const key = source + ':' + page;
      // A page asked for again is copied again: one page cannot sit in a PDF twice.
      const copy = used.has(key) ? (await out.copyPages(docs[source]!, [page]))[0]! : copies.get(key)!;
      used.add(key);
      if (rotate) copy.setRotation(degrees((copy.getRotation().angle + rotate) % 360));
      out.addPage(copy);
    }
  } else if (job.flatten) {
    await flattenForm(out);
  }

  // Text and pictures, with points measured from the top-left corner of the page as it is shown.
  const pages = out.getPages();
  for (const overlay of job.overlays ?? []) {
    const page = pages[overlay.page];
    if (!page) refuse('badRequest');
    // Pages may share one list of drawings: this page gets its own list (the drawings in it stay shared), so what
    // is drawn here stays on this page.
    const contents = page!.node.get(PDFName.of('Contents'));
    if (contents instanceof PDFRef) { const list = out.context.lookup(contents); if (list instanceof PDFArray) page!.node.set(PDFName.of('Contents'), list.clone(out.context)); }
    // A point measured on the page as shown (turned by its rotation) in the page's own coordinates; what is drawn
    // there is turned the same way, so it reads upright on the shown page.
    const crop = page!.getCropBox();
    const turn = ((page!.getRotation().angle % 360) + 360) % 360;
    const at = (x: number, y: number) => turn === 90 ? { x: crop.x + y, y: crop.y + x }
      : turn === 180 ? { x: crop.x + crop.width - x, y: crop.y + y }
        : turn === 270 ? { x: crop.x + crop.width - y, y: crop.y + crop.height - x }
          : { x: crop.x + x, y: crop.y + crop.height - y };
    const rotate = degrees(turn);
    if (overlay.image) {
      const bytes = await readFile(overlay.image.path);
      const image = bytes[0] === 0x89 && bytes[1] === 0x50 ? await out.embedPng(bytes).catch(() => refuse('unsupportedImage'))
        : bytes[0] === 0xff && bytes[1] === 0xd8 ? await out.embedJpg(bytes).catch(() => refuse('unsupportedImage')) : refuse('unsupportedImage');
      const width = overlay.width ?? image.width;
      const height = overlay.height ?? width * image.height / Math.max(1, image.width);
      page!.drawImage(image, { ...at(overlay.x, overlay.y + height), width, height, rotate, opacity: overlay.opacity ?? 1 });
      continue;
    }
    const font = (await fontsOf(out))[overlay.bold ? 'bold' : 'regular'];
    const size = overlay.size ?? 12;
    const lineHeight = size * 1.25;
    const ascent = font.heightAtSize(size, { descender: false });
    const lines: string[] = [];
    for (const paragraph of String(overlay.text ?? '').split(/\r\n|\n|\r/)) {
      if (overlay.width === undefined) { lines.push(paragraph); continue; }
      // Wrap by words (in typing order) to the box width.
      let line = '';
      for (const word of paragraph.split(/(\s+)/)) {
        const next = line + word;
        if (line.trim() && font.widthOfTextAtSize(next.trimEnd(), size) > overlay.width) { lines.push(line.trimEnd()); line = word.trimStart(); } else line = next;
      }
      lines.push(line.trimEnd());
    }
    const [r, g, b] = hex(overlay.color);
    lines.forEach((line, index) => {
      const width = font.widthOfTextAtSize(line, size);
      const rtl = firstStrongRtl(line) ?? false;
      const box = overlay.width ?? width;
      const align = overlay.align ?? 'start';
      const offset = align === 'center' ? (box - width) / 2 : (align === 'end') !== rtl ? box - width : 0;
      page!.drawText(line, { ...at(overlay.x + offset, overlay.y + ascent + index * lineHeight), rotate, size, font, color: rgb(r, g, b), opacity: overlay.opacity ?? 1 });
    });
  }
  if (out.getPageCount() === 0) refuse('badRequest');
  await writeFile(job.output, await out.save({ useObjectStreams: true, updateFieldAppearances: false }), { flag: 'wx' });
  return { type: 'application/pdf', pages: out.getPageCount() };
}
