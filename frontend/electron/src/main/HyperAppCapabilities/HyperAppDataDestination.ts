import { fromBinary } from '@bufbuild/protobuf';
import { hyperTaskViewExtra, hyperTaskViewKind } from '@shared/HyperTaskView';
import { DatabasePBSchema, DatabaseViewIdPBSchema } from '@shared/protobuf/hyper-database2/database_entities_pb';
import { FieldType, GetFieldPayloadPBSchema, RepeatedFieldPBSchema, type FieldPB } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { RepeatedGroupPBSchema } from '@shared/protobuf/hyper-database2/group_pb';
import { MultiSelectTypeOptionPBSchema, SingleSelectTypeOptionPBSchema } from '@shared/protobuf/hyper-database2/select_option_entities_pb';
import { DatabaseViewSettingPBSchema } from '@shared/protobuf/hyper-database2/setting_entities_pb';
import { RepeatedViewPBSchema, ViewIdPBSchema, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { HyperBotsGanttTasks } from '../HyperBotsGanttTasks';
import type { HyperBotsProjectCore } from '../HyperBotsProjectCore';

export const hyperAppStatusKey = (value: string) => value.trim().toLowerCase().replace(/[\s_-]+/g, '');

/** HyperBotsProjectTasks' status categories; a new task with no status lands in the To Do one. */
const TODO = ['todo', 'new', 'backlog', 'open', 'notstarted'];
const CATEGORIES = [...TODO, 'doing', 'inprogress', 'started', 'active', 'working', 'done', 'complete', 'completed', 'closed', 'resolved', 'finished'];
/** The columns of the Kanban HyperTask makes for General on its first task (the default board template). */
const DEFAULT_BOARD = ['To Do', 'Doing', 'Done'];

/**
 * What a task written to a view gets that the app did not say.
 * - `names`: its status columns, `todo`: the column a new task lands in when no status is given.
 * - `filtered`: the view has filters, and HyperTask fills a new row's filtered fields to match them (overwriting what
 *   was given), so a new task there would not be what the card showed.
 */
export interface HyperAppDataDestination { names: string[]; todo?: string; filtered: boolean }

function options(field: FieldPB) {
  if (field.fieldType === FieldType.SingleSelect) return fromBinary(SingleSelectTypeOptionPBSchema, field.typeOptionData).options.map(option => option.name);
  if (field.fieldType === FieldType.MultiSelect) return fromBinary(MultiSelectTypeOptionPBSchema, field.typeOptionData).options.map(option => option.name);
  return [];
}
const withTodo = (names: string[], filtered: boolean): HyperAppDataDestination => ({ names, todo: names.find(name => TODO.includes(hyperAppStatusKey(name))), filtered });

/**
 * Reads a task view (General's Kanban when `viewId` is absent) the way HyperBotsProjectTasks picks its status field:
 * a Gantt's colour field when it holds statuses, else the grouping single select, else a single select named Status.
 * When General has no Kanban yet, the first task makes one from the default board, so its columns are those.
 */
export async function hyperAppDataDestination(core: Pick<HyperBotsProjectCore, 'read' | 'write' | 'writeVoid'>, viewId?: string): Promise<HyperAppDataDestination> {
  const id = viewId ?? (await core.read('GetAllViews', RepeatedViewPBSchema)).items.find(view => hyperTaskViewKind(view) === 'general')?.id;
  if (!id) return withTodo(DEFAULT_BOARD, false);
  const view = await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: id });
  const [fields, settings, groups] = await Promise.all([
    core.read('GetFields', RepeatedFieldPBSchema, GetFieldPayloadPBSchema, { viewId: id }).then(reply => reply.items),
    core.read('GetDatabaseSetting', DatabaseViewSettingPBSchema, DatabaseViewIdPBSchema, { value: id }),
    core.read('GetGroups', RepeatedGroupPBSchema, DatabaseViewIdPBSchema, { value: id }),
  ]);
  const byId = (fieldId: string | null | undefined) => fields.find(field => field.id === fieldId);
  let status: FieldPB | undefined;
  if (hyperTaskViewKind(view) === 'gantt') {
    const database = await core.read('GetDatabase', DatabasePBSchema, DatabaseViewIdPBSchema, { value: id });
    const color = byId((await new HyperBotsGanttTasks(core, view, fields, database.rows.map(row => row.id)).config()).color_field_id);
    const requested = (hyperTaskViewExtra(view)?.hyper_gantt as { color_field_id?: unknown } | undefined)?.color_field_id;
    if (color && (requested === color.id || /status/i.test(color.name) || options(color).some(name => CATEGORIES.includes(hyperAppStatusKey(name))))) status = color;
  } else {
    const group = byId(settings.groupSettings?.items[0]?.fieldId ?? groups.items[0]?.fieldId);
    if (group?.fieldType === FieldType.SingleSelect) status = group;
  }
  status ??= fields.find(field => field.fieldType === FieldType.SingleSelect && hyperAppStatusKey(field.name) === 'status');
  return withTodo(status ? options(status) : [], !!settings.filters?.items.length);
}
