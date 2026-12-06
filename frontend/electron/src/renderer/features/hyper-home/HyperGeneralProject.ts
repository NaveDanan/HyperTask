import type { ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { ViewLayoutPB } from '@shared/protobuf/hyper-folder/view_pb';
import { hyperIsGeneralProject } from '@shared/HyperTaskView';
import { hyperFindGeneralWidget, hyperGeneralInitialData, hyperGeneralKind, hyperGeneralWidgetKey } from '@shared/HyperGeneralProject';
import { ViewBackendService } from '@/features/view/view-service';
import { sidebarSpace } from '@/features/sidebar/stores/space-store';
import { KeyValueStorage } from '@/startup/kv';
import type { HyperResult } from '@/backend/dispatch';
import { tr } from '@/i18n';
export function hyperGeneralPageLinks(views: ViewPB[], parentId: string, workspaceId: string) {
  const widgets = (['kanban', 'calendar'] as const).flatMap(kind => {
    const widget = hyperFindGeneralWidget(views, kind, KeyValueStorage.get(hyperGeneralWidgetKey(kind, workspaceId)));
    return widget ? [widget] : [];
  });
  const children = views.filter(view => {
    if (view.parentViewId !== parentId) return false;
    const kind = hyperGeneralKind(view);
    return kind !== 'kanban' && kind !== 'calendar';
  });
  return [...widgets, ...children];
}

const hyperGeneralProjectPending = new Map<string, Promise<ViewPB>>();
function unwrap<T>(result: HyperResult<T>): T { if (!result.ok) throw new Error(result.error.msg); return result.value; }
export function ensureHyperGeneralProject(workspaceId: string): Promise<ViewPB> {
  const pending = hyperGeneralProjectPending.get(workspaceId); if (pending) return pending;
  const run = (async () => {
    if (!sidebarSpace.store.getState().isInitialized || sidebarSpace.actions.workspaceId !== workspaceId) throw new Error(tr('hyperWorkspace.home.generalNotReady'));
    const key = `hyperGeneralProjectViewId:${workspaceId}`, cached = KeyValueStorage.get(key);
    const views = unwrap(await ViewBackendService.getAllViews()).items;
    const valid = (view: ViewPB) => view.layout === ViewLayoutPB.Document && hyperIsGeneralProject(view);
    // Always use marked CreateView: the main-process guard also migrates old top-level widgets.
    const existing = views.find(view => view.id === cached && valid(view)) ?? views.find(valid);
    const view = unwrap(await ViewBackendService.createView({ layoutType: ViewLayoutPB.Document, name: 'General',
      parentViewId: existing?.parentViewId || sidebarSpace.store.getState().currentSpace?.id || workspaceId,
      openAfterCreate: false, initialDataBytes: hyperGeneralInitialData(), extra: JSON.stringify({ hyper_general_project: true }) }));
    await KeyValueStorage.set(key, view.id);
    return view;
  })();
  hyperGeneralProjectPending.set(workspaceId, run);
  void run.finally(() => { if (hyperGeneralProjectPending.get(workspaceId) === run) hyperGeneralProjectPending.delete(workspaceId); }).catch(() => {});
  return run;
}
