import { beforeEach, expect, it, vi } from 'vitest';
import { create } from '@bufbuild/protobuf';
import { ViewLayoutPB, ViewPBSchema, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { eventsMock, kvMock, kvStore, notificationsMock } from '../sidebar/test/mocks';
vi.mock('@/features/hyper-home/HyperGeneralProject', () => ({ ensureHyperGeneralProject: async () => ({ id: 'general-project' }) }));
vi.mock('@/backend/events', () => eventsMock());
vi.mock('@/backend/notifications', () => notificationsMock());
vi.mock('@/startup/kv', () => kvMock());
vi.mock('@/features/sidebar/stores/space-store', () => ({ sidebarSpace: { store: { getState: () => ({ isInitialized: true, currentSpace: { id: 'space' } }) }, actions: { workspaceId: 'workspace' } } }));
import * as events from '@/backend/events';
import { ensureHyperGeneralKanban } from './HyperGeneralKanban';
import { viewExtra } from '../view/view-ext';
const view = (id: string, marked = false, layout = ViewLayoutPB.Board, parentViewId = 'general-project') => create(ViewPBSchema, { id, parentViewId, name: 'Hyper-Kanban', layout, oneOfExtra: { case: 'extra', value: JSON.stringify({ ...(marked ? { hyper_general_kanban: true } : {}), other: 'kept' }) } });
let views: ViewPB[];
beforeEach(() => {
  vi.clearAllMocks(); for (const key of Object.keys(kvStore)) delete kvStore[key]; views = [];
  vi.mocked(events.FolderEventGetAllViews).mockImplementation(async () => ({ ok: true, value: { items: views } }) as never);
  vi.mocked(events.FolderEventCreateView).mockImplementation(async args => {
    expect(args).toMatchObject({ parentViewId: 'general-project', name: 'Hyper-Kanban', layout: ViewLayoutPB.Board, setAsCurrent: false, oneOfExtra: { case: 'extra', value: '{"hyper_general_kanban":true}' } });
    const created = view('created', true);
    views.push(created);
    return { ok: true, value: created };
  });
});
it('creates one marked board without opening it, preserving other extra', async () => {
  const [a, b] = await Promise.all([ensureHyperGeneralKanban('workspace'), ensureHyperGeneralKanban('workspace')]);
  expect(a.id).toBe(b.id); expect(events.FolderEventCreateView).toHaveBeenCalledOnce(); expect(events.FolderEventSetLatestView).not.toHaveBeenCalled();
  expect(viewExtra(a)).toMatchObject({ other: 'kept', hyper_general_kanban: true }); expect(kvStore['hyperGeneralKanbanViewId:workspace']).toBe('created');
});
it('reuses General’s board and ignores outside boards, unmarked boards and other layouts', async () => {
  views = [view('legacy', true, ViewLayoutPB.Board, 'space'), view('plain'), view('calendar', true, ViewLayoutPB.Calendar), view('general', true)];
  kvStore['hyperGeneralKanbanViewId:workspace'] = 'legacy';
  expect((await ensureHyperGeneralKanban('workspace')).id).toBe('general'); expect(events.FolderEventCreateView).not.toHaveBeenCalled();
});
