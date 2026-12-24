import { describe, expect, it, vi } from 'vitest';
import type { HyperAppCode } from '@shared/HyperAppCode';
import type { HyperAgentEvent } from '@shared/HyperAgent';
import { HYPER_THEATRE_PLACEHOLDER, type HyperTheatreCheckResult, type HyperTheatreChecker, type HyperTheatreCompiled } from '@shared/HyperTheatre/HyperTheatreContract';
import { hyperTheatreCompile } from './HyperTheatreCompile';
import { HyperAgentInfrastructureError } from './HyperAgentHarness';
import { buildHyperTheatre, hyperTheatreRoute, hyperTheatreUngatedFindings, hyperTheatreScriptedEngine, HYPER_THEATRE_MAX_CALLS, type HyperTheatreScriptedTurn } from './HyperTheatreDirector';

const id = '00000000-0000-4000-8000-000000000001';
const request = { id, request: 'Track my reading', linked: false, transport: { kind: 'endpoint' as const, model: 'local' } };

/** Fake compiler: `SYNTAX` on a line is a syntax error; string keys of useCollection/useStored are collected. */
async function compile(app: HyperAppCode): Promise<HyperTheatreCompiled> {
  const diagnostics: HyperTheatreCompiled['diagnostics'] = [], keys = new Set<string>(), modules: HyperTheatreCompiled['modules'] = [];
  for (const [path, code] of Object.entries(app.files)) {
    const line = code.split('\n').findIndex(text => text.includes('SYNTAX'));
    if (line >= 0) diagnostics.push({ code: 'syntax', file: path, line: line + 1, message: 'Unexpected token', severity: 'error' });
    else modules.push({ path, code });
    for (const match of code.matchAll(/use(?:Collection|Stored)\('([^']+)'/g)) keys.add(match[1]!);
  }
  return { ok: !diagnostics.length, modules, css: '', icons: {}, keys: [...keys], diagnostics };
}
/** Fake checker: BOOM blocks, WIDE warns, `fields:{title}` reports a schema. */
function checker(log: HyperAppCode[] = []): HyperTheatreChecker {
  return async (app): Promise<HyperTheatreCheckResult> => {
    log.push(app);
    const code = Object.values(app.files).join('\n');
    const count = (word: string) => code.split(word).length - 1;
    return {
      blocking: Array.from({ length: count('BOOM') }, () => ({ code: 'runtime-error' as const, detail: 'boom is not defined', at: 'App.tsx:2' })),
      warnings: Array.from({ length: count('WIDE') }, () => ({ code: 'overflow-x' as const, detail: 'too wide' })),
      schema: code.includes("useCollection('books'") ? { books: { title: 'text' } } : {},
      shots: [{ id: 'light', dataUrl: 'data:image/jpeg;base64,AA==' }, { id: 'narrow', dataUrl: 'data:image/jpeg;base64,AB==' }],
    };
  };
}
const app = (body: string, header = '<app name="Shelf" subtitle="Books" icon="book" color="iris" world="paper">') =>
  `${header}\n<file path="App.tsx">\nimport { Stage } from 'hyper';\nexport default function App() { const b = useCollection('books'); return <Stage>${body}</Stage>; }\n</file>\n</app>`;
const edit = (search: string, replace: string) => `<edit path="App.tsx">\n<<<<<<< SEARCH\n${search}\n=======\n${replace}\n>>>>>>> REPLACE\n</edit>`;

function run(turns: (string | HyperTheatreScriptedTurn)[], o: { previous?: string; checker?: HyperTheatreChecker; vision?: boolean; signal?: AbortSignal; deadlineMs?: number; input?: object; compile?: typeof compile } = {}) {
  const engine = hyperTheatreScriptedEngine(turns, { contextWindow: 64000, maxOutputTokens: 32000, vision: o.vision ?? false });
  const progress = vi.fn(), events: HyperAgentEvent[] = [];
  const result = buildHyperTheatre({ ...request, previous: o.previous, ...o.input }, progress, o.signal ?? new AbortController().signal, engine, o.checker ?? checker(),
    { compile: o.compile ?? compile, events: event => events.push(event), deadlineMs: o.deadlineMs });
  return { engine, progress, events, result };
}
const parse = (source: string | null | undefined) => JSON.parse(source!) as HyperAppCode;

describe('buildHyperTheatre', () => {
  it('drafts, streams the opening and each file, rehearses and publishes', async () => {
    const h = run([app('<Hero title="Shelf" />')]);
    const result = await h.result;
    expect(result).toMatchObject({ buildId: id, canContinue: false });
    const published = parse(result.app);
    expect(published).toMatchObject({ version: 3, name: 'Shelf', icon: 'book', color: 'iris', world: 'paper', schema: { books: { title: 'text' } } });
    // Opening night: the header yields a placeholder-only source before any file.
    const opening = h.progress.mock.calls.find(([source]) => source && parse(source).files['App.tsx'] === HYPER_THEATRE_PLACEHOLDER);
    expect(opening?.[2]).toBe('generate');
    expect(h.progress.mock.calls.some(([source, , activity, detail]) => activity === 'edit' && detail === 'App.tsx' && parse(source).files['App.tsx'].includes('Hero'))).toBe(true);
    expect(h.progress.mock.calls.at(-1)).toEqual([result.app, false, 'finish']);
    const [sample] = h.engine.requests;
    expect(sample).toMatchObject({ model: 'local', tools: [], toolChoice: 'none', maxOutputTokens: 16000, reasoning: true, stream: true, timeoutMs: 900000 });
    expect(sample!.messages.map(message => message.role)).toEqual(['system', 'user']);
    expect(sample!.messages[1]!.content).toMatch(/^NEW APP:/);
    const plans = h.events.filter(event => event.kind === 'plan.updated');
    expect(plans[0]).toMatchObject({ scope: { kind: 'app-build', id }, plan: { plan: [{ step: 'Design', status: 'in_progress' }, { step: 'Write', status: 'pending' }, { step: 'Rehearse', status: 'pending' }, { step: 'Polish', status: 'pending' }] } });
    expect(plans.at(-1)).toMatchObject({ plan: { plan: [{ status: 'completed' }, { status: 'completed' }, { status: 'completed' }, { status: 'cancelled' }] } });
  });

  it('repairs blocking findings in a fresh context', async () => {
    const h = run([app('BOOM'), { reply: input => { expect(input.messages).toHaveLength(2); expect(input.messages[1]!.content).toContain('[runtime-error] boom is not defined'); return edit('<Stage>BOOM</Stage>', '<Stage>fine</Stage>'); } }]);
    const turns = h.engine.requests;
    const result = await h.result;
    expect(parse(result.app).files['App.tsx']).toContain('<Stage>fine</Stage>');
    expect(turns).toHaveLength(2);
    expect(turns[1]!.messages[1]!.content).toMatch(/^REPAIR:/);
    expect(h.progress.mock.calls.some(([, repairing, activity]) => repairing && activity === 'repair')).toBe(true);
  });

  it('runs one repair for warnings only, then publishes', async () => {
    const h = run([app('WIDE'), edit('<Stage>WIDE</Stage>', '<Stage>WIDE WIDE</Stage>')]);
    const result = await h.result;
    expect(parse(result.app).files['App.tsx']).toContain('<Stage>WIDE</Stage>'); // the worse take was discarded
    expect(h.engine.requests).toHaveLength(2);
  });

  it('keeps the best take and repairs from it', async () => {
    const h = run([
      app('BOOM'),
      edit('<Stage>BOOM</Stage>', '<Stage>BOOM BOOM</Stage>'),
      { reply: input => { expect(input.messages[1]!.content).toContain('<Stage>BOOM</Stage>'); return edit('<Stage>BOOM</Stage>', '<Stage>ok</Stage>'); } },
    ]);
    const result = await h.result;
    expect(parse(result.app).files['App.tsx']).toContain('<Stage>ok</Stage>');
  });

  it('stops early when a repair changes nothing and returns the draft for an unpublishable app', async () => {
    const h = run([app('BOOM'), 'I fixed it.']);
    const result = await h.result;
    expect(result).toMatchObject({ app: null, canContinue: true, incomplete: { reason: 'guard', error: 'App.tsx:2 [runtime-error] boom is not defined' } });
    expect(parse(result.draft).files['App.tsx']).toContain('BOOM');
    expect(h.engine.requests).toHaveLength(2);
  });

  it('never makes more than seven calls', async () => {
    const turns = [app('BOOM'), ...Array.from({ length: 10 }, (_, n) => edit('<Stage>', `<Stage>${n}`))];
    const h = run(turns);
    const result = await h.result;
    expect(result.app).toBeNull();
    expect(h.engine.requests.length).toBe(5); // draft + four repairs
    expect(h.engine.requests.length).toBeLessThanOrEqual(HYPER_THEATRE_MAX_CALLS);
  });

  it('tells the next repair when the previous change made things worse or fixed nothing', async () => {
    const h = run([
      app('BOOM'),
      edit('<Stage>BOOM</Stage>', '<Stage>BOOM WIDE</Stage>'),
      { reply: input => { expect(input.messages[1]!.content).toContain('Your previous change was discarded because it made the app worse (it caused: [overflow-x] too wide)'); return edit('<Stage>BOOM</Stage>', '<Stage>BOOM </Stage>'); } },
      { reply: input => { expect(input.messages[1]!.content).toContain('Your previous change did not fix problem 1.'); return edit('<Stage>BOOM </Stage>', '<Stage>ok</Stage>'); } },
    ]);
    expect(parse((await h.result).app).files['App.tsx']).toContain('<Stage>ok</Stage>');
    expect(h.engine.requests).toHaveLength(4);
  });

  it('says how many problems remain when it stops', async () => {
    const result = await run([app('BOOM BOOM'), 'No.']).result;
    expect(result.incomplete?.error).toBe('2 problems remain. First: App.tsx:2 [runtime-error] boom is not defined');
  });

  it('sends a save control that ignores can.saveFile back for repair', async () => {
    const saving = "<Button onClick={() => saveFile('a.csv', 'x')}>Export</Button>";
    const h = run([app(saving), edit(saving, '{can.saveFile && ' + saving + '}')], { compile: hyperTheatreCompile });
    const result = await h.result;
    expect(h.engine.requests[1]!.messages[1]!.content).toContain('[compile] saveFile works only where this HyperTask can do it. Render the control that calls it only when can.saveFile is true');
    expect(parse(result.app).files['App.tsx']).toContain('{can.saveFile && <Button');
  });

  it('sends compiler warnings to the model with the rehearsal findings', async () => {
    const draft = '<app name="Shelf" subtitle="Books" icon="book" color="iris" world="paper">\n<file path="App.tsx">\nimport { Stage, Icon } from \'hyper\';\nexport default function App() { return <Stage><Icon name="recyle-bin" /></Stage>; }\n</file>\n</app>';
    const h = run([draft, edit('<Icon name="recyle-bin" />', '<Icon name="trash-2" />')], { compile: hyperTheatreCompile });
    const result = await h.result;
    expect(h.engine.requests[1]!.messages[1]!.content).toMatch(/App\.tsx:2 \[compile\] import: There is no icon "recyle-bin"/);
    expect(parse(result.app).files['App.tsx']).toContain('trash-2');
    expect(h.engine.requests).toHaveLength(2);
  });

  it('turns a compile error into a repair', async () => {
    const h = run([app('SYNTAX'), edit('<Stage>SYNTAX</Stage>', '<Stage>ok</Stage>')]);
    const result = await h.result;
    expect(h.engine.requests[1]!.messages[1]!.content).toContain('1. App.tsx:2 [compile] syntax: Unexpected token');
    expect(parse(result.app).files['App.tsx']).toContain('ok');
  });

  it('blocks a revision that drops a saved storage key, and accepts the restoration', async () => {
    const previous = parse(await (async () => (await run([app('x')]).result).app)());
    const h = run([
      edit("const b = useCollection('books');", "const b = useCollection('library');"),
      { reply: input => { expect(input.messages[1]!.content).toContain('[dropped-key]'); return edit("const b = useCollection('library');", "const b = useCollection('books'); const l = useCollection('library');"); } },
    ], { previous: JSON.stringify(previous) });
    const result = await h.result;
    expect(h.engine.requests[0]!.messages[1]!.content).toMatch(/^REVISION:/);
    expect(h.engine.requests[0]!.messages[1]!.content).toContain('<current-file path="App.tsx">');
    const published = parse(result.app);
    expect(published.files['App.tsx']).toContain("useCollection('books')");
    expect(published).toMatchObject({ name: 'Shelf', world: 'paper', schema: { books: { title: 'text' } } });
    expect(h.engine.requests[0]!.messages[1]!.content).toContain('saved data lives here: useCollection or useStored("books") with fields "title" ("text").');
  });

  it('keeps a saved table only through useTable, and offers no draft that reads its name with useCollection', async () => {
    const code = (body: string) => `import { Stage, useCollection, useTable } from 'hyper';\nexport default function App() { ${body} }\n`;
    const table = "const b = useTable('books', { fields: { title: 'text' } }); return <Stage>{b.rows.length}</Stage>;";
    const plain = "const b = useCollection('db:books'); return <Stage>{b.items.length}</Stage>;";
    const tables: HyperTheatreChecker = async () => ({ blocking: [], warnings: [], schema: { 'db:books': { title: 'text' } }, shots: [] });
    const options = { compile: hyperTheatreCompile, checker: tables };
    const previous = JSON.stringify({ format: 'hyper-app-code', version: 3, name: 'Shelf', subtitle: '', icon: 'book', color: 'iris', world: 'paper', files: { 'App.tsx': code(table) }, schema: { 'db:books': { title: 'text' } } });
    const sentBack = '[dropped-key] The app no longer reads useTable("books") with fields "title" ("text") (useTable and "db:books" in useCollection or useStored are different stores)';
    // The same name in useCollection reads a different store, so the table's records would be gone.
    const failed = await run([edit(table, plain), { reply: input => { expect(input.messages[1]!.content).toContain(sentBack); return 'I fixed it.'; } }], { previous, ...options }).result;
    expect(failed).toMatchObject({ app: null, canContinue: true, incomplete: { error: expect.stringContaining('useTable("books")') } });
    // No draft: continuing from one would take its useCollection('db:books') for the app's own store.
    expect(failed.draft).toBeUndefined();
    // Continuing from the published app, it publishes once it reads the table again.
    const h = run([edit(table, table.replace('rows.length}', 'rows.length} books'))], { previous, ...options });
    const restored = await h.result;
    expect(h.engine.requests[0]!.messages[1]!.content).toContain('saved data lives here: useTable("books") with fields "title" ("text").');
    expect(h.engine.requests).toHaveLength(1);
    expect(parse(restored.app).files['App.tsx']).toContain('rows.length} books');
  });

  it('keeps an older app reading its own data under a table name through useCollection', async () => {
    const code = (body: string) => `import { Stage, useCollection, useTable } from 'hyper';\nexport default function App() { ${body} }\n`;
    const plain = "const b = useCollection('db:books'); return <Stage>{b.items.length}</Stage>;";
    const table = "const b = useTable('books', { fields: { title: 'text' } }); return <Stage>{b.rows.length}</Stage>;";
    const checker: HyperTheatreChecker = async () => ({ blocking: [], warnings: [], schema: { 'db:books': { title: 'text' } }, shots: [] });
    const options = { compile: hyperTheatreCompile, checker };
    const previous = JSON.stringify({ format: 'hyper-app-code', version: 3, name: 'Shelf', subtitle: '', icon: 'book', color: 'iris', world: 'paper', files: { 'App.tsx': code(plain) }, schema: { 'db:books': { title: 'text' } } });
    // A revision that keeps that read publishes, labelled as the hook it uses and with no warning to move it.
    const h = run([edit('length}', 'length} books')], { previous, ...options });
    const kept = await h.result;
    expect(h.engine.requests[0]!.messages[1]!.content).toContain('saved data lives here: useCollection or useStored("db:books") with fields "title" ("text").');
    expect(h.engine.requests).toHaveLength(1);
    expect(parse(kept.app).files['App.tsx']).toContain('b.items.length} books');
    // Moving it to useTable would leave those records behind in the key-value store, so it is sent back.
    const sentBack = '[dropped-key] The app no longer reads useCollection or useStored("db:books") with fields "title" ("text") (useTable and "db:books" in useCollection or useStored are different stores)';
    const moved = await run([edit(plain, table), { reply: input => { expect(input.messages[1]!.content).toContain(sentBack); return 'I fixed it.'; } }], { previous, ...options }).result;
    expect(moved).toMatchObject({ app: null, incomplete: { error: expect.stringContaining('useCollection or useStored("db:books")') } });
    // Nor is that draft offered: continuing from it would forget the key-value store.
    expect(moved.draft).toBeUndefined();
    // An app that read both keeps both.
    const both = JSON.stringify({ ...JSON.parse(previous), files: { 'App.tsx': code("const a = useCollection('db:books'); const b = useTable('books', { fields: { title: 'text' } }); return <Stage>{a.items.length + b.rows.length}</Stage>;") } });
    const one = await run([edit("const a = useCollection('db:books'); ", '') + '\n' + edit('a.items.length + b.rows.length', 'b.rows.length'), 'I fixed it.'], { previous: both, ...options }).result;
    expect(one).toMatchObject({ app: null, incomplete: { error: expect.stringContaining('useCollection or useStored("db:books")') } });
    expect(one.draft).toBeUndefined();
    // A failed draft that keeps both reads is still offered.
    const blocked: HyperTheatreChecker = async () => ({ blocking: [{ code: 'runtime-error', detail: 'Boom' }], warnings: [], schema: { 'db:books': { title: 'text' } }, shots: [] });
    const kept2 = await run([edit('a.items.length + b.rows.length', 'b.rows.length + a.items.length'), 'I fixed it.'], { previous: both, compile: hyperTheatreCompile, checker: blocked }).result;
    expect(parse(kept2.draft).files['App.tsx']).toContain('b.rows.length + a.items.length');
  });

  it.each([
    ['useCollection with useTotals still counting the table', "const b = useCollection('db:books'); const n = useTotals('books'); return <Stage>{b.items.length + n.count}</Stage>;"],
    ['a useTable look-alike', "const other = { useTable: (name: string) => ({ rows: [name] }) }; const b = other.useTable('books'); return <Stage>{b.rows.length}</Stage>;"],
    ['useCollection with the name built at run time', "const key = ['db', 'books'].join(':'); const b = useCollection(key, { fields: { title: 'text' } }); return <Stage>{b.items.length}</Stage>;"],
  ])('sends back a revision that keeps a saved table only through %s', async (_kind, body) => {
    const code = (text: string) => `import { Stage, useCollection, useTable, useTotals } from 'hyper';\nexport default function App() { ${text} }\n`;
    const table = "const b = useTable('books', { fields: { title: 'text' } }); return <Stage>{b.rows.length}</Stage>;";
    const tables: HyperTheatreChecker = async () => ({ blocking: [], warnings: [], schema: { 'db:books': { title: 'text' } }, shots: [] });
    const previous = JSON.stringify({ format: 'hyper-app-code', version: 3, name: 'Shelf', subtitle: '', icon: 'book', color: 'iris', world: 'paper', files: { 'App.tsx': code(table) }, schema: { 'db:books': { title: 'text' } } });
    const result = await run([edit(table, body), 'I fixed it.'], { previous, compile: hyperTheatreCompile, checker: tables }).result;
    expect(result).toMatchObject({ app: null, incomplete: { error: expect.stringContaining('The app no longer reads useTable("books")') } });
  });

  it('does not count a table read in a file the app no longer loads', async () => {
    const tables: HyperTheatreChecker = async () => ({ blocking: [], warnings: [], schema: { 'db:books': { title: 'text' } }, shots: [] });
    const books = "import { useTable } from 'hyper';\nexport function Books() { const b = useTable('books', { fields: { title: 'text' } }); return <p>{b.rows.length}</p>; }\n";
    const shown = "import { Stage } from 'hyper';\nimport { Books } from './parts/Books';\nexport default function App() { return <Stage><Books /></Stage>; }\n";
    const previous = JSON.stringify({ format: 'hyper-app-code', version: 3, name: 'Shelf', subtitle: '', icon: 'book', color: 'iris', world: 'paper', files: { 'App.tsx': shown, 'parts/Books.tsx': books }, schema: { 'db:books': { title: 'text' } } });
    const replaced = "<file path=\"App.tsx\">\nimport { Stage, useCollection } from 'hyper';\nexport default function App() { const b = useCollection('db:books'); return <Stage>{b.items.length}</Stage>; }\n</file>";
    const result = await run([replaced, 'I fixed it.'], { previous, compile: hyperTheatreCompile, checker: tables }).result;
    expect(result).toMatchObject({ app: null, incomplete: { error: expect.stringContaining('The app no longer reads useTable("books")') } });
  });

  it('publishes and renames an app whose own object has a useTable method, with no saved table', async () => {
    const body = "const other = { useTable: (name: string) => name }; return <Stage>{other.useTable('books')}</Stage>;";
    const first = await run([`<app name="Shelf" icon="book" color="iris" world="paper">\n<file path="App.tsx">\nimport { Stage } from 'hyper';\nexport default function App() { ${body} }\n</file>\n</app>`], { compile: hyperTheatreCompile, checker: async () => ({ blocking: [], warnings: [], schema: {}, shots: [] }) }).result;
    expect(parse(first.app).schema ?? {}).toEqual({});
    const renamed = await run(['<app name="Library">\n</app>'], { previous: first.app!, compile: hyperTheatreCompile, checker: async () => ({ blocking: [], warnings: [], schema: {}, shots: [] }) }).result;
    expect(parse(renamed.app)).toMatchObject({ name: 'Library' });
  });

  it('publishes a revision that only renames the app through its header', async () => {
    const previous = (await run([app('x')]).result).app!;
    const result = await run(['<app name="Reading log">\n</app>'], { previous }).result;
    expect(parse(result.app)).toMatchObject({ name: 'Reading log', files: parse(previous).files });
  });

  it('asks once to keep a saved field a revision renamed, and publishes the fields the app declares', async () => {
    const previous = (await run([app('x')]).result).app!;
    const renaming: HyperTheatreChecker = async (candidate, compiled, signal) => ({ ...await checker()(candidate, compiled, signal),
      schema: (Object.values(candidate.files).join('\n').includes('NAMEFIELD') ? { books: { name: 'text' } } : { books: { title: 'text' } }) as HyperTheatreCheckResult['schema'] });
    const h = run([edit('<Stage>x</Stage>', '<Stage>NAMEFIELD</Stage>'), 'The person asked for it.'], { previous, checker: renaming });
    const result = await h.result;
    expect(h.engine.requests[1]!.messages[1]!.content).toContain('no longer reads the field "title" ("text") of useCollection or useStored("books")');
    expect(parse(result.app).schema).toEqual({ books: { name: 'text' } });
  });

  it('keeps the previous world and hue unless the header sets them', async () => {
    const base = parse((await run([app('x')]).result).app);
    const previous = JSON.stringify({ ...base, world: 'ink', hue: 120 });
    expect(parse((await run([edit('<Stage>x</Stage>', '<Stage>y</Stage>')], { previous }).result).app)).toMatchObject({ world: 'ink', hue: 120 });
    expect(parse((await run(['<app world="arcade">\n' + edit('<Stage>x</Stage>', '<Stage>y</Stage>') + '\n</app>'], { previous }).result).app)).toMatchObject({ world: 'arcade', hue: 120, name: 'Shelf' });
  });

  it('treats a placeholder-only previous source as a new app and keeps its world', async () => {
    const previous = JSON.stringify({ format: 'hyper-app-code', version: 3, name: 'New', subtitle: '', icon: 'grid', color: 'ocean', world: 'midnight', files: { 'App.tsx': HYPER_THEATRE_PLACEHOLDER } });
    const h = run([app('x', '<app name="Shelf">')], { previous });
    const result = await h.result;
    expect(h.engine.requests[0]!.messages[1]!.content).toMatch(/^NEW APP:/);
    expect(parse(result.app)).toMatchObject({ name: 'Shelf', world: 'midnight' });
  });

  it('continues a cut-off draft once with the complete files listed', async () => {
    const cut = `<app name="Shelf" world="garden">\n<file path="App.tsx">\nimport { List } from './parts/List';\nexport default function App() { return <Stage><List /></Stage>; }\n</file>\n<file path="parts/List.tsx">\nexport function List() { return <ul>`;
    const h = run([
      { reply: cut, finish: 'length' },
      { reply: input => {
        expect(input.messages.map(message => message.role)).toEqual(['system', 'user', 'assistant', 'user']);
        expect(input.messages[2]!.content).toContain('<file path="App.tsx">');
        expect(input.messages[2]!.content).not.toContain('parts/List.tsx');
        expect(input.messages[3]!.content).toContain('These files arrived complete: App.tsx');
        return '<file path="parts/List.tsx">\nexport function List() { return <ul />; }\n</file>\n</app>';
      } },
    ]);
    const result = await h.result;
    expect(Object.keys(parse(result.app).files).sort()).toEqual(['App.tsx', 'parts/List.tsx']);
    expect(parse(result.app).world).toBe('garden');
  });

  it('never returns a placeholder-only draft', async () => {
    const h = run(['Sorry, I cannot.', 'Still no.']);
    const result = await h.result;
    expect(result).toMatchObject({ app: null, draft: undefined, incomplete: { reason: 'guard' } });
    expect(h.engine.requests[1]!.messages[1]!.content).toContain('no <file> or <edit> blocks');
  });

  it('reports cancel, deadline and model failure honestly', async () => {
    const controller = new AbortController();
    const cancelled = run([{ reply: () => { controller.abort(); return app('x'); } }], { signal: controller.signal });
    expect(await cancelled.result).toMatchObject({ app: null, canContinue: true, incomplete: { reason: 'cancelled' } });

    const slow: HyperTheatreChecker = (_app, _compiled, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    expect(await run([app('x')], { checker: slow, deadlineMs: 30 }).result).toMatchObject({ app: null, incomplete: { reason: 'time' } });

    const failed = await run([{ error: Object.assign(new Error('Endpoint said no'), { status: 400 }) }]).result;
    expect(failed).toMatchObject({ app: null, draft: undefined, incomplete: { reason: 'failed', error: expect.stringContaining('Endpoint said no') } });
  });

  it('returns the written draft when the first rehearsal fails', async () => {
    const broken: HyperTheatreChecker = async () => { throw new Error('window closed'); };
    const result = await run([app('x')], { checker: broken }).result;
    expect(result).toMatchObject({ app: null, canContinue: true, incomplete: { reason: 'failed', error: expect.stringContaining('window closed') } });
    expect(parse(result.draft).files['App.tsx']).toContain('<Stage>x</Stage>');
  });

  it('retries a rehearsal once when its window fails, then reports a second failure', async () => {
    let calls = 0;
    const flaky: HyperTheatreChecker = async (candidate, compiled, signal) => { if (++calls === 1) throw new HyperAgentInfrastructureError('The rehearsal window stopped while the interaction check attached'); return checker()(candidate, compiled, signal); };
    expect(await run([app('x')], { checker: flaky }).result).toMatchObject({ canContinue: false, app: expect.stringContaining('hyper-app-code') });
    expect(calls).toBe(2);
    const down: HyperTheatreChecker = async () => { calls++; throw new HyperAgentInfrastructureError('Rehearsal window failed'); };
    calls = 0;
    expect(await run([app('x')], { checker: down }).result).toMatchObject({ app: null, incomplete: { reason: 'failed', error: expect.stringContaining('Rehearsal window failed') } });
    expect(calls).toBe(2);
  });

  it('does not publish a repair while one of its edits failed to apply', async () => {
    const h = run([app('BOOM'), edit('<Stage>BOOM</Stage>', '<Stage>fine</Stage>') + '\n' + edit('NOT IN THE FILE', 'x'), edit('<Stage>fine</Stage>', '<Stage>fine!</Stage>')]);
    const result = await h.result;
    expect(h.engine.requests).toHaveLength(3);
    expect(h.engine.requests[2]!.messages[1]!.content).toContain('did not match the current file');
    expect(parse(result.app).files['App.tsx']).toContain('<Stage>fine!</Stage>');
  });

  it('keeps guarding saved keys when a failed revision is continued', async () => {
    const stored = (key: string) => `<app name="Goal" icon="target" color="iris">\n<file path="App.tsx">\nexport default function App() { const [g] = useStored('${key}', 0); return <Stage>{g}</Stage>; }\n</file>\n</app>`;
    const previous = (await run([stored('goal')]).result).app!;
    const failed = await run([edit("useStored('goal'", "useStored('target'"), 'I fixed it.'], { previous }).result;
    expect(failed).toMatchObject({ app: null, incomplete: { error: expect.stringContaining('"goal"') } });
    expect(parse(failed.draft).schema).toEqual({ goal: {} });
    // The studio continues from the draft: the person's data still lives under "goal".
    const resumed = await run([edit('{g}', '{g} days'), 'I fixed it.'], { previous: failed.draft! }).result;
    expect(resumed).toMatchObject({ app: null, incomplete: { error: expect.stringContaining('"goal"') } });
    // Restoring the saved key is enough: the key the draft tried is not guarded.
    const restored = await run([edit("useStored('target'", "useStored('goal'")], { previous: failed.draft! }).result;
    expect(parse(restored.app).schema).toEqual({ goal: {} });
  });

  it('tells the model the column names of each attached sheet, .xlsx included, as the real reader sees them', async () => {
    const { hyperAppDocumentJob } = await import('./HyperAppCapabilities/HyperAppDocumentWorker');
    const { mkdtempSync, readFileSync, rmSync } = await import('node:fs'), { tmpdir } = await import('node:os'), path = await import('node:path');
    const dir = mkdtempSync(path.join(tmpdir(), 'hyper-director-sheet-')), output = path.join(dir, 'costs.xlsx');
    try {
      const made = await hyperAppDocumentJob({ op: 'makeSheet', output, format: 'xlsx', sheets: [{ name: 'Q1', columns: ['Vendor', 'סכום (₪)'], rows: [['Acme', 12]] }],
        limits: { cellsIn: 100000, cellsOut: 200000, chars: 8 * 1024 * 1024, text: 1000000, html: 8 * 1024 * 1024, pages: 2_000, side: 4_096 } });
      expect(made.ok).toBe(true);
      const h = run([app('<Hero title="Costs" />')], { input: { uploads: [{ name: 'costs.xlsx', data: new Uint8Array(readFileSync(output)) }] } });
      await h.result;
      const content = h.engine.requests[0]!.messages[1]!.content;
      expect(content).toContain('"sheets":[{"file":"costs.xlsx","sheet":"Q1","columns":["Vendor","סכום (₪)"]}]');
      expect(content).toContain('exactly as readSheet returns them');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30000);

  it('polishes once with the rehearsal screenshots when the model has vision', async () => {
    const h = run([app('WIDE'), edit('<Stage>WIDE</Stage>', '<Stage>WIDE</Stage>{/* same */}'), { reply: input => {
      expect((input.messages[1] as { images?: string[] }).images).toEqual(['data:image/jpeg;base64,AA==', 'data:image/jpeg;base64,AB==']);
      expect(input.messages[1]!.content).toMatch(/^POLISH:/);
      return edit('<Stage>WIDE</Stage>', '<Stage>calm</Stage>');
    } }], { vision: true });
    const result = await h.result;
    expect(parse(result.app).files['App.tsx']).toContain('<Stage>calm</Stage>');
    expect(h.engine.requests).toHaveLength(3);
  });

  it('sends no screenshots when the rehearsal loaded an attached file the model has not read in full', async () => {
    for (const [uploads, requests] of [
      [[{ name: 'costs.xlsx', data: new Uint8Array([1]) }], 1],
      [[{ name: 'long.csv', data: new Uint8Array(16001).fill(65) }], 1],
      [[{ name: 'short.csv', data: new Uint8Array([65, 10]) }, { name: 'logo.png', data: new Uint8Array([1]) }], 2],
    ] as const) {
      const h = run([app('x'), 'OK'], { vision: true, input: { uploads: uploads.map(file => ({ ...file })) } });
      await h.result;
      expect(h.engine.requests).toHaveLength(requests);
    }
  });

  it('accepts an OK polish without another rehearsal', async () => {
    const log: HyperAppCode[] = [];
    const h = run([app('x'), 'OK'], { vision: true, checker: checker(log) });
    expect(parse((await h.result).app).files['App.tsx']).toContain('<Stage>x</Stage>');
    expect(log).toHaveLength(1);
  });

  it('sends Point and Fix it context, and no stored data', async () => {
    const h = run([app('x')], { input: { focus: { at: 'App.tsx:2', tag: 'button', text: 'Add' }, errors: ['boom'] } });
    await h.result;
    const user = h.engine.requests[0]!.messages[1]!.content!;
    expect(user).toContain('The person pointed at <button> "Add" at App.tsx:2. Change that.');
    expect(user).toContain('"errors":["boom"]');
    expect(user).not.toContain('hyperCodeStorage');
  });
});

describe('hyperTheatreUngatedFindings', () => {
  const source = (files: Record<string, string>): HyperAppCode => ({ format: 'hyper-app-code', version: 3, name: 'x', subtitle: '', icon: 'grid', color: 'ocean', files });
  const check = async (app: HyperAppCode) => hyperTheatreUngatedFindings(app, await hyperTheatreCompile(app)).map(item => `${item.at} ${item.detail.split(' ')[0]}`);
  it('finds ungated calls through the real compiler, also without an import', async () => {
    expect(await check(source({ 'App.tsx': "import { Stage, saveFile } from 'hyper';\nexport default function App() {\n  return <Stage><button onClick={() => saveFile('a.txt', 'x')}>Save</button><button onClick={() => removeBackground('x')}>Cut</button></Stage>;\n}\n" })))
      .toEqual(['App.tsx:3 saveFile', 'App.tsx:3 removeBackground']);
  }, 30000);
  it('accepts a gate anywhere in the app and ignores look-alikes', async () => {
    expect(await check(source({ 'App.tsx': "import { Stage, can } from 'hyper';\nimport { Export } from './parts/Export';\nexport default function App() { return <Stage>{can.saveFile ? <Export /> : null}</Stage>; }\n",
      'parts/Export.tsx': "import { Button, saveFile } from 'hyper';\nexport function Export() { return <Button onClick={() => saveFile('a.txt', 'x')}>Save</Button>; }\n" }))).toEqual([]);
    expect(await check(source({ 'App.tsx': "import { Stage, Button, can as caps, saveFile } from 'hyper';\nexport default function App() { return <Stage>{caps.saveFile && <Button onClick={() => saveFile('a.txt', 'x')}>Save</Button>}</Stage>; }\n" }))).toEqual([]);
    expect(await check(source({ 'App.tsx': "import { Stage } from 'hyper';\nconst saveFile = (name: string) => name;\nexport default function App() { return <Stage>{saveFile('a')}</Stage>; }\n" }))).toEqual([]);
  }, 30000);
});

describe('hyperTheatreRoute', () => {
  it('sends new apps to the theatre unless disabled, and revisions by source version', () => {
    vi.stubEnv('HYPER_APP_THEATRE', '');
    expect(hyperTheatreRoute()).toBe(true);
    vi.stubEnv('HYPER_APP_THEATRE', '0');
    expect(hyperTheatreRoute()).toBe(false);
    expect(hyperTheatreRoute(JSON.stringify({ format: 'hyper-app-code', version: 3 }))).toBe(true);
    expect(hyperTheatreRoute(JSON.stringify({ format: 'hyper-app-code', version: 2 }))).toBe(false);
    expect(hyperTheatreRoute('<main>legacy</main>')).toBe(false);
    vi.unstubAllEnvs();
  });
});
