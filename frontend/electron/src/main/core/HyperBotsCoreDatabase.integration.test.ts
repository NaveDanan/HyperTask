// Copyright (c) HyperTask by NaveDanan. All rights reserved.
// Hyper-Bot database core tools (HyperBotsCoreDatabase.ts) against the real core binary: what the tools resolve,
// show and hash, and what the core actually stores.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DateTypeOptionPBSchema } from '@shared/protobuf/hyper-database2/date_entities_pb';
import { FieldChangesetPBSchema, TypeOptionChangesetPBSchema } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { HyperErrorSchema } from '@shared/protobuf/hyper-error/errors_pb';
import { CreateViewPayloadPBSchema, RepeatedViewPBSchema, ViewIdPBSchema, ViewLayoutPB, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { GetWorkspaceViewPBSchema, WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { SignUpPayloadPBSchema } from '@shared/protobuf/hyper-user/auth_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { AuthTypePB } from '@shared/protobuf/hyper-user/workspace_pb';
import { hyperBotsCoreDatabaseTools } from '../HyperBotsCoreDatabase';
import { hyperBotsReadIdentity } from '../HyperBotsHub';
import type { HyperBotsProjectRequest } from '../HyperBotsProjectCore';
import { HyperBotsToolError, hyperBotsStoredResult } from '../HyperBotsRuntime';
import { coreBinaryPath } from './binary';
import { CoreProcess } from './process';
import { Status } from './protocol';

const binary = coreBinaryPath(path.resolve(__dirname, '../../..'), false);
const describeWithCore = fs.existsSync(binary) ? describe : describe.skip;
const signal = new AbortController().signal;

describeWithCore('Hyper-Bot database tools (real core binary)', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hypertask-bot-db-test-'));
  const core = new CoreProcess(binary);
  const saved: { name: string; text: string }[] = [];
  let parentId = '';
  let userKey = '';
  /** Fails the n-th UpdateCell (counted from when it is set) as a lost reply would. */
  let failUpdateCell = 0;
  const request: HyperBotsProjectRequest = async (event, payload) => {
    if (event === 'UpdateCell' && failUpdateCell && --failUpdateCell === 0) throw new Error('injected: connection lost');
    return core.request(event, payload);
  };
  const files = (onSave?: () => void) => ({ resolveProject: async () => null, workspace: {
    createInScope(_scope: unknown, name: string, data: Buffer) { onSave?.(); saved.push({ name, text: data.toString('utf8') }); return { name, size: data.length }; },
  } as never });
  let tools: ReturnType<typeof hyperBotsCoreDatabaseTools>;

  async function native<O extends DescMessage>(event: string, output: O | null, input?: [DescMessage, object]) {
    const reply = await core.request(event, input ? toBinary(input[0], create(input[0], input[1] as MessageInitShape<DescMessage>)) : new Uint8Array());
    if (reply.status !== Status.Ok) throw new Error(`${event} failed: ${fromBinary(HyperErrorSchema, reply.payload).msg}`);
    return output ? fromBinary(output, reply.payload) : undefined;
  }
  const page = async (name: string, layout = ViewLayoutPB.Grid) =>
    (await native('CreateView', ViewPBSchema, [CreateViewPayloadPBSchema, { parentViewId: parentId, name, layout, setAsCurrent: false }]))!.id;
  const tool = (name: string, set = tools) => set.find(item => item.name === `hypertask_db_${name}`)!;
  /** As the runtime runs an approved call: parse, bind, run with the fingerprint and the bot. */
  const prepared = (name: string, data: unknown, set = tools) => {
    const found = tool(name, set), args = found.parse(data);
    return { bind: () => found.bind!(args, signal, 'scout'), run: (fingerprint?: string) => found.run(args, signal, fingerprint, { delivery: null, botId: 'scout' }) as Promise<any> };
  };
  const run = async (name: string, data: unknown, set = tools) => { const call = prepared(name, data, set); return call.run((await call.bind()).fingerprint); };
  const fieldOf = async (viewId: string, name: string, type: string, extra = {}) => (await run('create_field', { viewId, name, type, ...extra })).fieldId as string;
  const rowsOf = async (viewId: string, rows: unknown[]) => (await run('create_rows', { viewId, rows })).created.map((item: { rowId: string }) => item.rowId) as string[];
  const cells = async (viewId: string, rowId: string) => {
    const out: Record<string, any> = {};
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const result = await run('get_row', { viewId, rowId, offset });
      for (const item of result.cells) out[item.fieldId] = item.value;
      offset = result.nextOffset;
    }
    return out;
  };
  const primaryOf = async (viewId: string) => (await run('get_schema', { viewId })).fields.find((item: { primary?: boolean }) => item.primary).id as string;
  const failure = (promise: Promise<unknown>) => promise.then(() => { throw new Error('expected a failure'); }, (error: unknown) => error as HyperBotsToolError);

  beforeAll(async () => {
    await core.start(() => {});
    expect(await core.init({
      root: dataDir, app_version: '0.11.4', custom_app_path: dataDir, origin_app_path: dataDir, device_id: 'electron-bot-db-test', platform: 'windows',
      authenticator_type: 0, hypertask_cloud_config: { base_url: '', ws_base_url: '', gotrue_url: '' }, envs: {},
    })).toBe(0);
    await native('SignUp', UserProfilePBSchema, [SignUpPayloadPBSchema, { email: 'anon@hypertask.io', name: 'Me', password: 'Guest!@123456', authType: AuthTypePB.Local, deviceId: 'electron-bot-db-test' }]);
    const setting = (await native('GetCurrentWorkspaceSetting', WorkspaceLatestPBSchema))!;
    parentId = (await native('ReadWorkspaceViews', RepeatedViewPBSchema, [GetWorkspaceViewPBSchema, { value: setting.workspaceId }]))!.items[0]!.id;
    userKey = (await hyperBotsReadIdentity(request))!.key;
    tools = hyperBotsCoreDatabaseTools({ request, userKey, files: files() });
  }, 60_000);
  afterAll(async () => {
    await core.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('exports only the rows the view shows, in its order, and reports the rows written', async () => {
    const viewId = await page('Export');
    const primary = await primaryOf(viewId);
    await rowsOf(viewId, [{ title: 'visible row' }, { title: 'filtered row' }]);
    await run('update_filters', { viewId, changes: [{ action: 'add', fieldId: primary, condition: 'is', value: 'visible row' }] });
    const call = prepared('export_csv', { viewId, destination: 'bot', fileName: 'export.csv' });
    const binding = await call.bind();
    expect(binding.card).toContainEqual(expect.objectContaining({ label: 'Rows', value: expect.stringContaining('visible row') }));
    const result = await call.run(binding.fingerprint);
    expect(result).toMatchObject({ rows: 1, file: { name: 'export.csv' } });
    expect(saved.at(-1)!.text).toContain('visible row');
    expect(saved.at(-1)!.text).not.toContain('filtered row');
  });

  it('shows every target, the position and the board column, and refuses a conflicting column', async () => {
    const viewId = await page('Bulk deletion');
    const ids = [...await rowsOf(viewId, Array.from({ length: 20 }, (_, i) => ({ title: `Remove row ${i}` }))),
      ...await rowsOf(viewId, Array.from({ length: 6 }, (_, i) => ({ title: `Remove row ${i + 20}` })))];
    const removal = prepared('delete_rows', { viewId, rowIds: ids });
    const approval = await removal.bind();
    const card = JSON.stringify(approval.card);
    for (const id of ids) expect(card).toContain(id);
    expect(card).toContain('Remove row 25');
    expect(card).not.toContain('more');
    expect((await removal.run(approval.fingerprint)).deleted).toEqual(ids);

    const board = await page('Board', ViewLayoutPB.Board);
    const schema = await run('get_schema', { viewId: board });
    const grouping = schema.groupBy.fieldId;
    const [target, other] = schema.groups.filter((group: { default?: boolean }) => !group.default);
    const create = prepared('create_rows', { viewId: board, position: 'start', rows: [{ title: 'Card', groupId: target.id }] });
    const shown = JSON.stringify((await create.bind()).card);
    expect(shown).toContain(target.name);
    expect(shown).toContain('At the start');
    const conflict = await failure(prepared('create_rows', { viewId: board, rows: [{ title: 'Card', groupId: target.id, values: { [grouping]: other.id } }] }).bind());
    expect(conflict).toMatchObject({ kind: 'args', message: expect.stringContaining('groupId') });
  });

  it('asks again when an option, a filter or a field shown on the card changes after approval', async () => {
    const viewId = await page('Approvals');
    const status = await fieldOf(viewId, 'Status', 'single_select', { options: [{ name: 'Open' }, { name: 'Closed' }] });
    const [rowId] = await rowsOf(viewId, [{ title: 'Row' }]);
    const options = (await run('get_schema', { viewId })).fields.find((item: { id: string }) => item.id === status).options;
    const edit = prepared('update_cells', { viewId, updates: [{ rowId, fieldId: status, value: 'Open' }] });
    const before = await edit.bind();
    await run('update_select_options', { viewId, fieldId: status, update: [{ id: options[0].id, name: 'Renamed' }] });
    const after = await edit.bind();
    expect(after.fingerprint).not.toBe(before.fingerprint);
    expect(JSON.stringify(after.card)).toContain('new option');
    await expect(edit.run(before.fingerprint)).rejects.toThrow(/changed since approval/);

    // A filter's option resolves by name: the same card text with another option ID is another approval.
    const filter = prepared('update_filters', { viewId, changes: [{ action: 'add', fieldId: status, condition: 'is', value: 'Closed' }] });
    const filterBefore = await filter.bind();
    await run('update_select_options', { viewId, fieldId: status, update: [{ id: options[1].id, name: 'Done' }, { id: options[0].id, name: 'Closed' }] });
    expect((await filter.bind()).fingerprint).not.toBe(filterBefore.fingerprint);
    expect(() => tool('update_select_options').parse({ viewId, fieldId: status, update: [{ id: options[0].id, name: 'A' }, { id: options[0].id, name: 'B' }] })).toThrow(/once/);

    // New rows get values from the view's filters: the card shows them, and a filter change asks again.
    const priority = await fieldOf(viewId, 'Priority', 'single_select', { options: [{ name: 'To Do' }, { name: 'Done' }] });
    await run('update_filters', { viewId, changes: [{ action: 'add', fieldId: priority, condition: 'is', value: 'Done' }] });
    const creation = prepared('create_rows', { viewId, rows: [{ title: 'New task' }] });
    const created = await creation.bind();
    expect(created.card).toContainEqual(expect.objectContaining({ label: 'Filled in by the view’s filters', value: expect.stringContaining('Priority is Done') }));
    const priorityFilter = (await run('get_schema', { viewId })).filters.find((item: { fieldId?: string }) => item.fieldId === priority);
    await run('update_filters', { viewId, changes: [{ action: 'update', filterId: priorityFilter.id, condition: 'is', value: 'To Do' }] });
    expect((await creation.bind()).fingerprint).not.toBe(created.fingerprint);

    // Moving a field: renaming the destination changes the card, so the approval.
    const first = await fieldOf(viewId, 'First', 'text'), second = await fieldOf(viewId, 'Second', 'text');
    const move = prepared('move_field', { viewId, fieldId: first, toFieldId: second });
    const moveBefore = await move.bind();
    await native('UpdateField', null, [FieldChangesetPBSchema, { viewId, fieldId: second, oneOfName: { case: 'name', value: 'Renamed' } }]);
    const moveAfter = await move.bind();
    expect(moveAfter.card).not.toEqual(moveBefore.card);
    expect(moveAfter.fingerprint).not.toBe(moveBefore.fingerprint);
  });

  it('re-checks the lock right before each change', async () => {
    const viewId = await page('Lock race');
    const primary = await primaryOf(viewId);
    const [rowId] = await rowsOf(viewId, [{ title: 'Original' }]);
    let lockAfterFields = false;
    const racing = hyperBotsCoreDatabaseTools({ userKey, request: async (event, payload) => {
      const reply = await request(event, payload);
      if (event === 'GetFields' && lockAfterFields) { lockAfterFields = false; await native('LockView', null, [ViewIdPBSchema, { value: viewId }]); }
      return reply;
    } });
    const edit = prepared('update_cells', { viewId, updates: [{ rowId, fieldId: primary, value: 'Written while locked' }] }, racing);
    const approval = await edit.bind();
    lockAfterFields = true;
    expect(await failure(edit.run(approval.fingerprint))).toMatchObject({ kind: 'refused', message: expect.stringContaining('locked') });
    await native('UnlockView', null, [ViewIdPBSchema, { value: viewId }]);
    expect((await cells(viewId, rowId))[primary]).toBe('Original');
  });

  it('deletes select options from the field only and reports it', async () => {
    const viewId = await page('Select deletion');
    const tags = await fieldOf(viewId, 'Tags', 'multi_select', { options: [{ name: 'One' }, { name: 'Two' }] });
    const [first, second] = await rowsOf(viewId, [{ title: 'First', values: { [tags]: ['One', 'Two'] } }, { title: 'Second', values: { [tags]: ['One', 'Two'] } }]);
    const options = (await run('get_schema', { viewId })).fields.find((item: { id: string }) => item.id === tags).options;
    expect(await run('delete_select_options', { viewId, fieldId: tags, optionIds: [options[0].id] })).toMatchObject({ deleted: [{ id: options[0].id, name: 'One' }] });
    expect((await run('get_schema', { viewId })).fields.find((item: { id: string }) => item.id === tags).options).toHaveLength(1);
    for (const rowId of [first!, second!]) expect((await cells(viewId, rowId))[tags].map((item: { name: string }) => item.name)).toEqual(['Two']);
  });

  it('reads, edits, duplicates and deletes rows the view’s filters hide', async () => {
    const viewId = await page('Hidden rows');
    const primary = await primaryOf(viewId);
    const notes = await fieldOf(viewId, 'Notes', 'text');
    const [shown, hidden] = await rowsOf(viewId, [{ title: 'Visible', values: { [notes]: 'note 1' } }, { title: 'Hidden', values: { [notes]: 'note 2' } }]);
    await run('update_filters', { viewId, changes: [{ action: 'add', fieldId: primary, condition: 'is', value: 'Visible' }] });
    expect((await run('list_rows', { viewId })).rows.map((item: { id: string }) => item.id)).toEqual([shown]);
    expect((await cells(viewId, hidden!))[notes]).toBe('note 2');
    await run('update_cells', { viewId, updates: [{ rowId: hidden, fieldId: notes, value: 'edited' }] });
    expect((await cells(viewId, hidden!))[notes]).toBe('edited');
    const copy = await run('duplicate_row', { viewId, rowId: shown });
    expect(copy.rowId).toEqual(expect.any(String));
    expect((await cells(viewId, copy.rowId))[notes]).toBe('note 1');
    // The core's DuplicateRow returns the copy's row meta, so a copy the filters hide still reports its id.
    const hiddenCopy = await run('duplicate_row', { viewId, rowId: hidden });
    expect(hiddenCopy).toMatchObject({ duplicated: hidden, rowId: expect.any(String) });
    expect(hiddenCopy.rowId).not.toBe(hidden);
    expect((await cells(viewId, hiddenCopy.rowId))[notes]).toBe('edited');
    expect((await run('delete_rows', { viewId, rowIds: [hidden] })).deleted).toEqual([hidden]);
    await expect(run('get_row', { viewId, rowId: hidden })).rejects.toThrow(/No row/);
  });

  it('reports what a partial write confirmed, and the uncertain step', async () => {
    const viewId = await page('Partial');
    const first = await fieldOf(viewId, 'First', 'text'), second = await fieldOf(viewId, 'Second', 'text');
    failUpdateCell = 3;
    const error = await failure(run('create_rows', { viewId, rows: [{ title: 'Fully created', values: { [first]: 'a' } }, { title: 'Partly created', values: { [first]: 'a', [second]: 'b' } }] }));
    failUpdateCell = 0;
    expect(error.kind).toBe('transport');
    const progress = error.progress as { createdRows: { rowId: string }[]; confirmedCells: unknown[]; uncertainStep: { fieldId: string; rowId: string } };
    expect(progress.createdRows).toHaveLength(2);
    expect(progress.confirmedCells).toEqual([{ rowId: progress.createdRows[0]!.rowId, fieldId: first }, { rowId: progress.createdRows[1]!.rowId, fieldId: first }]);
    expect(progress.uncertainStep).toMatchObject({ step: 'set cell', rowId: progress.createdRows[1]!.rowId, fieldId: second });
    expect(error.message).toContain(progress.createdRows[1]!.rowId);
  });

  it('marks the right one of two same-named new checklist items done', async () => {
    const viewId = await page('Checklist');
    const todo = await fieldOf(viewId, 'Steps', 'checklist');
    const [rowId] = await rowsOf(viewId, [{ title: 'Row', values: { [todo]: { add: ['same', { name: 'same', done: true }] } } }]);
    expect((await cells(viewId, rowId!))[todo].map((item: { done: boolean }) => item.done)).toEqual([false, true]);
  });

  it('reads days in the date field’s time zone, rejects impossible dates and fractional time filters', async () => {
    const viewId = await page('Dates');
    const date = await fieldOf(viewId, 'Date', 'date');
    await native('UpdateFieldTypeOption', null, [TypeOptionChangesetPBSchema, { viewId, fieldId: date, typeOptionData: toBinary(DateTypeOptionPBSchema, create(DateTypeOptionPBSchema, { timezoneId: 'Pacific/Honolulu' })) }]);
    const [rowId] = await rowsOf(viewId, [{ title: 'Day', values: { [date]: '2026-12-04' } }]);
    expect((await cells(viewId, rowId!))[date]).toMatchObject({ start: '2026-12-04', includeTime: false });
    expect(() => tool('update_cells').parse({ viewId, updates: [{ rowId, fieldId: date, value: { start: '2026-02-30' } }] })).toThrow(HyperBotsToolError);
    await expect(run('update_cells', { viewId, updates: [{ rowId, fieldId: date, value: '2026-02-30' }] })).rejects.toThrow(/YYYY-MM-DD/);

    const elapsed = await fieldOf(viewId, 'Elapsed', 'time');
    const [zero, one] = await rowsOf(viewId, [{ title: 'Zero', values: { [elapsed]: 0 } }, { title: 'One', values: { [elapsed]: 60 } }]);
    await expect(run('update_filters', { viewId, changes: [{ action: 'add', fieldId: elapsed, condition: 'equals', value: 1.5 }] })).rejects.toThrow(/whole seconds/);
    await run('update_filters', { viewId, changes: [{ action: 'add', fieldId: elapsed, condition: 'equals', value: '00:01' }] });
    const ids = (await run('list_rows', { viewId })).rows.map((item: { id: string }) => item.id);
    expect(ids).toContain(one);
    expect(ids).not.toContain(zero);
  });

  it('pages wide rows and keeps every page under the result limit', async () => {
    const viewId = await page('Wide');
    const [rowId] = await rowsOf(viewId, [{ title: 'Wide' }]);
    const ids: string[] = [];
    for (let index = 0; index < 11; index++) ids.push(await fieldOf(viewId, `Option ${index}`, 'multi_select'));
    const names = Array.from({ length: 50 }, (_, i) => `long option ${i} ${'x'.repeat(170)}`);
    // One field per call: a card lists every new option in full, and 550 long names do not fit on one.
    await expect(prepared('update_cells', { viewId, updates: ids.map(fieldId => ({ rowId, fieldId, value: names })) }).bind()).rejects.toThrow(/smaller calls/);
    for (const fieldId of ids) await run('update_cells', { viewId, updates: [{ rowId, fieldId, value: names }] });
    const firstPage = await run('get_row', { viewId, rowId });
    expect(firstPage.totalFields).toBe(14);
    expect(firstPage.nextOffset).toBe(firstPage.cells.length);
    expect(firstPage.note).toContain('nextOffset');
    expect(JSON.stringify(firstPage).length).toBeLessThan(20_000);
    expect(Object.keys(await cells(viewId, rowId!))).toHaveLength(14);
    // Rows before the wide one fill the first page; the wide row alone keeps its first cells and names the rest.
    let listed = await run('list_rows', { viewId, fieldIds: ids });
    while (listed.rows.every((item: { id: string }) => item.id !== rowId)) {
      expect(JSON.stringify(listed).length).toBeLessThan(20_000);
      expect(listed.nextOffset).toBeGreaterThan(listed.offset);
      listed = await run('list_rows', { viewId, fieldIds: ids, offset: listed.nextOffset });
    }
    expect(JSON.stringify(listed).length).toBeLessThan(20_000);
    expect(hyperBotsStoredResult('hypertask_db_list_rows', listed)).toBe(JSON.stringify(listed));
    const wide = listed.rows.find((item: { id: string }) => item.id === rowId);
    expect(wide.omittedFieldIds.length).toBeGreaterThan(0);
    expect(Object.keys(wide.cells).length + wide.omittedFieldIds.length).toBe(11);
    expect(listed.truncated).toContain('omittedFieldIds');
  });

  it('finds a title match past its displayed part', async () => {
    const viewId = await page('Title search');
    const [rowId] = await rowsOf(viewId, [{ title: `${'x'.repeat(110)}מילת חיפוש` }]);
    expect((await run('list_rows', { viewId, query: 'מילת חיפוש' })).rows.map((item: { id: string }) => item.id)).toEqual([rowId]);
  });

  it('saves an export only in the approved bot folder and the workspace it started in', async () => {
    const viewId = await page('Export binding');
    await rowsOf(viewId, [{ title: 'Row' }]);
    const exporter = tool('export_csv'), args = exporter.parse({ viewId, destination: 'bot' });
    const approval = await exporter.bind!(args, signal, 'scout');
    await expect(exporter.run(args, signal, approval.fingerprint)).rejects.toThrow(/not bound/);
    await expect(exporter.run(args, signal, approval.fingerprint, { delivery: null, botId: 'other-bot' })).rejects.toThrow(/changed since approval/);

    let switched = false, savedHere = false;
    const racing = hyperBotsCoreDatabaseTools({ userKey, files: files(() => { savedHere = true; }), request: async (event, payload) => {
      if (event === 'GetCurrentWorkspaceSetting' && switched) return { status: Status.Ok, payload: toBinary(WorkspaceLatestPBSchema, create(WorkspaceLatestPBSchema, { workspaceId: 'another-workspace' })) };
      if (event === 'GetCell') switched = true;
      return request(event, payload);
    } });
    const call = prepared('export_csv', { viewId, destination: 'bot' }, racing);
    const bound = await call.bind();
    await expect(call.run(bound.fingerprint)).rejects.toThrow(/workspace changed/);
    expect(savedHere).toBe(false);
  });
});
