import { hyperGeneralKind } from '@shared/HyperGeneralProject';
import type { ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { ViewBackendService } from '@/features/view/view-service';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FieldType } from '@shared/protobuf/hyper-database2/field_entities_pb';
import type { SelectOptionColorPB } from '@shared/protobuf/hyper-database2/select_option_entities_pb';
import type { HyperHubSnapshot, HyperHubTaskView } from '@shared/HyperTaskHub';
import type { HyperDatabaseController } from '@/features/hyper-database/HyperDatabaseController';
import type { HyperCell, HyperDatabaseState, HyperField } from '@/features/hyper-database/HyperDatabaseTypes';
import { useHyperDatabaseScan } from '@/features/hyper-database/useHyperDatabaseScan';
import { useHyperTaskHub } from '@/features/hyper-task-hub/state/useHyperTaskHub';

export const HYPER_HOME_PROJECT_FIELD_NAME = 'Project';
export const HYPER_HOME_ORIGIN_FIELD_NAME = 'HyperTask Hub origin';
export const HYPER_HOME_UNASSIGNED_PROJECT_KEY = '__hyper_home_unassigned_project__';

export interface HyperHomeProjectOption {
  readonly key: string;
  readonly name: string;
  readonly count: number;
  readonly color?: SelectOptionColorPB;
  readonly unassigned?: boolean;
}

export interface UseHyperHomeKanbanSyncResult {
  readonly projects: readonly HyperHomeProjectOption[];
  readonly totalCardCount: number;
  readonly selectedProjects: ReadonlySet<string>;
  readonly isFiltered: boolean;
  readonly toggleProject: (projectKey: string) => void;
  readonly selectAllProjects: () => void;
  readonly filterFieldIds: readonly string[];
  readonly rowFilter: ((rowId: string, cells: Record<string, HyperCell> | undefined) => boolean) | undefined;
  readonly activeHubTaskCount: number;
}

export function hyperNormalizeProjectKey(name: string): string {
  return name.trim().toLocaleLowerCase();
}

/** Locate the Project field on Home's Hyper-Kanban (SingleSelect/MultiSelect preferred, RichText fallback). */
export function hyperFindProjectField(fields: readonly HyperField[]): HyperField | undefined {
  return (
    fields.find(f => (f.type === FieldType.SingleSelect || f.type === FieldType.MultiSelect) && /^projects?$/i.test(f.name.trim())) ??
    fields.find(f => !f.isPrimary && f.type === FieldType.RichText && /^projects?$/i.test(f.name.trim()))
  );
}

/** Extract non-empty project names from a row's loaded cells. */
export function hyperRowProjectNames(projectField: HyperField | undefined, cells: Record<string, HyperCell> | undefined): string[] {
  if (!projectField || !cells) return [];
  const cell = cells[projectField.id];
  if (!cell) return [];
  if (cell.kind === 'singleSelect' || cell.kind === 'multiSelect') {
    return cell.selected.map(option => option.name.trim()).filter(Boolean);
  }
  if (cell.kind === 'text') {
    const value = cell.text.trim();
    return value ? [value] : [];
  }
  return [];
}

function isActiveHubTask(task: HyperHubTaskView): boolean {
  return task.state === 'ready' || task.state === 'doing' || task.state === 'waiting' || task.state === 'done';
}

function hubTaskProjectName(task: HyperHubTaskView, boardDatabaseId: string): string | undefined {
  const primary = task.sources.find(s => s.role !== 'mirror' && s.role !== 'mentions') ?? task.sources.find(s => s.role !== 'mirror');
  if (!primary) return 'Task Hub';
  if (primary.kind === 'jira') {
    return (task.projectId?.trim() || primary.label.split('-')[0]?.trim() || 'Jira').slice(0, 80);
  }
  if (primary.kind === 'newsletter-task') {
    return (primary.label.trim() || task.projectId?.trim() || 'Newsletter').slice(0, 80);
  }
  if (primary.kind === 'hypertask') {
    if (boardDatabaseId && task.projectId === boardDatabaseId) return undefined;
    return primary.label.trim() ? primary.label.trim().slice(0, 80) : undefined;
  }
  if (primary.kind === 'outlook-mail') return 'Outlook mail';
  return (task.projectId?.trim() || primary.label.trim() || undefined)?.slice(0, 80);
}

/**
 * Collect all projects available for filtering on Home's Hyper-Kanban:
 * Project field options, scanned Kanban row values (with counts), and active Task Hub tasks.
 */
export function hyperCollectHomeProjects(
  state: Pick<HyperDatabaseState, 'databaseId' | 'fields' | 'rowIds' | 'cells'>,
  scannedCells: HyperDatabaseState['cells'],
  snapshot?: HyperHubSnapshot | null,
  aggregateViews: readonly ViewPB[] = [],
): HyperHomeProjectOption[] {
  const projectField = hyperFindProjectField(state.fields);
  const excluded = new Set(['General', 'General calendar', 'Hyper-Kanban', 'Hyper-Event', ...aggregateViews.filter(view => hyperGeneralKind(view)).map(view => view.name)].map(hyperNormalizeProjectKey));
  const entries = new Map<string, { name: string; count: number; color?: SelectOptionColorPB }>();

  for (const option of projectField?.options ?? []) {
    const name = option.name.trim();
    if (!name || excluded.has(hyperNormalizeProjectKey(name))) continue;
    const key = hyperNormalizeProjectKey(name);
    if (!entries.has(key)) entries.set(key, { name, count: 0, color: option.color });
  }

  let unassignedCount = 0;
  for (const rowId of state.rowIds) {
    const rowCells = scannedCells[rowId] ?? state.cells[rowId];
    const names = hyperRowProjectNames(projectField, rowCells);
    if (!names.length) {
      unassignedCount++;
      continue;
    }
    const seenOnRow = new Set<string>();
    for (const name of names) {
      if (excluded.has(hyperNormalizeProjectKey(name))) continue;
      const key = hyperNormalizeProjectKey(name);
      if (seenOnRow.has(key)) continue;
      seenOnRow.add(key);
      const existing = entries.get(key);
      if (existing) {
        existing.count++;
      } else {
        const option = projectField?.options.find(o => hyperNormalizeProjectKey(o.name) === key);
        entries.set(key, { name, count: 1, color: option?.color });
      }
    }
  }

  for (const task of snapshot?.tasks ?? []) {
    if (!isActiveHubTask(task)) continue;
    const name = hubTaskProjectName(task, state.databaseId);
    if (!name || excluded.has(hyperNormalizeProjectKey(name))) continue;
    const key = hyperNormalizeProjectKey(name);
    if (!entries.has(key)) entries.set(key, { name, count: 0 });
  }

  const sorted: HyperHomeProjectOption[] = [...entries.entries()]
    .map(([key, value]) => ({ key, name: value.name, count: value.count, color: value.color }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

  if (unassignedCount > 0 && sorted.length > 0) {
    sorted.push({
      key: HYPER_HOME_UNASSIGNED_PROJECT_KEY,
      name: 'No project',
      count: unassignedCount,
      unassigned: true,
    });
  }

  return sorted;
}

/** True when a row satisfies the selected project filter (empty selection = All projects). */
export function hyperMatchesHomeProjectFilter(
  projectField: HyperField | undefined,
  cells: Record<string, HyperCell> | undefined,
  selectedProjects: ReadonlySet<string>,
): boolean {
  if (!selectedProjects.size) return true;
  const names = hyperRowProjectNames(projectField, cells);
  if (!names.length) return selectedProjects.has(HYPER_HOME_UNASSIGNED_PROJECT_KEY);
  return names.some(name => selectedProjects.has(hyperNormalizeProjectKey(name)));
}

/** Resolve the Project cell across partial board cells, retained scan cells, and cached state cells without short-circuiting on partial objects. */
export function hyperResolveRowProjectCells(
  projectField: HyperField | undefined,
  rowId: string,
  primaryCells: Record<string, HyperCell> | undefined,
  scannedCells: HyperDatabaseState['cells'],
  stateCells: HyperDatabaseState['cells'],
): Record<string, HyperCell> | undefined {
  if (!projectField) return primaryCells ?? scannedCells[rowId] ?? stateCells[rowId];
  const cell = primaryCells?.[projectField.id] ?? scannedCells[rowId]?.[projectField.id] ?? stateCells[rowId]?.[projectField.id];
  return cell ? { [projectField.id]: cell } : undefined;
}

/**
 * Coordinates Home's Hyper-Kanban with Task Hub sync and provides all-projects-by-default
 * filtering state for HyperBoardView and HyperHomeProjectFilter.
 */
export function useHyperHomeKanbanSync(
  controller: HyperDatabaseController,
  state: HyperDatabaseState,
): UseHyperHomeKanbanSyncResult {
  const snapshot = useHyperTaskHub(s => s.snapshot);
  const [selectedProjects, setSelectedProjects] = useState<ReadonlySet<string>>(() => new Set());
  const [aggregateViews, setAggregateViews] = useState<ViewPB[]>([]);
  useEffect(() => {
    let cancelled = false;
    void ViewBackendService.getAllViews().then(result => { if (!cancelled) setAggregateViews(result.ok ? result.value.items.filter(view => hyperGeneralKind(view)) : []); }).catch(() => {});
    return () => { cancelled = true; };
  }, [state.viewId, snapshot?.scopeGeneration]);
  const syncedScopeRef = useRef<string | null>(null);

  // Ensure Task Hub is loaded so Home Kanban syncs even if Focus bar is unmounted.
  useEffect(() => {
    if (!useHyperTaskHub.getState().snapshot) {
      void useHyperTaskHub.getState().load();
    }
  }, []);

  // Reset project filter to "All projects" when switching workspaces / Kanban views.
  useEffect(() => {
    setSelectedProjects(new Set());
  }, [state.viewId]);

  const activeHubTasks = useMemo(
    () => (snapshot?.tasks ?? []).filter(isActiveHubTask),
    [snapshot?.tasks],
  );

  // Trigger a one-shot refresh if Home Kanban just became ready with unsynced Task Hub tasks.
  useEffect(() => {
    if (state.status !== 'ready' || !snapshot?.settings.setupComplete) return;
    const scopeKey = `${state.viewId}:${snapshot.scopeGeneration}`;
    if (syncedScopeRef.current === scopeKey) return;
    const hasOriginField = state.fields.some(
      f => !f.isPrimary && f.type === FieldType.RichText && f.name.toLowerCase() === HYPER_HOME_ORIGIN_FIELD_NAME.toLowerCase(),
    );
    const hasUnsyncedExternalTask = activeHubTasks.some(task => {
      const isNativeBoardTask = Boolean(state.databaseId && task.projectId === state.databaseId && task.sources[0]?.kind === 'hypertask');
      if (isNativeBoardTask) return false;
      return !hasOriginField || task.mirror?.exists === false;
    });
    syncedScopeRef.current = scopeKey;
    if (hasUnsyncedExternalTask) {
      void useHyperTaskHub.getState().refresh();
    }
  }, [state.status, state.viewId, state.databaseId, state.fields, snapshot?.settings.setupComplete, snapshot?.scopeGeneration, activeHubTasks]);

  const projectField = useMemo(() => hyperFindProjectField(state.fields), [state.fields]);
  const filterFieldIds = useMemo<readonly string[]>(() => (projectField ? [projectField.id] : []), [projectField?.id]);
  const scan = useHyperDatabaseScan(
    controller,
    state,
    state.rowIds,
    filterFieldIds,
    Boolean(projectField && state.status === 'ready'),
  );

  const projects = useMemo(
    () => hyperCollectHomeProjects(state, scan.cells, snapshot, aggregateViews),
    [state.databaseId, state.fields, state.rowIds, state.cells, scan.cells, snapshot, aggregateViews],
  );

  const toggleProject = useCallback((projectKey: string) => {
    setSelectedProjects(previous => {
      const next = new Set(previous);
      if (next.has(projectKey)) next.delete(projectKey);
      else next.add(projectKey);
      return next;
    });
  }, []);

  const selectAllProjects = useCallback(() => {
    setSelectedProjects(new Set());
  }, []);

  const isFiltered = selectedProjects.size > 0;

  const rowFilter = useMemo(() => {
    if (!isFiltered) return undefined;
    return (rowId: string, cells: Record<string, HyperCell> | undefined) =>
      hyperMatchesHomeProjectFilter(
        projectField,
        hyperResolveRowProjectCells(projectField, rowId, cells, scan.cells, state.cells),
        selectedProjects,
      );
  }, [isFiltered, projectField, scan.cells, state.cells, selectedProjects]);

  return {
    projects,
    totalCardCount: state.rowIds.length,
    selectedProjects,
    isFiltered,
    toggleProject,
    selectAllProjects,
    filterFieldIds,
    rowFilter,
    activeHubTaskCount: activeHubTasks.length,
  };
}
