import { beforeEach, expect, it, vi } from 'vitest';
import { create } from '@bufbuild/protobuf';
import { ViewLayoutPB, ViewPBSchema, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { eventsMock, kvMock, kvStore, notificationsMock } from '../sidebar/test/mocks';
vi.mock('@/backend/events', () => eventsMock());
vi.mock('@/backend/notifications', () => notificationsMock());
vi.mock('@/startup/kv', () => kvMock());
vi.mock('@/features/sidebar/stores/space-store', () => ({ sidebarSpace: { store: { getState: () => ({ isInitialized: true, currentSpace: { id: 'space' } }) }, actions: { workspaceId: 'workspace' } } }));
import * as events from '@/backend/events';
import { ensureHyperGeneralProject, hyperGeneralPageLinks } from './HyperGeneralProject';
let views: ViewPB[];
beforeEach(() => {
  vi.clearAllMocks(); views = []; for (const key of Object.keys(kvStore)) delete kvStore[key];
  vi.mocked(events.FolderEventGetAllViews).mockImplementation(async () => ({ ok: true, value: { items: views } }) as never);
  vi.mocked(events.FolderEventCreateView).mockImplementation(async input => {
    // The main guard owns cross-process idempotency; this fake simulates its receipt.
    let view = views.find(view => view.oneOfExtra.value?.includes('hyper_general_project'));
    if (!view) { view = create(ViewPBSchema, { id: 'general', name: input.name, layout: input.layout, parentViewId: input.parentViewId, oneOfExtra: input.oneOfExtra }); views.push(view); }
    return { ok: true, value: view };
  });
});
it('shares pending ensures, seeds a document, caches the canonical ID, and never opens it', async () => {
  const [a, b] = await Promise.all([ensureHyperGeneralProject('workspace'), ensureHyperGeneralProject('workspace')]);
  expect(a.id).toBe(b.id); expect(events.FolderEventCreateView).toHaveBeenCalledOnce();
  expect(events.FolderEventCreateView).toHaveBeenCalledWith(expect.objectContaining({ layout: ViewLayoutPB.Document, parentViewId: 'space', setAsCurrent: false, initialData: expect.any(Uint8Array) }));
  expect(kvStore['hyperGeneralProjectViewId:workspace']).toBe('general');
});
it('links the Home widgets under a legacy parent alongside other General pages', () => {
  const board = create(ViewPBSchema, { id: 'legacy-board', name: 'Renamed board', parentViewId: 'legacy-parent', layout: ViewLayoutPB.Board,
    oneOfExtra: { case: 'extra', value: '{"hyper_general_kanban":true}' } });
  const calendar = create(ViewPBSchema, { id: 'legacy-calendar', name: 'Hyper-Event', parentViewId: 'legacy-parent', layout: ViewLayoutPB.Calendar,
    oneOfExtra: { case: 'extra', value: '{"hyper_general_calendar":true}' } });
  const duplicate = create(ViewPBSchema, { ...board, id: 'other-board', parentViewId: 'general' });
  const page = create(ViewPBSchema, { id: 'notes', parentViewId: 'general' });
  const unrelated = create(ViewPBSchema, { id: 'other-page', parentViewId: 'legacy-parent' });
  kvStore['hyperGeneralKanbanViewId:workspace'] = board.id;
  kvStore['hyperGeneralCalendarViewId:workspace'] = 'stale-id';

  expect(hyperGeneralPageLinks([duplicate, unrelated, page, calendar, board], 'general', 'workspace')).toEqual([board, calendar, page]);
});

it('respects renamed marked pages, ignores names and stale cached IDs, and retries backend failures', async () => {
  views = [create(ViewPBSchema, { id: 'ordinary', name: 'General' }), create(ViewPBSchema, { id: 'renamed', name: 'Shared work', parentViewId: 'space', oneOfExtra: { case: 'extra', value: '{"hyper_general_project":true}' } })];
  kvStore['hyperGeneralProjectViewId:workspace'] = 'ordinary';
  expect((await ensureHyperGeneralProject('workspace')).name).toBe('Shared work');
  expect(kvStore['hyperGeneralProjectViewId:workspace']).toBe('renamed');
  vi.mocked(events.FolderEventGetAllViews).mockResolvedValueOnce({ ok: false, error: { msg: 'Unavailable' } } as never);
  await expect(ensureHyperGeneralProject('workspace')).rejects.toThrow('Unavailable');
  expect((await ensureHyperGeneralProject('workspace')).id).toBe('renamed');
});
