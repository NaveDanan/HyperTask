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

function options(field: FieldPB) {
  if (field.fieldType === FieldType.SingleSelect) return fromBinary(SingleSelectTypeOptionPBSchema, field.typeOptionData).options.map(option => option.name);
  if (field.fieldType === FieldType.MultiSelect) return fromBinary(MultiSelectTypeOptionPBSchema, field.typeOptionData).options.map(option => option.name);
  return [];
}

/**
 * The status columns of a task view (General's Kanban when `viewId` is absent), picked the way HyperBotsProjectTasks
 * picks its status field: a Gantt's colour field when it holds statuses, else the grouping single select, else a
 * single select named Status. `todo` is the column a new task lands in when no status is given. Both are empty when
 * the view has no status field, or when General has no Kanban yet.
 */
export async function hyperAppDataStatuses(core: Pick<HyperBotsProjectCore, 'read' | 'write' | 'writeVoid'>, viewId?: string): Promise<{ names: string[]; todo?: string }> {
  const id = viewId ?? (await core.read('GetAllViews', RepeatedViewPBSchema)).items.find(view => hyperTaskViewKind(view) === 'general')?.id;
  if (!id) return { names: [] };
  const view = await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: id });
  const fields = (await core.read('GetFields', RepeatedFieldPBSchema, GetFieldPayloadPBSchema, { viewId: id })).items;
  const byId = (fieldId: string | null | undefined) => fields.find(field => field.id === fieldId);
  let status: FieldPB | undefined;
  if (hyperTaskViewKind(view) === 'gantt') {
    const database = await core.read('GetDatabase', DatabasePBSchema, DatabaseViewIdPBSchema, { value: id });
    const color = byId((await new HyperBotsGanttTasks(core, view, fields, database.rows.map(row => row.id)).config()).color_field_id);
    const requested = (hyperTaskViewExtra(view)?.hyper_gantt as { color_field_id?: unknown } | undefined)?.color_field_id;
    if (color && (requested === color.id || /status/i.test(color.name) || options(color).some(name => CATEGORIES.includes(hyperAppStatusKey(name))))) status = color;
  } else {
    const [settings, groups] = await Promise.all([
      core.read('GetDatabaseSetting', DatabaseViewSettingPBSchema, DatabaseViewIdPBSchema, { value: id }),
      core.read('GetGroups', RepeatedGroupPBSchema, DatabaseViewIdPBSchema, { value: id }),
    ]);
    const group = byId(settings.groupSettings?.items[0]?.fieldId ?? groups.items[0]?.fieldId);
    if (group?.fieldType === FieldType.SingleSelect) status = group;
  }
  status ??= fields.find(field => field.fieldType === FieldType.SingleSelect && hyperAppStatusKey(field.name) === 'status');
  const names = status ? options(status) : [];
  return { names, todo: names.find(name => TODO.includes(hyperAppStatusKey(name))) };
}
