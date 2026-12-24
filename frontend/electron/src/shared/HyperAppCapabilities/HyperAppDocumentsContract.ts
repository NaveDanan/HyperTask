import { z } from 'zod';
import { hyperAppBytes, hyperAppContract } from './HyperAppCapability';

/** Largest document an app may hand in (spreadsheet, Word file or text). */
export const HYPER_APP_DOCUMENT_BYTES = 32 * 1024 * 1024;
/** Most cells `readSheet` reads (all sheets together); larger sheets answer `documentTooLarge`. */
export const HYPER_APP_SHEET_CELLS_IN = 100_000;
/** Most cells `makeSheet` writes (all sheets together). */
export const HYPER_APP_SHEET_CELLS_OUT = 200_000;
/** Largest image in `makeDocument`. */
export const HYPER_APP_DOCUMENT_IMAGE_BYTES = 10 * 1024 * 1024;
/** `readDocument` stops after this many characters of text (and sets `truncated`). */
export const HYPER_APP_DOCUMENT_TEXT = 1_000_000;

/** A spreadsheet cell: text, a number, true/false or empty. Dates are text: `YYYY-MM-DD` or `YYYY-MM-DDTHH:mm`. */
const cell = z.union([z.string().max(32_767), z.number(), z.boolean(), z.null()]);
const sheet = z.strictObject({
  name: z.string().max(100),
  columns: z.array(z.string().max(255)).max(1_000),
  rows: z.array(z.array(cell).max(1_000)).max(HYPER_APP_SHEET_CELLS_OUT),
  rtl: z.boolean().optional(),
});
const line = z.string().max(100_000);
const block = z.union([
  z.strictObject({ heading: z.string().max(1_000), level: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional() }),
  z.strictObject({ text: line, bold: z.boolean().optional(), italic: z.boolean().optional(), align: z.enum(['start', 'center', 'end']).optional() }),
  z.strictObject({ list: z.array(z.string().max(10_000)).max(1_000), numbered: z.boolean().optional() }),
  z.strictObject({ table: z.array(z.array(cell).max(50)).max(1_000), header: z.boolean().optional() }),
  z.strictObject({ image: hyperAppBytes(HYPER_APP_DOCUMENT_IMAGE_BYTES), width: z.number().min(8).max(2_000).optional(), alt: z.string().max(500).optional() }),
  z.strictObject({ pageBreak: z.literal(true) }),
]);
export type HyperAppDocumentBlock = z.output<typeof block>;
export type HyperAppSheet = z.output<typeof sheet>;

/**
 * The documents capability (docs/HYPER_CAPABILITIES.md): reads and makes Excel, CSV and Word files on this computer.
 * Every method is private to the app (no question, no click needed), works the same in the preview and the draft,
 * and only converts bytes the app hands in: nothing is stored and nothing leaves the computer.
 */
export const hyperAppDocuments = hyperAppContract({
  id: 'documents',
  methods: {
    /** `{data, name?}` -> `{sheets: {name, columns, rows: Cell[][], rtl}[]}` for .xlsx, .csv and .tsv. */
    'documents.readSheet': { args: z.strictObject({ data: hyperAppBytes(HYPER_APP_DOCUMENT_BYTES), name: z.string().max(260).optional() }), timeoutMs: 60_000 },
    /** `{format, sheets}` -> `{data}`: an .xlsx workbook, or a .csv of the first sheet. */
    'documents.makeSheet': {
      args: z.strictObject({ format: z.enum(['xlsx', 'csv']), sheets: z.array(sheet).min(1).max(32) }),
      timeoutMs: 60_000, jsonBytes: 16 * 1024 * 1024,
    },
    /** `{data, name?}` -> `{text, html, truncated}` for .docx, .txt and .md. */
    'documents.readDocument': { args: z.strictObject({ data: hyperAppBytes(HYPER_APP_DOCUMENT_BYTES), name: z.string().max(260).optional() }), timeoutMs: 60_000 },
    /** `{blocks, rtl?, title?}` -> `{data}`: a .docx file. */
    'documents.makeDocument': {
      args: z.strictObject({ blocks: z.array(block).max(5_000), rtl: z.boolean().optional(), title: z.string().max(200).optional() }),
      timeoutMs: 60_000, jsonBytes: 8 * 1024 * 1024,
    },
  },
  concurrency: 2,
  manifest: [
    { name: 'readSheet', signature: 'readSheet(file:HyperFile|Blob|File): Promise<{name, columns:string[], rows:Record<column, string|number|boolean|null>[], rtl:boolean}[]> (.xlsx .csv .tsv; one entry per sheet; the first non-empty row is the column names; dates come as "YYYY-MM-DD")' },
    { name: 'makeSheet', signature: 'makeSheet(name:"x.xlsx"|"x.csv", rows:Record<string, string|number|boolean|null>[] | {name, rows, columns?:string[], rtl?:boolean}[]): Promise<Blob> (a .csv holds the first sheet only)' },
    { name: 'readDocument', signature: 'readDocument(file:HyperFile|Blob|File): Promise<{text, html, truncated}> (.docx .txt .md; show html only with <DocumentView html={html} />)' },
    { name: 'makeDocument', signature: 'makeDocument(name:"x.docx", blocks:({heading, level?:1|2|3} | {text, bold?, italic?, align?:"start"|"center"|"end"} | {list:string[], numbered?} | {table:(string|number|boolean|null)[][], header?:boolean} | {image:Blob|HTMLCanvasElement|HyperFile (any picture; at most 64), width?, alt?} | {pageBreak:true})[], {rtl?, title?}?): Promise<Blob> (title is file metadata, not printed)' },
    { name: 'DocumentView', signature: 'DocumentView({html, className?}) (shows readDocument html: headings, lists, tables, images; links are plain text)' },
  ],
  prompt: [
    'Documents (Excel, CSV, Word), all from \'hyper\', all on this computer:',
    '- `readSheet(file)` returns one `{name, columns, rows, rtl}` per sheet of an .xlsx, .csv or .tsv. Rows are objects keyed by column name. The column names are the trimmed cells of the first non-empty row, even when that is a title row; an empty one becomes "Column 3" and a repeat "Name (2)". Cells are string, number, boolean or null. In .xlsx, number cells are numbers, date cells are "YYYY-MM-DD" (with "THH:mm" when they have a time) and formulas give their last calculated value. In .csv every cell stays as written except plain numbers: "1200.5" is 1200.5 but "007", "₪1,234" and "01/03/2026" stay text, so parse such cells yourself. `rtl` is the direction an .xlsx sheet is set to in Excel; for .csv and .tsv it is true when the first letters are Hebrew or Arabic.',
    '- Column names are whatever the file says ("First Name", "Amount (USD)", "Column 3"). Map each row to your own field names before you keep it, for example `rows.map(row => ({name: row["Full name"], amount: Number(row["Amount (USD)"])}))`; never pass sheet rows straight to a table\'s add or addMany, which refuses such names.',
    '- `makeSheet("report.xlsx", rows)` or `makeSheet("report.xlsx", [{name: "Sheet", rows, columns?, rtl?}])` returns a Blob. The extension picks the format: .xlsx keeps every sheet, .csv keeps the first. Column order follows `columns`, else the keys in the order they first appear. Text that looks like "2026-03-01" becomes a real date cell in .xlsx; text that starts with "=" stays text, never a formula (in .csv it gets a leading \' so Excel shows it as text). Sheet names are cut to 31 characters and made unique. A sheet reads right to left when `rtl` is true, or when `rtl` is left out and the first letters of its columns and cells are Hebrew.',
    '- `readDocument(file)` returns `{text, html, truncated}` for .docx, .txt and .md. Show `html` only with `<DocumentView html={html} />`, never with dangerouslySetInnerHTML.',
    '- `makeDocument("letter.docx", blocks)` returns a Blob. Blocks: `{heading, level}`, `{text, bold?, italic?, align?}`, `{list, numbered?}`, `{table: rows of cells, header?}` (the first row is the header unless header:false), `{image: picture file, blob or canvas, width?}` (any picture the app can show; it is drawn again at most 1600 px on its longest side; at most 64 pictures in one document), `{pageBreak: true}`. Hebrew paragraphs become right to left by themselves; pass `{rtl: true}` as the third argument for a Hebrew document. `title` there is the file\'s document title, not printed: add a heading block to show one.',
    '- `file` may be any file object a \'hyper\' hook gives, a File or any Blob. Pass the object itself: an id or name (any text) is refused. The name given to makeSheet or makeDocument only picks the format; each returned Blob goes to `saveFile(name, blob)`, which may follow it in the same click handler.',
    '- These calls take a moment: show a busy state and wrap them in try/catch; `error.message` is a ready sentence for `toast`. Limits: files up to 32 MB, 100,000 cells read, 200,000 cells written. A file over a limit, damaged or of another kind is refused with an error, never returned cut short (only readDocument marks very long text with `truncated`). `error.code` says why: "unsupportedType" (another kind of file, such as an old .xls or .doc, or a PDF), "unreadableDocument" (damaged or password protected), "documentTooLarge" (too many cells or too much text), "tooLarge" (over 32 MB).',
    '- Never import xlsx, exceljs, papaparse, mammoth, docx or any other document library, and never parse .xlsx or .docx bytes yourself.',
  ].join('\n'),
  aliases: {
    readExcel: 'readSheet', readXlsx: 'readSheet', readCsv: 'readSheet', parseCsv: 'readSheet', parseSheet: 'readSheet', readSpreadsheet: 'readSheet',
    writeExcel: 'makeSheet', writeXlsx: 'makeSheet', writeCsv: 'makeSheet', toCsv: 'makeSheet', exportSheet: 'makeSheet', makeSpreadsheet: 'makeSheet', makeCsv: 'makeSheet',
    readDocx: 'readDocument', readWord: 'readDocument', parseDocument: 'readDocument',
    makeDocx: 'makeDocument', writeDocx: 'makeDocument', makeWord: 'makeDocument', exportDocument: 'makeDocument',
    DocView: 'DocumentView', HtmlView: 'DocumentView',
  },
  packageHints: [
    [/^(?:xlsx|exceljs|sheetjs|papaparse|csv-parse|csv-stringify|fast-csv|d3-dsv|read-excel-file|write-excel-file)(?:\/|$)/, "Use readSheet(file) and makeSheet(name, rows) from 'hyper'."],
    [/^(?:mammoth|docx|docxtemplater|pizzip|html-docx-js|officegen)(?:\/|$)/, "Use readDocument(file) and makeDocument(name, blocks) from 'hyper'."],
  ],
  mock: {
    // Stand-ins for the checkers: the same shapes as the real methods, with a small sample sheet and document. The
    // sheet has headers like real ones (spaces, a made-up "Column 5"), so an app that stores rows unmapped fails here too.
    'documents.readSheet': () => ({
      sheets: [{ name: 'Sheet1', columns: ['Full name', 'Status', 'Amount (USD)', 'Date', 'Column 5'], rtl: false, rows: [
        ['Dana Levi', 'Done', 1200, '2026-01-15', 'VIP'], ['Noam Cohen', 'Open', 340.5, '2026-02-01', null], ['Lior Ben-David', 'Done', 75, '2026-02-11', null],
      ] }],
    }),
    'documents.makeSheet': args => {
      const first = args?.sheets?.[0];
      if (args?.format !== 'csv') return { data: new Blob(['PK\u0003\u0004'], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }) };
      const quote = (value: unknown) => { const text = value === null || value === undefined ? '' : String(value); return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text; };
      const lines = [first?.columns ?? [], ...(first?.rows ?? [])].map((row: unknown[]) => row.map(quote).join(','));
      return { data: new Blob(['\uFEFF' + lines.join('\r\n') + '\r\n'], { type: 'text/csv' }) };
    },
    'documents.readDocument': () => ({
      text: 'Sample document\n\nThis is the text of the file the person chose.',
      html: '<h1 dir="ltr">Sample document</h1><p dir="ltr">This is the text of the file the person chose.</p>',
      truncated: false,
    }),
    'documents.makeDocument': () => ({ data: new Blob(['PK\u0003\u0004'], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }) }),
  },
});
