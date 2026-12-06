import { ensureHyperGeneralProject } from '@/features/hyper-home/HyperGeneralProject';
import { ViewLayoutPB, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { ViewBackendService } from '@/features/view/view-service';
import { hyperIsGeneralKanban } from '@shared/HyperTaskView';
import { hyperFindGeneralWidget, hyperGeneralWidgetKey } from '@shared/HyperGeneralProject';
import { sidebarSpace } from '@/features/sidebar/stores/space-store';
import { KeyValueStorage } from '@/startup/kv';
import type { HyperResult } from '@/backend/dispatch';
import { tr } from '@/i18n';
/** The workspace board shown on HyperHome, marked in its view extra like the General calendar. */
export { hyperIsGeneralKanban };
const hyperKanbanPending = new Map<string, Promise<ViewPB>>();
function hyperKanbanUnwrap<T>(result: HyperResult<T>): T { if (!result.ok) throw new Error(result.error.msg); return result.value; }
export function ensureHyperGeneralKanban(workspaceId: string): Promise<ViewPB> {
  const pending = hyperKanbanPending.get(workspaceId); if (pending) return pending;
  const run = (async () => {
    const general = await ensureHyperGeneralProject(workspaceId);
    const key = hyperGeneralWidgetKey('kanban', workspaceId), cached = KeyValueStorage.get(key);
    // GetAllViews excludes trash (including descendants) in the core.
    const views = hyperKanbanUnwrap(await ViewBackendService.getAllViews()).items;
    let view = hyperFindGeneralWidget(views, 'kanban', cached);
    if (!view) {
      if (!sidebarSpace.store.getState().isInitialized || sidebarSpace.actions.workspaceId !== workspaceId) throw new Error(tr('hyperWorkspace.home.boardNotReady'));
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
