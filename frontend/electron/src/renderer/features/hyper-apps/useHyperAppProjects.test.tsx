// @vitest-environment happy-dom
import { create, toBinary } from '@bufbuild/protobuf';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CellPBSchema } from '@shared/protobuf/hyper-database2/cell_entities_pb';
import { ChecklistCellDataPBSchema } from '@shared/protobuf/hyper-database2/checklist_entities_pb';
import { DatabasePBSchema } from '@shared/protobuf/hyper-database2/database_entities_pb';
import { DateCellDataPBSchema } from '@shared/protobuf/hyper-database2/date_entities_pb';
import { FieldType, RepeatedFieldPBSchema } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { DatabaseNotification } from '@shared/protobuf/hyper-database2/notification_pb';
import { SelectOptionCellDataPBSchema } from '@shared/protobuf/hyper-database2/select_option_entities_pb';
import { DatabaseViewSettingPBSchema } from '@shared/protobuf/hyper-database2/setting_entities_pb';
import { FolderNotification } from '@shared/protobuf/hyper-folder/notification_pb';
import { RepeatedViewPBSchema, ViewLayoutPB, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { SubscribeObjectSchema } from '@shared/protobuf/hyper-notification/subject_pb';
import { useHomeStore } from '@/features/home/home-store';
import { hyperDatabaseBackend as backend } from '@/features/hyper-database/HyperDatabaseBackend';
import { tr } from '@/i18n';
import { useHyperAppProjects } from './useHyperAppProjects';

const view = (id: string, parentViewId: string, layout = ViewLayoutPB.Document, extra = {}) =>
  create(ViewPBSchema, { id, name: id, parentViewId, layout, oneOfExtra: { case: 'extra', value: JSON.stringify(extra) } });
const workspace = (workspaceId: string) => create(WorkspaceLatestPBSchema, { workspaceId });
const ok = <T,>(value: T) => Promise.resolve({ ok: true as const, value });
const listeners = new Set<Parameters<typeof backend.subscribe>[0]>();
let root: Root, data: ReturnType<typeof useHyperAppProjects>, status: string, locked: boolean;
let progress: number[], progressType: FieldType;
function Probe({ id }: { id?: string }) {
  data = useHyperAppProjects(id);
  return null;
}
async function select(id?: string) { await act(async () => root.render(<Probe id={id} />)); }
async function notify(source: string, ty: number, id: string) {
  await act(async () => {
    for (let i = 0; i < 8; i++) listeners.forEach(listener => listener(create(SubscribeObjectSchema, { source, ty, id })));
    await vi.advanceTimersByTimeAsync(200);
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  root = createRoot(document.createElement('div'));
  useHomeStore.setState({ workspaceSetting: workspace('demo') });
  status = 'Doing';
  locked = false;
  progress = [];
  progressType = FieldType.Number;
  const items = [
    view('space', 'demo', ViewLayoutPB.Document, { is_space: true }),
    view('General', 'space', ViewLayoutPB.Document, { hyper_general_project: true }),
    view('Release', 'space'), view('Design', 'space'), view('Notes', 'Release'),
    view('kanban', 'Release', ViewLayoutPB.Board), view('linked', 'Release', ViewLayoutPB.Board),
    view('plan', 'Design', ViewLayoutPB.Grid, { hyper_layout: 'gantt', hyper_gantt: { end_field_id: 'd', progress_field_id: 'work' } }),
    view('archive', 'space'), view('private', 'archive', ViewLayoutPB.Board),
  ];
  vi.spyOn(backend, 'subscribe').mockImplementation(listener => { listeners.add(listener); return () => listeners.delete(listener); });
  vi.spyOn(backend, 'allViews').mockImplementation(() => ok(create(RepeatedViewPBSchema, { items })));
  vi.spyOn(backend.views, 'getView').mockImplementation(id => {
    const found = items.find(item => item.id === id)!;
    return ok(id === 'archive' || (id === 'Release' && locked)
      ? create(ViewPBSchema, { ...found, oneOfIsLocked: { case: 'isLocked', value: true } }) : found);
  });
  vi.spyOn(backend, 'DatabaseEventGetDatabase').mockImplementation(({ value }) =>
    ok(create(DatabasePBSchema, { id: value === 'plan' ? 'design' : 'release', rows: [{ id: 'row' }, { id: 'blank' }] })));
  vi.spyOn(backend, 'DatabaseEventGetDatabaseSetting').mockImplementation(() => ok(create(DatabaseViewSettingPBSchema)));
  vi.spyOn(backend, 'DatabaseEventGetFields').mockImplementation(() => ok(create(RepeatedFieldPBSchema, { items: [
    { id: 't', fieldType: FieldType.RichText, isPrimary: true },
    { id: 's', name: 'Status', fieldType: FieldType.SingleSelect },
    { id: 'd', name: 'Launch', fieldType: FieldType.DateTime },
    { id: 'notes', fieldType: FieldType.RichText },
    { id: 'work', name: 'Coverage', fieldType: progressType },
  ] })));
  vi.spyOn(backend, 'DatabaseEventGetCell').mockImplementation(({ viewId, fieldId, rowId }) => {
    const value = progress[rowId === 'row' ? 0 : Number(rowId)];
    const data = fieldId === 'work' ? progressType === FieldType.Checklist
      ? toBinary(ChecklistCellDataPBSchema, create(ChecklistCellDataPBSchema, { percentage: value }))
      : new TextEncoder().encode(value?.toString() ?? '')
      : fieldId === 's' ? toBinary(SelectOptionCellDataPBSchema, create(SelectOptionCellDataPBSchema, { selectOptions: [{ name: status }] }))
      : fieldId === 'd' ? toBinary(DateCellDataPBSchema, create(DateCellDataPBSchema, { oneOfTimestamp: { case: 'timestamp', value: BigInt(+new Date(2026, 10, 17) / 1000) } }))
      : new TextEncoder().encode(rowId === 'blank' ? ' ' : viewId === 'plan' ? 'Design review' : 'Ship @[Sam](mailto:sam@example.com)');
    return ok(create(CellPBSchema, { data }));
  });
});
afterEach(() => {
  act(() => root.unmount());
  expect(listeners.size).toBe(0);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('discovers accessible projects, reads no standalone tasks, and isolates links by project ID', async () => {
  await select();
  expect(data.projects.map(item => item.name)).toEqual(['Design', 'Release']);
  expect(backend.views.getView).not.toHaveBeenCalledWith('Notes');
  expect(backend.DatabaseEventGetDatabase).not.toHaveBeenCalled();
  await select('Release');
  expect(data.tasks).toEqual([{ id: 'release:row', title: 'Ship Sam', status: 'Doing', done: false }]);
  expect(vi.mocked(backend.DatabaseEventGetCell).mock.calls.map(([cell]) => cell.fieldId)).toEqual(['t', 't', 's']);
  await select('Design');
  expect(data.tasks).toEqual([{ id: 'design:row', title: 'Design review', status: 'Doing', done: false, due: '2026-11-17' }]);
  await select('missing');
  expect(data).toMatchObject({ loading: false, tasks: [], error: tr('hyperApps.projectUnavailable') });
  await select();
  expect(data.tasks).toEqual([]);
  expect(data.error).toBeUndefined();
});

it('coalesces live updates, ignores read and unrelated events, and clears data after revoked access', async () => {
  await select('Release');
  status = 'Completed';
  await notify('Database', DatabaseNotification.DidFetchRow, 'row');
  await notify('Database', DatabaseNotification.DidUpdateCell, 'other:s');
  expect(data.tasks[0]?.done).toBe(false);
  await notify('Database', DatabaseNotification.DidUpdateCell, 'row:s');
  expect(data.tasks[0]?.done).toBe(true);
  expect(backend.DatabaseEventGetDatabase).toHaveBeenCalledTimes(4);
  locked = true;
  await notify('Workspace', FolderNotification.DidUpdateView, 'Release');
  expect(data.tasks).toEqual([]);
  expect(data.error).toBe(tr('hyperApps.projectUnavailable'));
});

it('does not publish a stale project read after switching projects or workspaces', async () => {
  let finish!: () => void;
  vi.mocked(backend.DatabaseEventGetDatabase).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ ok: true, value: create(DatabasePBSchema, { id: 'old', rows: [{ id: 'old' }] }) });
  }));
  await select('Release');
  expect(data.loading).toBe(true);
  await select('Design');
  await act(async () => finish());
  expect(data.tasks[0]?.title).toBe('Design review');
  vi.mocked(backend.allViews).mockImplementationOnce(() => ok(create(RepeatedViewPBSchema)));
  await act(async () => useHomeStore.setState({ workspaceSetting: workspace('other') }));
  expect(data).toMatchObject({ workspaceId: 'other', projects: [], tasks: [], error: tr('hyperApps.projectUnavailable') });
});

it('reports read failures and supports retry', async () => {
  vi.mocked(backend.DatabaseEventGetCell).mockRejectedValueOnce(new Error('offline'));
  await select('Release');
  expect(data).toMatchObject({ tasks: [], loading: false, error: tr('hyperApps.tasksUnavailable') });
  await act(async () => data.refresh());
  expect(data.error).toBeUndefined();
  expect(data.tasks).toHaveLength(1);
});

it('does not fetch again when a large sorted or filtered view publishes its read results', async () => {
  vi.mocked(backend.DatabaseEventGetDatabase).mockImplementation(({ value: id }) => {
    for (const ty of [DatabaseNotification.DidReorderRows, DatabaseNotification.DidUpdateViewRowsVisibility]) {
      listeners.forEach(listener => listener(create(SubscribeObjectSchema, { source: 'Database', id, ty })));
    }
    return ok(create(DatabasePBSchema, { id: 'release', rows: Array.from({ length: 50 }, (_, i) => ({ id: String(i) })) }));
  });
  await select('Release');
  await notify('Database', DatabaseNotification.DidReorderSingleRow, 'kanban');
  await act(async () => { await vi.advanceTimersByTimeAsync(500); });
  expect(data.tasks).toHaveLength(50);
  expect(backend.DatabaseEventGetDatabase).toHaveBeenCalledTimes(2); // One read per linked board.
  await notify('Database', DatabaseNotification.DidUpdateRow, 'kanban');
  expect(backend.DatabaseEventGetDatabase).toHaveBeenCalledTimes(4);
});

it.each([
  { kind: 'percentage', type: FieldType.Number, values: [1, 99, 100], expected: [false, false, true] },
  { kind: 'fraction', type: FieldType.Number, values: [0, 0.75, 1], expected: [false, false, true] },
  { kind: 'checklist', type: FieldType.Checklist, values: [0.2, 1, 0], expected: [false, true, false] },
])('keeps Gantt $kind completion in sync, even with a past due date and open status', async ({ type, values, expected }) => {
  progress = values;
  progressType = type;
  vi.mocked(backend.DatabaseEventGetDatabase).mockImplementation(() => ok(create(DatabasePBSchema, {
    id: 'design', rows: progress.map((_, i) => ({ id: String(i) })),
  })));
  await select('Design');
  expect(data.tasks.map(task => task.done)).toEqual(expected);
  expect(data.tasks[0]).toMatchObject({ status: 'Doing', due: '2026-11-17' });
  progress[0] = Math.max(...values);
  await notify('Database', DatabaseNotification.DidUpdateCell, '0:work');
  expect(data.tasks[0]?.done).toBe(true);
});

it('uses the single start date of a Gantt milestone as its due date without a progress field', async () => {
  const original = vi.mocked(backend.views.getView).getMockImplementation()!;
  vi.mocked(backend.views.getView).mockImplementation(id => id === 'plan'
    ? ok(view(id, 'Design', ViewLayoutPB.Grid, { hyper_layout: 'gantt', hyper_gantt: {
      start_field_id: 'd', end_field_id: null, progress_field_id: null,
    } }))
    : original(id));
  await select('Design');
  expect(data.tasks[0]).toMatchObject({ title: 'Design review', due: '2026-11-17', done: false });
});

it('includes Gantt progress and milestone dates when a linked Kanban already read the row', async () => {
  progress = [1];
  const original = vi.mocked(backend.views.getView).getMockImplementation()!;
  vi.mocked(backend.views.getView).mockImplementation(id => id === 'linked'
    ? ok(view(id, 'Release', ViewLayoutPB.Grid, { hyper_layout: 'gantt', hyper_gantt: { progress_field_id: 'work' } }))
    : original(id));
  await select('Release');
  expect(data.tasks).toHaveLength(1);
  expect(data.tasks[0]).toMatchObject({ id: 'release:row', title: 'Ship Sam', done: true, due: '2026-11-17' });
});
