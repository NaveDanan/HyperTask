import { describe, expect, it, vi } from 'vitest';
import { HYPER_BOTS_TOOLS } from '@shared/HyperBots';
import type { HyperArtifactBridge, HyperArtifactCliResult, HyperArtifactDoctorResult } from './HyperArtifactBridge';
import { HYPER_BOT_EXCEL_LIVE_TOOL_NAMES, hyperBotExcelLiveAvailability, hyperBotExcelLivePrepare, hyperBotExcelLiveTools, hyperBotExcelRangeShape, onHyperBotExcelLiveChange } from './HyperBotExcelLiveTools';

const signal = new AbortController().signal;

function createMockBridge(handler: (args: readonly string[]) => HyperArtifactCliResult): HyperArtifactBridge {
  return {
    runArtifactCli: vi.fn(async (args: readonly string[]) => handler(args)),
  } as unknown as HyperArtifactBridge;
}
const okResult = (data: Record<string, unknown> = {}): HyperArtifactCliResult => ({ ok: true, data, stdout: '{}', stderr: '', exitCode: 0 });

describe('hyperBotExcelLiveTools', () => {
  it('registers list, read, write and save with clean JSON Schemas; writes need an explicit Allow in the catalog', () => {
    const tools = hyperBotExcelLiveTools(createMockBridge(() => okResult()), { platform: 'win32' });
    expect(tools.map(t => t.name)).toEqual([...HYPER_BOT_EXCEL_LIVE_TOOL_NAMES]);
    expect(tools.map(t => t.access)).toEqual(['read', 'read', 'write', 'write']);
    for (const tool of tools) expect(HYPER_BOTS_TOOLS[tool.name].access).toBe(tool.access);
    expect(HYPER_BOTS_TOOLS.excel_live_write.requiresExplicitAllow).toBe(true);
    expect(HYPER_BOTS_TOOLS.excel_live_save.requiresExplicitAllow).toBe(true);
    expect(tools.some(t => (t.name as string) === 'excel_live_recalc')).toBe(false);

    const patterns: string[] = [];
    const collect = (value: unknown) => {
      if (!value || typeof value !== 'object') return;
      for (const [key, entry] of Object.entries(value)) {
        if (key === 'pattern' && typeof entry === 'string') patterns.push(entry);
        else collect(entry);
      }
    };
    for (const tool of tools) collect(tool.parameters);
    for (const pattern of patterns) {
      expect(pattern).not.toMatch(/\[\^?(?:\\.|[^\]\\])*(?<!\\)\[/);
    }
  });

  it('refuses cleanly on non-Windows platforms', async () => {
    const tools = hyperBotExcelLiveTools(createMockBridge(() => okResult()), { platform: 'linux' });
    const listTool = tools.find(t => t.name === 'excel_live_list')!;
    await expect(listTool.run({}, signal)).rejects.toThrow(/Windows/i);
    await expect(tools.find(t => t.name === 'excel_live_write')!.bind!({ sheet: 'S', range: 'A1', values: [[1]] }, signal)).rejects.toThrow(/Windows/i);
  });

  it('reports clearly whether desktop Excel can be driven here', async () => {
    const doctor = (result: Partial<HyperArtifactDoctorResult>) => ({
      doctor: vi.fn(async () => ({ ok: true, available: true, runtimeDir: 'r', ...result }) as HyperArtifactDoctorResult),
      runner: vi.fn(() => ({ label: 'python', command: 'python', argsPrefix: [] })),
    });
    expect(await hyperBotExcelLiveAvailability(doctor({}), { platform: 'darwin' })).toEqual({ ready: false, problem: expect.stringMatching(/Excel on Windows/) });
    expect(await hyperBotExcelLiveAvailability(doctor({ available: false, reason: 'Install uv.' }), { platform: 'win32' })).toEqual({ ready: false, problem: expect.stringMatching(/Artifact Runtime\. Install uv\./) });
    const office = (excel: { executable: string | null; pywin32: boolean }) => ({ capabilities: { docx: [], pdf: [], pptx: [], xlsx: [], office: { excel: { ...excel, usable: false } } } });
    expect(await hyperBotExcelLiveAvailability(doctor(office({ executable: null, pywin32: true })), { platform: 'win32' })).toEqual({ ready: false, problem: 'Desktop Microsoft Excel was not found on this PC.' });
    expect(await hyperBotExcelLiveAvailability(doctor(office({ executable: 'EXCEL.EXE', pywin32: false })), { platform: 'win32' })).toMatchObject({ ready: false, problem: expect.stringMatching(/pywin32/) });
    expect(await hyperBotExcelLiveAvailability(doctor(office({ executable: 'EXCEL.EXE', pywin32: true })), { platform: 'win32' })).toMatchObject({ ready: true });

    // The status probe never starts the one-time Python environment install.
    const unsynced = { ...doctor({}), runner: vi.fn(() => ({ label: 'uv run', command: 'uv', argsPrefix: [], setupArgs: ['sync'] })) };
    expect(await hyperBotExcelLiveAvailability(unsynced, { platform: 'win32', install: false })).toMatchObject({ ready: false, problem: expect.stringMatching(/not set up yet/) });
    expect(unsynced.doctor).not.toHaveBeenCalled();
  });

  it('installs the runtime when asked to prepare, shows the install and its failure in the status, and shares one install', async () => {
    let finish!: (value: HyperArtifactDoctorResult) => void;
    let synced = false;
    const bridge = {
      doctor: vi.fn(() => new Promise<HyperArtifactDoctorResult>(resolve => { finish = resolve; })),
      runner: vi.fn(() => ({ label: 'uv run', command: 'uv', argsPrefix: [], ...(!synced && { setupArgs: ['sync'] }) })),
    };
    const changes = vi.fn();
    const stop = onHyperBotExcelLiveChange(changes);
    const first = hyperBotExcelLivePrepare(bridge, { platform: 'win32' });
    expect(hyperBotExcelLivePrepare(bridge, { platform: 'win32' })).toBe(first);
    expect(changes).toHaveBeenCalledTimes(1);
    expect(await hyperBotExcelLiveAvailability(bridge, { platform: 'win32', install: false })).toEqual({ ready: false, problem: expect.stringMatching(/^Installing the Artifact Runtime/) });
    await vi.waitFor(() => expect(bridge.doctor).toHaveBeenCalledTimes(1));
    finish({ ok: false, available: false, runtimeDir: 'r', reason: 'uv sync failed: no network.' });
    expect(await first).toEqual({ ready: false, problem: expect.stringMatching(/no network/) });
    expect(changes).toHaveBeenCalledTimes(2);
    // The failure stays visible until a later install works.
    expect(await hyperBotExcelLiveAvailability(bridge, { platform: 'win32', install: false })).toEqual({ ready: false, problem: expect.stringMatching(/no network/) });
    // Saving again retries at once: the runtime's cached check of the failure is bypassed.
    const again = hyperBotExcelLivePrepare(bridge, { platform: 'win32', retry: true });
    expect(again).not.toBe(first);
    await vi.waitFor(() => expect(bridge.doctor).toHaveBeenCalledTimes(2));
    expect(bridge.doctor).toHaveBeenLastCalledWith(expect.objectContaining({ force: true }));
    synced = true;
    finish({ ok: true, available: true, runtimeDir: 'r', capabilities: { docx: [], pdf: [], pptx: [], xlsx: [], office: { excel: { executable: 'EXCEL.EXE', pywin32: true, usable: true } } } } as HyperArtifactDoctorResult);
    expect(await again).toMatchObject({ ready: true });
    expect(changes).toHaveBeenCalledTimes(4);
    // A check of a ready runtime (every chat step) tells nobody; a cancelled chat stops waiting.
    const check = hyperBotExcelLivePrepare(bridge, { platform: 'win32' });
    finish({ ok: true, available: true, runtimeDir: 'r', capabilities: { docx: [], pdf: [], pptx: [], xlsx: [], office: { excel: { executable: 'EXCEL.EXE', pywin32: true, usable: true } } } } as HyperArtifactDoctorResult);
    expect(await check).toMatchObject({ ready: true });
    expect(changes).toHaveBeenCalledTimes(4);
    // A check that ends on its own takes its abort listener off the chat's signal, which lives on for later checks.
    const lasting = new AbortController();
    const added = vi.spyOn(lasting.signal, 'addEventListener'), removed = vi.spyOn(lasting.signal, 'removeEventListener');
    const settled = hyperBotExcelLivePrepare(bridge, { platform: 'win32', signal: lasting.signal });
    finish({ ok: true, available: true, runtimeDir: 'r', capabilities: { docx: [], pdf: [], pptx: [], xlsx: [], office: { excel: { executable: 'EXCEL.EXE', pywin32: true, usable: true } } } } as HyperArtifactDoctorResult);
    expect(await settled).toMatchObject({ ready: true });
    expect(added).toHaveBeenCalledTimes(1);
    expect(removed).toHaveBeenCalledWith('abort', added.mock.calls[0]![1]);
    const abort = new AbortController();
    const waiting = hyperBotExcelLivePrepare(bridge, { platform: 'win32', signal: abort.signal });
    abort.abort();
    expect(await waiting).toEqual({ ready: false, problem: expect.stringMatching(/cancelled/) });
    finish({ ok: true, available: true, runtimeDir: 'r', capabilities: { docx: [], pdf: [], pptx: [], xlsx: [], office: { excel: { executable: 'EXCEL.EXE', pywin32: true, usable: true } } } } as HyperArtifactDoctorResult);
    await new Promise(resolve => setTimeout(resolve, 0));
    stop();
    synced = false;
    expect(await hyperBotExcelLiveAvailability(bridge, { platform: 'win32', install: false })).toEqual({ ready: false, problem: expect.stringMatching(/not set up yet\. It installs when you save a bot with this switch on/) });
  });

  it('tells listeners only about an install that really runs, not about chat checks answered from the cached failure', async () => {
    let cached = false;
    const failed = { ok: false, available: false, runtimeDir: 'r', reason: 'uv sync failed: no network.' } as HyperArtifactDoctorResult;
    const bridge = {
      doctor: vi.fn(async () => { cached = true; return failed; }),
      runner: vi.fn(() => ({ label: 'uv run', command: 'uv', argsPrefix: [], setupArgs: ['sync'] })),
      doctorCached: vi.fn(() => cached),
    };
    const changes = vi.fn();
    const stop = onHyperBotExcelLiveChange(changes);
    try {
      // One install attempt: it starts and ends.
      expect(await hyperBotExcelLivePrepare(bridge, { platform: 'win32' })).toMatchObject({ ready: false, problem: expect.stringMatching(/no network/) });
      expect(changes).toHaveBeenCalledTimes(2);
      // Two chat checks inside the runtime's cache window reuse that failure: nothing installs, so nobody is told.
      await hyperBotExcelLivePrepare(bridge, { platform: 'win32' });
      await hyperBotExcelLivePrepare(bridge, { platform: 'win32' });
      expect(changes).toHaveBeenCalledTimes(2);
      // Saving the bot again retries past the cache: that install starts and ends.
      await hyperBotExcelLivePrepare(bridge, { platform: 'win32', retry: true });
      expect(changes).toHaveBeenCalledTimes(4);
      // Once the cached result is stale, a chat check installs again and says so.
      cached = false;
      await hyperBotExcelLivePrepare(bridge, { platform: 'win32' });
      expect(changes).toHaveBeenCalledTimes(6);
    } finally { stop(); }
  });

  it('rejects unsafe formulas, mismatched or oversized ranges, and unsafe selectors; text is always literal', () => {
    const tools = hyperBotExcelLiveTools(createMockBridge(() => okResult()), { platform: 'win32' });
    const writeTool = tools.find(t => t.name === 'excel_live_write')!;
    const readTool = tools.find(t => t.name === 'excel_live_read')!;

    // Only an explicit {formula} is a formula, and it keeps the formula and DDE checks.
    expect(() => writeTool.parse({ sheet: 'Sheet1', range: 'A1:B1', values: [[{ formula: '=WEBSERVICE("https://evil")' }, 1]] })).toThrow(/not permitted/i);
    expect(() => writeTool.parse({ sheet: 'Sheet1', range: 'A1', values: [[{ formula: ['=+', 'cmd', '|', '\' /c calc\'!A0'].join('') }]] })).toThrow(/not permitted|DDE|Live Excel value/i);
    expect(() => writeTool.parse({ sheet: 'Sheet1', range: 'A1', values: [[{ formula: ['@', 'cmd', '|', 'x!A0'].join('') }]] })).toThrow();
    expect(writeTool.parse({ sheet: 'Sheet1', range: 'A1', values: [[{ formula: '=SUM(B2:B5)' }]] })).toBeTruthy();
    // Formula-like text (a phone number, a DDE expression, or "=x") is written literally, so it is allowed.
    expect(writeTool.parse({ sheet: 'Sheet1', range: 'A1:F1', values: [['-12.5', '+3', 'plain text', '+1-212-555-0100', ['+', 'cmd', '|', '\' /c calc\'!A0'].join(''), '=WEBSERVICE("x")']] })).toBeTruthy();
    // A write never saves: the old inline save option is gone.
    expect(() => writeTool.parse({ sheet: 'Sheet1', range: 'A1', values: [[1]], save: true })).toThrow();
    expect(JSON.stringify(writeTool.parameters)).not.toContain('"save"');
    expect(() => writeTool.parse({ sheet: 'Sheet1', range: 'A1:B2', values: [[1, 2], [3]] })).toThrow(/same number of columns/i);
    expect(() => writeTool.parse({ sheet: 'Sheet1', range: 'A1:B3', values: [[1, 2], [3, 4]] })).toThrow(/needs 3 row\(s\) of 2/);
    expect(() => writeTool.parse({ sheet: 'Sheet1', range: 'XFE1', values: [[1]] })).toThrow(/outside an Excel worksheet/);
    expect(() => readTool.parse({ sheet: 'Sheet1', range: 'A1:Z1000' })).toThrow(/at most 5000 cells/);
    expect(() => readTool.parse({ sheet: 'Sheet1', range: 'A1:B2', workbook: 'Budget.xlsx', index: 1 })).toThrow(/not both/i);
    expect(() => readTool.parse({ sheet: 'Sheet1', range: 'A1', workbook: 'Budget\n.xlsx' })).toThrow();
    expect(() => readTool.parse({ sheet: 'Sheet1', range: 'A1', extra: true })).toThrow();
    expect(hyperBotExcelRangeShape('$b$4:c5')).toEqual({ rows: 2, columns: 2, address: 'B4:C5' });
    // Reversed ranges are normalized to top-left:bottom-right.
    expect(hyperBotExcelRangeShape('C3:A1')).toEqual({ rows: 3, columns: 3, address: 'A1:C3' });
    expect(hyperBotExcelRangeShape('A3:B1')).toEqual({ rows: 3, columns: 2, address: 'A1:B3' });
    expect(writeTool.summarize({ sheet: 'Sheet1', range: 'B2:A1' })).toContain('A1:B2');
  });

  it('passes names as --option=value so a workbook or sheet name can never become a command-line option', async () => {
    const seen: string[][] = [];
    const tools = hyperBotExcelLiveTools(createMockBridge(args => { seen.push([...args]); return okResult({ ok: true }); }), { platform: 'win32' });
    await tools.find(t => t.name === 'excel_live_read')!.run({ sheet: '--save', range: 'A1', workbook: '--index=2' }, signal);
    expect(seen[0]).toEqual(['excel', 'read', '--sheet=--save', '--range=A1', '--workbook=--index=2']);
  });

  it('binds write and save approval cards to the workbook identity and refuses drifted or unbound calls', async () => {
    let books = [{ name: 'Inventory.xlsm', path: 'C:\\Work\\Inventory.xlsm', index: 1, saved: false, active: true, sheets: ['Stock Count'] }];
    const seenCalls: string[][] = [];
    let reported: { name: string; path: string | null } | null = null;
    const bridge = createMockBridge(args => {
      seenCalls.push([...args]);
      const book = reported ?? books.find(row => row.active)!;
      if (args[1] === 'list') return okResult({ ok: true, workbooks: books });
      if (args[1] === 'write') return okResult({ ok: true, workbook: { name: book.name, path: book.path }, new_values: [[18, 'Counted'], [11, 'Counted']] });
      return okResult({ ok: true, workbook: { name: book.name, path: book.path }, saved: true });
    });

    const tools = hyperBotExcelLiveTools(bridge, { platform: 'win32' });
    const writeTool = tools.find(t => t.name === 'excel_live_write')!;
    const saveTool = tools.find(t => t.name === 'excel_live_save')!;
    const writeArgs = writeTool.parse({ sheet: 'Stock Count', range: 'B4:C5', values: [[18, 'Counted'], [11, 'Counted']] });

    const writeBind = await writeTool.bind!(writeArgs, signal);
    expect(writeBind.destination).toBe('Excel · Inventory.xlsm · Stock Count!B4:C5');
    expect(writeBind.card).toEqual(expect.arrayContaining([
      { label: 'Workbook', value: 'Inventory.xlsm (C:\\Work\\Inventory.xlsm)' },
      { label: 'Macros', value: expect.stringMatching(/macros/), tone: 'warning' },
      { label: 'Sheet', value: 'Stock Count' },
      { label: 'Range', value: 'B4:C5 (4 cells)' },
    ]));
    await expect(writeTool.bind!({ ...writeArgs as object, sheet: 'Missing' }, signal)).rejects.toThrow(/no worksheet named "Missing"/);
    // A partial name never selects a workbook to change.
    await expect(writeTool.bind!({ ...writeArgs as object, workbook: 'Inventory' }, signal)).rejects.toThrow(/No open Excel workbook is named/);

    await expect(writeTool.run(writeArgs, signal, null)).rejects.toThrow(/needs the owner's approval/);
    expect(await writeTool.run(writeArgs, signal, writeBind.fingerprint)).toMatchObject({ new_values: [[18, 'Counted'], [11, 'Counted']] });
    // The exact name and full path go to Excel, which must match both (no partial or index fallback); a write never saves.
    expect(seenCalls.at(-1)).toEqual(expect.arrayContaining(['--workbook=Inventory.xlsm', '--path=C:\\Work\\Inventory.xlsm']));
    expect(seenCalls.at(-1)!.some(arg => arg.startsWith('--save') || arg.startsWith('--index'))).toBe(false);

    const saveBind = await saveTool.bind!({}, signal);
    expect(saveBind.card).toEqual(expect.arrayContaining([{ label: 'Pending changes', value: expect.stringMatching(/unsaved/), tone: 'warning' }]));
    expect(await saveTool.run({}, signal, saveBind.fingerprint)).toMatchObject({ saved: true });
    expect(seenCalls.at(-1)).toEqual(['excel', 'save', '--workbook=Inventory.xlsm', '--path=C:\\Work\\Inventory.xlsm']);

    // Excel reporting a different workbook than the approved one is surfaced, never reported as success.
    reported = { name: 'Other.xlsx', path: 'C:\\Work\\Other.xlsx' };
    await expect(writeTool.run(writeArgs, signal, writeBind.fingerprint)).rejects.toMatchObject({ kind: 'transport' });
    reported = null;

    // Same name, different file: the identity in the fingerprint is the full path.
    books = [{ ...books[0]!, path: 'D:\\Copy\\Inventory.xlsm' }];
    await expect(writeTool.run(writeArgs, signal, writeBind.fingerprint)).rejects.toThrow(/changed after approval/i);
    books = [{ name: 'Other.xlsx', path: 'C:\\Work\\Other.xlsx', index: 1, saved: true, active: true, sheets: ['Stock Count'] }];
    const before = seenCalls.filter(args => args[1] === 'write' || args[1] === 'save').length;
    await expect(writeTool.run(writeArgs, signal, writeBind.fingerprint)).rejects.toThrow(/changed after approval/i);
    await expect(saveTool.run({}, signal, saveBind.fingerprint)).rejects.toThrow(/changed after approval/i);
    expect(seenCalls.filter(args => args[1] === 'write' || args[1] === 'save')).toHaveLength(before);

    // A workbook never saved to a file cannot be saved from a bot.
    books = [{ name: 'Book1', path: null as unknown as string, index: 1, saved: false, active: true, sheets: ['Sheet1'] }];
    await expect(saveTool.bind!({}, signal)).rejects.toThrow(/never saved to a file/);
  });

  it('binds the saved state and AutoSave, and shows both on the cards', async () => {
    let books = [{ name: 'Plan.xlsx', path: 'C:\\Work\\Plan.xlsx', index: 1, saved: true, active: true, autosave: false, sheets: ['Sheet1'] }];
    const calls: string[][] = [];
    const tools = hyperBotExcelLiveTools(createMockBridge(args => {
      calls.push([...args]);
      if (args[1] === 'list') return okResult({ ok: true, workbooks: books });
      return okResult({ ok: true, workbook: { name: 'Plan.xlsx', path: 'C:\\Work\\Plan.xlsx' }, saved: true });
    }), { platform: 'win32' });
    const saveTool = tools.find(t => t.name === 'excel_live_save')!;
    const writeTool = tools.find(t => t.name === 'excel_live_write')!;

    const saved = await saveTool.bind!({}, signal);
    expect(saved.card).toContainEqual({ label: 'Pending changes', value: 'Already saved' });
    // Approved as "Already saved", then edited: the approval no longer matches.
    books = [{ ...books[0]!, saved: false }];
    await expect(saveTool.run({}, signal, saved.fingerprint)).rejects.toThrow(/changed after approval/);
    // Still saved: Excel is told to refuse if edits arrive between the check and the save.
    books = [{ ...books[0]!, saved: true }];
    await saveTool.run({}, signal, saved.fingerprint);
    expect(calls.at(-1)).toContain('--expect-saved');

    const args = writeTool.parse({ sheet: 'Sheet1', range: 'A1', values: [[{ formula: '=1+1' }]] });
    const plain = await writeTool.bind!(args, signal);
    expect(plain.card).toContainEqual({ label: 'Saving', value: expect.stringMatching(/^Not saved/) });
    expect(plain.card).toContainEqual(expect.objectContaining({ label: 'Formulas', value: expect.stringMatching(/^1 cell get a formula/) }));
    expect(plain.card).toContainEqual(expect.objectContaining({ label: 'Values', value: 'formula =1+1' }));
    books = [{ ...books[0]!, autosave: true }];
    await expect(writeTool.run(args, signal, plain.fingerprint)).rejects.toThrow(/changed after approval/);
    const auto = await writeTool.bind!(args, signal);
    expect(auto.card).toContainEqual({ label: 'Saving', value: expect.stringMatching(/AutoSave is on/), tone: 'warning' });
    expect((await saveTool.bind!({}, signal)).card).toContainEqual({ label: 'AutoSave', value: expect.stringMatching(/^On/) });
  });

  it('keeps the row counts outside the clipped preview and folds every value onto its own row', async () => {
    const books = [{ name: 'Plan.xlsx', path: 'C:\\Work\\Plan.xlsx', index: 1, saved: true, active: true, autosave: false, sheets: ['Sheet1'] }];
    const tools = hyperBotExcelLiveTools(createMockBridge(args => okResult(args[1] === 'list' ? { ok: true, workbooks: books } : { ok: true })), { platform: 'win32' });
    const writeTool = tools.find(t => t.name === 'excel_live_write')!;
    // 20 rows of long text: the preview is cut by characters before its 8 rows end, and 12 rows are past it.
    const values = Array.from({ length: 20 }, (_, row) => [`row ${row + 1} ` + 'x'.repeat(200), row + 1]);
    const bound = await writeTool.bind!(writeTool.parse({ sheet: 'Sheet1', range: 'A1:B20', values }), signal);
    const labels = bound.card!.map(row => row.label);
    expect(labels.indexOf('Size')).toBe(labels.indexOf('Values') - 1);
    expect(bound.card).toContainEqual({ id: 'excel-size', label: 'Size', value: '20 rows × 2 columns: the preview shows the first 8; 12 more rows not shown; the preview is shortened' });
    const preview = bound.card!.find(row => row.label === 'Values')!.value;
    expect(preview).not.toMatch(/more rows/);
    expect(preview.length).toBeLessThanOrEqual(1501);
    const all = bound.card!.find(row => row.id === 'excel-all-values')!;
    expect(all).toMatchObject({ label: 'All values', long: true, folded: true });
    expect(all.value.split('\n')).toHaveLength(20);
    expect(all.value).toContain('20: "row 20 ' + 'x'.repeat(200) + '", 20');
    // Everything fits in the preview: no folded row, and the size has nothing left out.
    const small = await writeTool.bind!(writeTool.parse({ sheet: 'Sheet1', range: 'A1:B2', values: [['a', 1], ['b', 2]] }), signal);
    expect(small.card).toContainEqual({ id: 'excel-size', label: 'Size', value: '2 rows × 2 columns' });
    expect(small.card!.some(row => row.id === 'excel-all-values')).toBe(false);
  });

  it('escapes invisible and bidirectional characters in workbook and sheet names on cards', async () => {
    const name = 'Pay\u202Eslx.xlsx', sheet = 'S\u200Bheet';
    const tools = hyperBotExcelLiveTools(createMockBridge(args => args[1] === 'list'
      ? okResult({ ok: true, workbooks: [{ name, path: `C:\\Work\\${name}`, index: 1, saved: true, active: true, sheets: [sheet] }] })
      : okResult({ ok: true })), { platform: 'win32' });
    const writeTool = tools.find(t => t.name === 'excel_live_write')!;
    const bound = await writeTool.bind!(writeTool.parse({ sheet, range: 'A1', values: [['a\u2066b']] }), signal);
    const shown = JSON.stringify([bound.destination, bound.card]);
    expect(shown).not.toMatch(/[\u202E\u200B\u2066]/);
    expect(bound.destination).toBe('Excel · Pay\\u{202E}slx.xlsx · S\\u{200B}heet!A1');
    expect(writeTool.summarize({ sheet, range: 'A1' })).not.toMatch(/[\u200B]/);
  });

  it('reports a refusal only when Excel was never changed; any later failure is an unknown outcome', async () => {
    let failure: { code: string; error: string } | null = null;
    const books = [{ name: 'Data.xlsx', path: 'C:\\Work\\Data.xlsx', index: 1, saved: true, active: true, sheets: ['Sheet1'] }];
    const tools = hyperBotExcelLiveTools(createMockBridge(args => {
      if (args[1] === 'list') return okResult({ ok: true, workbooks: books });
      if (failure) return { ok: false, ...failure } as HyperArtifactCliResult;
      return okResult({ ok: true, workbook: { name: 'Data.xlsx', path: 'C:\\Work\\Data.xlsx' }, saved: true });
    }), { platform: 'win32' });
    const writeTool = tools.find(t => t.name === 'excel_live_write')!;
    const saveTool = tools.find(t => t.name === 'excel_live_save')!;
    const args = writeTool.parse({ sheet: 'Sheet1', range: 'A1', values: [[1]] });
    const { fingerprint } = await writeTool.bind!(args, signal);
    const saveFingerprint = (await saveTool.bind!({}, signal)).fingerprint;

    for (const code of ['sheet_protected', 'workbook_not_found', 'invalid_cell_value', 'spawn_failed']) {
      failure = { code, error: 'Refused.' };
      await expect(writeTool.run(args, signal, fingerprint)).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/Nothing was written/) });
    }
    failure = { code: 'workbook_changed', error: 'Changed.' };
    await expect(saveTool.run({}, signal, saveFingerprint)).rejects.toMatchObject({ kind: 'refused' });
    for (const code of ['excel_write_incomplete', 'timeout', 'aborted', 'invalid_json']) {
      failure = { code, error: 'Stopped.' };
      await expect(writeTool.run(args, signal, fingerprint)).rejects.toMatchObject({ kind: 'transport', message: expect.stringMatching(/may have changed/) });
    }
    failure = { code: 'excel_save_incomplete', error: 'Stopped.' };
    await expect(saveTool.run({}, signal, saveFingerprint)).rejects.toMatchObject({ kind: 'transport', message: expect.stringMatching(/may have saved/) });

    // The runtime's last check (the bot's live Excel switch) runs right before the helper starts: refused, nothing launched.
    failure = null;
    const before = vi.fn(() => { throw new Error('switched off'); });
    await expect(writeTool.run(args, signal, fingerprint, { beforeEffect: before } as never)).rejects.toMatchObject({ kind: 'refused' });
    expect(before).toHaveBeenCalledTimes(1);
    // Stopped while the helper runs: unknown, never "nothing changed".
    const controller = new AbortController();
    const hanging = hyperBotExcelLiveTools({
      runArtifactCli: vi.fn(async (cli: readonly string[]) => {
        if (cli[1] === 'list') return okResult({ ok: true, workbooks: books });
        controller.abort();
        return { ok: false, code: 'aborted', error: 'Artifact command was cancelled.', aborted: true } as HyperArtifactCliResult;
      }),
    } as unknown as HyperArtifactBridge, { platform: 'win32' }).find(t => t.name === 'excel_live_write')!;
    await expect(hanging.run(args, controller.signal, fingerprint)).rejects.toMatchObject({ kind: 'transport' });
  });
});
