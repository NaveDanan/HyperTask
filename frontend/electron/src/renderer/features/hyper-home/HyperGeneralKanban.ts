import { ensureHyperGeneralProject } from '@/features/hyper-home/HyperGeneralProject';
import { ViewLayoutPB, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { ViewBackendService } from '@/features/view/view-service';
import { hyperIsGeneralKanban } from '@shared/HyperTaskView';
import { sidebarSpace } from '@/features/sidebar/stores/space-store';
import { KeyValueStorage } from '@/startup/kv';
import type { HyperResult } from '@/backend/dispatch';
/** The workspace board shown on HyperHome, marked in its view extra like the General calendar. */
export { hyperIsGeneralKanban };
const hyperKanbanPending = new Map<string, Promise<ViewPB>>();
function hyperKanbanUnwrap<T>(result: HyperResult<T>): T { if (!result.ok) throw new Error(result.error.msg); return result.value; }
export function ensureHyperGeneralKanban(workspaceId: string): Promise<ViewPB> {
  const pending = hyperKanbanPending.get(workspaceId); if (pending) return pending;
  const run = (async () => {
    const general = await ensureHyperGeneralProject(workspaceId);
    const key = `hyperGeneralKanbanViewId:${workspaceId}`, cached = KeyValueStorage.get(key);
    // GetAllViews excludes trash (including descendants) in the core.
    const views = hyperKanbanUnwrap(await ViewBackendService.getAllViews()).items;
    const valid = (view: ViewPB) => view.parentViewId === general.id && view.layout === ViewLayoutPB.Board && hyperIsGeneralKanban(view);
    let view = views.find(view => view.id === cached && valid(view)) ?? views.find(valid);
    if (!view) {
      if (!sidebarSpace.store.getState().isInitialized || sidebarSpace.actions.workspaceId !== workspaceId) throw new Error('The board workspace is not ready.');
      view = hyperKanbanUnwrap(await ViewBackendService.createView({
        layoutType: ViewLayoutPB.Board, name: 'Hyper-Kanban', parentViewId: general.id,
        openAfterCreate: false, extra: JSON.stringify({ hyper_general_kanban: true }),
      }));
    }
    await KeyValueStorage.set(key, view.id);
    return view;
  })();
  hyperKanbanPending.set(workspaceId, run);
  void run.finally(() => { if (hyperKanbanPending.get(workspaceId) === run) hyperKanbanPending.delete(workspaceId); }).catch(() => {});
  return run;
}
