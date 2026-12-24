import { disk } from './hyper-task-hub/HyperTaskHub.test-support';
import { HyperTaskHubService } from './hyper-task-hub/HyperTaskHubService';
import { HyperHubMirror } from './hyper-task-hub/HyperHubMirror';
import { hyperReadGeneralTaskSources } from './hyper-task-hub/HyperGeneralTaskSources';
import { RepeatedViewIdPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { fromBinary } from '@bufbuild/protobuf';
import { GetFieldPayloadPBSchema, RepeatedFieldPBSchema, TypeOptionChangesetPBSchema } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { SelectOptionPBSchema, SingleSelectTypeOptionPBSchema } from '@shared/protobuf/hyper-database2/select_option_entities_pb';
import { CellChangesetPBSchema, CellIdPBSchema, CellPBSchema } from '@shared/protobuf/hyper-database2/cell_entities_pb';
import { DateCellDataPBSchema } from '@shared/protobuf/hyper-database2/date_entities_pb';
import { CreateFieldPayloadPBSchema, FieldPBSchema, FieldType } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { HyperBotsStore } from './HyperBotsStore';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { create, toBinary } from '@bufbuild/protobuf';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DocumentDataPBSchema, DocumentTextPBSchema, OpenDocumentPayloadPBSchema } from '@shared/protobuf/hyper-document/entities_pb';
import { CreateViewPayloadPBSchema, RepeatedViewPBSchema, UpdateViewPayloadPBSchema, ViewIdPBSchema, ViewLayoutPB, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { SignUpPayloadPBSchema } from '@shared/protobuf/hyper-user/auth_pb';
import { AuthTypePB } from '@shared/protobuf/hyper-user/workspace_pb';
import { hyperGeneralKind } from '@shared/HyperGeneralProject';
import { hyperBotsReadIdentity } from './HyperBotsHub';
import { HyperBotsProjectCore } from './HyperBotsProjectCore';
import { HyperBotsProjectTasks } from './HyperBotsProjectTasks';
import { hyperBotsProjectTools } from './HyperBotsProjectTools';
import { hyperCoreWithGeneralKanban } from './HyperGeneralKanbanCore';
import { ensureHyperGeneralProjectCore } from './HyperGeneralProjectCore';
import { coreBinaryPath } from './core/binary';
import { CoreProcess } from './core/process';
import { Status } from './core/protocol';
const binary = coreBinaryPath(process.cwd(), false);
const signal = new AbortController().signal;
describe.skipIf(!fs.existsSync(binary))('native General distribution', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hyper-general-distribution-'));
  const nativeCore = new CoreProcess(binary);
  let core: HyperBotsProjectCore, tasks: HyperBotsProjectTasks, tools: ReturnType<typeof hyperBotsProjectTools>;
  let project: string, board: string, calendar: string, gantt: string, general: string, workspace: string;
  let failDelete = false, failDate = false;
  const legacyViewIds: string[] = [];
  beforeAll(async () => {
    await nativeCore.start(() => {});
    expect(await nativeCore.init({ root: directory, app_version: '0.11.8', custom_app_path: directory, origin_app_path: directory, device_id: 'hyper-general-test', platform: process.platform === 'win32' ? 'windows' : process.platform, authenticator_type: 0,
      hypertask_cloud_config: { base_url: '', ws_base_url: '', gotrue_url: '' }, envs: {} })).toBe(0);
    expect((await nativeCore.request('SignUp', toBinary(SignUpPayloadPBSchema, create(SignUpPayloadPBSchema, { email: 'general@hypertask.test', name: 'Owner', password: 'Local!@123456', authType: AuthTypePB.Local, deviceId: 'hyper-general-test' })))).status).toBe(Status.Ok);
    const request = hyperCoreWithGeneralKanban(nativeCore.request.bind(nativeCore));
    const identity = await hyperBotsReadIdentity(request);
    core = new HyperBotsProjectCore(request, identity!.key, signal); workspace = await core.pin();
    tasks = new HyperBotsProjectTasks((event, payload) => (failDelete && event === 'DeleteRows') || (failDate && event === 'UpdateDateCell')
      ? Promise.resolve({ status: Status.Internal, payload: new Uint8Array() }) : request(event, payload), identity!.key);
    tools = hyperBotsProjectTools(tasks);
    const legacy = new HyperBotsProjectCore(nativeCore.request.bind(nativeCore), identity!.key, signal);
    for (const [layout, marker, name] of [[ViewLayoutPB.Board, 'hyper_general_kanban', 'Hyper-Kanban'], [ViewLayoutPB.Calendar, 'hyper_general_calendar', 'Hyper-Event']] as const) {
      legacyViewIds.push((await legacy.write('CreateView', ViewPBSchema, CreateViewPayloadPBSchema, { parentViewId: workspace, layout, name, oneOfExtra: { case: 'extra', value: JSON.stringify({ [marker]: true, retained: 'legacy-extra' }) } })).id);
    }
    general = (await ensureHyperGeneralProjectCore(core, workspace)).id;
    project = (await core.write('CreateView', ViewPBSchema, CreateViewPayloadPBSchema, { parentViewId: workspace, name: 'Release project', layout: ViewLayoutPB.Document })).id;
  });
  afterAll(async () => { await nativeCore.stop(); fs.rmSync(directory, { recursive: true, force: true, maxRetries: 4 }); });
  const run = async (name: string, input: unknown) => {
    const tool = tools.find(tool => tool.name === name)!; const args = tool.parse(input); const binding = await tool.bind!(args, signal);
    return tool.run(args, signal, binding.fingerprint);
  };
  it('creates a project with an initial document and all native child layouts through the real core', async () => {
    const input = { name: 'Bot-created project', description: 'Owner-provided project description', icon: '🚀', views: ['kanban', 'gantt', 'calendar'] };
    const result = await run('hypertask_create_project', input) as { projectId: string; created: boolean; views: { viewId: string; kind: string }[] };
    expect(result.created).toBe(true); expect(result.views.map(item => item.kind)).toEqual(['kanban', 'gantt', 'calendar']);
    const project = await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: result.projectId });
    expect(project.parentViewId).not.toBe(general);
    expect(project.oneOfIcon.value?.value).toBe('🚀');
    const description = await core.read('GetDocumentText', DocumentTextPBSchema, OpenDocumentPayloadPBSchema, { documentId: project.id });
    expect(description.text).toContain(input.description);
    for (const child of result.views) expect((await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: child.viewId })).parentViewId).toBe(project.id);
    expect(await run('hypertask_create_project', input)).toMatchObject({ created: false, duplicate: true, existingProjects: [{ projectId: project.id }] });
    expect((await core.read('GetDocumentText', DocumentTextPBSchema, OpenDocumentPayloadPBSchema, { documentId: project.id })).text).toBe(description.text);
  });
  it('seeds General as a real document and respects edited content and title on later ensures', async () => {
    const all = await core.read('GetAllViews', RepeatedViewPBSchema);
    expect(all.items.filter(view => legacyViewIds.includes(view.id)).map(view => view.parentViewId)).toEqual([general, general]);
    for (const view of all.items.filter(view => legacyViewIds.includes(view.id))) expect(JSON.parse(view.oneOfExtra.value!)).toMatchObject({ retained: 'legacy-extra' });
    const document = await core.read('OpenDocument', DocumentDataPBSchema, OpenDocumentPayloadPBSchema, { documentId: general });
    expect(Object.values(document.meta!.textMap).join(' ')).toContain('Hyper-Bot');
    const text = await core.read('GetDocumentText', DocumentTextPBSchema, OpenDocumentPayloadPBSchema, { documentId: general });
    expect(text.text).toContain('General shows the tasks');
    await core.writeVoid('UpdateView', UpdateViewPayloadPBSchema, { viewId: general, oneOfName: { case: 'name', value: 'Shared work' } });
    expect((await ensureHyperGeneralProjectCore(core, workspace)).name).toBe('Shared work');
    expect(await core.read('OpenDocument', DocumentDataPBSchema, OpenDocumentPayloadPBSchema, { documentId: general })).toEqual(document);
  });
  it('creates and discovers project views with native Gantt extras, and excludes renamed General', async () => {
    for (const kind of ['board', 'gantt', 'calendar'] as const) {
      expect(await run('hypertask_create_project_view', { projectId: project, kind })).toMatchObject({ created: true, projectId: project, kind });
      expect(await run('hypertask_create_project_view', { projectId: project, kind })).toMatchObject({ created: false });
    }
    const projects = await tasks.listProjects({}, signal);
    const release = projects.projects.find(item => item.projectId === project)!;
    board = release.views.find(view => view.kind === 'board')!.viewId;
    gantt = release.views.find(view => view.kind === 'gantt')!.viewId;
    calendar = release.views.find(view => view.kind === 'calendar')!.viewId;
    expect(release.views.map(view => view.kind).sort()).toEqual(['board', 'calendar', 'gantt']);
    expect(projects.projects.some(item => item.projectId === general)).toBe(false);
    expect(await run('hypertask_list_projects', { query: 'Release' })).toMatchObject({ projects: [{ projectId: project, views: expect.arrayContaining([expect.objectContaining({ viewId: calendar, path: expect.stringContaining('Release project') })]) }] });
  });
  it('moves a General task to project Gantt and preserves source email context and verified assignees', async () => {
    const sourceRow = (await tasks.bind({ title: 'פגישת שחרור', source: { subject: 'Release mail', id: 'outlook-message' } }, signal)).card?.find(row => row.label === 'Source email');
    expect(sourceRow?.value).toBe('\u200E\u2068Release mail\u2069\nMessage ID: outlook-message');
    const created = await tasks.create({ title: 'פגישת שחרור', description: 'Release notes', assignees: [{ name: 'Maya', email: 'maya@hypertask.test' }], source: { subject: 'Release mail', id: 'outlook-message' } }, signal);
    const input = { viewId: created.viewId, rowId: created.task.rowId, targetViewId: gantt };
    const binding = await tasks.bindMoveTask(input, signal);
    expect(binding.card?.find(row => row.label === 'From')?.value).toBe('\u200E\u2068Shared work\u2069 / \u2068Hyper-Kanban\u2069');
    expect(binding.card?.find(row => row.label === 'To')?.value).toContain('\u2068Release project\u2069');
    expect(binding.card?.find(row => row.label === 'Task')?.value).toBe('\u200E\u2068פגישת שחרור\u2069');
    expect(await run('hypertask_move_task', input)).toMatchObject({ moved: true, mode: 'move', viewId: gantt, task: { title: 'פגישת שחרור', description: expect.stringContaining('Message ID: outlook-message'), assignees: [{ name: 'Maya', email: 'maya@hypertask.test' }] } });
    expect((await tasks.search({ viewId: created.viewId, rowId: created.task.rowId }, signal)).tasks).toEqual([]);
  });
  it('preserves custom statuses and scheduled Gantt dates when moving to another project Gantt', async () => {
    const fields = await core.read('GetFields', RepeatedFieldPBSchema, GetFieldPayloadPBSchema, { viewId: board });
    const field = fields.items.find(field => field.name === 'Status')!;
    const options = fromBinary(SingleSelectTypeOptionPBSchema, field.typeOptionData);
    options.options.push(create(SelectOptionPBSchema, { id: 'release-review', name: 'Release review' }));
    await core.writeVoid('UpdateFieldTypeOption', TypeOptionChangesetPBSchema, { viewId: board, fieldId: field.id, typeOptionData: toBinary(SingleSelectTypeOptionPBSchema, options) });
    const task = await tasks.create({ viewId: board, title: 'Review release', status: 'Release review' }, signal);
    expect(await run('hypertask_move_task', { viewId: board, rowId: task.task.rowId, targetViewId: gantt })).toMatchObject({ moved: true, task: { status: 'Release review' } });
    const target = await core.write('CreateView', ViewPBSchema, CreateViewPayloadPBSchema, { parentViewId: project, name: 'Second Gantt', layout: ViewLayoutPB.Grid, oneOfExtra: { case: 'extra', value: '{"hyper_layout":"gantt"}' } });
    const dated = await tasks.create({ viewId: gantt, title: 'Scheduled release', startDate: '2026-12-10', endDate: '2026-12-12' }, signal);
    expect(await run('hypertask_move_task', { viewId: gantt, rowId: dated.task.rowId, targetViewId: target.id })).toMatchObject({ moved: true, task: { startDate: '2026-12-10', endDate: '2026-12-12' } });
  });
  it('uses the native calendar settings to create, search, update and move events without sending invitations', async () => {
    expect(await run('hypertask_create_event', { title: 'פגישה', description: 'Discuss launch', start: '2026-12-03T10:00:00+02:00', end: '2026-12-03T11:00:00+02:00', source: { subject: 'Planning mail', id: 'mail-event' } })).toMatchObject({ event: { title: 'פגישה', start: '2026-12-03T08:00:00.000Z' } });
    const found = await tasks.searchEvents({ query: 'פגישה' }, signal), rowId = found.events[0]!.rowId;
    expect(await run('hypertask_search_events', { rowId })).toMatchObject({ events: [{ title: 'פגישה' }] });
    expect(await run('hypertask_list_calendars', {})).toMatchObject({ calendars: expect.arrayContaining([expect.objectContaining({ general: true }), expect.objectContaining({ viewId: calendar, projectId: project })]) });
    expect(await run('hypertask_update_event', { rowId, title: 'Launch meeting', start: '2026-12-04T08:00:00Z', end: '2026-12-04T09:00:00Z' })).toMatchObject({ event: { title: 'Launch meeting', start: '2026-12-04T08:00:00.000Z' } });
    expect(await run('hypertask_move_event', { rowId, targetViewId: calendar })).toMatchObject({ moved: true, viewId: calendar, event: { title: 'Launch meeting', description: expect.stringContaining('mail-event'), start: '2026-12-04T08:00:00.000Z' } });
    expect((await tasks.searchEvents({ rowId }, signal)).events).toEqual([]);
    expect((await tasks.searchEvents({ query: 'Launch meeting' }, signal)).events).toMatchObject([{ viewId: calendar, generalOwn: false }]);
  });
  it('keeps the date of an event that starts and ends at the same moment, such as a one-day all-day event', async () => {
    const day = await tasks.createEvent({ viewId: calendar, title: 'Holiday', start: '2026-12-07T00:00:00Z', end: '2026-12-08T00:00:00Z', allDay: true }, signal);
    expect(day.event).toMatchObject({ start: '2026-12-07T00:00:00.000Z', end: '2026-12-07T00:00:00.000Z', allDay: true });
    const moment = await tasks.createEvent({ viewId: calendar, title: 'Reminder', start: '2026-12-07T09:00:00Z', end: '2026-12-07T09:00:00Z' }, signal);
    expect(moment.event).toMatchObject({ start: '2026-12-07T09:00:00.000Z', end: '2026-12-07T09:00:00.000Z', allDay: false });
    // A ranged event changed to start and end at the same moment keeps no end from before.
    const ranged = await tasks.createEvent({ viewId: calendar, title: 'Workshop', start: '2026-12-08T09:00:00Z', end: '2026-12-08T11:00:00Z' }, signal);
    expect(ranged.event).toMatchObject({ start: '2026-12-08T09:00:00.000Z', end: '2026-12-08T11:00:00.000Z' });
    const shortened = await tasks.updateEvent({ viewId: calendar, rowId: ranged.event.rowId, start: '2026-12-08T10:00:00Z', end: '2026-12-08T10:00:00Z' }, signal);
    expect(shortened.event).toMatchObject({ start: '2026-12-08T10:00:00.000Z', end: '2026-12-08T10:00:00.000Z' });
    expect((await tasks.searchEvents({ viewId: calendar, rowId: ranged.event.rowId }, signal)).events).toMatchObject([{ start: '2026-12-08T10:00:00.000Z', end: '2026-12-08T10:00:00.000Z' }]);
    const dateField = (await core.read('GetFields', RepeatedFieldPBSchema, GetFieldPayloadPBSchema, { viewId: calendar })).items.find(field => field.fieldType === FieldType.DateTime)!;
    const cell = fromBinary(DateCellDataPBSchema, (await core.read('GetCell', CellPBSchema, CellIdPBSchema, { viewId: calendar, rowId: ranged.event.rowId, fieldId: dateField.id })).data);
    expect(cell.oneOfEndTimestamp.value).toBeUndefined();
    expect(cell).toMatchObject({ isRange: false, oneOfTimestamp: { value: BigInt(Date.parse('2026-12-08T10:00:00Z') / 1000) } });
  });
  it('keeps the task source and reports both receipts when source deletion fails', async () => {
    const created = await tasks.create({ title: 'Retain me' }, signal);
    failDelete = true;
    try {
      expect(await run('hypertask_move_task', { rowId: created.task.rowId, targetViewId: board })).toMatchObject({ moved: false, partial: true, sourceRowId: created.task.rowId, destinationViewId: board, destinationRowId: expect.any(String) });
      expect((await tasks.search({ rowId: created.task.rowId }, signal)).tasks).toHaveLength(1);
      expect((await tasks.search({ viewId: board, query: 'Retain me' }, signal)).tasks).toHaveLength(1);
    } finally { failDelete = false; }
  });
  it('keeps event sources on partial moves and gives the destination row ID on a date write failure', async () => {
    const created = await tasks.createEvent({ title: 'Keep event', start: '2026-12-05T08:00:00Z' }, signal);
    failDelete = true;
    try { expect(await run('hypertask_move_event', { rowId: created.event.rowId, targetViewId: calendar })).toMatchObject({ moved: false, partial: true, sourceRowId: created.event.rowId, destinationViewId: calendar, destinationRowId: expect.any(String) }); }
    finally { failDelete = false; }
    expect((await tasks.searchEvents({ rowId: created.event.rowId }, signal)).events).toHaveLength(1);
    failDate = true;
    try { await expect(run('hypertask_create_event', { viewId: calendar, title: 'Unconfirmed dates', start: '2026-12-06T08:00:00Z' })).rejects.toThrow(/Event row .+ is saved.*dates could not be confirmed/); }
    finally { failDate = false; }
  });
  it('assigns a synced task once and retains its aggregate card without duplicating destination mirrors', async () => {
    const created = await tasks.create({ title: 'Synced mail task' }, signal);
    const field = await core.write('CreateField', FieldPBSchema, CreateFieldPayloadPBSchema, { viewId: created.viewId, fieldType: FieldType.RichText, oneOfFieldName: { case: 'fieldName', value: 'HyperTask Hub origin' } });
    await core.writeVoid('UpdateCell', CellChangesetPBSchema, { viewId: created.viewId, rowId: created.task.rowId, fieldId: field.id, cellChangeset: 'a'.repeat(64) });
    const input = { viewId: created.viewId, rowId: created.task.rowId, targetViewId: board };
    const assignmentResult = await tasks.moveTask(input, signal);
    if (!assignmentResult.moved) throw new Error(assignmentResult.message);
    expect(assignmentResult).toMatchObject({ moved: true, mode: 'project-assignment', sourceRetained: true });
    expect(await run('hypertask_move_task', input)).toMatchObject({ moved: true, mode: 'project-assignment', sourceRetained: true });
    expect((await tasks.search({ viewId: board, query: 'Synced mail task' }, signal)).tasks).toHaveLength(1);
    expect((await tasks.search({ query: 'Synced mail task' }, signal)).tasks).toMatchObject([{ viewId: board, generalOwn: false }]);
  });
  it('refuses General as a project target, same-database moves, stale approvals and invalid dates', async () => {
    await expect(run('hypertask_create_project_view', { projectId: general, kind: 'board' })).rejects.toThrow('dedicated top-level project');
    const task = await tasks.create({ viewId: board, title: 'Same database' }, signal);
    await expect(run('hypertask_move_task', { viewId: board, rowId: task.task.rowId, targetViewId: board })).rejects.toThrow('share a database');
    const binding = await tasks.bindMoveTask({ viewId: board, rowId: task.task.rowId, targetViewId: gantt }, signal);
    await tasks.update({ viewId: board, rowId: task.task.rowId, title: 'Edited while awaiting approval' }, signal);
    await expect(tasks.moveTask({ viewId: board, rowId: task.task.rowId, targetViewId: gantt }, signal, binding.fingerprint)).rejects.toThrow('changed since approval');
    await expect(run('hypertask_create_event', { title: 'Bad range', start: '2026-12-06T09:00:00Z', end: '2026-12-06T08:00:00Z' })).rejects.toThrow('end must be');
    await expect(run('hypertask_search_events', { viewId: board })).rejects.toThrow('native calendar');
    const event = await tasks.createEvent({ title: 'Same calendar', viewId: calendar, start: '2026-12-06T08:00:00Z' }, signal);
    await expect(run('hypertask_move_event', { viewId: calendar, rowId: event.event.rowId, targetViewId: calendar })).rejects.toThrow('share a database');
    await expect(run('hypertask_update_event', { viewId: calendar, rowId: 'missing', title: 'Cannot update' })).rejects.toThrow('no longer');
    const all = await core.read('GetAllViews', RepeatedViewPBSchema);
    expect(all.items.filter(view => hyperGeneralKind(view) === 'project')).toHaveLength(1);
  });
  it('General searches include unsynced project tasks and calendar events with their source project', async () => {
    const task = await tasks.create({ viewId: board, title: 'Automatic aggregate task' }, signal);
    await tasks.createEvent({ viewId: calendar, title: 'Automatic aggregate meeting', start: '2026-12-10T08:00:00Z' }, signal);
    expect(await tasks.search({ query: 'Automatic aggregate' }, signal)).toMatchObject({ tasks: [{ rowId: task.task.rowId, viewId: board, project: { id: project, name: 'Release project' }, generalOwn: false }] });
    expect(await tasks.searchEvents({ query: 'Automatic aggregate' }, signal)).toMatchObject({ events: [{ viewId: calendar, project: { id: project, name: 'Release project' }, generalOwn: false }] });
  });
  it('automatically syncs unsynced project tasks without Hub setup, deduplicates moves, and writes Home status changes back', async () => {
    const request = hyperCoreWithGeneralKanban(nativeCore.request.bind(nativeCore));
    const identity = await hyperBotsReadIdentity(request);
    const storage = disk(), store = storage.open(identity!.key, workspace);
    const hub = new HyperTaskHubService(store, { accountId: identity!.key, workspaceId: workspace, generation: 1,
      validate: async () => true, queries: () => [], changed: () => {}, openExternal: async () => {},
      mirror: new HyperHubMirror(request, identity!.key, workspace),
      automaticSources: signal => hyperReadGeneralTaskSources(request, identity!.key, workspace, signal, 'Asia/Jerusalem'),
      updateNativeTask: (record, update, signal) => {
        if (record.openTarget?.kind !== 'hypertask' || !record.openTarget.viewId || !record.openTarget.rowId) throw new Error('Missing source');
        return tasks.updateFromGeneral(record.openTarget.viewId, record.openTarget.rowId, update, signal).then(() => {});
      },
    });
    try {
      const created = await tasks.create({ title: 'Move then aggregate exactly once' }, signal);
      const moved = await tasks.moveTask({ rowId: created.task.rowId, targetViewId: board }, signal);
      expect(moved).toMatchObject({ moved: true, sourceRetained: false, visibleInGeneral: true });
      const event = await tasks.createEvent({ title: 'Move calendar exactly once', start: '2026-12-10T08:00:00Z' }, signal);
      expect(await tasks.moveEvent({ rowId: event.event.rowId, targetViewId: calendar }, signal)).toMatchObject({ moved: true, visibleInGeneral: true });
      await hub.refresh({ scopeGeneration: 1, expectedRevision: store.current.revision });
      expect(hub.snapshot().settings.setupComplete).toBe(false);
      await hub.refresh({ scopeGeneration: 1, expectedRevision: store.current.revision });
      const cards = await tasks.search({ viewId: created.viewId, query: 'Move then aggregate exactly once' }, signal, undefined, false);
      expect(cards.tasks).toHaveLength(1);
      expect(cards.tasks[0]!.rowId).not.toBe(created.task.rowId);
      expect((await tasks.search({ query: 'Move then aggregate exactly once' }, signal)).tasks).toMatchObject([{ viewId: board, generalOwn: false }]);
      expect((await tasks.searchEvents({ query: 'Move calendar exactly once' }, signal)).events).toMatchObject([{ viewId: calendar, generalOwn: false }]);
      await tasks.update({ viewId: created.viewId, rowId: cards.tasks[0]!.rowId, status: 'Done' }, signal);
      await hub.syncKanban('kanban');
      expect((await tasks.search({ viewId: board, query: 'Move then aggregate exactly once' }, signal)).tasks).toMatchObject([{ status: 'Done' }]);
      await hub.refresh({ scopeGeneration: 1, expectedRevision: store.current.revision });
      const projectTask = (await tasks.search({ viewId: board, query: 'Move then aggregate exactly once' }, signal)).tasks[0]!;
      await tasks.update({ viewId: board, rowId: projectTask.rowId, status: 'To Do' }, signal);
      await hub.refresh({ scopeGeneration: 1, expectedRevision: store.current.revision });
      expect((await tasks.search({ viewId: created.viewId, query: 'Move then aggregate exactly once' }, signal, undefined, false)).tasks).toMatchObject([{ status: 'To Do' }]);
    } finally { hub.close(); storage.cleanup(); }
  });
  it('removes managed native cards and bot results after a project loses access', async () => {
    const created = await tasks.createProject({ name: 'Restricted aggregate project', views: ['kanban'] }, signal);
    if (!created.created || !created.views || !created.projectId) throw new Error('Project not created');
    const viewId = created.views[0]!.viewId;
    await tasks.create({ viewId, title: 'Access checked aggregate task' }, signal);
    let denied = false;
    const nativeRequest = hyperCoreWithGeneralKanban(nativeCore.request.bind(nativeCore));
    const request = async (event: string, payload: Uint8Array) => {
      if (denied && event === 'GetView' && fromBinary(ViewIdPBSchema, payload).value === created.projectId) throw new Error('Access denied');
      return nativeRequest(event, payload);
    };
    const identity = await hyperBotsReadIdentity(request), storage = disk(), store = storage.open(identity!.key, workspace);
    const hub = new HyperTaskHubService(store, { accountId: identity!.key, workspaceId: workspace, generation: 1,
      validate: async () => true, queries: () => [], changed: () => {}, openExternal: async () => {},
      mirror: new HyperHubMirror(request, identity!.key, workspace),
      automaticSources: signal => hyperReadGeneralTaskSources(request, identity!.key, workspace, signal, 'Asia/Jerusalem'),
    });
    try {
      await hub.refresh({ scopeGeneration: 1, expectedRevision: store.current.revision });
      const generalId = (await core.read('GetAllViews', RepeatedViewPBSchema)).items.find(view => hyperGeneralKind(view) === 'kanban')!.id;
      expect((await tasks.search({ viewId: generalId, query: 'Access checked aggregate task' }, signal, undefined, false)).tasks).toHaveLength(1);
      denied = true;
      await hub.refresh({ scopeGeneration: 1, expectedRevision: store.current.revision });
      expect((await tasks.search({ viewId: generalId, query: 'Access checked aggregate task' }, signal, undefined, false)).tasks).toEqual([]);
      expect((await new HyperBotsProjectTasks(request, identity!.key).search({ query: 'Access checked aggregate task' }, signal)).tasks).toEqual([]);
    } finally { hub.close(); storage.cleanup(); }
  });
  it('excludes a real trashed project calendar and its events from General', async () => {
    const temporary = await tasks.createProject({ name: 'Temporary aggregate project', views: ['calendar'] }, signal);
    if (!temporary.created || !temporary.views || !temporary.projectId) throw new Error('Project not created');
    const calendarId = temporary.views.find(view => view.kind === 'calendar')!.viewId;
    await tasks.createEvent({ viewId: calendarId, title: 'Trashed calendar event', start: '2026-12-10T08:00:00Z' }, signal);
    expect((await tasks.searchEvents({ query: 'Trashed calendar event' }, signal)).events).toHaveLength(1);
    await core.writeVoid('DeleteView', RepeatedViewIdPBSchema, { items: [temporary.projectId] });
    expect((await tasks.searchEvents({ query: 'Trashed calendar event' }, signal)).events).toEqual([]);
  });
  it('strictly parses every distribution tool and refuses stale workspace bindings for read discovery', async () => {
    const args: Record<string, unknown> = {
      hypertask_list_projects: {}, hypertask_create_project_view: { projectId: project, kind: 'board' }, hypertask_move_task: { rowId: 'task', targetViewId: board },
      hypertask_list_calendars: {}, hypertask_search_events: {}, hypertask_create_event: { title: 'Event', start: '2026-12-06T08:00:00Z' }, hypertask_update_event: { rowId: 'event', title: 'Edit' }, hypertask_move_event: { rowId: 'event', targetViewId: calendar },
    };
    for (const [name, input] of Object.entries(args)) expect(() => tools.find(tool => tool.name === name)!.parse({ ...input as object, injected: true })).toThrow();
    await expect(tasks.listProjects({}, signal, 'another-workspace')).rejects.toThrow('workspace changed');
    await expect(tasks.listCalendars({}, signal, 'another-workspace')).rejects.toThrow('workspace changed');
    await expect(tasks.searchEvents({}, signal, 'stale')).rejects.toThrow('changed since approval');
  });
});

it('seeds the editable distribution skill once and respects its deletion', () => {
  const store = new HyperBotsStore(null); store.seedHyperDistributionSkill();
  expect(store.assets()).toMatchObject([{ name: 'Hyper Distribute from General', kind: 'skill', scope: { kind: 'global' } }, { name: 'Hyper New Shared Project', kind: 'skill' }]);
  const asset = store.assets()[0]!;
  store.saveAssets([{ ...asset, instructions: 'Owner customization' }]); store.seedHyperDistributionSkill();
  expect(store.assets()[0]!.instructions).toBe('Owner customization');
  store.saveAssets([]); store.seedHyperDistributionSkill(); expect(store.assets()).toEqual([]);
});
