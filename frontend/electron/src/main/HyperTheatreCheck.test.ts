import { describe, expect, it, vi } from 'vitest';
vi.mock('electron', () => ({ BrowserWindow: vi.fn(), session: {} }));
import type { HyperAppCode } from '@shared/HyperAppCode';
import type { HyperTheatreCompiled, HyperTheatreFinding } from '@shared/HyperTheatre/HyperTheatreContract';
import { HyperAgentInfrastructureError } from './HyperAgentHarness';
import { HyperAppCheckTimeout } from './HyperAppInteractionCheck';
import { hyperAppDatabase } from '@shared/HyperAppCapabilities/HyperAppDatabaseContract';
import { hyperTheatreLibraryFixtures, HyperTheatreFindings, hyperTheatreAt, hyperTheatreFixtures, hyperTheatreHostPage, hyperTheatreRehearse, hyperTheatreViewport, type HyperTheatreRehearsalDeps, type HyperTheatreStage, type HyperTheatreStageLoad } from './HyperTheatreCheck';
import type { HyperTheatreInspection } from './HyperTheatreProbe';

const app = { format: 'hyper-app-code', version: 3, name: 'Habits', subtitle: '', icon: 'grid', color: 'ocean',
  files: { 'App.tsx': 'export default function App() { return null; }', 'parts/List.tsx': '' } } as unknown as HyperAppCode;
const compiled: HyperTheatreCompiled = { ok: true, modules: [], css: '', icons: {}, keys: ['habits'], diagnostics: [] };

const clean = (load: HyperTheatreStageLoad, over: Partial<HyperTheatreInspection> = {}): HyperTheatreInspection => ({
  type: 'hyper-theatre-inspection', channel: load.channel, id: 'x', settled: true,
  report: { errors: [], schema: { habits: { title: 'text', done: 'boolean', day: 'date' } }, ready: true },
  theme: load.theme, width: load.width, height: load.height, text: 120, media: 0, overflow: null, contrast: [], light: [], lines: [], targets: [], tiny: [], console: [], ...over,
});

/** Scripted stage. `pass` counts loads (0 = empty light); reload keeps the pass. */
class FakeStage implements HyperTheatreStage {
  loads: HyperTheatreStageLoad[] = []; reloads = 0; closed = 0; clicks = 0; storageNow: Record<string, unknown> = {};
  constructor(private readonly script: {
    inspect?(load: HyperTheatreStageLoad, pass: number, reloaded: boolean): HyperTheatreInspection | null | Promise<HyperTheatreInspection | null>;
    ready?(pass: number): boolean; firstStorage?: Record<string, unknown>; afterReload?(storage: Record<string, unknown>): Record<string, unknown>;
    afterLoad?(storage: Record<string, unknown>): Record<string, unknown>;
    issues?: { detail: string; control?: string }[]; start?(): Promise<void>; posted?: { message: string; at?: string }[]; left?: string[];
    mockState?(id: string, pass: number): unknown; interactive?: boolean;
  } = {}) {}
  get pass() { return this.loads.length - 1; }
  async start() { await this.script.start?.(); return this.script.interactive ?? true; }
  async load(load: HyperTheatreStageLoad) { this.loads.push(load); this.storageNow = structuredClone(load.storage); if (this.pass === 0 && this.script.firstStorage) Object.assign(this.storageNow, this.script.firstStorage); if (this.script.afterLoad) this.storageNow = this.script.afterLoad(this.storageNow); }
  async ready() { return this.script.ready?.(this.pass) ?? true; }
  async inspect() { const load = this.loads.at(-1)!; return this.script.inspect ? this.script.inspect(load, this.pass, this.reloads > 0 && this.pass === 1) : clean(load); }
  async posted() { return this.script.posted ?? []; }
  async storage() { return structuredClone(this.storageNow); }
  async mockState(id: string) { return structuredClone(this.script.mockState?.(id, this.pass) ?? null); }
  async reload() { this.reloads++; if (this.script.afterReload) this.storageNow = this.script.afterReload(this.storageNow); }
  async interact() { this.clicks++; this.storageNow.habits = [...(this.storageNow.habits as unknown[] ?? []), { id: 'new', title: 'Test' }]; return [{ control: 'Add', ok: true }]; }
  issues() { return this.script.issues ?? []; }
  left() { return this.script.left ?? []; }
  async capture() { return 'data:image/jpeg;base64,AAAA'; }
  crashed() { return false; }
  async close() { this.closed++; }
}
const documents: { channel: string; theme: string; probe?: string }[] = [];
const deps = (stage: HyperTheatreStage, over: Partial<HyperTheatreRehearsalDeps> = {}): HyperTheatreRehearsalDeps => ({
  locale: 'en-US', stage: () => stage, now: new Date(2026, 11, 23, 10),
  document: async (_app, options) => { documents.push(options); return `<html data-theme="${options.theme}"></html>`; }, ...over,
});
const codes = (findings: HyperTheatreFinding[]) => findings.map(finding => finding.code);

describe('hyperTheatreRehearse', () => {
  it('runs light empty, light fixtures with clicks and reload, dark, then 390 x 844, and always closes the window', async () => {
    documents.length = 0;
    const stage = new FakeStage();
    const result = await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(stage, { viewport: { width: 688, height: 780 } }));
    expect(result.blocking).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(stage.loads.map(load => [load.theme, load.width, load.height])).toEqual([['light', 688, 780], ['light', 688, 780], ['dark', 688, 780], ['light', 390, 844]]);
    expect(stage.loads[0].storage).toEqual({});
    expect(stage.loads[1].storage.habits).toEqual([
      { id: 'rehearsal-habits-1', createdAt: new Date(2026, 11, 23, 7).getTime(), title: 'Morning walk', done: true, day: '2026-12-23' },
      { id: 'rehearsal-habits-2', createdAt: new Date(2026, 11, 23, 8).getTime(), title: 'Read two chapters', done: false, day: '2026-12-22' },
      { id: 'rehearsal-habits-3', createdAt: new Date(2026, 11, 23, 9).getTime(), title: 'Plan the weekend trip', done: true, day: '2026-12-20' },
    ]);
    // Dark and narrow see the fixtures, not what the clicks added.
    expect(stage.loads[3].storage).toEqual(stage.loads[1].storage);
    expect(stage.clicks).toBe(1); expect(stage.reloads).toBe(1); expect(stage.closed).toBe(1);
    expect(result.shots.map(shot => shot.id)).toEqual(['light', 'narrow']);
    expect(result.schema).toEqual({ habits: { title: 'text', done: 'boolean', day: 'date' } });
    expect(new Set(documents.map(item => item.channel)).size).toBe(4);
    expect(documents[0].probe).toContain(JSON.stringify(documents[0].channel));
    expect(documents[0].probe).toContain('hyper-theatre-inspect');
  });

  it('turns compile diagnostics into blocking findings without opening a window', async () => {
    const stage = vi.fn();
    const result = await hyperTheatreRehearse(app, { ...compiled, ok: false, diagnostics: [
      { code: 'syntax', file: 'parts/List.tsx', line: 4, message: 'Unexpected token (4:2)\n> 4 | <div', severity: 'error' },
      { code: 'css', file: 'App.css', line: 1, message: 'dropped', severity: 'warning' }] }, new AbortController().signal, { ...deps(new FakeStage()), stage });
    expect(stage).not.toHaveBeenCalled();
    expect(result.blocking).toEqual([{ code: 'compile', detail: '[syntax] Unexpected token (4:2)', at: 'parts/List.tsx:4' }]);
  });

  it('stops after the first pass when the app fails to load, pointing at file:line', async () => {
    const stage = new FakeStage({ inspect: load => clean(load, { report: { ready: true, schema: {}, errors: [
      { code: 'runtime-error', detail: "Uncaught TypeError: Cannot read properties of undefined (reading 'map')\n    at App (hyper-app://code/App.tsx:31:9)", at: 'hyper-app://code/App.tsx:31:9' },
      { code: 'missing-component', detail: 'HabitRow is not defined', at: 'parts/List.tsx:7' },
      { code: 'runtime-error', detail: 'from the runtime itself', at: 'runtime.js:900' }] } }) });
    const result = await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(stage));
    expect(stage.loads).toHaveLength(1); expect(stage.closed).toBe(1);
    expect(result.blocking).toEqual([
      { code: 'runtime-error', detail: "TypeError: Cannot read properties of undefined (reading 'map') (on first open with no data)", at: 'App.tsx:31' },
      { code: 'missing-component', detail: 'HabitRow is not defined (on first open with no data)', at: 'parts/List.tsx:7' },
      { code: 'runtime-error', detail: 'from the runtime itself (on first open with no data)' }]);
    expect(result.shots).toEqual([]);
  });

  it('keeps seeded rows instead of inventing fixtures', async () => {
    const seeded = [{ id: 's1', title: 'Water', createdAt: '2026-01-01T00:00:00.000Z' }];
    const stage = new FakeStage({ firstStorage: { habits: seeded } });
    await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(stage));
    expect(stage.loads[1].storage.habits).toEqual(seeded);
  });

  it('reports data lost on reload and errors caused by a click', async () => {
    let stage: FakeStage = undefined as unknown as FakeStage;
    stage = new FakeStage({
      afterReload: storage => ({ ...storage, habits: [] }),
      issues: [{ detail: "TypeError: x.toFixed is not a function\n    at onClick (hyper-app://code/parts/List.tsx:12:3)", control: 'Add habit' }],
      inspect: (load, pass) => clean(load, pass === 1 && stage.clicks ? { report: { ready: true, schema: {}, errors: [{ code: 'runtime-error', detail: 'TypeError: x.toFixed is not a function', at: 'parts/List.tsx:12' }] } } : {}),
    });
    const result = await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(stage));
    expect(result.blocking).toContainEqual({ code: 'runtime-error', detail: 'TypeError: x.toFixed is not a function (after clicking "Add habit")', at: 'parts/List.tsx:12' });
    expect(result.blocking.find(finding => finding.code === 'data-lost')?.detail).toMatch(/^Saved "habits" changed or disappeared after reload/);
    expect(stage.loads).toHaveLength(4);
  });

  it('reports saved data the app wipes when it opens, once, even though reload has nothing left to lose', async () => {
    const stage = new FakeStage({ afterLoad: storage => ({ ...storage, habits: [] }) });
    const result = await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(stage));
    const lost = result.blocking.filter(finding => finding.code === 'data-lost');
    expect(lost).toHaveLength(1);
    expect(lost[0].detail).toMatch(/^Saved "habits" changed or disappeared when the app opened/);
  });

  it('accepts a saved counter the app updates on every mount and reload', async () => {
    const bump = (storage: Record<string, unknown>) => ({ ...storage, opens: Number(storage.opens ?? 0) + 1 });
    const stage = new FakeStage({ afterLoad: bump, afterReload: bump });
    const result = await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(stage));
    expect(stage.storageNow.opens).toBeGreaterThan(1);
    expect(codes(result.blocking)).not.toContain('data-lost');
  });

  it('reports a reload that never mounts even after an earlier blocking finding', async () => {
    let stage: FakeStage = undefined as unknown as FakeStage;
    stage = new FakeStage({ afterLoad: storage => ({ ...storage, habits: [] }), ready: pass => !(pass === 1 && stage.reloads > 0) });
    const result = await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(stage));
    expect(result.blocking).toContainEqual({ code: 'timeout', detail: 'The app did not finish mounting within 8 s. (after reload)' });
  }, 15000);

  it('rethrows a cancel that arrives while the window closes', async () => {
    const owner = new AbortController();
    const stage = new FakeStage();
    stage.close = async () => { stage.closed++; owner.abort(); };
    await expect(hyperTheatreRehearse(app, compiled, owner.signal, deps(stage))).rejects.toThrow();
    expect(stage.closed).toBe(1);
  });

  it('accepts an app that adds to saved data when it opens', async () => {
    const stage = new FakeStage({ afterLoad: storage => ({ ...storage, habits: [...(storage.habits as unknown[] ?? []), { id: 'seed', title: 'Water' }] }) });
    const result = await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(stage));
    expect(codes(result.blocking)).not.toContain('data-lost');
  });

  it('reports a frame that never becomes ready or never answers as a timeout with what it posted', async () => {
    const notReady = new FakeStage({ ready: () => false });
    const slow = hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(notReady));
    expect((await slow).blocking).toEqual([{ code: 'timeout', detail: 'The app did not finish mounting within 8 s. (on first open with no data)' }]);
    const silent = new FakeStage({ inspect: () => null, posted: [{ message: 'Maximum update depth exceeded', at: 'App.tsx:9' }] });
    const result = await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(silent));
    expect(codes(result.blocking)).toEqual(['runtime-error', 'timeout']);
    expect(result.blocking[0]).toMatchObject({ at: 'App.tsx:9' });
  }, 15000);

  it('reports a frame that navigated away as leaving its page, not as a timeout', async () => {
    const away = new FakeStage({ inspect: () => null, left: ['http://127.0.0.1:9/navigate'], posted: [{ message: 'connect-src blocked http://127.0.0.1:9/fetch' }] });
    const result = await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(away));
    expect(result.blocking).toEqual([
      { code: 'csp-violation', detail: 'The app tried to open http://127.0.0.1:9/navigate; apps cannot leave their page or load web pages. (on first open with no data)' },
      { code: 'csp-violation', detail: 'connect-src blocked http://127.0.0.1:9/fetch (on first open with no data)' }]);
  }, 15000);

  it('never outlives its budget when the window hangs, and still closes it', async () => {
    const stage = new FakeStage({ inspect: () => new Promise(() => {}) });
    const started = Date.now();
    const result = await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(stage, { budgetMs: 300 }));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(result.blocking).toEqual([{ code: 'timeout', detail: 'Rehearsal ran past its 0.3 s budget; the app may be stuck in a loop or very slow to render. (on first open with no data)' }]);
    expect(stage.closed).toBe(1);
  });

  it('maps a hung renderer to a timeout and rethrows when the owner cancels', async () => {
    const hung = new FakeStage({ inspect: (_load, pass) => { if (pass === 2) throw new HyperAppCheckTimeout('rehearsal inspection'); return clean(_load); } });
    const result = await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(hung));
    expect(result.blocking).toEqual([{ code: 'timeout', detail: 'The app stopped responding; look for an endless loop or a state update on every render. (in dark mode)' }]);
    expect(result.shots.map(shot => shot.id)).toEqual(['light']);
    const owner = new AbortController();
    const cancelled = new FakeStage({ inspect: () => { owner.abort(new Error('cancelled by person')); return new Promise(() => {}); } });
    await expect(hyperTheatreRehearse(app, compiled, owner.signal, deps(cancelled))).rejects.toThrow('cancelled by person');
    expect(cancelled.closed).toBe(1);
  });

  it('reports an app that hangs while loading as a timeout, not as an infrastructure failure, after one more window', async () => {
    const stages: FakeStage[] = [];
    const stage = () => { const next = new FakeStage(); next.load = async () => { throw new HyperAppCheckTimeout('Runtime.enable'); }; stages.push(next); return next; };
    const result = await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(new FakeStage(), { stage }));
    expect(result.blocking).toEqual([{ code: 'timeout', detail: 'The app stopped responding; look for an endless loop or a state update on every render. (on first open with no data)' }]);
    expect(stages.map(item => item.closed)).toEqual([1, 1]);
  });

  it('fails as infrastructure when the window cannot start twice, not as an app finding', async () => {
    const stages: FakeStage[] = [];
    const stage = () => { const next = new FakeStage({ start: async () => { throw new Error('GPU process gone'); } }); stages.push(next); return next; };
    await expect(hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(new FakeStage(), { stage }))).rejects.toBeInstanceOf(HyperAgentInfrastructureError);
    expect(stages.map(item => item.closed)).toEqual([1, 1]);
  });

  it('starts once more in a new window when the first one fails to attach', async () => {
    const stages: FakeStage[] = [];
    const stage = () => { const next = new FakeStage(stages.length ? {} : { start: async () => { throw new Error('Debugger is already attached'); } }); stages.push(next); return next; };
    const result = await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(new FakeStage(), { stage }));
    expect(result.blocking).toEqual([]);
    expect(stages).toHaveLength(2);
    expect(stages.map(item => item.closed)).toEqual([1, 1]);
    expect(stages[0]!.loads).toHaveLength(0); expect(stages[1]!.loads).toHaveLength(4);
  });

  it('starts once more when the interaction check did not attach, and still finishes the rehearsal when it fails again', async () => {
    const stages: FakeStage[] = [];
    const flaky = () => { const next = new FakeStage(stages.length ? {} : { interactive: false }); stages.push(next); return next; };
    expect((await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(new FakeStage(), { stage: flaky }))).blocking).toEqual([]);
    expect(stages.map(item => [item.loads.length, item.closed])).toEqual([[0, 1], [4, 1]]);
    stages.length = 0;
    const never = () => { const next = new FakeStage({ interactive: false }); stages.push(next); return next; };
    expect((await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(new FakeStage(), { stage: never }))).blocking).toEqual([]);
    expect(stages.map(item => item.loads.length)).toEqual([0, 4]);
  });

  it('does not open again when the first load throws only after the whole mount time', async () => {
    let made = 0;
    const stage = () => { made++; const next = new FakeStage({ ready: () => false }); next.inspect = async () => { throw new HyperAppCheckTimeout('rehearsal inspection'); }; return next; };
    const result = await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(new FakeStage(), { stage }));
    expect(codes(result.blocking)).toEqual(['timeout']);
    expect(made).toBe(1);
  }, 15000);

  it('opens once more in a new window when the first open ends early with only a timeout, and keeps no finding from it', async () => {
    const stages: FakeStage[] = [];
    const stage = () => { const next = new FakeStage(stages.length ? {} : { inspect: () => null }); stages.push(next); return next; };
    const result = await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(new FakeStage(), { stage }));
    expect(result.blocking).toEqual([]);
    expect(result.schema).toEqual({ habits: { title: 'text', done: 'boolean', day: 'date' } });
    expect(stages).toHaveLength(2); expect(stages[1]!.loads).toHaveLength(4);
  });

  it('tries the first open only twice: an app that stops answering every time is a timeout', async () => {
    const stages: FakeStage[] = [];
    const stage = () => { const next = new FakeStage({ inspect: () => null }); stages.push(next); return next; };
    const result = await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(new FakeStage(), { stage }));
    expect(codes(result.blocking)).toEqual(['timeout']);
    expect(stages).toHaveLength(2);
  }, 15000);

  it('does not open again for an app error, or for a timeout that waited out the whole mount time', async () => {
    let made = 0;
    const broken = await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(new FakeStage(), { stage: () => { made++; return new FakeStage({ inspect: load => clean(load, { report: { ready: true, schema: {}, errors: [{ code: 'runtime-error', detail: 'TypeError: boom' }, { code: 'timeout', detail: 'slow' }] } }) }); } }));
    expect(codes(broken.blocking)).toEqual(['runtime-error', 'timeout']);
    expect(made).toBe(1);
    made = 0;
    const slow = await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(new FakeStage(), { stage: () => { made++; return new FakeStage({ ready: () => false }); } }));
    expect(codes(slow.blocking)).toEqual(['timeout']);
    expect(made).toBe(1);
  }, 15000);

  it('gives tables the app created but left empty sample rows and one empty row, and keeps rows the app seeded', async () => {
    const created = { db: { tables: {
      expenses: { fields: { title: 'text', amount: 'number', paid: 'boolean', tags: 'list', day: 'date' }, rows: [] },
      notes: { fields: { body: 'text' }, rows: [{ id: 'own', createdAt: 1, updatedAt: 1, '#seq': 1, body: 'Kept' }] },
    } } };
    const stage = new FakeStage({ mockState: (id, pass) => id === 'database' && pass === 0 ? created : null,
      inspect: load => clean(load, { report: { ready: true, errors: [], schema: { 'db:expenses': { title: 'text', amount: 'number' }, habits: { title: 'text' } } } }) });
    await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(stage));
    expect(stage.loads[0]!.mocks?.database).toBeUndefined();
    const seeded = stage.loads[1]!.mocks?.database as typeof created;
    for (const load of stage.loads.slice(2)) expect(load.mocks?.database).toEqual(seeded);
    // Rows go in through the stand-in, so they read back as the app's own writes would.
    const query = (table: string) => hyperAppDatabase.mock['db.query']({ table, orderBy: 'createdAt' }, structuredClone(seeded), 'db.query') as { rows: Record<string, unknown>[] };
    const rows = query('expenses').rows;
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatchObject({ id: 'rehearsal-expenses-1', title: 'Morning walk', amount: 42.5, paid: true, tags: ['home', 'weekly'] });
    expect(rows.find(row => row.id === 'rehearsal-expenses-4')).toMatchObject({ title: null, amount: null, paid: null, tags: null, day: null });
    expect(query('notes').rows.map(row => row.id)).toEqual(['own']);
    // db: keys are tables, not storage: no storage rows are invented for them.
    expect(Object.keys(stage.loads[1]!.storage)).toEqual(['habits']);
  });

  it('gives a storage hook that reads a db: name (useCollection(\'db:books\')) storage rows', () => {
    const schema = { 'db:books': { title: 'text' as const }, 'db:expenses': { title: 'text' as const } };
    expect(Object.keys(hyperTheatreFixtures(schema, {}, 'en-US', new Date(), ['db:books']))).toEqual(['db:books']);
    expect(Object.keys(hyperTheatreFixtures(schema, {}, 'en-US'))).toEqual([]);
  });

  it('gives the file library two files from the second pass on, and none on the first open', async () => {
    const stage = new FakeStage();
    await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(stage));
    expect(stage.loads[0]!.mocks?.files).toBeUndefined();
    const library = stage.loads[1]!.mocks?.files as ReturnType<typeof hyperTheatreLibraryFixtures>;
    expect(library.files.map(file => [file.id, file.name, file.type])).toEqual([['rehearsal-file-1', 'Q1 budget.csv', 'text/csv'], ['rehearsal-file-2', 'Whiteboard.png', 'image/png']]);
    expect(Buffer.from(library.files[0]!.data['hyper:blob'], 'base64').toString('utf8')).toMatch(/^Full name,Status,Amount \(USD\)/);
    expect(library.files.every(file => Buffer.from(file.data['hyper:blob'], 'base64').byteLength === file.size)).toBe(true);
    for (const load of stage.loads.slice(2)) expect(load.mocks?.files).toEqual(library);
  });

  it('hands attached sheets to the stand-ins of every pass', async () => {
    const sheets = [{ name: 'costs.xlsx', size: 9, sheets: [{ name: 'Costs', columns: ['Vendor'], rows: [['Acme']], rtl: false }] }];
    const stage = new FakeStage();
    await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(stage, { sheets }));
    expect(stage.loads.map(load => load.mocks?.documents)).toEqual([0, 1, 2, 3].map(() => ({ sheets })));
  });

  it('turns probe measurements into short deduplicated warnings, light-in-dark only in dark', async () => {
    const stage = new FakeStage({ inspect: load => clean(load, {
      overflow: load.width === 390 ? { width: 512, culprits: [{ at: 'App.tsx:40', what: 'table', width: 512, past: 122 }] } : null,
      contrast: [{ at: 'App.tsx:12', what: '"Due today"', ratio: 1.6 }],
      light: [{ at: 'parts/List.tsx:3', what: 'section', width: 600, height: 300 }],
      lines: [{ at: 'parts/List.tsx:9', what: 'li "Rent"' }],
      targets: [{ at: 'App.tsx:20', what: 'button "Close"', width: 20, height: 20 }],
      tiny: [{ at: 'elsewhere.tsx:1', what: '"kcal"', size: 9 }],
      report: { ready: true, schema: {}, errors: [{ code: 'console-error', detail: 'Each child in a list should have a unique "key" prop.' }] },
    }) });
    const result = await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(stage));
    expect(result.blocking).toEqual([]);
    expect(result.warnings).toEqual([
      { code: 'console-error', detail: 'console.error: Each child in a list should have a unique "key" prop. (on first open with no data)' },
      { code: 'contrast', detail: 'Text "Due today" has 1.6:1 contrast (needs 3:1); use text-ink or text-muted on bg-bg/bg-surface. (on first open with no data)', at: 'App.tsx:12' },
      { code: 'small-target', detail: 'button "Close" is 20x20px; make tap targets at least 24px. (on first open with no data)', at: 'App.tsx:20' },
      { code: 'tiny-text', detail: 'Text "kcal" is 9px; use at least text-xs (12px). (on first open with no data)' },
      { code: 'light-in-dark', detail: 'section is a 600x300px near-white surface in dark mode; use bg-surface or bg-raised. (in dark mode)', at: 'parts/List.tsx:3' },
      { code: 'light-in-dark', detail: 'li "Rent" has a near-white border or divider in dark mode; use border-line or divide-line. (in dark mode)', at: 'parts/List.tsx:9' },
      { code: 'overflow-x', detail: 'table is 512px wide and reaches 122px past the edge of the 390px viewport; let it wrap or shrink. (at 390px width)', at: 'App.tsx:40' },
    ]);
  });

  it('keeps only valid schema keys from the app report and never touches shared prototypes', async () => {
    const schema = JSON.parse('{"__proto__":{"polluted":"text"},"habits":{"constructor":"text","title":"text","odd":"blob"},"":{"x":"text"}}');
    const stage = new FakeStage({ inspect: load => clean(load, { report: { ready: true, errors: [], schema } }) });
    const result = await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(stage));
    expect(result.schema).toEqual({ habits: { title: 'text' } });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(result.schema)).toBe(Object.prototype);
  });

  it('reports an exception the trusted check saw after a click even when the app report lacks it', async () => {
    const stage = new FakeStage({ issues: [{ detail: 'Uncaught RangeError: Invalid array length\n    at onClick (hyper-app://code/App.tsx:22:7)', control: 'Add row' }] });
    const result = await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(stage));
    expect(result.blocking).toEqual([{ code: 'runtime-error', detail: 'RangeError: Invalid array length (after clicking "Add row")', at: 'App.tsx:22' }]);
    // One the report already has stays single, plain Error prefix included.
    const both = new FakeStage({ issues: [{ detail: 'Uncaught (in promise) Error: export failed', control: 'Export' }],
      inspect: (load, pass) => clean(load, pass === 1 ? { report: { ready: true, schema: {}, errors: [{ code: 'unhandled-rejection', detail: 'export failed', at: 'App.tsx:30' }] } } : {}) });
    expect(codes((await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(both))).blocking)).toEqual(['unhandled-rejection']);
  });

  it('keeps a timeout when the blocking list is already full', () => {
    const findings = new HyperTheatreFindings(['App.tsx']);
    for (const code of ['runtime-error', 'unhandled-rejection', 'csp-violation'] as const) for (let index = 0; index < 4; index++) findings.add(code, `${code} ${index}`);
    findings.add('timeout', 'The app stopped responding.');
    expect(findings.has('timeout')).toBe(true);
  });

  it('generates fixtures for a collection whose key is also an Object.prototype name', () => {
    expect(hyperTheatreFixtures({ toString: { title: 'text' as const } }, {}, 'en-US').toString).toHaveLength(3);
  });

  it('reports an empty first render', async () => {
    const stage = new FakeStage({ inspect: load => clean(load, { text: 0, media: 0 }) });
    const result = await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(stage));
    expect(result.blocking).toEqual([{ code: 'empty-render', detail: 'The app shows no visible text or content. (on first open with no data)' }]);
  });
});

describe('helpers', () => {
  it('normalises locations to app files only', () => {
    const files = ['App.tsx', 'parts/List.tsx'];
    expect(hyperTheatreAt('hyper-app://code/parts/List.tsx:12:5', files)).toBe('parts/List.tsx:12');
    expect(hyperTheatreAt('App.tsx:31', files)).toBe('App.tsx:31');
    expect(hyperTheatreAt('at X (hyper-app://code/App.tsx:8:1)', files)).toBe('App.tsx:8');
    expect(hyperTheatreAt('Other.tsx:3', files)).toBeUndefined();
    expect(hyperTheatreAt(undefined, files)).toBeUndefined();
  });

  it('caps findings per code and keeps details to one short line', () => {
    const findings = new HyperTheatreFindings(['App.tsx']);
    for (let index = 0; index < 8; index++) findings.add('runtime-error', `Error ${index}\n  at stack`);
    findings.add('contrast', 'a', 'App.tsx:1'); findings.add('contrast', 'b', 'App.tsx:1');
    findings.add('crash', 'x'.repeat(500));
    expect(codes(findings.blocking)).toEqual(['runtime-error', 'runtime-error', 'runtime-error', 'runtime-error', 'crash']);
    expect(findings.blocking[0].detail).toBe('Error 0');
    expect(findings.blocking[4].detail.length).toBe(200);
    expect(findings.warnings).toHaveLength(1);
  });

  it('builds locale fixtures from field types', () => {
    const rows = hyperTheatreFixtures({ meals: { name: 'text', kcal: 'number', price: 'number', tags: 'list', eaten: 'date', note: 'text' }, empty: {} },
      { meals: [], other: { keep: true } }, 'he', new Date(2026, 0, 1, 9)) as Record<string, any>;
    expect(rows.other).toEqual({ keep: true });
    expect(rows.meals).toHaveLength(3);
    expect(rows.meals[0]).toEqual({ id: 'rehearsal-meals-1', createdAt: new Date(2026, 0, 1, 6).getTime(), name: 'דנה לוי', kcal: 3, price: 42.5, tags: ['בית', 'שבועי'], eaten: '2026-01-01', note: 'לזכור להביא בקבוק מים' });
    expect(rows.meals[2].eaten).toBe('2025-12-29');
    expect(rows.empty).toHaveLength(3);
  });

  it('serves a srcdoc host page with the mock bridge and no way to break out of its script', () => {
    const page = hyperTheatreHostPage({ document: '<script>alert(1)</script>', channel: 'c', theme: 'dark', width: 1, height: 1, storage: { a: '</script>' },
      mocks: { documents: { sheets: [{ name: '</script>.csv', size: 1, sheets: [{ name: '<!--', columns: ['</script>'], rows: [], rtl: false }] }] } } }, 'he', []);
    expect(page).toContain('sandbox="allow-scripts"');
    // The app may focus its own first field on open, as it can in the app window.
    expect(page).toContain('allow="focus-without-user-activation *"');
    expect(page).toContain('writable:false,project:null');
    expect(page).toContain('"rtl"');
    expect(page.match(/<\/script/g)).toHaveLength(1);
  });

  it('clamps the pane like the classic checker', () => {
    expect(hyperTheatreViewport({ width: 100, height: 5000 })).toEqual({ width: 360, height: 1200 });
    expect(hyperTheatreViewport()).toEqual({ width: 720, height: 800 });
  });
});

it('uses the probe console capture only when the runtime report is missing', async () => {
  const stage = new FakeStage({ inspect: load => clean(load, { report: null, console: ['boom from app'] }) });
  const result = await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(stage));
  expect(result.blocking).toEqual([{ code: 'runtime-error', detail: 'The HyperTheatre runtime did not start; __hyperReport is missing. (on first open with no data)' }]);
  expect(result.warnings).toEqual([{ code: 'console-error', detail: 'console.error: boom from app (on first open with no data)' }]);
});

it('does not add empty-render when an error already explains the blank page', async () => {
  const stage = new FakeStage({ inspect: load => clean(load, { text: 0, report: { ready: true, schema: {}, errors: [{ code: 'crash', detail: 'Render failed', at: 'App.tsx:2' }] } }) });
  const result = await hyperTheatreRehearse(app, compiled, new AbortController().signal, deps(stage));
  expect(codes(result.blocking)).toEqual(['crash']);
});
