import { HYPER_HUB_ORIGIN_FIELD_NAME, HYPER_HUB_PROJECT_ASSIGNMENT_FIELD_NAME } from '@shared/HyperHubSyncFields';
import { hyperMatchStatusOption, hyperHubStateStatusSpec, type HyperHubActiveState } from './hyper-task-hub/HyperHubKanbanSync';
import { hyperReadProjectViews } from './HyperGeneralAggregation';
import { hyperAggregateSources, hyperMapProjects, hyperUnlockedViewLineage } from '@shared/HyperGeneralAggregation';
import { hyperHubHash } from './hyper-task-hub/HyperTaskHubStore';
import { HyperBotsProjectManagement, type HyperBotsProjectOptions } from './HyperBotsProjectManagement';
import { hyperBotsScaffoldProject, type HyperBotsScaffoldDeps, type HyperBotsScaffoldRunOptions } from './HyperBotsProjectScaffold';
import type { HyperBotsCreateProject, HyperBotsProjectMembers, HyperBotsShareProject } from './HyperBotsProjectTools';
import type { HyperBotsDelivery } from '@shared/HyperBots';
import { FieldSettingsChangesetPBSchema, FieldVisibility } from '@shared/protobuf/hyper-database2/field_settings_entities_pb';
import { hyperProjectForView, hyperProjectViews } from '@shared/HyperGeneralProject';
import { hyperIsGeneralCalendar, hyperIsGeneralKanban, hyperIsGeneralProject } from '@shared/HyperTaskView';
import { CalendarLayoutSettingPBSchema } from '@shared/protobuf/hyper-database2/calendar_entities_pb';
import { DateCellChangesetPBSchema, DateCellDataPBSchema, DateTypeOptionPBSchema } from '@shared/protobuf/hyper-database2/date_entities_pb';
import { RepeatedRowIdPBSchema } from '@shared/protobuf/hyper-database2/row_entities_pb';
import { DatabaseLayoutPB, LayoutSettingChangesetPBSchema } from '@shared/protobuf/hyper-database2/setting_entities_pb';
import type { HyperBotsListProjects, HyperBotsCreateProjectView, HyperBotsMoveTask, HyperBotsEventSearch, HyperBotsEventCreate, HyperBotsEventUpdate, HyperBotsEventMove } from './HyperBotsProjectTools';
import { ensureHyperGeneralProjectCore } from './HyperGeneralProjectCore';
import { createHash } from 'node:crypto';
import { addDays, startOfDay } from 'date-fns';
import { create, fromBinary, toBinary, toJson, type DescMessage } from '@bufbuild/protobuf';
import type { HyperBotsCardRow } from '@shared/HyperBots';
import { hyperParseMentions, hyperSerializeMention, type HyperMention } from '@shared/HyperPeopleMentions';
import { HyperPeopleFieldIcon, hyperIsPeopleField } from '@shared/HyperPeopleProperty';
import { hyperTaskViewExtra, hyperTaskViewKind } from '@shared/HyperTaskView';
import { DatabasePBSchema, DatabaseViewIdPBSchema } from '@shared/protobuf/hyper-database2/database_entities_pb';
import { CellChangesetPBSchema, CellIdPBSchema, CellPBSchema, CreateSelectOptionPayloadPBSchema, type CellPB } from '@shared/protobuf/hyper-database2/cell_entities_pb';
import { CheckboxCellDataPBSchema } from '@shared/protobuf/hyper-database2/checkbox_entities_pb';
import { ChecklistCellDataPBSchema } from '@shared/protobuf/hyper-database2/checklist_entities_pb';
import { CreateFieldPayloadPBSchema, FieldChangesetPBSchema, FieldPBSchema, FieldType, GetFieldPayloadPBSchema, RepeatedFieldPBSchema, TypeOptionChangesetPBSchema, type FieldPB } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { RepeatedGroupPBSchema } from '@shared/protobuf/hyper-database2/group_pb';
import { OrderObjectPositionTypePB } from '@shared/protobuf/hyper-database2/position_entities_pb';
import { CreateRowPayloadPBSchema, DatabaseViewRowIdPBSchema, RowMetaPBSchema } from '@shared/protobuf/hyper-database2/row_entities_pb';
import { SelectOptionCellChangesetPBSchema, SelectOptionCellDataPBSchema, SelectOptionColorPB, SelectOptionPBSchema, SingleSelectTypeOptionPBSchema, MultiSelectTypeOptionPBSchema } from '@shared/protobuf/hyper-database2/select_option_entities_pb';
import { DatabaseViewSettingPBSchema } from '@shared/protobuf/hyper-database2/setting_entities_pb';
import { TimeCellDataPBSchema } from '@shared/protobuf/hyper-database2/time_entities_pb';
import { TimestampCellDataPBSchema } from '@shared/protobuf/hyper-database2/timestamp_entities_pb';
import { URLCellDataPBSchema } from '@shared/protobuf/hyper-database2/url_entities_pb';
import { CreateViewPayloadPBSchema, RepeatedViewPBSchema, UpdateViewPayloadPBSchema, ViewIdPBSchema, ViewLayoutPB, ViewPBSchema, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { QueryWorkspacePBSchema, RepeatedWorkspaceMemberPBSchema } from '@shared/protobuf/hyper-user/workspace_pb';
import { HyperBotsGanttTasks } from './HyperBotsGanttTasks';
import { HyperBotsProjectCore, type HyperBotsProjectRequest } from './HyperBotsProjectCore';
import type { HyperBotsProjectCreate, HyperBotsProjectDestination, HyperBotsProjectFindPeople, HyperBotsProjectListViews, HyperBotsProjectSearch, HyperBotsProjectUpdate } from './HyperBotsProjectTools';
import { HyperBotsToolError, type HyperBotsBinding } from './HyperBotsRuntime';

/** Default names of the views hypertask_create_project_view adds, and their card labels. */
const PROJECT_VIEW_NAMES = { board: 'Hyper-Kanban', gantt: 'Hyper-Gantt', calendar: 'Hyper-Event', grid: 'Hyper-Table' } as const;
const PROJECT_VIEW_LAYOUTS = { board: 'Kanban', gantt: 'Gantt', calendar: 'Calendar', grid: 'Table' } as const;
const decoder = new TextDecoder();
const strictDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const textPropertyTypes = new Set([FieldType.RichText, FieldType.Number, FieldType.Summary, FieldType.Translate]);
const propertySchemas = new Map<FieldType, DescMessage>([
  [FieldType.DateTime, DateCellDataPBSchema],
  [FieldType.SingleSelect, SelectOptionCellDataPBSchema],
  [FieldType.MultiSelect, SelectOptionCellDataPBSchema],
  [FieldType.Checkbox, CheckboxCellDataPBSchema],
  [FieldType.URL, URLCellDataPBSchema],
  [FieldType.Checklist, ChecklistCellDataPBSchema],
  [FieldType.LastEditedTime, TimestampCellDataPBSchema],
  [FieldType.CreatedTime, TimestampCellDataPBSchema],
  [FieldType.Time, TimeCellDataPBSchema],
]);
const fold = (value: string) => value.trim().toLowerCase();
const statusKey = (value: string) => fold(value).replace(/[\s_-]+/g, '');
const statuses = [
  { name: 'To Do', color: SelectOptionColorPB.Purple, aliases: ['todo', 'new', 'backlog', 'open', 'notstarted'] },
  { name: 'Doing', color: SelectOptionColorPB.Orange, aliases: ['doing', 'inprogress', 'started', 'active', 'working'] },
  { name: 'Done', color: SelectOptionColorPB.Green, aliases: ['done', 'complete', 'completed', 'closed', 'resolved', 'finished'] },
];
const statusCategory = (label: string) => statuses.find(status => status.aliases.includes(statusKey(label)));
const text = (value: string) => hyperParseMentions(value).map(part => part.kind === 'mention' ? part.person.name : part.text).join('');
const peopleIn = (value: string) => hyperParseMentions(value).flatMap(part => part.kind === 'mention' ? [part.person] : []);
const uniquePeople = (people: HyperMention[]) => [...new Map(people.map(person => [fold(person.email), person])).values()];
const fingerprintFor = (user: string, workspace: string, view: string, rowId?: string) => createHash('sha256').update(JSON.stringify([user, workspace, view, rowId])).digest('hex');
// Event times on approval cards, in the owner's local time like the Outlook cards.
const when = (iso: string, allDay = false, timeZone?: string) => new Date(iso).toLocaleString('en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', ...(allDay ? {} : { hour: '2-digit', minute: '2-digit' }) });
/** Calendars store an all-day end as its last day. A model sends Outlook's exclusive next midnight; keep the offset. */
export function hyperAllDayLastDay<T extends { start?: string; end?: string; allDay?: boolean }>(
  input: T, existing?: { start: string | null; allDay: boolean },
): T {
  const start = input.start ?? existing?.start, allDay = input.allDay ?? existing?.allDay;
  const match = allDay && start && input.end ? /^(\d{4})-(\d{2})-(\d{2})T00:00(?::00(?:\.0+)?)?(.*)$/.exec(input.end) : null;
  if (!match || Date.parse(input.end!) <= Date.parse(start!)) return input;
  const day = new Date(Date.UTC(+match[1]!, +match[2]! - 1, +match[3]! - 1)).toISOString().slice(0, 10);
  return { ...input, end: `${day}T00:00:00${match[4]}` };
}

function selectOptions(field: FieldPB) {
  if (field.fieldType === FieldType.SingleSelect) return fromBinary(SingleSelectTypeOptionPBSchema, field.typeOptionData).options;
  if (field.fieldType === FieldType.MultiSelect) return fromBinary(MultiSelectTypeOptionPBSchema, field.typeOptionData).options;
  return [];
}

function sourcePropertyValue(field: FieldPB, cell: CellPB) {
  const storedType = cell.oneOfFieldType.value;
  if (storedType !== undefined && storedType !== field.fieldType) throw new Error('The property type changed.');
  if (textPropertyTypes.has(field.fieldType)) return strictDecoder.decode(cell.data);
  const schema = propertySchemas.get(field.fieldType);
  if (!schema) throw new Error('This property type cannot be transferred into a description.');
  const value = fromBinary(schema, cell.data);
  // JSON drops unknown fields, including those nested in checklist and select options.
  if (toBinary(schema, value).length !== toBinary(schema, value, { writeUnknownFields: false }).length) throw new Error('The property has unknown data.');
  const json = toJson(schema, value, { alwaysEmitImplicit: true });
  if (field.fieldType !== FieldType.DateTime) return JSON.stringify(json);
  const { timezoneId } = fromBinary(DateTypeOptionPBSchema, field.typeOptionData);
  return JSON.stringify(Object.assign({ timezoneId: timezoneId || Intl.DateTimeFormat().resolvedOptions().timeZone }, json));
}

type MoveProperty = { field: FieldPB; value: string };

/** Select options get new ids on another board, so a moved select value matches by option names. */
export function sameMovedValue(field: FieldPB, copied: string, source: string) {
  if (copied === source) return true;
  if (field.fieldType !== FieldType.SingleSelect && field.fieldType !== FieldType.MultiSelect) return false;
  const names = (value: string) => { try { return JSON.stringify((JSON.parse(value) as { selectOptions?: { name: string }[] }).selectOptions?.map(option => option.name) ?? []); } catch { return null; } };
  const copiedNames = names(copied);
  return copiedNames !== null && copiedNames === names(source);
}

const propertyName = (field: FieldPB) => field.name || field.id;
const unpreserved = (fields: FieldPB[]) => new HyperBotsToolError('refused',
  'HyperTask could not preserve the source properties ' + fields.map(field => '“' + propertyName(field) + '”').join(', ') + '. Transfer them in the app before moving this row.');

function sourcePropertyNote({ field, value }: MoveProperty) {
  const label = propertyName(field) + ': ';
  if (textPropertyTypes.has(field.fieldType)) {
    const display = field.fieldType === FieldType.RichText ? text(value) : value;
    return label + display + (field.fieldType === FieldType.Number || display !== value ? '\n  Raw JSON: ' + JSON.stringify(value) : '');
  }
  const raw = JSON.parse(value) as {
    timestamp?: string; endTimestamp?: string; includeTime?: boolean; isRange?: boolean; timezoneId?: string;
    selectOptions?: { name: string }[]; options?: unknown[]; selectedOptions?: unknown[];
    isChecked?: boolean; content?: string; dateTime?: string; time?: string;
  };
  let display = '';
  switch (field.fieldType) {
    case FieldType.DateTime:
      display = [raw.timestamp, raw.isRange ? raw.endTimestamp : undefined].flatMap(timestamp => {
        if (timestamp === undefined) return [];
        try { return [when(new Date(Number(timestamp) * 1000).toISOString(), !raw.includeTime, raw.timezoneId)]; }
        catch { return [timestamp]; }
      }).join(' \u2013 ');
      break;
    case FieldType.SingleSelect:
    case FieldType.MultiSelect: display = raw.selectOptions?.map(option => option.name).join(', ') ?? ''; break;
    case FieldType.Checkbox: display = raw.isChecked ? 'Checked' : 'Unchecked'; break;
    case FieldType.URL: display = raw.content ?? ''; break;
    case FieldType.Checklist: display = (raw.selectedOptions?.length ?? 0) + '/' + (raw.options?.length ?? 0) + ' complete'; break;
    case FieldType.LastEditedTime:
    case FieldType.CreatedTime: display = raw.dateTime || raw.timestamp || ''; break;
    case FieldType.Time: {
      const time = BigInt(raw.time ?? '0');
      display = [time / 3600n, time % 3600n / 60n, time % 60n].map(part => String(part).padStart(2, '0')).join(':');
      break;
    }
  }
  return label + display + '\n  Raw JSON: ' + value;
}

function eventInRange(event: { start: string | null; end: string | null; allDay: boolean }, input: HyperBotsEventSearch) {
  // Native calendars use local civil days and store the last day inclusively.
  const dayStart = (iso: string) => startOfDay(new Date(iso));
  if (input.start) {
    if (!event.end) return false;
    const start = Date.parse(input.start);
    if (event.allDay ? +addDays(dayStart(event.end), 1) <= start : Date.parse(event.end) < start) return false;
  }
  return !input.end || !!event.start && (event.allDay ? +dayStart(event.start) : Date.parse(event.start)) < Date.parse(input.end);
}

const isHubOriginField = (field: FieldPB) => !field.isPrimary && field.fieldType === FieldType.RichText && field.name === HYPER_HUB_ORIGIN_FIELD_NAME;

function calendarDateField(fields: readonly FieldPB[], fieldId?: string) {
  return fields.find(field => field.id === fieldId && field.fieldType === FieldType.DateTime)
    ?? fields.find(field => field.fieldType === FieldType.DateTime);
}

/** Native tasks in the owner's current workspace. All writes use the same view and row events as the renderer. */
export class HyperBotsProjectTasks {
  private mutations: Promise<unknown> = Promise.resolve();

  private readonly projects: HyperBotsProjectManagement;
  constructor(private readonly request: HyperBotsProjectRequest, private readonly userKey: string, options: HyperBotsProjectOptions = {}) {
    this.projects = new HyperBotsProjectManagement(request, userKey, options);
  }
  bindCreateProject(input: HyperBotsCreateProject, signal: AbortSignal) { return this.projects.bindCreateProject(input, signal); }
  /** A project with its views and, when requested, a homepage, pages, starter tasks and files (see HyperBotsProjectScaffold). */
  createProject(input: HyperBotsCreateProject, signal: AbortSignal, approved?: string | null, scaffold: HyperBotsScaffoldDeps = {}, options?: HyperBotsScaffoldRunOptions) {
    return this.serialize(async () => {
      // Starter files are checked against the account and workspace this setup started in, right before each write.
      const pinned = input.files?.length ? new HyperBotsProjectCore(this.request, this.userKey, signal) : undefined;
      await pinned?.pin();
      return hyperBotsScaffoldProject(input, signal, scaffold, options, {
        createProject: () => this.projects.createProject(input, signal, approved),
        // Already inside the mutation queue: tasks are written directly, once each.
        createTask: task => this.writeTask(task, signal),
        confirmProject: async projectId => {
          if (!pinned) throw new HyperBotsToolError('refused', 'The project could not be checked.');
          await pinned.pin();
          const { items } = await pinned.read('GetAllViews', RepeatedViewPBSchema);
          if (!await this.readProject(pinned, items, projectId)) {
            throw new HyperBotsToolError('refused', 'The project was moved to the trash, removed or is no longer a top-level project, so the file was not saved.');
          }
          await pinned.pin();
        },
      });
    });
  }
  bindProjectMembers(input: HyperBotsProjectMembers, signal: AbortSignal) { return this.projects.bindProjectMembers(input, signal); }
  listProjectMembers(input: HyperBotsProjectMembers, signal: AbortSignal, approved?: string | null) { return this.projects.listProjectMembers(input, signal, approved); }
  bindShareProject(input: HyperBotsShareProject, signal: AbortSignal) { return this.projects.bindShareProject(input, signal); }
  shareProject(input: HyperBotsShareProject, signal: AbortSignal, approved?: string | null, delivery?: HyperBotsDelivery | null, approvalId?: string) {
    return this.serialize(() => this.projects.shareProject(input, signal, approved, delivery, approvalId));
  }

  private core(signal: AbortSignal) { return new HyperBotsProjectCore(this.request, this.userKey, signal); }

  async bindWorkspace(signal: AbortSignal): Promise<HyperBotsBinding> {
    const workspace = await this.core(signal).pin();
    return { destination: 'Current HyperTask workspace', fingerprint: fingerprintFor(this.userKey, workspace, '') };
  }

  async bind(input: HyperBotsProjectDestination & Partial<HyperBotsProjectUpdate> & Pick<Partial<HyperBotsProjectCreate>, 'source'>, signal: AbortSignal): Promise<HyperBotsBinding> {
    const scope = await this.destination(input, signal);
    const cards: HyperBotsCardRow[] = [];
    if (input.rowId && scope.view) {
      const table = await this.table(scope.core, scope.view);
      if (!table.rowIds.includes(input.rowId)) throw new HyperBotsToolError('refused', 'That task is no longer in the selected view. Search for it again.');
      cards.push({ label: 'Existing task', value: (await table.title(input.rowId)).slice(0, 300) || 'Untitled' });
    }
    if (input.title) cards.push({ label: 'Title', value: input.title });
    if (input.source) cards.push({ label: 'Source email', value: [`\u200E\u2068${input.source.subject}\u2069`, input.source.id && `Message ID: ${input.source.id}`, input.source.link].filter(Boolean).join('\n'), long: true });
    if (input.description !== undefined) cards.push({ label: 'Description', value: input.description || 'Clear description', long: true });
    if (input.status) cards.push({ label: 'Status', value: input.status });
    if (input.assignees) cards.push({ label: 'Set assignees', value: input.assignees.map(person => `${person.name} (${person.email})`).join(', ') || 'Clear assignees' });
    if (input.addAssignees) cards.push({ label: 'Tag coworkers', value: input.addAssignees.map(person => `${person.name} (${person.email})`).join(', ') });
    if (input.startDate) cards.push({ label: 'Start', value: input.startDate });
    if (input.endDate) cards.push({ label: 'End', value: input.endDate });
    if (input.clearSchedule) cards.push({ label: 'Schedule', value: 'Clear dates' });
    await scope.core.pin();
    const label = scope.view && scope.kind !== 'general' ? (scope.view.name || 'Untitled') + (scope.kind === 'gantt' ? ' · Gantt' : ' · Kanban') : 'General / Hyper-Kanban';
    return { destination: label, fingerprint: scope.fingerprint, ...(cards.length ? { card: cards } : {}) };
  }

  private async destination(input: HyperBotsProjectDestination & { rowId?: string }, signal: AbortSignal, approved?: string | null) {
    const core = this.core(signal);
    const workspaceId = await core.pin();
    if (!input.viewId && input.view && input.view !== 'general') throw new HyperBotsToolError('args', 'Find the project view first and use its view ID.');
    const picked = input.viewId ?? (await core.read('GetAllViews', RepeatedViewPBSchema)).items.find(view => hyperTaskViewKind(view) === 'general')?.id;
    const view = picked ? await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: picked }) : undefined;
    const kind = view ? hyperTaskViewKind(view) : 'general';
    if (!kind || (input.view && kind !== input.view)) throw new HyperBotsToolError('refused', 'That ID does not identify the requested Kanban or Gantt view.');
    // General is a named workspace destination even when HyperHome has yet to create it.
    const fingerprint = fingerprintFor(this.userKey, workspaceId, input.viewId ?? 'general-kanban', input.rowId);
    if (approved && approved !== fingerprint) throw new HyperBotsToolError('refused', 'The task destination changed since approval. Start another request.');
    return { core, workspaceId, view, kind, fingerprint };
  }

  private async workspace(signal: AbortSignal, approved?: string | null) {
    const core = this.core(signal);
    const workspaceId = await core.pin();
    if (approved && approved !== fingerprintFor(this.userKey, workspaceId, '')) throw new HyperBotsToolError('refused', 'The HyperTask workspace changed since approval. Start another request.');
    return { core, workspaceId };
  }

  async listViews(input: HyperBotsProjectListViews, signal: AbortSignal, approved?: string | null) {
    const { core } = await this.workspace(signal, approved);
    const { items } = await core.read('GetAllViews', RepeatedViewPBSchema);
    const byId = new Map(items.map(view => [view.id, view]));
    const checked = new Map<string, Promise<ViewPB | undefined>>();
    const accessible = (id: string) => {
      let entry = checked.get(id);
      if (!entry) {
        entry = core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: id }).catch(error => {
          signal.throwIfAborted();
          if (error instanceof HyperBotsToolError && error.kind === 'refused') return undefined;
          throw error;
        });
        checked.set(id, entry);
      }
      return entry;
    };
    const output: { viewId: string; view: NonNullable<ReturnType<typeof hyperTaskViewKind>>; name: string; path: string }[] = [];
    const query = fold(input.query ?? '');
    for (const item of items) {
      const kind = hyperTaskViewKind(item);
      if (!kind || (input.view && input.view !== kind)) continue;
      const lineage = [item];
      let parent = byId.get(item.parentViewId);
      while (parent && !lineage.includes(parent)) { lineage.unshift(parent); parent = byId.get(parent.parentViewId); }
      if (query && !fold(lineage.map(view => view.name).join(' / ')).includes(query) && !(kind === 'general' && 'general kanban'.includes(query))) continue;
      const view = await accessible(item.id);
      if (!view || hyperTaskViewKind(view) !== kind) continue;
      const path = (await Promise.all(lineage.map(ancestor => accessible(ancestor.id)))).flatMap(ancestor => ancestor ? [ancestor.name || 'Untitled'] : []).join(' / ');
      if (query && !fold(path).includes(query) && !(kind === 'general' && 'general kanban'.includes(query))) continue;
      output.push({ viewId: view.id, view: kind, name: view.name, path });
      if (output.length >= 40) break;
    }
    await core.pin();
    return { views: output };
  }

  async findPeople(input: HyperBotsProjectFindPeople, signal: AbortSignal, approved?: string | null) {
    const { core, workspaceId } = await this.workspace(signal, approved);
    const { items } = await core.read('GetWorkspaceMembers', RepeatedWorkspaceMemberPBSchema, QueryWorkspacePBSchema, { workspaceId });
    const query = fold(input.query).replace(/^@/, '');
    const matches = items.filter(person => person.email && (fold(person.name).includes(query) || fold(person.email).includes(query)));
    const exact = matches.filter(person => fold(person.name) === query || fold(person.email) === query);
    await core.pin();
    return { people: uniquePeople((exact.length ? exact : matches).slice(0, 15).map(({ name, email }) => ({ name: name || email, email }))) };
  }

  async bindSearch(input: HyperBotsProjectSearch, signal: AbortSignal): Promise<HyperBotsBinding> {
    const scope = await this.destination(input, signal);
    await scope.core.pin();
    return { destination: scope.kind === 'general' ? 'General / All projects' : scope.view?.name ?? 'HyperTask', fingerprint: scope.fingerprint };
  }

  private async aggregateTables(core: HyperBotsProjectCore, kind: 'calendar' | 'tasks') {
    const views = await hyperReadProjectViews(core);
    const candidates = hyperAggregateSources(views, kind);
    // Prefer project rows over their existing General aggregate mirrors.
    const sources = [...candidates, ...views.filter(view => kind === 'calendar' ? hyperIsGeneralCalendar(view) : hyperTaskViewKind(view) === 'general').map(view => ({ view, project: undefined }))];
    const loaded = await hyperMapProjects(sources, async source => {
      try {
        const table = await this.table(core, source.view);
        const dateField = kind === 'calendar' ? calendarDateField(table.fields, table.settings?.layoutSetting?.oneOfCalendar.value?.fieldId) : undefined;
        return { ...source, table, dateField, key: JSON.stringify([table.database.id, dateField?.id]) };
      } catch { return undefined; }
    });
    const generalKeys = new Set(loaded.flatMap(source => source && !source.project ? [source.key] : []));
    const seen = new Set<string>();
    return loaded.flatMap(source => {
      if (!source || seen.has(source.key) || source.project && generalKeys.has(source.key)) return [];
      seen.add(source.key); return [source];
    });
  }
  private async aggregateTasks(core: HyperBotsProjectCore, workspaceId: string, input: HyperBotsProjectSearch) {
    const tables = await this.aggregateTables(core, 'tasks');
    const seen = new Set<string>();
    const rows = [];
    for (const source of tables) {
      const originField = source.table.fields.find(isHubOriginField);
      const origins = new Map(await hyperMapProjects(source.table.rowIds, async rowId => [rowId, originField ? (await source.table.readText(rowId, originField.id)).trim() : ''] as const));
      for (const rowId of source.table.rowIds) {
        const origin = origins.get(rowId);
        const key = origin && /^[a-f0-9]{64}$/.test(origin) ? origin : hyperHubHash('hub-origin', this.userKey, workspaceId, 'hypertask', hyperHubHash(workspaceId, source.table.database.id, rowId));
        if (seen.has(key)) continue;
        seen.add(key); rows.push({ ...source, rowId });
      }
    }
    const offset = input.offset ?? 0, limit = input.limit ?? 15;
    const candidates = input.rowId ? rows.filter(row => row.rowId === input.rowId) : rows.slice(offset);
    const tasks = []; let scanned = 0;
    for (const row of candidates) {
      scanned++;
      if (!input.rowId) {
        const title = await row.table.title(row.rowId);
        if (!title.trim() || input.query && !fold(title).includes(fold(input.query))) continue;
      }
      tasks.push({ ...await row.table.summary(row.rowId), viewId: row.view.id, project: row.project ? { id: row.project.id, name: row.project.name } : null, generalOwn: !row.project });
      if (tasks.length >= limit) break;
    }
    await core.pin();
    return { viewId: tables.find(source => !source.project)?.view.id ?? null, tasks, nextOffset: !input.rowId && scanned < candidates.length ? offset + scanned : null };
  }

  async search(input: HyperBotsProjectSearch, signal: AbortSignal, approved?: string | null, includeProjects = true) {
    const { core, view, kind, workspaceId } = await this.destination(input, signal, approved);
    if (includeProjects && kind === 'general') return this.aggregateTasks(core, workspaceId, input);
    if (!view) return { viewId: null, tasks: [], nextOffset: null };
    const table = await this.table(core, view);
    const offset = input.offset ?? 0, limit = input.limit ?? 15;
    const query = fold(input.query ?? '');
    const rows = input.rowId ? table.rowIds.filter(id => id === input.rowId) : table.rowIds.slice(offset);
    const matches: { rowId: string; title: string }[] = [];
    let scanned = 0;
    while (matches.length < limit && scanned < rows.length) {
      const ids = rows.slice(scanned, scanned + Math.min(16, limit - matches.length));
      const titles = await Promise.all(ids.map(id => table.title(id)));
      for (const [index, title] of titles.entries()) if (input.rowId || (!includeProjects || title.trim()) && fold(title).includes(query)) matches.push({ rowId: ids[index]!, title });
      scanned += ids.length;
    }
    const tasks = await Promise.all(matches.map(async match => ({ ...await table.summary(match.rowId), ...match })));
    await core.pin();
    return { viewId: view.id, tasks, nextOffset: !input.rowId && scanned < rows.length ? offset + scanned : null };
  }

  async updateFromGeneral(viewId: string, rowId: string, update: { state?: HyperHubActiveState; title?: string }, signal: AbortSignal) {
    const { core, view } = await this.destination({ viewId }, signal);
    if (!view || !(await hyperReadProjectViews(core)).some(item => item.id === view.id)) throw new HyperBotsToolError('refused', 'Project task is no longer accessible.');
    const table = await this.table(core, view);
    if (!table.rowIds.includes(rowId)) throw new HyperBotsToolError('refused', 'Project task is no longer available.');
    const status = update.state === undefined ? undefined : hyperMatchStatusOption(update.state, table.statusField ? selectOptions(table.statusField) : [])?.name ?? hyperHubStateStatusSpec(update.state).name;
    await this.prepareMoveStatus(table, status ?? null);
    return this.changeTask(table, { rowId, ...(update.title !== undefined ? { title: update.title } : {}), ...(status ? { status } : {}) }, rowId);
  }

  create(input: HyperBotsProjectCreate, signal: AbortSignal, approved?: string | null) {
    return this.mutate({ ...input, description: this.sourceDescription(input.description, input.source) }, signal, approved);
  }

  update(input: HyperBotsProjectUpdate, signal: AbortSignal, approved?: string | null) {
    return this.mutate(input, signal, approved);
  }

  private mutate(input: HyperBotsProjectCreate | HyperBotsProjectUpdate, signal: AbortSignal, approved?: string | null) {
    return this.serialize(() => this.writeTask(input, signal, approved));
  }

  /** Creates or edits one task. Callers hold the mutation queue (mutate, or a project setup). */
  private async writeTask(input: HyperBotsProjectCreate | HyperBotsProjectUpdate, signal: AbortSignal, approved?: string | null) {
    const scope = await this.destination(input, signal, approved);
    const rowId = 'rowId' in input ? input.rowId : undefined;
    if (scope.kind !== 'gantt' && (input.startDate || input.endDate || ('clearSchedule' in input && input.clearSchedule))) {
      throw new HyperBotsToolError('args', 'Select a Gantt view to change a task schedule.');
    }
    if (!scope.view && rowId) throw new HyperBotsToolError('refused', 'The General Kanban does not have that task.');
    const view = scope.view ?? await scope.core.write('CreateView', ViewPBSchema, CreateViewPayloadPBSchema, {
      parentViewId: (await ensureHyperGeneralProjectCore(scope.core, scope.workspaceId)).id, layout: ViewLayoutPB.Board, name: 'Hyper-Kanban',
      oneOfExtra: { case: 'extra', value: JSON.stringify({ hyper_general_kanban: true }) },
    });
    if (view.oneOfIsLocked.value) throw new HyperBotsToolError('refused', 'The selected view is locked.');
    return this.changeTask(await this.table(scope.core, view), input, rowId);
  }

  private async table(core: HyperBotsProjectCore, view: ViewPB) {
    const args = { value: view.id };
    const database = await core.read('GetDatabase', DatabasePBSchema, DatabaseViewIdPBSchema, args);
    const fields = await core.read('GetFields', RepeatedFieldPBSchema, GetFieldPayloadPBSchema, { viewId: view.id });
    const rowIds = database.rows.map(row => row.id);
    const primary = fields.items.find(field => field.isPrimary && field.fieldType === FieldType.RichText);
    if (!primary) throw new HyperBotsToolError('refused', 'The selected view has no task title field.');
    const kind = hyperTaskViewKind(view);
    const gantt = kind === 'gantt' ? new HyperBotsGanttTasks(core, view, fields.items, rowIds) : undefined;
    const getField = (id: string | null | undefined) => fields.items.find(field => field.id === id);
    const descriptionField = fields.items.find(field => field.fieldType === FieldType.RichText && !field.isPrimary && ['description', 'notes'].includes(fold(field.name)));
    const config = await gantt?.config();
    const [settings, groups] = gantt ? [] : await Promise.all([
      core.read('GetDatabaseSetting', DatabaseViewSettingPBSchema, DatabaseViewIdPBSchema, args),
      core.read('GetGroups', RepeatedGroupPBSchema, DatabaseViewIdPBSchema, args),
    ]);
    const groupField = getField(settings?.groupSettings?.items[0]?.fieldId ?? groups?.items[0]?.fieldId);
    const ganttColorField = getField(config?.color_field_id);
    const requestedColorField = (hyperTaskViewExtra(view)?.hyper_gantt as { color_field_id?: unknown } | undefined)?.color_field_id;
    const statusFromColor = ganttColorField && (requestedColorField === ganttColorField.id || /status/i.test(ganttColorField.name)
      || selectOptions(ganttColorField).some(option => statusCategory(option.name))) ? ganttColorField : undefined;
    const statusField = statusFromColor
      ?? (groupField?.fieldType === FieldType.SingleSelect ? groupField : undefined)
      ?? fields.items.find(field => field.fieldType === FieldType.SingleSelect && statusKey(field.name) === 'status');
    const mappedAssignee = getField(config?.assignee_field_id);
    const peopleField = (mappedAssignee?.fieldType === FieldType.RichText && !mappedAssignee.isPrimary ? mappedAssignee : undefined)
      ?? fields.items.find(field => !field.isPrimary && hyperIsPeopleField(field) && /^(assignees?|owners?|people)$/i.test(field.name))
      ?? fields.items.find(field => !field.isPrimary && hyperIsPeopleField(field));
    const cell = (rowId: string, fieldId: string) => core.read('GetCell', CellPBSchema, CellIdPBSchema, { viewId: view.id, rowId, fieldId });
    const readText = async (rowId: string, fieldId: string) => decoder.decode((await cell(rowId, fieldId)).data);
    const selected = async (rowId: string, fieldId: string) => fromBinary(SelectOptionCellDataPBSchema, (await cell(rowId, fieldId)).data).selectOptions;
    const title = async (rowId: string) => text(await readText(rowId, primary.id));
    const summary = async (rowId: string) => {
      const [name, description, status, people, mapped, dates] = await Promise.all([
        title(rowId), descriptionField ? readText(rowId, descriptionField.id) : '',
        statusField ? selected(rowId, statusField.id) : [], peopleField ? readText(rowId, peopleField.id) : '',
        mappedAssignee && [FieldType.SingleSelect, FieldType.MultiSelect].includes(mappedAssignee.fieldType) ? selected(rowId, mappedAssignee.id) : [],
        gantt?.dates(rowId),
      ]);
      const assignees = peopleIn(people);
      return { rowId, title: name, description, status: status[0]?.name ?? null, assignees: assignees.length ? assignees : mapped.map(option => ({ name: option.name })), ...dates };
    };
    return { core, view, database, rowIds, primary, fields: fields.items, settings, groupField, statusField, peopleField, mappedAssignee, descriptionField, gantt, config, cell, readText, selected, title, summary };
  }

  private async changeTask(table: Awaited<ReturnType<HyperBotsProjectTasks['table']>>, input: HyperBotsProjectCreate | HyperBotsProjectUpdate, rowId?: string, onCreate?: (rowId: string) => void) {
    const { core, view, peopleField } = table;
    if (rowId && !table.rowIds.includes(rowId)) throw new HyperBotsToolError('refused', 'That task is no longer in the selected view. Search for it again.');
    const clearStatus = input.status !== undefined && statusKey(input.status) === 'nostatus';
    const category = statusCategory(input.status ?? 'To Do');
    const options = table.statusField ? selectOptions(table.statusField) : [];
    let status = clearStatus ? undefined : options.find(option => input.status && statusKey(option.name) === statusKey(input.status))
      ?? (category && options.find(option => statusCategory(option.name) === category));
    if (input.status && !clearStatus && !status && (table.statusField || !table.gantt || !category)) {
      throw new HyperBotsToolError('args', options.length ? 'Use one of these statuses: ' + options.map(option => option.name).join(', ') + '.' : 'This view has no matching status column.');
    }
    const addPeople = 'addAssignees' in input ? input.addAssignees : undefined;
    const updatePeople = !!(input.assignees || addPeople);
    const previousPeople = updatePeople && addPeople && input.assignees === undefined && peopleField && rowId ? await table.readText(rowId, peopleField.id) : '';
    const assignees = uniquePeople([...(input.assignees ?? peopleIn(previousPeople)), ...(addPeople ?? [])]);
    if (table.mappedAssignee?.fieldType === FieldType.SingleSelect && assignees.length > 1) {
      throw new HyperBotsToolError('args', 'This Gantt view allows one assignee. Choose one coworker.');
    }
    const applyDates = await table.gantt?.prepareSchedule(input, rowId);
    let statusField = table.statusField;
    let assigneeField = peopleField;
    let descriptionField = table.descriptionField;
    const ganttPatch: Record<string, string> = {};
    const createField = (fieldName: string, fieldType: FieldType, typeOptionData?: Uint8Array) => core.write('CreateField', FieldPBSchema, CreateFieldPayloadPBSchema, {
      viewId: view.id, fieldType, oneOfFieldName: { case: 'fieldName', value: fieldName },
      ...(typeOptionData ? { oneOfTypeOptionData: { case: 'typeOptionData' as const, value: typeOptionData } } : {}),
    });
    if (!statusField && table.gantt && category && input.status && !clearStatus) {
      const statusesWithIds = statuses.map(option => ({ id: statusKey(option.name), name: option.name, color: option.color }));
      statusField = await createField('Status', FieldType.SingleSelect, toBinary(SingleSelectTypeOptionPBSchema, create(SingleSelectTypeOptionPBSchema, { options: statusesWithIds })));
      status = selectOptions(statusField).find(option => statusCategory(option.name) === category);
      if (!status) throw new HyperBotsToolError('refused', 'The view could not create that status.');
      ganttPatch.color_field_id = statusField.id;
    }
    if (updatePeople && !assigneeField && assignees.length) {
      assigneeField = await createField(table.fields.some(field => /^assignees?$/i.test(field.name)) ? 'People' : 'Assignees', FieldType.RichText);
      await core.writeVoid('UpdateField', FieldChangesetPBSchema, { viewId: view.id, fieldId: assigneeField.id, oneOfIcon: { case: 'icon', value: HyperPeopleFieldIcon } });
    }
    if (updatePeople && assigneeField && table.gantt && !table.mappedAssignee) ganttPatch.assignee_field_id = assigneeField.id;
    if (input.description && !descriptionField) descriptionField = await createField('Notes', FieldType.RichText);
    let assigneeOptionIds: string[] = [];
    const mapped = table.mappedAssignee;
    if (updatePeople && mapped && [FieldType.SingleSelect, FieldType.MultiSelect].includes(mapped.fieldType)) {
      const available = selectOptions(mapped);
      for (const person of assignees) {
        let option = available.find(option => fold(option.name) === fold(person.name));
        if (!option) {
          option = await core.read('CreateSelectOption', SelectOptionPBSchema, CreateSelectOptionPayloadPBSchema, { viewId: view.id, fieldId: mapped.id, optionName: person.name });
          await this.writeOptions(core, view.id, mapped, [...available, option]);
          available.push(option);
        }
        assigneeOptionIds.push(option.id);
      }
      if (rowId && addPeople && !input.assignees) {
        assigneeOptionIds = [...new Set([...(await table.selected(rowId, mapped.id)).map(option => option.id), ...assigneeOptionIds])];
        if (mapped.fieldType === FieldType.SingleSelect && assigneeOptionIds.length > 1) throw new HyperBotsToolError('args', 'This Gantt view allows one assignee. Use assignees to replace the current assignment.');
      }
    }
    const textCells: Record<string, string> = {};
    if (input.title !== undefined) textCells[table.primary.id] = input.title;
    if (input.description !== undefined && descriptionField) textCells[descriptionField.id] = input.description;
    if (updatePeople && assigneeField) {
      const priorEmails = new Set(peopleIn(previousPeople).map(person => fold(person.email)));
      const additional = assignees.filter(person => !priorEmails.has(fold(person.email))).map(hyperSerializeMention);
      textCells[assigneeField.id] = [previousPeople, ...additional].filter(Boolean).join(' ');
    }
    let targetRowId = rowId;
    try {
      if (!targetRowId) {
        const data = { ...textCells };
        if (statusField && status) data[statusField.id] = status.id;
        if (mapped && assigneeOptionIds.length) data[mapped.id] = assigneeOptionIds.join(',');
        const created = await core.write('CreateRow', RowMetaPBSchema, CreateRowPayloadPBSchema, {
          viewId: view.id, rowPosition: { position: OrderObjectPositionTypePB.End }, data,
          ...(status && table.groupField?.id === statusField?.id ? { oneOfGroupId: { case: 'groupId', value: status.id } } : {}),
        });
        if (!created.id) throw new HyperBotsToolError('transport', 'HyperTask created a row without returning its ID. Check the selected view before retrying.');
        targetRowId = created.id;
        onCreate?.(targetRowId);
      } else {
        for (const [fieldId, cellChangeset] of Object.entries(textCells)) {
          await core.writeVoid('UpdateCell', CellChangesetPBSchema, { viewId: view.id, rowId: targetRowId, fieldId, cellChangeset });
        }
        const setSelection = async (field: FieldPB, ids: string[]) => {
          const selected = await table.selected(targetRowId!, field.id);
          await core.writeVoid('UpdateSelectOptionCell', SelectOptionCellChangesetPBSchema, {
            cellIdentifier: { viewId: view.id, rowId: targetRowId!, fieldId: field.id }, insertOptionIds: ids,
            deleteOptionIds: selected.filter(option => !ids.includes(option.id)).map(option => option.id),
          });
        };
        if (input.status && statusField) await setSelection(statusField, status ? [status.id] : []);
        if (updatePeople && mapped && [FieldType.SingleSelect, FieldType.MultiSelect].includes(mapped.fieldType)) await setSelection(mapped, assigneeOptionIds);
      }
      await applyDates?.(targetRowId);
      if (Object.keys(ganttPatch).length) {
        const fresh = await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: view.id });
        const extra = hyperTaskViewExtra(fresh);
        await core.writeVoid('UpdateView', UpdateViewPayloadPBSchema, { viewId: view.id, oneOfExtra: { case: 'extra', value: JSON.stringify({ ...extra, hyper_gantt: { ...extra?.hyper_gantt as object | undefined, ...ganttPatch } }) } });
      }
      const currentView = await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: view.id });
      const current = await this.table(core, currentView);
      const task = await current.summary(targetRowId);
      await core.pin();
      return { viewId: view.id, view: hyperTaskViewKind(view), task };
    } catch (error) {
      if (!targetRowId) throw error;
      throw new HyperBotsToolError('transport', `HyperTask could not confirm every change to task ${targetRowId}. Check the task in the selected view before retrying.`);
    }
  }
  private serialize<T>(run: () => Promise<T>): Promise<T> {
    const work = this.mutations.then(run); this.mutations = work.catch(() => {}); return work;
  }
  private hash(value: unknown) { return createHash('sha256').update(JSON.stringify(value, (_, item) => typeof item === 'bigint' ? String(item) : item)).digest('hex'); }
  private verify(approved: string | null | undefined, fingerprint: string) {
    if (approved && approved !== fingerprint) throw new HyperBotsToolError('refused', 'The source or destination changed since approval. Search again and request a new approval.');
  }
  private sourceDescription(description?: string, source?: HyperBotsProjectCreate['source']) {
    return source ? [description, `Source email: ${source.subject}`, source.id && `Message ID: ${source.id}`, source.link].filter(Boolean).join('\n\n') : description;
  }
  private async index(signal: AbortSignal, approved?: string | null) {
    const { core, workspaceId } = await this.workspace(signal, approved);
    const { items } = await core.read('GetAllViews', RepeatedViewPBSchema);
    return { core, workspaceId, items };
  }
  private path(view: ViewPB, items: readonly ViewPB[], byId: ReadonlyMap<string, ViewPB> = new Map(items.map(item => [item.id, item]))) {
    const names: string[] = [], seen = new Set<string>();
    let next: ViewPB | undefined = view;
    while (next && !seen.has(next.id)) { seen.add(next.id); names.unshift(next.name || 'Untitled'); next = byId.get(next.parentViewId); }
    return names.join(' / ');
  }
  /** Approval-card path from the project or General down, each name isolated so Hebrew keeps its own direction. */
  private label(view: ViewPB, items: readonly ViewPB[]) {
    const byId = new Map(items.map(item => [item.id, item])), names: string[] = [], seen = new Set<string>();
    let next: ViewPB | undefined = view;
    const roots = new Set(hyperProjectViews(items).map(item => item.id));
    while (next && !seen.has(next.id) && hyperTaskViewExtra(next)?.is_space !== true) {
      seen.add(next.id); names.unshift(`\u2068${next.name || 'Untitled'}\u2069`);
      if (roots.has(next.id) || hyperIsGeneralProject(next)) break;
      next = byId.get(next.parentViewId);
    }
    return '\u200E' + names.join(' / ');
  }
  /**
   * A dedicated top-level project in the signed-in account's current workspace, or null (General and child views are
   * not projects). The project itself is read with GetView, which checks access, and its name is the one it shows now.
   */
  async projectRef(projectId: string, signal: AbortSignal): Promise<{ id: string; name: string } | null> {
    const { core, items } = await this.index(signal);
    const project = await this.readProject(core, items, projectId);
    if (!project) return null;
    await core.pin();
    return { id: project.id, name: project.name.trim().slice(0, 200) || 'Untitled project' };
  }
  /** The project as GetView returns it (with its access check), when it is still a dedicated top-level project. */
  private async readProject(core: HyperBotsProjectCore, items: readonly ViewPB[], projectId: string): Promise<ViewPB | null> {
    if (!hyperProjectViews(items).some(view => view.id === projectId)) return null;
    let project: ViewPB;
    try { project = await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: projectId }); } catch { return null; }
    // Still a dedicated top-level project as GetView sees it (not moved under another page or into a space).
    if (project.id !== projectId || !hyperProjectViews(items.map(view => view.id === project.id ? project : view)).some(view => view.id === projectId)) return null;
    return project;
  }
  async listProjects(input: HyperBotsListProjects, signal: AbortSignal, approved?: string | null) {
    const { core, items } = await this.index(signal, approved);
    const projects = hyperProjectViews(items).filter(view => !input.query || fold(view.name).includes(fold(input.query)));
    if (!projects.length) { await core.pin(); return { projects: [] }; }
    const byId = new Map(items.map(view => [view.id, view]));
    const viewsByProject = new Map<string, ViewPB[]>(projects.map(project => [project.id, []]));
    for (const view of items) {
      if (!hyperTaskViewKind(view) && view.layout !== ViewLayoutPB.Calendar) continue;
      const project = hyperProjectForView(view, items, byId);
      if (project) viewsByProject.get(project.id)?.push(view);
    }
    const output = [];
    for (const project of projects) {
      await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: project.id });
      const views = viewsByProject.get(project.id)!;
      output.push({ projectId: project.id, name: project.name, path: this.path(project, items, byId), views: await Promise.all(views.map(async item => {
        const view = await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: item.id });
        return { viewId: view.id, kind: view.layout === ViewLayoutPB.Calendar ? 'calendar' : hyperTaskViewKind(view), path: this.path(view, items, byId) };
      })) });
    }
    await core.pin(); return { projects: output };
  }
  private async projectViewScope(input: HyperBotsCreateProjectView, signal: AbortSignal, approved?: string | null) {
    const { core, workspaceId, items } = await this.index(signal);
    const candidate = hyperProjectViews(items).find(view => view.id === input.projectId);
    if (!candidate) throw new HyperBotsToolError('refused', 'Choose a dedicated top-level project returned by hypertask_list_projects. General is not a target project.');
    const project = await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: candidate.id });
    if (project.oneOfIsLocked.value) throw new HyperBotsToolError('refused', 'The project is locked.');
    const fingerprint = this.hash([this.userKey, workspaceId, project.id, project.parentViewId, project.name, input.kind]);
    this.verify(approved, fingerprint); return { core, project, items, fingerprint };
  }
  async bindProjectView(input: HyperBotsCreateProjectView, signal: AbortSignal): Promise<HyperBotsBinding> {
    const { project, items, fingerprint } = await this.projectViewScope(input, signal);
    return { destination: this.label(project, items), fingerprint, card: [{ label: 'View', value: input.name || PROJECT_VIEW_NAMES[input.kind] }, { label: 'Layout', value: PROJECT_VIEW_LAYOUTS[input.kind] }] };
  }
  createProjectView(input: HyperBotsCreateProjectView, signal: AbortSignal, approved?: string | null) {
    return this.serialize(async () => {
      const { core, project, items } = await this.projectViewScope(input, signal, approved);
      const kindOf = (view: ViewPB) => view.layout === ViewLayoutPB.Calendar ? 'calendar' : hyperTaskViewKind(view) ?? (view.layout === ViewLayoutPB.Grid ? 'grid' : undefined);
      const existing = items.find(view => hyperProjectForView(view, items)?.id === project.id && view.id !== project.id && kindOf(view) === input.kind);
      const view = existing ?? await core.write('CreateView', ViewPBSchema, CreateViewPayloadPBSchema, {
        parentViewId: project.id, name: input.name || PROJECT_VIEW_NAMES[input.kind],
        layout: input.kind === 'board' ? ViewLayoutPB.Board : input.kind === 'calendar' ? ViewLayoutPB.Calendar : ViewLayoutPB.Grid,
        ...(input.kind === 'gantt' ? { oneOfExtra: { case: 'extra' as const, value: JSON.stringify({ hyper_layout: 'gantt' }) } } : {}),
      });
      return { projectId: project.id, viewId: view.id, kind: input.kind, path: this.path(view, [...items, view]), created: !existing };
    });
  }
  private async target(core: HyperBotsProjectCore, id: string, calendar: boolean) {
    const { items } = await core.read('GetAllViews', RepeatedViewPBSchema);
    const view = await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: id });
    const project = hyperProjectForView(view, items);
    if (!items.some(item => item.id === id) || !project || !hyperProjectViews(items).some(item => item.id === project.id) ||
      (calendar ? view.layout !== ViewLayoutPB.Calendar : !['board', 'gantt'].includes(hyperTaskViewKind(view) ?? ''))) throw new HyperBotsToolError('refused', 'Choose a Kanban, Gantt or calendar view inside a dedicated project. General is not a distribution target.');
    if (view.oneOfIsLocked.value || project.oneOfIsLocked.value) throw new HyperBotsToolError('refused', 'The destination view or project is locked.');
    return { view, project, items, path: this.path(view, items), label: this.label(view, items) };
  }
  private async findTaskByOrigin(table: Awaited<ReturnType<HyperBotsProjectTasks['table']>>, origin: string) {
    const field = table.fields.find(isHubOriginField);
    if (!field) return;
    for (const rowId of table.rowIds) {
      if ((await table.readText(rowId, field.id)).trim() === origin) return rowId;
    }
  }

  private async previousTaskMirror(
    source: Awaited<ReturnType<HyperBotsProjectTasks['table']>>,
    destination: Awaited<ReturnType<HyperBotsProjectTasks['table']>>,
    items: ViewPB[], projectId: string, origin: string,
  ) {
    const byId = new Map(items.map(view => [view.id, view]));
    const isPreviousView = (view: ViewPB) => {
      const kind = hyperTaskViewKind(view);
      return (kind === 'board' || kind === 'gantt') && hyperProjectForView(view, items, byId)?.id === projectId;
    };
    const seen = new Set([source.database.id, destination.database.id]);
    let mirror: { table: typeof source; rowId: string } | undefined;
    for (const candidate of items.filter(isPreviousView)) {
      const view = await source.core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: candidate.id });
      if (view.id !== candidate.id || !isPreviousView(view)) continue;
      const table = await this.table(source.core, view);
      if (seen.has(table.database.id)) continue;
      seen.add(table.database.id);
      const rowId = await this.findTaskByOrigin(table, origin);
      if (!rowId) continue;
      if (!hyperUnlockedViewLineage(view, items, byId)) throw new HyperBotsToolError('refused', 'The previous project or task view is locked.');
      if (mirror) throw new HyperBotsToolError('refused', 'Multiple rows match this task in the previous project. Open the intended row and move it directly.');
      mirror = { table, rowId };
    }
    return mirror;
  }

  private async moveTaskScope(input: HyperBotsMoveTask, signal: AbortSignal, approved?: string | null) {
    const scope = await this.destination(input, signal);
    if (!scope.view || scope.view.oneOfIsLocked.value) throw new HyperBotsToolError('refused', 'The source task view is unavailable or locked.');
    const source = await this.table(scope.core, scope.view), target = await this.target(scope.core, input.targetViewId, false);
    if (!source.rowIds.includes(input.rowId)) throw new HyperBotsToolError('refused', 'That task is no longer in the selected view.');
    const destination = await this.table(scope.core, target.view);
    if (source.database.id === destination.database.id) throw new HyperBotsToolError('refused', 'These views share a database; the task is already available in the destination.');
    const originField = source.fields.find(isHubOriginField);
    const originValue = originField ? await source.readText(input.rowId, originField.id) : '';
    const origin = originValue.trim();
    const synced = /^[a-f0-9]{64}$/.test(origin);
    const assignmentField = synced && hyperIsGeneralKanban(source.view) ? source.fields.find(field =>
      !field.isPrimary && field.fieldType === FieldType.RichText && field.name === HYPER_HUB_PROJECT_ASSIGNMENT_FIELD_NAME) : undefined;
    const previousProjectId = assignmentField ? (await source.readText(input.rowId, assignmentField.id)).trim() : undefined;
    const reassigning = !!previousProjectId && previousProjectId !== target.project.id;
    const previous = reassigning ? await this.previousTaskMirror(source, destination, target.items, previousProjectId, origin) : undefined;
    const moving = previous ?? { table: source, rowId: input.rowId };
    const task = await moving.table.summary(moving.rowId);
    if (!moving.table.gantt && moving.table.fields.some(field => field.fieldType === FieldType.DateTime)) {
      const dates = new HyperBotsGanttTasks(scope.core, moving.table.view, moving.table.fields, moving.table.rowIds);
      Object.assign(task, await dates.dates(moving.rowId));
    }
    const fingerprint = this.hash([scope.fingerprint, scope.view.parentViewId, scope.view.name, input.targetViewId, target.path, target.view.oneOfExtra,
      originValue, previousProjectId, previous?.table.view.id, task]);
    this.verify(approved, fingerprint);
    return { ...scope, source, target, destination, task, origin, synced, reassigning, previous, moving, fingerprint };
  }
  async bindMoveTask(input: HyperBotsMoveTask, signal: AbortSignal): Promise<HyperBotsBinding> {
    const { moving, target, task, fingerprint } = await this.moveTaskScope(input, signal);
    return { destination: target.label, fingerprint, card: [{ label: 'Task', value: `\u200E\u2068${task.title}\u2069` }, { label: 'From', value: this.label(moving.table.view, target.items) }, { label: 'To', value: target.label }, { label: 'Description', value: task.description || 'No description', long: !!task.description }, { label: 'Status', value: task.status || 'No status' }, { label: 'Assignees', value: task.assignees.map(person => person.name).join(', ') || 'None' }, ...(task.startDate ? [{ label: 'Start date', value: task.startDate }] : []), ...(task.endDate ? [{ label: 'End date', value: task.endDate }] : [])] };
  }
  private async sourceProperties(table: Awaited<ReturnType<HyperBotsProjectTasks['table']>>, rowId: string, keep = false, fields = table.fields) {
    if (!keep) {
      const unverified = () => new HyperBotsToolError('refused', 'HyperTask could not verify the source row’s document and attachments. Inspect the row in the app before moving it.');
      const meta = await table.core.read('GetRowMeta', RowMetaPBSchema, DatabaseViewRowIdPBSchema, { viewId: table.view.id, rowId })
        .catch(() => { throw unverified(); });
      if (meta.id !== rowId) throw unverified();
      const isDocumentEmpty = meta.oneOfIsDocumentEmpty.value, attachmentCount = meta.oneOfAttachmentCount.value;
      if (isDocumentEmpty === false || (attachmentCount ?? 0n) > 0n) throw new HyperBotsToolError('refused', 'This row has document content or attachments. Keep it in place until those are transferred in the app.');
      if (isDocumentEmpty !== true || attachmentCount !== 0n) throw unverified();
    }
    // Assignment keeps the source row. Its mirror only needs the original summary and supplemental properties.
    const mirrored = new Set([table.primary.id, table.descriptionField?.id, table.statusField?.id, table.peopleField?.id,
      table.mappedAssignee?.id, table.config?.start_field_id, table.config?.end_field_id]);
    const properties: MoveProperty[] = [];
    for (const field of fields) {
      if (keep && (mirrored.has(field.id) || (field.fieldType === FieldType.RichText && /^HyperTask (Hub origin|project assignment)$/i.test(field.name)))) continue;
      const cell = await table.cell(rowId, field.id).catch(() => { throw unpreserved([field]); });
      // An existing checkbox or time cell can encode false or zero as empty bytes.
      const hasDefault = cell.oneOfFieldType.value === field.fieldType && (field.fieldType === FieldType.Checkbox || field.fieldType === FieldType.Time);
      if (!cell.data.length && !hasDefault) continue;
      try {
        properties.push({ field, value: sourcePropertyValue(field, cell) });
      } catch {
        if (!keep) throw unpreserved([field]);
      }
    }
    return properties;
  }

  private async copyForMove<T>(destination: Awaited<ReturnType<HyperBotsProjectTasks['table']>>, copy: (onCreate: (rowId: string) => void) => Promise<T>) {
    let rowId: string | undefined;
    try { return await copy(id => { rowId = id; }); }
    catch (error) {
      if (!rowId) throw error;
      try { await destination.core.writeVoid('DeleteRows', RepeatedRowIdPBSchema, { viewId: destination.view.id, rowIds: [rowId] }); }
      catch {
        throw new HyperBotsToolError('transport', `${error instanceof Error ? error.message : String(error)} HyperTask kept the source and could not confirm cleanup of destination row ${rowId}. Inspect that row before retrying.`);
      }
      throw error;
    }
  }

  private async verifyMove(
    source: Awaited<ReturnType<HyperBotsProjectTasks['table']>>, sourceRowId: string, properties: MoveProperty[],
    destination: Awaited<ReturnType<HyperBotsProjectTasks['table']>>, rowId: string, schedule = '',
  ) {
    const { core, view } = destination;
    const current = await this.table(core, await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: view.id }));
    const dateField = (table: typeof source) => calendarDateField(table.fields, table.settings?.layoutSetting?.oneOfCalendar.value?.fieldId);
    // Mappings are candidates. Each source value still needs a matching cell read or a verified note.
    const mapped = new Map<string | null | undefined, FieldPB | undefined>(source.view.layout === ViewLayoutPB.Calendar
      ? [[dateField(source)?.id, dateField(current)]]
      : [
        [source.statusField?.id, current.statusField],
        [source.peopleField?.id, current.peopleField],
        [source.mappedAssignee?.id, current.mappedAssignee ?? current.peopleField],
        [source.config?.start_field_id, current.fields.find(field => field.id === current.config?.start_field_id)],
        [source.config?.end_field_id, current.fields.find(field => field.id === current.config?.end_field_id)],
      ]);
    mapped.set(source.primary.id, current.primary);
    const originField = source.view.layout !== ViewLayoutPB.Calendar ? source.fields.find(isHubOriginField) : undefined;
    const originalNotes = properties.find(property => property.field.id === source.descriptionField?.id);
    const supplemental: MoveProperty[] = [];
    for (const property of properties) {
      if (property === originalNotes) continue;
      const isHubOrigin = property.field.id === originField?.id && /^[a-f0-9]{64}$/.test(property.value.trim());
      const field = isHubOrigin ? current.fields.find(isHubOriginField) : mapped.get(property.field.id);
      if (field?.fieldType === property.field.fieldType && field.id !== current.descriptionField?.id) {
        try {
          if (sameMovedValue(field, sourcePropertyValue(field, await current.cell(rowId, field.id)), property.value)) continue;
        } catch { /* The notes must carry any value the destination field could not confirm. */ }
      }
      if (isHubOrigin) throw unpreserved([property.field]);
      supplemental.push(property);
    }
    const notes = [
      originalNotes && (schedule || supplemental.length ? sourcePropertyNote(originalNotes) : originalNotes.value),
      schedule,
      supplemental.length && 'Source properties:\n' + supplemental.map(sourcePropertyNote).join('\n'),
    ].filter(Boolean).join('\n\n');
    if (notes) {
      const fallbackFields = [...(originalNotes ? [originalNotes.field] : []), ...supplemental.map(property => property.field)];
      try {
        const field = current.descriptionField ?? await core.write('CreateField', FieldPBSchema, CreateFieldPayloadPBSchema, {
          viewId: view.id, fieldType: FieldType.RichText, oneOfFieldName: { case: 'fieldName', value: 'Notes' },
        });
        await core.writeVoid('UpdateCell', CellChangesetPBSchema, { viewId: view.id, rowId, fieldId: field.id, cellChangeset: notes });
        if (sourcePropertyValue(field, await current.cell(rowId, field.id)) !== notes) throw unpreserved(fallbackFields);
      } catch { throw unpreserved(fallbackFields); }
    }

    // Recheck the live source before deleting it, including fields added while the copy was written.
    const expected = new Map(properties.map(property => [property.field.id, property]));
    const fields = await core.read('GetFields', RepeatedFieldPBSchema, GetFieldPayloadPBSchema, { viewId: source.view.id });
    for (const { field, value } of await this.sourceProperties(source, sourceRowId, false, fields.items)) {
      const previous = expected.get(field.id);
      if (previous?.value !== value || previous.field.name !== field.name || previous.field.fieldType !== field.fieldType) throw unpreserved([field]);
    }
    return notes;
  }
  private async writeOptions(core: HyperBotsProjectCore, viewId: string, field: FieldPB, options: ReturnType<typeof selectOptions>) {
    const data = field.fieldType === FieldType.SingleSelect ? toBinary(SingleSelectTypeOptionPBSchema, create(SingleSelectTypeOptionPBSchema, { options })) : toBinary(MultiSelectTypeOptionPBSchema, create(MultiSelectTypeOptionPBSchema, { options }));
    // InsertOrUpdateSelectOption also edits a cell and requires an existing row; schema edits use the field event.
    await core.writeVoid('UpdateFieldTypeOption', TypeOptionChangesetPBSchema, { viewId, fieldId: field.id, typeOptionData: data });
    field.typeOptionData = data;
  }
  private async prepareMoveStatus(table: Awaited<ReturnType<HyperBotsProjectTasks['table']>>, status: string | null) {
    if (!status || selectOptions(table.statusField ?? create(FieldPBSchema)).some(option => option.name === status)) return;
    const field = table.statusField ?? await table.core.write('CreateField', FieldPBSchema, CreateFieldPayloadPBSchema, { viewId: table.view.id, fieldType: FieldType.SingleSelect, oneOfFieldName: { case: 'fieldName', value: 'Status' } });
    const option = await table.core.read('CreateSelectOption', SelectOptionPBSchema, CreateSelectOptionPayloadPBSchema, { viewId: table.view.id, fieldId: field.id, optionName: status });
    await this.writeOptions(table.core, table.view.id, field, [...selectOptions(field), option]);
    table.statusField = field;
  }
  private async setRichText(table: Awaited<ReturnType<HyperBotsProjectTasks['table']>>, rowId: string, name: string, value: string) {
    const matches = table.fields.filter(field => field.name === name);
    if (matches.length > 1 || matches[0] && (matches[0].isPrimary || matches[0].fieldType !== FieldType.RichText)) throw new HyperBotsToolError('refused', `The ${name} field is ambiguous or has the wrong type.`);
    const field = matches[0] ?? await table.core.write('CreateField', FieldPBSchema, CreateFieldPayloadPBSchema, { viewId: table.view.id, fieldType: FieldType.RichText, oneOfFieldName: { case: 'fieldName', value: name } });
    if (!matches.length) {
      table.fields.push(field);
      await table.core.writeVoid('UpdateFieldSettings', FieldSettingsChangesetPBSchema, { viewId: table.view.id, fieldId: field.id, oneOfVisibility: { case: 'visibility', value: FieldVisibility.AlwaysHidden } });
    }
    await table.core.writeVoid('UpdateCell', CellChangesetPBSchema, { viewId: table.view.id, rowId, fieldId: field.id, cellChangeset: value });
  }
  private async assignGeneralTask(table: Awaited<ReturnType<HyperBotsProjectTasks['table']>>, rowId: string, project: ViewPB) {
    const { core, view } = table;
    const projectFields = table.fields.filter(field => /^projects?$/i.test(field.name));
    if (projectFields.length > 1) throw new HyperBotsToolError('refused', 'The source Project property is ambiguous.');
    const projectField = projectFields[0] ?? await core.write('CreateField', FieldPBSchema, CreateFieldPayloadPBSchema, { viewId: view.id, fieldType: FieldType.SingleSelect, oneOfFieldName: { case: 'fieldName', value: 'Project' } });
    if (projectField.fieldType === FieldType.RichText) await core.writeVoid('UpdateCell', CellChangesetPBSchema, { viewId: view.id, rowId, fieldId: projectField.id, cellChangeset: project.name });
    else if ([FieldType.SingleSelect, FieldType.MultiSelect].includes(projectField.fieldType)) {
      let option = selectOptions(projectField).find(option => option.name === project.name);
      if (!option) { option = await core.read('CreateSelectOption', SelectOptionPBSchema, CreateSelectOptionPayloadPBSchema, { viewId: view.id, fieldId: projectField.id, optionName: project.name }); await this.writeOptions(core, view.id, projectField, [...selectOptions(projectField), option]); }
      await core.writeVoid('UpdateSelectOptionCell', SelectOptionCellChangesetPBSchema, { cellIdentifier: { viewId: view.id, rowId, fieldId: projectField.id }, insertOptionIds: [option.id], deleteOptionIds: (await table.selected(rowId, projectField.id)).filter(item => item.id !== option.id).map(item => item.id) });
    } else throw new HyperBotsToolError('refused', 'The source Project property must be text or a select property.');
    await this.setRichText(table, rowId, HYPER_HUB_PROJECT_ASSIGNMENT_FIELD_NAME, project.id);
  }

  moveTask(input: HyperBotsMoveTask, signal: AbortSignal, approved?: string | null) {
    return this.serialize(async () => {
      const { core, source, target, destination, task, origin, synced, reassigning, previous, moving } = await this.moveTaskScope(input, signal, approved);
      const generalView = synced ? target.items.find(hyperIsGeneralKanban) : undefined;
      const general = synced && hyperIsGeneralKanban(source.view) ? source : generalView ? await this.table(core, generalView) : undefined;
      const sourceRetained = !!general && general.database.id === source.database.id;
      const generalRowId = sourceRetained ? input.rowId : general ? await this.findTaskByOrigin(general, origin) : undefined;
      if (generalRowId && general?.view.oneOfIsLocked.value) throw new HyperBotsToolError('refused', 'The General Kanban is locked.');
      const destinationRowId = synced ? await this.findTaskByOrigin(destination, origin) : undefined;
      let copied;
      // A retry can find the verified destination after deletion but before General was updated.
      if (reassigning && !previous && destinationRowId) {
        copied = { viewId: destination.view.id, view: hyperTaskViewKind(destination.view), task: await destination.summary(destinationRowId) };
      } else {
        const keepMovingRow = sourceRetained && !previous;
        if (task.assignees.some(person => !('email' in person))) throw new HyperBotsToolError('refused', 'Resolve the source assignee names to verified email addresses before moving this task.');
        const properties = await this.sourceProperties(moving.table, moving.rowId, keepMovingRow);
        const movingOriginField = moving.table.fields.find(isHubOriginField);
        const movingOrigin = properties.find(property => property.field.id === movingOriginField?.id)?.value;
        if (synced && !keepMovingRow && movingOrigin?.trim() !== origin) {
          throw new HyperBotsToolError('refused', 'The source task changed before it could be moved. Search again and request a new approval.');
        }
        const schedule = !destination.gantt && (task.startDate || task.endDate) ? `Schedule: ${task.startDate || ''} → ${task.endDate || ''}` : '';
        const description = keepMovingRow ? [task.description, schedule,
          properties.length && 'Source properties:\n' + properties.map(({ field, value }) => propertyName(field) + ': ' + value).join('\n'),
        ].filter(Boolean).join('\n\n') : undefined;
        await this.prepareMoveStatus(destination, task.status);
        copied = await this.copyForMove(destination, async onCreate => {
          const saved = await this.changeTask(destination, { title: task.title, description, status: task.status ?? 'No status',
            assignees: task.assignees as HyperMention[], ...(destination.gantt ? { startDate: task.startDate ?? undefined, endDate: task.endDate ?? undefined } : {}),
          }, destinationRowId, onCreate);
          if (synced) await this.setRichText(destination, saved.task.rowId, HYPER_HUB_ORIGIN_FIELD_NAME, movingOrigin ?? origin);
          if (!keepMovingRow) {
            const notes = await this.verifyMove(moving.table, moving.rowId, properties, destination, saved.task.rowId, schedule);
            if (notes) saved.task.description = notes;
          }
          return saved;
        });
      }
      let problem = 'Source removal or project assignment';
      try {
        if (previous) {
          problem = 'Removal of the previous project mirror';
          await core.writeVoid('DeleteRows', RepeatedRowIdPBSchema, { viewId: previous.table.view.id, rowIds: [previous.rowId] });
          problem = 'Updating the General project assignment';
        }
        if (general && generalRowId) await this.assignGeneralTask(general, generalRowId, target.project);
        if (!sourceRetained) {
          await core.writeVoid('DeleteRows', RepeatedRowIdPBSchema, { viewId: source.view.id, rowIds: [input.rowId] });
        }
      } catch (error) {
        return { moved: false, partial: true, sourceViewId: source.view.id, sourceRowId: input.rowId, destinationViewId: copied.viewId, destinationRowId: copied.task.rowId,
          message: `Destination task ${copied.task.rowId} is saved. ${problem} could not be confirmed. Inspect both rows before retrying. ${error instanceof Error ? error.message : String(error)}` };
      }
      return { moved: true, visibleInGeneral: true, project: { id: target.project.id, name: target.project.name }, message: 'The task stays visible in General as a project item.', mode: sourceRetained ? 'project-assignment' : 'move', sourceRetained, sourceViewId: source.view.id, sourceRowId: input.rowId, ...copied };
    });
  }
  async listCalendars(input: HyperBotsListProjects, signal: AbortSignal, approved?: string | null) {
    const { core, items } = await this.index(signal, approved);
    const views = [];
    for (const item of items) {
      if (item.layout !== ViewLayoutPB.Calendar || input.query && !fold(this.path(item, items)).includes(fold(input.query))) continue;
      const view = await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: item.id });
      views.push({ viewId: view.id, name: view.name, path: this.path(view, items), general: hyperIsGeneralCalendar(view), projectId: hyperProjectForView(view, items)?.id ?? null });
    }
    await core.pin(); return { calendars: views };
  }
  private async eventScope(input: { viewId?: string; rowId?: string }, signal: AbortSignal) {
    const { core, workspaceId, items } = await this.index(signal);
    const id = input.viewId ?? items.find(hyperIsGeneralCalendar)?.id;
    const view = id ? await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: id }) : undefined;
    if (view && (view.layout !== ViewLayoutPB.Calendar || !items.some(item => item.id === view.id))) throw new HyperBotsToolError('refused', 'That ID does not identify a native calendar in the current workspace.');
    const table = view && await this.table(core, view);
    const configured = table?.settings?.layoutSetting?.oneOfCalendar.value;
    const dateField = table && calendarDateField(table.fields, configured?.fieldId);
    if (input.rowId && !table?.rowIds.includes(input.rowId)) throw new HyperBotsToolError('refused', 'That event is no longer in the selected calendar.');
    const event = input.rowId && table ? await this.eventSummary(table, dateField?.id, input.rowId) : undefined;
    const fingerprint = this.hash([this.userKey, workspaceId, input.viewId ?? 'general-calendar', view?.parentViewId, view?.name, configured, dateField?.id, event]);
    return { core, workspaceId, items, view, table, configured, dateField, event, fingerprint };
  }
  private async eventSummary(table: Awaited<ReturnType<HyperBotsProjectTasks['table']>>, dateFieldId: string | undefined, rowId: string) {
    const task = await table.summary(rowId);
    const cell = dateFieldId && await table.core.read('GetCell', CellPBSchema, CellIdPBSchema, { viewId: table.view.id, rowId, fieldId: dateFieldId });
    const date = cell ? fromBinary(DateCellDataPBSchema, cell.data) : undefined;
    const timestamp = date?.oneOfTimestamp.value, end = date?.isRange ? date.oneOfEndTimestamp.value : timestamp;
    const iso = (value: bigint | undefined) => value === undefined ? null : new Date(Number(value) * 1000).toISOString();
    return { rowId, title: task.title, description: task.description, start: iso(timestamp), end: iso(end), allDay: !date?.includeTime };
  }
  async bindEvent(raw: Partial<HyperBotsEventCreate> & { rowId?: string }, signal: AbortSignal): Promise<HyperBotsBinding> {
    const scope = await this.eventScope(raw, signal);
    const input = hyperAllDayLastDay(raw, scope.event);
    const allDay = input.allDay ?? scope.event?.allDay;
    const card: HyperBotsCardRow[] = [];
    if (scope.event) card.push({ label: 'Existing event', value: `\u200E\u2068${scope.event.title}\u2069` });
    if (input.title) card.push({ label: 'Title', value: `\u200E\u2068${input.title}\u2069` });
    if (input.description !== undefined || input.source) card.push({ label: 'Description', value: this.sourceDescription(input.description, input.source) || 'Clear description', long: true });
    if (input.start) card.push({ label: 'Start', value: when(input.start, allDay) });
    if (input.end) card.push({ label: 'End', value: when(input.end, allDay) });
    if (input.allDay !== undefined) card.push({ label: 'All day', value: input.allDay ? 'Yes' : 'No' });
    await scope.core.pin();
    return { destination: scope.view ? this.label(scope.view, scope.items) : '\u200EGeneral / Hyper-Event', fingerprint: scope.fingerprint, card };
  }
  async searchEvents(input: HyperBotsEventSearch, signal: AbortSignal, approved?: string | null) {
    const scope = await this.eventScope({ ...input, rowId: undefined }, signal); this.verify(approved, scope.fingerprint);
    if (!scope.view || hyperIsGeneralCalendar(scope.view)) return this.aggregateEvents(scope.core, input);
    if (!scope.table) return { viewId: null, events: [], nextOffset: null };
    if (input.start && input.end && Date.parse(input.end) <= Date.parse(input.start)) throw new HyperBotsToolError('args', 'End must follow start.');
    const offset = input.offset ?? 0, limit = input.limit ?? 15;
    const ids = input.rowId ? [input.rowId] : scope.table.rowIds.slice(offset);
    const events = []; let scanned = 0;
    for (const id of ids) {
      const event = await this.eventSummary(scope.table, scope.dateField?.id, id); scanned++;
      if (!input.rowId && !event.title.trim()) continue;
      if (input.query && !fold(event.title).includes(fold(input.query))) continue;
      if (!eventInRange(event, input)) continue;
      events.push(event); if (events.length >= limit) break;
    }
    await scope.core.pin(); return { viewId: scope.view!.id, events, nextOffset: !input.rowId && scanned < ids.length ? offset + scanned : null };
  }
  private async aggregateEvents(core: HyperBotsProjectCore, input: HyperBotsEventSearch) {
    if (input.start && input.end && Date.parse(input.end) <= Date.parse(input.start)) throw new HyperBotsToolError('args', 'End must follow start.');
    const tables = await this.aggregateTables(core, 'calendar');
    const rows = [];
    for (const source of tables) {
      for (const rowId of new Set(source.table.rowIds)) rows.push({ ...source, rowId });
    }
    const offset = input.offset ?? 0, limit = input.limit ?? 15;
    const candidates = input.rowId ? rows.filter(row => row.rowId === input.rowId) : rows.slice(offset);
    const events = []; let scanned = 0;
    for (const row of candidates) {
      scanned++;
      const event = await this.eventSummary(row.table, row.dateField?.id, row.rowId);
      if (!input.rowId && !event.title.trim()) continue;
      if (input.query && !fold(event.title).includes(fold(input.query))) continue;
      if (!eventInRange(event, input)) continue;
      events.push({ ...event, viewId: row.view.id, project: row.project ? { id: row.project.id, name: row.project.name } : null, generalOwn: !row.project });
      if (events.length >= limit) break;
    }
    await core.pin();
    return { viewId: tables.find(source => !source.project)?.view.id ?? null, events, nextOffset: !input.rowId && scanned < candidates.length ? offset + scanned : null };
  }
  createEvent(input: HyperBotsEventCreate, signal: AbortSignal, approved?: string | null) { return this.serialize(() => this.writeEvent(hyperAllDayLastDay(input), signal, approved)); }
  updateEvent(input: HyperBotsEventUpdate, signal: AbortSignal, approved?: string | null) { return this.serialize(() => this.writeEvent(input, signal, approved)); }
  private async writeEvent(input: HyperBotsEventCreate | HyperBotsEventUpdate, signal: AbortSignal, approved?: string | null, onCreate?: (rowId: string) => void) {
    let scope = await this.eventScope(input, signal); this.verify(approved, scope.fingerprint);
    if (!scope.view) {
      const general = await ensureHyperGeneralProjectCore(scope.core, scope.workspaceId);
      const view = await scope.core.write('CreateView', ViewPBSchema, CreateViewPayloadPBSchema, { parentViewId: general.id, layout: ViewLayoutPB.Calendar, name: 'Hyper-Event', oneOfExtra: { case: 'extra', value: JSON.stringify({ hyper_general_calendar: true }) } });
      scope = await this.eventScope({ ...input, viewId: view.id }, signal);
    }
    if (scope.view!.oneOfIsLocked.value) throw new HyperBotsToolError('refused', 'The calendar is locked.');
    const start = input.start ?? scope.event?.start;
    if (!start) throw new HyperBotsToolError('args', 'Specify a start time.');
    const allDay = input.allDay ?? scope.event?.allDay ?? false;
    const requestedEnd = scope.event ? hyperAllDayLastDay(input, scope.event).end : input.end;
    const end = requestedEnd ?? (input.start === undefined ? scope.event?.end : undefined) ?? new Date(Date.parse(start) + (allDay ? 0 : 3_600_000)).toISOString();
    if (!Number.isFinite(Date.parse(start)) || !Number.isFinite(Date.parse(end)) || Date.parse(end) < Date.parse(start)) throw new HyperBotsToolError('args', 'Event end must be at or after start.');
    const table = scope.table!;
    let dateField = scope.dateField;
    if (!dateField) dateField = await scope.core.write('CreateField', FieldPBSchema, CreateFieldPayloadPBSchema, { viewId: scope.view!.id, fieldType: FieldType.DateTime, oneOfFieldName: { case: 'fieldName', value: 'Date' } });
    if (scope.configured?.fieldId !== dateField.id) await scope.core.writeVoid('SetLayoutSetting', LayoutSettingChangesetPBSchema, {
      viewId: scope.view!.id, layoutType: DatabaseLayoutPB.Calendar, oneOfCalendar: { case: 'calendar', value: create(CalendarLayoutSettingPBSchema, { ...create(CalendarLayoutSettingPBSchema), ...scope.configured, fieldId: dateField.id }) },
    });
    const rowId = 'rowId' in input ? input.rowId : undefined;
    const description = this.sourceDescription(input.description ?? (input.source ? scope.event?.description : undefined), input.source);
    // An update writes the title only when the caller changes it, so mentions in the stored title survive.
    const saved = await this.changeTask(table, rowId ? { rowId, title: input.title, description } : { title: input.title ?? scope.event!.title, description }, rowId, onCreate);
    try {
      await scope.core.writeVoid('UpdateDateCell', DateCellChangesetPBSchema, { cellId: { viewId: scope.view!.id, rowId: saved.task.rowId, fieldId: dateField.id },
        oneOfTimestamp: { case: 'timestamp', value: BigInt(Math.floor(Date.parse(start) / 1000)) },
        // The core ignores a whole date change that has an end but is not a range, so an event that starts and ends at the
        // same moment (a one-day all-day event) sends no end.
        ...(Date.parse(end) !== Date.parse(start) ? { oneOfEndTimestamp: { case: 'endTimestamp' as const, value: BigInt(Math.floor(Date.parse(end) / 1000)) } } : {}),
        oneOfIncludeTime: { case: 'includeTime', value: !allDay }, oneOfIsRange: { case: 'isRange', value: Date.parse(end) !== Date.parse(start) },
      });
      const refreshed = await this.table(scope.core, scope.view!);
      return { viewId: scope.view!.id, event: await this.eventSummary(refreshed, dateField.id, saved.task.rowId) };
    } catch (error) {
      throw new HyperBotsToolError('transport', `Event row ${saved.task.rowId} is saved in calendar ${scope.view!.id}, but its dates could not be confirmed. Inspect this row before retrying. ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  private async moveEventScope(input: HyperBotsEventMove, signal: AbortSignal, approved?: string | null) {
    const scope = await this.eventScope(input, signal);
    if (!scope.view || scope.view.oneOfIsLocked.value || !scope.event?.start) throw new HyperBotsToolError('refused', 'The source calendar is locked or the event has no date.');
    const target = await this.target(scope.core, input.targetViewId, true);
    const destination = await this.table(scope.core, target.view);
    if (scope.table!.database.id === destination.database.id) throw new HyperBotsToolError('refused', 'These calendars share a database; the event is already available in the destination.');
    const fingerprint = this.hash([scope.fingerprint, target.view.id, target.path, target.view.oneOfExtra]); this.verify(approved, fingerprint);
    return { ...scope, target, destination, fingerprint };
  }
  async bindMoveEvent(input: HyperBotsEventMove, signal: AbortSignal): Promise<HyperBotsBinding> {
    const { view, items, target, event, fingerprint } = await this.moveEventScope(input, signal);
    return { destination: target.label, fingerprint, card: [{ label: 'Event', value: `\u200E\u2068${event!.title}\u2069` }, { label: 'From', value: this.label(view!, items) }, { label: 'To', value: target.label }, { label: 'Start', value: when(event!.start!, event!.allDay) }, { label: 'End', value: when(event!.end!, event!.allDay) }, { label: 'Description', value: event!.description || 'No description', long: !!event!.description }] };
  }
  moveEvent(input: HyperBotsEventMove, signal: AbortSignal, approved?: string | null) {
    return this.serialize(async () => {
      const scope = await this.moveEventScope(input, signal, approved);
      const event = scope.event!;
      const properties = await this.sourceProperties(scope.table!, input.rowId);
      const saved = await this.copyForMove(scope.destination, async onCreate => {
        const copy = await this.writeEvent({ viewId: input.targetViewId, title: event.title, start: event.start!, end: event.end ?? event.start!, allDay: event.allDay }, signal, undefined, onCreate);
        const notes = await this.verifyMove(scope.table!, input.rowId, properties, scope.destination, copy.event.rowId);
        if (notes) copy.event.description = notes;
        return copy;
      });
      try { await scope.core.writeVoid('DeleteRows', RepeatedRowIdPBSchema, { viewId: scope.view!.id, rowIds: [input.rowId] }); }
      catch (error) { return { moved: false, partial: true, sourceViewId: scope.view!.id, sourceRowId: input.rowId, destinationViewId: saved.viewId, destinationRowId: saved.event.rowId,
        message: `Destination event ${saved.event.rowId} is saved. Source removal could not be confirmed; inspect both calendars before retrying. ${error instanceof Error ? error.message : String(error)}` }; }
      return { moved: true, visibleInGeneral: true, project: { id: scope.target.project.id, name: scope.target.project.name }, message: 'The event stays visible in General as a project item.', sourceViewId: scope.view!.id, sourceRowId: input.rowId, ...saved };
    });
  }
}
