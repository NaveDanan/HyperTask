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
/** Largest page HTML `makePdf` sends: the app's layout with its styles and pictures inlined. */
export const HYPER_APP_PDF_HTML_BYTES = 20 * 1024 * 1024;
/** Most pages of a PDF that is opened or edited, and of a PDF that is made by editing. */
export const HYPER_APP_PDF_PAGES = 2_000;
/** Opened PDFs a session keeps for render and editPdf; opening another forgets the oldest. */
export const HYPER_APP_PDF_OPENED = 20;
/** Longest side of a rendered page, in pixels. */
export const HYPER_APP_PDF_RENDER_SIDE = 4_096;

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
/** An opened PDF, kept in the session's scratch folder (`openPdf` returns it). */
const pdfId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const page = z.number().int().min(0).max(HYPER_APP_PDF_PAGES - 1);
/** Points (1/72 inch) from the top-left corner of the page as it is shown. */
const point = z.number().min(-100_000).max(100_000);
const opacity = z.number().min(0).max(1).optional();
const overlay = z.union([
  z.strictObject({
    page, x: point, y: point, text: z.string().max(10_000), size: z.number().min(2).max(400).optional(), bold: z.boolean().optional(),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), width: z.number().min(1).max(100_000).optional(), align: z.enum(['start', 'center', 'end']).optional(), opacity,
  }),
  z.strictObject({ page, x: point, y: point, image: hyperAppBytes(HYPER_APP_DOCUMENT_IMAGE_BYTES), width: z.number().min(1).max(100_000).optional(), height: z.number().min(1).max(100_000).optional(), opacity }),
]);
export type HyperAppSheet = z.output<typeof sheet>;

/**
 * The documents capability (docs/HYPER_CAPABILITIES.md): reads and makes Excel, CSV, Word and PDF files on this computer.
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
    /** `{html, pageSize, landscape}` -> `{data}`: the app's layout (made by the SDK's makePdf) printed to a PDF. */
    'documents.pdf': { args: z.strictObject({ html: hyperAppBytes(HYPER_APP_PDF_HTML_BYTES), pageSize: z.enum(['A4', 'Letter']), landscape: z.boolean() }), timeoutMs: 60_000 },
    /** `{data}` -> `{id, pages: {width, height, text}[], fields, truncated}`; `id` names the PDF for renderPage and editPdf. */
    'documents.openPdf': { args: z.strictObject({ data: hyperAppBytes(HYPER_APP_DOCUMENT_BYTES) }), timeoutMs: 60_000 },
    /** `{id, page, scale}` -> `{data}`: one page of an opened PDF as a PNG. */
    'documents.renderPage': { args: z.strictObject({ id: pdfId, page, scale: z.number().min(0.1).max(8) }), timeoutMs: 60_000 },
    /** Fills fields, picks and turns pages of one or more PDFs, writes text and pictures on them -> `{data}`. */
    'documents.editPdf': {
      args: z.strictObject({
        sources: z.array(z.union([z.strictObject({ data: hyperAppBytes(HYPER_APP_DOCUMENT_BYTES) }), z.strictObject({ id: pdfId })])).min(1).max(20),
        pages: z.array(z.strictObject({ source: z.number().int().min(0).max(19), page, rotate: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).optional() })).min(1).max(HYPER_APP_PDF_PAGES).optional(),
        values: z.record(z.string().max(500), z.union([z.string().max(10_000), z.boolean(), z.array(z.string().max(1_000)).max(100)])).optional(),
        overlays: z.array(overlay).max(2_000).optional(),
        flatten: z.boolean().optional(),
      }),
      timeoutMs: 60_000, jsonBytes: 4 * 1024 * 1024,
    },
  },
  concurrency: 2,
  manifest: [
    { name: 'readSheet', signature: 'readSheet(file:HyperFile|Blob|File): Promise<{name, columns:string[], rows:Record<column, string|number|boolean|null>[], rtl:boolean}[]> (.xlsx .csv .tsv; one entry per sheet; the first non-empty row is the column names; dates come as "YYYY-MM-DD")' },
    { name: 'makeSheet', signature: 'makeSheet(name:"x.xlsx"|"x.csv", rows:Record<string, string|number|boolean|null>[] | {name, rows, columns?:string[], rtl?:boolean}[]): Promise<Blob> (a .csv holds the first sheet only)' },
    { name: 'readDocument', signature: 'readDocument(file:HyperFile|Blob|File): Promise<{text, html, truncated}> (.docx .txt .md; show html only with <DocumentView html={html} />)' },
    { name: 'makeDocument', signature: 'makeDocument(name:"x.docx", blocks:({heading, level?:1|2|3} | {text, bold?, italic?, align?:"start"|"center"|"end"} | {list:string[], numbered?} | {table:(string|number|boolean|null)[][], header?:boolean} | {image:Blob|HTMLCanvasElement|HyperFile (any picture; at most 64), width?, alt?} | {pageBreak:true})[], {rtl?, title?}?): Promise<Blob> (title is file metadata, not printed)' },
    { name: 'DocumentView', signature: 'DocumentView({html, className?}) (shows readDocument html: headings, lists, tables, images; links are plain text)' },
    { name: 'makePdf', signature: 'makePdf(element:HTMLElement|null, {pageSize?:"A4"|"Letter", landscape?:boolean}?): Promise<Blob> (a PDF of what the element shows, as printed; null = the whole app)' },
    { name: 'openPdf', signature: 'openPdf(file:HyperFile|Blob|File): Promise<{pages:{width, height, text}[], fields:{name, type:"text"|"checkbox"|"radio"|"dropdown"|"list", value, options?:string[], readOnly, page}[], truncated, render(page:number, scale?:number):Promise<Blob>}> (pages count from 0; sizes in points; render gives a PNG)' },
    { name: 'editPdf', signature: 'editPdf(source:file|opened pdf|(file|opened pdf)[], {values?:Record<field name, string|boolean|string[]>, pages?:{source, page, rotate?:90|180|270}[], overlays?:({page, x, y, text, size?, bold?, color?:"#rrggbb", width?, align?:"start"|"center"|"end"} | {page, x, y, image, width?, height?})[], flatten?:boolean}?): Promise<Blob> (x, y in points from the top-left corner of the page)' },
  ],
  prompt: [
    'Documents (Excel, CSV, Word, PDF), all from \'hyper\', all on this computer:',
    '- `readSheet(file)` returns one `{name, columns, rows, rtl}` per sheet of an .xlsx, .csv or .tsv. Rows are objects keyed by column name. The column names are the trimmed cells of the first non-empty row, even when that is a title row; an empty one becomes "Column 3" and a repeat "Name (2)". Cells are string, number, boolean or null. In .xlsx, number cells are numbers, date cells are "YYYY-MM-DD" (with "THH:mm" when they have a time) and formulas give their last calculated value. In .csv every cell stays as written except plain numbers: "1200.5" is 1200.5 but "007", "₪1,234" and "01/03/2026" stay text, so parse such cells yourself. `rtl` is the direction an .xlsx sheet is set to in Excel; for .csv and .tsv it is true when the first letters are Hebrew or Arabic.',
    '- Column names are whatever the file says ("First Name", "Amount (USD)", "Column 3"). Map each row to your own field names before you keep it, for example `rows.map(row => ({name: row["Full name"], amount: Number(row["Amount (USD)"])}))`; never pass sheet rows straight to a table\'s add or addMany, which refuses such names.',
    '- `makeSheet("report.xlsx", rows)` or `makeSheet("report.xlsx", [{name: "Sheet", rows, columns?, rtl?}])` returns a Blob. The extension picks the format: .xlsx keeps every sheet, .csv keeps the first. Column order follows `columns`, else the keys in the order they first appear. Text that looks like "2026-03-01" becomes a real date cell in .xlsx; text that starts with "=" stays text, never a formula (in .csv it gets a leading \' so Excel shows it as text). Sheet names are cut to 31 characters and made unique. A sheet reads right to left when `rtl` is true, or when `rtl` is left out and the first letters of its columns and cells are Hebrew.',
    '- `readDocument(file)` returns `{text, html, truncated}` for .docx, .txt and .md. Show `html` only with `<DocumentView html={html} />`, never with dangerouslySetInnerHTML.',
    '- `makeDocument("letter.docx", blocks)` returns a Blob. Blocks: `{heading, level}`, `{text, bold?, italic?, align?}`, `{list, numbered?}`, `{table: rows of cells, header?}` (the first row is the header unless header:false), `{image: picture file, blob or canvas, width?}` (any picture the app can show; it is drawn again at most 1600 px on its longest side; at most 64 pictures in one document), `{pageBreak: true}`. Hebrew paragraphs become right to left by themselves; pass `{rtl: true}` as the third argument for a Hebrew document. `title` there is the file\'s document title, not printed: add a heading block to show one.',
    '- `file` may be any file object a \'hyper\' hook gives, a File or any Blob. Pass the object itself: an id or name (any text) is refused. The name given to makeSheet or makeDocument only picks the format; each returned Blob (from makePdf and editPdf too) goes to `saveFile(name, blob)`, which may follow it in the same click handler.',
    '- These calls take a moment: show a busy state and wrap them in try/catch; `error.message` is a ready sentence for `toast`. Limits: files up to 32 MB, 100,000 cells read, 200,000 cells written. A file over a limit, damaged or of another kind is refused with an error, never returned cut short (only readDocument and openPdf mark very long text with `truncated`). `error.code` says why: "unsupportedType" (another kind of file, such as an old .xls or .doc, or a PDF given to readSheet or readDocument: use openPdf), "unreadableDocument" (damaged or password protected), "documentTooLarge" (too many cells or too much text), "tooLarge" (over 32 MB).',
    '- `makePdf(element, {pageSize?, landscape?})` returns a PDF Blob of what that element shows, printed on light A4 pages (or `pageSize: "Letter"`) at page width: give it a ref to the report part of the app (null prints the whole app). Pictures, charts and canvases are kept, form values too, and `data-print="hidden"` hides an element in the PDF only. Hebrew prints right to left. Use it for reports, invoices and anything the person wants to print; tables repeat their header row on each page.',
    '- `openPdf(file)` reads a PDF: `{pages: [{width, height, text}], fields, truncated, render(page, scale?)}`. Pages count from 0, sizes are in points (1/72 inch). `render(page, scale)` returns a PNG Blob of that page (scale 1 = 72 dpi; 2 is sharp on screen; at most 4096 px): show it with an <img> from URL.createObjectURL. `fields` are the PDF\'s form fields, `{name, type, value, options?, readOnly, page}` (`page` is null when unknown). The 20 PDFs opened last stay open; an older one fails with "notFound": open it again.',
    '- `editPdf(source, {values?, pages?, overlays?, flatten?})` returns a new PDF Blob; `source` is a file, an opened PDF, or a list of them to merge (in order). `values` fills form fields by name (text, true/false for a checkbox, one of `options` for a radio or dropdown, a list of them for a list); Hebrew values are written right to left. `pages: [{source, page, rotate?}]` picks, orders and turns pages (source and page count from 0); merging or picking pages turns form fields into plain text. `overlays` writes on pages of the result: `{page, x, y, text, size?, bold?, color?, width?, align?}` (with `width` the text wraps in that box; `align: "start"` means right for Hebrew) or `{page, x, y, image, width?, height?}`; x and y are points from the top-left corner of the page as shown to the top-left corner of the text or picture. `flatten: true` turns fields into plain text. Errors: "unknownField" (no field of that name), "badValue" (a value the field cannot take, such as a dropdown choice it does not offer).',
    '- Never import xlsx, exceljs, papaparse, mammoth, docx, jspdf, pdf-lib, pdfjs or any other document library, never call window.print, and never parse .xlsx, .docx or .pdf bytes yourself.',
  ].join('\n'),
  aliases: {
    readExcel: 'readSheet', readXlsx: 'readSheet', readCsv: 'readSheet', parseCsv: 'readSheet', parseSheet: 'readSheet', readSpreadsheet: 'readSheet',
    writeExcel: 'makeSheet', writeXlsx: 'makeSheet', writeCsv: 'makeSheet', toCsv: 'makeSheet', exportSheet: 'makeSheet', makeSpreadsheet: 'makeSheet', makeCsv: 'makeSheet',
    readDocx: 'readDocument', readWord: 'readDocument', parseDocument: 'readDocument',
    makeDocx: 'makeDocument', writeDocx: 'makeDocument', makeWord: 'makeDocument', exportDocument: 'makeDocument',
    DocView: 'DocumentView', HtmlView: 'DocumentView',
    printPdf: 'makePdf', makePDF: 'makePdf', exportPdf: 'makePdf', toPdf: 'makePdf', htmlToPdf: 'makePdf', savePdf: 'makePdf', downloadPdf: 'makePdf',
    readPdf: 'openPdf', loadPdf: 'openPdf', parsePdf: 'openPdf', openPDF: 'openPdf',
    mergePdf: 'editPdf', mergePdfs: 'editPdf', fillPdf: 'editPdf', fillForm: 'editPdf', editPDF: 'editPdf', stampPdf: 'editPdf',
  },
  packageHints: [
    [/^(?:xlsx|exceljs|sheetjs|papaparse|csv-parse|csv-stringify|fast-csv|d3-dsv|read-excel-file|write-excel-file)(?:\/|$)/, "Use readSheet(file) and makeSheet(name, rows) from 'hyper'."],
    [/^(?:mammoth|docx|docxtemplater|pizzip|html-docx-js|officegen)(?:\/|$)/, "Use readDocument(file) and makeDocument(name, blocks) from 'hyper'."],
    [/^(?:jspdf|jspdf-autotable|html2pdf\.js|html2canvas|pdfmake|@react-pdf\/renderer|react-to-print|print-js)(?:\/|$)/, "Use makePdf(element) from 'hyper' to make a PDF of what the app shows."],
    [/^(?:pdf-lib|pdfjs-dist|pdfjs|react-pdf|pdf-parse|pdf-merger-js|hummus)(?:\/|$)/, "Use openPdf(file) and editPdf(source, options) from 'hyper'."],
  ],
  mock: {
    // Stand-ins for the checkers: the same shapes as the real methods, with a small sample sheet and document. The
    // sheet has headers like real ones (spaces, a made-up "Column 5"), so an app that stores rows unmapped fails here too.
    // A file the person attached was read by the real worker before the rehearsal (HyperTheatreSheets.ts); its
    // result, or the reason it was refused, is in `state.sheets`, found by the file's name and size.
    'documents.readSheet': (args, state) => {
      const data = args?.data, size = data && typeof data.size === 'number' ? data.size : -1, name = typeof args?.name === 'string' ? args.name : '';
      const seeded: { name: string; size: number; sheets?: unknown; error?: string }[] = Array.isArray(state.sheets) ? state.sheets : [];
      // A Blob without a name matches by size only when one attached sheet has that size.
      const sized = seeded.filter(file => file.size === size);
      const hit = sized.find(file => file.name === name) ?? (!name && sized.length === 1 ? sized[0] : undefined);
      if (hit) return typeof hit.error === 'string' ? { hyperRefusal: hit.error } : { sheets: hit.sheets };
      return {
        sheets: [{ name: 'Sheet1', columns: ['Full name', 'Status', 'Amount (USD)', 'Date', 'Column 5'], rtl: false, rows: [
          ['Dana Levi', 'Done', 1200, '2026-01-15', 'VIP'], ['Noam Cohen', 'Open', 340.5, '2026-02-01', null], ['Lior Ben-David', 'Done', 75, '2026-02-11', null],
        ] }],
      };
    },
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
    'documents.pdf': () => ({ data: new Blob(['%PDF-1.7\n% stand-in\n'], { type: 'application/pdf' }) }),
    'documents.openPdf': () => ({
      id: '00000000-0000-4000-8000-000000000000', truncated: false,
      pages: [{ width: 595.28, height: 841.89, text: 'Sample form\nFull name\nI agree' }, { width: 595.28, height: 841.89, text: 'Page two' }],
      fields: [
        { name: 'Full name', type: 'text', value: '', readOnly: false, page: 0 },
        { name: 'Agree', type: 'checkbox', value: false, readOnly: false, page: 0 },
        { name: 'Plan', type: 'dropdown', value: null, options: ['Basic', 'Pro'], readOnly: false, page: 0 },
      ],
    }),
    'documents.renderPage': () => ({ data: new Blob([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC'), c => c.charCodeAt(0))], { type: 'image/png' }) }),
    'documents.editPdf': () => ({ data: new Blob(['%PDF-1.7\n% stand-in\n'], { type: 'application/pdf' }) }),
  },
});
