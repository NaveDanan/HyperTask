// Safety validation for Artifact Runtime inputs, formulas, workspace filenames, and embedded assets.
// Aligned with HyperBotSpreadsheetSafety, HyperBotOfficeZip, and HyperBotFiles constraints.
import {
  HYPER_BOT_FILE_BYTES,
  HyperBotFileName,
  hyperBotFileExtension,
} from '@shared/HyperBotFiles';

export const HYPER_ARTIFACT_CREATE_FORMATS = ['docx', 'pdf', 'pptx', 'xlsx'] as const;
export type HyperArtifactCreateFormat = typeof HYPER_ARTIFACT_CREATE_FORMATS[number];

export const HYPER_ARTIFACT_EDIT_FORMATS = ['docx', 'pdf', 'pptx', 'xlsx', 'csv'] as const;
export type HyperArtifactEditFormat = typeof HYPER_ARTIFACT_EDIT_FORMATS[number];

export const HYPER_ARTIFACT_INSPECT_FORMATS = ['docx', 'pdf', 'pptx', 'xlsx', 'csv', 'png', 'jpg', 'jpeg', 'webp'] as const;
export type HyperArtifactInspectFormat = typeof HYPER_ARTIFACT_INSPECT_FORMATS[number];

export const HYPER_ARTIFACT_IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif'] as const;

const MACRO_OFFICE_EXTENSIONS = new Set(['xlsm', 'xltm', 'docm', 'dotm', 'pptm', 'potm', 'ppsm']);
const LEGACY_OFFICE_EXTENSIONS = new Set(['doc', 'xls', 'ppt']);
const EXECUTABLE_EXTENSIONS = new Set([
  'exe', 'bat', 'cmd', 'com', 'msi', 'dll', 'scr', 'ps1', 'psm1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'hta', 'lnk', 'sh',
]);

/** Explicitly blocked active, external-network, or dynamic-eval Excel functions. */
export const HYPER_ARTIFACT_BLOCKED_FUNCTIONS: ReadonlySet<string> = new Set([
  'WEBSERVICE',
  'FILTERXML',
  'HYPERLINK',
  'IMPORTDATA',
  'IMPORTHTML',
  'IMPORTXML',
  'IMPORTFEED',
  'IMPORTRANGE',
  'CALL',
  'REGISTER',
  'REGISTER.ID',
  'EXEC',
  'SQL.REQUEST',
  'RTD',
  'CUBEVALUE',
  'CUBEMEMBER',
  'CUBESET',
  'CUBESETCOUNT',
  'CUBERANKEDMEMBER',
  'CUBEKPIMEMBER',
  'CUBEMEMBERPROPERTY',
  'INDIRECT',
  'INFO',
  'CELL',
  'EUROCONVERT',
  'STOCKHISTORY',
  'IMAGE',
  'TRANSLATE',
  'DETECTLANGUAGE',
  'COPILOT',
  'PY',
  'EVALUATE',
  'GET.CELL',
  'GET.WORKBOOK',
  'GET.WORKSPACE',
  'FILES',
  'FOPEN',
  'FWRITE',
  'FREAD',
]);

/** Safe built-in Excel functions allowed in artifact workbooks and live Excel edits. */
export const HYPER_ARTIFACT_SAFE_FUNCTIONS: ReadonlySet<string> = new Set([
  // Aggregation & Math
  'SUM', 'SUMIF', 'SUMIFS', 'SUMPRODUCT', 'SUMSQ', 'SUBTOTAL', 'AGGREGATE',
  'AVERAGE', 'AVERAGEA', 'AVERAGEIF', 'AVERAGEIFS',
  'COUNT', 'COUNTA', 'COUNTBLANK', 'COUNTIF', 'COUNTIFS',
  'MIN', 'MINA', 'MINIFS', 'MAX', 'MAXA', 'MAXIFS',
  'MEDIAN', 'MODE', 'MODE.SNGL', 'STDEV', 'STDEV.S', 'STDEV.P', 'STDEVP', 'VAR', 'VAR.S', 'VAR.P',
  'PERCENTILE', 'PERCENTILE.INC', 'PERCENTILE.EXC', 'QUARTILE', 'QUARTILE.INC', 'RANK', 'RANK.EQ', 'RANK.AVG', 'LARGE', 'SMALL',
  'ROUND', 'ROUNDUP', 'ROUNDDOWN', 'MROUND', 'CEILING', 'CEILING.MATH', 'FLOOR', 'FLOOR.MATH', 'INT', 'TRUNC',
  'ABS', 'SIGN', 'MOD', 'POWER', 'SQRT', 'EXP', 'LN', 'LOG', 'LOG10', 'PI', 'PRODUCT', 'QUOTIENT', 'FACT',
  // Logic & Error handling
  'IF', 'IFS', 'IFERROR', 'IFNA', 'SWITCH', 'CHOOSE', 'AND', 'OR', 'NOT', 'XOR', 'TRUE', 'FALSE',
  'ISBLANK', 'ISERROR', 'ISERR', 'ISNA', 'ISNUMBER', 'ISTEXT', 'ISLOGICAL', 'ISNONTEXT', 'ISEVEN', 'ISODD', 'N', 'NA',
  // Lookup & Reference (pure within workbook)
  'VLOOKUP', 'HLOOKUP', 'XLOOKUP', 'XMATCH', 'LOOKUP', 'INDEX', 'MATCH', 'ROW', 'ROWS', 'COLUMN', 'COLUMNS',
  'FILTER', 'SORT', 'SORTBY', 'UNIQUE', 'TAKE', 'DROP', 'HSTACK', 'VSTACK', 'TRANSPOSE', 'CHOOSECOLS', 'CHOOSEROWS',
  // Financial
  'NPV', 'XNPV', 'IRR', 'XIRR', 'MIRR', 'PMT', 'PPMT', 'IPMT', 'PV', 'FV', 'NPER', 'RATE', 'SLN', 'DDB', 'EFFECT', 'NOMINAL',
  // Date & Time
  'DATE', 'TIME', 'DATEVALUE', 'TIMEVALUE', 'TODAY', 'NOW', 'YEAR', 'MONTH', 'DAY', 'HOUR', 'MINUTE', 'SECOND',
  'WEEKDAY', 'WEEKNUM', 'ISOWEEKNUM', 'EDATE', 'EOMONTH', 'DATEDIF', 'DAYS', 'DAYS360', 'YEARFRAC',
  'NETWORKDAYS', 'NETWORKDAYS.INTL', 'WORKDAY', 'WORKDAY.INTL',
  // Text
  'LEFT', 'RIGHT', 'MID', 'LEN', 'FIND', 'SEARCH', 'REPLACE', 'SUBSTITUTE', 'TRIM', 'CLEAN',
  'LOWER', 'UPPER', 'PROPER', 'CONCAT', 'CONCATENATE', 'TEXTJOIN', 'TEXT', 'TEXTBEFORE', 'TEXTAFTER', 'TEXTSPLIT',
  'VALUE', 'NUMBERVALUE', 'EXACT', 'REPT', 'CHAR', 'CODE', 'FIXED', 'DOLLAR',
]);

const MAX_FORMULA_LENGTH = 2048;
const CELL_REF_RE = /^\$?[A-Za-z]{1,3}\$?[1-9][0-9]{0,6}$/;
const COL_REF_RE = /^\$?[A-Za-z]{1,3}$/;
const SHEET_NAME_PREFIX_RE = /^[A-Za-z_][A-Za-z0-9_.\s-]{0,30}$/;
const UNSAFE_URI_OR_UNC_RE = /(?:https?|ftp|file):\/\/|\\\\/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Strips double-quoted Excel string literals (`"..."`, with `""` escapes) and validates single-quoted
 * worksheet references (`'Sheet Name'!`, with `''` escapes). Rejects external workbook links (`[...]`),
 * URIs, UNC paths, DDE pipes, and control characters.
 */
function stripAndValidateQuotedSegments(body: string): string {
  let out = '';
  let i = 0;
  while (i < body.length) {
    const ch = body[i]!;
    if (ch === '"') {
      // Double-quoted string literal
      i++;
      let closed = false;
      while (i < body.length) {
        if (body[i] === '"') {
          if (body[i + 1] === '"') {
            i += 2;
            continue;
          }
          i++;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) {
        throw new Error('Excel formula contains an unterminated string literal.');
      }
      out += ' 0 ';
      continue;
    }

    if (ch === "'") {
      // Single-quoted sheet name: must be followed by `!` and contain no external workbook / path refs.
      const start = i + 1;
      i++;
      let name = '';
      let closed = false;
      while (i < body.length) {
        if (body[i] === "'") {
          if (body[i + 1] === "'") {
            name += "'";
            i += 2;
            continue;
          }
          i++;
          closed = true;
          break;
        }
        name += body[i];
        i++;
      }
      if (!closed || body[i] !== '!') {
        throw new Error('Single-quoted references in Excel formulas may only name local worksheets (for example \'Sheet 1\'!A1).');
      }
      if (!name.trim() || name.length > 31 || /[\[\]:*?/\\|]/.test(name) || UNSAFE_URI_OR_UNC_RE.test(name)) {
        throw new Error(`Unsafe or external worksheet reference in Excel formula: ${body.slice(start - 1, i + 1)}`);
      }
      i++; // consume '!'
      out += ' ';
      continue;
    }

    out += ch;
    i++;
  }
  return out;
}

/**
 * Validates an Excel formula (with or without a leading `=`) and returns the normalized formula body
 * (without leading `=`). Rejects DDE, external workbook links, network/active functions, and unknown functions.
 */
export function hyperBotValidateArtifactFormula(source: string): string {
  if (typeof source !== 'string') {
    throw new Error('Excel formula must be a string.');
  }
  const trimmed = source.trim();
  const body = trimmed.startsWith('=') ? trimmed.slice(1).trim() : trimmed;
  if (!body) {
    throw new Error('Excel formula cannot be empty.');
  }
  if (body.length > MAX_FORMULA_LENGTH) {
    throw new Error(`Excel formula exceeds the ${MAX_FORMULA_LENGTH}-character limit.`);
  }
  if (/[\x00-\x1f\x7f]/.test(body)) {
    throw new Error('Excel formula contains invalid control characters.');
  }
  if (/^[@+-]\s*[A-Za-z_][A-Za-z0-9_.]*\s*\|/.test(body)) {
    throw new Error('Active/DDE Excel formulas are not permitted.');
  }

  const scrubbed = stripAndValidateQuotedSegments(body);

  // Outside string literals, block DDE pipe, external workbook brackets, backslashes, curly array/brace abuse, and URIs.
  if (/[|[\]\\]/.test(scrubbed) || UNSAFE_URI_OR_UNC_RE.test(scrubbed)) {
    throw new Error('External workbook references, file paths, and DDE expressions are not permitted in Excel formulas.');
  }

  // Only permit standard Excel formula operators, punctuation, numbers, whitespace, and identifiers.
  if (!/^[A-Za-z0-9_$+\-*/%^=<>(),:;!& .@]+$/.test(scrubbed)) {
    throw new Error('Excel formula contains unsupported characters.');
  }

  // Disallow `@` implicit intersection operator on suspicious command invocations or stray `@` not followed by safe function/ref.
  const tokenRe = /(\$?[A-Za-z_][A-Za-z0-9_.$]*)\s*([(!:]?)/g;
  for (const match of scrubbed.matchAll(tokenRe)) {
    const rawIdent = match[1]!;
    const follower = match[2] ?? '';

    // Function call: `IDENT(`
    if (follower === '(') {
      const fn = rawIdent.replace(/^_xlfn\./i, '').toUpperCase();
      if (HYPER_ARTIFACT_BLOCKED_FUNCTIONS.has(fn) || !HYPER_ARTIFACT_SAFE_FUNCTIONS.has(fn)) {
        throw new Error(
          `Excel function "${rawIdent}" is not permitted. Only standard safe calculation, lookup, date, text, and financial functions are allowed.`,
        );
      }
      continue;
    }

    // Unquoted worksheet prefix: `Inputs!A1`
    if (follower === '!') {
      if (!SHEET_NAME_PREFIX_RE.test(rawIdent) || rawIdent.length > 31) {
        throw new Error(`Invalid worksheet prefix "${rawIdent}" in Excel formula.`);
      }
      continue;
    }

    // Standalone boolean literals or A1 cell / column references.
    const upper = rawIdent.toUpperCase();
    if (upper === 'TRUE' || upper === 'FALSE') continue;
    if (CELL_REF_RE.test(rawIdent)) continue;
    if (follower === ':' && COL_REF_RE.test(rawIdent)) continue;
    // Also allow the second half of a whole-column range such as `A:B` or `$A:$C`.
    const preceding = match.index > 0 ? scrubbed[match.index - 1] : '';
    if (preceding === ':' && COL_REF_RE.test(rawIdent)) continue;

    // Scientific notation suffix like `1e5`, `1e-5`, or `1.5E+10`.
    const afterIdent = scrubbed.slice(match.index + rawIdent.length);
    if (
      match.index > 0 &&
      /[0-9.]/.test(scrubbed[match.index - 1]!) &&
      (/^[eE][0-9]+$/.test(rawIdent) || (/^[eE]$/.test(rawIdent) && /^[+-][0-9]+/.test(afterIdent)))
    ) {
      continue;
    }

    throw new Error(
      `Unsupported identifier "${rawIdent}" in Excel formula. Use explicit cell references, local sheet names, and standard Excel functions.`,
    );
  }

  return body;
}

function isPlainNumericOrDateLiteral(value: string): boolean {
  const trimmed = value.trim();
  return /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed) || /^\d{4}-\d{2}-\d{2}$/.test(trimmed);
}

/**
 * Recursively validates all formulas inside an `artifact-runtime` `WorkbookSpec` JSON object:
 * - Sheet cell objects (`{ formula: "..." }`) and any bare string cell starting with `=`
 * - Sheet `conditional_formats[].formula` (string or string[])
 * - Sheet `data_validations[].formula` (when not a plain number/date threshold)
 */
export function hyperBotValidateWorkbookSpecFormulas(spec: unknown): void {
  if (!isRecord(spec) || !Array.isArray(spec.sheets)) return;

  for (const [sheetIndex, rawSheet] of spec.sheets.entries()) {
    if (!isRecord(rawSheet)) continue;
    const sheetLabel = typeof rawSheet.name === 'string' && rawSheet.name.trim()
      ? rawSheet.name
      : `sheet #${sheetIndex + 1}`;

    if (Array.isArray(rawSheet.rows)) {
      for (const [rowIndex, rawRow] of rawSheet.rows.entries()) {
        if (!Array.isArray(rawRow)) continue;
        for (const [colIndex, cell] of rawRow.entries()) {
          if (typeof cell === 'string' && cell.trimStart().startsWith('=')) {
            try {
              hyperBotValidateArtifactFormula(cell);
            } catch (error) {
              throw new Error(
                `${sheetLabel} row ${rowIndex + 1}, col ${colIndex + 1}: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          } else if (isRecord(cell) && typeof cell.formula === 'string') {
            try {
              hyperBotValidateArtifactFormula(cell.formula);
            } catch (error) {
              throw new Error(
                `${sheetLabel} row ${rowIndex + 1}, col ${colIndex + 1}: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          }
        }
      }
    }

    if (Array.isArray(rawSheet.conditional_formats)) {
      for (const [ruleIndex, rawRule] of rawSheet.conditional_formats.entries()) {
        if (!isRecord(rawRule) || rawRule.formula === undefined || rawRule.formula === null) continue;
        const formulas = Array.isArray(rawRule.formula) ? rawRule.formula : [rawRule.formula];
        for (const item of formulas) {
          if (typeof item !== 'string') continue;
          if (isPlainNumericOrDateLiteral(item)) continue;
          try {
            hyperBotValidateArtifactFormula(item);
          } catch (error) {
            throw new Error(
              `${sheetLabel} conditional format #${ruleIndex + 1}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      }
    }

    if (Array.isArray(rawSheet.data_validations)) {
      for (const [valIndex, rawVal] of rawSheet.data_validations.entries()) {
        if (!isRecord(rawVal) || typeof rawVal.formula !== 'string') continue;
        if (isPlainNumericOrDateLiteral(rawVal.formula)) continue;
        try {
          hyperBotValidateArtifactFormula(rawVal.formula);
        } catch (error) {
          throw new Error(
            `${sheetLabel} data validation #${valIndex + 1}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }

    if (Array.isArray(rawSheet.charts)) {
      for (const [chartIndex, rawChart] of rawSheet.charts.entries()) {
        if (!isRecord(rawChart) || typeof rawChart.data_range !== 'string') continue;
        const range = rawChart.data_range;
        if (/[\[\]|\\]/.test(range) || UNSAFE_URI_OR_UNC_RE.test(range)) {
          throw new Error(
            `${sheetLabel} chart #${chartIndex + 1}: external workbook references are not permitted in chart data_range.`,
          );
        }
      }
    }
  }
}

/**
 * Validates formulas inside an `artifacts xlsx edit --ops` JSON array.
 * Covers both `set` (`formula`) and `append` (`rows`, since openpyxl evaluates leading `=` strings as formulas).
 */
export function hyperBotValidateXlsxOpsFormulas(ops: unknown): void {
  if (!Array.isArray(ops)) return;

  for (const [index, rawOp] of ops.entries()) {
    if (!isRecord(rawOp)) continue;
    const action = rawOp.action;
    if (action === 'set' && typeof rawOp.formula === 'string') {
      try {
        hyperBotValidateArtifactFormula(rawOp.formula);
      } catch (error) {
        throw new Error(
          `Operation #${index + 1} (${String(rawOp.sheet ?? 'sheet')}!${String(rawOp.cell ?? '')}): ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } else if (action === 'append' && Array.isArray(rawOp.rows)) {
      for (const [rowIndex, rawRow] of rawOp.rows.entries()) {
        if (!Array.isArray(rawRow)) continue;
        for (const [colIndex, value] of rawRow.entries()) {
          if (typeof value === 'string' && value.trimStart().startsWith('=')) {
            try {
              hyperBotValidateArtifactFormula(value);
            } catch (error) {
              throw new Error(
                `Operation #${index + 1} append row ${rowIndex + 1}, col ${colIndex + 1}: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          }
        }
      }
    }
  }
}

/**
 * Validates a 2D rectangular cell matrix passed to Live Excel. A formula is always explicit (`{ formula: "=..." }`) and
 * is checked strictly, including DDE (`=cmd|' /c calc'!A0`), external links and network functions. Plain strings are
 * written as literal text by the Artifact Runtime (never entered as a formula, even "+1-212-555-0100" or "=x"), so they
 * need no formula check.
 */
export function hyperBotValidateLiveExcelValues(values: unknown): void {
  if (!Array.isArray(values)) return;
  for (const [rowIndex, row] of values.entries()) {
    const cells = Array.isArray(row) ? row : [row];
    for (const [colIndex, cell] of cells.entries()) {
      if (!isRecord(cell)) continue;
      const formula = cell.formula;
      try {
        if (typeof formula !== 'string' || !formula.trim().startsWith('=')) throw new Error('A formula cell is {"formula": "=..."}.');
        hyperBotValidateArtifactFormula(formula);
      } catch (error) {
        throw new Error(
          `Live Excel value row ${rowIndex + 1}, col ${colIndex + 1}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
}

export interface HyperArtifactFileNameOptions {
  allowedExtensions?: readonly string[];
  label?: string;
}

/**
 * Validates a workspace-scoped artifact file name:
 * - Enforces `HyperBotFileName` (no path traversal, slashes, colons, control/BiDi chars, Windows reserved names)
 * - Rejects macro-enabled Office (`.xlsm`, `.docm`, `.pptm`, ...), legacy binary Office (`.doc`, `.xls`, `.ppt`), and executables
 * - Optionally verifies the file extension matches an allowed list
 */
export function hyperBotValidateArtifactFileName(
  name: string,
  options: HyperArtifactFileNameOptions = {},
): string {
  const label = options.label ?? 'File name';
  if (typeof name !== 'string' || !name.trim()) {
    throw new Error(`${label} is required.`);
  }
  const parsed = HyperBotFileName.safeParse(name);
  if (!parsed.success) {
    throw new Error(`${label} "${name}" is invalid: ${parsed.error.issues[0]?.message ?? 'Use a safe file name without folders or reserved characters.'}`);
  }
  const ext = hyperBotFileExtension(parsed.data);
  if (!ext) {
    throw new Error(`${label} "${parsed.data}" must include a file extension.`);
  }
  if (MACRO_OFFICE_EXTENSIONS.has(ext)) {
    throw new Error(`Macro-enabled Office files (.${ext}) are not supported for security reasons.`);
  }
  if (LEGACY_OFFICE_EXTENSIONS.has(ext)) {
    throw new Error(`Legacy binary Office files (.${ext}) are not supported. Use .docx, .xlsx, or .pptx instead.`);
  }
  if (EXECUTABLE_EXTENSIONS.has(ext)) {
    throw new Error(`Executable or script file type (.${ext}) is not allowed as an artifact.`);
  }
  if (options.allowedExtensions?.length && !options.allowedExtensions.includes(ext)) {
    throw new Error(
      `${label} "${parsed.data}" has unsupported extension .${ext}. Expected: ${options.allowedExtensions.map(e => '.' + e).join(', ')}.`,
    );
  }
  return parsed.data;
}

/**
 * Walks a `DocumentSpec`, `PdfSpec`, or `PresentationSpec` and validates every embedded `image.path`.
 * Ensures specs can ONLY embed flat workspace image files (never arbitrary host filesystem paths).
 * Returns the deduplicated list of validated workspace image filenames to stage alongside the spec.
 */
export function hyperBotValidateArtifactImagePaths(
  spec: unknown,
  availableFiles?: ReadonlySet<string>,
): string[] {
  if (!isRecord(spec)) return [];
  const referenced = new Set<string>();
  const checkImage = (rawPath: unknown, context: string) => {
    if (typeof rawPath !== 'string' || !rawPath.trim()) {
      throw new Error(`${context}: image path must be a nonempty workspace file name.`);
    }
    const clean = hyperBotValidateArtifactFileName(rawPath, {
      allowedExtensions: HYPER_ARTIFACT_IMAGE_EXTENSIONS,
      label: `${context} image`,
    });
    if (availableFiles && !availableFiles.has(clean)) {
      throw new Error(`${context}: image "${clean}" was not found in the workspace folder.`);
    }
    referenced.add(clean);
  };

  if (Array.isArray(spec.blocks)) {
    for (const [index, block] of spec.blocks.entries()) {
      if (isRecord(block) && block.type === 'image') {
        checkImage(block.path, `Block #${index + 1}`);
      }
    }
  }

  if (Array.isArray(spec.slides)) {
    for (const [index, slide] of spec.slides.entries()) {
      if (isRecord(slide) && isRecord(slide.image)) {
        checkImage(slide.image.path, `Slide #${index + 1}`);
      }
    }
  }

  return [...referenced];
}

/** Enforces non-empty artifact output within Hyper-Bot's 16 MB per-file limit. */
export function hyperBotValidateArtifactSize(
  input: number | Uint8Array,
  limit = HYPER_BOT_FILE_BYTES,
): void {
  const size = typeof input === 'number' ? input : input.byteLength;
  if (!Number.isInteger(size) || size <= 0) {
    throw new Error('Generated artifact file is empty.');
  }
  if (size > limit) {
    const mb = Math.round(limit / (1024 * 1024));
    throw new Error(`Artifact exceeds the ${mb} MB file size limit.`);
  }
}
