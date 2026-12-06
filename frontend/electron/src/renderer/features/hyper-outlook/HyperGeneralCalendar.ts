import { tr as translateNow } from '@/i18n';
import { ensureHyperGeneralProject } from '@/features/hyper-home/HyperGeneralProject';
import { ViewLayoutPB, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { hyperFindGeneralWidget, hyperGeneralWidgetKey } from '@shared/HyperGeneralProject';
import { ViewBackendService } from '@/features/view/view-service';
import { isPinnedView, mergeViewExtra, viewExtra } from '@/features/view/view-ext';
import { favoriteActions, readFavorites } from '@/features/sidebar/stores/favorite-store';
import { sidebarSpace } from '@/features/sidebar/stores/space-store';
import { KeyValueStorage } from '@/startup/kv';
import type { HyperResult } from '@/backend/dispatch';

export const hyperIsGeneralCalendar = (view: Pick<ViewPB, 'oneOfExtra'>) => viewExtra(view)?.hyper_general_calendar === true;
/** Completion marker of the Hyper-Event unpin migration, per account and workspace on this desktop. */
export const hyperGeneralCalendarUnpinnedKey = (accountId: string, workspaceId: string) => `hyperGeneralCalendarUnpinnedV1:${accountId}:${workspaceId}`;

/** The workspace and account a run started in; current() is false once the user switched either. */
interface HyperGeneralBinding { workspaceId: string; accountId: string; current(): boolean }
const hyperGeneralAccountId = () => sidebarSpace.actions.userProfile?.id?.toString() ?? '';
function hyperGeneralBind(workspaceId: string): HyperGeneralBinding {
  const accountId = hyperGeneralAccountId();
  return { workspaceId, accountId, current: () => sidebarSpace.actions.workspaceId === workspaceId && hyperGeneralAccountId() === accountId };
}

const hyperGeneralPending = new Map<string, Promise<ViewPB>>();
function hyperGeneralUnwrap<T>(result: HyperResult<T>): T { if (!result.ok) throw new Error(result.error.msg); return result.value; }

export function ensureHyperGeneralCalendar(workspaceId: string): Promise<ViewPB> {
  const pending = hyperGeneralPending.get(workspaceId); if (pending) return pending;
  const run = (async () => {
    const bound = hyperGeneralBind(workspaceId);
    const general = await ensureHyperGeneralProject(workspaceId);
    const key = hyperGeneralWidgetKey('calendar', workspaceId), cached = KeyValueStorage.get(key);
    // GetAllViews excludes trash (including descendants) in the core.
    const views = hyperGeneralUnwrap(await ViewBackendService.getAllViews()).items;
    let view = hyperFindGeneralWidget(views, 'calendar', cached);
    let created = false;
    if (!view) {
      if (!sidebarSpace.store.getState().isInitialized || sidebarSpace.actions.workspaceId !== workspaceId) throw new Error(translateNow('hyperOutlook.generalCalendar.theCalendarWorkspaceIsNotReady'));
      view = hyperGeneralUnwrap(await ViewBackendService.createView({ layoutType: ViewLayoutPB.Calendar, name: 'Hyper-Event', parentViewId: general.id, openAfterCreate: false, extra: JSON.stringify({ hyper_general_calendar: true }) }));
      view = hyperGeneralUnwrap(await ViewBackendService.updateView({ viewId: view.id, extra: mergeViewExtra(view, { hyper_general_calendar: true }) }));
      created = true;
    }
    // GetAllViews reads the backend's current workspace: write nothing if the user switched meanwhile.
    if (!bound.current()) return view;
    // The General calendar is now Hyper-Event; a user-chosen name is kept.
    if (view.name === 'General calendar') view = hyperGeneralUnwrap(await ViewBackendService.updateView({ viewId: view.id, name: 'Hyper-Event' }));
    await KeyValueStorage.set(key, view.id);
    return hyperUnpinLegacyGeneralCalendar(view, created, bound);
  })();
  hyperGeneralPending.set(workspaceId, run);
  void run.finally(() => { if (hyperGeneralPending.get(workspaceId) === run) hyperGeneralPending.delete(workspaceId); }).catch(() => {});
  return run;
}

/**
 * One-time migration: older versions favorited AND pinned Hyper-Event on every start, which put it in
 * the sidebar Favorites list. The request was to unpin it from Favorites. The narrowest behaviour that
 * satisfies it: only a Hyper-Event that is still pinned is touched (that is exactly the state the old
 * code forced, and it cannot be told apart from a user's own pin), and it is set to unpinned AND
 * unstarred, because the star was forced together with the pin and a starred-only view still lists in
 * Favorites ("More"). A Hyper-Event the user already unpinned but kept starred is the user's own
 * choice, so it is left exactly as it is. Completion is recorded per account+workspace, only after the
 * backend confirmed the update, and the run aborts without writes if the workspace or account changes.
 */
async function hyperUnpinLegacyGeneralCalendar(view: ViewPB, created: boolean, bound: HyperGeneralBinding): Promise<ViewPB> {
  // Without a signed-in account the marker cannot be keyed; retry on a later start.
  if (!bound.accountId || !bound.current()) return view;
  const unpinKey = hyperGeneralCalendarUnpinnedKey(bound.accountId, bound.workspaceId);
  if (KeyValueStorage.get(unpinKey)) return view;
  if (!created) {
    // Only migrate once favorites can be read, so a failed read retries later instead of half-applying.
    const favoritesResult = await readFavorites();
    if (!favoritesResult.ok || !bound.current()) return view;
    // Decide from a fresh read, not the GetAllViews snapshot, so changes made meanwhile are respected.
    const fresh = await ViewBackendService.getView(view.id);
    if (!fresh.ok || !bound.current()) return view;
    view = fresh.value;
    if (isPinnedView(view)) {
      // Set-to-state (never toggle): a star the user removed meanwhile is not re-added.
      const removed = await favoriteActions.removeFavorite(view);
      if (!removed.ok) { console.warn('Hyper-Event could not be unpinned from Favorites; retrying next start.', removed.error.msg); return view; }
      view = removed.value;
      if (!bound.current()) return view;
    }
  }
  await KeyValueStorage.set(unpinKey, '1');
  return view;
}
