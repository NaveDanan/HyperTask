import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';
import { describe, expect, it, vi } from 'vitest';
import { HYPER_BOTS_CORE_TOOLS, hyperBotsCoreDomainTools } from '@shared/HyperBotsCoreTools';
import { HyperPeopleFieldIcon } from '@shared/HyperPeopleProperty';
import { hyperSerializeMention } from '@shared/HyperPeopleMentions';
import { RemoveCalculationChangesetPBSchema, UpdateCalculationChangesetPBSchema } from '@shared/protobuf/hyper-database2/calculation_changeset_pb';
import { CalculationType, RepeatedCalculationsPBSchema, type CalculationPB } from '@shared/protobuf/hyper-database2/calculation_entities_pb';
import { CalendarLayoutPB } from '@shared/protobuf/hyper-database2/calendar_entities_pb';
import { CellChangesetPBSchema, CellIdPBSchema, CellPBSchema, CreateSelectOptionPayloadPBSchema } from '@shared/protobuf/hyper-database2/cell_entities_pb';
import { CheckboxCellDataPBSchema } from '@shared/protobuf/hyper-database2/checkbox_entities_pb';
import { ChecklistCellDataChangesetPBSchema, ChecklistCellDataPBSchema } from '@shared/protobuf/hyper-database2/checklist_entities_pb';
import {
  DatabaseIdPBSchema, DatabasePBSchema, DatabaseViewIdPBSchema, MoveFieldPayloadPBSchema, MoveGroupRowPayloadPBSchema, MoveRowPayloadPBSchema,
} from '@shared/protobuf/hyper-database2/database_entities_pb';
import { DateCellChangesetPBSchema, DateCellDataPBSchema, DateFormatPB, DateTypeOptionPBSchema } from '@shared/protobuf/hyper-database2/date_entities_pb';
import {
  CreateFieldPayloadPBSchema, DeleteFieldPayloadPBSchema, DuplicateFieldPayloadPBSchema, FieldChangesetPBSchema, FieldPBSchema, FieldType, GetFieldPayloadPBSchema,
  RepeatedFieldPBSchema, TypeOptionChangesetPBSchema, UpdateFieldTypePayloadPBSchema, type FieldPB,
} from '@shared/protobuf/hyper-database2/field_entities_pb';
import { FieldSettingsChangesetPBSchema, FieldVisibility } from '@shared/protobuf/hyper-database2/field_settings_entities_pb';
import { GroupByFieldPayloadPBSchema, RepeatedGroupPBSchema } from '@shared/protobuf/hyper-database2/group_pb';
import { NumberFormatPB, NumberTypeOptionPBSchema } from '@shared/protobuf/hyper-database2/number_entities_pb';
import { OrderObjectPositionTypePB } from '@shared/protobuf/hyper-database2/position_entities_pb';
import {
  GetRelatedRowDataPBSchema, RelationCellChangesetPBSchema, RelationCellDataPBSchema, RelationTypeOptionPBSchema, RepeatedRelatedRowDataPBSchema,
} from '@shared/protobuf/hyper-database2/relation_entities_pb';
import { CreateRowPayloadPBSchema, DatabaseViewRowIdPBSchema, RepeatedRowIdPBSchema, RowMetaPBSchema } from '@shared/protobuf/hyper-database2/row_entities_pb';
import {
  MultiSelectTypeOptionPBSchema, RepeatedSelectOptionPayloadSchema, SelectOptionCellChangesetPBSchema, SelectOptionCellDataPBSchema, SelectOptionColorPB, SelectOptionPBSchema,
  SingleSelectTypeOptionPBSchema,
} from '@shared/protobuf/hyper-database2/select_option_entities_pb';
import { SelectOptionFilterConditionPB, SelectOptionFilterPBSchema } from '@shared/protobuf/hyper-database2/select_option_filter_pb';
import {
  DatabaseLayoutPB, DatabaseSettingChangesetPBSchema, DatabaseViewSettingPBSchema, LayoutSettingChangesetPBSchema, type DatabaseViewSettingPB,
} from '@shared/protobuf/hyper-database2/setting_entities_pb';
import { DatabaseExportDataPBSchema } from '@shared/protobuf/hyper-database2/share_entities_pb';
import { SortConditionPB } from '@shared/protobuf/hyper-database2/sort_entities_pb';
import { TextFilterConditionPB, TextFilterPBSchema } from '@shared/protobuf/hyper-database2/text_filter_pb';
import { TimeCellDataPBSchema } from '@shared/protobuf/hyper-database2/time_entities_pb';
import { TimeFilterPBSchema } from '@shared/protobuf/hyper-database2/time_filter_pb';
import { TimestampCellDataPBSchema } from '@shared/protobuf/hyper-database2/timestamp_entities_pb';
import { URLCellDataPBSchema } from '@shared/protobuf/hyper-database2/url_entities_pb';
import { FilterType } from '@shared/protobuf/hyper-database2/util_pb';
import { RepeatedViewPBSchema, ViewIdPBSchema, ViewLayoutPB, ViewPBSchema, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { WorkspaceLatestPBSchema, WorkspacePBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { ErrorCode } from '@shared/protobuf/hyper-error/code_pb';
import { HyperErrorSchema } from '@shared/protobuf/hyper-error/errors_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { AuthTypePB } from '@shared/protobuf/hyper-user/workspace_pb';
import type { HyperBotFileScope } from '@shared/HyperBotFiles';
import { hyperBotsReadIdentity } from './HyperBotsHub';
import { hyperBotsCoreDatabaseTools } from './HyperBotsCoreDatabase';
import { hyperBotsDbFilterData, hyperBotsDbPlanCell, hyperBotsDbSeconds } from './HyperBotsCoreDatabaseCells';
import type { HyperBotsProjectRequest } from './HyperBotsProjectCore';
import { HyperBotsToolError } from './HyperBotsRuntime';
import { HyperBotsTools } from './HyperBotsConnectors';
import { Status } from './core/protocol';

const signal = new AbortController().signal;
const ok = <D extends DescMessage>(schema: D, value: MessageInitShape<D>) => ({ status: Status.Ok, payload: toBinary(schema, create(schema, value)) });
const empty = () => ({ status: Status.Ok, payload: new Uint8Array() });
const bytes = <D extends DescMessage>(schema: D, value: MessageInitShape<D>) => toBinary(schema, create(schema, value));
const utf8 = (text: string) => new TextEncoder().encode(text);
const view = (id: string, name: string, parentViewId: string, layout: ViewLayoutPB, over: Exclude<MessageInitShape<typeof ViewPBSchema>, ViewPB> = {}) =>
  create(ViewPBSchema, { id, name, parentViewId, layout, ...over });
const option = (id: string, name: string, color = SelectOptionColorPB.Purple) => create(SelectOptionPBSchema, { id, name, color });
const fieldOf = (id: string, name: string, fieldType: FieldType, over: { icon?: string; isPrimary?: boolean; typeOptionData?: Uint8Array } = {}) => create(FieldPBSchema, { id, name, fieldType, ...over });
const day = (iso: string) => BigInt(Math.floor(new Date(iso).getTime() / 1000));

function fixture() {
  const fields: FieldPB[] = [
    fieldOf('title', 'Name', FieldType.RichText, { isPrimary: true }),
    fieldOf('status', 'Status', FieldType.SingleSelect, { typeOptionData: bytes(SingleSelectTypeOptionPBSchema, { options: [option('todo', 'To Do'), option('done', 'Done', SelectOptionColorPB.Green)] }) }),
    fieldOf('tags', 'Tags', FieldType.MultiSelect, { typeOptionData: bytes(MultiSelectTypeOptionPBSchema, { options: [option('red', 'Red', SelectOptionColorPB.Pink)] }) }),
    fieldOf('est', 'Estimate', FieldType.Number, { typeOptionData: bytes(NumberTypeOptionPBSchema, { format: NumberFormatPB.Num }) }),
    fieldOf('due', 'Due', FieldType.DateTime, { typeOptionData: bytes(DateTypeOptionPBSchema, { timezoneId: 'UTC' }) }),
    fieldOf('check', 'Approved', FieldType.Checkbox),
    fieldOf('link', 'Link', FieldType.URL),
    fieldOf('steps', 'Steps', FieldType.Checklist),
    fieldOf('owner', 'Owner', FieldType.RichText, { icon: HyperPeopleFieldIcon }),
    fieldOf('rel', 'Related', FieldType.Relation, { typeOptionData: bytes(RelationTypeOptionPBSchema, { databaseId: 'db2' }) }),
    fieldOf('created', 'Created', FieldType.CreatedTime),
    fieldOf('dur', 'Duration', FieldType.Time),
  ];
  const state = {
    workspaceId: 'workspace',
    views: [
      view('workspace', 'Workspace', '', ViewLayoutPB.Document),
      view('space', 'Team', 'workspace', ViewLayoutPB.Document, { oneOfExtra: { case: 'extra', value: JSON.stringify({ is_space: true }) } }),
      view('grid', 'Tasks', 'space', ViewLayoutPB.Grid),
      view('board', 'Tasks board', 'space', ViewLayoutPB.Board),
      view('cal', 'Tasks calendar', 'space', ViewLayoutPB.Calendar),
      view('gantt', 'Plan', 'space', ViewLayoutPB.Grid, { oneOfExtra: { case: 'extra', value: JSON.stringify({ hyper_layout: 'gantt' }) } }),
      view('doc', 'Notes', 'space', ViewLayoutPB.Document),
      view('locked', 'Frozen', 'space', ViewLayoutPB.Grid, { oneOfIsLocked: { case: 'isLocked', value: true } }),
      view('other', 'Clients', 'space', ViewLayoutPB.Grid),
    ] as ViewPB[],
    fields,
    otherFields: [fieldOf('ctitle', 'Client', FieldType.RichText, { isPrimary: true })],
    rows: ['r1', 'r2', 'r3'],
    hidden: ['r4'],
    otherRows: [{ rowId: 'c1', name: 'Acme' }, { rowId: 'c2', name: 'Globex' }],
    cells: new Map<string, Uint8Array>(),
    settings: create(DatabaseViewSettingPBSchema, {
      layoutType: DatabaseLayoutPB.Grid,
      filters: { items: [{ id: 'f1', filterType: FilterType.Data, oneOfData: { case: 'data', value: { fieldId: 'title', fieldType: FieldType.RichText, data: bytes(TextFilterPBSchema, { condition: TextFilterConditionPB.TextContains, content: 'a' }) } } },
        { id: 'g1', filterType: FilterType.And, children: [] }] },
      sorts: { items: [] },
      fieldSettings: { items: [{ fieldId: 'est', visibility: FieldVisibility.AlwaysHidden, width: 120 }] },
      groupSettings: { items: [] },
    }) as DatabaseViewSettingPB,
    calculations: [create(RepeatedCalculationsPBSchema, { items: [{ id: 'calc1', fieldId: 'est', calculationType: CalculationType.Sum, value: '8' }] }).items[0]!] as CalculationPB[],
    csv: 'Name,Notes\nAlpha,"=HYPERLINK(""x"")"\n',
    calls: [] as { event: string; payload: unknown }[],
    nextId: 0,
    /** The core before DuplicateRow answered with the copy's row meta: it answers with nothing. */
    olderCore: false,
    /** The copy is hidden in the view (its filters): only the core's answer names it. */
    hideDuplicate: false,
  };
  const key = (row: string, field: string) => `${row}:${field}`;
  const put = (row: string, field: string, data: Uint8Array) => state.cells.set(key(row, field), data);
  put('r1', 'title', utf8('Alpha')); put('r2', 'title', utf8('Beta')); put('r3', 'title', utf8('Gamma')); put('r4', 'title', utf8('Hidden'));
  put('r1', 'status', bytes(SelectOptionCellDataPBSchema, { selectOptions: [option('todo', 'To Do')] }));
  put('r1', 'tags', bytes(SelectOptionCellDataPBSchema, { selectOptions: [option('red', 'Red')] }));
  put('r1', 'est', utf8('5'));
  put('r1', 'due', bytes(DateCellDataPBSchema, { oneOfTimestamp: { case: 'timestamp', value: day('2026-03-01T00:00:00Z') }, oneOfEndTimestamp: { case: 'endTimestamp', value: day('2026-03-03T00:00:00Z') }, isRange: true, includeTime: false }));
  put('r1', 'check', bytes(CheckboxCellDataPBSchema, { isChecked: true }));
  put('r1', 'link', bytes(URLCellDataPBSchema, { content: 'https://example.com' }));
  put('r1', 'steps', bytes(ChecklistCellDataPBSchema, { options: [option('s1', 'Plan'), option('s2', 'Ship')], selectedOptions: [option('s1', 'Plan')] }));
  put('r1', 'owner', utf8(`Lead ${hyperSerializeMention({ name: 'Dana', email: 'dana@example.com' })}`));
  put('r1', 'rel', bytes(RelationCellDataPBSchema, { rowIds: ['c1'] }));
  put('r1', 'created', bytes(TimestampCellDataPBSchema, { dateTime: 'x', oneOfTimestamp: { case: 'timestamp', value: day('2026-01-01T10:00:00Z') } }));
  put('r1', 'dur', bytes(TimeCellDataPBSchema, { time: 5400n }));

  const profile = create(UserProfilePBSchema, { id: 7n, email: 'owner@example.com', name: 'Owner', userAuthType: AuthTypePB.Server });
  const record = <D extends DescMessage>(event: string, schema: D, payload: Uint8Array) => { const value = fromBinary(schema, payload); state.calls.push({ event, payload: value }); return value; };
  const fieldsFor = (viewId: string) => viewId === 'other' ? state.otherFields : state.fields;
  const findField = (id: string) => state.fields.find(item => item.id === id)!;
  const optionsOf = (field: FieldPB) => fromBinary(SingleSelectTypeOptionPBSchema, field.typeOptionData).options;
  const base = () => ({ filters: state.settings.filters, sorts: state.settings.sorts, fieldSettings: state.settings.fieldSettings });
  const groupsFor = () => [
    { fieldId: 'status', groupId: 'status', rows: [], isDefault: true, isVisible: true },
    { fieldId: 'status', groupId: 'todo', rows: [{ id: 'r1' }], isDefault: false, isVisible: true },
    { fieldId: 'status', groupId: 'done', rows: [{ id: 'r2' }], isDefault: false, isVisible: true },
  ];
  const request: HyperBotsProjectRequest = vi.fn(async (event: string, payload: Uint8Array) => handle(event, payload));
  const handle = async (event: string, payload: Uint8Array) => {
    switch (event) {
      case 'GetUserProfile': return ok(UserProfilePBSchema, profile);
      case 'GetCurrentWorkspaceSetting': return ok(WorkspaceLatestPBSchema, { workspaceId: state.workspaceId });
      case 'GetAllViews': return ok(RepeatedViewPBSchema, { items: state.views });
      case 'GetView': {
        const found = state.views.find(item => item.id === fromBinary(ViewIdPBSchema, payload).value);
        return found ? ok(ViewPBSchema, found) : { status: Status.Err, payload: bytes(HyperErrorSchema, { code: ErrorCode.RecordNotFound }) };
      }
      case 'ReadCurrentWorkspace': return ok(WorkspacePBSchema, { id: state.workspaceId, name: 'Acme team' });
      case 'GetDatabase': {
        const id = fromBinary(DatabaseViewIdPBSchema, payload).value;
        return id === 'other' ? ok(DatabasePBSchema, { id: 'db2', rows: state.otherRows.map(item => ({ id: item.rowId })) })
          : ok(DatabasePBSchema, { id: 'db1', rows: state.rows.map(id => ({ id })), layoutType: id === 'board' ? DatabaseLayoutPB.Board : DatabaseLayoutPB.Grid });
      }
      case 'GetFields': return ok(RepeatedFieldPBSchema, { items: fieldsFor(fromBinary(GetFieldPayloadPBSchema, payload).viewId) });
      case 'GetCell': {
        const id = fromBinary(CellIdPBSchema, payload);
        return ok(CellPBSchema, { fieldId: id.fieldId, rowId: id.rowId, data: state.cells.get(key(id.rowId, id.fieldId)) ?? new Uint8Array() });
      }
      case 'GetRowMeta': {
        // View-scoped, as the core's: any row of the view's database, including rows its filters hide.
        const id = fromBinary(DatabaseViewRowIdPBSchema, payload).rowId;
        if (![...state.rows, ...state.hidden].includes(id)) return { status: Status.Err, payload: bytes(HyperErrorSchema, { code: ErrorCode.RecordNotFound }) };
        return ok(RowMetaPBSchema, { id, oneOfIcon: { case: 'icon', value: '🚀' }, oneOfIsDocumentEmpty: { case: 'isDocumentEmpty', value: false } });
      }
      case 'GetDatabaseSetting': {
        const id = fromBinary(DatabaseViewIdPBSchema, payload).value;
        if (id === 'board') return ok(DatabaseViewSettingPBSchema, { ...base(), layoutType: DatabaseLayoutPB.Board, groupSettings: { items: [{ id: 'gs', fieldId: 'status' }] },
          layoutSetting: { layoutType: DatabaseLayoutPB.Board, oneOfBoard: { case: 'board', value: { hideUngroupedColumn: false, collapseHiddenGroups: true } } } });
        if (id === 'cal') return ok(DatabaseViewSettingPBSchema, { ...base(), layoutType: DatabaseLayoutPB.Calendar,
          layoutSetting: { layoutType: DatabaseLayoutPB.Calendar, oneOfCalendar: { case: 'calendar', value: { fieldId: 'due', layoutTy: CalendarLayoutPB.MonthLayout, firstDayOfWeek: 1, showWeekends: true } } } });
        return ok(DatabaseViewSettingPBSchema, state.settings);
      }
      case 'GetGroups': return ok(RepeatedGroupPBSchema, { items: groupsFor() });
      case 'GetAllCalculations': return ok(RepeatedCalculationsPBSchema, { items: state.calculations });
      case 'GetRelatedDatabaseRows': { fromBinary(DatabaseIdPBSchema, payload); return ok(RepeatedRelatedRowDataPBSchema, { rows: state.otherRows }); }
      case 'GetRelatedRowDatas': {
        const args = fromBinary(GetRelatedRowDataPBSchema, payload);
        return ok(RepeatedRelatedRowDataPBSchema, { rows: state.otherRows.filter(item => args.rowIds.includes(item.rowId)) });
      }
      case 'CreateRow': {
        const args = record(event, CreateRowPayloadPBSchema, payload);
        const id = `new${++state.nextId}`;
        state.rows.push(id);
        for (const [fieldId, value] of Object.entries(args.data)) put(id, fieldId, utf8(value));
        return ok(RowMetaPBSchema, { id });
      }
      case 'UpdateCell': {
        const args = record(event, CellChangesetPBSchema, payload);
        const field = findField(args.fieldId);
        const data = field.fieldType === FieldType.Checkbox ? bytes(CheckboxCellDataPBSchema, { isChecked: args.cellChangeset === 'Yes' })
          : field.fieldType === FieldType.URL ? bytes(URLCellDataPBSchema, { content: args.cellChangeset })
            : field.fieldType === FieldType.Time ? bytes(TimeCellDataPBSchema, { time: BigInt(args.cellChangeset || 0) }) : utf8(args.cellChangeset);
        put(args.rowId, args.fieldId, data);
        return empty();
      }
      case 'CreateSelectOption': {
        const args = record(event, CreateSelectOptionPayloadPBSchema, payload);
        return ok(SelectOptionPBSchema, { id: `opt${++state.nextId}`, name: args.optionName, color: SelectOptionColorPB.Blue });
      }
      case 'UpdateFieldTypeOption': {
        const args = record(event, TypeOptionChangesetPBSchema, payload);
        findField(args.fieldId).typeOptionData = args.typeOptionData;
        return empty();
      }
      case 'UpdateSelectOptionCell': {
        const args = record(event, SelectOptionCellChangesetPBSchema, payload);
        const { rowId, fieldId } = args.cellIdentifier!;
        const options = optionsOf(findField(fieldId));
        const current = fromBinary(SelectOptionCellDataPBSchema, state.cells.get(key(rowId, fieldId)) ?? new Uint8Array()).selectOptions.filter(item => !args.deleteOptionIds.includes(item.id));
        put(rowId, fieldId, bytes(SelectOptionCellDataPBSchema, { selectOptions: [...current, ...options.filter(item => args.insertOptionIds.includes(item.id))] }));
        return empty();
      }
      case 'UpdateDateCell': {
        const args = record(event, DateCellChangesetPBSchema, payload);
        put(args.cellId!.rowId, args.cellId!.fieldId, args.oneOfClearFlag.value ? new Uint8Array() : bytes(DateCellDataPBSchema, {
          oneOfTimestamp: args.oneOfTimestamp, oneOfEndTimestamp: args.oneOfEndTimestamp, includeTime: args.oneOfIncludeTime.value ?? false, isRange: args.oneOfIsRange.value ?? false,
        }));
        return empty();
      }
      case 'UpdateChecklistCell': {
        const args = record(event, ChecklistCellDataChangesetPBSchema, payload);
        const { rowId, fieldId } = args.cellId!;
        const data = fromBinary(ChecklistCellDataPBSchema, state.cells.get(key(rowId, fieldId)) ?? new Uint8Array());
        let options = data.options.filter(item => !args.deleteTasks.includes(item.id)).map(item => args.updateTasks.find(update => update.id === item.id) ?? item);
        options = [...options, ...args.insertTask.map(task => option(`item${++state.nextId}`, task.name))];
        let selected = data.selectedOptions.filter(item => options.some(entry => entry.id === item.id));
        for (const id of args.completedTasks) selected = selected.some(item => item.id === id) ? selected.filter(item => item.id !== id) : [...selected, options.find(item => item.id === id)!];
        put(rowId, fieldId, bytes(ChecklistCellDataPBSchema, { options, selectedOptions: selected }));
        return empty();
      }
      case 'UpdateRelationCell': {
        const args = record(event, RelationCellChangesetPBSchema, payload);
        const { rowId, fieldId } = args.cellId!;
        const current = fromBinary(RelationCellDataPBSchema, state.cells.get(key(rowId, fieldId)) ?? new Uint8Array()).rowIds;
        put(rowId, fieldId, bytes(RelationCellDataPBSchema, { rowIds: [...current.filter(id => !args.removedRowIds.includes(id)), ...args.insertedRowIds] }));
        return empty();
      }
      case 'DuplicateRow': {
        record(event, DatabaseViewRowIdPBSchema, payload);
        const id = `dup${++state.nextId}`;
        if (!state.hideDuplicate) state.rows.push(id);
        return state.olderCore ? empty() : ok(RowMetaPBSchema, { id });
      }
      case 'MoveRow': record(event, MoveRowPayloadPBSchema, payload); return empty();
      case 'MoveGroupRow': record(event, MoveGroupRowPayloadPBSchema, payload); return empty();
      case 'DeleteRows': { const args = record(event, RepeatedRowIdPBSchema, payload); state.rows = state.rows.filter(id => !args.rowIds.includes(id)); return empty(); }
      case 'CreateField': {
        const args = record(event, CreateFieldPayloadPBSchema, payload);
        const created = fieldOf(`field${++state.nextId}`, args.oneOfFieldName.value ?? '', args.fieldType, { typeOptionData: args.oneOfTypeOptionData.value ?? (args.fieldType === FieldType.Number ? bytes(NumberTypeOptionPBSchema, {}) : new Uint8Array()) });
        state.fields.push(created);
        return ok(FieldPBSchema, created);
      }
      case 'UpdateField': {
        const args = record(event, FieldChangesetPBSchema, payload);
        const field = findField(args.fieldId);
        if (args.oneOfName.case === 'name') field.name = args.oneOfName.value;
        if (args.oneOfIcon.case === 'icon') field.icon = args.oneOfIcon.value;
        return empty();
      }
      case 'UpdateFieldType': { const args = record(event, UpdateFieldTypePayloadPBSchema, payload); findField(args.fieldId).fieldType = args.fieldType; return empty(); }
      case 'DuplicateField': { const args = record(event, DuplicateFieldPayloadPBSchema, payload); state.fields.push({ ...findField(args.fieldId), id: `copy${++state.nextId}`, name: 'Copy' }); return empty(); }
      case 'MoveField': record(event, MoveFieldPayloadPBSchema, payload); return empty();
      case 'DeleteField': { const args = record(event, DeleteFieldPayloadPBSchema, payload); state.fields = state.fields.filter(item => item.id !== args.fieldId); return empty(); }
      case 'UpdateFieldSettings': record(event, FieldSettingsChangesetPBSchema, payload); return empty();
      case 'DeleteSelectOption': record(event, RepeatedSelectOptionPayloadSchema, payload); return empty();
      case 'UpdateDatabaseSetting': {
        const args = record(event, DatabaseSettingChangesetPBSchema, payload);
        if (args.oneOfUpdateSort.case === 'updateSort') {
          const sort = args.oneOfUpdateSort.value;
          const sorts = state.settings.sorts!.items;
          const existing = sorts.find(item => item.id === sort.oneOfSortId.value);
          if (existing) existing.condition = sort.condition;
          else sorts.push(create(DatabaseViewSettingPBSchema, { sorts: { items: [{ id: `sort${++state.nextId}`, fieldId: sort.fieldId, condition: sort.condition }] } }).sorts!.items[0]!);
        }
        return empty();
      }
      case 'DeleteAllSorts': record(event, DatabaseViewIdPBSchema, payload); state.settings.sorts!.items = []; return empty();
      case 'SetGroupByField': record(event, GroupByFieldPayloadPBSchema, payload); return empty();
      case 'UpdateCalculation': record(event, UpdateCalculationChangesetPBSchema, payload); return empty();
      case 'RemoveCalculation': record(event, RemoveCalculationChangesetPBSchema, payload); return empty();
      case 'SetLayoutSetting': record(event, LayoutSettingChangesetPBSchema, payload); return empty();
      case 'ExportCSV': record(event, DatabaseViewIdPBSchema, payload); return ok(DatabaseExportDataPBSchema, { data: state.csv });
      default: throw new Error(`Unexpected event ${event}`);
    }
  };
  const saved: { scope: HyperBotFileScope; name: string; text: string; meta: unknown }[] = [];
  const workspace = {
    createInScope: (scope: HyperBotFileScope, name: string, data: Buffer, _type: string, meta: unknown) => {
      saved.push({ scope, name, text: data.toString('utf8'), meta });
      return { botId: 'scout', name, size: data.length, digest: 'd'.repeat(64), ...(scope.kind === 'project' && { projectId: scope.projectId }) };
    },
  };
  const project = '11111111-2222-4333-8444-555555555555';
  const resolveProject = async (id: string) => id === project ? { id, name: 'Launch' } : null;
  const makeTools = async (userKey?: string) => hyperBotsCoreDatabaseTools({ request, userKey: userKey ?? (await hyperBotsReadIdentity(request))!.key, files: { workspace: workspace as never, resolveProject } });
  return { state, request, makeTools, saved, project, cell: (row: string, field: string) => state.cells.get(key(row, field)) ?? new Uint8Array(), findField };
}

async function setup() {
  const f = fixture();
  const tools = await f.makeTools();
  const tool = (name: string) => tools.find(item => item.name === name)!;
  /** As the runtime does it: parse, bind when proposed, bind again before running, then run with the approved fingerprint. */
  const exec = async (name: string, args: unknown, botId = 'scout') => {
    const found = tool(name), parsed = found.parse(args);
    const approved = found.bind ? await found.bind(parsed, signal, botId) : null;
    if (found.bind) expect((await found.bind(parsed, signal, botId)).fingerprint).toBe(approved!.fingerprint);
    return { binding: approved, result: await found.run(parsed, signal, approved?.fingerprint, { delivery: null, botId }) as Record<string, any> };
  };
  const writes = () => f.state.calls.filter(entry => !['CreateSelectOption'].includes(entry.event));
  const last = (event: string) => f.state.calls.filter(entry => entry.event === event).at(-1)?.payload as any;
  return { ...f, tools, tool, exec, writes, last };
}

const refusal = async (promise: Promise<unknown>, pattern: RegExp, kind?: 'args' | 'refused') => {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(HyperBotsToolError);
  expect((error as HyperBotsToolError).kind).toBe(kind ?? (error as HyperBotsToolError).kind);
  expect((error as HyperBotsToolError).kind).not.toBe('transport');
  expect((error as Error).message).toMatch(pattern);
};

describe('database core tools: catalog', () => {
  it('declares every tool with its access and marks only data-losing writes destructive', async () => {
    const { tools } = await setup();
    // One factory implements both database domains (split so that loading one stays small).
    expect(tools.map(tool => tool.name).sort()).toEqual([...hyperBotsCoreDomainTools('core-database'), ...hyperBotsCoreDomainTools('core-database-views')].sort());
    // Registration in HYPER_BOTS_CORE_FACTORIES is checked for every catalog tool by the core-tool registry test.
    const destructive = Object.entries(HYPER_BOTS_CORE_TOOLS).filter(([, tool]) => (tool.group === 'core-database' || tool.group === 'core-database-views') && tool.destructive).map(([name]) => name).sort();
    expect(destructive).toEqual(['hypertask_db_change_field_type', 'hypertask_db_delete_field', 'hypertask_db_delete_rows', 'hypertask_db_delete_select_options']);
    for (const tool of tools) {
      expect(tool.parameters, tool.name).toMatchObject({ type: 'object', additionalProperties: false });
      expect(tool.bind, tool.name).toBeTypeOf('function');
      expect(tool.description.length, tool.name).toBeLessThan(800);
    }
    // Loaded on demand (HyperBotsCoreLoader): keep the domain's specs bounded.
    expect(JSON.stringify(new HyperBotsTools(tools).specs(tools.map(tool => tool.name))).length).toBeLessThan(40_000);
  });

  it('validates arguments strictly and caps sizes', async () => {
    const { tool } = await setup();
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ rowId: 'r1', fieldId: `f${i}`, value: 'x' }));
    const bad: [string, unknown][] = [
      ['hypertask_db_get_schema', { viewId: 'grid', extra: 1 }], ['hypertask_db_list_rows', { viewId: 'grid', limit: 51 }],
      ['hypertask_db_update_cells', { viewId: 'grid', updates: many(51) }], ['hypertask_db_update_cells', { viewId: 'grid', updates: [{ rowId: 'r1', fieldId: 'title', value: 'x'.repeat(10_001) }] }],
      ['hypertask_db_update_cells', { viewId: 'grid', updates: [] }], ['hypertask_db_delete_rows', { viewId: 'grid', rowIds: Array.from({ length: 51 }, (_, i) => `r${i}`) }],
      ['hypertask_db_create_rows', { viewId: 'grid', rows: Array.from({ length: 21 }, () => ({})) }], ['hypertask_db_create_rows', { viewId: 'grid', rows: [{}], position: 'end', afterRowId: 'r1' }],
      ['hypertask_db_create_field', { viewId: 'grid', name: 'AI', type: 'summary' }], ['hypertask_db_create_field', { viewId: 'grid', name: 'Two\nlines', type: 'text' }],
      ['hypertask_db_update_field', { viewId: 'grid', fieldId: 'est' }], ['hypertask_db_move_row', { viewId: 'grid', rowId: 'r1' }],
      ['hypertask_db_update_filters', { viewId: 'grid', changes: [{ action: 'add', fieldId: 'title', condition: 'Sounds Like!' }] }],
      ['hypertask_db_set_layout', { viewId: 'board' }], ['hypertask_db_set_field_settings', { viewId: 'grid', fields: [{ fieldId: 'est', width: 5000 }] }],
      ['hypertask_db_export_csv', { viewId: 'grid', destination: 'project' }], ['hypertask_db_export_csv', { viewId: 'grid', destination: 'bot', fileName: 'x.exe' }],
      ['hypertask_db_update_cells', { viewId: 'grid', updates: [{ rowId: 'a b', fieldId: 'title', value: 'x' }] }],
    ];
    for (const [name, args] of bad) expect(() => tool(name).parse(args), `${name} ${JSON.stringify(args)}`).toThrow(HyperBotsToolError);
  });
});

describe('database core tools: reads', () => {
  it('reads the structure: fields, formats, visibility, filters, sorts, calculations; boards add columns and settings', async () => {
    const t = await setup();
    const { result, binding } = await t.exec('hypertask_db_get_schema', { viewId: 'grid' });
    expect(binding?.destination).toBe('HyperTask workspace ⁨Acme team⁩ · ID workspace');
    expect(result).toMatchObject({ viewId: 'grid', layout: 'grid', path: 'Team / Tasks', databaseId: 'db1', rowCount: 3 });
    expect(result.fields).toEqual(expect.arrayContaining([
      { id: 'title', name: 'Name', type: 'text', primary: true },
      expect.objectContaining({ id: 'status', type: 'single_select', options: [{ id: 'todo', name: 'To Do', color: 'purple' }, { id: 'done', name: 'Done', color: 'green' }] }),
      expect.objectContaining({ id: 'est', type: 'number', numberFormat: 'Num', visibility: 'hidden', width: 120 }),
      expect.objectContaining({ id: 'owner', type: 'people' }), expect.objectContaining({ id: 'rel', type: 'relation', relatedDatabaseId: 'db2' }),
    ]));
    expect(result.filters).toEqual([{ id: 'f1', fieldId: 'title', field: 'Name', condition: 'contains', value: 'a' }, { id: 'g1', type: 'and', children: [] }]);
    expect(result.calculations).toEqual([{ id: 'calc1', fieldId: 'est', field: 'Estimate', type: 'sum', value: '8' }]);
    const board = (await t.exec('hypertask_db_get_schema', { viewId: 'board' })).result;
    expect(board).toMatchObject({ layout: 'board', groupBy: { fieldId: 'status', field: 'Status' }, layoutSettings: { board: { hideUngroupedColumn: false, collapseHiddenGroups: true } } });
    expect(board.groups).toEqual([{ id: 'status', name: 'No Status', rows: 0, default: true }, { id: 'todo', name: 'To Do', rows: 1 }, { id: 'done', name: 'Done', rows: 1 }]);
    expect((await t.exec('hypertask_db_get_schema', { viewId: 'cal' })).result.layoutSettings).toEqual({ calendar: { dateFieldId: 'due', layout: 'month', firstDayOfWeek: 1, showWeekends: true, showWeekNumbers: false } });
    expect((await t.exec('hypertask_db_get_schema', { viewId: 'gantt' })).result.layout).toBe('gantt');
    await refusal(t.exec('hypertask_db_get_schema', { viewId: 'doc' }), /not a database view/);
    await refusal(t.exec('hypertask_db_get_schema', { viewId: 'missing' }), /No page/);
    expect(t.state.calls).toEqual([]);
  });

  it('lists rows with readable values for every field type, paged, filtered by title and by fields', async () => {
    const t = await setup();
    const { result } = await t.exec('hypertask_db_list_rows', { viewId: 'grid' });
    expect(result).toMatchObject({ total: 3, offset: 0 });
    expect(result.rows[0]).toEqual({ id: 'r1', cells: {
      title: 'Alpha', status: 'To Do', tags: ['Red'], est: '5', due: { start: '2026-03-01', end: '2026-03-03', includeTime: false }, check: true, link: 'https://example.com',
      steps: '1/2 done', owner: [{ name: 'Dana', email: 'dana@example.com' }], rel: ['c1'], created: '2026-01-01T10:00:00.000Z', dur: '01:30',
    } });
    expect(result.rows[1]).toEqual({ id: 'r2', cells: { title: 'Beta' } });
    expect((await t.exec('hypertask_db_list_rows', { viewId: 'grid', limit: 1, offset: 1 })).result).toMatchObject({ nextOffset: 2, rows: [{ id: 'r2' }] });
    expect((await t.exec('hypertask_db_list_rows', { viewId: 'grid', query: 'GAM', fieldIds: ['title'] })).result).toMatchObject({ total: 1, fields: [{ id: 'title' }], rows: [{ id: 'r3', cells: { title: 'Gamma' } }] });
    await refusal(t.exec('hypertask_db_list_rows', { viewId: 'grid', fieldIds: ['nope'] }), /No field/);
  });

  it('keeps a large page under the tool result limit', async () => {
    const t = await setup();
    for (let i = 0; i < 50; i++) { t.state.rows.push(`big${i}`); t.state.cells.set(`big${i}:title`, new TextEncoder().encode('x'.repeat(2000))); }
    const { result } = await t.exec('hypertask_db_list_rows', { viewId: 'grid', limit: 50 });
    expect(JSON.stringify(result).length).toBeLessThan(20_000);
    expect(result.truncated).toBeDefined();
    expect(result.nextOffset).toBe(result.rows.length);
  });

  it('reads one row with IDs, checklist states and related row names, including rows hidden by filters', async () => {
    const t = await setup();
    const { result } = await t.exec('hypertask_db_get_row', { viewId: 'grid', rowId: 'r1' });
    expect(result).toMatchObject({ id: 'r1', title: 'Alpha', icon: '🚀', hasNotes: true });
    const value = (id: string) => (result.cells as { fieldId: string; value: unknown }[]).find(entry => entry.fieldId === id)!.value;
    expect(value('steps')).toEqual([{ id: 's1', name: 'Plan', done: true }, { id: 's2', name: 'Ship', done: false }]);
    expect(value('status')).toEqual([{ id: 'todo', name: 'To Do' }]);
    expect(value('rel')).toEqual([{ id: 'c1', name: 'Acme' }]);
    expect((await t.exec('hypertask_db_get_row', { viewId: 'grid', rowId: 'r4' })).result.title).toBe('Hidden');
    await refusal(t.exec('hypertask_db_get_row', { viewId: 'grid', rowId: 'zz' }), /No row/);
  });
});

describe('database core tools: rows and cells', () => {
  it('creates rows with a title and values, creating missing select options, at the end or after a row', async () => {
    const t = await setup();
    const { binding, result } = await t.exec('hypertask_db_create_rows', { viewId: 'grid', rows: [
      { title: 'Delta', values: { status: 'Done', tags: ['Red', 'Urgent'], est: 3 } }, { title: 'Epsilon' },
    ] });
    expect(binding?.card).toEqual(expect.arrayContaining([expect.objectContaining({ label: 'New rows (2)' }), expect.objectContaining({ label: 'New select options', value: expect.stringContaining('Urgent') })]));
    expect(result.created).toEqual([{ rowId: 'new1', title: 'Delta' }, { rowId: 'new3', title: 'Epsilon' }]);
    const creates = t.state.calls.filter(entry => entry.event === 'CreateRow').map(entry => entry.payload as any);
    expect(creates[0]).toMatchObject({ viewId: 'grid', data: { title: 'Delta' }, rowPosition: { position: OrderObjectPositionTypePB.End } });
    expect(fromBinary(SelectOptionCellDataPBSchema, t.cell('new1', 'tags')).selectOptions.map(item => item.name)).toEqual(['Red', 'Urgent']);
    expect(fromBinary(SelectOptionCellDataPBSchema, t.cell('new1', 'status')).selectOptions.map(item => item.name)).toEqual(['Done']);
    expect(new TextDecoder().decode(t.cell('new1', 'est'))).toBe('3');
    await t.exec('hypertask_db_create_rows', { viewId: 'grid', afterRowId: 'r1', rows: [{ title: 'A' }, { title: 'B' }] });
    const after = t.state.calls.filter(entry => entry.event === 'CreateRow').slice(-2).map(entry => (entry.payload as any).rowPosition);
    expect(after[0]).toMatchObject({ position: OrderObjectPositionTypePB.After, oneOfObjectId: { value: 'r1' } });
    expect(after[1]).toMatchObject({ position: OrderObjectPositionTypePB.After, oneOfObjectId: { value: 'new4' } });
    await t.exec('hypertask_db_create_rows', { viewId: 'board', rows: [{ title: 'Card', groupId: 'done' }] });
    expect(t.last('CreateRow')).toMatchObject({ oneOfGroupId: { value: 'done' } });
    await refusal(t.exec('hypertask_db_create_rows', { viewId: 'board', rows: [{ title: 'Card', groupId: 'nope' }] }), /board column/);
    await refusal(t.exec('hypertask_db_create_rows', { viewId: 'grid', rows: [{ title: 'x', values: { title: 'y' } }] }), /title/, 'args');
    await refusal(t.exec('hypertask_db_create_rows', { viewId: 'locked', rows: [{ title: 'x' }] }), /locked/);
  });

  it('updates cells of every editable type with the renderer’s events', async () => {
    const t = await setup();
    const { binding, result } = await t.exec('hypertask_db_update_cells', { viewId: 'grid', updates: [
      { rowId: 'r2', fieldId: 'title', value: 'Beta 2' },
      { rowId: 'r2', fieldId: 'est', value: 12.5 },
      { rowId: 'r2', fieldId: 'check', value: true },
      { rowId: 'r2', fieldId: 'link', value: 'https://hypertask.dev' },
      { rowId: 'r2', fieldId: 'status', value: 'done' },
      { rowId: 'r2', fieldId: 'tags', value: ['New tag'] },
      { rowId: 'r2', fieldId: 'due', value: { start: '2026-05-01T09:00Z', end: '2026-05-01T10:30Z' } },
      { rowId: 'r2', fieldId: 'owner', value: [{ name: 'Lee', email: 'lee@example.com' }] },
      { rowId: 'r2', fieldId: 'rel', value: ['c2'] },
      { rowId: 'r2', fieldId: 'dur', value: '02:15' },
      { rowId: 'r1', fieldId: 'steps', value: { add: [{ name: 'Test', done: true }], check: ['s2'], uncheck: ['s1'] } },
      { rowId: 'r1', fieldId: 'rel', value: null },
    ] });
    expect(result).toMatchObject({ viewId: 'grid', updated: 12, createdOptions: [expect.objectContaining({ fieldId: 'tags', name: 'New tag' })] });
    const changes = binding?.card?.find(item => item.label === 'Changes')?.value ?? '';
    expect(changes).toContain('Beta');
    expect(changes).toContain('Globex');
    expect(binding?.card).toContainEqual(expect.objectContaining({ label: 'New select options', value: expect.stringContaining('New tag') }));
    const text = (row: string, field: string) => new TextDecoder().decode(t.cell(row, field));
    expect(text('r2', 'title')).toBe('Beta 2');
    expect(text('r2', 'est')).toBe('12.5');
    expect(fromBinary(CheckboxCellDataPBSchema, t.cell('r2', 'check')).isChecked).toBe(true);
    expect(fromBinary(URLCellDataPBSchema, t.cell('r2', 'link')).content).toBe('https://hypertask.dev');
    expect(fromBinary(SelectOptionCellDataPBSchema, t.cell('r2', 'status')).selectOptions.map(item => item.id)).toEqual(['done']);
    expect(fromBinary(SelectOptionCellDataPBSchema, t.cell('r2', 'tags')).selectOptions.map(item => item.name)).toEqual(['New tag']);
    expect(fromBinary(MultiSelectTypeOptionPBSchema, t.findField('tags').typeOptionData).options.map(item => item.name)).toEqual(['Red', 'New tag']);
    const date = fromBinary(DateCellDataPBSchema, t.cell('r2', 'due'));
    expect(date).toMatchObject({ isRange: true, includeTime: true, oneOfTimestamp: { value: day('2026-05-01T09:00Z') }, oneOfEndTimestamp: { value: day('2026-05-01T10:30Z') } });
    expect(text('r2', 'owner')).toBe(hyperSerializeMention({ name: 'Lee', email: 'lee@example.com' }));
    expect(fromBinary(RelationCellDataPBSchema, t.cell('r2', 'rel')).rowIds).toEqual(['c2']);
    expect(fromBinary(RelationCellDataPBSchema, t.cell('r1', 'rel')).rowIds).toEqual([]);
    expect(fromBinary(TimeCellDataPBSchema, t.cell('r2', 'dur')).time).toBe(8100n);
    const steps = fromBinary(ChecklistCellDataPBSchema, t.cell('r1', 'steps'));
    expect(steps.options.map(item => item.name)).toEqual(['Plan', 'Ship', 'Test']);
    expect(steps.selectedOptions.map(item => item.name).sort()).toEqual(['Ship', 'Test']);
    // A date alone is an all-day local date; null clears.
    await t.exec('hypertask_db_update_cells', { viewId: 'grid', updates: [{ rowId: 'r3', fieldId: 'due', value: '2026-06-01' }] });
    expect(t.last('UpdateDateCell')).toMatchObject({ oneOfTimestamp: { value: day('2026-06-01T00:00:00Z') }, oneOfIncludeTime: { value: false }, oneOfIsRange: { value: false } });
    await t.exec('hypertask_db_update_cells', { viewId: 'grid', updates: [{ rowId: 'r3', fieldId: 'due', value: null }] });
    expect(t.last('UpdateDateCell')).toMatchObject({ oneOfClearFlag: { value: true } });
  });

  it('refuses values that do not fit the field, read-only fields, unknown rows and repeated cells before writing', async () => {
    const t = await setup();
    const cases: [unknown, RegExp][] = [
      [{ rowId: 'r1', fieldId: 'est', value: 'many' }, /number/], [{ rowId: 'r1', fieldId: 'check', value: 'yes' }, /true or false/],
      [{ rowId: 'r1', fieldId: 'status', value: ['a', 'b'] }, /one option/], [{ rowId: 'r1', fieldId: 'created', value: '2026-01-01' }, /set by HyperTask/],
      [{ rowId: 'r1', fieldId: 'due', value: { start: '2026-05-02', end: '2026-05-01' } }, /end must be/], [{ rowId: 'r1', fieldId: 'rel', value: ['c9'] }, /no row c9/],
      [{ rowId: 'r1', fieldId: 'steps', value: { check: ['nope'] } }, /No checklist item/], [{ rowId: 'zz', fieldId: 'title', value: 'x' }, /No row/],
      [{ rowId: 'r1', fieldId: 'dur', value: '25h' }, /HH:MM/],
    ];
    for (const [entry, pattern] of cases) await refusal(t.exec('hypertask_db_update_cells', { viewId: 'grid', updates: [entry] }), pattern);
    await refusal(t.exec('hypertask_db_update_cells', { viewId: 'grid', updates: [{ rowId: 'r1', fieldId: 'title', value: 'a' }, { rowId: 'r1', fieldId: 'title', value: 'b' }] }), /once/);
    expect(t.state.calls).toEqual([]);
  });

  it('runs a write only where its approval was bound', async () => {
    const t = await setup();
    const cells = t.tool('hypertask_db_update_cells'), args = cells.parse({ viewId: 'grid', updates: [{ rowId: 'r1', fieldId: 'est', value: 1 }] });
    const approved = await cells.bind!(args, signal);
    // The field changes type after approval: refused, nothing written.
    t.findField('est').fieldType = FieldType.RichText;
    await refusal(cells.run(args, signal, approved.fingerprint), /changed since approval/);
    t.findField('est').fieldType = FieldType.Number;
    const removal = t.tool('hypertask_db_delete_rows'), rows = removal.parse({ viewId: 'grid', rowIds: ['r2'] });
    const approvedDelete = await removal.bind!(rows, signal);
    t.state.cells.set('r2:title', new TextEncoder().encode('Renamed'));
    await refusal(removal.run(rows, signal, approvedDelete.fingerprint), /changed since approval/);
    expect(t.state.calls).toEqual([]);
    // Another account: refused before anything is read.
    const other = (await t.makeTools('someone-else')).find(tool => tool.name === 'hypertask_db_update_cells')!;
    await refusal(other.bind!(args, signal), /account changed/);
  });

  it('duplicates, moves and deletes rows', async () => {
    const t = await setup();
    expect((await t.exec('hypertask_db_duplicate_row', { viewId: 'grid', rowId: 'r1' })).result).toEqual({ viewId: 'grid', duplicated: 'r1', rowId: 'dup1' });
    // The core names the copy, even one the view's filters hide.
    t.state.hideDuplicate = true;
    expect((await t.exec('hypertask_db_duplicate_row', { viewId: 'grid', rowId: 'r1' })).result).toEqual({ viewId: 'grid', duplicated: 'r1', rowId: 'dup2' });
    // An older core answers with nothing: the copy is the new row of the view, or none when the view hides it.
    t.state.olderCore = true;
    expect((await t.exec('hypertask_db_duplicate_row', { viewId: 'grid', rowId: 'r1' })).result).toMatchObject({ viewId: 'grid', duplicated: 'r1', rowId: null, note: expect.stringMatching(/filters/) });
    t.state.hideDuplicate = false;
    expect((await t.exec('hypertask_db_duplicate_row', { viewId: 'grid', rowId: 'r1' })).result).toEqual({ viewId: 'grid', duplicated: 'r1', rowId: 'dup4' });
    await t.exec('hypertask_db_move_row', { viewId: 'grid', rowId: 'r3', toRowId: 'r1' });
    expect(t.last('MoveRow')).toMatchObject({ viewId: 'grid', fromRowId: 'r3', toRowId: 'r1' });
    const card = (await t.exec('hypertask_db_move_row', { viewId: 'board', rowId: 'r1', toGroupId: 'done', toRowId: 'r2' })).binding?.card;
    expect(card).toContainEqual({ label: 'To column', value: '⁨Done⁩' });
    expect(t.last('MoveGroupRow')).toMatchObject({ fromRowId: 'r1', fromGroupId: 'todo', toGroupId: 'done', oneOfToRowId: { value: 'r2' } });
    await refusal(t.exec('hypertask_db_move_row', { viewId: 'grid', rowId: 'r1', toGroupId: 'done' }), /board views only/);
    t.state.settings.sorts!.items.push(create(DatabaseViewSettingPBSchema, { sorts: { items: [{ id: 's', fieldId: 'title' }] } }).sorts!.items[0]!);
    await refusal(t.exec('hypertask_db_move_row', { viewId: 'grid', rowId: 'r3', toRowId: 'r1' }), /sorts/);
    const { binding, result } = await t.exec('hypertask_db_delete_rows', { viewId: 'grid', rowIds: ['r2', 'r3'] });
    expect(binding?.card).toContainEqual(expect.objectContaining({ label: 'Delete 2 rows', tone: 'warning', value: '⁨Beta⁩ · ID r2\n⁨Gamma⁩ · ID r3' }));
    expect(result).toEqual({ viewId: 'grid', deleted: ['r2', 'r3'] });
    expect(t.last('DeleteRows')).toMatchObject({ viewId: 'grid', rowIds: ['r2', 'r3'] });
  });
});

describe('database core tools: fields and options', () => {
  it('creates fields of each kind with options, formats, people icon, relation target and position', async () => {
    const t = await setup();
    const select = await t.exec('hypertask_db_create_field', { viewId: 'grid', name: 'Priority', type: 'single_select', options: [{ name: 'High', color: 'pink' }, { name: 'Low' }], afterFieldId: 'status' });
    expect(select.binding?.card).toContainEqual({ label: 'Options', value: '⁨High⁩ (pink), ⁨Low⁩', long: true });
    expect(t.last('CreateField')).toMatchObject({ fieldType: FieldType.SingleSelect, oneOfFieldName: { value: 'Priority' }, fieldPosition: { position: OrderObjectPositionTypePB.After, oneOfObjectId: { value: 'status' } } });
    expect(fromBinary(SingleSelectTypeOptionPBSchema, t.findField(select.result.fieldId).typeOptionData).options.map(item => [item.name, item.color])).toEqual([['High', SelectOptionColorPB.Pink], ['Low', SelectOptionColorPB.Blue]]);
    const people = await t.exec('hypertask_db_create_field', { viewId: 'grid', name: 'Reviewers', type: 'people' });
    expect(t.findField(people.result.fieldId)).toMatchObject({ fieldType: FieldType.RichText, icon: HyperPeopleFieldIcon });
    const money = await t.exec('hypertask_db_create_field', { viewId: 'grid', name: 'Cost', type: 'number', numberFormat: 'USD' });
    expect(fromBinary(NumberTypeOptionPBSchema, t.findField(money.result.fieldId).typeOptionData).format).toBe(NumberFormatPB.USD);
    const relation = await t.exec('hypertask_db_create_field', { viewId: 'grid', name: 'Client', type: 'relation', relatedViewId: 'other' });
    expect(relation.binding?.card).toContainEqual(expect.objectContaining({ label: 'Linked to', value: expect.stringContaining('Clients') }));
    expect(fromBinary(RelationTypeOptionPBSchema, t.findField(relation.result.fieldId).typeOptionData).databaseId).toBe('db2');
    await refusal(t.exec('hypertask_db_create_field', { viewId: 'grid', name: 'X', type: 'text', options: [{ name: 'a' }] }), /options apply/);
    await refusal(t.exec('hypertask_db_create_field', { viewId: 'grid', name: 'X', type: 'relation' }), /relatedViewId/);
    await refusal(t.exec('hypertask_db_create_field', { viewId: 'grid', name: 'X', type: 'text', numberFormat: 'USD' }), /numberFormat/);
  });

  it('renames fields, changes formats and types, duplicates, reorders and deletes them', async () => {
    const t = await setup();
    await t.exec('hypertask_db_update_field', { viewId: 'grid', fieldId: 'due', name: 'Deadline', dateFormat: 'iso', timeFormat: '12h' });
    expect(t.findField('due').name).toBe('Deadline');
    expect(fromBinary(DateTypeOptionPBSchema, t.findField('due').typeOptionData)).toMatchObject({ dateFormat: DateFormatPB.ISO, timezoneId: 'UTC' });
    const change = await t.exec('hypertask_db_change_field_type', { viewId: 'grid', fieldId: 'link', type: 'text' });
    expect(change.binding?.card).toContainEqual(expect.objectContaining({ label: 'Data', tone: 'warning' }));
    expect(t.last('UpdateFieldType')).toMatchObject({ fieldId: 'link', fieldType: FieldType.RichText });
    await t.exec('hypertask_db_change_field_type', { viewId: 'grid', fieldId: 'link', type: 'people' });
    expect(t.findField('link').icon).toBe(HyperPeopleFieldIcon);
    expect(t.state.calls.filter(entry => entry.event === 'UpdateFieldType')).toHaveLength(1);
    await t.exec('hypertask_db_change_field_type', { viewId: 'grid', fieldId: 'owner', type: 'number' });
    expect(t.findField('owner')).toMatchObject({ fieldType: FieldType.Number, icon: '' });
    await refusal(t.exec('hypertask_db_change_field_type', { viewId: 'grid', fieldId: 'title', type: 'number' }), /title field/);
    await refusal(t.exec('hypertask_db_change_field_type', { viewId: 'grid', fieldId: 'est', type: 'relation' }), /relation field/);
    expect((await t.exec('hypertask_db_duplicate_field', { viewId: 'grid', fieldId: 'status' })).result).toMatchObject({ duplicated: 'status', fieldId: expect.stringMatching(/^copy/) });
    await t.exec('hypertask_db_move_field', { viewId: 'grid', fieldId: 'dur', toFieldId: 'status' });
    expect(t.last('MoveField')).toMatchObject({ fromFieldId: 'dur', toFieldId: 'status' });
    const removal = await t.exec('hypertask_db_delete_field', { viewId: 'grid', fieldId: 'tags' });
    expect(removal.binding?.card).toContainEqual(expect.objectContaining({ label: 'Permanent', tone: 'warning' }));
    expect(t.last('DeleteField')).toMatchObject({ fieldId: 'tags' });
    await refusal(t.exec('hypertask_db_delete_field', { viewId: 'grid', fieldId: 'title' }), /title field/);
  });

  it('shows, hides and resizes fields; never hides the title', async () => {
    const t = await setup();
    await t.exec('hypertask_db_set_field_settings', { viewId: 'grid', fields: [{ fieldId: 'est', visibility: 'shown', width: 200 }, { fieldId: 'link', visibility: 'hidden', wrap: true }] });
    const calls = t.state.calls.filter(entry => entry.event === 'UpdateFieldSettings').map(entry => entry.payload);
    expect(calls[0]).toMatchObject({ fieldId: 'est', oneOfVisibility: { value: FieldVisibility.AlwaysShown }, oneOfWidth: { value: 200 } });
    expect(calls[1]).toMatchObject({ fieldId: 'link', oneOfVisibility: { value: FieldVisibility.AlwaysHidden }, oneOfWrapCellContent: { value: true } });
    await refusal(t.exec('hypertask_db_set_field_settings', { viewId: 'grid', fields: [{ fieldId: 'title', visibility: 'hidden' }] }), /cannot be hidden/);
  });

  it('adds, renames, recolors and deletes select options', async () => {
    const t = await setup();
    const { result } = await t.exec('hypertask_db_update_select_options', { viewId: 'grid', fieldId: 'status', add: [{ name: 'Blocked', color: 'orange' }], update: [{ id: 'todo', name: 'Backlog', color: 'yellow' }] });
    expect(result.options).toEqual([{ id: 'todo', name: 'Backlog', color: 'yellow' }, { id: 'done', name: 'Done', color: 'green' }, expect.objectContaining({ name: 'Blocked', color: 'orange' })]);
    expect(fromBinary(SingleSelectTypeOptionPBSchema, t.findField('status').typeOptionData).options).toHaveLength(3);
    await refusal(t.exec('hypertask_db_update_select_options', { viewId: 'grid', fieldId: 'status', add: [{ name: 'done' }] }), /already exists/);
    await refusal(t.exec('hypertask_db_update_select_options', { viewId: 'grid', fieldId: 'est', add: [{ name: 'x' }] }), /not a single_select/);
    const removal = await t.exec('hypertask_db_delete_select_options', { viewId: 'grid', fieldId: 'status', optionIds: ['done'] });
    expect(removal.binding?.card).toContainEqual(expect.objectContaining({ label: 'Delete options', value: '⁨Done⁩', tone: 'warning' }));
    // Schema only: the core's DeleteSelectOption edits a row's cell and fails without one, after changing the field.
    expect(t.state.calls.some(entry => entry.event === 'DeleteSelectOption')).toBe(false);
    expect(removal.result).toMatchObject({ deleted: [{ id: 'done', name: 'Done' }] });
    expect(fromBinary(SingleSelectTypeOptionPBSchema, t.findField('status').typeOptionData).options.map(item => item.name)).toEqual(['Backlog', 'Blocked']);
    await refusal(t.exec('hypertask_db_delete_select_options', { viewId: 'grid', fieldId: 'status', optionIds: ['nope'] }), /No option/);
    expect(() => t.tool('hypertask_db_delete_select_options').parse({ viewId: 'grid', fieldId: 'status', optionIds: ['todo', 'todo'] })).toThrow(/once/);
    expect(() => t.tool('hypertask_db_update_select_options').parse({ viewId: 'grid', fieldId: 'status', update: [{ id: 'todo', name: 'A' }, { id: 'todo', name: 'B' }] })).toThrow(/once/);
  });
});

describe('database core tools: view settings and export', () => {
  it('adds, changes and removes filters and switches a group between all and any', async () => {
    const t = await setup();
    const { binding } = await t.exec('hypertask_db_update_filters', { viewId: 'grid', changes: [
      { action: 'add', fieldId: 'status', condition: 'is', value: ['Done'], parentFilterId: 'g1' },
      { action: 'add', fieldId: 'due', condition: 'starts_between', value: { start: '2026-01-01', end: '2026-01-31' } },
      { action: 'update', filterId: 'f1', condition: 'is_empty' },
      { action: 'set_group_type', filterId: 'g1', type: 'or' },
      { action: 'remove', filterId: 'f1' },
    ] });
    expect(binding?.card?.find(item => item.label === 'Filters')?.value).toContain('Status is Done');
    const calls = t.state.calls.filter(entry => entry.event === 'UpdateDatabaseSetting').map(entry => entry.payload as any);
    expect(calls).toHaveLength(5);
    expect(calls[0].oneOfInsertFilter.value).toMatchObject({ oneOfParentFilterId: { value: 'g1' }, data: { fieldId: 'status', fieldType: FieldType.SingleSelect } });
    expect(fromBinary(SelectOptionFilterPBSchema, calls[0].oneOfInsertFilter.value.data.data)).toMatchObject({ condition: SelectOptionFilterConditionPB.OptionIs, optionIds: ['done'] });
    expect(calls[1].oneOfInsertFilter.value.data.fieldType).toBe(FieldType.DateTime);
    expect(fromBinary(TextFilterPBSchema, calls[2].oneOfUpdateFilterData.value.data.data).condition).toBe(TextFilterConditionPB.TextIsEmpty);
    expect(calls[3].oneOfUpdateFilterType.value).toMatchObject({ filterId: 'g1', filterType: FilterType.Or });
    expect(calls[4].oneOfDeleteFilter.value).toMatchObject({ filterId: 'f1' });
    await refusal(t.exec('hypertask_db_update_filters', { viewId: 'grid', changes: [{ action: 'add', fieldId: 'status', condition: 'is', value: ['Nope'] }] }), /no option/);
    await refusal(t.exec('hypertask_db_update_filters', { viewId: 'grid', changes: [{ action: 'add', fieldId: 'check', condition: 'contains', value: 'x' }] }), /conditions/);
    await refusal(t.exec('hypertask_db_update_filters', { viewId: 'grid', changes: [{ action: 'add', fieldId: 'title', condition: 'sounds_like', value: 'x' }] }), /is, is_not, contains/);
    await refusal(t.exec('hypertask_db_update_filters', { viewId: 'grid', changes: [{ action: 'remove', filterId: 'zz' }] }), /No filter/);
  });

  it('sets, changes, reorders, removes and clears sorts', async () => {
    const t = await setup();
    expect((await t.exec('hypertask_db_update_sorts', { viewId: 'grid', changes: [{ action: 'set', fieldId: 'est', direction: 'desc' }] })).result.sorts)
      .toEqual([{ id: 'sort1', fieldId: 'est', direction: 'desc' }]);
    await t.exec('hypertask_db_update_sorts', { viewId: 'grid', changes: [{ action: 'set', fieldId: 'est', direction: 'asc' }, { action: 'set', fieldId: 'title', direction: 'asc' }] });
    expect(t.state.settings.sorts!.items.map(sort => [sort.id, sort.condition])).toEqual([['sort1', SortConditionPB.Ascending], ['sort2', SortConditionPB.Ascending]]);
    await t.exec('hypertask_db_update_sorts', { viewId: 'grid', changes: [{ action: 'reorder', sortId: 'sort2', toSortId: 'sort1' }, { action: 'remove', sortId: 'sort1' }] });
    const calls = t.state.calls.filter(entry => entry.event === 'UpdateDatabaseSetting').slice(-2).map(entry => entry.payload as any);
    expect(calls[0].oneOfReorderSort.value).toMatchObject({ fromSortId: 'sort2', toSortId: 'sort1' });
    expect(calls[1].oneOfDeleteSort.value).toMatchObject({ sortId: 'sort1' });
    await t.exec('hypertask_db_update_sorts', { viewId: 'grid', changes: [{ action: 'clear' }] });
    expect(t.last('DeleteAllSorts')).toMatchObject({ value: 'grid' });
    await refusal(t.exec('hypertask_db_update_sorts', { viewId: 'grid', changes: [{ action: 'remove', sortId: 'zz' }] }), /No sort/);
  });

  it('groups boards by a select or checkbox field, sets calculations and board/calendar settings', async () => {
    const t = await setup();
    await t.exec('hypertask_db_set_group_by', { viewId: 'board', fieldId: 'check' });
    expect(t.last('SetGroupByField')).toMatchObject({ viewId: 'board', fieldId: 'check' });
    await refusal(t.exec('hypertask_db_set_group_by', { viewId: 'grid', fieldId: 'status' }), /board views/);
    await refusal(t.exec('hypertask_db_set_group_by', { viewId: 'board', fieldId: 'est' }), /single_select or checkbox/);
    await t.exec('hypertask_db_set_calculation', { viewId: 'grid', fieldId: 'est', type: 'average' });
    expect(t.last('UpdateCalculation')).toMatchObject({ fieldId: 'est', calculationType: CalculationType.Average, oneOfCalculationId: { value: 'calc1' } });
    await t.exec('hypertask_db_set_calculation', { viewId: 'grid', fieldId: 'title', type: 'count' });
    expect(t.last('UpdateCalculation')).toMatchObject({ fieldId: 'title', calculationType: CalculationType.Count, oneOfCalculationId: { case: undefined } });
    await t.exec('hypertask_db_set_calculation', { viewId: 'grid', fieldId: 'est', type: null });
    expect(t.last('RemoveCalculation')).toMatchObject({ fieldId: 'est', calculationId: 'calc1' });
    await refusal(t.exec('hypertask_db_set_calculation', { viewId: 'grid', fieldId: 'title', type: 'sum' }), /number fields/);
    expect((await t.exec('hypertask_db_set_layout', { viewId: 'board', board: { hideUngroupedColumn: true } })).result.board).toEqual({ hideUngroupedColumn: true, collapseHiddenGroups: true });
    expect(t.last('SetLayoutSetting')).toMatchObject({ layoutType: DatabaseLayoutPB.Board, oneOfBoard: { value: { hideUngroupedColumn: true, collapseHiddenGroups: true } } });
    await t.exec('hypertask_db_set_layout', { viewId: 'cal', calendar: { layout: 'week', showWeekends: false } });
    expect(t.last('SetLayoutSetting')).toMatchObject({ layoutType: DatabaseLayoutPB.Calendar, oneOfCalendar: { value: { fieldId: 'due', layoutTy: CalendarLayoutPB.WeekLayout, firstDayOfWeek: 1, showWeekends: false } } });
    await refusal(t.exec('hypertask_db_set_layout', { viewId: 'cal', calendar: { dateFieldId: 'title' } }), /date field/);
    await refusal(t.exec('hypertask_db_set_layout', { viewId: 'grid', board: { hideUngroupedColumn: true } }), /board views/);
  });

  it('exports the rows the view shows as CSV into the bot folder or a project folder, neutralizing formulas', async () => {
    const t = await setup();
    t.state.cells.set('r2:title', utf8('=HYPERLINK("x")'));
    const { binding, result } = await t.exec('hypertask_db_export_csv', { viewId: 'grid', destination: 'bot' });
    expect(binding?.projectWrite).toBeUndefined();
    expect(binding).toMatchObject({ destination: 'Bot folder', card: expect.arrayContaining([{ label: 'Save as', value: 'files/Tasks.csv' }]) });
    // The card names the scope: the view's filtered rows, in its order, every field.
    expect(binding?.card).toContainEqual(expect.objectContaining({ label: 'Rows', value: expect.stringContaining('Name contains a') }));
    expect(binding?.card).toContainEqual(expect.objectContaining({ label: 'Columns', value: 'All 12 fields of the database, hidden ones included' }));
    expect(result).toMatchObject({ file: { name: 'Tasks.csv', folder: 'Bot folder' }, rows: 3, fields: 12 });
    expect(t.saved[0]).toMatchObject({ scope: { kind: 'bot', botId: 'scout' }, name: 'Tasks.csv' });
    const lines = t.saved[0]!.text.trim().split('\r\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe('Name,Status,Tags,Estimate,Due,Approved,Link,Steps,Owner,Related,Created,Duration');
    expect(lines[1]).toBe('Alpha,To Do,Red,5,2026-03-01 – 2026-03-03,Yes,https://example.com,"[x] Plan; [ ] Ship",Lead Dana,Acme,2026-01-01T10:00:00.000Z,01:30');
    expect(lines[2]).toContain(`'=HYPERLINK`);
    // r4 is hidden by the view's filters (GetDatabase leaves it out): not exported. No core ExportCSV (it is unfiltered).
    expect(t.saved[0]!.text).not.toContain('Hidden');
    expect(t.state.calls.some(entry => entry.event === 'ExportCSV')).toBe(false);
    const project = await t.exec('hypertask_db_export_csv', { viewId: 'grid', destination: 'project', projectId: t.project, fileName: 'tasks-export.csv' });
    expect(project.binding?.projectWrite).toBe(true);
    expect(project.result.file).toMatchObject({ name: 'tasks-export.csv', folder: 'Project folder · Launch', projectId: t.project });
    await refusal(t.exec('hypertask_db_export_csv', { viewId: 'grid', destination: 'project', projectId: '99999999-2222-4333-8444-555555555555' }), /not found/);
    // A run without the bot that bound it saves nothing.
    const exporter = t.tool('hypertask_db_export_csv');
    await refusal(exporter.run(exporter.parse({ viewId: 'grid', destination: 'bot' }), signal, 'unbound'), /not bound/);
    // The approval covers one bot's folder.
    const args = exporter.parse({ viewId: 'grid', destination: 'bot' });
    const scout = await exporter.bind!(args, signal, 'scout');
    expect((await exporter.bind!(args, signal, 'other-bot')).fingerprint).not.toBe(scout.fingerprint);
    await refusal(exporter.run(args, signal, scout.fingerprint, { delivery: null, botId: 'other-bot' }), /changed since approval/);
    expect(t.saved).toHaveLength(2);
  });
});

describe('database core tools: findings from the real-core review', () => {
  it('re-checks the page lock right before each change and reports what a partial write confirmed', async () => {
    const t = await setup();
    const cells = t.tool('hypertask_db_update_cells');
    const args = cells.parse({ viewId: 'grid', updates: [{ rowId: 'r1', fieldId: 'title', value: 'One' }, { rowId: 'r2', fieldId: 'title', value: 'Two' }] });
    const approved = await cells.bind!(args, signal);
    // Locked after the first change was sent: the second is not sent, and the error names the confirmed cell.
    const original = vi.mocked(t.request).getMockImplementation()!;
    vi.mocked(t.request).mockImplementation(async (event: string, payload: Uint8Array) => {
      const reply = await original(event, payload);
      if (event === 'UpdateCell') t.state.views.find(view => view.id === 'grid')!.oneOfIsLocked = { case: 'isLocked', value: true };
      return reply;
    });
    const error = await cells.run(args, signal, approved.fingerprint).then(() => null, (e: unknown) => e as HyperBotsToolError);
    expect(error).toMatchObject({ kind: 'refused', message: expect.stringMatching(/Stopped part-way: The page was locked/) });
    expect(error!.progress).toEqual({ confirmedCells: [{ rowId: 'r1', fieldId: 'title' }], stoppedAt: { step: 'set cell', rowId: 'r2', fieldId: 'title' } });
    expect(t.state.calls.filter(entry => entry.event === 'UpdateCell')).toHaveLength(1);
  });

  it('shows the board column and position of new rows and refuses a grouping value that contradicts groupId', async () => {
    const t = await setup();
    const { binding } = await t.exec('hypertask_db_create_rows', { viewId: 'board', position: 'start', rows: [{ title: 'Card', groupId: 'done' }, { title: 'Other', values: { status: 'To Do' } }, { title: 'None' }] });
    const rows = binding?.card?.find(item => item.label === 'New rows (3)')?.value;
    expect(rows).toBe('⁨Card⁩ · column ⁨Done⁩\n⁨Other⁩ · column ⁨To Do⁩ · ⁨Status⁩: To Do\n⁨None⁩ · column ⁨No Status⁩');
    expect(binding?.card).toContainEqual({ label: 'Position', value: 'At the start' });
    expect(binding?.card).toContainEqual(expect.objectContaining({ label: 'Filled in by the view’s filters', value: expect.stringContaining('Name contains a') }));
    await refusal(t.exec('hypertask_db_create_rows', { viewId: 'board', rows: [{ title: 'Card', groupId: 'done', values: { status: 'todo' } }] }), /groupId/, 'args');
    // Delete cards list every row, however many (up to the tool's cap of 50).
    for (let i = 0; i < 40; i++) { t.state.rows.push(`x${i}`); t.state.cells.set(`x${i}:title`, utf8(`Row ${i}`)); }
    const removal = await t.tool('hypertask_db_delete_rows').bind!(t.tool('hypertask_db_delete_rows').parse({ viewId: 'grid', rowIds: t.state.rows.slice(0, 43) }), signal);
    expect(removal.card?.find(item => item.label === 'Delete 43 rows')?.value.split('\n')).toHaveLength(43);
  });

  it('hashes what runs: a renamed option, a changed filter or a renamed destination field asks again', async () => {
    const t = await setup();
    const fingerprint = async (name: string, args: unknown) => (await t.tool(name).bind!(t.tool(name).parse(args), signal)).fingerprint;
    const cell = { viewId: 'grid', updates: [{ rowId: 'r1', fieldId: 'status', value: 'Done' }] };
    const create = { viewId: 'grid', rows: [{ title: 'New' }] };
    const move = { viewId: 'grid', fieldId: 'dur', toFieldId: 'status' };
    const before = [await fingerprint('hypertask_db_update_cells', cell), await fingerprint('hypertask_db_create_rows', create), await fingerprint('hypertask_db_move_field', move)];
    t.findField('status').typeOptionData = bytes(SingleSelectTypeOptionPBSchema, { options: [option('todo', 'To Do'), option('done', 'Finished')] });
    expect(await fingerprint('hypertask_db_update_cells', cell)).not.toBe(before[0]);
    t.findField('status').name = 'State';
    expect(await fingerprint('hypertask_db_move_field', move)).not.toBe(before[2]);
    t.state.settings.filters!.items[0]!.id = 'f9';
    expect(await fingerprint('hypertask_db_create_rows', create)).not.toBe(before[1]);
  });

  it('reads dates in the field’s zone, rejects impossible dates, repeated checklist IDs and fractional time filters', () => {
    expect(hyperBotsDbSeconds('2026-02-30')).toBeNaN();
    expect(hyperBotsDbSeconds('2026-13-01')).toBeNaN();
    expect(hyperBotsDbSeconds('2026-12-04T24:00')).toBeNaN();
    expect(hyperBotsDbSeconds('2028-02-29', 'UTC')).toBe(Date.UTC(2028, 1, 29) / 1000);
    expect(hyperBotsDbSeconds('2026-12-04', 'Pacific/Honolulu')).toBe(Date.UTC(2026, 11, 4, 10) / 1000);
    expect(hyperBotsDbSeconds('2026-07-01T09:30', 'Asia/Jerusalem')).toBe(Date.UTC(2026, 6, 1, 6, 30) / 1000);
    expect(hyperBotsDbSeconds('2026-12-04T09:00+02:00', 'Pacific/Honolulu')).toBe(Date.UTC(2026, 11, 4, 7) / 1000);
    const honolulu = fieldOf('d', 'Due', FieldType.DateTime, { typeOptionData: bytes(DateTypeOptionPBSchema, { timezoneId: 'Pacific/Honolulu' }) });
    expect(hyperBotsDbPlanCell(honolulu, '2026-12-04')).toMatchObject({ kind: 'date', start: Date.UTC(2026, 11, 4, 10) / 1000, includeTime: false });
    const steps = fieldOf('s', 'Steps', FieldType.Checklist);
    expect(() => hyperBotsDbPlanCell(steps, { check: ['a'], uncheck: ['a'] })).toThrow(/more than once/);
    expect(() => hyperBotsDbPlanCell(steps, { remove: ['a'], rename: [{ id: 'a', name: 'x' }] })).toThrow(/more than once/);
    expect(hyperBotsDbPlanCell(steps, { check: ['a'], rename: [{ id: 'a', name: 'x' }] }).kind).toBe('checklist');
    const time = fieldOf('t', 'Elapsed', FieldType.Time);
    expect(() => hyperBotsDbFilterData(time, { condition: 'equals', value: 1.5 })).toThrow(/whole seconds/);
    expect(fromBinary(TimeFilterPBSchema, hyperBotsDbFilterData(time, { condition: 'equals', value: '01:30' }).data.data).content).toBe('5400');
  });
});
