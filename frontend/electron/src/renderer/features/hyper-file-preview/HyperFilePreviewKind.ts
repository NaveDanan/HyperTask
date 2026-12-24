// Ported from t3code (packages/shared/src/filePreview.ts and packages/shared/src/delimitedPreview.ts), Copyright (c) 2026 T3 Tools Inc., MIT License. See NOTICE.md.

/**
 * What the preview panel shows a file as. The Office kinds have no renderer yet (they show the fallback with Open);
 * a new renderer registers in HyperFilePreviewRenderers.tsx.
 */
export type HyperFilePreviewKind = 'image' | 'pdf' | 'markdown' | 'text' | 'docx' | 'xlsx' | 'pptx' | 'unsupported';

const TEXT_EXTENSION = /^\.(txt|log|json|jsonc|jsonl|ndjson|yaml|yml|toml|ini|conf|config|env|csv|tsv|xml|html?|css|scss|sass|less|js|jsx|mjs|cjs|ts|tsx|mts|cts|py|pyi|rb|go|rs|swift|kt|kts|java|c|h|cc|cpp|hpp|cs|php|sh|bash|zsh|fish|ps1|sql|graphql|gql|vue|svelte|r|lua|ex|exs|erl|hs|clj|dart|diff|patch|lock|properties|gradle|bat|cmd|rtf)$/;
const IMAGE_EXTENSION = /^\.(png|jpe?g|gif|webp|bmp|ico|avif|svg)$/;

function extensionOf(name: string) {
  const lower = name.toLowerCase();
  const dot = lower.lastIndexOf('.');
  return dot > 0 ? lower.slice(dot) : '';
}

/** Detection is by MIME type first when one is given, then by extension. */
export function hyperFilePreviewKind(file: { readonly name: string; readonly mimeType?: string }): HyperFilePreviewKind {
  const mime = file.mimeType?.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  const extension = extensionOf(file.name);
  if (extension === '.docx' || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return 'docx';
  if (extension === '.xlsx' || mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') return 'xlsx';
  if (extension === '.pptx' || mime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation') return 'pptx';
  if (mime === 'application/pdf' || extension === '.pdf') return 'pdf';
  if (mime === 'text/markdown' || mime === 'text/x-markdown' || /^\.(md|markdown|mdown|mkd|mdx)$/.test(extension)) return 'markdown';
  // An SVG shows as an <img>, where it runs no script and loads nothing from outside.
  if (mime.startsWith('image/') || IMAGE_EXTENSION.test(extension)) return 'image';
  if (mime.startsWith('text/') || TEXT_EXTENSION.test(extension)) return 'text';
  // Brain and note files without an extension, such as README, are text.
  if (!extension && !mime) return 'text';
  return 'unsupported';
}

export function hyperFilePreviewExtension(name: string) {
  return extensionOf(name).slice(1) || null;
}

export function hyperFilePreviewDelimiter(file: { name: string; mimeType?: string }): ',' | '\t' | null {
  const mime = file.mimeType?.split(';', 1)[0]?.trim().toLowerCase();
  if (mime === 'text/csv') return ',';
  if (mime === 'text/tab-separated-values') return '\t';
  if (/\.csv$/i.test(file.name)) return ',';
  if (/\.tsv$/i.test(file.name)) return '\t';
  return null;
}

/** Splits delimited text into rows, up to the limits; `truncated` says rows, columns or cells were cut. */
export function hyperParseDelimited(
  text: string,
  delimiter: ',' | ';' | '\t',
  limits: { maxRows: number; maxColumns: number; maxCellLength: number; detectCsv?: boolean } = { maxRows: 100, maxColumns: 30, maxCellLength: 2000 },
) {
  if (delimiter === ',' && limits.detectCsv !== false) delimiter = hyperCsvDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let truncated = false;
  let rowStart = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const endCell = () => {
    if (cell.length > limits.maxCellLength) {
      let end = limits.maxCellLength;
      const before = cell.charCodeAt(end - 1);
      const after = cell.charCodeAt(end);
      if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) end--;
      cell = cell.slice(0, end);
      truncated = true;
    }
    if (row.length < limits.maxColumns) row.push(cell);
    else truncated = true;
    cell = '';
  };
  for (let index = rowStart; index < text.length; index++) {
    const char = text[index];
    if (char === '"') {
      if (quoted && text[index + 1] === '"') {
        if (cell.length <= limits.maxCellLength) cell += '"';
        else truncated = true;
        index++;
        continue;
      }
      if (quoted || cell === '') {
        quoted = !quoted;
        continue;
      }
    }
    if (!quoted && (char === delimiter || char === '\n' || char === '\r')) {
      endCell();
      if (char !== delimiter) {
        rows.push(row);
        row = [];
        if (char === '\r' && text[index + 1] === '\n') index++;
        rowStart = index + 1;
        if (rows.length === limits.maxRows) return { rows, truncated: truncated || index < text.length - 1 };
      }
    } else if (cell.length <= limits.maxCellLength) cell += char;
    else truncated = true;
  }
  if (rowStart < text.length) {
    endCell();
    rows.push(row);
  }
  return { rows, truncated: truncated || quoted };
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
