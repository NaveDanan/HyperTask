import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { HYPER_APP_SHEET_CELLS_IN, HYPER_APP_SHEET_CELLS_OUT, HYPER_APP_DOCUMENT_TEXT } from '@shared/HyperAppCapabilities/HyperAppDocumentsContract';
import { HyperAppError } from '@shared/HyperAppCapabilities/HyperAppCapability';
import { hyperAppRunDocumentJob } from './HyperAppCapabilities/HyperAppDocuments';
import { hyperAppDocumentJob } from './HyperAppCapabilities/HyperAppDocumentWorker';
import { HYPER_THEATRE_SHEET_ROWS, hyperTheatreReadSheets, hyperTheatreSheetColumns } from './HyperTheatreSheets';

const dir = mkdtempSync(path.join(tmpdir(), 'hyper-theatre-sheets-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const limits = { cellsIn: HYPER_APP_SHEET_CELLS_IN, cellsOut: HYPER_APP_SHEET_CELLS_OUT, chars: 8 * 1024 * 1024, text: HYPER_APP_DOCUMENT_TEXT, html: 8 * 1024 * 1024 };

/** A real .xlsx made by the same worker the app uses. */
async function xlsx(sheets: { name: string; columns: string[]; rows: unknown[][]; rtl?: boolean }[]) {
  const output = path.join(dir, `made-${Math.random().toString(36).slice(2)}.xlsx`);
  const reply = await hyperAppDocumentJob({ op: 'makeSheet', output, format: 'xlsx', sheets, limits } as never);
  if (!reply.ok) throw new Error(reply.error);
  return new Uint8Array(readFileSync(output));
}
const bytes = (text: string) => new TextEncoder().encode(text);

describe('hyperTheatreReadSheets', () => {
  it('reads attached .xlsx and .csv with the real worker, keeps a refusal, and leaves other files and no scratch folder', async () => {
    // The real worker, watched for the scratch folder it reads from.
    const inputs: string[] = [];
    const run = ((job: { input: string }, signal: AbortSignal) => { inputs.push(job.input); return hyperAppRunDocumentJob(job as never, signal); }) as typeof hyperAppRunDocumentJob;
    const workbook = await xlsx([{ name: 'Costs', columns: ['Vendor', 'סכום', 'Paid on'], rows: [['Acme', 1200, '2026-03-01'], ['Globex', null, '2026-03-02']] }]);
    const files = await hyperTheatreReadSheets([
      { name: 'costs.xlsx', data: workbook },
      { name: 'people.csv', data: bytes('Full name,E-mail\r\nDana Levi,dana@example.com\r\n') },
      { name: 'notes.txt', data: bytes('not a sheet') },
      { name: 'broken.xlsx', data: bytes('this is not a workbook') },
    ], new AbortController().signal, run);
    expect(files).toEqual([
      { name: 'costs.xlsx', size: workbook.byteLength, sheets: [{ name: 'Costs', columns: ['Vendor', 'סכום', 'Paid on'], rows: [['Acme', 1200, '2026-03-01'], ['Globex', null, '2026-03-02']], rtl: false }] },
      { name: 'people.csv', size: 46, sheets: [{ name: 'people', columns: ['Full name', 'E-mail'], rows: [['Dana Levi', 'dana@example.com']], rtl: false }] },
      { name: 'broken.xlsx', size: 22, error: 'unreadableDocument' },
    ]);
    expect(hyperTheatreSheetColumns(files)).toEqual([
      { file: 'costs.xlsx', sheet: 'Costs', columns: ['Vendor', 'סכום', 'Paid on'] },
      { file: 'people.csv', sheet: 'people', columns: ['Full name', 'E-mail'] },
    ]);
    expect(inputs).toHaveLength(3);
    expect(inputs.some(input => existsSync(path.dirname(input)))).toBe(false);
  }, 30000);

  it('keeps the worker\'s refusal code, and a read that runs out of time answers timeout', async () => {
    const refuse = vi.fn(async () => { throw new HyperAppError('documentTooLarge'); });
    expect(await hyperTheatreReadSheets([{ name: 'big.csv', data: bytes('a') }], new AbortController().signal, refuse as never)).toEqual([{ name: 'big.csv', size: 1, error: 'documentTooLarge' }]);
    const slow = vi.fn(async () => { throw new DOMException('The operation timed out.', 'TimeoutError'); });
    expect(await hyperTheatreReadSheets([{ name: 'slow.csv', data: bytes('a') }], new AbortController().signal, slow as never)).toEqual([{ name: 'slow.csv', size: 1, error: 'timeout' }]);
  });

  it('gives the model whole column names and says how many columns it left out', () => {
    const long = 'How satisfied were you with the onboarding session you attended last week, on a scale of 1 to 5?';
    const columns = [long, ...Array.from({ length: 64 }, (_, index) => 'Q' + index)];
    expect(hyperTheatreSheetColumns([{ name: 'survey.xlsx', size: 1, sheets: [{ name: 'Answers', columns, rows: [], rtl: false }] }])).toEqual([
      { file: 'survey.xlsx', sheet: 'Answers', columns: columns.slice(0, 60), moreColumns: 5 },
    ]);
  });

  it(`keeps the first ${HYPER_THEATRE_SHEET_ROWS} rows of a long sheet`, async () => {
    const csv = 'n\r\n' + Array.from({ length: HYPER_THEATRE_SHEET_ROWS + 50 }, (_, index) => index).join('\r\n');
    const [file] = await hyperTheatreReadSheets([{ name: 'long.csv', data: bytes(csv) }], new AbortController().signal);
    expect(file!.sheets![0]!.rows).toHaveLength(HYPER_THEATRE_SHEET_ROWS);
  }, 30000);

  it('starts no worker without sheets and stops at a cancel without throwing', async () => {
    const run = vi.fn();
    expect(await hyperTheatreReadSheets([{ name: 'a.png', data: bytes('x') }], new AbortController().signal, run)).toEqual([]);
    expect(await hyperTheatreReadSheets(undefined, new AbortController().signal, run)).toEqual([]);
    expect(run).not.toHaveBeenCalled();
    const controller = new AbortController();
    const slow = vi.fn(async (_job: unknown, signal: AbortSignal) => { controller.abort(); signal.throwIfAborted(); return { sheets: [] }; });
    expect(await hyperTheatreReadSheets([{ name: 'a.csv', data: bytes('a') }, { name: 'b.csv', data: bytes('b') }], controller.signal, slow as never)).toEqual([]);
    expect(slow).toHaveBeenCalledTimes(1);
  });
});
