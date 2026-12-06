// Windows Live Microsoft Excel tools backed by Artifact Runtime COM automation.
// Artifact Runtime: Copyright (c) 2026 Artifact Runtime Contributors, MIT License.
// See resources/assets/licenses/Artifact-Runtime-MIT.txt.
//
// Offered to a bot only when its owner turned on "Allow this bot to control open Excel workbooks" (HyperBotConfig.liveExcel)
// and Excel is available here (hyperBotExcelLiveAvailability). The tools only list workbooks, read and write cell values or
// safe formulas, and save; they never run macros, VBA or shell commands, open or close workbooks, or quit Excel.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { HYPER_BOT_EXCEL_LIVE_TOOLS, type HyperBotsCardRow, type HyperBotsConnectionState } from '@shared/HyperBots';
import type { HyperArtifactBridge, HyperArtifactCliResult } from './HyperArtifactBridge';
import { hyperBotValidateLiveExcelValues } from './HyperBotArtifactValidation';
import { hyperBotsCoreVisible } from './HyperBotsCoreKit';
import { HyperBotsToolError, type HyperBotsBinding, type HyperBotsTool } from './HyperBotsRuntime';

export const HYPER_BOT_EXCEL_LIVE_TOOL_NAMES = HYPER_BOT_EXCEL_LIVE_TOOLS;
export type HyperBotExcelLiveToolName = typeof HYPER_BOT_EXCEL_LIVE_TOOLS[number];
export const HYPER_BOT_EXCEL_LIVE_WINDOWS_ONLY = 'Live Excel control needs desktop Microsoft Excel on Windows.';

const TOOL_LABELS: Record<HyperBotExcelLiveToolName, string> = {
  excel_live_list: 'List open Excel workbooks',
  excel_live_read: 'Read live Excel range',
  excel_live_write: 'Write live Excel range',
  excel_live_save: 'Save live Excel workbook',
};

/** Reads stay small enough for one tool result; Excel's own limits bound every address. */
export const HYPER_BOT_EXCEL_LIVE_MAX_READ_CELLS = 5_000;
const MAX_ROWS = 1_048_576;
const MAX_COLUMNS = 16_384;
const LIST_TIMEOUT_MS = 30_000;
const READ_TIMEOUT_MS = 45_000;
const WRITE_TIMEOUT_MS = 60_000;
/** Workbook types that can hold VBA: their own event macros may run when cells change or the file is saved. */
const MACRO_WORKBOOK = /\.(xlsm|xlsb|xls|xltm|xla|xlam)$/i;
/**
 * Failures that establish nothing was changed: the runtime never started (bridge), or the Artifact Runtime refused
 * before writing or saving (spreadsheets/live.py checks the workbook, sheet, range and values first). Any other failure
 * of a write or save, including a timeout, leaves the outcome unknown.
 */
const NOT_CHANGED = new Set([
  'runtime_missing', 'python_unavailable', 'spawn_failed', 'dependencies_missing', 'python_too_old', 'missing_dependency',
  'excel_not_running', 'workbook_not_found', 'ambiguous_workbook', 'invalid_workbook_selector', 'sheet_not_found', 'sheet_protected',
  'invalid_address', 'invalid_range_shape', 'invalid_cell_value', 'invalid_input', 'workbook_requires_save_as', 'workbook_changed',
]);

const A1_RANGE_RE = /^\$?[A-Za-z]{1,3}\$?[1-9][0-9]{0,6}(?::\$?[A-Za-z]{1,3}\$?[1-9][0-9]{0,6})?$/;
const CELL_RE = /^\$?([A-Za-z]{1,3})\$?([0-9]+)$/;
const columnName = (column: number) => {
  let name = '';
  for (let n = column; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
};

/**
 * Rows and columns of an A1 cell or rectangular range, or null when it is outside a worksheet. `address` is normalized
 * to top-left:bottom-right (C3:A1 is A1:C3), the form shown on cards and passed to Excel.
 */
export function hyperBotExcelRangeShape(range: string): { rows: number; columns: number; address: string } | null {
  if (!A1_RANGE_RE.test(range)) return null;
  const cells = range.split(':').map(cell => {
    const match = CELL_RE.exec(cell)!;
    const column = [...match[1]!.toUpperCase()].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0);
    return { column, row: Number(match[2]) };
  });
  if (cells.some(cell => cell.column > MAX_COLUMNS || cell.row > MAX_ROWS)) return null;
  const [first, last = first] = cells as [typeof cells[0], typeof cells[0]?];
  const top = Math.min(first.row, last.row), bottom = Math.max(first.row, last.row);
  const left = Math.min(first.column, last.column), right = Math.max(first.column, last.column);
  const start = columnName(left) + top, end = columnName(right) + bottom;
  return { rows: bottom - top + 1, columns: right - left + 1, address: cells.length === 1 ? start : `${start}:${end}` };
}

const NO_CONTROL = /^[^\x00-\x1f\x7f]+$/;
const selectorFields = {
  workbook: z.string().trim().min(1).max(260).regex(NO_CONTROL)
    .optional().describe('Exact open workbook name or full path from excel_live_list. Omit to use the active workbook.'),
  index: z.int().min(1).max(100).optional().describe('1-based open workbook index from excel_live_list (do not combine with workbook).'),
};
const sheetField = z.string().trim().min(1).max(31).regex(/^[^\\/*?:\[\]\x00-\x1f\x7f]+$/)
  .describe('Worksheet name exactly as excel_live_list shows it.');
const rangeField = z.string().trim().regex(A1_RANGE_RE, 'Use an A1 cell or rectangular range such as A1 or B4:C5.')
  .refine(range => hyperBotExcelRangeShape(range) !== null, 'The range is outside an Excel worksheet.');

function refineSelector(args: { workbook?: string; index?: number }, ctx: z.RefinementCtx) {
  if (args.workbook !== undefined && args.index !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['index'], message: 'Specify either workbook or index, not both.' });
  }
}

const ListArgs = z.strictObject({});
const SelectorParameters = z.strictObject(selectorFields);
const SelectorArgs = SelectorParameters.superRefine(refineSelector);

const ReadParameters = z.strictObject({
  sheet: sheetField,
  range: rangeField,
  headers: z.boolean().optional().describe('Treat the first row as headers (default true). Set false for data-only ranges.'),
  ...selectorFields,
});
const ReadArgs = ReadParameters.superRefine((args, ctx) => {
  refineSelector(args, ctx);
  const shape = hyperBotExcelRangeShape(args.range);
  if (shape && shape.rows * shape.columns > HYPER_BOT_EXCEL_LIVE_MAX_READ_CELLS) {
    ctx.addIssue({ code: 'custom', path: ['range'], message: `Read at most ${HYPER_BOT_EXCEL_LIVE_MAX_READ_CELLS} cells at a time; split the range.` });
  }
});

/** A formula is always explicit; a plain string is written as literal text (even "+1-212-555-0100" or "=x"). */
const FormulaCell = z.strictObject({
  formula: z.string().trim().min(2).max(8_000).startsWith('=', 'A formula starts with =.').describe('An Excel formula, e.g. "=SUM(B2:B5)".'),
});
const ScalarCell = z.union([
  z.string().max(4000).describe('Text, written exactly as given (never as a formula or a converted number).'),
  z.number().finite(), z.boolean(), z.null(), FormulaCell,
]);
const WriteParameters = z.strictObject({
  sheet: sheetField,
  range: rangeField,
  values: z.array(z.array(ScalarCell).min(1).max(48)).min(1).max(200)
    .describe('Rectangular 2D JSON array whose rows and columns match the target range exactly. Each cell is text, a number, a boolean, null (empty), or {"formula": "=..."}.'),
  ...selectorFields,
});
type WriteValue = z.output<typeof ScalarCell>;
const WriteArgs = WriteParameters.superRefine((args, ctx) => {
  refineSelector(args, ctx);
  const width = args.values[0]?.length ?? 0;
  if (args.values.some(row => row.length !== width)) {
    ctx.addIssue({ code: 'custom', path: ['values'], message: 'Every row in values must have the same number of columns.' });
    return;
  }
  const shape = hyperBotExcelRangeShape(args.range);
  if (shape && (shape.rows !== args.values.length || shape.columns !== width)) {
    ctx.addIssue({ code: 'custom', path: ['values'], message: `Range ${shape.address} needs ${shape.rows} row(s) of ${shape.columns} value(s); values has ${args.values.length} row(s) of ${width}.` });
  }
  try {
    hyperBotValidateLiveExcelValues(args.values);
  } catch (error) {
    ctx.addIssue({ code: 'custom', path: ['values'], message: error instanceof Error ? error.message : 'Unsafe Excel formula.' });
  }
});

interface LiveWorkbookInfo {
  name: string;
  path: string | null;
  index: number;
  saved: boolean;
  active: boolean;
  /** AutoSave (OneDrive / SharePoint): every change is saved to the file right away. */
  autosave: boolean;
  sheets: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** `--name=value`: a workbook or sheet name can never be read as another command-line option. */
const option = (name: string, value: string | number) => `--${name}=${value}`;

function selectorArgs(input: { workbook?: string; index?: number }): string[] {
  const args: string[] = [];
  if (input.workbook !== undefined) args.push(option('workbook', input.workbook));
  if (input.index !== undefined) args.push(option('index', input.index));
  return args;
}
/** A change names its workbook by exact name and full path (empty for a workbook never saved); Excel matches both or refuses. */
const identityArgs = (book: Pick<LiveWorkbookInfo, 'name' | 'path'>) => [option('workbook', book.name), option('path', book.path ?? '')];

/** The identity the runtime acts on: the full path of a saved workbook, the name of an unsaved one. */
const identity = (book: Pick<LiveWorkbookInfo, 'name' | 'path'>) => book.path ?? book.name;
const sameWorkbook = (a: Pick<LiveWorkbookInfo, 'name' | 'path'>, b: unknown) =>
  isRecord(b) && String(b.name ?? '') === a.name && (typeof b.path === 'string' ? b.path : null) === a.path;

/** A name from Excel on a card: invisible and bidi characters are shown as escapes. */
const visible = (text: string) => hyperBotsCoreVisible(text);

function previewCell(cell: WriteValue): string {
  if (cell !== null && typeof cell === 'object') return `formula ${visible(cell.formula)}`;
  return typeof cell === 'string' ? visible(JSON.stringify(cell)) : JSON.stringify(cell);
}
const PREVIEW_ROWS = 8;
const PREVIEW_CHARS = 1500;
/** Most characters the folded "every value" row holds (an approval card row keeps 20,000). */
const ALL_VALUES_CHARS = 19_000;
/** The first rows, cut at PREVIEW_CHARS; how many rows it leaves out is said on its own row, never inside this text. */
const previewText = (values: WriteValue[][]) => values.slice(0, PREVIEW_ROWS).map(row => row.map(previewCell).join(', ')).join('\n');
function previewValues(values: WriteValue[][]): string {
  const joined = previewText(values);
  return joined.length > PREVIEW_CHARS ? joined.slice(0, PREVIEW_CHARS) + '…' : joined;
}
/** Whether the preview leaves something out: rows past the first PREVIEW_ROWS, or text past PREVIEW_CHARS. */
const previewPartial = (values: WriteValue[][]) => values.length > PREVIEW_ROWS || previewText(values).length > PREVIEW_CHARS;
/** The rows and columns written and how many rows the preview leaves out, kept apart so a long preview never hides it. */
function valuesCount(values: WriteValue[][]): string {
  const rows = values.length, columns = values[0]?.length ?? 0;
  const size = `${rows} row${rows === 1 ? '' : 's'} × ${columns} column${columns === 1 ? '' : 's'}`;
  const shown = Math.min(rows, PREVIEW_ROWS);
  const cut = previewText(values).length > PREVIEW_CHARS ? '; the preview is shortened' : '';
  return rows > shown ? `${size}: the preview shows the first ${shown}; ${rows - shown} more row${rows - shown === 1 ? '' : 's'} not shown${cut}` : `${size}${cut}`;
}
/** Every value, row by row, folded on the card for the owner to open. Values too long for the card are named, not cut silently. */
function allValues(values: WriteValue[][]): string | null {
  if (!previewPartial(values)) return null;
  const text = values.map((row, index) => `${index + 1}: ${row.map(previewCell).join(', ')}`).join('\n');
  return text.length > ALL_VALUES_CHARS
    ? text.slice(0, ALL_VALUES_CHARS) + `…\n(${text.length - ALL_VALUES_CHARS} more characters: the full call is under Details)`
    : text;
}

async function listWorkbooks(bridge: HyperArtifactBridge, signal: AbortSignal): Promise<LiveWorkbookInfo[]> {
  const listed = await bridge.runArtifactCli(['excel', 'list'], { cwd: os.tmpdir(), signal, timeoutMs: LIST_TIMEOUT_MS });
  if (!listed.ok) throw new HyperBotsToolError('refused', listed.error);
  return (Array.isArray(listed.data.workbooks) ? listed.data.workbooks : [])
    .filter(isRecord)
    .map(row => ({
      name: String(row.name ?? ''),
      path: typeof row.path === 'string' && row.path ? row.path : null,
      index: Number(row.index ?? 0),
      saved: Boolean(row.saved),
      active: Boolean(row.active),
      autosave: row.autosave === true,
      sheets: Array.isArray(row.sheets) ? row.sheets.map(String) : [],
    }));
}

/** Matches the way the call names its workbook, but only exactly: a partial name never selects a workbook to change. */
async function resolveOpenWorkbook(
  bridge: HyperArtifactBridge,
  selector: { workbook?: string; index?: number },
  signal: AbortSignal,
): Promise<LiveWorkbookInfo> {
  const books = await listWorkbooks(bridge, signal);
  if (!books.length) {
    throw new HyperBotsToolError('refused', 'Microsoft Excel has no open workbooks.');
  }
  if (selector.index !== undefined) {
    const match = books.find(book => book.index === selector.index);
    if (!match) throw new HyperBotsToolError('refused', `No open Excel workbook at index ${selector.index}.`);
    return match;
  }
  if (selector.workbook !== undefined) {
    const query = selector.workbook.trim().toLowerCase();
    const matches = books.filter(book => book.name.toLowerCase() === query || book.path?.toLowerCase() === query);
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) {
      throw new HyperBotsToolError('refused', `Workbook "${selector.workbook}" matches multiple open workbooks. Use a 1-based index.`);
    }
    throw new HyperBotsToolError('refused', `No open Excel workbook is named "${selector.workbook}". Call excel_live_list and use an exact name or index.`);
  }
  const active = books.find(book => book.active);
  if (!active) throw new HyperBotsToolError('refused', 'Excel has no active workbook.');
  return active;
}

function worksheetIn(book: LiveWorkbookInfo, sheet: string): string {
  const found = book.sheets.find(name => name.toLowerCase() === sheet.toLowerCase());
  if (!found) throw new HyperBotsToolError('refused', `Workbook "${book.name}" has no worksheet named "${sheet}".`);
  return found;
}

/** Runtime installs started by hyperBotExcelLivePrepare, and the last one's failure, per bridge (one bridge per app). */
const preparing = new WeakMap<object, Promise<HyperBotsConnectionState>>();
const prepareFailures = new WeakMap<object, string>();

/**
 * Whether bots can drive Excel on this PC: Windows, the Artifact Runtime, desktop Excel and pywin32. Shown under the
 * Bot settings switch and checked before the tools are offered; the result is cached with the runtime's doctor check.
 * `install: false` (the status probe) never starts the one-time Python environment install; saving a bot with the switch
 * on (hyperBotExcelLivePrepare) or a chat with the switch on does.
 */
export async function hyperBotExcelLiveAvailability(
  bridge: Pick<HyperArtifactBridge, 'doctor' | 'runner'>,
  options: { platform?: NodeJS.Platform; signal?: AbortSignal; install?: boolean; force?: boolean } = {},
): Promise<HyperBotsConnectionState> {
  if ((options.platform ?? process.platform) !== 'win32') return { ready: false, problem: HYPER_BOT_EXCEL_LIVE_WINDOWS_ONLY };
  try {
    if (options.install === false && bridge.runner()?.setupArgs) {
      if (preparing.has(bridge)) return { ready: false, problem: 'Installing the Artifact Runtime for Excel. The first install can take a few minutes.' };
      const failure = prepareFailures.get(bridge);
      return { ready: false, problem: failure ?? 'The Artifact Runtime is not set up yet. It installs when you save a bot with this switch on.' };
    }
    const doctor = await bridge.doctor({ signal: options.signal, ...(options.force && { force: true }) });
    if (!doctor.available) return { ready: false, problem: `Live Excel control needs the Artifact Runtime. ${doctor.reason ?? ''}`.trim() };
    const excel = doctor.capabilities?.office?.excel;
    if (!excel?.executable) return { ready: false, problem: 'Desktop Microsoft Excel was not found on this PC.' };
    if (!excel.pywin32) return { ready: false, problem: 'Live Excel control needs pywin32 in the Artifact Runtime environment.' };
    return { ready: true, detail: 'Desktop Microsoft Excel is available' };
  } catch (error) {
    return { ready: false, problem: `Could not check for Microsoft Excel: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/**
 * Installs the Artifact Runtime when it is not set up yet and checks for Excel: for a bot saved with the live Excel
 * switch on (`retry`: a fresh check, so a failure a moment ago is tried again at once) and for each chat with the
 * switch on. Calls during an install share it; while it runs the status probe says it is installing, and a failed
 * install is shown there until the next try.
 */
export function hyperBotExcelLivePrepare(
  bridge: Pick<HyperArtifactBridge, 'doctor' | 'runner'> & Partial<Pick<HyperArtifactBridge, 'doctorCached'>>,
  options: { platform?: NodeJS.Platform; retry?: boolean; signal?: AbortSignal } = {},
): Promise<HyperBotsConnectionState> {
  let run = preparing.get(bridge);
  if (!run) {
    // Only an install changes what the status probe shows (installing, then ready or the failure), so only an install
    // tells listeners; a plain check of a ready runtime, as in every chat step, never makes them check connections again.
    // A check the runtime answers from its cached result (a failed install a moment ago) starts no install either.
    const installs = !!bridge.runner()?.setupArgs && (!!options.retry || !bridge.doctorCached?.());
    const started = hyperBotExcelLiveAvailability(bridge, { platform: options.platform, force: options.retry }).then(state => {
      if (state.ready) prepareFailures.delete(bridge);
      else prepareFailures.set(bridge, state.problem);
      return state;
    }).finally(() => {
      preparing.delete(bridge);
      if (installs) notifyExcelLiveChange();
    });
    preparing.set(bridge, started);
    if (installs) notifyExcelLiveChange();
    run = started;
  }
  const signal = options.signal;
  if (!signal) return run;
  // A cancelled chat stops waiting; the install itself goes on, shared with whoever asks next. The abort listener goes
  // once the wait ends either way, so a long-lived signal never collects one per check.
  let cancelled = (): void => {};
  const cancelledWait = new Promise<HyperBotsConnectionState>(resolve => {
    cancelled = () => resolve({ ready: false, problem: 'Live Excel check was cancelled.' });
    if (signal.aborted) cancelled();
    else signal.addEventListener('abort', cancelled, { once: true });
  });
  return Promise.race([run, cancelledWait]).finally(() => signal.removeEventListener('abort', cancelled));
}

const excelLiveListeners = new Set<() => void>();
function notifyExcelLiveChange() {
  for (const listener of excelLiveListeners) {
    try { listener(); } catch { /* one listener never stops the others */ }
  }
}
/** Called when an Artifact Runtime install for live Excel starts or ends, so the switch's status is checked again. */
export function onHyperBotExcelLiveChange(listener: () => void): () => void {
  excelLiveListeners.add(listener);
  return () => { excelLiveListeners.delete(listener); };
}

type RunOptions = Parameters<HyperBotsTool['run']>[3];

export function hyperBotExcelLiveTools(
  bridge: HyperArtifactBridge,
  options: { platform?: NodeJS.Platform } = {},
): HyperBotsTool[] {
  const platform = options.platform ?? process.platform;

  const ensureWindows = () => {
    if (platform !== 'win32') throw new HyperBotsToolError('refused', HYPER_BOT_EXCEL_LIVE_WINDOWS_ONLY);
  };

  const parseWith = <S extends z.ZodType>(schema: S, args: unknown): z.output<S> => {
    const parsed = schema.safeParse(args);
    if (!parsed.success) throw new HyperBotsToolError('args', parsed.error.issues.map(issue => issue.message).join(' '));
    return parsed.data;
  };

  /** Tracks whether the Excel helper that changes the workbook was started, so a failure reports the right outcome. */
  type Effect = { launched: boolean };
  const liveTool = <S extends z.ZodType>(
    name: HyperBotExcelLiveToolName,
    description: string,
    schema: S,
    perform: (args: z.output<S>, signal: AbortSignal, fingerprint: string | null | undefined, effect: Effect, options: RunOptions) => Promise<unknown>,
    opts: { parameters?: z.ZodType; bind?: (args: z.output<S>, signal: AbortSignal) => Promise<HyperBotsBinding> } = {},
  ): HyperBotsTool => ({
    name,
    access: name === 'excel_live_list' || name === 'excel_live_read' ? 'read' : 'write',
    description,
    parameters: z.toJSONSchema(opts.parameters ?? schema, { target: 'draft-7', io: 'input' }) as Record<string, unknown>,
    parse: args => parseWith(schema, args),
    summarize: args => {
      const base = TOOL_LABELS[name];
      if (isRecord(args)) {
        const parts = [args.workbook, args.sheet, typeof args.range === 'string' ? hyperBotExcelRangeShape(args.range)?.address ?? args.range : undefined]
          .filter((part): part is string => typeof part === 'string').map(visible);
        if (typeof args.index === 'number') parts.unshift(`workbook #${args.index}`);
        if (parts.length) return `${base} · ${parts.join(' / ')}`;
      }
      return base;
    },
    ...(opts.bind && {
      bind: async (args: unknown, signal: AbortSignal) => {
        signal.throwIfAborted();
        ensureWindows();
        return opts.bind!(parseWith(schema, args), signal);
      },
    }),
    async run(args, signal, fingerprint, runOptions) {
      ensureWindows();
      const effect: Effect = { launched: false };
      try {
        if (signal.aborted) throw new HyperBotsToolError('refused', 'The request was stopped before Excel was changed.');
        return await perform(parseWith(schema, args), signal, fingerprint, effect, runOptions);
      } catch (error) {
        // Stopped (the owner turned live Excel off, or the request ended): nothing changed unless the helper was started.
        if (signal.aborted) {
          if (effect.launched) throw new HyperBotsToolError('transport', 'Live Excel control was stopped while Excel was changing the workbook; check it in Excel.');
          throw new HyperBotsToolError('refused', 'Live Excel control was turned off or the request was stopped before Excel was changed; nothing was changed.');
        }
        if (error instanceof HyperBotsToolError) throw error;
        throw new HyperBotsToolError(effect.launched ? 'transport' : 'refused', error instanceof Error ? error.message : 'Live Excel operation failed.');
      }
    },
  });

  /**
   * Runs the Excel helper that changes a workbook: the runtime's last check first (the bot's live Excel switch), then the
   * helper. A failure Excel reports before changing anything is a refusal; any other failure (timeout, a write Excel
   * stopped partway, the helper ending unexpectedly) leaves the outcome unknown.
   */
  const change = async (cliArgs: string[], cwd: string, signal: AbortSignal, effect: Effect, options: RunOptions, action: string) => {
    options?.beforeEffect?.();
    signal.throwIfAborted();
    effect.launched = true;
    const res: HyperArtifactCliResult = await bridge.runArtifactCli(cliArgs, { cwd, signal, timeoutMs: WRITE_TIMEOUT_MS });
    if (res.ok) return res.data;
    if (NOT_CHANGED.has(res.code)) throw new HyperBotsToolError('refused', `${res.error} Nothing was ${action}.`);
    throw new HyperBotsToolError('transport', `Excel may have ${action === 'saved' ? 'saved the workbook' : 'changed some cells'} before it stopped: ${res.error} Check the workbook in Excel.`);
  };

  // Versioned: approvals of the earlier form (strings starting with = were formulas, an inline save) never match.
  const writeFingerprint = (book: LiveWorkbookInfo, sheet: string, args: z.output<typeof WriteArgs>) =>
    createHash('sha256')
      .update(JSON.stringify(['excel_live_write/2', book.name, book.path, book.autosave, sheet, hyperBotExcelRangeShape(args.range)?.address, args.values]))
      .digest('hex');

  // The saved state is bound: a card that said "Already saved" never saves edits made after the approval.
  const saveFingerprint = (book: LiveWorkbookInfo) =>
    createHash('sha256').update(JSON.stringify(['excel_live_save/2', book.name, book.path, book.saved, book.autosave])).digest('hex');

  const workbookRows = (book: LiveWorkbookInfo): HyperBotsCardRow[] => [
    { label: 'Workbook', value: book.path ? `${visible(book.name)} (${visible(book.path)})` : `${visible(book.name)} (not saved to a file yet)` },
    ...(MACRO_WORKBOOK.test(book.path ?? book.name)
      ? [{ label: 'Macros', value: 'This workbook type can contain macros; its own event macros may run when it changes.', tone: 'warning' as const }]
      : []),
  ];

  /** An approved write or save acts only on the workbook the owner saw: same name and full path as when approved. */
  const approvedWorkbook = async (selector: { workbook?: string; index?: number }, signal: AbortSignal, fingerprint: string | null | undefined, expected: (book: LiveWorkbookInfo) => string) => {
    if (!fingerprint) throw new HyperBotsToolError('refused', 'Changing an open Excel workbook needs the owner\'s approval of that workbook.');
    const book = await resolveOpenWorkbook(bridge, selector, signal);
    if (expected(book) !== fingerprint) {
      throw new HyperBotsToolError('refused', 'The target Excel workbook changed after approval; nothing was changed.');
    }
    return book;
  };

  const checkResult = (book: LiveWorkbookInfo, data: Record<string, unknown>) => {
    if (!sameWorkbook(book, data.workbook)) {
      throw new HyperBotsToolError('transport', `Excel reported a different workbook than "${identity(book)}". Check your open workbooks.`);
    }
    return data;
  };

  return [
    liveTool(
      'excel_live_list',
      'List all workbooks currently open in desktop Microsoft Excel on Windows, including each workbook\'s name, full path, 1-based index, saved status, AutoSave, active flag, and sheet names.',
      ListArgs,
      async (_args, signal) => {
        const res = await bridge.runArtifactCli(['excel', 'list'], { cwd: os.tmpdir(), signal, timeoutMs: LIST_TIMEOUT_MS });
        if (!res.ok) throw new HyperBotsToolError('refused', res.error);
        return res.data;
      },
    ),

    liveTool(
      'excel_live_read',
      `Read displayed values, formulas, and number formats from a rectangular A1 range (at most ${HYPER_BOT_EXCEL_LIVE_MAX_READ_CELLS} cells) in a workbook currently open in Microsoft Excel on Windows.`,
      ReadArgs,
      async (args, signal) => {
        const cliArgs = ['excel', 'read', option('sheet', args.sheet), option('range', hyperBotExcelRangeShape(args.range)!.address), ...selectorArgs(args)];
        if (args.headers === false) cliArgs.push('--no-headers');
        const res = await bridge.runArtifactCli(cliArgs, { cwd: os.tmpdir(), signal, timeoutMs: READ_TIMEOUT_MS });
        if (!res.ok) throw new HyperBotsToolError('refused', res.error);
        return res.data;
      },
      { parameters: ReadParameters },
    ),

    liveTool(
      'excel_live_write',
      'Write a rectangular 2D matrix into an A1 range of a workbook currently open in Microsoft Excel on Windows. Text is written exactly as given; a formula must be {"formula": "=..."} with only safe standard functions. Name the workbook exactly (from excel_live_list), read the range first, and expect owner approval. This never saves the file: use excel_live_save when the owner asks.',
      WriteArgs,
      async (args, signal, fingerprint, effect, runOptions) => {
        const shape = hyperBotExcelRangeShape(args.range)!;
        const book = await approvedWorkbook(args, signal, fingerprint, current => writeFingerprint(current, worksheetIn(current, args.sheet), args));
        const tempDir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hypertask-excel-live-'));
        try {
          const valuesPath = path.join(tempDir, 'values.json');
          fs.writeFileSync(valuesPath, JSON.stringify(args.values), 'utf8');
          const data = await change([
            'excel', 'write',
            option('sheet', worksheetIn(book, args.sheet)),
            option('range', shape.address),
            option('values', valuesPath),
            ...identityArgs(book),
          ], tempDir, signal, effect, runOptions, 'written');
          return checkResult(book, data);
        } finally {
          try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
        }
      },
      {
        parameters: WriteParameters,
        bind: async (args, signal) => {
          const book = await resolveOpenWorkbook(bridge, args, signal);
          const sheet = worksheetIn(book, args.sheet);
          const shape = hyperBotExcelRangeShape(args.range)!;
          const formulas = args.values.flat().filter(cell => cell !== null && typeof cell === 'object').length;
          const card: HyperBotsCardRow[] = [
            ...workbookRows(book),
            { label: 'Sheet', value: visible(sheet) },
            { label: 'Range', value: `${shape.address} (${shape.rows * shape.columns} cell${shape.rows * shape.columns === 1 ? '' : 's'})` },
            ...(formulas ? [{ label: 'Formulas', value: `${formulas} cell${formulas === 1 ? '' : 's'} get a formula (marked "formula" below); all other text is written as plain text.` }] : []),
            book.autosave
              ? { label: 'Saving', value: 'AutoSave is on for this workbook: the change is saved to the file right away.', tone: 'warning' as const }
              : { label: 'Saving', value: 'Not saved: the workbook stays open with unsaved edits.' },
            { label: 'Values', value: previewValues(args.values), long: true },
          ];
          // The counts sit on their own row, outside the preview, so a long preview can never cut them off; every value
          // is on a folded row the owner can open.
          const all = allValues(args.values);
          card.splice(card.length - 1, 0, { id: 'excel-size', label: 'Size', value: valuesCount(args.values) });
          if (all !== null) card.push({ id: 'excel-all-values', label: 'All values', value: all, long: true, folded: true });
          return { destination: `Excel · ${visible(book.name)} · ${visible(sheet)}!${shape.address}`, fingerprint: writeFingerprint(book, sheet, args), card };
        },
      },
    ),

    liveTool(
      'excel_live_save',
      'Save an open workbook to disk in Microsoft Excel on Windows. Use ONLY when the owner explicitly asks to save.',
      SelectorArgs,
      async (args, signal, fingerprint, effect, runOptions) => {
        const book = await approvedWorkbook(args, signal, fingerprint, saveFingerprint);
        // Excel refuses to save when a workbook the card showed as saved has changes made after the approval.
        const data = await change(['excel', 'save', ...identityArgs(book), ...(book.saved ? ['--expect-saved'] : [])], os.tmpdir(), signal, effect, runOptions, 'saved');
        return checkResult(book, data);
      },
      {
        parameters: SelectorParameters,
        bind: async (args, signal) => {
          const book = await resolveOpenWorkbook(bridge, args, signal);
          if (!book.path) throw new HyperBotsToolError('refused', `"${visible(book.name)}" was never saved to a file. Ask the owner to save it in Excel first.`);
          const card: HyperBotsCardRow[] = [
            ...workbookRows(book),
            { label: 'Pending changes', value: book.saved ? 'Already saved' : 'Has unsaved changes (all of them are saved)', ...(!book.saved && { tone: 'warning' as const }) },
            ...(book.autosave ? [{ label: 'AutoSave', value: 'On: Excel already saves changes to the file as they are made.' }] : []),
          ];
          return { destination: `Excel · ${visible(book.name)}`, fingerprint: saveFingerprint(book), card };
        },
      },
    ),
  ];
}
