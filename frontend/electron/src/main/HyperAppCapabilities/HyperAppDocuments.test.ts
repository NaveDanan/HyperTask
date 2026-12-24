import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire, findPackageJSON } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import JSZip from 'jszip';
import { afterAll, describe, expect, it } from 'vitest';
import { HYPER_APP_DOCUMENT_TEXT, HYPER_APP_SHEET_CELLS_IN, HYPER_APP_SHEET_CELLS_OUT } from '@shared/HyperAppCapabilities/HyperAppDocumentsContract';
import { hyperAppMockScript } from '@shared/HyperAppCapabilities/HyperAppCapabilityIndex';
import { visualOrder } from './HyperAppDocumentPdf';
import { hyperAppPrintSanitize } from './HyperAppDocumentPrint';
import { hyperAppForgetOldPdfs, hyperAppRunDocumentJob } from './HyperAppDocuments';
import { decodeText, hyperAppDocumentJob, imageInfo, markdownHtml, parseDelimited, sanitizeDocumentHtml, type HyperAppDocumentJob } from './HyperAppDocumentWorker';

const dir = mkdtempSync(path.join(tmpdir(), 'hyper-documents-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const limits = { cellsIn: HYPER_APP_SHEET_CELLS_IN, cellsOut: HYPER_APP_SHEET_CELLS_OUT, chars: 8 * 1024 * 1024, text: HYPER_APP_DOCUMENT_TEXT, html: 8 * 1024 * 1024, pages: 2_000, side: 4_096 };
const heebo = (file: string) => new Uint8Array(readFileSync(createRequire(__filename).resolve('@expo-google-fonts/heebo/' + file)));
const fonts = { regular: heebo('400Regular/Heebo_400Regular.ttf'), bold: heebo('700Bold/Heebo_700Bold.ttf') };
let files = 0;
const file = (bytes: string | Uint8Array, name = 'in') => { const target = path.join(dir, `${++files}-${name}`); writeFileSync(target, bytes); return target; };
const output = () => path.join(dir, `${++files}-out`);
type Job = HyperAppDocumentJob extends infer J ? J extends unknown ? Omit<J, 'limits'> : never : never;
const run = async (job: Job) => hyperAppDocumentJob({ ...job, limits } as HyperAppDocumentJob);
async function ok<T>(job: Job): Promise<T> {
  const reply = await run(job);
  if (!reply.ok) throw new Error('job failed: ' + reply.error + ' ' + ((reply as { detail?: string }).detail ?? ''));
  return reply.value as T;
}
const error = async (job: Job) => { const reply = await run(job); return reply.ok ? 'ok' : reply.error; };
type Sheets = { sheets: { name: string; columns: string[]; rows: unknown[][]; rtl: boolean }[] };

/** A small valid PNG of one colour. */
function png(width: number, height: number) {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(data.length); head.write(type, 4, 'latin1');
    const tail = Buffer.alloc(4); tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])));
    return Buffer.concat([head, data, tail]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.concat(Array.from({ length: height }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x40)])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

describe('CSV and text', () => {
  it('splits quoted cells, embedded line breaks and every line ending', () => {
    expect(parseDelimited('a,"b,1","c ""q"""\r\n"x\ny",,z\rlast,', ',', 100)).toEqual([['a', 'b,1', 'c "q"'], ['x\ny', '', 'z'], ['last', '']]);
    expect(parseDelimited('', ',', 10)).toEqual([]);
    expect(() => parseDelimited('a,b,c', ',', 2)).toThrow('documentTooLarge');
    expect(() => parseDelimited('a,"b\nc,d\ne,f', ',', 100)).toThrow('unreadableDocument');
  });

  it('decodes UTF-8, UTF-16 and Windows-1255 Hebrew, and refuses binary data', () => {
    expect(decodeText(Buffer.from('\uFEFFשלום,a', 'utf8'))).toBe('שלום,a');
    expect(decodeText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('שם\tערך', 'utf16le')]))).toBe('שם\tערך');
    expect(decodeText(Buffer.from([0xf9, 0xec, 0xe5, 0xed]))).toBe('שלום');
    expect(() => decodeText(Buffer.from([0x50, 0x00, 0x01, 0x02, 0x03]))).toThrow('unreadableDocument');
  });

  it('reads a Hebrew CSV with its delimiter, numbers that keep every digit, and blank rows dropped', async () => {
    const input = file('\uFEFFשם;סכום;קוד;הערה\r\nדנה;1200.5;007;"שורה ""א"""\r\n;;;\r\nנועם;-3;12345678901234567890;=SUM(A1)\r\n');
    const { sheets: [sheet] } = await ok<Sheets>({ op: 'readSheet', input, name: 'תשלומים.csv' });
    expect(sheet).toEqual({ name: 'תשלומים', columns: ['שם', 'סכום', 'קוד', 'הערה'], rtl: true, rows: [['דנה', 1200.5, '007', 'שורה "א"'], ['נועם', -3, '12345678901234567890', '=SUM(A1)']] });
    const tsv = await ok<Sheets>({ op: 'readSheet', input: file('a,b\tc\n1,2\t3'), name: 'x.tsv' });
    expect(tsv.sheets[0]!.columns).toEqual(['a,b', 'c']);
    const sep = await ok<Sheets>({ op: 'readSheet', input: file('sep=|\nA|B\n1|2') });
    expect(sep.sheets[0]).toMatchObject({ columns: ['A', 'B'], rows: [[1, 2]] });
    for (const text of ['"Customer\nname";Amount\nDana;12\n', '\r\nCustomer;Amount\nDana;12\n']) {
      expect((await ok<Sheets>({ op: 'readSheet', input: file(text), name: 'x.csv' })).sheets[0]!.rows).toEqual([['Dana', 12]]);
    }
  });

  it('names missing and repeated columns and pads short rows', async () => {
    const { sheets: [sheet] } = await ok<Sheets>({ op: 'readSheet', input: file('Name,,Name\nA\nB,2,3,4') });
    expect(sheet!.columns).toEqual(['Name', 'Column 2', 'Name (2)', 'Column 4']);
    expect(sheet!.rows).toEqual([['A', null, null, null], ['B', 2, 3, 4]]);
  });

  it('counts the cells that padding short rows adds', async () => {
    const wide = Array.from({ length: 101 }, (_, c) => `C${c}`).join(',') + '\n' + Array.from({ length: 1_000 }, () => 'x').join('\n');
    expect(await error({ op: 'readSheet', input: file(wide), name: 'wide.csv' })).toBe('documentTooLarge');
  });
});

describe('Excel', () => {
  it('round-trips sheets with Hebrew, dates, formula-like text and characters Excel cannot store', async () => {
    const out = output();
    const made = await ok<{ type: string }>({ op: 'makeSheet', output: out, format: 'xlsx', sheets: [
      { name: 'לקוחות', columns: ['שם', 'סכום', 'תאריך', 'פעיל', 'הערה'], rows: [['דנה כהן', 1200.5, '2026-03-01', true, '=HYPERLINK("http://example.com")'], ['Noam', -2, '2026-03-01T09:30', false, 'bad\u0001char']] },
      { name: 'a/b:c*d?[x]', columns: ['A'], rows: [[1], [null]], rtl: false },
      { name: 'לקוחות', columns: [], rows: [['x', 'y']] },
    ] });
    expect(made.type).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const zip = await JSZip.loadAsync(readFileSync(out));
    const sheetXml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
    expect(sheetXml).not.toContain('<f>');
    expect(sheetXml).toContain('rightToLeft="1"');
    const { sheets } = await ok<Sheets>({ op: 'readSheet', input: out });
    expect(sheets.map(sheet => [sheet.name, sheet.rtl])).toEqual([['לקוחות', true], ['a b c d  x', false], ['לקוחות (2)', false]]);
    expect(sheets[0]!.columns).toEqual(['שם', 'סכום', 'תאריך', 'פעיל', 'הערה']);
    expect(sheets[0]!.rows).toEqual([['דנה כהן', 1200.5, '2026-03-01', true, '=HYPERLINK("http://example.com")'], ['Noam', -2, '2026-03-01T09:30', false, 'badchar']]);
    expect(sheets[1]!.rows).toEqual([[1]]);
  });

  it('reads cached formula results, rich text and links as plain values', async () => {
    const { default: ExcelJS } = await import('exceljs');
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('S');
    sheet.addRow(['Total', 'Link', 'Rich', 'Zero', 'False']);
    sheet.addRow([{ formula: 'SUM(1,2)', result: 3 }, { text: 'site', hyperlink: 'https://example.com' }, { richText: [{ text: 'a' }, { text: 'b' }] }, { formula: '1-1', result: 0 }, { formula: '1=2', result: false }]);
    const input = file(new Uint8Array(await workbook.xlsx.writeBuffer()));
    expect((await ok<Sheets>({ op: 'readSheet', input })).sheets[0]!.rows).toEqual([[3, 'site', 'ab', 0, false]]);
  });

  it('reads and writes a large sheet and refuses one over the limits', async () => {
    const rows = Array.from({ length: 9_000 }, (_, r) => Array.from({ length: 11 }, (_, c) => c === 0 ? `שורה ${r}` : r * 11 + c));
    const out = output();
    await ok({ op: 'makeSheet', output: out, format: 'xlsx', sheets: [{ name: 'Big', columns: Array.from({ length: 11 }, (_, c) => `C${c}`), rows }] });
    const { sheets } = await ok<Sheets>({ op: 'readSheet', input: out });
    expect(sheets[0]!.rows).toHaveLength(9_000);
    expect(sheets[0]!.rows[8_999]).toEqual(rows[8_999]);
    const over = output();
    await ok({ op: 'makeSheet', output: over, format: 'xlsx', sheets: [{ name: 'Over', columns: ['A', 'B'], rows: Array.from({ length: 50_001 }, (_, r) => [r, r]) }] });
    expect(await error({ op: 'readSheet', input: over })).toBe('documentTooLarge');
    expect(await error({ op: 'makeSheet', output: output(), format: 'xlsx', sheets: [{ name: 'X', columns: [], rows: Array.from({ length: 100_001 }, () => [1, 2]) }] })).toBe('documentTooLarge');
    expect(await error({ op: 'readSheet', input: file(Array.from({ length: 50_001 }, () => '1,2,3').join('\n')) })).toBe('documentTooLarge');
  });

  it('refuses a small file whose repeated text would make a huge reply', async () => {
    const { default: ExcelJS } = await import('exceljs');
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('S');
    const long = 'x'.repeat(9_000);
    for (let r = 0; r < 1_000; r++) sheet.addRow([long]);
    const bytes = new Uint8Array(await workbook.xlsx.writeBuffer());
    expect(bytes.length).toBeLessThan(200_000);
    expect(await error({ op: 'readSheet', input: file(bytes) })).toBe('documentTooLarge');
  });

  it('takes a sheet direction from its content before its name', async () => {
    const out = output();
    await ok({ op: 'makeSheet', output: out, format: 'xlsx', sheets: [{ name: 'Sheet1', columns: ['שם', 'סכום'], rows: [['דנה', 1]] }] });
    expect((await ok<Sheets>({ op: 'readSheet', input: out })).sheets[0]!.rtl).toBe(true);
  });

  it('refuses damaged, legacy and other kinds of files by their reason', async () => {
    expect(await error({ op: 'readSheet', input: file(Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.alloc(200, 7)])) })).toBe('unreadableDocument');
    const ole = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
    expect(await error({ op: 'readSheet', input: file(ole), name: 'old.xls' })).toBe('unsupportedType');
    expect(await error({ op: 'readSheet', input: file(ole), name: 'locked.xlsx' })).toBe('unreadableDocument');
    expect(await error({ op: 'readDocument', input: file(ole), name: 'old.doc' })).toBe('unsupportedType');
    expect(await error({ op: 'readSheet', input: file('%PDF-1.7\n') })).toBe('unsupportedType');
    expect(await error({ op: 'readSheet', input: file(Buffer.from([0, 1, 2, 3, 4, 5])) })).toBe('unreadableDocument');
    expect(await error({ op: 'readSheet', input: file('a,b\n1,2'), name: 'renamed.xlsx' })).toBe('unreadableDocument');
    expect(await error({ op: 'readSheet', input: file('a,b\n1,2'), name: 'renamed.xls' })).toBe('unsupportedType');
    expect(await error({ op: 'readDocument', input: file(''), name: 'empty.docx' })).toBe('unreadableDocument');
    expect(await error({ op: 'readDocument', input: file('text'), name: 'renamed.doc' })).toBe('unsupportedType');
    const docx = output();
    await ok({ op: 'makeDocument', output: docx, blocks: [{ text: 'hi' }] });
    expect(await error({ op: 'readSheet', input: docx })).toBe('unsupportedType');
  });

  it('writes a CSV of the first sheet with a byte order mark and quoting', async () => {
    const out = output();
    expect(await ok({ op: 'makeSheet', output: out, format: 'csv', sheets: [
      { name: 'A', columns: ['שם', 'note;x'], rows: [['דנה', 'a,"b"'], [' x', true], [3.5, 'a\tb'], [-3, '=1+1'], ['-4', '@x']] }, { name: 'B', columns: ['ignored'], rows: [] },
    ] })).toEqual({ type: 'text/csv' });
    expect(readFileSync(out, 'utf8')).toBe('\uFEFFשם,"note;x"\r\nדנה,"a,""b"""\r\n" x",TRUE\r\n3.5,"a\tb"\r\n-3,\'=1+1\r\n-4,\'@x\r\n');
    const { sheets } = await ok<Sheets>({ op: 'readSheet', input: out, name: 'x.csv' });
    expect(sheets[0]!.columns).toEqual(['שם', 'note;x']);
    expect(sheets[0]!.rows).toEqual([['דנה', 'a,"b"'], [' x', 'TRUE'], [3.5, 'a\tb'], [-3, "'=1+1"], [-4, "'@x"]]);
  });
});

describe('Word and text documents', () => {
  it('round-trips headings, Hebrew paragraphs, lists, tables and images', async () => {
    const out = output();
    const image = file(png(40, 20), 'image.png');
    await ok({ op: 'makeDocument', output: out, title: 'מכתב', blocks: [
      { heading: 'דוח רבעוני', level: 1 },
      { text: 'שלום לכולם, הסכום הוא 1,200 ש"ח.\nשורה שנייה', bold: true, align: 'end' },
      { text: 'English paragraph', italic: true, align: 'center' },
      { list: ['ראשון', 'שני'], numbered: true },
      { list: ['one', 'two'] },
      { table: [['שם', 'סכום'], ['דנה', 1200], ['Noam', null]] },
      { image: { path: image, size: 0 }, width: 20, alt: 'logo' },
      { pageBreak: true },
      { text: 'end\u0002' },
    ] });
    const zip = await JSZip.loadAsync(readFileSync(out));
    const xml = await zip.file('word/document.xml')!.async('string');
    expect(xml).toContain('<w:bidi/>');
    expect(xml).toContain('<w:rtl/>');
    expect(xml).toContain('<w:bidiVisual/>');
    expect(xml).toContain('<w:jc w:val="end"/>');
    const read = await ok<{ text: string; html: string; truncated: boolean }>({ op: 'readDocument', input: out });
    expect(read.truncated).toBe(false);
    expect(read.text).toContain('דוח רבעוני');
    expect(read.text).toContain('שלום לכולם, הסכום הוא 1,200 ש"ח.');
    expect(read.text).toContain('שם\tסכום');
    expect(read.text).toContain('end');
    expect(read.html).toMatch(/<h1 dir="rtl">דוח רבעוני<\/h1>/);
    expect(read.html).toContain('<ol dir="rtl"><li dir="rtl">');
    expect(read.html).toContain('<table dir="rtl">');
    expect(read.html).toMatch(/<img src="data:image\/png;base64,[A-Za-z0-9+/=]+" alt="logo">/);
  });

  it('reads the size of a JPEG with fill bytes before a marker', () => {
    const { createCanvas } = createRequire(findPackageJSON('pdfjs-dist', __filename)!)('@napi-rs/canvas') as { createCanvas: (w: number, h: number) => { toBuffer: (type: string) => Buffer } };
    const jpeg = createCanvas(6, 4).toBuffer('image/jpeg');
    expect(imageInfo(Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff]), jpeg.subarray(2)]))).toEqual({ type: 'jpg', width: 6, height: 4 });
  });

  it('refuses images that are not .png, .jpg or .gif', async () => {
    expect(await error({ op: 'makeDocument', output: output(), blocks: [{ image: { path: file('<svg/>'), size: 6 } }] })).toBe('unsupportedType');
    const emptyGif = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([10, 0, 10, 0, 0, 0, 0, 0x3b])]);
    expect(await error({ op: 'makeDocument', output: output(), blocks: [{ image: { path: file(emptyGif), size: 0 } }] })).toBe('unreadableDocument');
  });

  it('never reads a file of this computer that a document links to', async () => {
    const secret = file(png(3, 3), 'secret.png');
    const out = output();
    await ok({ op: 'makeDocument', output: out, blocks: [{ image: { path: file(png(4, 4)), size: 0 } }] });
    const zip = await JSZip.loadAsync(readFileSync(out));
    const rels = await zip.file('word/_rels/document.xml.rels')!.async('string');
    const linked = rels.replace(/(<Relationship [^>]*Type="[^"]*\/image"[^>]*?)Target="[^"]*"/, `$1Target="file:///${secret.replaceAll('\\', '/')}" TargetMode="External"`);
    expect(linked).not.toBe(rels);
    zip.file('word/_rels/document.xml.rels', linked);
    let xml = await zip.file('word/document.xml')!.async('string');
    xml = xml.replace(/r:embed=/g, 'r:link=');
    zip.file('word/document.xml', xml);
    const crafted = file(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    const reply = await run({ op: 'readDocument', input: crafted });
    const html = reply.ok ? (reply.value as { html: string }).html : '';
    expect(html).not.toContain(readFileSync(secret).toString('base64').slice(0, 40));
  });

  it('keeps only safe document HTML: no scripts, frames, links, remote images or handlers', async () => {
    const { html, text } = await sanitizeDocumentHtml('<meta http-equiv="refresh" content="0;url=http://x"><h2 onclick="x()">T</h2><script>alert(1)</script>'
      + '<p>a <a href="javascript:alert(1)">link</a> <img src="http://127.0.0.1/x.png"><img src="data:image/png;base64,AAAA" onerror="x()"></p>'
      + '<iframe src="http://x"></iframe><style>*{}</style><table><tr><td colspan="2" style="x">c</td><td rowspan="99999">d</td></tr></table><form><input></form><custom>kept</custom>', { text: 1000, html: 100_000 });
    expect(html).toBe('<h2 dir="ltr">T</h2><p dir="ltr">a link <img src="data:image/png;base64,AAAA" alt=""></p>'
      + '<table dir="ltr"><tbody><tr><td colspan="2" dir="ltr">c</td><td dir="ltr">d</td></tr></tbody></table>kept');
    expect(text).toBe('T\n\na link\n\nc\td\n\nkept');
    const long = await sanitizeDocumentHtml('<p>' + 'a'.repeat(500) + '</p>', { text: 1000, html: 100 });
    expect(long.truncated).toBe(true);
    expect(long.html.length).toBeLessThan(130);
    const quotes = await sanitizeDocumentHtml('<p>' + '"'.repeat(80) + '</p>', { text: 1000, html: 100 });
    expect(quotes.truncated).toBe(true);
    expect(quotes.html).toMatch(/^<p[^>]*>(&quot;)+<\/p>$/);
    expect(quotes.html.length).toBeLessThan(130);
    const cut = await sanitizeDocumentHtml('<p>' + 'x'.repeat(50) + '</p>', { text: 10, html: 1000 });
    expect(cut).toMatchObject({ text: 'xxxxxxxxxx', truncated: true });
  });

  it('reads text and Markdown files', async () => {
    const txt = await ok<{ text: string; html: string }>({ op: 'readDocument', input: file('שלום\nעולם\n\n<b>x</b>'), name: 'a.txt' });
    expect(txt).toMatchObject({ text: 'שלום\nעולם\n\n<b>x</b>', html: '<p dir="rtl">שלום<br>עולם</p><p dir="ltr">&lt;b&gt;x&lt;/b&gt;</p>' });
    const windows = await ok<{ html: string }>({ op: 'readDocument', input: file('a\r\nb\r\n\r\nc'), name: 'w.txt' });
    expect(windows.html).toBe('<p dir="ltr">a<br>b</p><p dir="ltr">c</p>');
    expect(markdownHtml('# Title\n- a\n- **b**\n\n1. one\n> q\ntext *it*')).toBe('<h1>Title</h1><ul><li>a</li><li><strong>b</strong></li></ul><ol><li>one</li></ol><blockquote>q</blockquote><p>text <em>it</em></p>');
    expect(await error({ op: 'readDocument', input: file('%PDF-1.4') })).toBe('unsupportedType');
    const xlsx = output();
    await ok({ op: 'makeSheet', output: xlsx, format: 'xlsx', sheets: [{ name: 'S', columns: ['a'], rows: [] }] });
    expect(await error({ op: 'readDocument', input: xlsx })).toBe('unsupportedType');
  });
});

describe('worker thread', () => {
  it('runs a job in its own thread and stops it on cancel', async () => {
    const input = file('a,b\n1,2');
    await expect(hyperAppRunDocumentJob({ op: 'readSheet', input }, new AbortController().signal)).resolves.toEqual({ sheets: [{ name: 'Sheet1', columns: ['a', 'b'], rows: [[1, 2]], rtl: false }] });
    const controller = new AbortController();
    const running = hyperAppRunDocumentJob({ op: 'readSheet', input }, controller.signal);
    controller.abort(new Error('stop'));
    await expect(running).rejects.toThrow('stop');
    await expect(hyperAppRunDocumentJob({ op: 'readSheet', input: file('%PDF-') }, new AbortController().signal)).rejects.toMatchObject({ code: 'unsupportedType' });
  });
});

/** A two-page form: a text field, a checkbox, a dropdown with a Hebrew choice and a radio group. */
async function formPdf() {
  const { PDFDocument, StandardFonts } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const first = doc.addPage([595, 842]);
  first.drawText('Application form', { x: 50, y: 780, size: 20, font });
  const form = doc.getForm();
  form.createTextField('Full name').addToPage(first, { x: 50, y: 700, width: 300, height: 24 });
  form.createCheckBox('Agree').addToPage(first, { x: 50, y: 660, width: 16, height: 16 });
  const plan = form.createDropdown('Plan');
  plan.addOptions(['Basic', 'Pro', 'בסיסי']);
  plan.addToPage(first, { x: 50, y: 620, width: 200, height: 24 });
  const size = form.createRadioGroup('Size');
  size.addOptionToPage('S', first, { x: 50, y: 580, width: 14, height: 14 });
  size.addOptionToPage('L', first, { x: 80, y: 580, width: 14, height: 14 });
  doc.addPage([842, 595]).drawText('Second page', { x: 50, y: 500, size: 14, font });
  return file(await doc.save(), 'form.pdf');
}
/** The text each text-showing operator of a page draws, glyph by glyph from left to right (fields' looks included). */
async function drawn(path: string, page = 0) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(readFileSync(path)), useSystemFonts: false, useWorkerFetch: false });
  try {
    const list = await (await (await task.promise).getPage(page + 1)).getOperatorList({ annotationMode: pdfjs.AnnotationMode.ENABLE });
    return list.fnArray.flatMap((fn, at) => fn === pdfjs.OPS.showText
      ? [(list.argsArray[at][0] as ({ unicode?: string } | number)[]).map(glyph => typeof glyph === 'object' && glyph ? glyph.unicode ?? '' : '').join('')] : []);
  } finally { await task.destroy(); }
}
/** Where a text starts and which way it runs on the page as shown (y downwards), read back by PDF.js. */
async function shownText(path: string, page: number, value: string) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(readFileSync(path)), useSystemFonts: false, useWorkerFetch: false });
  try {
    const shown = await (await task.promise).getPage(page + 1);
    const item = (await shown.getTextContent()).items.find(entry => 'str' in entry && entry.str.includes(value)) as { transform: number[] } | undefined;
    if (!item) return null;
    const [a, b, , , x, y] = pdfjs.Util.transform(shown.getViewport({ scale: 1 }).transform, item.transform);
    return { x, y, a, b };
  } finally { await task.destroy(); }
}
/** A form with a dropdown whose choices have stored values and shown labels, a multi-choice list and a multiline field. */
async function choicesPdf() {
  const { PDFDocument, PDFHexString, PDFName } = await import('pdf-lib');
  const { default: fontkit } = await import('@pdf-lib/fontkit');
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(fonts.regular);
  const page = doc.addPage([595, 842]);
  const form = doc.getForm();
  const country = form.createDropdown('Country');
  country.addOptions(['x']);
  country.addToPage(page, { x: 50, y: 700, width: 200, height: 24 });
  country.acroField.setOptions([{ value: PDFHexString.fromText('IL'), display: PDFHexString.fromText('Israel') }, { value: PDFHexString.fromText('US'), display: PDFHexString.fromText('United States') }]);
  country.acroField.dict.set(PDFName.of('V'), PDFHexString.fromText('IL'));
  const list = form.createOptionList('Toppings');
  list.addOptions(['One', 'Two', 'Three', 'בסיסי']);
  list.addToPage(page, { x: 50, y: 560, width: 200, height: 100, font });
  list.enableMultiselect();
  list.select(['One', 'Three']);
  const notes = form.createTextField('Notes');
  notes.enableMultiline();
  notes.addToPage(page, { x: 300, y: 560, width: 90, height: 120 });
  notes.setFontSize(14);
  return file(await doc.save({ updateFieldAppearances: false }), 'choices.pdf');
}
type Opened = { pages: { width: number; height: number; text: string }[]; fields: { name: string; type: string; value: unknown; options?: string[]; page: number | null }[]; truncated: boolean };

describe('PDF', () => {
  it('opens a PDF: page sizes, text and form fields', async () => {
    const opened = await ok<Opened>({ op: 'openPdf', input: await formPdf() });
    expect(opened.pages.map(page => [page.width, page.height])).toEqual([[595, 842], [842, 595]]);
    expect(opened.pages[0]!.text).toContain('Application form');
    expect(opened.fields).toEqual([
      { name: 'Full name', type: 'text', value: '', readOnly: false, page: 0 },
      { name: 'Agree', type: 'checkbox', value: false, readOnly: false, page: 0 },
      { name: 'Plan', type: 'dropdown', value: null, options: ['Basic', 'Pro', 'בסיסי'], readOnly: false, page: 0 },
      { name: 'Size', type: 'radio', value: null, options: ['S', 'L'], readOnly: false, page: 0 },
    ]);
  });

  it('fills fields with Hebrew, keeps the typed value and draws it right to left', async () => {
    const out = output();
    await ok({ op: 'editPdf', sources: [await formPdf()], values: { 'Full name': 'דנה כהן (מנהלת)', Agree: true, Plan: 'בסיסי', Size: 'L' }, output: out, fonts });
    const opened = await ok<Opened>({ op: 'openPdf', input: out });
    expect(Object.fromEntries(opened.fields.map(field => [field.name, field.value]))).toEqual({ 'Full name': 'דנה כהן (מנהלת)', Agree: true, Plan: 'בסיסי', Size: 'L' });
    const { PDFDocument } = await import('pdf-lib');
    const doc = await PDFDocument.load(readFileSync(out));
    // The look of the field holds the letters in display order (the last letter first) with the bracket mirrored.
    const widget = doc.getForm().getTextField('Full name').acroField.getWidgets()[0]!;
    expect(widget.getNormalAppearance()).toBeDefined();
    expect(doc.getForm().getTextField('Full name').getAlignment()).toBe(2);
    // Drawn as it reads: the last word first (glyphs are never turned around again by the font's own layout).
    expect(await drawn(out)).toEqual(expect.arrayContaining(['(תלהנמ) ןהכ הנד', 'יסיסב']));
  });

  it('puts Hebrew in display order: words reversed, numbers and Latin kept, brackets mirrored', async () => {
    const display = await visualOrder();
    expect(display('שלום עולם, 2026')).toBe('2026 ,םלוע םולש');
    expect(display('דנה (מנהלת)')).toBe('(תלהנמ) הנד');
    expect(display('הזמנה ABC-12 נשלחה')).toBe('החלשנ ABC-12 הנמזה');
    expect(display('Hello (x)')).toBe('Hello (x)');
    expect(display('שָׁלוֹם')).toBe('ם' + 'וֹ' + 'ל' + 'שָׁ');
  });

  it('gives choices by their shown label and every choice of a list, and fills them by label', async () => {
    const source = await choicesPdf();
    const opened = await ok<Opened>({ op: 'openPdf', input: source });
    expect(opened.fields.find(field => field.name === 'Country')).toMatchObject({ value: 'Israel', options: ['Israel', 'United States'] });
    expect(opened.fields.find(field => field.name === 'Toppings')).toMatchObject({ type: 'list', value: ['One', 'Three'] });
    const out = output();
    await ok({ op: 'editPdf', sources: [source], values: { Country: 'United States', Toppings: ['Two', 'בסיסי'] }, output: out, fonts });
    const back = await ok<Opened>({ op: 'openPdf', input: out });
    expect(Object.fromEntries(back.fields.map(field => [field.name, field.value]))).toMatchObject({ Country: 'United States', Toppings: ['Two', 'בסיסי'] });
    expect(await drawn(out)).toEqual(expect.arrayContaining(['יסיסב', 'United States']));
    // The stored choice stays the option's export value, so other readers match it.
    const { PDFDocument, PDFName } = await import('pdf-lib');
    const stored = (await PDFDocument.load(readFileSync(out))).getForm().getDropdown('Country').acroField.dict.get(PDFName.of('V')) as unknown as { decodeText(): string };
    expect(stored.decodeText()).toBe('US');
  });

  it('wraps Hebrew in a multiline field in typing order, each line drawn as it reads', async () => {
    const out = output();
    await ok({ op: 'editPdf', sources: [await choicesPdf()], values: { Notes: 'שלום עולם יפה מאוד היום' }, output: out, fonts });
    const lines = (await drawn(out)).filter(line => /[\u0590-\u05ff]/.test(line) && line !== 'יסיסב');
    expect(lines.length).toBeGreaterThan(1);
    expect([...lines[0]!].reverse().join('')).toMatch(/^שלום/);
    expect([...lines.at(-1)!].reverse().join('')).toMatch(/היום$/);
  });

  it('keeps a filled value that has no look yet when pages are picked', async () => {
    const { PDFDocument, PDFName } = await import('pdf-lib');
    const doc = await PDFDocument.create();
    const page = doc.addPage([595, 842]);
    const name = doc.getForm().createTextField('Full name');
    name.addToPage(page, { x: 50, y: 700, width: 300, height: 24 });
    name.setText('Kept value');
    name.acroField.getWidgets()[0]!.dict.delete(PDFName.of('AP'));
    const out = output();
    await ok({ op: 'editPdf', sources: [file(await doc.save({ updateFieldAppearances: false }), 'bare.pdf')], pages: [{ source: 0, page: 0 }], output: out, fonts });
    const opened = await ok<Opened>({ op: 'openPdf', input: out });
    expect(opened.pages[0]!.text).toContain('Kept value');
    expect(opened.fields).toEqual([]);
  });

  it('flattens what a field holds: a form that asks to be drawn, a choice by its label, an unsigned signature box', async () => {
    const { PDFDocument, PDFName, PDFHexString, PDFBool } = await import('pdf-lib');
    const doc = await PDFDocument.load(readFileSync(await choicesPdf()));
    const form = doc.getForm();
    // A value typed in a reader that leaves drawing it to the next reader.
    const name = form.createTextField('Full name');
    name.addToPage(doc.getPage(0), { x: 50, y: 400, width: 300, height: 24 });
    name.acroField.dict.set(PDFName.of('V'), PDFHexString.fromText('Updated value'));
    form.acroForm.dict.set(PDFName.of('NeedAppearances'), PDFBool.True);
    form.getDropdown('Country').acroField.getWidgets()[0]!.dict.delete(PDFName.of('AP'));
    const sign = doc.context.register(doc.context.obj({ FT: 'Sig', T: PDFHexString.fromText('Sign here'), Type: 'Annot', Subtype: 'Widget', Rect: [50, 50, 200, 100], P: doc.getPage(0).ref }));
    doc.getPage(0).node.addAnnot(sign);
    form.acroForm.addField(sign);
    const out = output();
    await ok({ op: 'editPdf', sources: [file(await doc.save({ updateFieldAppearances: false }), 'asks.pdf')], pages: [{ source: 0, page: 0 }], output: out, fonts });
    const opened = await ok<Opened>({ op: 'openPdf', input: out });
    expect(opened.pages[0]!.text).toContain('Updated value');
    expect(opened.pages[0]!.text).toContain('Israel');
    expect(opened.fields).toEqual([]);
  });

  it('flattens hidden and password fields without showing them, and a cleared field without its old text', async () => {
    const { PDFDocument, PDFName, PDFBool, AnnotationFlags, AcroTextFlags } = await import('pdf-lib');
    const doc = await PDFDocument.create();
    const page = doc.addPage([595, 842]);
    const form = doc.getForm();
    const secret = form.createTextField('Secret');
    secret.addToPage(page, { x: 50, y: 700, width: 300, height: 24 });
    secret.setText('Hidden note');
    secret.acroField.getWidgets()[0]!.setFlagTo(AnnotationFlags.Hidden, true);
    const password = form.createTextField('Password');
    password.addToPage(page, { x: 50, y: 650, width: 300, height: 24 });
    password.enablePassword();
    password.setText('hunter2');
    const old = form.createTextField('Old');
    old.addToPage(page, { x: 50, y: 600, width: 300, height: 24 });
    old.setText('Stale name');
    // Rich text cannot be drawn again: its old look must go rather than stay.
    const rich = form.createTextField('Rich');
    rich.addToPage(page, { x: 50, y: 550, width: 300, height: 24 });
    rich.setText('Old secret');
    form.updateFieldAppearances();
    old.acroField.dict.delete(PDFName.of('V'));
    rich.acroField.dict.delete(PDFName.of('V'));
    rich.acroField.setFlagTo(AcroTextFlags.RichText, true);
    form.acroForm.dict.set(PDFName.of('NeedAppearances'), doc.context.register(PDFBool.True));
    const out = output();
    await ok({ op: 'editPdf', sources: [file(await doc.save({ updateFieldAppearances: false }), 'private.pdf')], pages: [{ source: 0, page: 0 }, { source: 0, page: 0 }], output: out, fonts });
    const opened = await ok<Opened>({ op: 'openPdf', input: out });
    expect(opened.pages).toHaveLength(2);
    for (const value of ['Hidden note', 'hunter2', 'Stale name', 'Old secret']) expect(opened.pages[0]!.text).not.toContain(value);
    expect(opened.pages[0]!.text).toContain('*******');
  });

  it('draws a password field as stars even when its stored look shows the text', async () => {
    const { PDFDocument } = await import('pdf-lib');
    const doc = await PDFDocument.create();
    const password = doc.getForm().createTextField('Password');
    password.addToPage(doc.addPage([595, 842]), { x: 50, y: 650, width: 300, height: 24 });
    password.setText('hunter2');
    doc.getForm().updateFieldAppearances();
    password.enablePassword();
    const out = output();
    await ok({ op: 'editPdf', sources: [file(await doc.save({ updateFieldAppearances: false }), 'plain.pdf')], flatten: true, output: out, fonts });
    const text = (await ok<Opened>({ op: 'openPdf', input: out })).pages[0]!.text;
    expect(text).not.toContain('hunter2');
    expect(text).toContain('*******');
  });

  it('flattens a field on a layer that is off, or in an empty box, without showing it', async () => {
    const { PDFDocument, PDFName, PDFHexString } = await import('pdf-lib');
    const doc = await PDFDocument.create();
    const page = doc.addPage([595, 842]);
    const form = doc.getForm();
    const field = (name: string, y: number) => { const made = form.createTextField(name); made.addToPage(page, { x: 50, y, width: 300, height: 24 }); made.setText(name + ' text'); return made.acroField.getWidgets()[0]!; };
    const off = field('Layer off', 700), on = field('Layer on', 650), empty = field('Empty box', 600);
    form.updateFieldAppearances();
    const layer = (name: string) => doc.context.register(doc.context.obj({ Type: 'OCG', Name: PDFHexString.fromText(name) }));
    const hiddenLayer = layer('Private'), shownLayer = layer('Public');
    doc.catalog.set(PDFName.of('OCProperties'), doc.context.obj({ OCGs: [hiddenLayer, shownLayer], D: { OFF: [hiddenLayer] } }));
    off.dict.set(PDFName.of('OC'), hiddenLayer);
    on.dict.set(PDFName.of('OC'), shownLayer);
    empty.dict.set(PDFName.of('Rect'), doc.context.obj([50, 600, 50, 600]));
    const out = output();
    await ok({ op: 'editPdf', sources: [file(await doc.save({ updateFieldAppearances: false }), 'layers.pdf')], flatten: true, output: out, fonts });
    const text = (await ok<Opened>({ op: 'openPdf', input: out })).pages[0]!.text;
    expect(text).not.toContain('Layer off text');
    expect(text).not.toContain('Empty box text');
    expect(text).toContain('Layer on text');
  });

  it('fills a hidden field without drawing on a field that shared its look', async () => {
    const { PDFDocument, PDFName, AnnotationFlags } = await import('pdf-lib');
    const doc = await PDFDocument.create();
    const page = doc.addPage([595, 842]);
    const form = doc.getForm();
    const hidden = form.createTextField('Hidden'), shown = form.createTextField('Shown');
    hidden.addToPage(page, { x: 50, y: 700, width: 300, height: 24 });
    shown.addToPage(page, { x: 50, y: 650, width: 300, height: 24 });
    form.updateFieldAppearances();
    const [secret, visible] = [hidden, shown].map(made => made.acroField.getWidgets()[0]!);
    secret!.setFlagTo(AnnotationFlags.Hidden, true);
    const looks = doc.context.register(visible!.dict.lookup(PDFName.of('AP'))!);
    for (const widget of [secret!, visible!]) widget.dict.set(PDFName.of('AP'), looks);
    const out = output();
    await ok({ op: 'editPdf', sources: [file(await doc.save({ updateFieldAppearances: false }), 'shared-look.pdf')], values: { Hidden: 'SECRET' }, output: out, fonts });
    expect(await drawn(out)).not.toContain('SECRET');
  });

  it('writes an overlay only on its page when pages share their drawing', async () => {
    const { PDFDocument, PDFName } = await import('pdf-lib');
    const doc = await PDFDocument.create();
    const pages = [doc.addPage([595, 842]), doc.addPage([595, 842])];
    const contents = doc.context.register(doc.context.obj([doc.context.register(doc.context.stream('q Q'))]));
    const resources = doc.context.register(doc.context.obj({}));
    for (const page of pages) { page.node.set(PDFName.of('Contents'), contents); page.node.set(PDFName.of('Resources'), resources); }
    const source = file(await doc.save(), 'shared-drawing.pdf');
    for (const picked of [undefined, [{ source: 0, page: 0 }, { source: 0, page: 1 }]]) {
      const out = output();
      await ok({ op: 'editPdf', sources: [source], pages: picked, overlays: [{ page: 0, x: 50, y: 50, text: 'ONLY ON FIRST' }], output: out, fonts });
      expect((await ok<Opened>({ op: 'openPdf', input: out })).pages.map(page => page.text.includes('ONLY ON FIRST'))).toEqual([true, false]);
    }
  });

  it('copies the fonts and pictures pages share once when pages are reordered', async () => {
    const { PDFDocument } = await import('pdf-lib');
    const { default: fontkit } = await import('@pdf-lib/fontkit');
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    const font = await doc.embedFont(fonts.regular);
    for (let i = 0; i < 60; i++) doc.addPage([595, 842]).drawText('Page ' + i, { x: 50, y: 700, size: 20, font });
    const source = file(await doc.save(), 'many.pdf'), out = output();
    await ok({ op: 'editPdf', sources: [source], pages: Array.from({ length: 60 }, (_, i) => ({ source: 0, page: 59 - i })), output: out, fonts });
    expect(readFileSync(out).length).toBeLessThan(readFileSync(source).length * 2);
    expect((await ok<Opened>({ op: 'openPdf', input: out })).pages[0]!.text).toContain('Page 59');
  });

  it('writes on a turned page where the page shows it, reading upright', async () => {
    const out = output();
    const picture = file(png(20, 10), 'mark.png');
    await ok({ op: 'editPdf', sources: [await formPdf()], pages: [{ source: 0, page: 0, rotate: 90 }, { source: 0, page: 1, rotate: 270 }], output: out, fonts, overlays: [
      { page: 0, x: 600, y: 40, text: 'Turned', size: 20 },
      { page: 1, x: 300, y: 700, text: 'Back', size: 20 },
      { page: 0, x: 700, y: 400, image: { path: picture }, width: 40 },
    ] });
    const opened = await ok<Opened>({ op: 'openPdf', input: out });
    expect(opened.pages.map(page => [page.width, page.height])).toEqual([[842, 595], [595, 842]]);
    for (const [page, value, x, top] of [[0, 'Turned', 600, 40], [1, 'Back', 300, 700]] as const) {
      const at = await shownText(out, page, value);
      expect(at).not.toBeNull();
      expect(at!.x).toBeCloseTo(x, 0);
      expect(at!.y).toBeGreaterThan(top);
      expect(at!.y).toBeLessThan(top + 25);
      expect(at!.a).toBeGreaterThan(0);
      expect(Math.abs(at!.b)).toBeLessThan(0.01);
    }
  });

  it('keeps the newest opened PDFs of a session', async () => {
    const session = path.join(dir, 'session-' + ++files);
    mkdirSync(session);
    for (const [index, name] of ['pdf-a', 'pdf-b', 'pdf-c', 'document-x'].entries()) {
      writeFileSync(path.join(session, name), 'x');
      utimesSync(path.join(session, name), 1_000 + index, 1_000 + index);
    }
    await hyperAppForgetOldPdfs(session, 2);
    expect(['pdf-a', 'pdf-b', 'pdf-c', 'document-x'].map(name => existsSync(path.join(session, name)))).toEqual([false, true, true, true]);
  });

  it('refuses unknown fields and values a field cannot take', async () => {
    const source = await formPdf();
    expect(await error({ op: 'editPdf', sources: [source], values: { Nope: 'x' }, output: output(), fonts })).toBe('unknownField');
    expect(await error({ op: 'editPdf', sources: [source], values: { Plan: 'Gold' }, output: output(), fonts })).toBe('badValue');
    expect(await error({ op: 'editPdf', sources: [source], values: { Size: 'XL' }, output: output(), fonts })).toBe('badValue');
  });

  it('merges, picks, turns and writes Hebrew and pictures on pages', async () => {
    const a = await formPdf(), b = await formPdf(), out = output();
    const picture = file(png(20, 10), 'stamp.png');
    await ok({ op: 'editPdf', sources: [a, b], pages: [{ source: 1, page: 1, rotate: 90 }, { source: 0, page: 0 }], output: out, fonts, overlays: [
      { page: 1, x: 50, y: 40, text: 'שלום עולם, 2026', size: 18, bold: true, color: '#cc0000' },
      { page: 1, x: 300, y: 120, width: 200, text: 'מאושר לתשלום', align: 'start' },
      { page: 1, x: 400, y: 200, image: { path: picture }, width: 80 },
    ] });
    const opened = await ok<Opened>({ op: 'openPdf', input: out });
    expect(opened.pages).toHaveLength(2);
    expect(opened.pages[0]!.width).toBe(595);
    expect(opened.pages[1]!.text).toContain('Application form');
    // PDF text has no reading order of its own, so a reader may give Hebrew words either way round.
    const word = (text: string, value: string) => text.includes(value) || text.includes([...value].reverse().join(''));
    for (const value of ['שלום', 'עולם', 'מאושר', 'לתשלום']) expect(word(opened.pages[1]!.text, value)).toBe(true);
    expect(opened.fields).toEqual([]);
    expect(await drawn(out, 1)).toEqual(expect.arrayContaining(['2026 ,םלוע םולש', 'םולשתל רשואמ']));
  });

  it('renders a page as a PNG, at most 4096 px on its longest side', async () => {
    const source = await formPdf(), out = output();
    expect(await ok({ op: 'renderPage', input: source, page: 1, scale: 2, output: out })).toEqual({ type: 'image/png', width: 1684, height: 1190 });
    const bytes = readFileSync(out);
    expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect(bytes.readUInt32BE(16)).toBe(1684);
    expect(await ok({ op: 'renderPage', input: source, page: 0, scale: 8, output: output() })).toMatchObject({ height: 4096 });
    expect(await error({ op: 'renderPage', input: source, page: 2, scale: 1, output: output() })).toBe('badRequest');
  });

  it('refuses what is not a PDF', async () => {
    expect(await error({ op: 'openPdf', input: file('%PDF-1.7\nbroken') })).toBe('unreadableDocument');
    expect(await error({ op: 'openPdf', input: file(Buffer.from('PK\u0003\u0004rest')) })).toBe('unsupportedType');
    expect(await error({ op: 'editPdf', sources: [file('not a pdf')], output: output(), fonts })).toBe('unreadableDocument');
  });

  it('prints only what cannot load, run or navigate', async () => {
    const html = await hyperAppPrintSanitize('<!doctype html><html><head><meta http-equiv="refresh" content="0;url=http://127.0.0.1:1/x"><meta charset="utf-8">'
      + '<link rel="stylesheet" href="http://x/a.css"><base href="http://x/"><script>alert(1)</script><style>p{color:red}</style></head>'
      + '<body onload="x()"><p dir="rtl">שלום</p><img src="http://127.0.0.1:1/a.png"><img src="data:image/png;base64,AAAA" srcset="http://x 2x">'
      + '<a href="javascript:alert(1)">j</a><a href="https://example.com">w</a><iframe src="http://x"></iframe><object data="http://x"></object>'
      + '<form action="http://x"><p>in form</p><input value="v"></form><svg><use href="#icon"></use><image href="http://x/i.png"></image></svg>'
      + '<video src="http://x/v.mp4"></video><div style="color:blue">kept</div></body></html>');
    expect(html).not.toMatch(/refresh|http:\/\/|<script|<iframe|<object|<link|<base|<input|<video|onload|javascript:|srcset/);
    expect(html).toContain('<meta charset="utf-8">');
    expect(html).toContain('<p dir="rtl">שלום</p>');
    expect(html).toContain('<img src="data:image/png;base64,AAAA">');
    expect(html).toContain('<a href="https://example.com">w</a>');
    expect(html).toContain('<p>in form</p>');
    expect(html).toContain('<use href="#icon"></use>');
    expect(html).toContain('<style>p{color:red}</style>');
    expect(html).toContain('<div style="color:blue">kept</div>');
  });
});

describe('checker mocks', () => {
  it('answer with the real shapes, Blobs included', async () => {
    const mock = new Function(hyperAppMockScript() + ';return hyperMock;')() as (method: string, args: unknown) => unknown;
    const sample = mock('documents.readSheet', {}) as Sheets;
    expect(sample.sheets[0]!.rows.every(row => row.length === sample.sheets[0]!.columns.length)).toBe(true);
    // Real headers are not valid table field names, so rehearsal catches an app that stores sheet rows unmapped.
    const field = /^[\p{L}_$][\p{L}\p{N}_$]{0,39}$/u;
    expect(sample.sheets[0]!.columns.filter(column => !field.test(column))).toEqual(['Full name', 'Amount (USD)', 'Column 5']);
    const csv = mock('documents.makeSheet', { format: 'csv', sheets: [{ name: 'S', columns: ['a', 'b'], rows: [['x,y', 1]] }] }) as { data: Blob };
    expect(Buffer.from(await csv.data.arrayBuffer()).toString('utf8')).toBe('\uFEFFa,b\r\n"x,y",1\r\n');
    expect((mock('documents.makeSheet', { format: 'xlsx', sheets: [] }) as { data: Blob }).data.type).toContain('spreadsheetml');
    expect(mock('documents.readDocument', {})).toMatchObject({ truncated: false });
    expect((mock('documents.makeDocument', { blocks: [] }) as { data: Blob }).data.type).toContain('wordprocessingml');
  });

  it('read an attached sheet the rehearsal parsed beforehand, matched by name and size, and its refusal too', async () => {
    const costs = { name: 'Costs', columns: ['Vendor', 'סכום'], rows: [['Acme', 12]], rtl: true };
    const seed = { documents: { sheets: [
      { name: 'costs.xlsx', size: 5, sheets: [costs] },
      { name: 'broken.xlsx', size: 3, error: 'unreadableDocument' },
    ] } };
    const mock = new Function(hyperAppMockScript(seed) + ';return hyperMock;')() as (method: string, args: unknown) => unknown;
    expect(mock('documents.readSheet', { data: new Blob(['12345']), name: 'costs.xlsx' })).toEqual({ sheets: [costs] });
    // A File the app got from a file chooser is named by the person's file; a Blob without a name still matches by
    // size, but only when no other attached sheet has that size.
    expect(mock('documents.readSheet', { data: new Blob(['12345']) })).toEqual({ sheets: [costs] });
    const twins = new Function(hyperAppMockScript({ documents: { sheets: [{ name: 'a.csv', size: 3, sheets: [costs] }, { name: 'b.csv', size: 3, error: 'unreadableDocument' }] } }) + ';return hyperMock;')() as typeof mock;
    expect((twins('documents.readSheet', { data: new Blob(['abc']) }) as Sheets).sheets[0]!.columns).toContain('Full name');
    expect(twins('documents.readSheet', { data: new Blob(['abc']), name: 'b.csv' })).toEqual({ hyperRefusal: 'unreadableDocument' });
    expect(mock('documents.readSheet', { data: new Blob(['abc']), name: 'broken.xlsx' })).toEqual({ hyperRefusal: 'unreadableDocument' });
    // Any other file gets the sample sheet.
    expect((mock('documents.readSheet', { data: new Blob(['1234']), name: 'other.csv' }) as Sheets).sheets[0]!.columns).toContain('Full name');
  });
});
