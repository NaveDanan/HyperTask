import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire, findPackageJSON } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import JSZip from 'jszip';
import { afterAll, describe, expect, it } from 'vitest';
import { HYPER_APP_DOCUMENT_TEXT, HYPER_APP_SHEET_CELLS_IN, HYPER_APP_SHEET_CELLS_OUT } from '@shared/HyperAppCapabilities/HyperAppDocumentsContract';
import { hyperAppMockScript } from '@shared/HyperAppCapabilities/HyperAppCapabilityIndex';
import { hyperAppRunDocumentJob } from './HyperAppDocuments';
import { decodeText, hyperAppDocumentJob, imageInfo, markdownHtml, parseDelimited, sanitizeDocumentHtml, type HyperAppDocumentJob } from './HyperAppDocumentWorker';

const dir = mkdtempSync(path.join(tmpdir(), 'hyper-documents-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const limits = { cellsIn: HYPER_APP_SHEET_CELLS_IN, cellsOut: HYPER_APP_SHEET_CELLS_OUT, chars: 8 * 1024 * 1024, text: HYPER_APP_DOCUMENT_TEXT, html: 8 * 1024 * 1024 };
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
});
