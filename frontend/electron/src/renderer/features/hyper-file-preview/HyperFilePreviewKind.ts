// Ported from t3code (packages/shared/src/filePreview.ts and packages/shared/src/delimitedPreview.ts), Copyright (c) 2026 T3 Tools Inc., MIT License. See NOTICE.md.

/**
 * What the preview panel shows a file as. Each binary kind's renderer registers in HyperFilePreviewRenderers.ts.
 */
export type HyperFilePreviewKind = 'image' | 'pdf' | 'markdown' | 'text' | 'docx' | 'xlsx' | 'pptx' | 'unsupported';

const TEXT_EXTENSION = /^\.(txt|log|json|jsonc|jsonl|ndjson|yaml|yml|toml|ini|conf|config|env|csv|tsv|xml|html?|css|scss|sass|less|js|jsx|mjs|cjs|ts|tsx|mts|cts|py|pyi|rb|go|rs|swift|kt|kts|java|c|h|cc|cpp|hpp|cs|php|sh|bash|zsh|fish|ps1|sql|graphql|gql|vue|svelte|r|lua|ex|exs|erl|hs|clj|dart|diff|patch|lock|properties|gradle|bat|cmd|rtf)$/;
const IMAGE_EXTENSION = /^\.(png|jpe?g|gif|webp|bmp|ico|avif|svg)$/;

function extensionOf(name: string) {
  const lower = name.toLowerCase();
  const dot = lower.lastIndexOf('.');
  return dot > 0 ? lower.slice(dot) : '';
}

/** Detection is by extension: the preview gets file names only. */
export function hyperFilePreviewKind(file: { readonly name: string }): HyperFilePreviewKind {
  const extension = extensionOf(file.name);
  if (extension === '.docx') return 'docx';
  if (extension === '.xlsx') return 'xlsx';
  if (extension === '.pptx') return 'pptx';
  if (extension === '.pdf') return 'pdf';
  if (/^\.(md|markdown|mdown|mkd|mdx)$/.test(extension)) return 'markdown';
  // An SVG shows as an <img>, where it runs no script and loads nothing from outside.
  if (IMAGE_EXTENSION.test(extension)) return 'image';
  if (TEXT_EXTENSION.test(extension)) return 'text';
  // Brain and note files without an extension, such as README, are text.
  if (!extension) return 'text';
  return 'unsupported';
}

export function hyperFilePreviewExtension(name: string) {
  return extensionOf(name).slice(1) || null;
}

export function hyperFilePreviewDelimiter(file: { name: string }): ',' | '\t' | null {
  if (/\.csv$/i.test(file.name)) return ',';
  if (/\.tsv$/i.test(file.name)) return '\t';
  return null;
}

export interface HyperDelimitedLimits { maxRows: number; maxColumns: number; maxCellLength: number; detectCsv?: boolean }

/** Delimited text indexed by cell position; a cell's text is read only when asked for, so a 16 MB file indexes quickly. */
export interface HyperDelimitedIndex {
  readonly rows: number;
  /** The most cells in any row, at most `maxColumns`. */
  readonly columns: number;
  /** Rows, columns or cells were cut, or a quote was never closed. */
  readonly truncated: boolean;
  cell(row: number, column: number): string;
  row(row: number): string[];
}

const QUOTE = 34, CR = 13, LF = 10;

/** Positions of rows and cells, up to the limits; `cell` unquotes and cuts a cell when it is read. */
export function hyperIndexDelimited(text: string, delimiter: ',' | ';' | '\t', limits: HyperDelimitedLimits): HyperDelimitedIndex {
  if (delimiter === ',' && limits.detectCsv !== false) delimiter = hyperCsvDelimiter(text);
  const separator = delimiter.charCodeAt(0);
  // Each kept cell is a [start, end) pair of text offsets; rowStarts[r] is the first cell of row r.
  let cells = new Uint32Array(1024);
  let rowStarts = new Uint32Array(256);
  let cellCount = 0, rowCount = 0, columns = 0, rowCells = 0;
  let cellStart = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let rowStart = cellStart, contentLength = 0, quoted = false, truncated = false;
  const endCell = (end: number) => {
    if (contentLength > limits.maxCellLength) truncated = true;
    if (rowCells < limits.maxColumns) {
      if (cellCount * 2 + 2 > cells.length) cells = grow(cells);
      cells[cellCount * 2] = cellStart;
      cells[cellCount * 2 + 1] = end;
      cellCount++;
      rowCells++;
    } else truncated = true;
    contentLength = 0;
  };
  const endRow = () => {
    if (rowCount + 2 > rowStarts.length) rowStarts = grow(rowStarts);
    rowStarts[++rowCount] = cellCount;
    if (rowCells > columns) columns = rowCells;
    rowCells = 0;
  };
  for (let index = cellStart; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code === QUOTE) {
      if (quoted && text.charCodeAt(index + 1) === QUOTE) {
        contentLength++;
        index++;
        continue;
      }
      if (quoted || contentLength === 0) {
        quoted = !quoted;
        continue;
      }
    }
    if (!quoted && (code === separator || code === LF || code === CR)) {
      endCell(index);
      cellStart = index + 1;
      if (code !== separator) {
        endRow();
        if (code === CR && text.charCodeAt(index + 1) === LF) index++;
        cellStart = rowStart = index + 1;
        if (rowCount === limits.maxRows) {
          truncated ||= index < text.length - 1;
          break;
        }
      }
    } else contentLength++;
  }
  if (rowCount < limits.maxRows && rowStart < text.length) {
    endCell(text.length);
    endRow();
  }
  truncated ||= quoted;
  const cell = (row: number, column: number) => {
    if (row < 0 || row >= rowCount || column < 0) return '';
    const at = rowStarts[row]! + column;
    if (at >= rowStarts[row + 1]!) return '';
    return readCell(text, cells[at * 2]!, cells[at * 2 + 1]!, limits.maxCellLength);
  };
  return {
    rows: rowCount,
    columns,
    truncated,
    cell,
    row: row => Array.from({ length: row >= 0 && row < rowCount ? rowStarts[row + 1]! - rowStarts[row]! : 0 }, (_, column) => cell(row, column)),
  };
}

function grow(array: Uint32Array) {
  const next = new Uint32Array(array.length * 2);
  next.set(array);
  return next;
}

/** A cell's text: quotes open only at its start, a doubled quote inside them is one quote, and it is cut at `max` characters. */
function readCell(text: string, start: number, end: number, max: number) {
  let cell: string;
  // A cell that does not start with a quote never opens one, so its text is the slice.
  if (text.charCodeAt(start) !== QUOTE) cell = text.slice(start, end);
  else {
    cell = '';
    let quoted = false;
    for (let index = start; index < end; index++) {
      const char = text[index]!;
      if (char === '"') {
        if (quoted && text[index + 1] === '"') {
          cell += '"';
          index++;
          continue;
        }
        if (quoted || cell === '') {
          quoted = !quoted;
          continue;
        }
      }
      cell += char;
      // Past the cut nothing more is shown, so a huge quoted cell is not decoded whole.
      if (cell.length > max) break;
    }
  }
  if (cell.length <= max) return cell;
  // The cut never splits a surrogate pair.
  const before = cell.charCodeAt(max - 1);
  const after = cell.charCodeAt(max);
  return cell.slice(0, before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff ? max - 1 : max);
}

/** Splits delimited text into rows, up to the limits; `truncated` says rows, columns or cells were cut. */
export function hyperParseDelimited(
  text: string,
  delimiter: ',' | ';' | '\t',
  limits: HyperDelimitedLimits = { maxRows: 100, maxColumns: 30, maxCellLength: 2000 },
) {
  const index = hyperIndexDelimited(text, delimiter, limits);
  return { rows: Array.from({ length: index.rows }, (_, row) => index.row(row)), truncated: index.truncated };
}

/** Semicolons win only when they are consistent across the first two records and commas are not. */
export function hyperCsvDelimiter(text: string) {
  const commas = [0, 0];
  const semicolons = [0, 0];
  let record = 0;
  let second = false;
  let quoted = false;
  let fieldStart = true;
  const start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char !== '"') continue;
      if (text[index + 1] === '"') index++;
      else quoted = false;
    } else if (char === '"' && fieldStart) quoted = true;
    else if (char === '\n' || char === '\r') {
      if (record === 1) break;
      if (char === '\r' && text[index + 1] === '\n') index++;
      record = 1;
      fieldStart = true;
      continue;
    } else if (char === ',') commas[record]!++;
    else if (char === ';') semicolons[record]!++;
    second ||= record === 1;
    fieldStart = char === ',' || char === ';';
  }
  if (semicolons[0]! <= commas[0]!) return ',';
  if (!second) return ';';
  const consistentCommas = commas[0]! > 0 && commas[1] === commas[0];
  return semicolons[1] === semicolons[0] && !consistentCommas ? ';' : ',';
}

/** The text the preview shows, at most `limit` bytes of it; a cut never splits a character. */
export function hyperDecodePreviewText(data: Uint8Array, limit: number): { text: string; truncated: boolean } {
  const truncated = data.byteLength > limit;
  let end = truncated ? limit : data.byteLength;
  // Step back over UTF-8 continuation bytes so the cut lands on a character boundary.
  if (truncated) while (end > 0 && (data[end]! & 0xc0) === 0x80) end--;
  return { text: new TextDecoder('utf-8').decode(data.subarray(0, end)), truncated };
}
