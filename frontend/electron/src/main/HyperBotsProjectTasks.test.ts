import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';
import { describe, expect, it, vi } from 'vitest';
import { HYPER_BOTS_DEFAULT_SETTINGS, HYPER_BOTS_PROJECT_TOOLS, hyperBotsWithProjectTools } from '@shared/HyperBots';
import * as projectViews from '@shared/HyperGeneralProject';
import { HYPER_HUB_ORIGIN_FIELD_NAME, HYPER_HUB_PROJECT_ASSIGNMENT_FIELD_NAME } from '@shared/HyperHubSyncFields';
import { RepeatedGroupPBSchema } from '@shared/protobuf/hyper-database2/group_pb';
import { CellChangesetPBSchema, CellIdPBSchema, CellPBSchema } from '@shared/protobuf/hyper-database2/cell_entities_pb';
import { CheckboxCellDataPBSchema } from '@shared/protobuf/hyper-database2/checkbox_entities_pb';
import { ChecklistCellDataPBSchema } from '@shared/protobuf/hyper-database2/checklist_entities_pb';
import { DatabasePBSchema, DatabaseViewIdPBSchema } from '@shared/protobuf/hyper-database2/database_entities_pb';
import { DateCellChangesetPBSchema, DateCellDataPBSchema, DateTypeOptionPBSchema } from '@shared/protobuf/hyper-database2/date_entities_pb';
import { CreateFieldPayloadPBSchema, FieldPBSchema, FieldType, GetFieldPayloadPBSchema, RepeatedFieldPBSchema } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { CreateRowPayloadPBSchema, DatabaseViewRowIdPBSchema, RepeatedRowIdPBSchema, RowMetaPBSchema } from '@shared/protobuf/hyper-database2/row_entities_pb';
import { DatabaseLayoutPB, DatabaseViewSettingPBSchema } from '@shared/protobuf/hyper-database2/setting_entities_pb';
import { TimeCellDataPBSchema } from '@shared/protobuf/hyper-database2/time_entities_pb';
import { CreateViewPayloadPBSchema, RepeatedViewPBSchema, ViewIdPBSchema, ViewLayoutPB, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { SignUpPayloadPBSchema } from '@shared/protobuf/hyper-user/auth_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { AuthTypePB, RepeatedWorkspaceMemberPBSchema } from '@shared/protobuf/hyper-user/workspace_pb';
import { hyperBotsReadIdentity } from './HyperBotsHub';
import { HyperBotsProjectCore } from './HyperBotsProjectCore';
import { hyperCoreWithGeneralKanban } from './HyperGeneralKanbanCore';
import { HyperBotsProjectTasks, hyperAllDayLastDay, sameMovedValue } from './HyperBotsProjectTasks';
import { hyperBotsProjectTools } from './HyperBotsProjectTools';
import { coreBinaryPath } from './core/binary';
import { CoreProcess } from './core/process';
import { Status } from './core/protocol';

const ok = <D extends DescMessage>(schema: D, input: MessageInitShape<D>) => ({ status: Status.Ok, payload: toBinary(schema, create(schema, input)) });

it('adds project tools once to legacy Scout settings and retains future opt-outs', () => {
  const legacy = structuredClone(HYPER_BOTS_DEFAULT_SETTINGS);
  delete legacy.projectToolsVersion;
  const scout = legacy.bots.find(bot => bot.id === 'scout')!;
  scout.tools = ['outlook_list_events'];
  const migrated = hyperBotsWithProjectTools(legacy);
  expect(migrated.bots[0]?.tools).toEqual(['outlook_list_events', ...HYPER_BOTS_PROJECT_TOOLS.slice(0, 5)]);
  expect(migrated.bots[1]).toEqual(legacy.bots[1]);
  migrated.bots[0]!.tools = ['outlook_list_events'];
  expect(hyperBotsWithProjectTools(migrated).bots[0]?.tools).toEqual(['outlook_list_events']);
});

it('groups project views in one pass while checking access in project and view order', async ({ onTestFinished }) => {
  const items = [
    { id: 'a', parentViewId: 'workspace', name: 'Team A' },
    { id: 'b', parentViewId: 'workspace', name: 'Team B' },
    { id: 'other', parentViewId: 'workspace', name: 'Other' },
    { id: 'board', parentViewId: 'b', layout: ViewLayoutPB.Board },
    { id: 'notes', parentViewId: 'a' },
    { id: 'dates', parentViewId: 'notes', name: 'Dates', layout: ViewLayoutPB.Calendar },
    { id: 'tasks', parentViewId: 'a', name: 'Tasks', layout: ViewLayoutPB.Board },
    { id: 'excluded', parentViewId: 'other', layout: ViewLayoutPB.Board },
  ];
  const calls: string[] = [];
  const request = async (event: string, payload: Uint8Array) => {
    const id = event === 'GetView' ? fromBinary(ViewIdPBSchema, payload).value : undefined;
    calls.push(id ?? event);
    switch (event) {
      case 'GetUserProfile': return ok(UserProfilePBSchema, { id: 1n });
      case 'GetCurrentWorkspaceSetting': return ok(WorkspaceLatestPBSchema, { workspaceId: 'workspace' });
      case 'GetAllViews': return ok(RepeatedViewPBSchema, { items });
      case 'GetView': {
        const view = items.find(item => item.id === id)!;
        return ok(ViewPBSchema, id === 'board' ? { ...view, name: 'Renamed' } : view);
      }
      default: throw Error(event);
    }
  };
  const tasks = new HyperBotsProjectTasks(request, (await hyperBotsReadIdentity(request))!.key);
  calls.length = 0;
  const lookup = vi.spyOn(projectViews, 'hyperProjectForView');
  onTestFinished(() => { lookup.mockRestore(); });
  expect(await tasks.listProjects({ query: ' TEAM ' }, new AbortController().signal)).toEqual({ projects: [
    { projectId: 'a', name: 'Team A', path: 'Team A', views: [
      { viewId: 'dates', kind: 'calendar', path: 'Team A / Untitled / Dates' },
      { viewId: 'tasks', kind: 'board', path: 'Team A / Tasks' },
    ] },
    { projectId: 'b', name: 'Team B', path: 'Team B', views: [{ viewId: 'board', kind: 'board', path: 'Team B / Renamed' }] },
  ] });
  const pin = ['GetUserProfile', 'GetCurrentWorkspaceSetting'];
  expect(calls).toEqual([...pin, 'GetAllViews', 'a', 'dates', 'tasks', 'b', 'board', ...pin]);
  const indexes = lookup.mock.calls.map(([, , byId]) => byId);
  expect(indexes).toHaveLength(4);
  expect(indexes[0]?.size).toBe(items.length);
  expect(new Set(indexes).size).toBe(1);

  calls.length = 0;
  lookup.mockClear();
  expect(await tasks.listProjects({ query: 'missing' }, new AbortController().signal)).toEqual({ projects: [] });
  expect(calls).toEqual([...pin, 'GetAllViews', ...pin]);
  expect(lookup).not.toHaveBeenCalled();
});

it('returns a blank-title task by exact row ID in General and in the project board', async () => {
  const project = create(ViewPBSchema, { id: 'project', parentViewId: 'workspace' });
  const board = create(ViewPBSchema, { id: 'board', parentViewId: project.id, layout: ViewLayoutPB.Board });
  const views = [project, board];
  const request = async (event: string, payload: Uint8Array) => {
    switch (event) {
      case 'GetUserProfile': return ok(UserProfilePBSchema, { id: 1n });
      case 'GetCurrentWorkspaceSetting': return ok(WorkspaceLatestPBSchema, { workspaceId: 'workspace' });
      case 'GetAllViews': return ok(RepeatedViewPBSchema, { items: views });
      case 'GetView': return ok(ViewPBSchema, views.find(view => view.id === fromBinary(ViewIdPBSchema, payload).value)!);
      case 'GetDatabase': return ok(DatabasePBSchema, { id: 'db', rows: [{ id: 'blank' }, { id: 'named' }] });
      case 'GetFields': return ok(RepeatedFieldPBSchema, { items: [{ id: 'title', isPrimary: true, fieldType: FieldType.RichText }] });
      case 'GetDatabaseSetting': return ok(DatabaseViewSettingPBSchema, {});
      case 'GetGroups': return ok(RepeatedGroupPBSchema, {});
      case 'GetCell': return ok(CellPBSchema, { data: new TextEncoder().encode(fromBinary(CellIdPBSchema, payload).rowId === 'named' ? 'Named task' : '') });
      default: throw Error(event);
    }
  };
  const tasks = new HyperBotsProjectTasks(request, (await hyperBotsReadIdentity(request))!.key);
  const signal = new AbortController().signal;
  for (const destination of [{ view: 'general' as const }, { viewId: board.id }]) {
    const named = { tasks: [{ rowId: 'named', title: 'Named task' }] };
    expect(await tasks.search(destination, signal)).toMatchObject(named);
    expect(await tasks.search({ ...destination, query: 'named' }, signal)).toMatchObject(named);
    expect(await tasks.search({ ...destination, rowId: 'blank' }, signal)).toMatchObject({ tasks: [{ rowId: 'blank', title: '' }], nextOffset: null });
  }
});

const hubOrigin = 'a'.repeat(64);

async function moveFixture(layout: ViewLayoutPB, meta: MessageInitShape<typeof RowMetaPBSchema> | null,
  properties: { name: string; fieldType: FieldType; data: Uint8Array; typeOptionData?: Uint8Array }[] = [],
  options: { mirrorNotes?: string; ganttAssignee?: string; dropNotes?: boolean; date?: MessageInitShape<typeof DateCellDataPBSchema>; editSourceOnCopy?: boolean; sourceTitle?: string; projectMirror?: boolean; projectMirrorOrigin?: string; failMirrorDelete?: boolean } = {}) {
  const project = create(ViewPBSchema, { id: 'project', parentViewId: 'workspace' });
  const secondProject = create(ViewPBSchema, { id: 'second-project', name: 'Project B', parentViewId: 'workspace' });
  const views = [project, ...['source', 'target'].map(id => create(ViewPBSchema, {
    id, parentViewId: options.projectMirror && id === 'target' ? secondProject.id : project.id, layout: layout === ViewLayoutPB.Grid && id === 'target' ? ViewLayoutPB.Board : layout,
    ...(layout === ViewLayoutPB.Grid && id === 'source' ? { oneOfExtra: { case: 'extra', value: JSON.stringify({ hyper_layout: 'gantt', hyper_gantt: { assignee_field_id: options.ganttAssignee } }) } } : {}),
  }))];
  const aggregate = options.projectMirror ? { title: 'Source title', origin: hubOrigin, assignment: project.id, project: 'Project A' } : undefined;
  if (aggregate) views.push(secondProject, create(ViewPBSchema, { id: 'general', parentViewId: 'workspace', layout: ViewLayoutPB.Board,
    oneOfExtra: { case: 'extra', value: '{"hyper_general_kanban":true}' } }));
  const date = { id: 'date', name: 'Date', fieldType: FieldType.DateTime };
  const encodeDate = (input: MessageInitShape<typeof DateCellDataPBSchema>) => toBinary(DateCellDataPBSchema, create(DateCellDataPBSchema, input));
  let sourceExists = true;
  let failMirrorDelete = options.failMirrorDelete;
  let sourceTitle = options.sourceTitle ?? 'Source title';
  let copied: Record<string, string> | undefined;
  let copiedDate: Uint8Array = new Uint8Array();
  const addedFields = new Map<string, MessageInitShape<typeof FieldPBSchema>[]>();
  const request = vi.fn(async (event: string, payload: Uint8Array) => {
    switch (event) {
      case 'GetUserProfile': return ok(UserProfilePBSchema, { id: 1n });
      case 'GetCurrentWorkspaceSetting': return ok(WorkspaceLatestPBSchema, { workspaceId: 'workspace' });
      case 'GetAllViews': return ok(RepeatedViewPBSchema, { items: views });
      case 'GetView': return ok(ViewPBSchema, views.find(view => view.id === fromBinary(ViewIdPBSchema, payload).value)!);
      case 'GetDatabase': {
        const { value: id } = fromBinary(DatabaseViewIdPBSchema, payload);
        return ok(DatabasePBSchema, { id, rows: id === 'source' && sourceExists ? [{ id: 'row' }] : id === 'target' && copied ? [{ id: 'copy' }] : id === 'general' && aggregate ? [{ id: 'aggregate' }] : [] });
      }
      case 'GetFields': {
        const { viewId } = fromBinary(GetFieldPayloadPBSchema, payload);
        return ok(RepeatedFieldPBSchema, { items: [
          { id: 'title', name: 'Title', isPrimary: true, fieldType: FieldType.RichText }, { id: 'notes', name: 'Notes', fieldType: FieldType.RichText },
          ...(layout === ViewLayoutPB.Calendar ? [date] : []),
          ...(aggregate && viewId !== 'target' ? [{ id: 'origin', name: HYPER_HUB_ORIGIN_FIELD_NAME, fieldType: FieldType.RichText }] : []),
          ...(aggregate && viewId !== 'target' ? [{ id: 'project', name: 'Project', fieldType: FieldType.RichText }] : []),
          ...(aggregate && viewId === 'general' ? [{ id: 'assignment', name: HYPER_HUB_PROJECT_ASSIGNMENT_FIELD_NAME, fieldType: FieldType.RichText }] : []),
          ...(viewId === 'source' ? properties.map(({ name, fieldType, typeOptionData }) => ({ id: name, name, fieldType, typeOptionData })) : []),
          ...(addedFields.get(viewId) ?? []),
        ] });
      }
      case 'CreateField': {
        const { viewId, fieldType, oneOfFieldName } = fromBinary(CreateFieldPayloadPBSchema, payload);
        const name = oneOfFieldName.value!;
        const field = { id: name === HYPER_HUB_ORIGIN_FIELD_NAME ? 'origin' : name, name, fieldType };
        addedFields.set(viewId, [...(addedFields.get(viewId) ?? []), field]);
        return ok(FieldPBSchema, field);
      }
      case 'UpdateFieldSettings': break;
      case 'GetDatabaseSetting': return ok(DatabaseViewSettingPBSchema, layout === ViewLayoutPB.Calendar ? { layoutSetting: {
        layoutType: DatabaseLayoutPB.Calendar, oneOfCalendar: { case: 'calendar', value: { fieldId: date.id } },
      } } : {});
      case 'GetGroups': return ok(RepeatedGroupPBSchema, {});
      case 'GetCell': {
        const { fieldId, rowId } = fromBinary(CellIdPBSchema, payload);
        if (fieldId === date.id) return ok(CellPBSchema, { data: rowId === 'row' ? encodeDate(options.date ?? { oneOfTimestamp: { case: 'timestamp', value: 1800000000n } }) : copiedDate });
        const property = properties.find(property => property.name === fieldId);
        let richText = '';
        if (rowId === 'row') {
          if (fieldId === 'title') richText = sourceTitle;
          if (fieldId === 'origin' && aggregate) richText = options.projectMirrorOrigin ?? hubOrigin;
          if (fieldId === 'notes') richText = options.mirrorNotes ?? '';
        }
        else if (rowId === 'aggregate' && aggregate) richText = aggregate[fieldId as keyof typeof aggregate] ?? '';
        else if (fieldId !== 'notes' || !options.dropNotes) richText = copied?.[fieldId] ?? '';
        return ok(CellPBSchema, { data: property?.data ?? new TextEncoder().encode(richText) });
      }
      case 'GetRowMeta': return meta ? ok(RowMetaPBSchema, meta) : { status: Status.Internal, payload: new Uint8Array() };
      case 'CreateRow':
        copied = fromBinary(CreateRowPayloadPBSchema, payload).data;
        if (options.editSourceOnCopy) sourceTitle = 'Updated title';
        return ok(RowMetaPBSchema, { id: 'copy' });
      case 'DeleteRows':
        if (fromBinary(RepeatedRowIdPBSchema, payload).viewId === 'source') {
          if (failMirrorDelete) return { status: Status.Internal, payload: new Uint8Array() };
          sourceExists = false;
        } else copied = undefined;
        break;
      case 'UpdateCell': {
        const { fieldId, rowId, cellChangeset } = fromBinary(CellChangesetPBSchema, payload);
        if (rowId === 'copy') copied![fieldId] = cellChangeset;
        if (rowId === 'aggregate' && aggregate && (fieldId === 'assignment' || fieldId === 'project')) aggregate[fieldId] = cellChangeset;
        break;
      }
      case 'UpdateDateCell': {
        const { cellId, oneOfTimestamp, oneOfEndTimestamp, oneOfIsRange, oneOfIncludeTime } = fromBinary(DateCellChangesetPBSchema, payload);
        if (cellId?.rowId === 'copy') copiedDate = encodeDate({ oneOfTimestamp, oneOfEndTimestamp, isRange: oneOfIsRange.value, includeTime: oneOfIncludeTime.value });
        break;
      }
      default: throw Error(event);
    }
    return { status: Status.Ok, payload: new Uint8Array() };
  });
  const tasks = new HyperBotsProjectTasks(request, (await hyperBotsReadIdentity(request))!.key);
  return { tasks, request, input: { viewId: 'source', rowId: 'row', targetViewId: 'target' }, signal: new AbortController().signal, rows: () => ({ sourceExists, copied }), aggregate, allowDelete: () => { failMirrorDelete = false; } };
}

const emptyRowMeta = create(RowMetaPBSchema, { id: 'row', oneOfIsDocumentEmpty: { case: 'isDocumentEmpty', value: true }, oneOfAttachmentCount: { case: 'attachmentCount', value: 0n } });

it.each([
  { reason: 'document content', layout: ViewLayoutPB.Board, meta: create(RowMetaPBSchema, { ...emptyRowMeta, oneOfIsDocumentEmpty: { case: 'isDocumentEmpty', value: false } }), error: /document content or attachments/ },
  { reason: 'attachments', layout: ViewLayoutPB.Calendar, meta: create(RowMetaPBSchema, { ...emptyRowMeta, oneOfAttachmentCount: { case: 'attachmentCount', value: 1n } }), error: /document content or attachments/ },
  { reason: 'incomplete metadata', layout: ViewLayoutPB.Board, meta: create(RowMetaPBSchema, { id: 'row' }), error: /could not verify/ },
  { reason: 'unavailable metadata', layout: ViewLayoutPB.Board, meta: null, error: /could not verify/ },
])('refuses destructive moves before copying with $reason', async ({ layout, meta, error }) => {
  const { tasks, request, input, signal } = await moveFixture(layout, meta);
  const move = layout === ViewLayoutPB.Calendar ? tasks.moveEvent(input, signal) : tasks.moveTask(input, signal);
  await expect(move).rejects.toThrow(error);
  const check = request.mock.calls.find(([event]) => event === 'GetRowMeta');
  expect(check && fromBinary(DatabaseViewRowIdPBSchema, check[1])).toMatchObject({ viewId: 'source', rowId: 'row' });
  expect(request.mock.calls.filter(([event]) => event === 'CreateRow' || event === 'DeleteRows')).toEqual([]);
});

it('preserves protobuf checkbox, checklist and time values when moving a row', async () => {
  const completed = { id: 'done', name: 'Send invitation' };
  const { tasks, input, signal } = await moveFixture(ViewLayoutPB.Board, emptyRowMeta, [
    { name: 'Confirmed', fieldType: FieldType.Checkbox, data: toBinary(CheckboxCellDataPBSchema, create(CheckboxCellDataPBSchema, { isChecked: true })) },
    { name: 'Preparation', fieldType: FieldType.Checklist, data: toBinary(ChecklistCellDataPBSchema, create(ChecklistCellDataPBSchema, {
      options: [completed, { id: 'todo', name: 'Book room' }], selectedOptions: [completed], percentage: 0.5,
    })) },
    { name: 'Time', fieldType: FieldType.Time, data: toBinary(TimeCellDataPBSchema, create(TimeCellDataPBSchema, { time: 33941n })) },
  ]);
  const result = await tasks.moveTask(input, signal);
  expect(result).toMatchObject({ moved: true });
  if (!('task' in result)) throw Error(result.message);
  expect(result.task.description).toContain('Confirmed: Checked');
  expect(result.task.description).toContain('Preparation: 1/2 complete');
  expect(result.task.description).toContain('Time: 09:25:41');
  const properties = Object.fromEntries([...result.task.description.matchAll(/^(.+?): .*\n  Raw JSON: (.+)$/gm)]
    .map(([, name, raw]) => [name, JSON.parse(raw!)]));
  expect(properties).toMatchObject({ Confirmed: { isChecked: true }, Preparation: {
    options: [completed, { name: 'Book room' }], selectedOptions: [completed], percentage: 0.5,
  }, Time: { time: '33941' } });
});

it('preserves both timed Gantt date cells and their time zone when moving to a board', async () => {
  const timezoneId = 'Asia/Jerusalem';
  const typeOptionData = toBinary(DateTypeOptionPBSchema, create(DateTypeOptionPBSchema, { timezoneId }));
  const dates = { 'Start date': '2026-12-03T09:15:00+02:00', 'End date': '2026-12-08T17:45:00+02:00' };
  const properties = Object.entries(dates).map(([name, iso]) => ({
    name, fieldType: FieldType.DateTime, typeOptionData,
    data: toBinary(DateCellDataPBSchema, create(DateCellDataPBSchema, {
      oneOfTimestamp: { case: 'timestamp', value: BigInt(Date.parse(iso) / 1000) }, includeTime: true,
    })),
  }));
  const { tasks, request, input, signal } = await moveFixture(ViewLayoutPB.Grid, emptyRowMeta, properties);
  const result = await tasks.moveTask(input, signal);
  expect(result).toMatchObject({ moved: true });
  if (!('task' in result)) throw Error(result.message);
  for (const [name, iso] of Object.entries(dates)) {
    const lines = result.task.description.split('\n');
    const index = lines.findIndex(line => line.startsWith(name + ': '));
    expect(index).toBeGreaterThanOrEqual(0);
    expect(lines[index + 1]).toMatch(/^  Raw JSON: /);
    expect(JSON.parse(lines[index + 1]!.slice('  Raw JSON: '.length))).toMatchObject({
      timestamp: String(Date.parse(iso) / 1000), includeTime: true, timezoneId,
    });
  }
  expect(request.mock.calls.filter(([event]) => event === 'DeleteRows')).toHaveLength(1);
});

it('preserves plain text in a mapped Gantt assignee field before deleting the source', async () => {
  const { tasks, input, signal, rows } = await moveFixture(ViewLayoutPB.Grid, emptyRowMeta, [
    { name: 'Owner', fieldType: FieldType.RichText, data: new TextEncoder().encode('Delivery team') },
  ], { ganttAssignee: 'Owner' });
  await expect(tasks.moveTask(input, signal)).resolves.toMatchObject({ moved: true, task: { description: expect.stringContaining('Owner: Delivery team') } });
  expect(rows()).toMatchObject({ sourceExists: false, copied: { notes: expect.stringContaining('Owner: Delivery team') } });
});

it.each([ViewLayoutPB.Board, ViewLayoutPB.Calendar])('removes only the copy when destination notes cannot be read back (layout %s)', async layout => {
  const { tasks, input, signal, rows } = await moveFixture(layout, emptyRowMeta, [
    { name: 'Handoff', fieldType: FieldType.RichText, data: new TextEncoder().encode('Call after lunch') },
  ], { dropNotes: true });
  const move = layout === ViewLayoutPB.Calendar ? tasks.moveEvent(input, signal) : tasks.moveTask(input, signal);
  await expect(move).rejects.toThrow(/could not preserve .*Handoff/i);
  expect(rows()).toEqual({ sourceExists: true, copied: undefined });
});

it('preserves calendar date details lost by the native copy in destination notes', async () => {
  const start = '2027-01-15T08:00:00.000Z';
  const { tasks, input, signal, rows } = await moveFixture(ViewLayoutPB.Calendar, emptyRowMeta, [], { date: {
    oneOfTimestamp: { case: 'timestamp', value: BigInt(Date.parse(start) / 1000) }, includeTime: true, reminderId: 'original-reminder',
  } });
  await expect(tasks.moveEvent(input, signal)).resolves.toMatchObject({
    moved: true, event: { start, description: expect.stringContaining('"reminderId":"original-reminder"') },
  });
  expect(rows()).toMatchObject({ sourceExists: false, copied: { notes: expect.stringContaining('"reminderId":"original-reminder"') } });
});

it('keeps the source and removes the copy when a source field changes during the move', async () => {
  const { tasks, input, signal, rows } = await moveFixture(ViewLayoutPB.Board, emptyRowMeta, [], { editSourceOnCopy: true });
  await expect(tasks.moveTask(input, signal)).rejects.toThrow(/could not preserve .*Title/i);
  expect(rows()).toEqual({ sourceExists: true, copied: undefined });
});

it('moves a task mirror to another project, retaining the General card with the new assignment', async () => {
  const { tasks, input, signal, rows, aggregate } = await moveFixture(ViewLayoutPB.Board, emptyRowMeta, [], { projectMirror: true });
  await expect(tasks.moveTask(input, signal)).resolves.toMatchObject({ moved: true, mode: 'move', sourceRetained: false });
  expect(rows()).toMatchObject({ sourceExists: false, copied: { title: 'Source title', origin: hubOrigin } });
  expect(aggregate).toMatchObject({ origin: hubOrigin, assignment: 'second-project', project: 'Project B' });
  await expect(tasks.search({}, signal)).resolves.toMatchObject({ tasks: [{ rowId: 'copy', project: { id: 'second-project' } }] });
});

it.each([ViewLayoutPB.Board, ViewLayoutPB.Grid])('preserves the previous project task before deleting it (layout %s)', async layout => {
  const { tasks, request, input, signal, rows, aggregate } = await moveFixture(layout, emptyRowMeta, [], {
    projectMirror: true, sourceTitle: 'Title changed in the project', mirrorNotes: 'Edited project notes',
  });
  await expect(tasks.moveTask({ ...input, viewId: 'general', rowId: 'aggregate' }, signal))
    .resolves.toMatchObject({ moved: true, mode: 'project-assignment', sourceRetained: true });
  expect(rows()).toMatchObject({ sourceExists: false, copied: { origin: hubOrigin, title: 'Title changed in the project', notes: 'Edited project notes' } });
  expect(aggregate).toMatchObject({ origin: hubOrigin, assignment: 'second-project', project: 'Project B' });

  const calls = request.mock.calls;
  const deletion = calls.findIndex(([event]) => event === 'DeleteRows');
  expect(fromBinary(RepeatedRowIdPBSchema, calls[deletion]![1])).toMatchObject({ viewId: 'source', rowIds: ['row'] });
  const earlierWrites = calls.slice(0, deletion).filter(([event]) => event === 'UpdateCell').map(([, payload]) => fromBinary(CellChangesetPBSchema, payload));
  expect(earlierWrites).toEqual(expect.arrayContaining([
    expect.objectContaining({ viewId: 'target', rowId: 'copy', fieldId: 'origin', cellChangeset: hubOrigin }),
  ]));
  const assignment = calls.findIndex(([event, payload]) => event === 'UpdateCell' && fromBinary(CellChangesetPBSchema, payload).fieldId === 'assignment');
  expect(assignment).toBeGreaterThan(deletion);
});

it.each([
  { reason: 'the target is the assigned project', targetViewId: 'source', assignment: 'project', mirrorOrigin: hubOrigin },
  { reason: 'the previous project has no matching origin', targetViewId: 'target', assignment: 'project', mirrorOrigin: 'b'.repeat(64) },
  { reason: 'the matching origin belongs to another project', targetViewId: 'target', assignment: 'missing-project', mirrorOrigin: hubOrigin },
])('keeps the existing project row when $reason', async ({ targetViewId, assignment, mirrorOrigin }) => {
  const { tasks, request, signal, aggregate } = await moveFixture(ViewLayoutPB.Board, emptyRowMeta, [], { projectMirror: true, projectMirrorOrigin: mirrorOrigin });
  aggregate!.assignment = assignment;
  await expect(tasks.moveTask({ viewId: 'general', rowId: 'aggregate', targetViewId }, signal))
    .resolves.toMatchObject({ moved: true, sourceRetained: true });
  expect(request.mock.calls.some(([event]) => event === 'DeleteRows')).toBe(false);
});

it('retains the previous assignment so a failed mirror deletion can be retried', async () => {
  const { tasks, input, signal, rows, aggregate, allowDelete } = await moveFixture(ViewLayoutPB.Board, emptyRowMeta, [], { projectMirror: true, failMirrorDelete: true });
  await expect(tasks.moveTask({ ...input, viewId: 'general', rowId: 'aggregate' }, signal)).resolves.toMatchObject({
    moved: false, partial: true, sourceViewId: 'general', sourceRowId: 'aggregate', destinationViewId: 'target', destinationRowId: 'copy',
    message: expect.stringMatching(/previous project mirror/i),
  });
  expect(rows()).toMatchObject({ sourceExists: true, copied: { origin: hubOrigin } });
  expect(aggregate).toMatchObject({ assignment: 'project', project: 'Project A' });
  allowDelete();
  await expect(tasks.moveTask({ ...input, viewId: 'general', rowId: 'aggregate' }, signal)).resolves.toMatchObject({ moved: true });
  expect(rows()).toMatchObject({ sourceExists: false, copied: { origin: hubOrigin } });
  expect(aggregate).toMatchObject({ assignment: 'second-project', project: 'Project B' });
});

it('keeps a previous project row with attachments when reassigned from General', async () => {
  const meta = create(RowMetaPBSchema, { ...emptyRowMeta, oneOfAttachmentCount: { case: 'attachmentCount', value: 1n } });
  const { tasks, input, signal, rows, aggregate } = await moveFixture(ViewLayoutPB.Board, meta, [], { projectMirror: true });
  await expect(tasks.moveTask({ ...input, viewId: 'general', rowId: 'aggregate' }, signal)).rejects.toThrow(/document content or attachments/);
  expect(rows()).toEqual({ sourceExists: true, copied: undefined });
  expect(aggregate).toMatchObject({ assignment: 'project', project: 'Project A' });
});

it('keeps the project mirror and its assignment when the verified copy fails', async () => {
  const { tasks, input, signal, rows, aggregate } = await moveFixture(ViewLayoutPB.Board, emptyRowMeta, [], { projectMirror: true, editSourceOnCopy: true });
  await expect(tasks.moveTask(input, signal)).rejects.toThrow(/could not preserve .*Title/i);
  expect(rows()).toEqual({ sourceExists: true, copied: undefined });
  expect(aggregate).toMatchObject({ assignment: 'project', project: 'Project A' });
});

it.each([FieldType.Time, 99 as FieldType])('refuses to delete rows with undecodable property data (type %s)', async fieldType => {
  const { tasks, request, input, signal, rows } = await moveFixture(ViewLayoutPB.Board, emptyRowMeta, [{ name: 'Special property', fieldType, data: Uint8Array.of(0x10) }]);
  await expect(tasks.moveTask(input, signal)).rejects.toThrow(/could not preserve .*Special property/i);
  expect(request.mock.calls.filter(([event]) => event === 'CreateRow' || event === 'DeleteRows')).toEqual([]);
  expect(rows()).toEqual({ sourceExists: true, copied: undefined });
});

it('omits blank starter rows from project event listings and finds them by row ID', async () => {
  const { tasks, input, signal } = await moveFixture(ViewLayoutPB.Calendar, emptyRowMeta, [], { sourceTitle: '', date: {} });
  await expect(tasks.searchEvents({ viewId: input.viewId }, signal)).resolves.toMatchObject({ events: [], nextOffset: null });
  await expect(tasks.searchEvents({ viewId: input.viewId, rowId: input.rowId }, signal)).resolves.toMatchObject({
    events: [{ rowId: input.rowId, title: '', start: null }], nextOffset: null,
  });
});

it('finds an all-day event through the end of its final local day', async () => {
  const seconds = (date: Date) => BigInt(date.getTime() / 1000);
  const lastDay = new Date(2027, 2, 14);
  const { tasks, input, signal } = await moveFixture(ViewLayoutPB.Calendar, emptyRowMeta, [], { date: {
    oneOfTimestamp: { case: 'timestamp', value: seconds(new Date(2027, 2, 13)) },
    oneOfEndTimestamp: { case: 'endTimestamp', value: seconds(lastDay) }, isRange: true,
  } });
  for (const scope of [{}, { viewId: input.viewId }]) {
    await expect(tasks.searchEvents({ ...scope, start: new Date(2027, 2, 14, 12).toISOString() }, signal)).resolves.toMatchObject({
      events: [{ rowId: input.rowId, allDay: true, end: lastDay.toISOString() }],
    });
    await expect(tasks.searchEvents({ ...scope, start: new Date(2027, 2, 15).toISOString() }, signal)).resolves.toMatchObject({ events: [] });
  }
});

it('normalizes an end-only update to an all-day event in the approval card and saved dates', async () => {
  const { tasks, request, input, signal } = await moveFixture(ViewLayoutPB.Calendar, emptyRowMeta);
  const update = hyperBotsProjectTools(tasks).find(tool => tool.name === 'hypertask_update_event')!;
  const args = update.parse({ viewId: input.viewId, rowId: input.rowId, end: '2027-02-02T00:00:00+02:00' });
  const lastDay = new Date('2027-02-01T00:00:00+02:00');

  const binding = await update.bind!(args, signal);
  await update.run(args, signal, binding.fingerprint);

  const write = request.mock.calls.find(([event]) => event === 'UpdateDateCell');
  expect(write && fromBinary(DateCellChangesetPBSchema, write[1])).toMatchObject({
    oneOfTimestamp: { case: 'timestamp', value: 1800000000n },
    oneOfEndTimestamp: { case: 'endTimestamp', value: BigInt(lastDay.getTime() / 1000) },
    oneOfIncludeTime: { case: 'includeTime', value: false },
  });
  expect(binding.card).toContainEqual({
    label: 'End', value: lastDay.toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }),
  });
  // A date-only update leaves the stored title, and any mentions in it, untouched.
  expect(request.mock.calls.some(([event, payload]) => event === 'UpdateCell' && fromBinary(CellChangesetPBSchema, payload).fieldId === 'title')).toBe(false);
});

it('searches both date fields on one calendar database and deduplicates linked views', async () => {
  const project = create(ViewPBSchema, { id: 'project', parentViewId: 'workspace' });
  const calendars = ['start-calendar', 'linked-calendar', 'end-calendar'].map(id => create(ViewPBSchema, { id, parentViewId: project.id, layout: ViewLayoutPB.Calendar }));
  const views = [project, ...calendars];
  const request = async (event: string, payload: Uint8Array) => {
    switch (event) {
      case 'GetUserProfile': return ok(UserProfilePBSchema, { id: 1n });
      case 'GetCurrentWorkspaceSetting': return ok(WorkspaceLatestPBSchema, { workspaceId: 'workspace' });
      case 'GetAllViews': return ok(RepeatedViewPBSchema, { items: views });
      case 'GetView': return ok(ViewPBSchema, views.find(view => view.id === fromBinary(ViewIdPBSchema, payload).value)!);
      case 'GetDatabase': return ok(DatabasePBSchema, { id: 'db', rows: [{ id: 'row' }, { id: 'row' }] });
      case 'GetFields': return ok(RepeatedFieldPBSchema, { items: [
        { id: 'title', isPrimary: true, fieldType: FieldType.RichText }, ...['start', 'end'].map(id => ({ id, fieldType: FieldType.DateTime })),
      ] });
      case 'GetGroups': return ok(RepeatedGroupPBSchema, {});
      case 'GetDatabaseSetting': return ok(DatabaseViewSettingPBSchema, { layoutSetting: {
        layoutType: DatabaseLayoutPB.Calendar,
        oneOfCalendar: { case: 'calendar', value: { fieldId: fromBinary(DatabaseViewIdPBSchema, payload).value === 'end-calendar' ? 'end' : 'start' } },
      } });
      case 'GetCell': {
        const { fieldId } = fromBinary(CellIdPBSchema, payload);
        const date = fieldId === 'start' ? '2026-12-03' : '2026-12-09';
        return ok(CellPBSchema, { data: fieldId === 'title' ? new TextEncoder().encode('Delivery') : toBinary(DateCellDataPBSchema, create(DateCellDataPBSchema, {
          oneOfTimestamp: { case: 'timestamp', value: BigInt(Date.parse(date) / 1000) },
        })) });
      }
      default: throw Error(event);
    }
  };
  const tasks = new HyperBotsProjectTasks(request, (await hyperBotsReadIdentity(request))!.key);
  const search = hyperBotsProjectTools(tasks).find(tool => tool.name === 'hypertask_search_events')!;
  const signal = new AbortController().signal;
  expect(await search.run(search.parse({ query: 'Delivery' }), signal, null)).toMatchObject({ events: [
    { rowId: 'row', viewId: 'start-calendar', start: '2026-12-03T00:00:00.000Z' },
    { rowId: 'row', viewId: 'end-calendar', start: '2026-12-09T00:00:00.000Z' },
  ] });
});

const binary = coreBinaryPath(path.resolve(__dirname, '../..'), false);
const describeWithCore = fs.existsSync(binary) ? describe : describe.skip;

describeWithCore('native HyperTask task tools', () => {
  it('finds a project Kanban, creates and updates tasks, moves columns, and stores tagged coworkers', async () => {
    const support = fs.mkdtempSync(path.join(os.tmpdir(), 'hyper-bot-kanban-'));
    const core = new CoreProcess(binary);
    const request = hyperCoreWithGeneralKanban(core.request.bind(core));
    const deviceId = 'hyper-bot-kanban-test';
    const coworker = { name: 'Maya Jones', email: 'maya@hypertask.test' };
    const second = { name: 'Alex Smith', email: 'alex@hypertask.test' };
    const signal = new AbortController().signal;
    try {
      await core.start(() => {});
      expect(await core.init({
        root: support, app_version: '0.11.4', custom_app_path: support, origin_app_path: support,
        device_id: deviceId, platform: process.platform === 'win32' ? 'windows' : process.platform, authenticator_type: 0,
        hypertask_cloud_config: { base_url: '', ws_base_url: '', gotrue_url: '' }, envs: {},
      })).toBe(0);
      expect((await request('SignUp', toBinary(SignUpPayloadPBSchema, create(SignUpPayloadPBSchema, {
        email: coworker.email, name: coworker.name, password: 'Local!@123456', authType: AuthTypePB.Local, deviceId,
      })))).status).toBe(Status.Ok);
      const identity = await hyperBotsReadIdentity(request);
      expect(identity).not.toBeNull();
      const wire = new HyperBotsProjectCore(request, identity!.key, signal);
      const workspaceId = await wire.pin();
      const project = await wire.write('CreateView', ViewPBSchema, CreateViewPayloadPBSchema, {
        parentViewId: workspaceId, layout: ViewLayoutPB.Document, name: 'Release project',
      });
      const board = await wire.write('CreateView', ViewPBSchema, CreateViewPayloadPBSchema, {
        parentViewId: project.id, layout: ViewLayoutPB.Board, name: 'Delivery board',
      });
      const service = new HyperBotsProjectTasks((event, payload) => event === 'GetWorkspaceMembers'
        ? Promise.resolve({ status: Status.Ok, payload: toBinary(RepeatedWorkspaceMemberPBSchema, create(RepeatedWorkspaceMemberPBSchema, { items: [coworker, second] })) })
        : request(event, payload), identity!.key);
      const tools = hyperBotsProjectTools(service);
      const run = async (name: string, input: unknown) => {
        const tool = tools.find(tool => tool.name === name)!;
        const args = tool.parse(input);
        const binding = await tool.bind!(args, signal);
        return tool.run(args, signal, binding.fingerprint);
      };
      expect(await run('hypertask_list_task_views', { query: 'Release project' })).toEqual({
        views: [{ view: 'board', viewId: board.id, name: 'Delivery board', path: expect.stringMatching(/Release project \/ Delivery board$/) }],
      });
      expect(await run('hypertask_find_people', { query: coworker.email })).toEqual({ people: [coworker] });
      const created = await service.create({ view: 'board', viewId: board.id, title: 'Publish release', description: 'Ship by Friday', assignees: [coworker] }, signal);
      expect(created.task).toMatchObject({ title: 'Publish release', description: 'Ship by Friday', status: 'To Do', assignees: [coworker] });
      const rowId = created.task.rowId;
      const doing = await run('hypertask_update_task', { viewId: board.id, rowId, status: 'In progress', addAssignees: [second] });
      expect(doing).toMatchObject({ task: { rowId, title: 'Publish release', status: 'Doing', assignees: [coworker, second] } });
      const groups = await wire.read('GetGroups', RepeatedGroupPBSchema, DatabaseViewIdPBSchema, { value: board.id });
      const group = groups.items.find(group => group.rows.some(row => row.id === rowId));
      expect(group && !group.isDefault).toBe(true);
      await run('hypertask_update_task', { viewId: board.id, rowId, title: 'Release published', status: 'Done' });
      const done = await wire.read('GetGroups', RepeatedGroupPBSchema, DatabaseViewIdPBSchema, { value: board.id });
      expect(done.items.find(item => item.rows.some(row => row.id === rowId))?.groupId).not.toBe(group!.groupId);
      expect(await run('hypertask_search_tasks', { viewId: board.id, query: 'release published' })).toMatchObject({
        viewId: board.id, tasks: [{ rowId, title: 'Release published', status: 'Done' }],
      });
      expect(await service.search({ viewId: board.id, limit: 1 }, signal)).toMatchObject({ tasks: [{ rowId, title: 'Release published' }] });

      const generalBinding = await service.bind({ view: 'general' }, signal);
      const [general, secondGeneral] = await Promise.all([
        service.create({ title: 'Follow up on feedback', assignees: [second] }, signal, generalBinding.fingerprint),
        service.create({ title: 'Send weekly update' }, signal, generalBinding.fingerprint),
      ]);
      expect(general.viewId).not.toBe(board.id);
      expect(secondGeneral.viewId).toBe(general.viewId);
      expect(general).toMatchObject({ view: 'general', task: { title: 'Follow up on feedback', status: 'To Do', assignees: [second] } });
      expect(await run('hypertask_search_tasks', { view: 'general' })).toMatchObject({ viewId: general.viewId, tasks: [expect.objectContaining({ rowId, generalOwn: false }), expect.objectContaining({ ...general.task, generalOwn: true }), expect.objectContaining({ ...secondGeneral.task, generalOwn: true })] });
      expect(await run('hypertask_list_task_views', { view: 'general' })).toMatchObject({ views: [{ viewId: general.viewId }] });
      await expect(service.update({ viewId: general.viewId, rowId, status: 'Done' }, signal)).rejects.toThrow('no longer in the selected view');
      await expect(service.update({ viewId: board.id, rowId, status: 'Does not exist' }, signal)).rejects.toThrow('Use one of these statuses');

      const binding = await service.bind({ viewId: board.id, rowId }, signal);
      const switched = new HyperBotsProjectTasks(async (event, payload) => {
        const reply = await request(event, payload);
        if (event !== 'GetCurrentWorkspaceSetting') return reply;
        const workspace = fromBinary(WorkspaceLatestPBSchema, reply.payload);
        workspace.workspaceId = 'different-workspace';
        return { ...reply, payload: toBinary(WorkspaceLatestPBSchema, workspace) };
      }, identity!.key);
      await expect(switched.update({ viewId: board.id, rowId, title: 'Unexpected' }, signal, binding.fingerprint)).rejects.toThrow('destination changed');
      const persisted = await service.search({ viewId: board.id, rowId }, signal);
      expect(persisted.tasks[0]?.title).toBe('Release published');
    } finally {
      await core.stop();
      fs.rmSync(support, { recursive: true, force: true, maxRetries: 4 });
    }
  });
});

it('keeps an existing Scout\'s tools when distribution tools arrive', () => {
  const settings = structuredClone(HYPER_BOTS_DEFAULT_SETTINGS); delete settings.projectDistributionVersion;
  settings.bots[0]!.tools = ['hypertask_search_tasks'];
  settings.bots[0]!.permissionLevel = 'full';
  const upgraded = hyperBotsWithProjectTools(settings);
  expect(upgraded.projectDistributionVersion).toBe(1);
  expect(upgraded.bots[0]!.tools).toEqual(['hypertask_search_tasks']);
  settings.bots[0]!.tools = ['outlook_list_events'];
  expect(hyperBotsWithProjectTools(settings).bots[0]!.tools).toEqual(['outlook_list_events']);
});

it('stores a model all-day end of next midnight as the last day, keeping its offset', () => {
  const day = { start: '2026-12-09T00:00:00+02:00', end: '2026-12-10T00:00:00+02:00', allDay: true };
  expect(hyperAllDayLastDay(day).end).toBe('2026-12-09T00:00:00+02:00');
  expect(hyperAllDayLastDay({ ...day, end: '2027-01-01T00:00:00Z' }).end).toBe('2026-12-31T00:00:00Z');
  for (const input of [{ ...day, allDay: false }, { ...day, end: '2026-12-10T09:00:00+02:00' }, { ...day, end: day.start }, { allDay: true, end: day.end }]) expect(hyperAllDayLastDay(input)).toBe(input);
});

it('matches a moved status by option name, not by board-specific option ids', () => {
  const status = create(FieldPBSchema, { id: 'status', name: 'Status', fieldType: FieldType.SingleSelect });
  const cell = (id: string, name: string) => JSON.stringify({ selectOptions: [{ id, name, color: 0 }] });
  expect(sameMovedValue(status, cell('Lkd2', 'To Do'), cell('gdqt', 'To Do'))).toBe(true);
  expect(sameMovedValue(status, cell('Lkd2', 'Doing'), cell('gdqt', 'To Do'))).toBe(false);
  expect(sameMovedValue(create(FieldPBSchema, { fieldType: FieldType.RichText }), 'a', 'b')).toBe(false);
});
