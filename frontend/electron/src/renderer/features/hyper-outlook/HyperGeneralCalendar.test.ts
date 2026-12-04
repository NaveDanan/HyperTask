import { beforeEach, expect, it, vi } from 'vitest';
import { create } from '@bufbuild/protobuf';
import { ViewLayoutPB, ViewPBSchema, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { eventsMock, kvMock, kvStore, notificationsMock } from '../sidebar/test/mocks';
const state = vi.hoisted(() => ({ space: { id: 'space' } as { id: string } | null, workspaceId: 'workspace', userId: 1n as bigint | null }));
vi.mock('@/features/hyper-home/HyperGeneralProject', () => ({ ensureHyperGeneralProject: async () => ({ id: 'general-project' }) }));
vi.mock('@/backend/events', () => eventsMock());
vi.mock('@/backend/notifications', () => notificationsMock());
vi.mock('@/startup/kv', () => kvMock());
vi.mock('@/features/sidebar/stores/space-store', () => ({ sidebarSpace: { store: { getState: () => ({ isInitialized: true, currentSpace: state.space }) }, actions: { get workspaceId() { return state.workspaceId; }, get userProfile() { return state.userId === null ? null : { id: state.userId }; } } } }));
import * as events from '@/backend/events';
import { favoriteActions, useFavoriteStore } from '../sidebar/stores/favorite-store';
import { ensureHyperGeneralCalendar, hyperGeneralCalendarUnpinnedKey } from './HyperGeneralCalendar';
import { viewExtra } from '../view/view-ext';

const view = (id: string, marked = false, extra: Record<string, unknown> = {}) => create(ViewPBSchema, {
  id,
  name: 'General calendar',
  layout: ViewLayoutPB.Calendar,
  oneOfExtra: { case: 'extra', value: JSON.stringify({ ...(marked ? { hyper_general_calendar: true } : {}), other: 'kept', ...extra }) },
});
let views: ViewPB[], favorites: ViewPB[];
beforeEach(() => {
  vi.clearAllMocks(); state.space = { id: 'space' }; state.workspaceId = 'workspace'; state.userId = 1n; for (const key of Object.keys(kvStore)) delete kvStore[key]; views = []; favorites = [];
  useFavoriteStore.setState({ views: [], pinnedViews: [], unpinnedViews: [], isLoading: false });
  vi.mocked(events.FolderEventGetAllViews).mockImplementation(async () => ({ ok: true, value: { items: views } }) as never);
  vi.mocked(events.FolderEventCreateView).mockImplementation(async args => { const created = view('created'); views.push(created); expect(args).toMatchObject({ parentViewId: 'general-project', layout: ViewLayoutPB.Calendar, setAsCurrent: false }); return { ok: true, value: created }; });
  vi.mocked(events.FolderEventUpdateView).mockImplementation(async args => {
    const item = views.find(v => v.id === args.viewId)!;
    if (args.oneOfExtra?.case === 'extra') item.oneOfExtra = args.oneOfExtra;
    if (args.oneOfName?.case === 'name') item.name = args.oneOfName.value;
    if (args.oneOfIsFavorite?.case === 'isFavorite') {
      item.isFavorite = args.oneOfIsFavorite.value;
      favorites = favorites.filter(v => v.id !== item.id);
      if (item.isFavorite) favorites.push(item);
    }
    return { ok: true, value: undefined };
  });
  vi.mocked(events.FolderEventGetView).mockImplementation(async args => ({ ok: true, value: views.find(v => v.id === args.value)! }));
  vi.mocked(events.FolderEventToggleFavorite).mockImplementation(async args => {
    for (const id of args.items ?? []) {
      const index = favorites.findIndex(v => v.id === id);
      const target = views.find(v => v.id === id);
      if (index >= 0) {
        favorites.splice(index, 1);
        if (target) target.isFavorite = false;
      } else if (target) {
        favorites.push(target);
        target.isFavorite = true;
      }
    }
    return { ok: true, value: undefined };
  });
  vi.mocked(events.FolderEventReadFavorites).mockImplementation(async () => ({ ok: true, value: { items: favorites.map(item => ({ item, timestamp: 0n })) } }) as never);
});

it('creates once without opening a page, marks it, and does NOT favorite or pin it, preserving other extra', async () => {
  const pin = vi.spyOn(favoriteActions, 'pin');
  const [a, b] = await Promise.all([ensureHyperGeneralCalendar('workspace'), ensureHyperGeneralCalendar('workspace')]);
  expect(a.id).toBe(b.id);
  expect(events.FolderEventCreateView).toHaveBeenCalledOnce();
  expect(events.FolderEventSetLatestView).not.toHaveBeenCalled();
  expect(pin).not.toHaveBeenCalled();
  expect(events.FolderEventToggleFavorite).not.toHaveBeenCalled();
  expect(viewExtra(a)).toMatchObject({ other: 'kept', hyper_general_calendar: true });
  expect(viewExtra(a)?.is_pinned).toBeUndefined();
  expect(kvStore['hyperGeneralCalendarViewId:workspace']).toBe('created');
  expect(kvStore[hyperGeneralCalendarUnpinnedKey('1', 'workspace')]).toBe('1');
  expect(useFavoriteStore.getState().pinnedViews).toHaveLength(0);
  pin.mockRestore();
});

it('reuses the marked view despite a stale cache and ignores an unmarked cached Calendar', async () => {
  views = [view('ordinary'), view('general', true)]; kvStore['hyperGeneralCalendarViewId:workspace'] = 'ordinary';
  expect((await ensureHyperGeneralCalendar('workspace')).id).toBe('general');
  expect(events.FolderEventCreateView).not.toHaveBeenCalled();
  expect(kvStore['hyperGeneralCalendarViewId:workspace']).toBe('general');
});

it('creates when the cached view is gone (GetAllViews excludes trash)', async () => {
  kvStore['hyperGeneralCalendarViewId:workspace'] = 'trashed';
  expect((await ensureHyperGeneralCalendar('workspace')).id).toBe('created');
});

it('runs a one-time migration to unpin and unfavorite a legacy force-pinned Hyper-Event, then preserves later manual pins', async () => {
  const general = view('general', true, { is_pinned: true });
  general.isFavorite = true;
  views = [general];
  favorites = [general];

  const first = await ensureHyperGeneralCalendar('workspace');
  expect(viewExtra(first)?.is_pinned).toBe(false);
  expect(first.isFavorite).toBe(false);
  expect(favorites).toHaveLength(0);
  expect(useFavoriteStore.getState().pinnedViews).toHaveLength(0);
  expect(kvStore[hyperGeneralCalendarUnpinnedKey('1', 'workspace')]).toBe('1');

  // If the user later chooses to star and pin Hyper-Event manually, subsequent runs preserve it.
  general.isFavorite = true;
  general.oneOfExtra = { case: 'extra', value: JSON.stringify({ other: 'kept', hyper_general_calendar: true, is_pinned: true }) };
  favorites = [general];
  vi.mocked(events.FolderEventToggleFavorite).mockClear();
  const unpin = vi.spyOn(favoriteActions, 'unpin');

  const second = await ensureHyperGeneralCalendar('workspace');
  expect(unpin).not.toHaveBeenCalled();
  expect(events.FolderEventToggleFavorite).not.toHaveBeenCalled();
  expect(viewExtra(second)?.is_pinned).toBe(true);
  expect(second.isFavorite).toBe(true);
  expect(favorites).toHaveLength(1);
  unpin.mockRestore();
});

it('leaves a legacy pin untouched and retries the migration when favorites cannot be read', async () => {
  const general = view('general', true, { is_pinned: true });
  general.isFavorite = true;
  views = [general];
  favorites = [general];
  vi.mocked(events.FolderEventReadFavorites).mockResolvedValueOnce({ ok: false, error: { msg: 'offline' } } as never);
  await ensureHyperGeneralCalendar('workspace');
  expect(events.FolderEventToggleFavorite).not.toHaveBeenCalled();
  expect(viewExtra(general)?.is_pinned).toBe(true);
  expect(kvStore[hyperGeneralCalendarUnpinnedKey('1', 'workspace')]).toBeUndefined();

  const retried = await ensureHyperGeneralCalendar('workspace');
  expect(viewExtra(retried)?.is_pinned).toBe(false);
  expect(favorites).toHaveLength(0);
  expect(kvStore[hyperGeneralCalendarUnpinnedKey('1', 'workspace')]).toBe('1');
});

it('surfaces backend errors and allows a later retry instead of caching failure', async () => {
  vi.mocked(events.FolderEventGetAllViews).mockResolvedValueOnce({ ok: false, error: { msg: 'Workspace unavailable' } } as never);
  await expect(ensureHyperGeneralCalendar('workspace')).rejects.toThrow('Workspace unavailable');
  expect((await ensureHyperGeneralCalendar('workspace')).id).toBe('created');
});

it('creates inside General when a fresh local workspace has no spaces', async () => {
  state.space = null;
  expect((await ensureHyperGeneralCalendar('workspace')).id).toBe('created');
  expect(events.FolderEventCreateView).toHaveBeenCalledWith(expect.objectContaining({ parentViewId: 'general-project', setAsCurrent: false }));
});

it('renames a default-named General calendar to Hyper-Event and keeps a custom name', async () => {
  views = [view('general', true)];
  expect((await ensureHyperGeneralCalendar('workspace')).name).toBe('Hyper-Event');
  views = [Object.assign(view('custom', true), { name: 'Team events' })];
  expect((await ensureHyperGeneralCalendar('workspace')).name).toBe('Team events');
});

const legacyPinned = () => {
  const general = Object.assign(view('general', true, { is_pinned: true }), { name: 'Hyper-Event' });
  general.isFavorite = true;
  views = [general];
  favorites = [general];
  return general;
};

it('aborts the migration without writes when the workspace switches before GetAllViews returns', async () => {
  const general = legacyPinned();
  vi.mocked(events.FolderEventGetAllViews).mockImplementationOnce(async () => { state.workspaceId = 'other'; return { ok: true, value: { items: views } } as never; });
  await ensureHyperGeneralCalendar('workspace');
  expect(events.FolderEventUpdateView).not.toHaveBeenCalled();
  expect(events.FolderEventToggleFavorite).not.toHaveBeenCalled();
  expect(viewExtra(general)?.is_pinned).toBe(true);
  expect(kvStore[hyperGeneralCalendarUnpinnedKey('1', 'workspace')]).toBeUndefined();
  expect(kvStore[hyperGeneralCalendarUnpinnedKey('1', 'other')]).toBeUndefined();
  expect(kvStore['hyperGeneralCalendarViewId:workspace']).toBeUndefined();
});

it('aborts the migration when the account changes mid-run', async () => {
  legacyPinned();
  vi.mocked(events.FolderEventReadFavorites).mockImplementationOnce(async () => { state.userId = 2n; return { ok: true, value: { items: favorites.map(item => ({ item, timestamp: 0n })) } } as never; });
  await ensureHyperGeneralCalendar('workspace');
  expect(events.FolderEventUpdateView).not.toHaveBeenCalled();
  expect(kvStore[hyperGeneralCalendarUnpinnedKey('1', 'workspace')]).toBeUndefined();
  expect(kvStore[hyperGeneralCalendarUnpinnedKey('2', 'workspace')]).toBeUndefined();
});

it('does not record completion when the backend rejects the unpin, and retries later', async () => {
  const general = legacyPinned();
  vi.mocked(events.FolderEventUpdateView).mockResolvedValueOnce({ ok: false, error: { msg: 'offline' } } as never);
  expect((await ensureHyperGeneralCalendar('workspace')).id).toBe('general');
  expect(kvStore[hyperGeneralCalendarUnpinnedKey('1', 'workspace')]).toBeUndefined();
  expect(viewExtra(general)?.is_pinned).toBe(true);

  await ensureHyperGeneralCalendar('workspace');
  expect(viewExtra(general)?.is_pinned).toBe(false);
  expect(kvStore[hyperGeneralCalendarUnpinnedKey('1', 'workspace')]).toBe('1');
});

it('never re-adds a favorite the user removed between the read and the update', async () => {
  const general = legacyPinned();
  // The user unstars Hyper-Event while the migration is in flight.
  vi.mocked(events.FolderEventReadFavorites).mockImplementationOnce(async () => {
    const snapshot = favorites.map(item => ({ item, timestamp: 0n }));
    favorites = []; general.isFavorite = false;
    return { ok: true, value: { items: snapshot } } as never;
  });
  await ensureHyperGeneralCalendar('workspace');
  expect(events.FolderEventToggleFavorite).not.toHaveBeenCalled();
  expect(general.isFavorite).toBe(false);
  expect(favorites).toHaveLength(0);
  expect(kvStore[hyperGeneralCalendarUnpinnedKey('1', 'workspace')]).toBe('1');
});

it('keys completion per account, so another account on this desktop still migrates', async () => {
  const general = legacyPinned();
  kvStore[hyperGeneralCalendarUnpinnedKey('1', 'workspace')] = '1';
  state.userId = 2n;
  await ensureHyperGeneralCalendar('workspace');
  expect(viewExtra(general)?.is_pinned).toBe(false);
  expect(kvStore[hyperGeneralCalendarUnpinnedKey('2', 'workspace')]).toBe('1');
});

it('keeps the star on a Hyper-Event the user already unpinned but kept starred', async () => {
  const general = view('general', true, { is_pinned: false });
  general.isFavorite = true;
  views = [general];
  favorites = [general];
  await ensureHyperGeneralCalendar('workspace');
  expect(events.FolderEventUpdateView).not.toHaveBeenCalledWith(expect.objectContaining({ oneOfIsFavorite: expect.anything() }));
  expect(events.FolderEventToggleFavorite).not.toHaveBeenCalled();
  expect(general.isFavorite).toBe(true);
  expect(favorites).toHaveLength(1);
  expect(kvStore[hyperGeneralCalendarUnpinnedKey('1', 'workspace')]).toBe('1');
});
