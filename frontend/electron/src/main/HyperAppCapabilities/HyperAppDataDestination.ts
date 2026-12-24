import { fromBinary } from '@bufbuild/protobuf';
import { hyperIsGeneralCalendar, hyperTaskViewExtra, hyperTaskViewKind } from '@shared/HyperTaskView';
import { CellIdPBSchema, CellPBSchema } from '@shared/protobuf/hyper-database2/cell_entities_pb';
import { DatabasePBSchema, DatabaseViewIdPBSchema } from '@shared/protobuf/hyper-database2/database_entities_pb';
import { FieldType, GetFieldPayloadPBSchema, RepeatedFieldPBSchema, type FieldPB } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { RepeatedGroupPBSchema } from '@shared/protobuf/hyper-database2/group_pb';
import { MultiSelectTypeOptionPBSchema, SingleSelectTypeOptionPBSchema } from '@shared/protobuf/hyper-database2/select_option_entities_pb';
import { DatabaseViewSettingPBSchema } from '@shared/protobuf/hyper-database2/setting_entities_pb';
import { RepeatedViewPBSchema, ViewIdPBSchema, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { HyperBotsGanttTasks } from '../HyperBotsGanttTasks';
import type { HyperBotsProjectCore } from '../HyperBotsProjectCore';

/** A task's title as stored, with any coworker mention markup in it (searches show names instead). */
export async function hyperAppDataTitle(core: Pick<HyperBotsProjectCore, 'read'>, viewId: string, rowId: string) {
  const { items } = await core.read('GetFields', RepeatedFieldPBSchema, GetFieldPayloadPBSchema, { viewId });
  const primary = items.find(field => field.isPrimary && field.fieldType === FieldType.RichText);
  if (!primary) return '';
  return new TextDecoder().decode((await core.read('GetCell', CellPBSchema, CellIdPBSchema, { viewId, rowId, fieldId: primary.id })).data);
}

export const hyperAppStatusKey = (value: string) => value.trim().toLowerCase().replace(/[\s_-]+/g, '');

/** HyperBotsProjectTasks' status categories; a new task with no status lands in the To Do one. */
const TODO = ['todo', 'new', 'backlog', 'open', 'notstarted'];
const CATEGORIES = [...TODO, 'doing', 'inprogress', 'started', 'active', 'working', 'done', 'complete', 'completed', 'closed', 'resolved', 'finished'];
/** The status field of the Kanban HyperTask makes for General on its first task (the default board template). */
const DEFAULT_BOARD = { field: { id: '', name: 'Status' }, options: ['To Do', 'Doing', 'Done'].map(name => ({ id: '', name })) };

/**
 * What an item written to a view gets that the app did not say.
 * - `field` and `options`: the status field a task's status goes to, and its columns; `todo` names the column a new
 *   task lands in when no status is given.
 * - `filtered`: the view has filters, and HyperTask fills a new row's filtered fields to match them (overwriting what
 *   was given), so a new item there would not be what the card showed.
 * - `missing`: General has no such view yet; the first item makes it (from the default board, for tasks). Ids are then
 *   empty, since they do not exist yet.
 */
export interface HyperAppDataDestination {
  field?: { id: string; name: string };
  options: { id: string; name: string }[];
  todo?: string;
  filtered: boolean;
  missing?: boolean;
}

function options(field: FieldPB) {
  const of = (list: { id: string; name: string }[]) => list.map(({ id, name }) => ({ id, name }));
  if (field.fieldType === FieldType.SingleSelect) return of(fromBinary(SingleSelectTypeOptionPBSchema, field.typeOptionData).options);
  if (field.fieldType === FieldType.MultiSelect) return of(fromBinary(MultiSelectTypeOptionPBSchema, field.typeOptionData).options);
  return [];
}
const todoOf = (list: { name: string }[]) => list.find(option => TODO.includes(hyperAppStatusKey(option.name)))?.name;

/**
 * Reads a task view (General's Kanban when `viewId` is absent) the way HyperBotsProjectTasks picks its status field:
 * a Gantt's colour field when it holds statuses, else the grouping single select, else a single select named Status.
 * A calendar (General's when `viewId` is absent) is read the same way: a new event is a row of its table, and gets
 * that table's To Do column when it has one.
 */
export async function hyperAppDataDestination(core: Pick<HyperBotsProjectCore, 'read' | 'write' | 'writeVoid'>, viewId: string | undefined, kind: 'tasks' | 'calendar' = 'tasks'): Promise<HyperAppDataDestination> {
  const id = viewId ?? (await core.read('GetAllViews', RepeatedViewPBSchema)).items.find(view => kind === 'calendar' ? hyperIsGeneralCalendar(view) : hyperTaskViewKind(view) === 'general')?.id;
  if (!id) return kind === 'calendar' ? { options: [], filtered: false, missing: true } : { ...DEFAULT_BOARD, todo: 'To Do', filtered: false, missing: true };
  const settings = await core.read('GetDatabaseSetting', DatabaseViewSettingPBSchema, DatabaseViewIdPBSchema, { value: id });
  const filtered = !!settings.filters?.items.length;
  const view = await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: id });
  const [fields, groups] = await Promise.all([
    core.read('GetFields', RepeatedFieldPBSchema, GetFieldPayloadPBSchema, { viewId: id }).then(reply => reply.items),
    core.read('GetGroups', RepeatedGroupPBSchema, DatabaseViewIdPBSchema, { value: id }),
  ]);
  const byId = (fieldId: string | null | undefined) => fields.find(field => field.id === fieldId);
  let status: FieldPB | undefined;
  if (kind === 'tasks' && hyperTaskViewKind(view) === 'gantt') {
    const database = await core.read('GetDatabase', DatabasePBSchema, DatabaseViewIdPBSchema, { value: id });
    const color = byId((await new HyperBotsGanttTasks(core, view, fields, database.rows.map(row => row.id)).config()).color_field_id);
    const requested = (hyperTaskViewExtra(view)?.hyper_gantt as { color_field_id?: unknown } | undefined)?.color_field_id;
    if (color && (requested === color.id || /status/i.test(color.name) || options(color).some(option => CATEGORIES.includes(hyperAppStatusKey(option.name))))) status = color;
  } else {
    const group = byId(settings.groupSettings?.items[0]?.fieldId ?? groups.items[0]?.fieldId);
    if (group?.fieldType === FieldType.SingleSelect) status = group;
  }
  status ??= fields.find(field => field.fieldType === FieldType.SingleSelect && hyperAppStatusKey(field.name) === 'status');
  if (!status) return { options: [], filtered };
  const list = options(status);
  return { field: { id: status.id, name: status.name }, options: list, todo: todoOf(list), filtered };
}
