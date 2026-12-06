import { useEffect, useState } from 'react';
import { hyperAccessibleProjectViews } from '@shared/HyperGeneralAggregation';
import type { ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { FolderNotification } from '@shared/protobuf/hyper-folder/notification_pb';
import { hyperDatabaseBackend } from '@/features/hyper-database/HyperDatabaseBackend';
import { tr } from '@/i18n';

/** Shared folder catalog: one listener and one access check per view for both Home widgets. */
let views: ViewPB[] = [];
let revision = 0;
const listeners = new Set<(views: ViewPB[]) => void>();
let stop: (() => void) | undefined, timer: ReturnType<typeof setTimeout> | undefined;
let running = false, again = false;
async function refresh() {
  if (running) { again = true; return; }
  running = true;
  const version = revision;
  try {
    const result = await hyperDatabaseBackend.allViews();
    if (!result.ok) throw new Error(tr('hyperWorkspace.home.projectListUnavailable'));
    const fresh = await hyperAccessibleProjectViews(result.value.items, async id => {
      const result = await hyperDatabaseBackend.views.getView(id);
      return result.ok ? result.value : undefined;
    });
    if (version === revision) { views = fresh; listeners.forEach(listener => listener(views)); }
  } catch { if (version === revision) { views = []; listeners.forEach(listener => listener(views)); } }
  finally { running = false; if (again && listeners.size) { again = false; void refresh(); } }
}
export function useHyperGeneralProjectViews(enabled: boolean, scope: string) {
  const [value, setValue] = useState<readonly ViewPB[]>([]);
  useEffect(() => {
    if (!enabled) return;
    listeners.add(setValue); setValue(views);
    if (!stop) {
      stop = hyperDatabaseBackend.subscribe(subject => {
        if (!['Workspace', 'Folder'].includes(subject.source) || ![FolderNotification.DidUpdateView, FolderNotification.DidUpdateChildViews, FolderNotification.DidMoveViewToTrash, FolderNotification.DidDeleteView, FolderNotification.DidRestoreView].includes(subject.ty)) return;
        clearTimeout(timer); timer = setTimeout(() => void refresh(), 150);
      });
      void refresh();
    }
    return () => {
      listeners.delete(setValue);
      if (!listeners.size) { stop?.(); stop = undefined; clearTimeout(timer); views = []; revision++; }
    };
  }, [enabled, scope]);
  return enabled ? value : [];
}
