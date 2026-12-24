import { create, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';
import { describe, expect, it } from 'vitest';
import { DatabasePBSchema } from '@shared/protobuf/hyper-database2/database_entities_pb';
import { FieldType, RepeatedFieldPBSchema } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { RepeatedGroupPBSchema } from '@shared/protobuf/hyper-database2/group_pb';
import { SingleSelectTypeOptionPBSchema } from '@shared/protobuf/hyper-database2/select_option_entities_pb';
import { DatabaseViewSettingPBSchema } from '@shared/protobuf/hyper-database2/setting_entities_pb';
import { RepeatedViewPBSchema, ViewLayoutPB, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import type { HyperBotsProjectCore } from '../HyperBotsProjectCore';
import { hyperAppDataStatuses } from './HyperAppDataStatus';

const select = (id: string, name: string, options: string[]) => ({
  id, name, fieldType: FieldType.SingleSelect,
  typeOptionData: toBinary(SingleSelectTypeOptionPBSchema, create(SingleSelectTypeOptionPBSchema, { options: options.map(option => ({ id: option, name: option })) })),
});
const date = (id: string, name: string) => ({ id, name, fieldType: FieldType.DateTime });

/** A core that answers the reads the status reader makes, for one view. */
function core(view: MessageInitShape<typeof ViewPBSchema>, fields: MessageInitShape<typeof RepeatedFieldPBSchema>['items'], group?: string) {
  const reads: string[] = [];
  const answers: Record<string, [DescMessage, object]> = {
    GetAllViews: [RepeatedViewPBSchema, { items: [view] }],
    GetView: [ViewPBSchema, view],
    GetFields: [RepeatedFieldPBSchema, { items: fields }],
    GetDatabaseSetting: [DatabaseViewSettingPBSchema, group ? { groupSettings: { items: [{ fieldId: group }] } } : {}],
    GetGroups: [RepeatedGroupPBSchema, {}],
    GetDatabase: [DatabasePBSchema, { rows: [] }],
  };
  return {
    reads,
    core: {
      read: async (command: string) => { reads.push(command); const [schema, value] = answers[command]!; return create(schema, value as never); },
      write: async () => { throw new Error('the status reader never writes'); },
      writeVoid: async () => { throw new Error('the status reader never writes'); },
    } as unknown as Pick<HyperBotsProjectCore, 'read' | 'write' | 'writeVoid'>,
  };
}

describe('hyperAppDataStatuses', () => {
  it("reads a Kanban's grouping column, and finds General's Kanban when no view is named", async () => {
    const general = { id: 'g', name: 'Hyper-Kanban', layout: ViewLayoutPB.Board, oneOfExtra: { case: 'extra' as const, value: JSON.stringify({ hyper_general_kanban: true }) } };
    const { core: fake } = core(general, [select('stage', 'Stage', ['Backlog', 'Doing', 'Done']), select('status', 'Status', ['Other'])], 'stage');
    expect(await hyperAppDataStatuses(fake)).toEqual({ names: ['Backlog', 'Doing', 'Done'], todo: 'Backlog' });
  });

  it('falls back to a single select named Status, and has no column for a new task when none is To Do', async () => {
    const board = { id: 'b', name: 'Kanban', layout: ViewLayoutPB.Board };
    expect(await hyperAppDataStatuses(core(board, [date('due', 'Due'), select('s', 'status', ['Waiting', 'Shipped'])]).core, 'b')).toEqual({ names: ['Waiting', 'Shipped'], todo: undefined });
    expect(await hyperAppDataStatuses(core(board, [date('due', 'Due')]).core, 'b')).toEqual({ names: [] });
  });

  it("reads a Gantt's colour field when it holds statuses, as tasks are written there", async () => {
    const gantt = { id: 't', name: 'Timeline', layout: ViewLayoutPB.Grid, oneOfExtra: { case: 'extra' as const, value: JSON.stringify({ hyper_layout: 'gantt', hyper_gantt: { start_field_id: 'from', end_field_id: 'to', color_field_id: 'phase' } }) } };
    const fields = [date('from', 'Start'), date('to', 'End'), select('phase', 'Phase', ['New', 'Active', 'Closed']), select('status', 'Status', ['Ignored'])];
    const { core: fake, reads } = core(gantt, fields);
    expect(await hyperAppDataStatuses(fake, 't')).toEqual({ names: ['New', 'Active', 'Closed'], todo: 'New' });
    expect(reads).not.toContain('GetDatabaseSetting');
  });

  it('is empty when General has no Kanban yet', async () => {
    const calendar = { id: 'c', name: 'Calendar', layout: ViewLayoutPB.Calendar };
    expect(await hyperAppDataStatuses(core(calendar, []).core)).toEqual({ names: [] });
  });
});
