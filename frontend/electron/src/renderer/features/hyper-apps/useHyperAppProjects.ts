import { useEffect, useMemo, useReducer, useState } from 'react';
import { format } from 'date-fns';
import { hyperAccessibleProjectViews, hyperAggregateProjects, hyperAggregateSources, hyperMapProjects } from '@shared/HyperGeneralAggregation';
import { hyperGanttDate, hyperGanttReadConfigFromExtra } from '@shared/HyperGanttSchedule';
import { hyperParseMentions } from '@shared/HyperPeopleMentions';
import { hyperTaskViewExtra, hyperTaskViewKind } from '@shared/HyperTaskView';
import { FieldType, type FieldPB } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { DatabaseNotification as Database } from '@shared/protobuf/hyper-database2/notification_pb';
import { FolderNotification as Folder } from '@shared/protobuf/hyper-folder/notification_pb';
import type { ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { unwrap } from '@/backend/dispatch';
import { useHomeStore } from '@/features/home/home-store';
import { decodeHyperCell } from '@/features/hyper-database/HyperCellCodec';
import { hyperDatabaseBackend as backend } from '@/features/hyper-database/HyperDatabaseBackend';
import type { HyperDatabaseState } from '@/features/hyper-database/HyperDatabaseTypes';
import { hyperGanttMap } from '@/features/hyper-database/views/gantt/HyperGanttMapping';
import { useTr } from '@/i18n';

export interface HyperAppProject { id: string; name: string }
export interface HyperAppTask { id: string; title: string; status: string; done: boolean; due?: string }

interface HyperAppCatalog { scope: string; views: ViewPB[]; failed?: boolean }
interface HyperAppSnapshot { project: HyperAppProject; tasks: HyperAppTask[]; failed?: boolean }

// Always verify complete ancestry, but avoid issuing a GetView for every note,
// attachment and calendar in the workspace when the Apps launcher opens.
function projectPaths(views: ViewPB[]) {
  const parents = new Map(views.map(view => [view.id, view.parentViewId]));
  const ids = new Set<string>();
  const tasks = hyperAggregateSources(views, 'tasks').map(source => source.view);
  for (const view of [...hyperAggregateProjects(views), ...tasks]) {
    for (let id: string | undefined = view.id; id && !ids.has(id); id = parents.get(id)) ids.add(id);
  }
  return views.filter(view => ids.has(view.id));
}

// Read only the linked project's task fields. A database can have several linked
// views with different row filters, so deduplicate rows instead of entire views.
async function readTasks(views: ViewPB[], projectId: string, watched: Set<string>, signal: AbortSignal) {
  const tasks = new Map<string, HyperAppTask>();
  const seen = new Set<string>();
  for (const { project, view } of hyperAggregateSources(views, 'tasks')) {
    if (project.id !== projectId) continue;
    signal.throwIfAborted();
    watched.add(view.id);
    const db = unwrap(await backend.DatabaseEventGetDatabase({ value: view.id }));
    signal.throwIfAborted();
    watched.add(db.id);
    const { items: fields } = unwrap(await backend.DatabaseEventGetFields({ viewId: view.id }));
    signal.throwIfAborted();
    const primary = fields.find(field => field.isPrimary && field.fieldType === FieldType.RichText);
    if (!primary) throw new Error('Missing task title field');
    const gantt = hyperTaskViewKind(view) === 'gantt' ? hyperGanttReadConfigFromExtra(hyperTaskViewExtra(view)?.hyper_gantt, {
      fields: fields.map(field => ({ ...field, type: field.fieldType })), rowIds: [], cells: {},
    }) : undefined;
    const statusId = gantt ? gantt.color_field_id
      : unwrap(await backend.DatabaseEventGetDatabaseSetting({ value: view.id })).groupSettings?.items[0]?.fieldId;
    signal.throwIfAborted();
    const selects = fields.filter(field => field.fieldType === FieldType.SingleSelect);
    const statusField = selects.find(field => field.id === statusId) ?? selects.find(field => /status|state|stage/i.test(field.name));
    const doneField = fields.find(field => field.fieldType === FieldType.Checkbox && /done|complete|check/i.test(field.name));
    const ganttFields = gantt ? fields.filter(field =>
      field.id === gantt.progress_field_id || field.id === (gantt.end_field_id ?? gantt.start_field_id)) : [];
    const boardDates = gantt ? [] : fields.filter(field => field.fieldType === FieldType.DateTime);
    const endField = boardDates.find(field => /due|deadline|end|finish/i.test(field.name));
    const dueField = endField ?? boardDates.find(field => /schedule|timeline/i.test(field.name));
    for (const field of [primary, statusField, doneField, dueField, ...ganttFields]) if (field) watched.add(field.id);
    for (const row of db.rows) watched.add(row.id);

    const cells: HyperDatabaseState['cells'] = Object.create(null);
    const rows = await hyperMapProjects(db.rows, async row => {
      const id = db.id + ':' + row.id;
      async function read(field?: FieldPB) {
        signal.throwIfAborted();
        if (!field) return;
        const cell = decodeHyperCell(unwrap(await backend.DatabaseEventGetCell({ viewId: view.id, rowId: row.id, fieldId: field.id })), field);
        if (cell.error) throw new Error(cell.error);
        return cell;
      }
      // Gantt can supply progress and milestone dates for rows already read from a board.
      for (const field of ganttFields) {
        const cell = await read(field);
        if (cell) (cells[row.id] ??= Object.create(null))[field.id] = cell;
      }
      if (seen.has(id)) return;
      seen.add(id);
      const raw = (await read(primary))?.display.trim();
      if (!raw) return; // Empty starter cards are not tasks.
      const title = hyperParseMentions(raw).map(part => part.kind === 'mention' ? part.person.name : part.text).join('');
      const status = (await read(statusField))?.display.trim() ?? '';
      const check = await read(doneField);
      const done = (check?.kind === 'checkbox' && check.checked) || /^(done|completed?|closed|resolved|finished|archived)$/i.test(status);
      const date = await read(dueField);
      const due = date?.kind === 'date' && (date.isRange || endField)
        ? hyperGanttDate(date.isRange ? date.endTimestamp : date.timestamp) : null;
      return { id, title, status, done, due: due ? format(due, 'yyyy-MM-dd') : undefined };
    });
    for (const row of rows) if (row) tasks.set(row.id, row);
    if (gantt && ganttFields.length) {
      // Reuse the Gantt view's date fallback and column-wide progress rules.
      const mapped = hyperGanttMap({
        view, viewId: view.id, views: [view], databaseId: db.id, rowIds: db.rows.map(row => row.id), cells,
        fields: [], rows: {}, groups: [], settings: null, status: 'ready', error: null, revision: 0, dataRevision: 0,
      }, gantt);
      for (const [rowId, { done, due }] of mapped.tasks) {
        const task = tasks.get(db.id + ':' + rowId);
        if (!task) continue;
        if (done) task.done = true;
        if (due) task.due = format(due, 'yyyy-MM-dd');
      }
    }
  }
  return [...tasks.values()];
}

const folderChanges = [Folder.DidUpdateView, Folder.DidUpdateChildViews, Folder.DidMoveViewToTrash, Folder.DidDeleteView,
  Folder.DidRestoreView, Folder.DidUpdateSectionViews, Folder.DidUpdateWorkspaceViews, Folder.DidUpdateSharedViews, Folder.DidUpdateSharedUsers];
// GetDatabase on large views itself publishes reorder and visibility notifications.
// Only underlying data, schema, grouping, or filter changes need another read.
const taskChanges = [Database.DidUpdateRow, Database.DidUpdateCell, Database.DidUpdateField, Database.DidUpdateFields,
  Database.DidGroupByField, Database.DidUpdateFilter, Database.DidUpdateDatabaseLayout, Database.DidUpdateSettings];

export function useHyperAppProjects(projectId?: string) {
  const { tr } = useTr();
  const workspaceId = useHomeStore(state => state.workspaceSetting?.workspaceId ?? '');
  const account = useHomeStore(state => state.user?.id);
  const scope = account + ':' + workspaceId;
  const [revision, refresh] = useReducer(value => value + 1, 0);
  const [index, setIndex] = useState<HyperAppCatalog>();
  const [snapshot, setSnapshot] = useState<HyperAppSnapshot>();
  const catalog = index?.scope === scope ? index : undefined;
  const untitled = tr('menuAppHeader.defaultNewPageName');
  const projects = useMemo<HyperAppProject[]>(() => hyperAggregateProjects(catalog?.views ?? [])
    .map(view => ({ id: view.id, name: view.name || untitled }))
    .sort((a, b) => a.name.localeCompare(b.name)), [catalog, untitled]);
  const project = projects.find(item => item.id === projectId);

  useEffect(() => {
    if (!workspaceId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const stop = backend.subscribe(subject => {
      if (subject.source === 'Database' || !folderChanges.includes(subject.ty)) return;
      clearTimeout(timer);
      timer = setTimeout(refresh, 150);
    });
    async function discover() {
      const all = unwrap(await backend.allViews());
      if (!active) return;
      const views = await hyperAccessibleProjectViews(projectPaths(all.items), async id => {
        if (!active) return;
        const result = await backend.views.getView(id);
        return result.ok ? result.value : undefined;
      });
      if (active) setIndex({ scope, views });
    }
    void discover().catch(() => { if (active) setIndex({ scope, views: [], failed: true }); });
    return () => { active = false; clearTimeout(timer); stop(); };
  }, [scope, workspaceId, revision]);

  useEffect(() => {
    setSnapshot(undefined);
    if (!catalog || !project) return;
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController;
    const watched = new Set<string>();
    const load = async () => {
      controller?.abort();
      watched.clear();
      controller = new AbortController();
      const { signal } = controller;
      try {
        const tasks = await readTasks(catalog.views, project.id, watched, signal);
        if (!signal.aborted) setSnapshot({ project, tasks });
      } catch {
        if (signal.aborted) return;
        controller.abort();
        setSnapshot({ project, tasks: [], failed: true });
      }
    };
    const stop = backend.subscribe(({ source, id, ty }) => {
      if (source !== 'Database' || !taskChanges.includes(ty)) return;
      if (!watched.has(id) && (ty !== Database.DidUpdateCell || !watched.has(id.slice(0, id.lastIndexOf(':'))))) return;
      clearTimeout(timer);
      timer = setTimeout(load, 150);
    });
    void load();
    return () => { controller.abort(); clearTimeout(timer); stop(); };
  }, [catalog, project]);

  // Gate the snapshot during render, before effect cleanup runs on scope changes.
  const current = snapshot?.project === project ? snapshot : undefined;
  const loading = !catalog || Boolean(project && !current);
  const error = catalog?.failed ? tr('hyperWorkspace.home.projectListUnavailable')
    : catalog && projectId && !project ? tr('hyperApps.projectUnavailable')
    : current?.failed ? tr('hyperApps.tasksUnavailable') : undefined;
  const noStatus = tr('hyperDatabase.noStatus');
  const tasks = useMemo(() => current?.tasks.map(task => task.status ? task : { ...task, status: noStatus }) ?? [], [current, noStatus]);
  return { workspaceId, projects, project, tasks, loading, error, refresh };
}
