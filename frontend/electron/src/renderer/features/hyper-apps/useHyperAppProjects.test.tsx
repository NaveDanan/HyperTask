// @vitest-environment happy-dom
import { create, toBinary } from '@bufbuild/protobuf';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CellPBSchema } from '@shared/protobuf/hyper-database2/cell_entities_pb';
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
  const items = [
    view('space', 'demo', ViewLayoutPB.Document, { is_space: true }),
    view('General', 'space', ViewLayoutPB.Document, { hyper_general_project: true }),
    view('Release', 'space'), view('Design', 'space'), view('Notes', 'Release'),
    view('kanban', 'Release', ViewLayoutPB.Board), view('linked', 'Release', ViewLayoutPB.Board),
    view('plan', 'Design', ViewLayoutPB.Grid, { hyper_layout: 'gantt', hyper_gantt: { end_field_id: 'd' } }),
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
  ] })));
  vi.spyOn(backend, 'DatabaseEventGetCell').mockImplementation(({ viewId, fieldId, rowId }) => {
    const data = fieldId === 's' ? toBinary(SelectOptionCellDataPBSchema, create(SelectOptionCellDataPBSchema, { selectOptions: [{ name: status }] }))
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
