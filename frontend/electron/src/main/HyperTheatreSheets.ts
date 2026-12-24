import fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HyperAppError } from '@shared/HyperAppCapabilities/HyperAppCapability';
import { HYPER_APP_DOCUMENT_BYTES } from '@shared/HyperAppCapabilities/HyperAppDocumentsContract';
import type { HyperBotUpload } from '@shared/HyperBotFiles';
import { hyperAppRunDocumentJob } from './HyperAppCapabilities/HyperAppDocuments';

/** A sheet as `documents.readSheet` answers it: rows are arrays in column order. */
export interface HyperTheatreSheet { name: string; columns: string[]; rows: (string | number | boolean | null)[][]; rtl: boolean }
/** One attached spreadsheet, read before the rehearsal: its sheets, or the code the reader refused it with. */
export interface HyperTheatreSheetFile { name: string; size: number; sheets?: HyperTheatreSheet[]; error?: string }

/** The rehearsal keeps this many rows of each sheet: enough to render and import, small enough for four page loads. */
export const HYPER_THEATRE_SHEET_ROWS = 500;
const SHEET = /\.(?:xlsx|csv|tsv)$/i;
/** The real readSheet's time limit. */
const FILE_MS = 60_000;
/** The model gets at most this many column names per sheet, and the count of the rest. */
const PROMPT_COLUMNS = 60;

type Run = typeof hyperAppRunDocumentJob;

/**
 * Reads every attached .xlsx, .csv and .tsv with the real document worker, one at a time, so the rehearsal's
 * readSheet stand-in answers with the person's own columns and the model can be told them. Never rejects: a file
 * the worker refuses keeps its code, and a cancel or a failure of the whole step leaves what was read so far.
 */
export async function hyperTheatreReadSheets(uploads: HyperBotUpload[] | undefined, signal: AbortSignal, run: Run = hyperAppRunDocumentJob): Promise<HyperTheatreSheetFile[]> {
  const files = (uploads ?? []).filter(file => SHEET.test(file.name));
  if (!files.length) return [];
  const read: HyperTheatreSheetFile[] = [];
  let dir: string | undefined;
  try {
    dir = await fsp.mkdtemp(path.join(tmpdir(), 'hyper-theatre-sheets-'));
    for (const [index, file] of files.entries()) {
      if (signal.aborted) break;
      const size = file.data.byteLength;
      if (size > HYPER_APP_DOCUMENT_BYTES) { read.push({ name: file.name, size, error: 'tooLarge' }); continue; }
      const input = path.join(dir, String(index));
      try {
        await fsp.writeFile(input, file.data);
        const value = await run({ op: 'readSheet', input, name: file.name }, AbortSignal.any([signal, AbortSignal.timeout(FILE_MS)])) as { sheets: HyperTheatreSheet[] };
        read.push({ name: file.name, size, sheets: value.sheets.map(sheet => ({ ...sheet, rows: sheet.rows.slice(0, HYPER_THEATRE_SHEET_ROWS) })) });
      } catch (error) {
        if (signal.aborted) break;
        read.push({ name: file.name, size, error: error instanceof HyperAppError ? error.code : (error as { name?: unknown } | null)?.name === 'TimeoutError' ? 'timeout' : 'failed' });
      } finally { await fsp.rm(input, { force: true }).catch(() => {}); }
    }
  } catch { /* no scratch folder: the rehearsal falls back to the sample sheet */ }
  finally { if (dir) await fsp.rm(dir, { recursive: true, force: true }).catch(() => {}); }
  return read;
}

/**
 * What the model is told about each attached sheet: file, sheet and column names, whole (also for .xlsx, whose text
 * it never sees). A sheet wider than 60 columns lists the first 60 and says how many more there are.
 */
export function hyperTheatreSheetColumns(files: HyperTheatreSheetFile[]) {
  return files.flatMap(file => (file.sheets ?? []).map(sheet => ({
    file: file.name, sheet: sheet.name, columns: sheet.columns.slice(0, PROMPT_COLUMNS),
    ...(sheet.columns.length > PROMPT_COLUMNS ? { moreColumns: sheet.columns.length - PROMPT_COLUMNS } : {}),
  })));
}

/** Seed for the readSheet stand-in: `hyperAppMockScript({documents: hyperTheatreSheetSeed(files)})`. */
export const hyperTheatreSheetSeed = (files: HyperTheatreSheetFile[]) => ({ sheets: files });

