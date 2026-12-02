import { hyperGeneralKind, hyperProjectForView, hyperProjectViews } from './HyperGeneralProject';
import { hyperTaskViewKind } from './HyperTaskView';
import { SelectOptionColorPB } from './protobuf/hyper-database2/select_option_entities_pb';
import { ViewLayoutPB, type ViewPB } from './protobuf/hyper-folder/view_pb';

export const hyperClipProjectName = (name: string) => name.trim().slice(0, 80).trimEnd().toWellFormed() || undefined;
export const hyperProjectKey = (name: string) => hyperClipProjectName(name)?.normalize('NFC').toLocaleLowerCase() ?? '';
const colors = [SelectOptionColorPB.Blue, SelectOptionColorPB.Aqua, SelectOptionColorPB.Green, SelectOptionColorPB.Purple, SelectOptionColorPB.Orange, SelectOptionColorPB.Pink, SelectOptionColorPB.Lime, SelectOptionColorPB.Yellow];
export function hyperProjectColor(name: string): SelectOptionColorPB {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = ((hash << 5) - hash + name.charCodeAt(i)) | 0;
  return colors[Math.abs(hash) % colors.length]!;
}

/** Bounded fanout shared by project discovery and the calendar overlay. */
export async function hyperMapProjects<T, R>(items: readonly T[], read: (item: T) => Promise<R>, concurrency = 4): Promise<R[]> {
  const result: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) { const i = next++; result[i] = await read(items[i]!); }
  }));
  return result;
}

export function hyperUnlockedViewLineage(view: ViewPB, views: readonly ViewPB[], byId: ReadonlyMap<string, ViewPB> = new Map(views.map(view => [view.id, view]))) {
  let next: ViewPB | undefined = view;
  const seen = new Set<string>();
  while (next && !seen.has(next.id)) {
    if (next.oneOfIsLocked.value) return false;
    seen.add(next.id); next = byId.get(next.parentViewId);
  }
  return true;
}

/** Input is GetAllViews, whose core contract excludes trash and other users' private views. */
export function hyperAggregateSources(views: readonly ViewPB[], kind: 'calendar' | 'tasks') {
  const byId = new Map(views.map(view => [view.id, view]));
  return views.flatMap(view => {
    if (hyperGeneralKind(view) || (kind === 'calendar' ? view.layout !== ViewLayoutPB.Calendar : !hyperTaskViewKind(view))) return [];
    const project = hyperProjectForView(view, views, byId);
    if (!project) return [];
    if (!hyperUnlockedViewLineage(view, views, byId)) return [];
    return [{ view, project }];
  });
}

/** Recheck access once per distinct ancestor, never once per row. A failed view removes its subtree. */
export async function hyperAccessibleProjectViews(views: readonly ViewPB[], read: (id: string) => Promise<ViewPB | undefined>) {
  const checked = new Map<string, ViewPB>();
  await hyperMapProjects(views, async view => {
    const fresh = await read(view.id);
    if (fresh && fresh.id === view.id && !fresh.oneOfIsLocked.value) checked.set(view.id, fresh);
  });
  const byId = new Map(views.map(view => [view.id, view]));
  return views.flatMap(view => {
    let next: ViewPB | undefined = view;
    const seen = new Set<string>();
    while (next && !seen.has(next.id)) {
      if (!checked.has(next.id)) return [];
      seen.add(next.id); next = byId.get(next.parentViewId);
    }
    return [checked.get(view.id)!];
  });
}
export function hyperAggregateProjects(views: readonly ViewPB[]) {
  return hyperProjectViews(views).filter(view => !view.oneOfIsLocked.value);
}
