import { expect, it, vi } from 'vitest';
import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { net, safeStorage } from 'electron';
import { CellChangesetPBSchema, CellIdPBSchema, CellPBSchema, CreateSelectOptionPayloadPBSchema } from '@shared/protobuf/hyper-database2/cell_entities_pb';
import { DatabasePBSchema } from '@shared/protobuf/hyper-database2/database_entities_pb';
import { CreateFieldPayloadPBSchema, FieldPBSchema, FieldType, RepeatedFieldPBSchema, TypeOptionChangesetPBSchema, type FieldPB } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { CreateRowPayloadPBSchema, RowMetaPBSchema } from '@shared/protobuf/hyper-database2/row_entities_pb';
import { RepeatedSelectOptionPayloadSchema, SelectOptionCellChangesetPBSchema, SelectOptionCellDataPBSchema, SelectOptionColorPB, SelectOptionPBSchema, SingleSelectTypeOptionPBSchema, type SelectOptionPB } from '@shared/protobuf/hyper-database2/select_option_entities_pb';
import { DatabaseViewSettingPBSchema } from '@shared/protobuf/hyper-database2/setting_entities_pb';
import { RepeatedViewPBSchema, ViewLayoutPB, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { AuthTypePB } from '@shared/protobuf/hyper-user/workspace_pb';
import type { HyperHubSnapshot } from '@shared/HyperTaskHub';
import { HyperTaskHubChannel as C } from '@shared/HyperTaskHub';
import { hyperBotsReadIdentity } from '../HyperBotsHub';
import { hyperBotsCoreTaskHubTools } from '../HyperBotsCoreTaskHub';
import { ok } from '../HyperBotsCoreHost.test-support';
import { disk, setup } from './HyperTaskHub.test-support';
import { HyperTaskHubService } from './HyperTaskHubService';
const handlers = vi.hoisted(() => new Map<string, (event: unknown, input: unknown) => Promise<unknown>>());
vi.mock('electron', () => ({ ipcMain: { handle: (k: string, fn: never) => handlers.set(k, fn) }, safeStorage: {}, net: {}, shell: {}, dialog: { showMessageBox: vi.fn() }, BrowserWindow: { fromWebContents: vi.fn() } }));
import { registerHyperTaskHubIpc } from './HyperTaskHubIpc';

// The Task Hub as Hyper-Bot core tools open it (HyperTaskHubIpc bots.open): opening a session to prepare an approval
// only reads, and a session opened across a sign-out is never handed out.

it('preparing a bot approval never writes to the shared Hyper-Kanban board', async ({ onTestFinished }) => {
  vi.useFakeTimers({ now: new Date('2026-12-01T10:00:00Z') }); onTestFinished(() => { vi.useRealTimers(); });
  const d = disk(); onTestFinished(d.cleanup); Object.assign(safeStorage, d.encryption);
  const sender = { mainFrame: {}, send: vi.fn() }, event = { sender, senderFrame: sender.mainFrame };
  const boardView = create(ViewPBSchema, {
    id: 'home-board', oneOfCreatedBy: { case: 'createdBy', value: 9n }, name: 'Hyper-Kanban', layout: ViewLayoutPB.Board,
    oneOfExtra: { case: 'extra', value: '{"hyper_general_kanban":true}' },
  });
  const statusOptions = [
    create(SelectOptionPBSchema, { id: 'todo', name: 'To Do', color: SelectOptionColorPB.Purple }),
    create(SelectOptionPBSchema, { id: 'doing', name: 'Doing', color: SelectOptionColorPB.Orange }),
  ];
  const fields: FieldPB[] = [
    create(FieldPBSchema, { id: 'title', name: 'Name', isPrimary: true, fieldType: FieldType.RichText }),
    create(FieldPBSchema, { id: 'status', name: 'Status', fieldType: FieldType.SingleSelect,
      typeOptionData: toBinary(SingleSelectTypeOptionPBSchema, create(SingleSelectTypeOptionPBSchema, { options: statusOptions })) }),
  ];
  const rows: { id: string; text: Record<string, string>; select: Record<string, string[]> }[] = [];
  let nextField = 1, nextOption = 1, nextRow = 1;
  const optionsOf = (f: FieldPB) => f.fieldType === FieldType.SingleSelect ? [...fromBinary(SingleSelectTypeOptionPBSchema, f.typeOptionData).options] : [];
  const done = { status: 0, payload: new Uint8Array() };
  const request = vi.fn(async (op: string, payload: Uint8Array) => {
    switch (op) {
      case 'GetUserProfile': return ok(UserProfilePBSchema, { id: 9n, userAuthType: AuthTypePB.Server });
      case 'GetCurrentWorkspaceSetting': return ok(WorkspaceLatestPBSchema, { workspaceId: 'workspace' });
      case 'GetAllViews': return ok(RepeatedViewPBSchema, { items: [boardView] });
      case 'GetView': return ok(ViewPBSchema, boardView);
      case 'GetDatabase': return ok(DatabasePBSchema, { id: 'home-db', rows: rows.map(r => ({ id: r.id })) });
      case 'GetFields': return ok(RepeatedFieldPBSchema, { items: fields });
      case 'GetDatabaseSetting': return ok(DatabaseViewSettingPBSchema, { groupSettings: { items: [{ id: 'g', fieldId: 'status' }] } });
      case 'GetGroups': return { status: 1, payload: new Uint8Array() };
      case 'CreateField': {
        const a = fromBinary(CreateFieldPayloadPBSchema, payload);
        const f = create(FieldPBSchema, { id: `f${nextField++}`, name: a.oneOfFieldName.value ?? 'F', fieldType: a.fieldType, typeOptionData: a.oneOfTypeOptionData.value ?? new Uint8Array() });
        fields.push(f);
        return ok(FieldPBSchema, f);
      }
      case 'UpdateFieldSettings': return done;
      case 'CreateSelectOption': {
        const a = fromBinary(CreateSelectOptionPayloadPBSchema, payload);
        return ok(SelectOptionPBSchema, { id: `o${nextOption++}`, name: a.optionName, color: SelectOptionColorPB.Blue });
      }
      case 'UpdateFieldTypeOption': {
        const a = fromBinary(TypeOptionChangesetPBSchema, payload);
        fields.find(field => field.id === a.fieldId)!.typeOptionData = a.typeOptionData;
        return done;
      }
      case 'InsertOrUpdateSelectOption': {
        const a = fromBinary(RepeatedSelectOptionPayloadSchema, payload);
        const f = fields.find(item => item.id === a.fieldId)!;
        f.typeOptionData = toBinary(SingleSelectTypeOptionPBSchema, create(SingleSelectTypeOptionPBSchema, { options: [...optionsOf(f), ...a.items] }));
        return done;
      }
      case 'CreateRow': {
        const a = fromBinary(CreateRowPayloadPBSchema, payload);
        const row = { id: `r${nextRow++}`, text: {} as Record<string, string>, select: {} as Record<string, string[]> };
        for (const [k, v] of Object.entries(a.data)) {
          if (fields.find(item => item.id === k)?.fieldType === FieldType.SingleSelect) row.select[k] = [v]; else row.text[k] = v;
        }
        rows.push(row);
        return ok(RowMetaPBSchema, { id: row.id });
      }
      case 'UpdateCell': {
        const a = fromBinary(CellChangesetPBSchema, payload);
        rows.find(r => r.id === a.rowId)!.text[a.fieldId] = a.cellChangeset;
        return done;
      }
      case 'UpdateSelectOptionCell': {
        const a = fromBinary(SelectOptionCellChangesetPBSchema, payload);
        rows.find(r => r.id === a.cellIdentifier!.rowId)!.select[a.cellIdentifier!.fieldId] = a.insertOptionIds;
        return done;
      }
      case 'GetCell': {
        const { rowId, fieldId } = fromBinary(CellIdPBSchema, payload);
        const row = rows.find(r => r.id === rowId)!;
        const f = fields.find(item => item.id === fieldId)!;
        if (f.fieldType === FieldType.SingleSelect) {
          const map = new Map(optionsOf(f).map(o => [o.id, o]));
          const selected = (row.select[fieldId] ?? []).map(id => map.get(id)).filter((o): o is SelectOptionPB => !!o);
          return ok(CellPBSchema, { data: toBinary(SelectOptionCellDataPBSchema, create(SelectOptionCellDataPBSchema, { selectOptions: selected })) });
        }
        return ok(CellPBSchema, { data: new TextEncoder().encode(row.text[fieldId] ?? '') });
      }
      default: throw Error('Unexpected ' + op);
    }
  });
  net.fetch = vi.fn(async (url: string) => Response.json(url.endsWith('/myself') ? { key: 'me' } : {
    total: 1,
    issues: [{ id: '99', key: 'ENG-99', fields: { summary: 'Ship Home Kanban sync', status: { name: 'Open', statusCategory: { key: 'new' } }, updated: '2026-12-01', assignee: { key: 'me' } } }],
  })) as never;
  const hub = registerHyperTaskHubIpc({
    window: () => ({ webContents: sender }) as never, directory: d.directory, request,
    prefs: { get: async () => ({ baseUrl: 'https://jira.example', projectKey: 'ENG' }) },
    credentials: { read: async () => ({ username: '', secret: 'token' }) },
  });
  onTestFinished(() => hub.invalidate());
  const invoke = (c: string, v?: unknown) => handlers.get(c)!(event, v);
  const snapshot = () => invoke(C.GetSnapshot) as Promise<HyperHubSnapshot>;
  const version = (s: HyperHubSnapshot) => ({ scopeGeneration: s.scopeGeneration, expectedRevision: s.revision });

  await invoke(C.SetSetupScope, { ...version(await snapshot()), scope: { ...setup, nativeViews: [] } });
  // The owner's own refresh reconciles the board.
  const loaded = await invoke(C.Refresh, version(await snapshot())) as HyperHubSnapshot;
  expect(loaded.tasks).toMatchObject([{ title: 'Ship Home Kanban sync', state: 'ready' }]);
  expect(rows).toHaveLength(1);
  // The board's row is gone when the Hub restarts; a bot then prepares an approval.
  rows.splice(0);
  hub.invalidate();
  request.mockClear();
  const user = (await hyperBotsReadIdentity(request))!;
  const tools = hyperBotsCoreTaskHubTools({ request, userKey: user.key, host: { taskHub: hub.bots } });
  const update = tools.find(tool => tool.name === 'hypertask_hub_update_task')!;
  const approval = await update.bind!(update.parse({ action: 'pin', taskId: loaded.tasks[0].id }), new AbortController().signal);
  expect(approval.card).toContainEqual({ label: 'Change', value: 'Pin to top' });
  const writes = ['CreateRow', 'UpdateCell', 'UpdateSelectOptionCell', 'CreateField', 'CreateSelectOption', 'InsertOrUpdateSelectOption', 'UpdateFieldTypeOption', 'UpdateFieldSettings'];
  expect(request.mock.calls.map(([op]) => op).filter(op => writes.includes(op))).toEqual([]);
  expect(rows).toHaveLength(0);
});

it('a bot changes Settings → Task Hub through the page’s own save, and every bot then follows the new settings', async ({ onTestFinished }) => {
  const d = disk(); onTestFinished(d.cleanup); Object.assign(safeStorage, d.encryption);
  const sender = { mainFrame: {}, send: vi.fn() }, event = { sender, senderFrame: sender.mainFrame };
  const board = create(ViewPBSchema, { id: 'board', name: 'Team board', layout: ViewLayoutPB.Board });
  const request = vi.fn(async (op: string) => {
    if (op === 'GetUserProfile') return ok(UserProfilePBSchema, { id: 9n, userAuthType: AuthTypePB.Server });
    if (op === 'GetCurrentWorkspaceSetting') return ok(WorkspaceLatestPBSchema, { workspaceId: 'workspace' });
    if (op === 'GetAllViews') return ok(RepeatedViewPBSchema, { items: [board] });
    throw Error('Unexpected ' + op);
  });
  // Reading the sources is not what this test is about.
  const refresh = vi.spyOn(HyperTaskHubService.prototype, 'refresh').mockImplementation(async function (this: HyperTaskHubService) { return this.snapshot(); });
  onTestFinished(() => refresh.mockRestore());
  const hub = registerHyperTaskHubIpc({ window: () => ({ webContents: sender }) as never, directory: d.directory, request,
    prefs: { get: async () => null }, credentials: { read: async () => null } });
  onTestFinished(() => hub.invalidate());
  const invoke = (c: string, v?: unknown) => handlers.get(c)!(event, v);
  const snapshot = await invoke(C.GetSnapshot) as HyperHubSnapshot;
  await invoke(C.SetSetupScope, { scopeGeneration: snapshot.scopeGeneration, expectedRevision: snapshot.revision, scope: { ...setup, jiraProjects: [] } });
  const user = (await hyperBotsReadIdentity(request))!;
  const tools = hyperBotsCoreTaskHubTools({ request, userKey: user.key, host: { taskHub: hub.bots } });
  const run = async (name: string, args: unknown) => {
    const tool = tools.find(item => item.name === name)!, parsed = tool.parse(args);
    const binding = await tool.bind!(parsed, new AbortController().signal);
    return { binding, result: await tool.run(parsed, new AbortController().signal, binding.fingerprint) as Record<string, unknown> };
  };
  const { binding } = await run('hypertask_hub_update_settings', { names: ['Dana Levi'], hours: { start: '08:00', end: '16:00' } });
  expect(binding.card).toContainEqual({ label: 'Working hours', value: '09:00–17:00 → 08:00–16:00' });
  const saved = await invoke(C.GetSetupScope) as { scope: Record<string, unknown> };
  expect(saved.scope).toMatchObject({ aliases: ['Dana Levi'], hours: { start: '08:00', end: '16:00' }, nativeViews: [{ databaseId: 'db', viewId: 'board' }], bots: null });
  await run('hypertask_hub_update_permissions', { botExcerpts: true });
  expect((await invoke(C.GetSetupScope) as { scope: Record<string, unknown> }).scope).toMatchObject({ bots: { excerpts: true, confirmedAt: { kind: 'instant' } } });
  // What every bot's prompt is built from.
  expect(await hub.bots.workWeek(user.key)).toMatchObject({ hours: { start: '08:00', end: '16:00' },
    hub: { aliases: ['Dana Levi'], botExcerpts: true, writeBack: { jira: false, newsletter: false }, sources: { boards: 1, jiraProjects: [], mail: null } } });
  // A session that is no longer the Hub's (sign-out, setup change) never saves.
  const session = (await hub.bots.open(user.key))!;
  hub.invalidate();
  await expect(session.applySetup({ scopeGeneration: 0, expectedRevision: 0 }, { ...setup, jiraProjects: [] })).rejects.toMatchObject({ code: 'scope-changed' });
});

it('never hands out a Task Hub session when sign-out began while it read the sources', async ({ onTestFinished }) => {
  const d = disk(); onTestFinished(d.cleanup);
  Object.assign(safeStorage, d.encryption);
  let userId = 42n;
  const request = vi.fn(async (name: string) => {
    if (name === 'GetUserProfile') return ok(UserProfilePBSchema, { id: userId });
    if (name === 'GetCurrentWorkspaceSetting') return ok(WorkspaceLatestPBSchema, { workspaceId: 'workspace' });
    throw Error(name);
  });
  const hub = registerHyperTaskHubIpc({ window: () => null, directory: d.directory, request,
    prefs: { get: async () => null }, credentials: { read: async () => null } });
  onTestFinished(() => hub.invalidate());
  const old = (await hyperBotsReadIdentity(request))!.key;
  let release!: () => void, started!: () => void;
  const waiting = new Promise<void>(resolve => { started = resolve; });
  const parked = new Promise<void>(resolve => { release = resolve; });
  const refresh = vi.spyOn(HyperTaskHubService.prototype, 'refresh').mockImplementationOnce(async function (this: HyperTaskHubService) {
    started(); await parked; return this.snapshot();
  });
  onTestFinished(() => refresh.mockRestore());
  const pending = hub.bots.open(old);
  await waiting;
  // The bot's first read never writes to the board.
  expect(refresh.mock.calls[0]?.[4]).toEqual({ syncKanban: false });
  const finish = hub.begin('SignOut');
  expect(await hub.bots.open(old)).toBeNull();
  userId = 43n;
  finish();
  const next = (await hyperBotsReadIdentity(request))!.key;
  const newSession = await hub.bots.open(next);
  expect(newSession?.workspaceId).toBe('workspace');
  release();
  expect(await pending).toBeNull();
});
