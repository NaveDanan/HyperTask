import { z } from 'zod';
import { HyperBotFileName, hyperBotFileExtension, type HyperBotFileType } from '@shared/HyperBotFiles';
import { HYPER_HEBREW_LANGUAGE, hyperDirectionSegments, hyperHasHebrew, hyperLineDirection } from './HyperBotHebrewText';
import { hyperBotSafeCsv, hyperBotSafeFormula } from './HyperBotSpreadsheetSafety';

const short = z.string().max(800);
const body = z.string().max(12_000);
const table = z.array(z.array(short).min(1).max(16)).min(1).max(80);
const wordBlock = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('heading'), text: short, level: z.int().min(1).max(3).optional() }),
  z.strictObject({ type: z.literal('paragraph'), text: body }),
  z.strictObject({ type: z.literal('bullets'), items: z.array(short).min(1).max(40) }),
  z.strictObject({ type: z.literal('table'), rows: table }),
]);
const cellValue = z.union([short, z.number(), z.boolean(), z.null()]);
const cell = z.union([cellValue, z.strictObject({ value: cellValue, formula: z.boolean().optional(), numberFormat: z.string().max(60).optional() })]);
const sheet = z.strictObject({
  // Escape `[` in the class: model endpoints reject nested-class syntax in tool schema patterns.
  name: z.string().trim().min(1).max(31).regex(/^[^\\/*?:\[\]]+$/),
  rows: z.array(z.array(cell).max(48)).max(500),
  header: z.boolean().optional(),
  widths: z.array(z.number().min(4).max(100)).max(48).optional(),
});
const slide = z.strictObject({
  title: z.string().max(160), bullets: z.array(z.string().max(300)).max(10).optional(),
  table: z.array(z.array(z.string().max(120)).min(1).max(8)).min(1).max(12).optional(), notes: body.optional(),
});
export const HyperBotCreateFileParameters = z.strictObject({
  name: HyperBotFileName, format: z.enum(['docx', 'xlsx', 'pptx', 'md', 'txt', 'csv', 'json', 'html']),
  blocks: z.array(wordBlock).min(1).max(120).optional(), sheets: z.array(sheet).min(1).max(16).optional(),
  slides: z.array(slide).min(1).max(60).optional(), text: z.string().max(50_000).optional(),
});
const variants = z.discriminatedUnion('format', [
  z.strictObject({ name: HyperBotFileName, format: z.literal('docx'), blocks: z.array(wordBlock).min(1).max(120) }),
  z.strictObject({ name: HyperBotFileName, format: z.literal('xlsx'), sheets: z.array(sheet).min(1).max(16) }),
  z.strictObject({ name: HyperBotFileName, format: z.literal('pptx'), slides: z.array(slide).min(1).max(60) }),
  z.strictObject({ name: HyperBotFileName, format: z.enum(['md', 'txt', 'csv', 'json', 'html']), text: z.string().max(50_000) }),
]);
export const HyperBotCreateFile = variants.refine(file => hyperBotFileExtension(file.name) === file.format,
  'The file name must end with the selected format.');
type CreateFile = z.infer<typeof HyperBotCreateFile>;

/** Who the file says made it; the library's own default is "Un-named". */
export interface HyperBotGenerateOptions { author?: string }

async function generateWord(blocks: Extract<CreateFile, { format: 'docx' }>['blocks'], author: string) {
  const { Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow, TextRun } = await import('docx');
  const levels = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3];
  // Word proofs Hebrew as Hebrew only in a right-to-left run; a mostly Hebrew paragraph reads right to left,
  // unless it starts with a Latin word in a mostly Latin document ("Dear <Hebrew name>,").
  const rightToLeft = hyperLineDirection(blocks.flatMap(block =>
    block.type === 'bullets' ? block.items : block.type === 'table' ? block.rows.flat() : block.text.split(/\r?\n/)));
  const paragraph = (text: string, options: { heading?: (typeof levels)[number]; bullet?: { level: number } } = {}) => {
    const bidirectional = rightToLeft(text);
    return new Paragraph({
      ...options,
      ...(bidirectional ? { bidirectional } : {}),
      children: hyperDirectionSegments(text, bidirectional).map(segment => new TextRun(segment.hebrew
        ? { text: segment.text, rightToLeft: true, language: { value: HYPER_HEBREW_LANGUAGE, bidirectional: HYPER_HEBREW_LANGUAGE } }
        : segment.text)),
    });
  };
  const children = blocks.flatMap((block): (InstanceType<typeof Paragraph> | InstanceType<typeof Table>)[] => {
    switch (block.type) {
      case 'heading': return [paragraph(block.text, { heading: levels[(block.level ?? 1) - 1] })];
      case 'paragraph': return block.text.split(/\r?\n/).map(text => paragraph(text));
      case 'bullets': return block.items.map(text => paragraph(text, { bullet: { level: 0 } }));
      case 'table': return [new Table({ rows: block.rows.map(row => new TableRow({
        children: row.map(text => new TableCell({ children: [paragraph(text)] })),
      })) })];
    }
  });
  return Packer.toBuffer(new Document({ creator: author, lastModifiedBy: author, sections: [{ children }] }));
}

async function generateExcel(sheets: Extract<CreateFile, { format: 'xlsx' }>['sheets']) {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  for (const spec of sheets) {
    const sheet = workbook.addWorksheet(spec.name, { views: spec.header === false ? [] : [{ state: 'frozen', ySplit: 1 }] });
    for (const values of spec.rows) {
      const row = sheet.addRow([]);
      values.forEach((value, index) => {
        const cell = row.getCell(index + 1);
        const input: { value: z.infer<typeof cellValue>; formula?: boolean; numberFormat?: string } = typeof value === 'object' && value !== null ? value : { value };
        cell.value = input.formula && typeof input.value === 'string' && input.value.startsWith('=')
          ? { formula: hyperBotSafeFormula(input.value) } : input.value;
        if (input.numberFormat) cell.numFmt = input.numberFormat;
      });
      if (row.number === 1 && spec.header !== false) {
        row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF26466A' } };
      }
    }
    for (let index = 0; index < Math.max(sheet.columnCount, spec.widths?.length ?? 0); index++) {
      sheet.getColumn(index + 1).width = spec.widths?.[index] ?? 19;
    }
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

/**
 * Text PowerPoint can open: XML 1.0 has no control characters other than tab and line ends, and a
 * slide holding one is refused as damaged. A vertical tab (PowerPoint's own soft line break) ends a
 * line; other control characters and unpaired surrogates are dropped.
 */
export function hyperSlideText(text: string) {
  return text.replace(/\v/g, '\n')
    .replace(/[\u0000-\u0008\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '');
}

/**
 * PowerPoint proofs by each run's lang; a mostly Hebrew line is a right-to-left, right-aligned paragraph,
 * unless it starts with a Latin word on a mostly Latin slide (`rightToLeft`).
 */
function slideRuns(text: string, rightToLeft: (line: string) => boolean, paragraph: { bullet?: boolean; breakLine?: boolean } = {}) {
  const lines = hyperSlideText(text).split(/\r?\n|\r/);
  return lines.flatMap((line, lineIndex) => {
    const rtl = rightToLeft(line);
    const segments = hyperDirectionSegments(line, rtl);
    const runs = segments.length ? segments : [{ text: '', hebrew: false }];
    const breakLine = lineIndex < lines.length - 1 || paragraph.breakLine;
    return runs.map((segment, index) => ({
      text: segment.text,
      options: {
        ...(index === 0 && paragraph.bullet ? { bullet: true } : {}),
        ...(index === runs.length - 1 && breakLine ? { breakLine: true } : {}),
        ...(segment.hebrew ? { lang: HYPER_HEBREW_LANGUAGE } : {}),
        ...(rtl ? { rtlMode: true, align: 'right' as const } : {}),
      },
    }));
  });
}

/** pptxgenjs writes paragraph properties before every run; DrawingML allows only the first. */
async function singleParagraphProperties(bytes: Uint8Array) {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(bytes);
  let changed = false;
  for (const name of Object.keys(zip.files).filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name))) {
    const xml = await zip.file(name)!.async('string');
    zip.file(name, xml.replace(/<a:p>(.*?)<\/a:p>/gs, (_, inner: string) => {
      let first = true;
      return `<a:p>${inner.replace(/<a:pPr\b[^>]*?(?:\/>|>.*?<\/a:pPr>)/gs, properties => {
        if (first) { first = false; return properties; }
        changed = true;
        return '';
      })}</a:p>`;
    }));
  }
  return changed ? zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }) : Buffer.from(bytes);
}

async function generatePowerPoint(slides: Extract<CreateFile, { format: 'pptx' }>['slides']) {
  const { default: PptxGenJS } = await import('pptxgenjs');
  const deck = new PptxGenJS();
  deck.layout = 'LAYOUT_WIDE';
  for (const spec of slides) {
    const slide = deck.addSlide();
    const rightToLeft = hyperLineDirection([spec.title, ...spec.bullets ?? [], ...spec.table?.flat() ?? []].flatMap(text => hyperSlideText(text).split(/\r?\n|\r/)));
    slide.addText(slideRuns(spec.title, rightToLeft), { x: 0.65, y: 0.45, w: 12, h: 0.9, fontSize: 27, bold: true, color: '203852', fit: 'shrink' });
    if (spec.bullets?.length) {
      slide.addText(spec.bullets.flatMap(text => slideRuns(text, rightToLeft, { bullet: true, breakLine: true })), {
        x: 0.8, y: 1.55, w: 11.6, h: spec.table ? 2 : 5.3, margin: 0.1, valign: 'top', fontSize: spec.table ? 15 : 19, fit: 'shrink',
      });
    }
    if (spec.table) slide.addTable(spec.table.map(row => row.map(text => hyperHasHebrew(text) ? { text: slideRuns(text, rightToLeft) } : { text: hyperSlideText(text) })), { x: 0.65, y: spec.bullets?.length ? 3.65 : 1.55, w: 12,
      fontSize: spec.bullets?.length ? 10 : 13, margin: 0.07, border: { type: 'solid', color: 'C2CCD6' }, autoPage: false });
    if (spec.notes) slide.addNotes(hyperSlideText(spec.notes));
  }
  const bytes = await deck.write({ outputType: 'nodebuffer' });
  if (!(bytes instanceof Uint8Array)) throw new Error('PowerPoint generation returned an invalid file.');
  return singleParagraphProperties(bytes);
}

export async function hyperBotGenerateFile(input: CreateFile, options: HyperBotGenerateOptions = {}): Promise<{ bytes: Buffer; type: HyperBotFileType }> {
  switch (input.format) {
    case 'docx': return { bytes: await generateWord(input.blocks, options.author?.trim() || 'HyperTask'), type: input.format };
    case 'xlsx': return { bytes: await generateExcel(input.sheets), type: input.format };
    case 'pptx': return { bytes: await generatePowerPoint(input.slides), type: input.format };
    default: {
      if (input.format === 'json') {
        try { JSON.parse(input.text); } catch { throw new Error('Provide valid JSON file contents.'); }
      }
      return { bytes: Buffer.from(input.format === 'csv' ? hyperBotSafeCsv(input.text) : input.text), type: 'text' };
    }
  }
}
