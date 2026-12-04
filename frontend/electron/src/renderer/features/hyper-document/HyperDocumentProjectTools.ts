import { HYPER_DOCUMENT_PROJECT_TOOL_SPECS } from '@shared/HyperDocumentProjectToolSpecs';
import { FieldType, type FieldPB } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { ViewLayoutPB, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import {
  DatabaseEventGetAllCalendarEvents,
  DatabaseEventGetCell,
  DatabaseEventGetDatabase,
  DatabaseEventGetFields,
} from '@/backend/events/hyper-database2';
import { decodeHyperCell } from '@/features/hyper-database/HyperCellCodec';
import { nameOrDefault, viewExtra } from '@/features/view/view-ext';
import { ViewBackendService } from '@/features/view/view-service';

export type HyperProjectViewLayout = 'document' | 'board' | 'grid' | 'gantt' | 'calendar' | 'other';

export interface HyperProjectViewItem {
  id: string;
  name: string;
  layout: HyperProjectViewLayout;
  parentViewId: string;
}

export interface HyperProjectTaskItem {
  id: string;
  title: string;
  status: string;
  priority: string;
  dueDate: string | null;
  assignee: string;
  completed: boolean;
  overdue: boolean;
  viewId: string;
  viewName: string;
}

export interface HyperProjectEventItem {
  id: string;
  title: string;
  start: string;
  end: string | null;
  allDay: boolean;
  viewId: string;
  viewName: string;
}

export interface HyperProjectSummaryResult {
  projectId: string | null;
  title: string;
  childViewsCount: number;
  viewsByLayout: Record<HyperProjectViewLayout, number>;
  tasks: {
    total: number;
    open: number;
    completed: number;
    overdue: number;
    completionRate: number;
  };
  upcomingEventsCount: number;
  /** Set when the project is larger than one query scans (very many views or rows); totals cover what was scanned. */
  truncated?: boolean;
}

export interface HyperDocumentProjectToolDeps {
  getAllViews: typeof ViewBackendService.getAllViews;
  getDatabase: typeof DatabaseEventGetDatabase;
  getFields: typeof DatabaseEventGetFields;
  getCell: typeof DatabaseEventGetCell;
  getAllCalendarEvents: typeof DatabaseEventGetAllCalendarEvents;
  now: () => Date;
}

const DEFAULT_DEPS: HyperDocumentProjectToolDeps = {
  getAllViews: () => ViewBackendService.getAllViews(),
  getDatabase: payload => DatabaseEventGetDatabase(payload),
  getFields: payload => DatabaseEventGetFields(payload),
  getCell: payload => DatabaseEventGetCell(payload),
  getAllCalendarEvents: payload => DatabaseEventGetAllCalendarEvents(payload),
  now: () => new Date(),
};

/** Views and rows a query scans. Totals count everything scanned; only the returned lists honor `limit`. */
const MAX_VIEWS_PER_QUERY = 25;
const MAX_ROWS_PER_VIEW = 2_000;
/** Cells are read in chunks so a big board does not flood the core with requests. */
const ROW_CHUNK = 50;
const DEFAULT_LIMIT = { tasks: 100, events: 50 };
const MAX_LIMIT = 500;

function requestedLimit(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.min(MAX_LIMIT, Math.floor(value)) : fallback;
}
const DONE_STATUS_RE = /^(done|completed?|closed|resolved|finished|archived)$/i;

export { HYPER_DOCUMENT_PROJECT_TOOL_SPECS };

function classifyLayout(view: ViewPB): HyperProjectViewLayout {
  if (viewExtra(view)?.hyper_layout === 'gantt') return 'gantt';
  switch (view.layout) {
    case ViewLayoutPB.Document: return 'document';
    case ViewLayoutPB.Board: return 'board';
    case ViewLayoutPB.Grid: return 'grid';
    case ViewLayoutPB.Calendar: return 'calendar';
    default: return 'other';
  }
}

function collectProjectSubtree(allViews: readonly ViewPB[], projectId: string): { project: ViewPB | null; descendants: ViewPB[] } {
  const byId = new Map(allViews.map(view => [view.id, view]));
  const project = byId.get(projectId) ?? null;
  const childrenByParent = new Map<string, ViewPB[]>();
  for (const view of allViews) {
    const list = childrenByParent.get(view.parentViewId);
    if (list) list.push(view);
    else childrenByParent.set(view.parentViewId, [view]);
  }
  const seen = new Set<string>([projectId]);
  const descendants: ViewPB[] = [];
  const queue: Array<{ id: string; depth: number }> = [{ id: projectId, depth: 0 }];
  while (queue.length) {
    const next = queue.shift()!;
    if (next.depth >= 3) continue;
    for (const child of childrenByParent.get(next.id) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      descendants.push(child);
      queue.push({ id: child.id, depth: next.depth + 1 });
    }
  }
  return { project, descendants };
}

function pickField(fields: readonly FieldPB[], predicate: (field: FieldPB) => boolean): FieldPB | undefined {
  return fields.find(predicate);
}

function findTaskFields(fields: readonly FieldPB[]) {
  const titleField = pickField(fields, f => f.isPrimary) ?? pickField(fields, f => f.fieldType === FieldType.RichText);
  const statusField =
    pickField(fields, f => f.fieldType === FieldType.SingleSelect && /status|state|stage|column|progress/i.test(f.name))
    ?? pickField(fields, f => f.fieldType === FieldType.SingleSelect);
  const priorityField = pickField(
    fields,
    f => (f.fieldType === FieldType.SingleSelect || f.fieldType === FieldType.MultiSelect) && /priority|severity|urgency/i.test(f.name),
  );
  const dueField =
    pickField(fields, f => f.fieldType === FieldType.DateTime && /due|deadline|end|date/i.test(f.name))
    ?? pickField(fields, f => f.fieldType === FieldType.DateTime);
  const assigneeField = pickField(fields, f => /assign|owner|person|people|member/i.test(f.name) && f.id !== titleField?.id);
  const doneField = pickField(fields, f => f.fieldType === FieldType.Checkbox && /done|complete|check/i.test(f.name));
  return { titleField, statusField, priorityField, dueField, assigneeField, doneField };
}

async function loadProjectViews(projectId: string, deps: HyperDocumentProjectToolDeps) {
  try {
    const res = await deps.getAllViews();
    if (!res.ok) return { project: null, descendants: [] as ViewPB[] };
    return collectProjectSubtree(res.value.items, projectId);
  } catch {
    return { project: null, descendants: [] as ViewPB[] };
  }
}

async function loadProjectTasks(
  descendants: readonly ViewPB[],
  deps: HyperDocumentProjectToolDeps,
): Promise<{ tasks: HyperProjectTaskItem[]; truncated: boolean }> {
  const allTaskViews = descendants.filter(view => view.layout === ViewLayoutPB.Board || view.layout === ViewLayoutPB.Grid);
  const taskViews = allTaskViews.slice(0, MAX_VIEWS_PER_QUERY);
  let truncated = allTaskViews.length > taskViews.length;
  const seenDbIds = new Set<string>();
  const tasks: HyperProjectTaskItem[] = [];
  const nowSec = Math.floor(deps.now().getTime() / 1000);

  for (const view of taskViews) {
    try {
      const dbRes = await deps.getDatabase({ value: view.id });
      if (!dbRes.ok) continue;
      const database = dbRes.value;
      if (database.id && seenDbIds.has(database.id)) continue;
      if (database.id) seenDbIds.add(database.id);

      const fieldsRes = await deps.getFields({ viewId: view.id });
      if (!fieldsRes.ok) continue;
      const fields = fieldsRes.value.items;
      const semantic = findTaskFields(fields);
      const relevant = [
        semantic.titleField,
        semantic.statusField,
        semantic.priorityField,
        semantic.dueField,
        semantic.assigneeField,
        semantic.doneField,
      ].filter((field): field is FieldPB => Boolean(field));
      const uniqueFields = [...new Map(relevant.map(f => [f.id, f])).values()];

      const viewName = nameOrDefault(view);
      const rows = database.rows.slice(0, MAX_ROWS_PER_VIEW);
      if (database.rows.length > rows.length) truncated = true;

      const rowTasks: HyperProjectTaskItem[] = [];
      for (let start = 0; start < rows.length; start += ROW_CHUNK) rowTasks.push(...await Promise.all(
        rows.slice(start, start + ROW_CHUNK).map(async row => {
          const decoded = new Map<string, ReturnType<typeof decodeHyperCell>>();
          await Promise.all(
            uniqueFields.map(async field => {
              try {
                const cellRes = await deps.getCell({ viewId: view.id, rowId: row.id, fieldId: field.id });
                if (cellRes.ok) decoded.set(field.id, decodeHyperCell(cellRes.value, field));
              } catch {
                /* Skip unreadable cell without aborting query. */
              }
            }),
          );

          const titleCell = semantic.titleField ? decoded.get(semantic.titleField.id) : undefined;
          const statusCell = semantic.statusField ? decoded.get(semantic.statusField.id) : undefined;
          const priorityCell = semantic.priorityField ? decoded.get(semantic.priorityField.id) : undefined;
          const dueCell = semantic.dueField ? decoded.get(semantic.dueField.id) : undefined;
          const assigneeCell = semantic.assigneeField ? decoded.get(semantic.assigneeField.id) : undefined;
          const doneCell = semantic.doneField ? decoded.get(semantic.doneField.id) : undefined;

          const title = titleCell?.display.trim() || 'Untitled';
          const status = statusCell?.display.trim() || '';
          const priority = priorityCell?.display.trim() || '';
          const assignee = assigneeCell?.display.trim() || '';
          const dueTimestamp = dueCell?.kind === 'date' ? (dueCell.endTimestamp ?? dueCell.timestamp) : null;
          const dueDate = dueTimestamp !== null ? new Date(Number(dueTimestamp) * 1000).toISOString().slice(0, 10) : null;
          const completed =
            (doneCell?.kind === 'checkbox' && doneCell.checked)
            || (Boolean(status) && DONE_STATUS_RE.test(status));
          const overdue = !completed && dueTimestamp !== null && Number(dueTimestamp) < nowSec;

          return {
            id: row.id,
            title,
            status: status || (completed ? 'Done' : 'Open'),
            priority,
            dueDate,
            assignee,
            completed,
            overdue,
            viewId: view.id,
            viewName,
          } satisfies HyperProjectTaskItem;
        }),
      ));

      tasks.push(...rowTasks);
    } catch {
      /* Continue collecting from remaining project views. */
    }
  }

  return { tasks, truncated };
}

async function loadProjectEvents(
  descendants: readonly ViewPB[],
  deps: HyperDocumentProjectToolDeps,
  includePast: boolean,
): Promise<HyperProjectEventItem[]> {
  const calendarViews = descendants
    .filter(view => view.layout === ViewLayoutPB.Calendar)
    .slice(0, MAX_VIEWS_PER_QUERY);
  const startOfToday = new Date(deps.now());
  startOfToday.setHours(0, 0, 0, 0);
  const cutoffSec = Math.floor(startOfToday.getTime() / 1000);
  const items: Array<HyperProjectEventItem & { sortKey: number }> = [];

  for (const view of calendarViews) {
    try {
      const res = await deps.getAllCalendarEvents({ viewId: view.id });
      if (!res.ok) continue;
      const viewName = nameOrDefault(view);
      for (const event of res.value.items) {
        if (!event.rowMeta || event.oneOfTimestamp.case !== 'timestamp') continue;
        const ts = Number(event.oneOfTimestamp.value);
        if (!Number.isFinite(ts)) continue;
        if (!includePast && ts < cutoffSec) continue;
        const startDate = new Date(ts * 1000);
        if (Number.isNaN(startDate.getTime())) continue;
        items.push({
          id: event.rowMeta.id,
          title: event.title.trim() || 'Untitled event',
          start: startDate.toISOString(),
          end: null,
          allDay: startDate.getUTCHours() === 0 && startDate.getUTCMinutes() === 0,
          viewId: view.id,
          viewName,
          sortKey: ts,
        });
      }
    } catch {
      /* Skip unavailable calendar view cleanly. */
    }
  }

  items.sort((a, b) => a.sortKey - b.sortKey);
  return items.map(({ sortKey: _sortKey, ...event }) => event);
}

function emptySummary(projectId?: string): HyperProjectSummaryResult {
  return {
    projectId: projectId ?? null,
    title: '',
    childViewsCount: 0,
    viewsByLayout: { document: 0, board: 0, grid: 0, gantt: 0, calendar: 0, other: 0 },
    tasks: { total: 0, open: 0, completed: 0, overdue: 0, completionRate: 0 },
    upcomingEventsCount: 0,
  };
}

/**
 * Creates a read-only OpenUI `toolProvider` function map scoped to a HyperTask project.
 * Supports `project_summary`, `project_views`, `project_tasks`, and `project_events` for
 * `Query(...)` statements inside `<HyperOpenUi surface="document" />`.
 */
export function createHyperDocumentProjectToolProvider(
  projectId?: string,
  overrides: Partial<HyperDocumentProjectToolDeps> = {},
): Record<string, (args: Record<string, unknown>) => Promise<unknown>> {
  const deps: HyperDocumentProjectToolDeps = { ...DEFAULT_DEPS, ...overrides };

  return {
    project_views: async () => {
      if (!projectId) return { views: [] as HyperProjectViewItem[] };
      const { descendants } = await loadProjectViews(projectId, deps);
      const views: HyperProjectViewItem[] = descendants.map(view => ({
        id: view.id,
        name: nameOrDefault(view),
        layout: classifyLayout(view),
        parentViewId: view.parentViewId,
      }));
      return { views };
    },

    project_tasks: async args => {
      if (!projectId) return { tasks: [] as HyperProjectTaskItem[], total: 0, open: 0, completed: 0, overdue: 0 };
      const { descendants } = await loadProjectViews(projectId, deps);
      const { tasks: all, truncated } = await loadProjectTasks(descendants, deps);

      const statusFilter = typeof args.status === 'string' ? args.status.trim().toLowerCase() : '';
      const priorityFilter = typeof args.priority === 'string' ? args.priority.trim().toLowerCase() : '';
      const searchFilter = typeof args.search === 'string' ? args.search.trim().toLowerCase() : '';
      const limit = requestedLimit(args.limit, DEFAULT_LIMIT.tasks);

      const filtered = all.filter(task => {
        if (statusFilter && statusFilter !== 'all') {
          if (statusFilter === 'open' && task.completed) return false;
          if (statusFilter === 'completed' && !task.completed) return false;
          if (statusFilter !== 'open' && statusFilter !== 'completed' && task.status.toLowerCase() !== statusFilter) return false;
        }
        if (priorityFilter && priorityFilter !== 'all' && task.priority.toLowerCase() !== priorityFilter) return false;
        if (searchFilter && !`${task.title} ${task.status} ${task.assignee}`.toLowerCase().includes(searchFilter)) return false;
        return true;
      });

      const completed = filtered.filter(t => t.completed).length;
      const overdue = filtered.filter(t => t.overdue).length;
      return {
        tasks: filtered.slice(0, limit),
        total: filtered.length,
        open: filtered.length - completed,
        completed,
        overdue,
        ...(truncated ? { truncated: true } : {}),
      };
    },

    project_events: async args => {
      if (!projectId) return { events: [] as HyperProjectEventItem[], total: 0 };
      const { descendants } = await loadProjectViews(projectId, deps);
      const includePast = args.includePast === true;
      const limit = requestedLimit(args.limit, DEFAULT_LIMIT.events);
      const events = await loadProjectEvents(descendants, deps, includePast);
      return {
        events: events.slice(0, limit),
        total: events.length,
      };
    },

    project_summary: async () => {
      if (!projectId) return emptySummary();
      const { project, descendants } = await loadProjectViews(projectId, deps);
      const viewsByLayout: Record<HyperProjectViewLayout, number> = {
        document: 0,
        board: 0,
        grid: 0,
        gantt: 0,
        calendar: 0,
        other: 0,
      };
      for (const view of descendants) viewsByLayout[classifyLayout(view)] += 1;

      const [{ tasks, truncated }, events] = await Promise.all([
        loadProjectTasks(descendants, deps),
        loadProjectEvents(descendants, deps, false),
      ]);
      const completed = tasks.filter(t => t.completed).length;
      const overdue = tasks.filter(t => t.overdue).length;
      const total = tasks.length;
      return {
        projectId,
        title: project ? nameOrDefault(project) : '',
        childViewsCount: descendants.length,
        viewsByLayout,
        tasks: {
          total,
          open: total - completed,
          completed,
          overdue,
          completionRate: total > 0 ? Math.round((completed / total) * 100) : 0,
        },
        upcomingEventsCount: events.length,
        ...(truncated ? { truncated: true } : {}),
      } satisfies HyperProjectSummaryResult;
    },
  };
}
