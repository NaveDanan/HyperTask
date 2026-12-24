import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { HYPER_APP_SHEET_CELLS_IN, HYPER_APP_SHEET_CELLS_OUT, HYPER_APP_DOCUMENT_TEXT } from '@shared/HyperAppCapabilities/HyperAppDocumentsContract';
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
const scratch = () => readdirSync(tmpdir()).filter(name => name.startsWith('hyper-theatre-sheets-') && !dir.endsWith(name));

describe('hyperTheatreReadSheets', () => {
  it('reads attached .xlsx and .csv with the real worker, keeps a refusal, and leaves other files and no scratch folder', async () => {
    const before = scratch();
    const workbook = await xlsx([{ name: 'Costs', columns: ['Vendor', 'סכום', 'Paid on'], rows: [['Acme', 1200, '2026-03-01'], ['Globex', null, '2026-03-02']] }]);
    const files = await hyperTheatreReadSheets([
      { name: 'costs.xlsx', data: workbook },
      { name: 'people.csv', data: bytes('Full name,E-mail\r\nDana Levi,dana@example.com\r\n') },
      { name: 'notes.txt', data: bytes('not a sheet') },
      { name: 'broken.xlsx', data: bytes('this is not a workbook') },
    ], new AbortController().signal);
    expect(files).toEqual([
      { name: 'costs.xlsx', size: workbook.byteLength, sheets: [{ name: 'Costs', columns: ['Vendor', 'סכום', 'Paid on'], rows: [['Acme', 1200, '2026-03-01'], ['Globex', null, '2026-03-02']], rtl: false }] },
      { name: 'people.csv', size: 46, sheets: [{ name: 'people', columns: ['Full name', 'E-mail'], rows: [['Dana Levi', 'dana@example.com']], rtl: false }] },
      { name: 'broken.xlsx', size: 22, error: 'unreadableDocument' },
    ]);
    expect(hyperTheatreSheetColumns(files)).toEqual([
      { file: 'costs.xlsx', sheet: 'Costs', columns: ['Vendor', 'סכום', 'Paid on'] },
      { file: 'people.csv', sheet: 'people', columns: ['Full name', 'E-mail'] },
    ]);
    expect(scratch()).toEqual(before);
  }, 30000);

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
