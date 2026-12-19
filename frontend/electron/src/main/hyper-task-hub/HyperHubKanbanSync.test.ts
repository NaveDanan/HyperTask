import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { CellChangesetPBSchema, CellIdPBSchema, CellPBSchema, CreateSelectOptionPayloadPBSchema } from '@shared/protobuf/hyper-database2/cell_entities_pb';
import { DatabasePBSchema } from '@shared/protobuf/hyper-database2/database_entities_pb';
import { DateCellChangesetPBSchema, DateCellDataPBSchema } from '@shared/protobuf/hyper-database2/date_entities_pb';
import { CreateFieldPayloadPBSchema, FieldPBSchema, FieldType, RepeatedFieldPBSchema, TypeOptionChangesetPBSchema, type FieldPB } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { FieldSettingsChangesetPBSchema, FieldVisibility } from '@shared/protobuf/hyper-database2/field_settings_entities_pb';
import { RepeatedGroupPBSchema } from '@shared/protobuf/hyper-database2/group_pb';
import { CreateRowPayloadPBSchema, RepeatedRowIdPBSchema, RowMetaPBSchema } from '@shared/protobuf/hyper-database2/row_entities_pb';
import {
  RepeatedSelectOptionPayloadSchema, SelectOptionCellChangesetPBSchema, SelectOptionCellDataPBSchema,
  SelectOptionColorPB, SelectOptionPBSchema, SingleSelectTypeOptionPBSchema, type SelectOptionPB,
} from '@shared/protobuf/hyper-database2/select_option_entities_pb';
import { DatabaseViewSettingPBSchema } from '@shared/protobuf/hyper-database2/setting_entities_pb';
import { RepeatedViewPBSchema, ViewIdPBSchema, ViewLayoutPB, ViewPBSchema, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { AuthTypePB, WorkspaceTypePB } from '@shared/protobuf/hyper-user/workspace_pb';
import { hyperBotsReadIdentity } from '../HyperBotsHub';
import { Status } from '../core/protocol';
import { HyperHubMirror } from './HyperHubMirror';
import {
  HYPER_HUB_ORIGIN_FIELD_NAME, HYPER_HUB_PROJECT_FIELD_NAME, HYPER_HUB_SOURCE_LINK_FIELD_NAME,
  hyperKanbanStatusToHubState, hyperResolveTaskProjectName,
} from './HyperHubKanbanSync';
import { HyperHubProjectSource } from './HyperHubProjectSource';
import { HyperTaskHubService, type HyperHubSource } from './HyperTaskHubService';
import { hyperHubHash, hyperHubInstant, type HyperHubRecord } from './HyperTaskHubStore';
import { disk, record, scope, setup } from './HyperTaskHub.test-support';

const ok = <D extends DescMessage>(schema: D, input: MessageInitShape<D>) => ({
  status: Status.Ok,
  payload: toBinary(schema, create(schema, input)),
});

interface MockDateValue { timestamp: bigint | null; includeTime: boolean }

function createMockKanbanCore(extraViews: ViewPB[] = [], userAuthType = AuthTypePB.Local) {
  const boardView = create(ViewPBSchema, {
    id: 'home-board',
    name: 'Hyper-Kanban',
    layout: ViewLayoutPB.Board,
    oneOfCreatedBy: { case: 'createdBy', value: 1n },
    oneOfExtra: { case: 'extra', value: JSON.stringify({ hyper_general_kanban: true }) },
  });
  const views: ViewPB[] = [boardView, ...extraViews];

  const initialStatusOptions = [
    create(SelectOptionPBSchema, { id: 'opt-todo', name: 'To Do', color: SelectOptionColorPB.Purple }),
    create(SelectOptionPBSchema, { id: 'opt-doing', name: 'Doing', color: SelectOptionColorPB.Orange }),
    create(SelectOptionPBSchema, { id: 'opt-done', name: 'Done', color: SelectOptionColorPB.Green }),
  ];

  const fields: FieldPB[] = [
    create(FieldPBSchema, { id: 'f-title', name: 'Name', isPrimary: true, fieldType: FieldType.RichText }),
    create(FieldPBSchema, {
      id: 'f-status',
      name: 'Status',
      isPrimary: false,
      fieldType: FieldType.SingleSelect,
      typeOptionData: toBinary(SingleSelectTypeOptionPBSchema, create(SingleSelectTypeOptionPBSchema, { options: initialStatusOptions })),
    }),
  ];

  const hiddenFieldIds = new Set<string>();
  const rows: { id: string; text: Record<string, string>; select: Record<string, string[]>; date: Record<string, MockDateValue> }[] = [];
  let nextField = 1, nextOption = 1, nextRow = 1;
  const writes: string[] = [];

  const getField = (id: string) => fields.find(f => f.id === id);
  const getOptions = (field: FieldPB): SelectOptionPB[] =>
    field.fieldType === FieldType.SingleSelect
      ? [...fromBinary(SingleSelectTypeOptionPBSchema, field.typeOptionData).options]
      : [];
  const setOptions = (field: FieldPB, options: SelectOptionPB[]) => {
    field.typeOptionData = toBinary(SingleSelectTypeOptionPBSchema, create(SingleSelectTypeOptionPBSchema, { options }));
  };

  const request = vi.fn(async (op: string, payload: Uint8Array) => {
    switch (op) {
      case 'GetUserProfile': return ok(UserProfilePBSchema, {
        id: 1n, userAuthType, workspaceType: userAuthType === AuthTypePB.Server ? WorkspaceTypePB.ServerW : WorkspaceTypePB.LocalW,
      });
      case 'GetCurrentWorkspaceSetting': return ok(WorkspaceLatestPBSchema, { workspaceId: 'workspace' });
      case 'GetAllViews': return ok(RepeatedViewPBSchema, { items: views });
      case 'GetView': {
        const { value } = fromBinary(ViewIdPBSchema, payload);
        const found = views.find(v => v.id === value);
        if (!found) throw new Error('Missing view ' + value);
        return ok(ViewPBSchema, found);
      }
      case 'GetDatabase': return ok(DatabasePBSchema, { id: 'home-db', rows: rows.map(r => ({ id: r.id })) });
      case 'GetFields': return ok(RepeatedFieldPBSchema, { items: fields });
      case 'GetDatabaseSetting': return ok(DatabaseViewSettingPBSchema, { groupSettings: { items: [{ id: 'g1', fieldId: 'f-status' }] } });
      case 'GetGroups': return ok(RepeatedGroupPBSchema, { items: [{ groupId: 'opt-todo', fieldId: 'f-status', isVisible: true }] });
      case 'CreateField': {
        writes.push(op);
        const args = fromBinary(CreateFieldPayloadPBSchema, payload);
        const field = create(FieldPBSchema, {
          id: `f-new-${nextField++}`,
          name: args.oneOfFieldName.value ?? 'Field',
          isPrimary: false,
          fieldType: args.fieldType,
          typeOptionData: args.oneOfTypeOptionData.value ?? new Uint8Array(),
        });
        fields.push(field);
        return ok(FieldPBSchema, field);
      }
      case 'UpdateFieldSettings': {
        const args = fromBinary(FieldSettingsChangesetPBSchema, payload);
        if (args.oneOfVisibility.value === FieldVisibility.AlwaysHidden) hiddenFieldIds.add(args.fieldId);
        return { status: Status.Ok, payload: new Uint8Array() };
      }
      case 'CreateSelectOption': {
        const args = fromBinary(CreateSelectOptionPayloadPBSchema, payload);
        return ok(SelectOptionPBSchema, { id: `opt-new-${nextOption++}`, name: args.optionName, color: SelectOptionColorPB.Blue });
      }
      case 'UpdateFieldTypeOption': {
        writes.push(op);
        const args = fromBinary(TypeOptionChangesetPBSchema, payload);
        getField(args.fieldId)!.typeOptionData = args.typeOptionData;
        return { status: Status.Ok, payload: new Uint8Array() };
      }
      case 'InsertOrUpdateSelectOption': {
        writes.push(op);
        const args = fromBinary(RepeatedSelectOptionPayloadSchema, payload);
        const field = getField(args.fieldId)!;
        const current = getOptions(field);
        for (const item of args.items) {
          const idx = current.findIndex(o => o.id === item.id);
          if (idx >= 0) current[idx] = item; else current.push(item);
        }
        setOptions(field, current);
        return { status: Status.Ok, payload: new Uint8Array() };
      }
      case 'CreateRow': {
        writes.push(op);
        const args = fromBinary(CreateRowPayloadPBSchema, payload);
        const row = { id: `row-${nextRow++}`, text: {} as Record<string, string>, select: {} as Record<string, string[]>, date: {} as Record<string, MockDateValue> };
        for (const [fieldId, raw] of Object.entries(args.data)) {
          const field = getField(fieldId);
          if (field?.fieldType === FieldType.SingleSelect || field?.fieldType === FieldType.MultiSelect) {
            row.select[fieldId] = raw ? raw.split(',').filter(Boolean) : [];
          } else {
            row.text[fieldId] = raw;
          }
        }
        rows.push(row);
        return ok(RowMetaPBSchema, { id: row.id });
      }
      case 'UpdateCell': {
        writes.push(op);
        const args = fromBinary(CellChangesetPBSchema, payload);
        const row = rows.find(r => r.id === args.rowId)!;
        row.text[args.fieldId] = args.cellChangeset;
        return { status: Status.Ok, payload: new Uint8Array() };
      }
      case 'UpdateSelectOptionCell': {
        writes.push(op);
        const args = fromBinary(SelectOptionCellChangesetPBSchema, payload);
        const row = rows.find(r => r.id === args.cellIdentifier!.rowId)!;
        const fieldId = args.cellIdentifier!.fieldId;
        const next = new Set(row.select[fieldId] ?? []);
        for (const id of args.deleteOptionIds) next.delete(id);
        for (const id of args.insertOptionIds) next.add(id);
        row.select[fieldId] = [...next];
        return { status: Status.Ok, payload: new Uint8Array() };
      }
      case 'UpdateDateCell': {
        writes.push(op);
        const args = fromBinary(DateCellChangesetPBSchema, payload);
        const row = rows.find(r => r.id === args.cellId!.rowId)!;
        const fieldId = args.cellId!.fieldId;
        if (args.oneOfClearFlag.value) {
          row.date[fieldId] = { timestamp: null, includeTime: false };
        } else {
          row.date[fieldId] = {
            timestamp: args.oneOfTimestamp.value ?? null,
            includeTime: args.oneOfIncludeTime.value ?? false,
          };
        }
        return { status: Status.Ok, payload: new Uint8Array() };
      }
      case 'DeleteRows': {
        writes.push(op);
        const args = fromBinary(RepeatedRowIdPBSchema, payload);
        const del = new Set(args.rowIds);
        for (let i = rows.length - 1; i >= 0; i--) if (del.has(rows[i]!.id)) rows.splice(i, 1);
        return { status: Status.Ok, payload: new Uint8Array() };
      }
      case 'GetCell': {
        const { rowId, fieldId } = fromBinary(CellIdPBSchema, payload);
        const row = rows.find(r => r.id === rowId)!;
        const field = getField(fieldId)!;
        if (field.fieldType === FieldType.SingleSelect || field.fieldType === FieldType.MultiSelect) {
          const optionMap = new Map(getOptions(field).map(o => [o.id, o]));
          const selected = (row.select[fieldId] ?? []).map(id => optionMap.get(id)).filter((o): o is SelectOptionPB => !!o);
          return ok(CellPBSchema, { data: toBinary(SelectOptionCellDataPBSchema, create(SelectOptionCellDataPBSchema, { selectOptions: selected })) });
        }
        if (field.fieldType === FieldType.DateTime) {
          const d = row.date[fieldId];
          return ok(CellPBSchema, {
            data: d && d.timestamp !== null
              ? toBinary(DateCellDataPBSchema, create(DateCellDataPBSchema, { oneOfTimestamp: { case: 'timestamp', value: d.timestamp }, includeTime: d.includeTime }))
              : new Uint8Array(),
          });
        }
        return ok(CellPBSchema, { data: new TextEncoder().encode(row.text[fieldId] ?? '') });
      }
      default: throw new Error('Unexpected core event: ' + op);
    }
  });

  const fieldByName = (name: string) => fields.find(f => f.name.toLowerCase() === name.toLowerCase());
  const readCard = (row: typeof rows[number]) => {
    const statusField = fieldByName('Status')!;
    const projectField = fieldByName(HYPER_HUB_PROJECT_FIELD_NAME);
    const originField = fieldByName(HYPER_HUB_ORIGIN_FIELD_NAME);
    const linkField = fieldByName(HYPER_HUB_SOURCE_LINK_FIELD_NAME);
    const dueField = fields.find(f => f.fieldType === FieldType.DateTime);
    const optionName = (f: FieldPB | undefined) => {
      if (!f) return undefined;
      const id = row.select[f.id]?.[0];
      return getOptions(f).find(o => o.id === id)?.name;
    };
    return {
      rowId: row.id,
      title: row.text['f-title'],
      status: optionName(statusField),
      project: optionName(projectField),
      origin: originField ? row.text[originField.id] : undefined,
      link: linkField ? row.text[linkField.id] : undefined,
      due: dueField ? row.date[dueField.id]?.timestamp ?? null : null,
    };
  };

  return {
    boardView, fields, hiddenFieldIds, rows, writes, request,
    fieldByName, getOptions, readCard, setOptions,
    setRowStatus(rowId: string, optionName: string) {
      const statusField = fieldByName('Status')!;
      const opt = getOptions(statusField).find(o => o.name.toLowerCase() === optionName.toLowerCase())!;
      rows.find(r => r.id === rowId)!.select[statusField.id] = [opt.id];
    },
    setRowTitle(rowId: string, title: string) {
      rows.find(r => r.id === rowId)!.text['f-title'] = title;
    },
    addNativeRow(title: string, statusName: string, projectName?: string) {
      const statusField = fieldByName('Status')!;
      const opt = getOptions(statusField).find(o => o.name.toLowerCase() === statusName.toLowerCase())!;
      const select: Record<string, string[]> = { [statusField.id]: [opt.id] };
      if (projectName) {
        let projField = fieldByName(HYPER_HUB_PROJECT_FIELD_NAME);
        if (!projField) {
          projField = create(FieldPBSchema, { id: `f-new-${nextField++}`, name: HYPER_HUB_PROJECT_FIELD_NAME, fieldType: FieldType.SingleSelect });
          fields.push(projField);
        }
        const opts = getOptions(projField);
        let projOpt = opts.find(o => o.name.toLowerCase() === projectName.toLowerCase());
        if (!projOpt) {
          projOpt = create(SelectOptionPBSchema, { id: `opt-new-${nextOption++}`, name: projectName, color: SelectOptionColorPB.Aqua });
          setOptions(projField, [...opts, projOpt]);
        }
        select[projField.id] = [projOpt.id];
      }
      const row = { id: `row-${nextRow++}`, text: { 'f-title': title }, select, date: {} };
      rows.push(row);
      return row.id;
    },
  };
}

type NativeTaskWriter = NonNullable<ConstructorParameters<typeof HyperTaskHubService>[1]['updateNativeTask']>;

function projectTask(title: string, initialState: HyperHubRecord['initialState'] = 'ready'): HyperHubRecord {
  const key = { kind: 'hypertask' as const, workspaceId: 'workspace', databaseId: 'project-db', rowId: title };
  return {
    ...record(), id: hyperHubHash(key), key, openTarget: { ...key, viewId: 'project-board' },
    label: 'Project A', title, initialState, jiraAlias: undefined,
  };
}

async function startProjectTaskSync(mock: ReturnType<typeof createMockKanbanCore>, records: HyperHubRecord[],
  updateNativeTask?: NativeTaskWriter, selected = () => true) {
  const accountId = (await hyperBotsReadIdentity(mock.request))!.key;
  const d = disk();
  onTestFinished(d.cleanup);
  const store = d.open(accountId, 'workspace');
  store.commit(() => true, draft => { draft.setup = setup; });
  const service = new HyperTaskHubService(store, {
    accountId, workspaceId: 'workspace', generation: 1, validate: async () => true,
    queries: () => selected() ? [{
      kind: 'hypertask', connectionId: 'hypertask', queryId: 'project-db', label: 'Project board', check: async () => {},
      read: async scope => ({ records: records.map(record => ({ ...record, scope })), completeness: 'complete', cursor: null }),
    }] : [],
    mirror: new HyperHubMirror(mock.request, accountId, 'workspace'), updateNativeTask,
    changed: vi.fn(), openExternal: vi.fn(),
  });
  onTestFinished(() => service.close());
  const version = () => ({ scopeGeneration: 1, expectedRevision: service.version.revision });
  const { tasks } = await service.refresh(version());
  return { service, store, version, tasks };
}

describe('HyperHubKanbanSync helpers', () => {
  it('never labels a renamed General descendant as a project', () => {
    const general = create(ViewPBSchema, { id: 'general', parentViewId: 'space', name: 'Shared work', oneOfExtra: { case: 'extra', value: '{"hyper_general_project":true}' } });
    const child = create(ViewPBSchema, { id: 'events', parentViewId: general.id, name: 'Team events' });
    expect(hyperResolveTaskProjectName({ task: { projectId: '', sources: [] }, allViews: [general, child], boardViewId: 'home', boardDatabaseId: 'home-db', primary: { ...record(), key: { kind: 'hypertask', workspaceId: 'workspace', databaseId: 'events-db', rowId: 'r' }, openTarget: { kind: 'hypertask', workspaceId: 'workspace', databaseId: 'events-db', viewId: child.id, rowId: 'r' } } })).toBeUndefined();
  });
  it('maps Kanban statuses to Task Hub states and ignores unknown columns', () => {
    expect(hyperKanbanStatusToHubState('To Do')).toBe('ready');
    expect(hyperKanbanStatusToHubState('In Progress')).toBe('doing');
    expect(hyperKanbanStatusToHubState('Waiting')).toBe('waiting');
    expect(hyperKanbanStatusToHubState('Blocked')).toBe('waiting');
    expect(hyperKanbanStatusToHubState('Completed')).toBe('done');
    expect(hyperKanbanStatusToHubState('QA Review')).toBeUndefined();
    expect(hyperKanbanStatusToHubState('')).toBeUndefined();
  });

  it('resolves project names across Jira, Newsletter, nested HyperTask boards, Outlook mail, and preserves native Home Kanban cards', () => {
    const parent = create(ViewPBSchema, { id: 'p-web', parentViewId: 'workspace', name: 'Website Redesign', layout: ViewLayoutPB.Document });
    const childBoard = create(ViewPBSchema, { id: 'v-web-board', parentViewId: 'p-web', name: 'Kanban', layout: ViewLayoutPB.Board });
    const namedBoard = create(ViewPBSchema, { id: 'v-mobile', parentViewId: 'workspace', name: 'Mobile App', layout: ViewLayoutPB.Board });
    const allViews = [parent, childBoard, namedBoard];
    const base = { task: { projectId: '', sources: [] }, allViews, boardViewId: 'home-board', boardDatabaseId: 'home-db' };

    expect(hyperResolveTaskProjectName({
      ...base,
      primary: { ...record(), key: { kind: 'jira', instanceId: 'https://j', issueId: '1' }, projectId: 'ENG', label: 'ENG-1' },
    })).toBe('ENG');

    expect(hyperResolveTaskProjectName({
      ...base,
      primary: { ...record(), key: { kind: 'newsletter-task', connectionId: 'newsletter', projectId: 'p1', taskId: 't1' }, projectId: 'p1', label: 'Q4 Launch' },
    })).toBe('Q4 Launch');

    expect(hyperResolveTaskProjectName({
      ...base,
      primary: {
        ...record(),
        key: { kind: 'hypertask', workspaceId: 'workspace', databaseId: 'db-web', rowId: 'r1' },
        openTarget: { kind: 'hypertask', workspaceId: 'workspace', databaseId: 'db-web', rowId: 'r1', viewId: 'v-web-board' },
        role: 'origin',
        label: 'Kanban',
      },
    })).toBe('Website Redesign');

    expect(hyperResolveTaskProjectName({
      ...base,
      primary: {
        ...record(),
        key: { kind: 'hypertask', workspaceId: 'workspace', databaseId: 'db-mobile', rowId: 'r2' },
        openTarget: { kind: 'hypertask', workspaceId: 'workspace', databaseId: 'db-mobile', rowId: 'r2', viewId: 'v-mobile' },
        role: 'origin',
        label: 'Mobile App',
      },
    })).toBe('Mobile App');

    // Native Home Kanban card returns undefined so owner's manual Project tag is untouched.
    expect(hyperResolveTaskProjectName({
      ...base,
      primary: {
        ...record(),
        key: { kind: 'hypertask', workspaceId: 'workspace', databaseId: 'home-db', rowId: 'r3' },
        openTarget: { kind: 'hypertask', workspaceId: 'workspace', databaseId: 'home-db', rowId: 'r3', viewId: 'home-board' },
        role: 'origin',
        label: 'Hyper-Kanban',
      },
    })).toBeUndefined();

    expect(hyperResolveTaskProjectName({
      ...base,
      primary: { ...record(), key: { kind: 'outlook-mail', storeId: 's', entryId: 'e' }, label: 'Budget' },
    })).toBe('Outlook mail');

    expect(hyperResolveTaskProjectName({ ...base, prepMeetingId: 'm1' })).toBe('Meeting prep');
  });
});

describe('HyperHubKanbanSync integration with HyperTaskHubService', () => {
  it('preserves status and project options added by another writer during sync', async () => {
    const mock = createMockKanbanCore();
    mock.addNativeRow('Home card', 'To Do', 'Personal');
    const request = mock.request.getMockImplementation()!;
    mock.request.mockImplementation(async (op, payload) => {
      if (op === 'CreateSelectOption') {
        const { fieldId } = fromBinary(CreateSelectOptionPayloadPBSchema, payload);
        const field = mock.fields.find(field => field.id === fieldId)!;
        const concurrentOption = create(SelectOptionPBSchema, { id: 'concurrent', name: `Concurrent ${field.name}` });
        mock.setOptions(field, [...mock.getOptions(field), concurrentOption]);
        mock.rows[0]!.select[fieldId] = [concurrentOption.id];
      }
      return request(op, payload);
    });

    await startProjectTaskSync(mock, [projectTask('Project task', 'waiting')]);
    expect(mock.rows.map(mock.readCard)).toMatchObject([
      { title: 'Home card', status: 'Concurrent Status', project: 'Concurrent Project' },
      { title: 'Project task', status: 'Waiting', project: 'Project A' },
    ]);
  });

  it('applies a batch in order without building a full snapshot per card', async () => {
    const mock = createMockKanbanCore();
    const records = Array.from({ length: 10 }, (_, i) => projectTask('Project task ' + i));
    const writer = vi.fn<NativeTaskWriter>(async () => {});
    const { service } = await startProjectTaskSync(mock, records, writer);
    const snapshots = vi.spyOn(service, 'snapshot');
    for (const row of mock.rows) mock.setRowStatus(row.id, 'Doing');

    await service.syncKanban('kanban');

    expect(snapshots).toHaveBeenCalledTimes(2); // Build the board inputs and publish the commit.
    expect(writer.mock.calls.map(([source]) => source.id)).toEqual(records.map(record => record.id));
    expect(service.snapshot().tasks.map(task => task.state)).toEqual(records.map(() => 'doing'));
  });

  it('uses refreshed sources and skips removed records between native writes', async () => {
    const mock = createMockKanbanCore();
    const records = [projectTask('First'), projectTask('Changed'), projectTask('Removed')];
    const writer = vi.fn<NativeTaskWriter>(async () => {});
    const { service, version } = await startProjectTaskSync(mock, records, writer);
    writer.mockImplementationOnce(async () => {
      records[1] = { ...records[1]!, revision: 'newer' };
      records.pop();
      await service.refresh(version(), 'hypertask', true, undefined, { syncKanban: false });
    });
    for (const row of mock.rows) mock.setRowStatus(row.id, 'Doing');

    await service.syncKanban('kanban');

    expect(writer.mock.calls.map(([source]) => [source.id, source.revision])).toEqual(records.map(r => [r.id, r.revision]));
  });

  it.for(['deselected', 'closed'])('stops writing to a project that was %s between writes', async change => {
    const mock = createMockKanbanCore();
    let selected = true;
    const writer = vi.fn<NativeTaskWriter>(async () => {});
    const { service } = await startProjectTaskSync(mock, [projectTask('First'), projectTask('Second')], writer, () => selected);
    writer.mockImplementationOnce(async () => {
      if (change === 'closed') service.close();
      else selected = false;
    });
    for (const row of mock.rows) mock.setRowStatus(row.id, 'Doing');

    await service.syncKanban('kanban');

    expect(writer).toHaveBeenCalledTimes(1);
  });

  it.for(['expiry', 'retention'])('rechecks %s between native writes even without a store commit', async boundary => {
    vi.useFakeTimers({ toFake: ['Date'] });
    onTestFinished(() => { vi.useRealTimers(); });
    const mock = createMockKanbanCore();
    const now = Date.now();
    const expiring = projectTask('Expires');
    if (boundary === 'expiry') expiring.expiresAt = now + 1;
    else expiring.observedAt = hyperHubInstant(now - 30 * 86400000);
    const writer = vi.fn<NativeTaskWriter>(async () => { vi.setSystemTime(now + 1); });
    const { service } = await startProjectTaskSync(mock, [projectTask('First'), expiring, projectTask('Last')], writer);
    for (const row of mock.rows) mock.setRowStatus(row.id, 'Doing');

    const result = await service.syncKanban('kanban');

    expect(result.hubUpdates).toHaveLength(3);
    expect(writer.mock.calls.map(([source]) => source.title)).toEqual(['First', 'Last']);
  });

  it('retries a rejected native write on the next sync and commits the successful write', async () => {
    const mock = createMockKanbanCore();
    const records = [projectTask('First task'), projectTask('Second task'), projectTask('Third task')];
    let rejectWrite = true;
    const updateNativeTask = vi.fn<NativeTaskWriter>(async (source, update) => {
      if (rejectWrite && source.id === records[1]!.id) {
        rejectWrite = false;
        throw new Error('Native write failed');
      }
      const record = records.find(record => record.id === source.id)!;
      record.initialState = update.state!;
      record.revision = 'updated';
    });
    const { service, store, tasks, version } = await startProjectTaskSync(mock, records, updateNativeTask);
    store.commit(() => true, ({ ledger }) => {
      for (const task of tasks) {
        ledger.decisions[task.id]!.state = 'ready';
        ledger.decisions[task.id]!.titleOverride = task.title;
      }
    });
    for (const { id } of mock.rows) mock.setRowStatus(id, 'Doing');

    await service.syncKanban('kanban');
    expect(updateNativeTask.mock.calls.map(([source]) => source.id)).toEqual(records.map(record => record.id));
    const [first, failed, third] = tasks;
    expect(store.current.ledger.decisions[first!.id]?.state).toBeUndefined();
    expect(store.current.ledger.decisions[first!.id]?.titleOverride).toBe(first!.title);
    expect(store.current.ledger.decisions[failed!.id]?.state).toBe('ready');
    expect(store.current.ledger.decisions[third!.id]?.state).toBeUndefined();

    await service.refresh(version());
    expect(updateNativeTask).toHaveBeenCalledTimes(4);
    expect(updateNativeTask.mock.calls[3]![0].id).toBe(records[1]!.id);
    expect(store.current.ledger.decisions[failed!.id]?.state).toBeUndefined();
    expect(mock.rows.map(row => mock.readCard(row).status)).toEqual(['Doing', 'Doing', 'Doing']);
  });

  it('keeps a board edit after a successful native write and before the inventory refreshes', async () => {
    const mock = createMockKanbanCore();
    const records = [projectTask('Original title')];
    const updateNativeTask = vi.fn<NativeTaskWriter>(async (_source, update) => {
      records[0] = { ...records[0]!, initialState: update.state!, title: update.title, revision: 'updated' };
    });
    const { service, tasks: [task], version } = await startProjectTaskSync(mock, records, updateNativeTask);
    const [row] = mock.rows;
    mock.setRowStatus(row!.id, 'Doing');
    mock.setRowTitle(row!.id, 'Edited title');

    await service.syncKanban('kanban');
    expect(updateNativeTask).toHaveBeenCalledWith(expect.anything(), { taskId: task!.id, state: 'doing', title: 'Edited title' }, expect.any(AbortSignal));
    const sync = await service.syncKanban('hub');
    expect(sync.wroteToBoard).toBe(false);
    expect(mock.readCard(row!)).toMatchObject({ status: 'Doing', title: 'Edited title' });
    expect(service.snapshot().tasks).toMatchObject([{ state: 'doing', title: 'Edited title' }]);

    records[0] = { ...records[0]!, initialState: 'ready', title: 'New source title', revision: 'source-edit' };
    await service.refresh(version());
    expect(mock.readCard(row!)).toMatchObject({ status: 'To Do', title: 'New source title' });
  });

  it('preserves a Task Hub title edit saved while a native title write is in flight', async () => {
    let writing!: () => void;
    let release!: () => void;
    const started = new Promise<void>(resolve => { writing = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    const updateNativeTask = vi.fn<NativeTaskWriter>(async () => { writing(); await held; });
    const mock = createMockKanbanCore();
    const { service, store, tasks: [task], version } = await startProjectTaskSync(mock, [projectTask('Original title')], updateNativeTask);
    mock.setRowTitle(mock.rows[0]!.id, 'Board title');

    const sync = service.syncKanban('kanban');
    await started;
    try {
      expect(await service.sendFeedback({ ...version(), type: 'edit', targetId: task!.id, title: 'New Hub title' })).toMatchObject({ ok: true });
    } finally { release(); }
    await sync;

    expect(updateNativeTask).toHaveBeenCalledWith(expect.anything(), { taskId: task!.id, title: 'Board title' }, expect.any(AbortSignal));
    expect(store.current.ledger.decisions[task!.id]).toMatchObject({ titleOverride: 'New Hub title', state: 'ready' });
    await service.syncKanban('hub');
    expect(mock.readCard(mock.rows[0]!).title).toBe('New Hub title');
  });

  it.for([
    { mode: 'local', auth: AuthTypePB.Local, boardTitles: ['Jira task', 'Project task'], titlesAfterLock: ['Jira task', 'Renamed project task'] },
    { mode: 'shared', auth: AuthTypePB.Server, boardTitles: ['Jira task', 'Previously mirrored project task'], titlesAfterLock: ['Jira task', 'Previously mirrored project task'] },
  ])('respects native project provenance before and after a project lock in a $mode workspace', async ({ auth, boardTitles, titlesAfterLock }, { onTestFinished }) => {
    const d = disk();
    onTestFinished(d.cleanup);
    const mock = createMockKanbanCore([], auth);
    const accountId = (await hyperBotsReadIdentity(mock.request))!.key;
    const origin = create(FieldPBSchema, { id: 'origin', name: HYPER_HUB_ORIGIN_FIELD_NAME, fieldType: FieldType.RichText });
    const link = create(FieldPBSchema, { id: 'link', name: HYPER_HUB_SOURCE_LINK_FIELD_NAME, fieldType: FieldType.RichText });
    mock.fields.push(origin, link);
    mock.addNativeRow('Previously mirrored project task', 'To Do');
    mock.rows[0]!.text[origin.id] = hyperHubHash('old-origin');
    mock.rows[0]!.text[link.id] = 'hypertask:project-db/old-row';

    const jira = { ...record(), title: 'Jira task' };
    const key = { kind: 'hypertask' as const, workspaceId: 'workspace', databaseId: 'project-db', rowId: 'project-row' };
    const native: HyperHubRecord = {
      ...record(), id: 'native-project-task', key, openTarget: { ...key, viewId: 'project-board' },
      title: 'Project task', jiraAlias: undefined,
    };
    const store = d.open(accountId, 'workspace');
    store.commit(() => true, draft => { draft.setup = setup; });
    const mirror = new HyperHubMirror(mock.request, accountId, 'workspace');
    let projectLocked = false;
    const start = (taskStore = store) => {
      const service = new HyperTaskHubService(taskStore, {
        accountId, workspaceId: 'workspace', generation: 1, validate: async () => true,
        automaticSources: async () => projectLocked ? [] : [{
          kind: 'hypertask', connectionId: 'hypertask', queryId: 'project-db', label: 'Project board', check: async () => {},
          read: async scope => ({ records: [{ ...native, scope }], completeness: 'complete', cursor: null }),
        }],
        queries: () => [{
          kind: 'jira', connectionId: 'jira', queryId: 'ENG', label: 'Jira', check: async () => {},
          read: async scope => ({ records: [{ ...jira, scope }], completeness: 'complete', cursor: null }),
        }],
        mirror, changed: vi.fn(), openExternal: vi.fn(),
      });
      onTestFinished(() => service.close());
      return service;
    };
    const service = start();

    const snapshot = await service.refresh({ scopeGeneration: 1, expectedRevision: service.version.revision });
    const projectTask = snapshot.tasks.find(task => task.title === 'Project task')!;
    expect(projectTask).toBeDefined();
    expect(mock.rows.map(row => mock.readCard(row).title).sort()).toEqual(boardTitles);

    if (auth === AuthTypePB.Server) {
      const signal = new AbortController().signal;
      await expect(mirror.destination(signal, true)).rejects.toThrow('Project tasks can only be mirrored in a local workspace.');
      await expect(mirror.apply({
        boardId: mock.boardView.id, destination: mock.boardView.name, title: 'Project task',
        link: 'hypertask:project-db/project-row', originKey: 'native-project-task',
      }, signal, async () => {})).rejects.toThrow('Project tasks can only be mirrored in a local workspace.');
      expect(mock.rows.map(row => mock.readCard(row).title).sort()).toEqual(boardTitles);
    }

    const edit = await service.sendFeedback({ scopeGeneration: 1, expectedRevision: service.version.revision,
      type: 'edit', targetId: projectTask.id, title: 'Renamed project task' });
    expect(edit.ok).toBe(true);
    await service.syncKanban();
    projectLocked = true;
    const locked = await service.refresh({ scopeGeneration: 1, expectedRevision: service.version.revision });
    expect(locked.tasks.find(task => task.id === projectTask.id)).toMatchObject({ title: 'Renamed project task', sources: [] });
    expect(mock.rows.map(row => mock.readCard(row).title).sort()).toEqual(titlesAfterLock);

    service.close();
    store.clearCache(() => true);
    const reopened = start(d.open(accountId, 'workspace'));
    await reopened.refresh({ scopeGeneration: 1, expectedRevision: reopened.version.revision });
    expect(mock.rows.map(row => mock.readCard(row).title).sort()).toEqual(titlesAfterLock);
  });

  it('syncs active Task Hub tasks with status, project, and due date idempotently without duplicating, keeps triage/dismissed off board, and syncs bidirectionally without loops', async ({ onTestFinished }) => {
    const d = disk();
    onTestFinished(d.cleanup);
    const parentView = create(ViewPBSchema, { id: 'p-web', parentViewId: 'workspace', name: 'Website Redesign', layout: ViewLayoutPB.Document });
    const webBoard = create(ViewPBSchema, { id: 'v-web', parentViewId: 'p-web', name: 'Board', layout: ViewLayoutPB.Board });
    const mock = createMockKanbanCore([parentView, webBoard]);
    const accountId = (await hyperBotsReadIdentity(mock.request))!.key;

    // Seed a native card already on Home's Hyper-Kanban with user-chosen Project "Personal".
    const nativeRowId = mock.addNativeRow('Native home card', 'To Do', 'Personal');

    const nowMs = Date.parse('2026-12-01T10:00:00Z');
    const observedAt = hyperHubInstant(nowMs);
    const jiraRec: HyperHubRecord = {
      id: hyperHubHash('jira', 'ENG-10'),
      key: { kind: 'jira', instanceId: 'https://jira.example', issueId: '10' },
      scope: { ...scope, accountId, connectionId: 'jira' },
      openTarget: { kind: 'jira', instanceId: 'https://jira.example', issueId: '10' },
      label: 'ENG-10',
      projectId: 'ENG',
      title: 'Fix login redirect',
      jiraAlias: 'https://jira.example/browse/ENG-10',
      role: 'origin',
      initialState: 'doing',
      completion: 'open',
      revision: 'v1',
      observedAt,
      due: { kind: 'civil-date', date: '2026-12-10', zone: setup.zone },
    };
    const newsletterRec: HyperHubRecord = {
      id: hyperHubHash('newsletter', 'p-q4', 't-1'),
      key: { kind: 'newsletter-task', connectionId: 'newsletter', projectId: 'p-q4', taskId: 't-1' },
      scope: { ...scope, accountId, connectionId: 'newsletter' },
      openTarget: { kind: 'newsletter-task', connectionId: 'newsletter', projectId: 'p-q4', taskId: 't-1' },
      label: 'Q4 Launch',
      projectId: 'p-q4',
      title: 'Prepare release notes',
      documentUrl: 'https://newsletter.example/gantt-editor/p-q4',
      role: 'assignment',
      initialState: 'waiting',
      completion: 'open',
      revision: 'v1',
      observedAt,
    };
    const webBoardRec: HyperHubRecord = {
      id: hyperHubHash('hypertask', 'db-web', 'r-web-1'),
      key: { kind: 'hypertask', workspaceId: 'workspace', databaseId: 'db-web', rowId: 'r-web-1' },
      scope: { ...scope, accountId, connectionId: 'hypertask' },
      openTarget: { kind: 'hypertask', workspaceId: 'workspace', databaseId: 'db-web', rowId: 'r-web-1', viewId: 'v-web' },
      label: 'Board',
      projectId: 'db-web',
      title: 'Update hero banner',
      role: 'origin',
      initialState: 'done',
      completion: 'complete',
      revision: 'v1',
      observedAt,
    };
    const triageMailRec: HyperHubRecord = {
      id: hyperHubHash('mail', 'm-1'),
      key: { kind: 'outlook-mail', storeId: 's1', entryId: 'e1', actionSpan: 'span1' },
      scope: { ...scope, accountId, connectionId: 'outlook-mail' },
      openTarget: { kind: 'outlook-mail', storeId: 's1', entryId: 'e1' },
      label: 'Budget Q1',
      projectId: '',
      title: 'Approve Q1 budget',
      role: 'origin',
      initialState: 'review',
      completion: 'unknown',
      revision: 'v1',
      observedAt,
    };

    const queries: HyperHubSource[] = [
      { kind: 'jira', connectionId: 'jira', queryId: 'ENG', label: 'Jira', check: async () => {},
        read: async s => ({ records: [{ ...jiraRec, scope: s }], completeness: 'complete', cursor: null }) },
      { kind: 'newsletter-task', connectionId: 'newsletter', queryId: 'p-q4', label: 'Newsletter', check: async () => {},
        read: async s => ({ records: [{ ...newsletterRec, scope: s }], completeness: 'complete', cursor: null }) },
      { kind: 'hypertask', connectionId: 'hypertask', queryId: 'db-web', label: 'Board', check: async () => {},
        read: async s => ({ records: [{ ...webBoardRec, scope: s }], completeness: 'complete', cursor: null }) },
      { kind: 'outlook-mail', connectionId: 'outlook-mail', queryId: 'mail', label: 'Outlook mail', check: async () => {},
        read: async s => ({ records: [{ ...triageMailRec, scope: s }], completeness: 'complete', cursor: null }) },
      // Home's own Hyper-Kanban is ALSO in Task Hub sources — must never create duplicate tasks!
      new HyperHubProjectSource(mock.request, 'home-db', 'home-board', setup.zone, 'https://jira.example'),
    ];

    const store = d.open(accountId, 'workspace');
    store.commit(() => true, draft => {
      draft.setup = {
        ...setup,
        nativeViews: [{ databaseId: 'home-db', viewId: 'home-board' }, { databaseId: 'db-web', viewId: 'v-web' }],
      };
    });

    const service = new HyperTaskHubService(store, {
      accountId,
      workspaceId: 'workspace',
      generation: 1,
      now: () => nowMs,
      validate: async () => true,
      queries: () => queries,
      mirror: new HyperHubMirror(mock.request, accountId, 'workspace'),
      changed: vi.fn(),
      openExternal: vi.fn(),
    });
    const version = () => ({ expectedRevision: service.version.revision, scopeGeneration: service.version.scopeGeneration });

    // 1. First refresh syncs active tasks (ready/doing/waiting/done) and keeps triage ('review') off Home Kanban.
    const snap1 = await service.refresh(version());
    expect(snap1.tasks).toHaveLength(5); // 1 native + 3 active external + 1 triage

    const cards1 = mock.rows.map(mock.readCard);
    expect(cards1).toHaveLength(4); // native + 3 active external (triage stayed off board!)
    expect(cards1.find(c => c.rowId === nativeRowId)).toMatchObject({ title: 'Native home card', status: 'To Do', project: 'Personal' });
    expect(cards1.find(c => c.rowId === nativeRowId)?.origin).toBeUndefined();
    expect(cards1.find(c => c.title === 'Fix login redirect')).toMatchObject({ status: 'Doing', project: 'ENG', link: 'https://jira.example/browse/ENG-10' });
    expect(cards1.find(c => c.title === 'Fix login redirect')?.due).not.toBeNull();
    expect(cards1.find(c => c.title === 'Prepare release notes')).toMatchObject({ status: 'Waiting', project: 'Q4 Launch' });
    expect(cards1.find(c => c.title === 'Update hero banner')).toMatchObject({ status: 'Done', project: 'Website Redesign' });
    expect(cards1.some(c => c.title === 'Approve Q1 budget')).toBe(false);

    // Internal sync fields should be hidden on Kanban cards.
    expect(mock.hiddenFieldIds.has(mock.fieldByName(HYPER_HUB_ORIGIN_FIELD_NAME)!.id)).toBe(true);
    expect(mock.hiddenFieldIds.has(mock.fieldByName(HYPER_HUB_SOURCE_LINK_FIELD_NAME)!.id)).toBe(true);

    // 2. Repeated refresh reads the newly created mirror rows back via HyperHubProjectSource -> ZERO duplicates in Task Hub AND ZERO writes to board!
    mock.writes.length = 0;
    const snap2 = await service.refresh(version());
    expect(snap2.tasks).toHaveLength(5);
    expect(mock.rows).toHaveLength(4);
    expect(mock.writes).toEqual([]);

    // A distribution assignment survives refresh and project renaming without duplicating aggregate cards.
    const assignment = create(FieldPBSchema, { id: 'f-assigned-project', name: 'HyperTask project assignment', fieldType: FieldType.RichText });
    mock.fields.push(assignment);
    const assigned = mock.rows.find(row => mock.readCard(row).title === 'Fix login redirect')!;
    assigned.text[assignment.id] = parentView.id;
    await service.syncKanban('hub');
    expect(mock.readCard(assigned).project).toBe('Website Redesign');
    parentView.name = 'Web delivery';
    await service.syncKanban('hub');
    expect(mock.readCard(assigned).project).toBe('Web delivery');
    expect(mock.rows).toHaveLength(4);
    parentView.name = 'Website Redesign';
    await service.syncKanban('hub');

    // 3. Accepting a triage item syncs it to Home Kanban under "To Do" / "Outlook mail".
    const triageTask = snap2.tasks.find(t => t.title === 'Approve Q1 budget')!;
    const acceptAck = await service.sendFeedback({ ...version(), type: 'accept', targetId: triageTask.id });
    expect(acceptAck.ok).toBe(true);
    await service.syncKanban('hub');
    expect(mock.rows.map(mock.readCard)).toContainEqual(expect.objectContaining({
      title: 'Approve Q1 budget', status: 'To Do', project: 'Outlook mail',
    }));

    // 4. Bidirectional sync: drag a mirrored card on Home Kanban (Doing -> Done) and edit its title -> Task Hub reflects it with ZERO writes back!
    const jiraCard = mock.rows.map(mock.readCard).find(c => c.title === 'Fix login redirect')!;
    mock.setRowStatus(jiraCard.rowId, 'Done');
    mock.setRowTitle(jiraCard.rowId, 'Fix OAuth redirect');
    mock.writes.length = 0;
    const kanbanSync = await service.syncKanban('kanban');
    expect(kanbanSync.wroteToBoard).toBe(false);
    expect(kanbanSync.hubUpdates).toEqual([{ taskId: snap2.tasks.find(t => t.title === 'Fix login redirect')!.id, state: 'done', title: 'Fix OAuth redirect' }]);
    expect(mock.writes).toEqual([]);
    const jiraInHub = service.snapshot().tasks.find(t => t.sources.some(s => s.label === 'ENG-10'))!;
    expect(jiraInHub).toMatchObject({ state: 'done', title: 'Fix OAuth redirect' });

    // Follow-up hub sync converges with 0 writes (no infinite loop).
    const settle = await service.syncKanban('hub');
    expect(settle.wroteToBoard).toBe(false);
    expect(mock.writes).toEqual([]);

    // 5. Dismissing a synced Task Hub task removes its mirrored card from Home Kanban without touching native rows.
    const dismissAck = await service.sendFeedback({ ...version(), type: 'dismiss', targetId: triageTask.id });
    expect(dismissAck.ok).toBe(true);
    await service.syncKanban('hub');
    expect(mock.rows.map(mock.readCard).some(c => c.title === 'Approve Q1 budget')).toBe(false);
    expect(mock.rows.some(r => r.id === nativeRowId)).toBe(true);

    // 6. Updating a native Home Kanban task's state & title in Task Hub updates that existing row in place (no duplicate).
    const nativeTask = service.snapshot().tasks.find(t => t.title === 'Native home card')!;
    expect(await service.sendFeedback({ ...version(), type: 'set-state', state: 'doing', targetId: nativeTask.id })).toMatchObject({ ok: true });
    expect(await service.sendFeedback({ ...version(), type: 'edit', title: 'Native home card v2', targetId: nativeTask.id })).toMatchObject({ ok: true });
    await service.syncKanban('hub');
    const updatedNative = mock.rows.map(mock.readCard).find(c => c.rowId === nativeRowId)!;
    expect(updatedNative).toMatchObject({ title: 'Native home card v2', status: 'Doing', project: 'Personal' });
    expect(mock.rows.filter(r => mock.readCard(r).title.startsWith('Native home card'))).toHaveLength(1);

    // 7. Clearing a due date in Task Hub source clears the DateTime cell on Home Kanban cleanly.
    delete jiraRec.due;
    jiraRec.revision = 'v2';
    await service.refresh(version());
    expect(mock.rows.map(mock.readCard).find(c => c.rowId === jiraCard.rowId)?.due).toBeNull();

    service.close();
  });

  it('reuses a pre-existing legacy mirror row without duplicating and stamps HyperTask Hub origin', async ({ onTestFinished }) => {
    const d = disk();
    onTestFinished(d.cleanup);
    const mock = createMockKanbanCore();
    const accountId = (await hyperBotsReadIdentity(mock.request))!.key;

    // Seed an existing row with Jira Key & Jira Link fields (no HyperTask Hub origin yet).
    const jiraKeyField = create(FieldPBSchema, { id: 'f-jkey', name: 'Jira Key', fieldType: FieldType.RichText });
    const jiraLinkField = create(FieldPBSchema, { id: 'f-jlink', name: 'Jira Link', fieldType: FieldType.RichText });
    mock.fields.push(jiraKeyField, jiraLinkField);
    const existingRowId = mock.addNativeRow('Legacy Jira Card', 'To Do');
    const existingRow = mock.rows.find(r => r.id === existingRowId)!;
    existingRow.text['f-jkey'] = 'ENG-42';
    existingRow.text['f-jlink'] = 'https://jira.example/browse/ENG-42';

    const nowMs = Date.parse('2026-12-01T10:00:00Z');
    const jiraRec: HyperHubRecord = {
      id: hyperHubHash('jira', 'ENG-42'),
      key: { kind: 'jira', instanceId: 'https://jira.example', issueId: '42' },
      scope: { ...scope, accountId, connectionId: 'jira' },
      openTarget: { kind: 'jira', instanceId: 'https://jira.example', issueId: '42' },
      label: 'ENG-42',
      projectId: 'ENG',
      title: 'Legacy Jira Card',
      jiraAlias: 'https://jira.example/browse/ENG-42',
      role: 'origin',
      initialState: 'doing',
      completion: 'open',
      revision: 'v1',
      observedAt: hyperHubInstant(nowMs),
    };

    const queries: HyperHubSource[] = [
      { kind: 'jira', connectionId: 'jira', queryId: 'ENG', label: 'Jira', check: async () => {},
        read: async s => ({ records: [{ ...jiraRec, scope: s }], completeness: 'complete', cursor: null }) },
      new HyperHubProjectSource(mock.request, 'home-db', 'home-board', setup.zone, 'https://jira.example'),
    ];
    const store = d.open(accountId, 'workspace');
    store.commit(() => true, draft => {
      draft.setup = { ...setup, nativeViews: [{ databaseId: 'home-db', viewId: 'home-board' }] };
    });

    const service = new HyperTaskHubService(store, {
      accountId, workspaceId: 'workspace', generation: 1, now: () => nowMs,
      validate: async () => true, queries: () => queries,
      mirror: new HyperHubMirror(mock.request, accountId, 'workspace'),
      changed: vi.fn(), openExternal: vi.fn(),
    });
    const version = () => ({ expectedRevision: service.version.revision, scopeGeneration: service.version.scopeGeneration });

    const snap = await service.refresh(version());
    expect(snap.tasks).toHaveLength(1);
    expect(mock.rows).toHaveLength(1);
    const card = mock.readCard(mock.rows[0]!);
    expect(card).toMatchObject({ rowId: existingRowId, title: 'Legacy Jira Card', status: 'Doing', project: 'ENG' });
    expect(card.origin).toMatch(/^[a-f0-9]{64}$/);
    service.close();
  });

  it('preserves empty ("No status") and custom unmapped Kanban columns unless Task Hub explicitly changes state', async ({ onTestFinished }) => {
    const d = disk();
    onTestFinished(d.cleanup);
    const mock = createMockKanbanCore();
    const accountId = (await hyperBotsReadIdentity(mock.request))!.key;

    // Add a custom unmapped column "In Review" to the Status field.
    const statusField = mock.fieldByName('Status')!;
    const reviewOpt = create(SelectOptionPBSchema, { id: 'opt-review', name: 'In Review', color: SelectOptionColorPB.Pink });
    statusField.typeOptionData = toBinary(
      SingleSelectTypeOptionPBSchema,
      create(SingleSelectTypeOptionPBSchema, { options: [...mock.getOptions(statusField), reviewOpt] }),
    );

    // Seed two native cards on cold start: one with no status ("No status") and one in "In Review".
    const noStatusRowId = 'row-no-status';
    mock.rows.push({ id: noStatusRowId, text: { 'f-title': 'Untriaged native card' }, select: {}, date: {} });
    const customRowId = 'row-custom';
    mock.rows.push({ id: customRowId, text: { 'f-title': 'In review native card' }, select: { [statusField.id]: [reviewOpt.id] }, date: {} });

    // Plus a synced Jira task initially in "To Do".
    const nowMs = Date.parse('2026-12-01T10:00:00Z');
    const jiraRec: HyperHubRecord = {
      id: hyperHubHash('jira', 'ENG-77'),
      key: { kind: 'jira', instanceId: 'https://jira.example', issueId: '77' },
      scope: { ...scope, accountId, connectionId: 'jira' },
      openTarget: { kind: 'jira', instanceId: 'https://jira.example', issueId: '77' },
      label: 'ENG-77',
      projectId: 'ENG',
      title: 'Custom column check',
      jiraAlias: 'https://jira.example/browse/ENG-77',
      role: 'origin',
      initialState: 'ready',
      completion: 'open',
      revision: 'v1',
      observedAt: hyperHubInstant(nowMs),
    };

    const queries: HyperHubSource[] = [
      { kind: 'jira', connectionId: 'jira', queryId: 'ENG', label: 'Jira', check: async () => {},
        read: async s => ({ records: [{ ...jiraRec, scope: s }], completeness: 'complete', cursor: null }) },
      new HyperHubProjectSource(mock.request, 'home-db', 'home-board', setup.zone, 'https://jira.example'),
    ];
    const store = d.open(accountId, 'workspace');
    store.commit(() => true, draft => {
      draft.setup = { ...setup, nativeViews: [{ databaseId: 'home-db', viewId: 'home-board' }] };
    });

    const service = new HyperTaskHubService(store, {
      accountId, workspaceId: 'workspace', generation: 1, now: () => nowMs,
      validate: async () => true, queries: () => queries,
      mirror: new HyperHubMirror(mock.request, accountId, 'workspace'),
      changed: vi.fn(), openExternal: vi.fn(),
    });
    const version = () => ({ expectedRevision: service.version.revision, scopeGeneration: service.version.scopeGeneration });

    // Cold-start sync: native cards in "No status" and "In Review" must NOT be force-moved to "To Do".
    await service.refresh(version());
    expect(mock.readCard(mock.rows.find(r => r.id === noStatusRowId)!).status).toBeUndefined();
    expect(mock.readCard(mock.rows.find(r => r.id === customRowId)!).status).toBe('In Review');

    // Warm sync: user drags synced Jira card into custom column "In Review" while Hub did not change state -> preserved!
    const jiraRow = mock.rows.find(r => mock.readCard(r).title === 'Custom column check')!;
    mock.setRowStatus(jiraRow.id, 'In Review');
    mock.writes.length = 0;
    const warmKanban = await service.syncKanban('kanban');
    expect(warmKanban.wroteToBoard).toBe(false);
    expect(mock.readCard(jiraRow).status).toBe('In Review');
    const warmHub = await service.syncKanban('hub');
    expect(warmHub.wroteToBoard).toBe(false);
    expect(mock.readCard(jiraRow).status).toBe('In Review');

    // When Task Hub explicitly changes state to 'done', the card moves to "Done".
    const jiraTask = service.snapshot().tasks.find(t => t.title === 'Custom column check')!;
    expect(await service.sendFeedback({ ...version(), type: 'set-state', state: 'done', targetId: jiraTask.id })).toMatchObject({ ok: true });
    await service.syncKanban('hub');
    expect(mock.readCard(jiraRow).status).toBe('Done');
    // Native cards remain untouched in "No status" and "In Review".
    expect(mock.readCard(mock.rows.find(r => r.id === noStatusRowId)!).status).toBeUndefined();
    expect(mock.readCard(mock.rows.find(r => r.id === customRowId)!).status).toBe('In Review');

    service.close();
  });
});
