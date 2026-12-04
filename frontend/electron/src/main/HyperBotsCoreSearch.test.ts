// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildHyperDocumentInitialData, hyperDocumentDefaultPayload } from '@shared/HyperDocumentModel';
import { HyperDocumentCoreFake } from '@shared/HyperDocumentCoreFake';
import { HYPER_BOTS_TOOLS } from '@shared/HyperBots';
import { DatabaseIdPBSchema, DatabaseViewIdPBSchema } from '@shared/protobuf/hyper-database2/database_entities_pb';
import { DatabaseExportDataPBSchema, DatabaseExportDataType } from '@shared/protobuf/hyper-database2/share_entities_pb';
import { ErrorCode } from '@shared/protobuf/hyper-error/code_pb';
import { HyperErrorSchema } from '@shared/protobuf/hyper-error/errors_pb';
import { RepeatedViewPBSchema, ViewLayoutPB, ViewPBSchema, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { AuthTypePB } from '@shared/protobuf/hyper-user/workspace_pb';
import { hyperBotsReadIdentity } from './HyperBotsHub';
import { HyperBotsTools } from './HyperBotsConnectors';
import { HYPER_BOTS_SEARCH_LIMITS, hyperBotsCoreSearchTools, hyperBotsSearchRows, hyperBotsSearchSnippet, hyperBotsSearchTerms } from './HyperBotsCoreSearch';
import type { HyperBotsProjectRequest } from './HyperBotsProjectCore';
import { HyperBotsToolError } from './HyperBotsRuntime';
import { Status } from './core/protocol';

const signal = new AbortController().signal;
const ok = <D extends DescMessage>(schema: D, value: MessageInitShape<D>) => ({ status: Status.Ok, payload: toBinary(schema, create(schema, value)) });
const failed = (code: ErrorCode) => ({ ...ok(HyperErrorSchema, { code, msg: 'raw diagnostic' }), status: Status.Err });
const page = (id: string, name: string, parentViewId: string, over: Exclude<MessageInitShape<typeof ViewPBSchema>, ViewPB> = {}) =>
  create(ViewPBSchema, { id, name, parentViewId, layout: ViewLayoutPB.Document, ...over });
const markdown = (text: string) => buildHyperDocumentInitialData(hyperDocumentDefaultPayload('markdown', { markdown: text }));

/** DatabaseData as collab-database serializes it (ExportRawDatabaseData). */
const database = (id: string, rows: Array<{ id: string; title: string; notes?: string; status?: string }>) => JSON.stringify({
  database_id: id,
  views: [],
  fields: [
    { id: 'f_title', name: 'Name', field_type: 0, is_primary: true, type_options: {} },
    { id: 'f_notes', name: 'Notes', field_type: 0, is_primary: false, type_options: {} },
    { id: 'f_status', name: 'Status', field_type: 3, is_primary: false, type_options: { 3: { content: JSON.stringify({ options: [{ id: 'o1', name: 'Blocked', color: 'Pink' }, { id: 'o2', name: 'Done', color: 'Green' }], disable_color: false }) } } },
    { id: 'f_done', name: 'Done', field_type: 5, is_primary: false, type_options: {} },
  ],
  rows: rows.map(row => ({ id: row.id, database_id: id, height: 36, visibility: true, created_at: 1, modified_at: 1, cells: {
    f_title: { data: row.title, field_type: 0 }, ...(row.notes && { f_notes: { data: row.notes, field_type: 0 } }),
    ...(row.status && { f_status: { data: row.status, field_type: 3 } }), f_done: { data: 'Yes', field_type: 5 },
  } })),
});

async function fixture() {
  const docs = new HyperDocumentCoreFake();
  docs.docs.set('plan', markdown('# Launch plan\n\nThe **budget** review happens on Friday with finance.'));
  docs.docs.set('notes', markdown('Random notes about lunch.'));
  docs.docs.set('archive', markdown('Old budget from 2020.'));
  const state = {
    workspaceId: 'workspace',
    views: [
      page('workspace', 'Workspace root', ''),
      page('space', 'Team space', 'workspace', { oneOfExtra: { case: 'extra', value: JSON.stringify({ is_space: true }) } }),
      page('plan', 'Launch plan', 'space'),
      page('notes', 'Budget', 'space'),
      page('tracker', 'Tracker', 'space', { layout: ViewLayoutPB.Grid }),
      page('tracker-board', 'Tracker board', 'tracker', { layout: ViewLayoutPB.Board }),
      page('other', 'Other space', 'workspace', { oneOfExtra: { case: 'extra', value: JSON.stringify({ is_space: true }) } }),
      page('archive', 'Archive', 'other'),
    ] as ViewPB[],
    databases: { tracker: 'db1', 'tracker-board': 'db1' } as Record<string, string>,
    data: { db1: database('db1', [{ id: 'r1', title: 'Budget approval', status: 'o1' }, { id: 'r2', title: 'Hiring', notes: 'Needs budget sign-off', status: 'o2' }, { id: 'r3', title: 'Offsite' }]) } as Record<string, string>,
    events: [] as string[],
    fail: undefined as ((event: string, id?: string) => ErrorCode | undefined) | undefined,
  };
  const profile = create(UserProfilePBSchema, { id: 7n, email: 'owner@example.com', name: 'Owner', userAuthType: AuthTypePB.Server });
  const request: HyperBotsProjectRequest = vi.fn(async (event: string, payload: Uint8Array) => {
    state.events.push(event);
    switch (event) {
      case 'GetUserProfile': return ok(UserProfilePBSchema, profile);
      case 'GetCurrentWorkspaceSetting': return ok(WorkspaceLatestPBSchema, { workspaceId: state.workspaceId });
      case 'GetAllViews': return ok(RepeatedViewPBSchema, { items: state.views });
      case 'GetDocumentData': return state.fail?.(event) !== undefined ? failed(state.fail(event)!) : docs.request(event, payload);
      case 'GetDatabaseId': {
        const id = state.databases[fromBinary(DatabaseViewIdPBSchema, payload).value];
        return id ? ok(DatabaseIdPBSchema, { value: id }) : failed(ErrorCode.RecordNotFound);
      }
      case 'ExportRawDatabaseData': {
        const id = state.databases[fromBinary(DatabaseViewIdPBSchema, payload).value]!;
        return ok(DatabaseExportDataPBSchema, { exportType: DatabaseExportDataType.RawDatabaseData, data: state.data[id] });
      }
      default: throw new Error(`Unexpected event ${event}`);
    }
  });
  const identity = await hyperBotsReadIdentity(request);
  const [tool] = hyperBotsCoreSearchTools({ request, userKey: identity!.key });
  const search = async (args: unknown, botId?: string) => {
    const parsed = tool!.parse(args);
    const approved = await tool!.bind!(parsed, signal);
    return await tool!.run(parsed, signal, approved.fingerprint, { delivery: null, ...(botId && { botId }) }) as Record<string, unknown> & { items: Array<Record<string, unknown>> };
  };
  const count = (event: string) => state.events.filter(item => item === event).length;
  return { state, docs, request, tool: tool!, search, count, identity: identity! };
}

const limits = { ...HYPER_BOTS_SEARCH_LIMITS };
afterEach(() => { Object.assign(HYPER_BOTS_SEARCH_LIMITS, limits); });

describe('search core domain', () => {
  it('is one read tool with a small spec', async () => {
    const { tool } = await fixture();
    expect(HYPER_BOTS_TOOLS.hypertask_search_workspace).toMatchObject({ access: 'read', group: 'core-search', core: true });
    expect(tool.parameters).toMatchObject({ type: 'object', additionalProperties: false });
    expect(JSON.stringify(new HyperBotsTools([tool]).specs([tool.name])).length).toBeLessThan(2_500);
  });

  it('validates arguments strictly', async () => {
    const { tool } = await fixture();
    for (const args of [{}, { query: '' }, { query: 'two\nlines' }, { query: 'x'.repeat(201) }, { query: 'x', sources: [] }, { query: 'x', sources: ['files'] },
      { query: 'x', limit: 26 }, { query: 'x', parentId: 'a b' }, { query: 'x', extra: 1 }, { query: 'x', offset: 2 }, { query: 'x', cursor: '2' },
      { query: 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike' }]) {
      expect(() => tool.parse(args), JSON.stringify(args)).toThrow(HyperBotsToolError);
    }
  });

  it('finds page titles, document text and database rows, best matches first, with paths and snippets', async () => {
    const t = await fixture();
    const result = await t.search({ query: 'budget' });
    expect(result.total).toBe(5);
    expect(result.items.map(item => `${item.type}:${item.id}`)).toEqual(['page:notes', 'row:r1', 'page:plan', 'page:archive', 'row:r2']);
    expect(result.items[0]).toMatchObject({ type: 'page', viewId: 'notes', title: 'Budget', path: 'Team space / Budget', layout: 'document', matched: ['title'] });
    expect(result.items[1]).toMatchObject({ type: 'row', id: 'r1', viewId: 'tracker', databaseId: 'db1', title: 'Budget approval', path: 'Team space / Tracker', field: 'Name', matched: ['cell'] });
    expect(result.items[2]).toMatchObject({ matched: ['content'], snippet: expect.stringContaining('budget review happens on Friday') });
    expect(result.items[2]!.snippet).not.toContain('**');
    expect(result.items[4]).toMatchObject({ title: 'Hiring', field: 'Notes', snippet: 'Needs budget sign-off' });
    expect(result.scanned).toEqual({ documents: 3, databases: 1, rows: 3 });
    // A database with a grid and a board view is read once.
    expect(t.count('ExportRawDatabaseData')).toBe(1);
    expect(result).not.toHaveProperty('incomplete');
  });

  it('matches every word, select option names, and filters by source and parent', async () => {
    const t = await fixture();
    expect((await t.search({ query: 'friday finance' })).items.map(item => item.id)).toEqual(['plan']);
    expect((await t.search({ query: 'friday budget lunch' })).total).toBe(0);
    expect((await t.search({ query: 'blocked' })).items).toEqual([expect.objectContaining({ id: 'r1', field: 'Status', snippet: 'Blocked' })]);
    const rowsOnly = await t.search({ query: 'budget', sources: ['rows'] });
    expect(rowsOnly.items.map(item => item.id)).toEqual(['r1', 'r2']);
    expect(rowsOnly.scanned).toEqual({ documents: 0, databases: 1, rows: 3 });
    const titles = await t.search({ query: 'budget', sources: ['titles'] });
    expect(titles.items.map(item => item.id)).toEqual(['notes']);
    expect((await t.search({ query: 'budget', parentId: 'other' })).items.map(item => item.id)).toEqual(['archive']);
    await expect(t.search({ query: 'budget', parentId: 'missing' })).rejects.toThrow(/No page with that ID/);
  });

  it('pages through one result list with cursors, re-reading only the items it returns', async () => {
    const t = await fixture();
    const first = await t.search({ query: 'budget', limit: 2 });
    expect(first).toMatchObject({ total: 5, offset: 0, nextCursor: expect.stringMatching(/^[0-9a-f]{24}\.2$/) });
    const reads = t.count('GetDocumentData');
    const second = await t.search({ query: 'budget', limit: 2, cursor: first.nextCursor });
    // The same search, spelled differently, continues too.
    const third = await t.search({ query: 'Budget  ', limit: 2, cursor: second.nextCursor });
    // Page two re-reads its two document hits, page three its row; nothing is searched again.
    expect(t.count('GetDocumentData')).toBe(reads + 2);
    expect([...first.items, ...second.items, ...third.items].map(item => item.id)).toEqual(['notes', 'r1', 'plan', 'archive', 'r2']);
    expect(third).toMatchObject({ offset: 4 });
    expect(third).not.toHaveProperty('nextCursor');
    await expect(t.search({ query: 'finance', cursor: first.nextCursor })).rejects.toMatchObject({ kind: 'args', message: expect.stringMatching(/different search/) });
  });

  it('leaves out results that changed since the search, and refreshes the others', async () => {
    const t = await fixture();
    const first = await t.search({ query: 'budget', sources: ['documents'], limit: 1 });
    expect(first.items.map(item => item.id)).toEqual(['plan']);
    t.docs.docs.set('archive', markdown('Old plans from 2020.'));
    t.state.views.find(view => view.id === 'plan')!.name = 'Renamed plan';
    const rest = await t.search({ query: 'budget', sources: ['documents'], limit: 5, cursor: first.nextCursor });
    expect(rest).toMatchObject({ total: 2, items: [], changedSinceSearch: expect.stringMatching(/^1 result/) });
    expect(rest).not.toHaveProperty('nextCursor');
    t.docs.docs.set('plan', markdown('Our budget moved to Monday.'));
    t.docs.docs.set('archive', markdown('The budget from 2020.'));
    const again = await t.search({ query: 'budget', sources: ['documents'], limit: 1 });
    t.docs.docs.set('archive', markdown('The budget changed in 2021.'));
    const fresh = await t.search({ query: 'budget', sources: ['documents'], limit: 1, cursor: again.nextCursor });
    expect(fresh.items).toEqual([expect.objectContaining({ id: 'archive', snippet: 'The budget changed in 2021.' })]);
  });

  it('keeps each search’s cursor to its own results when other searches run in between', async () => {
    const t = await fixture();
    const a = await t.search({ query: 'budget', sources: ['titles', 'documents'], limit: 1 });
    expect(a.items[0]!.id).toBe('notes');
    t.state.views.unshift(page('promoted', 'Budget', 'space'));
    const b = await t.search({ query: 'budget', sources: ['titles', 'documents'], limit: 1 });
    expect(b.items[0]!.id).toBe('promoted');
    const next = await t.search({ query: 'budget', sources: ['titles', 'documents'], limit: 1, cursor: a.nextCursor });
    expect(next.items.map(item => item.id)).toEqual(['plan']);
    expect(b.nextCursor).not.toBe(a.nextCursor);
  });

  it('scopes a search’s cursors to the bot, account and workspace that ran it', async () => {
    const t = await fixture();
    const first = await t.search({ query: 'budget', limit: 1 }, 'scout');
    expect(first.nextCursor).toBeDefined();
    // Another bot cannot continue it, nor can a run without a bot; the owner bot still can.
    await expect(t.search({ query: 'budget', limit: 1, cursor: first.nextCursor }, 'other-bot')).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/another bot/) });
    await expect(t.search({ query: 'budget', limit: 1, cursor: first.nextCursor })).rejects.toMatchObject({ kind: 'refused' });
    expect((await t.search({ query: 'budget', limit: 1, cursor: first.nextCursor }, 'scout')).offset).toBe(1);
    // Nor the same bot after the owner switched workspaces (the approval is for the new workspace).
    t.state.workspaceId = 'other-workspace';
    await expect(t.search({ query: 'budget', limit: 1, cursor: first.nextCursor }, 'scout')).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/workspace/) });
  });

  it('refuses an expired cursor instead of continuing a different result list', async () => {
    const t = await fixture();
    const first = await t.search({ query: 'budget', limit: 1 });
    t.state.views.unshift(page('promoted', 'Budget', 'space'));
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60_000);
    try {
      await expect(t.search({ query: 'budget', limit: 1, cursor: first.nextCursor })).rejects.toMatchObject({ kind: 'args', message: expect.stringMatching(/expired/) });
    } finally {
      clock.mockRestore();
    }
    await expect(t.search({ query: 'budget', limit: 1, cursor: '0123456789abcdef01234567.1' })).rejects.toThrow(/expired.*or is unknown/);
  });

  it('accepts every cursor it hands out, also past 100,000 results', async () => {
    const t = await fixture();
    t.state.views.length = 0;
    for (let db = 0; db < 11; db++) {
      const id = 'db-' + db;
      t.state.views.push(page(id, 'Database ' + db, 'workspace', { layout: ViewLayoutPB.Grid }));
      t.state.databases[id] = id;
      t.state.data[id] = JSON.stringify({ database_id: id, fields: [{ id: 'f', name: 'Name', field_type: 0, is_primary: true, type_options: {} }],
        rows: Array.from({ length: 10_000 }, (_, index) => ({ id: 'row-' + index, cells: { f: { data: 'needle' } } })) });
    }
    const first = await t.search({ query: 'needle', sources: ['rows'], limit: 1 });
    expect(first.total).toBe(110_000);
    // A cursor's position is opaque to the model; one far down the list is as valid as the next one.
    const far = String(first.nextCursor).replace(/\.[0-9a-z]+$/, '.' + (109_998).toString(36));
    const middle = await t.search({ query: 'needle', sources: ['rows'], limit: 1, cursor: far });
    expect(middle).toMatchObject({ offset: 109_998, nextCursor: expect.any(String) });
    expect(() => t.tool.parse({ query: 'needle', sources: ['rows'], cursor: middle.nextCursor })).not.toThrow();
    const last = await t.search({ query: 'needle', sources: ['rows'], limit: 1, cursor: middle.nextCursor });
    expect(last).toMatchObject({ offset: 109_999, items: [expect.objectContaining({ id: 'row-9999' })] });
    expect(last).not.toHaveProperty('nextCursor');
  }, 60_000);

  it('searches the whole text of a long document page', async () => {
    const t = await fixture();
    t.docs.docs.set('notes', markdown('a'.repeat(16_100) + ' needleatarbitrarydepth שלום'));
    const result = await t.search({ query: 'needleatarbitrarydepth', sources: ['documents'] });
    expect(result.items).toEqual([expect.objectContaining({ id: 'notes', snippet: expect.stringContaining('needleatarbitrarydepth') })]);
  });

  it('counts a database export in UTF-8 bytes', async () => {
    const t = await fixture();
    HYPER_BOTS_SEARCH_LIMITS.databaseBytes = 2_500;
    const data = database('db1', [{ id: 'r1', title: 'בדיקה'.repeat(250) }]);
    expect(data.length).toBeLessThan(2_500);
    expect(new TextEncoder().encode(data).length).toBeGreaterThan(2_500);
    t.state.data.db1 = data;
    const result = await t.search({ query: 'בדיקה', sources: ['rows'] });
    expect(result.incomplete).toMatch(/too large/);
  });

  it('refuses a query with more words than it searches for', async () => {
    const t = await fixture();
    const twelve = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima';
    t.state.views.push(page('words', twelve, 'space'));
    expect((await t.search({ query: twelve, sources: ['titles'] })).items.map(item => item.id)).toEqual(['words']);
    expect(() => t.tool.parse({ query: twelve + ' mike' })).toThrow(/at most 12 different words/);
  });

  it.each(['abort', 'deadline'] as const)('returns on %s while a core read is still in flight, and ignores the late reply', async (stop) => {
    const t = await fixture();
    Object.assign(HYPER_BOTS_SEARCH_LIMITS, { millis: 25, parallel: 1 });
    const controller = new AbortController();
    let release!: () => void, started!: () => void;
    const requested = new Promise<void>(resolve => { started = resolve; });
    const pending = new Promise<void>(resolve => { release = resolve; });
    const [tool] = hyperBotsCoreSearchTools({ userKey: t.identity.key, request: async (event, payload) => {
      if (event === 'GetDocumentData') { started(); await pending; }
      return t.request(event, payload);
    } });
    const args = tool!.parse({ query: 'budget', sources: ['documents'] });
    const approved = await tool!.bind!(args, controller.signal);
    let outcome: unknown;
    const running = tool!.run(args, controller.signal, approved.fingerprint).then(value => { outcome = value; }, (error: unknown) => { outcome = error; });
    await requested;
    if (stop === 'abort') controller.abort();
    try {
      await vi.waitFor(() => expect(outcome).toBeDefined(), { timeout: 1_000 });
      if (stop === 'abort') expect(outcome).toMatchObject({ kind: 'refused', message: expect.stringMatching(/cancelled/) });
      else expect(outcome).toMatchObject({ total: 0, incomplete: expect.stringMatching(/time limit/) });
    } finally {
      release();
      await running;
    }
  });

  it('keeps every result inside the tool result cap', async () => {
    const t = await fixture();
    const long = 'budget '.repeat(400);
    for (let index = 0; index < 40; index++) {
      t.state.views.push(page(`long${index}`, `Budget ${'x'.repeat(250)} ${index}`, 'space'));
      t.docs.docs.set(`long${index}`, markdown(long));
    }
    const result = await t.search({ query: 'budget', limit: 25 });
    expect(JSON.stringify(result).length).toBeLessThan(20_000);
    expect(result.nextCursor).toMatch(new RegExp(`\\.${(result.items as unknown[]).length.toString(36)}$`));
    // Walking the cursors returns every hit once.
    const ids = result.items.map(item => item.id);
    for (let cursor = result.nextCursor; cursor !== undefined;) {
      const next = await t.search({ query: 'budget', limit: 25, cursor });
      expect(JSON.stringify(next).length).toBeLessThan(20_000);
      ids.push(...next.items.map(item => item.id));
      cursor = next.nextCursor;
    }
    expect(new Set(ids).size).toBe(result.total);
    expect(ids).toHaveLength(result.total as number);
    for (const item of result.items) expect(String(item.snippet ?? '').length).toBeLessThanOrEqual(182);
  });

  it('keeps results full of escaped characters inside the cap, and walks every hit once without searching again', async () => {
    const t = await fixture();
    const quote = String.fromCharCode(34), slash = String.fromCharCode(92);
    for (let index = 0; index < 51; index++) {
      t.state.views.push(page('quoted' + index, 'Needle ' + quote.repeat(120) + slash.repeat(120), 'space'));
      t.docs.docs.set('quoted' + index, markdown('Needle ' + slash.repeat(180)));
    }
    const ids: unknown[] = [];
    let cursor: unknown;
    for (let i = 0; i < 50; i++) {
      const result = await t.search({ query: 'needle', limit: 25, ...(cursor !== undefined && { cursor }) });
      expect(JSON.stringify(result).length).toBeLessThanOrEqual(20_000);
      ids.push(...result.items.map(item => item.id));
      cursor = result.nextCursor;
      if (cursor === undefined) break;
    }
    expect(ids).toHaveLength(51);
    expect(new Set(ids).size).toBe(51);
    expect(t.count('StreamSearch')).toBe(0);
  });

  it('says when budgets cut the search short, and skips unreadable pages', async () => {
    const t = await fixture();
    HYPER_BOTS_SEARCH_LIMITS.documents = 1;
    const result = await t.search({ query: 'budget' });
    expect(result.incomplete).toMatch(/2 document pages beyond the first 1/);
    t.state.fail = event => event === 'GetDocumentData' ? ErrorCode.RecordNotFound : undefined;
    HYPER_BOTS_SEARCH_LIMITS.documents = limits.documents;
    const unreadable = await t.search({ query: 'budget', sources: ['documents'] });
    expect(unreadable).toMatchObject({ total: 0, scanned: { documents: 0, unreadable: 3 } });
  });

  it('runs only in the workspace and account it was approved for', async () => {
    const t = await fixture();
    const args = t.tool.parse({ query: 'budget' });
    const approved = await t.tool.bind!(args, signal);
    t.state.workspaceId = 'elsewhere';
    await expect(t.tool.run(args, signal, approved.fingerprint)).rejects.toThrow(/changed since approval/);
    expect(t.count('GetAllViews')).toBe(0);
    const [other] = hyperBotsCoreSearchTools({ request: t.request, userKey: 'someone-else' });
    await expect(other!.bind!(args, signal)).rejects.toThrow(/account changed/);
  });
});

describe('search helpers', () => {
  it('folds the query into unique words', () => {
    expect(hyperBotsSearchTerms('  Budget  BUDGET review ')).toEqual(['budget', 'review']);
  });
  it('cuts a one-line snippet around the first match', () => {
    const text = `${'a '.repeat(200)}the budget line\n\nnext ${'b '.repeat(200)}`;
    const snippet = hyperBotsSearchSnippet(text, 'budget', ['budget']);
    expect(snippet).toMatch(/^….*the budget line next.*…$/);
    expect(snippet.length).toBeLessThanOrEqual(182);
  });
  it('reads rows, titles and select names from raw database data, and rejects other shapes', () => {
    const parsed = hyperBotsSearchRows(database('db', [{ id: 'r', title: 'Row', status: 'o2,o1' }]));
    expect(parsed).toMatchObject({ databaseId: 'db', total: 1, rows: [{ id: 'r', title: 'Row', cells: [{ field: 'Name', primary: true, text: 'Row' }, { field: 'Status', text: 'Done, Blocked' }] }] });
    expect(() => hyperBotsSearchRows('{"rows":[]}')).toThrow(/Unexpected database data/);
  });
});
