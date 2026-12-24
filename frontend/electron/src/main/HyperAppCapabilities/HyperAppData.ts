import { format } from 'date-fns';
import { HyperAppError, type HyperAppCard, type HyperAppText } from '@shared/HyperAppCapabilities/HyperAppCapability';
import { HYPER_APP_DATA_PAGE, HYPER_APP_DATA_WRITE_GESTURE_MS, hyperAppData, type HyperAppDataChange, type HyperAppDataKind } from '@shared/HyperAppCapabilities/HyperAppDataContract';
import type { HyperContact } from '@shared/HyperProjectCollab';
import { hyperParseMentions } from '@shared/HyperPeopleMentions';
import { hyperAccessibleProjectViews, hyperAggregateSources } from '@shared/HyperGeneralAggregation';
import { RepeatedViewPBSchema, ViewIdPBSchema, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { hyperTaskViewKind } from '@shared/HyperTaskView';
import { HyperBotsProjectCore } from '../HyperBotsProjectCore';
import { HyperBotsProjectTasks, hyperAllDayLastDay } from '../HyperBotsProjectTasks';
import { HyperBotsToolError } from '../HyperBotsRuntime';
import { hyperAppDataDue } from './HyperAppDataDue';
import { hyperAppDataDestination, hyperAppDataTitle, type HyperAppDataDestination } from './HyperAppDataDestination';
import { hyperAppMain, type HyperAppCall, type HyperAppMain, type HyperAppServices } from './HyperAppMain';

/** The HyperTask side the capability reads and writes through (HyperBotsProjectTasks, used as it is). */
export interface HyperAppDataBackend {
  tasks: Pick<HyperBotsProjectTasks, 'search' | 'searchEvents' | 'listProjects' | 'bind' | 'bindEvent' | 'create' | 'update' | 'createEvent'>;
  /** The workspace the signed-in account has open now; refuses when the account changed. */
  workspace(signal: AbortSignal): Promise<string>;
  /** Due dates of board tasks, by row. */
  due(viewId: string, rowIds: string[], signal: AbortSignal): Promise<Map<string, string>>;
  /**
   * What an item written to a view (General's Kanban or calendar without one) gets that the app did not say: a task
   * view's status field and columns, and any view's filters.
   */
  destination(viewId: string | undefined, kind: 'tasks' | 'calendar', signal: AbortSignal): Promise<HyperAppDataDestination>;
  /**
   * The project views HyperTask's own all-projects reads use (open, not locked, nor under a locked view), by project:
   * `kind` is board, gantt or calendar.
   */
  projectViews(signal: AbortSignal): Promise<{ viewId: string; projectId: string; kind: string }[]>;
  contacts(workspaceId: string): Promise<HyperContact[]>;
  /** A task's title as stored, mention markup included. */
  title(viewId: string, rowId: string, signal: AbortSignal): Promise<string>;
}

const DONE = new Set(['done', 'complete', 'completed', 'closed', 'resolved', 'finished']);
const statusKey = (value: string) => value.trim().toLowerCase().replace(/[\s_-]+/g, '');
const key = (prefix: string, values?: HyperAppText['values']): HyperAppText => ({ key: 'hyperApps.cap.data.' + prefix, ...(values ? { values } : {}) });
const page = <T>(items: T[], offset: number, limit: number) => ({ items: items.slice(offset, offset + limit), nextOffset: offset + limit < items.length ? offset + limit : null });
const splitId = (id: string) => { const [viewId, rowId] = id.split(':'); return { viewId: viewId!, rowId }; };

/**
 * One change the person confirmed: where it goes, the binding it was shown with, and what is written. `path` is the
 * project view name the card showed and `status` its status signature (see statusSignature), both checked again when
 * the change is written. `newCalendar`: General had no calendar when the card was shown.
 */
interface Plan {
  index: number; change: HyperAppDataChange; fingerprint: string; viewId?: string; rowId?: string; path?: string;
  status?: string; byName?: boolean; newCalendar?: boolean; before?: string; write: Record<string, unknown>;
}

/**
 * What an edit replaces, as the task has it now: its title, description and status, only those the change sets (kept
 * in main, never given to the app). null when the task is gone.
 */
async function current(backend: HyperAppDataBackend, viewId: string, rowId: string, change: { title?: string; description?: string; status?: string }, signal: AbortSignal) {
  const task = (await backend.tasks.search({ viewId, rowId }, signal, undefined, true)).tasks.find(item => item.rowId === rowId);
  if (!task) return null;
  // The stored title, so a mention added since (which reads the same in a search) counts as a change.
  const title = await backend.title(viewId, rowId, signal);
  return {
    snapshot: JSON.stringify([change.title !== undefined ? title : null, change.description !== undefined ? task.description : null, change.status !== undefined ? task.status ?? null : null]),
    shown: hyperParseMentions(title).map(part => part.kind === 'mention' ? '@' + part.person.name : part.text).join('') || task.title,
  };
}
interface Prepared { plans: Plan[]; failed: { index: number; error: string }[] }

/** A failure of one change, as a stable code the app can read. */
function changeError(error: unknown, signal: AbortSignal): string {
  if (signal.aborted) throw signal.reason;
  if (error instanceof HyperAppError) return error.code;
  if (error instanceof HyperBotsToolError) return error.kind === 'args' ? 'invalid' : error.kind === 'refused' ? 'refused' : error.kind === 'transport' ? 'unconfirmed' : 'failed';
  return 'failed';
}

/**
 * Event times on the card in this computer's time zone, as `2027-01-04 09:30` (with seconds when it has them): the
 * same in every language, since the card follows HyperTask's language and the app may run in another.
 */
function when(iso: string, allDay: boolean) {
  const date = new Date(iso);
  return format(date, allDay ? 'yyyy-MM-dd' : date.getSeconds() || date.getMilliseconds() ? 'yyyy-MM-dd HH:mm:ss' : 'yyyy-MM-dd HH:mm');
}

/**
 * The end of an all-day event as HyperTask should get it. createEvent stores an end on a midnight as the day before,
 * keeping the end's UTC offset; across a daylight saving change that day had another offset, and the stored day would
 * be one too early. So a local-midnight end is sent with the offset of the day before it, which createEvent turns into
 * that day's own midnight.
 */
function allDayEnd(end: string) {
  const date = new Date(end);
  if (date.getHours() || date.getMinutes() || date.getSeconds() || date.getMilliseconds()) return end;
  const before = new Date(date.getFullYear(), date.getMonth(), date.getDate() - 1);
  // Without a change between the two days, the end is sent as given.
  if (before.getTimezoneOffset() === date.getTimezoneOffset()) return end;
  const offset = -before.getTimezoneOffset(), pad = (n: number) => String(Math.abs(n)).padStart(2, '0');
  return format(date, 'yyyy-MM-dd') + 'T00:00:00' + (offset < 0 ? '-' : '+') + pad(Math.trunc(offset / 60)) + ':' + pad(offset % 60);
}

/** Destinations read once while a card is built, by view. */
function destinationCache(backend: HyperAppDataBackend, signal: AbortSignal) {
  const known = new Map<string, Promise<HyperAppDataDestination>>();
  return (viewId: string | undefined, kind: 'tasks' | 'calendar') => {
    let destination = known.get(kind + ':' + (viewId ?? ''));
    if (!destination) { destination = backend.destination(viewId, kind, signal); known.set(kind + ':' + (viewId ?? ''), destination); }
    return destination;
  };
}

/**
 * Where a task's status goes, as compared when the change is written: the status field and the option written (or a
 * clear, or none). Ids are compared, so a renamed column or a board grouped by another field no longer matches; when
 * General had no Kanban yet (`byName`), its default field and columns had no ids, so names are compared.
 */
function statusSignature(destination: HyperAppDataDestination, written: string | undefined, byName: boolean) {
  const id = (item: { id: string; name: string } | undefined) => item ? [byName ? '' : item.id, item.name] : null;
  const cleared = written !== undefined && statusKey(written) === 'nostatus';
  // Matched as HyperBotsProjectTasks matches it, so the option compared is the one it would pick.
  const option = written === undefined || cleared ? undefined : destination.options.find(item => statusKey(item.name) === statusKey(written));
  // With no status written, a column HyperTask would now pick by itself (a new To Do) is a change too.
  return JSON.stringify([id(destination.field), cleared ? 'clear' : written === undefined ? (destination.todo ? 'default' : null) : option ? id(option) : 'missing']);
}

/** The data capability with its HyperTask side; `backend` is replaced in tests. */
export function createHyperAppData(services: HyperAppServices, backendFor: (userKey: string) => HyperAppDataBackend): HyperAppMain<typeof hyperAppData.methods> {
  const backends = new Map<string, HyperAppDataBackend>();

  /** The backend of the signed-in account, after checking it still has this app's workspace open. */
  async function open(call: HyperAppCall) {
    const identity = await services.botIdentity().catch(() => null);
    call.signal.throwIfAborted();
    if (!identity) throw new HyperAppError('unavailable');
    let backend = backends.get(identity.key);
    if (!backend) { backend = backendFor(identity.key); backends.set(identity.key, backend); }
    const check = async () => {
      const workspace = await backend.workspace(call.signal).catch(() => null);
      call.signal.throwIfAborted();
      if (workspace !== call.workspaceId) throw new HyperAppError('unavailable');
    };
    await check();
    return { backend, check };
  }

  /** A project's open task views (Kanbans, then Gantts) and calendars; none when it is not a project of this workspace. */
  async function projectViews(backend: HyperAppDataBackend, signal: AbortSignal) {
    const views = await backend.projectViews(signal);
    return (projectId: string) => {
      const of = (kind: string) => views.filter(view => view.projectId === projectId && view.kind === kind).map(view => view.viewId);
      return { tasks: [...of('board'), ...of('gantt')], calendars: of('calendar') };
    };
  }

  /** Every project view's full name ("Launch / Kanban"), so a card names the project and not only the view. */
  async function viewPaths(backend: HyperAppDataBackend, signal: AbortSignal) {
    const { projects } = await backend.tasks.listProjects({}, signal);
    return new Map(projects.flatMap(project => project.views.map(view => [view.viewId, view.path] as const)));
  }

  /**
   * Items of one project, gathered from each of its views in turn up to `want`. An item is kept once by `identity`: a
   * task in a Kanban and a Gantt of the same table is one task, while two calendars of one table on different date
   * fields show two events. A view that cannot be read fails the whole read, so a page never skips items silently.
   */
  async function gather<T extends { rowId: string }>(viewIds: string[], want: number, fetch: (viewId: string, offset: number) => Promise<{ items: T[]; nextOffset: number | null }>, identity: (item: NoInfer<T>) => string) {
    const seen = new Set<string>(), items: (T & { viewId: string })[] = [];
    for (const viewId of viewIds) {
      let offset: number | null = 0;
      while (offset !== null && items.length < want) {
        const found = await fetch(viewId, offset);
        for (const item of found.items) if (!seen.has(identity(item))) { seen.add(identity(item)); items.push({ ...item, viewId }); }
        offset = found.nextOffset !== null && found.nextOffset > offset ? found.nextOffset : null;
      }
      if (items.length >= want) break;
    }
    return items;
  }

  async function read(args: { kind: HyperAppDataKind; query?: string; projectId?: string; from?: string; to?: string; offset?: number; limit?: number }, call: HyperAppCall) {
    const { backend, check } = await open(call);
    const offset = args.offset ?? 0, limit = args.limit ?? 50, query = args.query || undefined, signal = call.signal;
    let result: { items: unknown[]; nextOffset: number | null };
    try {
      switch (args.kind) {
        case 'projects': {
          const { projects } = await backend.tasks.listProjects(query ? { query } : {}, signal);
          result = page(projects.map(project => ({ id: project.projectId, name: project.name })), offset, limit);
          break;
        }
        case 'contacts': {
          // Work details only: personal email and phone, birthday, notes, tags and links stay out, and a query only
          // matches the details the app is given.
          const needle = query?.trim().toLowerCase();
          const contacts = (await backend.contacts(call.workspaceId)).map(contact => ({ id: contact.id, name: contact.displayName, email: contact.email, phone: contact.workPhone, company: contact.company, jobTitle: contact.jobTitle, department: contact.department }));
          result = page(needle ? contacts.filter(contact => [contact.name, contact.email, contact.phone, contact.company, contact.jobTitle, contact.department].some(value => value?.toLowerCase().includes(needle))) : contacts, offset, limit);
          break;
        }
        case 'tasks': {
          let tasks: (Awaited<ReturnType<HyperAppDataBackend['tasks']['search']>>['tasks'][number] & { viewId: string })[], nextOffset: number | null;
          if (args.projectId) {
            // Every Kanban and Gantt of the project, read in turn and paged here.
            const views = (await projectViews(backend, signal))(args.projectId).tasks;
            const all = await gather(views, offset + limit + 1, async (viewId, at) => {
              const found = await backend.tasks.search({ viewId, ...(query ? { query } : {}), offset: at, limit: HYPER_APP_DATA_PAGE }, signal, undefined, true);
              return { items: found.tasks, nextOffset: found.nextOffset };
            }, task => task.rowId);
            tasks = all.slice(offset, offset + limit);
            nextOffset = all.length > offset + limit ? offset + limit : null;
          } else {
            const found = await backend.tasks.search({ ...(query ? { query } : {}), offset, limit }, signal, undefined, true);
            tasks = found.tasks.map(task => ({ ...task, viewId: ('viewId' in task && typeof task.viewId === 'string' ? task.viewId : found.viewId) ?? '' }));
            nextOffset = found.nextOffset;
          }
          // Board tasks read their due column; Gantt tasks carry an end date already.
          const boards = new Map<string, string[]>();
          for (const task of tasks) if (!('endDate' in task)) boards.set(task.viewId, [...boards.get(task.viewId) ?? [], task.rowId]);
          const due = new Map<string, string>();
          for (const [view, rows] of boards) for (const [row, date] of await backend.due(view, rows, signal)) due.set(view + ':' + row, date);
          signal.throwIfAborted();
          result = {
            items: tasks.map(task => ({
              id: task.viewId + ':' + task.rowId, title: task.title, status: task.status ?? null, done: !!task.status && DONE.has(statusKey(task.status)),
              due: ('endDate' in task && typeof task.endDate === 'string' ? task.endDate : due.get(task.viewId + ':' + task.rowId)) ?? '',
              projectId: args.projectId ?? ('project' in task ? (task.project as { id: string } | null)?.id ?? null : null),
              assignees: (task.assignees as { name: string }[]).map(person => person.name),
            })),
            nextOffset,
          };
          break;
        }
        case 'events': {
          const window = { ...(query ? { query } : {}), ...(args.from ? { start: args.from } : {}), ...(args.to ? { end: args.to } : {}) };
          let events: (Awaited<ReturnType<HyperAppDataBackend['tasks']['searchEvents']>>['events'][number] & { viewId: string })[], nextOffset: number | null;
          if (args.projectId) {
            const views = (await projectViews(backend, signal))(args.projectId).calendars;
            const all = await gather(views, offset + limit + 1, async (viewId, at) => {
              const found = await backend.tasks.searchEvents({ viewId, ...window, offset: at, limit: HYPER_APP_DATA_PAGE }, signal);
              return { items: found.events, nextOffset: found.nextOffset };
            }, event => JSON.stringify([event.rowId, event.start, event.end, event.allDay]));
            events = all.slice(offset, offset + limit);
            nextOffset = all.length > offset + limit ? offset + limit : null;
          } else {
            const found = await backend.tasks.searchEvents({ ...window, offset, limit }, signal);
            events = found.events.map(event => ({ ...event, viewId: ('viewId' in event && typeof event.viewId === 'string' ? event.viewId : found.viewId) ?? '' }));
            nextOffset = found.nextOffset;
          }
          result = {
            items: events.map(event => ({
              id: event.viewId + ':' + event.rowId,
              title: event.title, start: event.start ?? '', end: event.end ?? '', allDay: event.allDay,
              projectId: args.projectId ?? ('project' in event ? (event.project as { id: string } | null)?.id ?? null : null),
            })),
            nextOffset,
          };
          break;
        }
      }
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof HyperAppError) throw error;
      throw new HyperAppError(error instanceof HyperBotsToolError && error.kind === 'refused' ? 'unavailable' : 'failed');
    }
    // Read in the workspace the app belongs to from start to end, or not at all.
    await check();
    return result;
  }

  /** Binds every change to its destination and builds the card that shows all of it, exactly as it will be written. */
  async function plan(changes: HyperAppDataChange[], call: HyperAppCall): Promise<{ card: HyperAppCard; prepared: Prepared }> {
    const { backend } = await open(call);
    const signal = call.signal, plans: Plan[] = [], failed: Prepared['failed'] = [], rows: NonNullable<HyperAppCard['rows']> = [];
    let views: ReturnType<typeof projectViews> | undefined, paths: ReturnType<typeof viewPaths> | undefined;
    const project = async (id: string) => (await (views ??= projectViews(backend, signal)))(id);
    // A project view is named with its project ("Launch / Kanban"); General keeps the name the binding gives it.
    const where = async (viewId: string | undefined, destination: string) => {
      const path = viewId ? (await (paths ??= viewPaths(backend, signal))).get(viewId) : undefined;
      return { path, shown: path || destination };
    };
    const destinations = destinationCache(backend, signal);
    /**
     * The status written, exactly as the board names it, so the card and the task agree: an exact column name (any
     * case or spacing), 'No status' to clear, or on a new task the column HyperTask would pick by itself. A new task
     * is refused on a filtered view, where HyperTask would fill in values the card did not show. `check` is what the
     * destination must still be when the change is written.
     */
    const statusFor = async (viewId: string | undefined, status: string | undefined, creating: boolean) => {
      const destination = await destinations(viewId, 'tasks');
      if (creating && destination.filtered) throw new HyperAppError('filtered');
      const cleared = status !== undefined && statusKey(status) === 'nostatus';
      let write: string | undefined;
      if (cleared) write = status;
      else if (status) {
        write = destination.options.find(option => statusKey(option.name) === statusKey(status))?.name;
        if (!write) throw new HyperAppError('invalid');
      } else if (creating) write = destination.todo;
      // The field is named on the card when it is not called Status (for example a board grouped by Priority).
      const named = destination.field && statusKey(destination.field.name) !== 'status' ? { name: destination.field.name } : undefined;
      const statusRows = write === undefined || (cleared && !destination.field) ? []
        : [{ label: key((cleared ? 'field.statusCleared' : 'field.status') + (named ? 'In' : ''), named), value: cleared ? '—' : write }];
      const byName = !!destination.missing;
      return { write, rows: statusRows, byName, check: creating || status !== undefined ? statusSignature(destination, write, byName) : undefined };
    };
    for (const [index, change] of changes.entries()) {
      try {
        if (change.type === 'event.create') {
          const viewId = change.projectId ? (await project(change.projectId)).calendars[0] : undefined;
          if (change.projectId && !viewId) throw new HyperAppError('notFound');
          const calendar = await destinations(viewId, 'calendar');
          if (calendar.filtered) throw new HyperAppError('filtered');
          // A new event is a row of the calendar's table: when that table has a To Do column, HyperTask puts it there.
          const implicit = calendar.field && calendar.todo;
          const allDay = change.allDay ?? false;
          // The end is fixed here (one hour later, or the same day), so the card shows the end that is stored. createEvent
          // stores an all-day end that falls on a later midnight as its last day; the card shows that day.
          // A timed event that ends as it starts is made an hour long, as HyperTask's calendar would show it anyway.
          // Compared in whole seconds, as HyperTask stores them.
          const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);
          let end = change.end !== undefined && (allDay || seconds(change.end) > seconds(change.start)) ? change.end
            : new Date(Date.parse(change.start) + (allDay ? 0 : 3_600_000)).toISOString();
          if (allDay && format(new Date(end), 'yyyy-MM-dd') > format(new Date(change.start), 'yyyy-MM-dd')) end = allDayEnd(end);
          const event = { title: change.title, start: change.start, end, allDay, ...(change.description !== undefined ? { description: change.description } : {}) };
          const binding = await backend.tasks.bindEvent({ ...(viewId ? { viewId } : {}), ...event }, signal);
          const shown = hyperAllDayLastDay(event), to = await where(viewId, binding.destination);
          rows.push({ label: key('row.newEvent', { to: to.shown }), value: change.title });
          if (allDay) rows.push({ label: key('field.day'), value: when(shown.start, true) + (Date.parse(shown.end) > Date.parse(shown.start) ? ' – ' + when(shown.end, true) : '') });
          else rows.push({ label: key('field.start'), value: when(shown.start, false) }, { label: key('field.end'), value: when(shown.end, false) });
          if (implicit) rows.push({ label: key('field.status' + (statusKey(calendar.field!.name) !== 'status' ? 'In' : ''), statusKey(calendar.field!.name) !== 'status' ? { name: calendar.field!.name } : undefined), value: implicit });
          if (change.description) rows.push({ label: key('field.description'), value: change.description });
          plans.push({
            index, change, fingerprint: binding.fingerprint, viewId, path: to.path, newCalendar: !viewId && !!calendar.missing,
            status: statusSignature(calendar, implicit || undefined, !!calendar.missing), byName: !!calendar.missing, write: { ...(viewId ? { viewId } : {}), ...event },
          });
        } else if (change.type === 'task.create') {
          const viewId = change.projectId ? (await project(change.projectId)).tasks[0] : undefined;
          if (change.projectId && !viewId) throw new HyperAppError('notFound');
          const status = await statusFor(viewId, change.status, true);
          const write = { ...(viewId ? { viewId } : {}), title: change.title, ...(change.description ? { description: change.description } : {}), ...(status.write !== undefined ? { status: status.write } : {}) };
          const binding = await backend.tasks.bind(write, signal);
          const to = await where(viewId, binding.destination);
          rows.push({ label: key('row.newTask', { to: to.shown }), value: change.title }, ...status.rows);
          if (change.description) rows.push({ label: key('field.description'), value: change.description });
          plans.push({ index, change, fingerprint: binding.fingerprint, viewId, path: to.path, status: status.check, byName: status.byName, write });
        } else {
          const { viewId, rowId } = splitId(change.id);
          if (!rowId) throw new HyperAppError('notFound');
          const status = await statusFor(viewId, change.status, false);
          const write = { viewId, rowId, ...(change.title !== undefined ? { title: change.title } : {}), ...(change.description !== undefined ? { description: change.description } : {}), ...(status.write !== undefined ? { status: status.write } : {}) };
          const binding = await backend.tasks.bind(write, signal);
          const before = await current(backend, viewId, rowId, change, signal);
          if (before === null) throw new HyperAppError('notFound');
          // The task's whole title, as HyperTask shows it (a coworker it tags appears as @Name).
          const existing = before.shown;
          const to = await where(viewId, binding.destination);
          rows.push({ label: key('row.editTask', { to: to.shown }), value: existing });
          if (change.title !== undefined) rows.push({ label: key('field.newTitle'), value: change.title });
          rows.push(...status.rows);
          if (change.description !== undefined) rows.push(change.description ? { label: key('field.description'), value: change.description } : { label: key('field.descriptionCleared'), value: '—' });
          plans.push({ index, change, fingerprint: binding.fingerprint, viewId, rowId, path: to.path, status: status.check, byName: status.byName, before: before.snapshot, write });
        }
      } catch (error) {
        failed.push({ index, error: error instanceof HyperBotsToolError && error.kind === 'refused' ? 'notFound' : changeError(error, signal) });
      }
    }
    const internet = call.granted('net:').map(grant => grant.slice(4));
    return {
      card: {
        title: key('write.title', { count: plans.length }),
        body: [key('write.body'), ...(failed.length ? [key('write.skipped', { count: failed.length })] : [])],
        rows,
        ...(internet.length ? { warning: key('write.internet', { hosts: internet.join(', ').slice(0, 300) }) } : {}),
        allow: key('write.allow'),
      },
      prepared: { plans, failed },
    };
  }

  /**
   * Before each change is written, its destination is read again (never from an earlier change of the same write, which
   * may have run long before): it must still have the project name, status field and column the card showed, and a new
   * item's view must not have gained filters. Otherwise that change is not made.
   */
  async function unchanged(backend: HyperAppDataBackend, item: Plan, viewId: string | undefined, signal: AbortSignal) {
    if (viewId && item.viewId && (await viewPaths(backend, signal)).get(viewId) !== item.path) throw new HyperAppError('changed');
    if (item.change.type === 'event.create') {
      const now = await backend.destination(viewId, 'calendar', signal);
      if (now.filtered) throw new HyperAppError('filtered');
      if (statusSignature(now, now.field && now.todo || undefined, item.byName ?? false) !== item.status) throw new HyperAppError('changed');
      return;
    }
    // An edit replaces only what the card showed it replacing: a title, description or status someone changed since
    // stays, and this change is not made.
    if (item.change.type === 'task.update' && (await current(backend, viewId!, item.rowId!, item.change, signal))?.snapshot !== item.before) throw new HyperAppError('changed');
    if (item.status === undefined) return;
    const now = await backend.destination(viewId, 'tasks', signal);
    if (item.change.type === 'task.create' && now.filtered) throw new HyperAppError('filtered');
    if (statusSignature(now, item.write.status as string | undefined, item.byName ?? false) !== item.status) throw new HyperAppError('changed');
  }

  async function run(prepared: Prepared, call: HyperAppCall) {
    if (!prepared.plans.length) return { applied: [], failed: prepared.failed };
    const { backend } = await open(call);
    const signal = call.signal, applied: { index: number; id: string }[] = [], failed = [...prepared.failed];
    // Lists read again whenever a write was sent, even if it never answered (it may have been made). Tasks and events
    // both: a calendar and a board can share their table, so a new event is also a task there, and an edited task an event.
    let wrote = false;
    const sent = () => { wrote = true; };
    // General's calendar, when the first event of this write made it: later General events go to it by id, since the
    // binding they were shown with named it before it existed. It is bound once, right after it is made, so a later
    // change to it (its name, place or date field) fails those events.
    let generalCalendar: { viewId: string; fingerprint: string } | undefined;
    try {
      for (const item of prepared.plans) {
        signal.throwIfAborted();
        try {
          if (item.change.type === 'event.create') {
            let write = item.write, fingerprint = item.fingerprint;
            if (item.newCalendar && generalCalendar) {
              // General's calendar could not be bound after it was made: the events still to go there are not made.
              if (!generalCalendar.fingerprint) throw new HyperAppError('changed');
              ({ fingerprint } = generalCalendar); write = { ...write, viewId: generalCalendar.viewId };
            }
            await unchanged(backend, item, write.viewId as string | undefined, signal);
            sent();
            const saved = await backend.tasks.createEvent(write as Parameters<HyperAppDataBackend['tasks']['createEvent']>[0], signal, fingerprint);
            applied.push({ index: item.index, id: saved.viewId + ':' + saved.event.rowId });
            if (item.newCalendar && !generalCalendar) {
              generalCalendar = { viewId: saved.viewId, fingerprint: '' };
              generalCalendar.fingerprint = await backend.tasks.bindEvent({ viewId: saved.viewId }, signal).then(binding => binding.fingerprint, () => '');
            }
          } else if (item.change.type === 'task.create') {
            await unchanged(backend, item, item.viewId, signal);
            sent();
            const saved = await backend.tasks.create(item.write as Parameters<HyperAppDataBackend['tasks']['create']>[0], signal, item.fingerprint);
            applied.push({ index: item.index, id: saved.viewId + ':' + saved.task.rowId });
          } else {
            await unchanged(backend, item, item.viewId, signal);
            sent();
            await backend.tasks.update(item.write as Parameters<HyperAppDataBackend['tasks']['update']>[0], signal, item.fingerprint);
            applied.push({ index: item.index, id: item.viewId + ':' + item.rowId });
          }
        } catch (error) {
          failed.push({ index: item.index, error: changeError(error, signal) });
        }
      }
    } finally {
      if (wrote) call.emit('data.changed', { kinds: ['tasks', 'events'] });
    }
    return { applied, failed: failed.sort((a, b) => a.index - b.index) };
  }

  return {
    handlers: {
      'data.read': {
        permission: (args, call) => {
          const internet = call.granted('net:').map(grant => grant.slice(4));
          return {
            ask: 'once', grant: 'data.' + args.kind, label: key('grant.' + args.kind),
            card: {
              title: key('read.' + args.kind + '.title'), body: [key('read.' + args.kind + '.body')],
              ...(internet.length ? { warning: key('read.internet', { hosts: internet.join(', ').slice(0, 300) }) } : {}),
            },
          };
        },
        // While editing, reads are real (with the person's answer); a build preview never reads.
        draft: 'run',
        preview: 'refuse',
        run: (args, call) => read(args, call),
      },
      'data.write': {
        async permission({ changes }, call) {
          const { card, prepared } = await plan(changes, call);
          // Nothing could be bound: answer why for each change without asking (still only after a click).
          if (!prepared.plans.length) return { ask: 'never', gesture: { ms: HYPER_APP_DATA_WRITE_GESTURE_MS, on: 'call' }, prepared };
          return { ask: 'every', card, prepared, gesture: { ms: HYPER_APP_DATA_WRITE_GESTURE_MS, on: 'call' } };
        },
        // While editing nothing is written: the app sees the reply it would get, marked as simulated.
        draft: ({ changes }) => ({ applied: changes.map((_, index) => ({ index, id: 'draft:' + index })), failed: [], simulated: true }),
        preview: 'refuse',
        run(_args, call, prepared: Prepared | undefined) {
          // Only what the card showed is written: the plans, never the arguments again.
          if (!prepared) throw new HyperAppError('failed');
          return run(prepared, call);
        },
      },
    },
  };
}

/**
 * HyperBotsProjectCore's answers for a view that is gone or not shared with the account (RecordNotFound,
 * NotEnoughPermissions, ViewIdIsInvalid). Lost connections and timeouts are also refusals there, with other text.
 */
const HYPER_APP_DATA_GONE = new Set(['HyperTask could not find the requested item.', 'Your HyperTask account does not have permission for this action.', 'The view ID is invalid.']);

/** The data capability in main: HyperTask tasks, events, projects and contacts through HyperBotsProjectTasks. */
export const hyperAppDataMain = hyperAppMain(hyperAppData, services => createHyperAppData(services, userKey => ({
  tasks: new HyperBotsProjectTasks(services.request, userKey, { currentSpace: services.currentSpace }),
  workspace: signal => new HyperBotsProjectCore(services.request, userKey, signal).pin(),
  due: (viewId, rowIds, signal) => hyperAppDataDue(new HyperBotsProjectCore(services.request, userKey, signal), viewId, rowIds),
  destination: (viewId, kind, signal) => hyperAppDataDestination(new HyperBotsProjectCore(services.request, userKey, signal), viewId, kind),
  projectViews: async signal => {
    // Like HyperTask's own project reads, a view that is gone or not shared is left out with its subtree; unlike
    // them, a view that failed to load fails the read, so a project never looks emptier than it is.
    const core = new HyperBotsProjectCore(services.request, userKey, signal);
    const { items } = await core.read('GetAllViews', RepeatedViewPBSchema);
    const views = await hyperAccessibleProjectViews(items, id => core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: id }).catch(error => {
      if (error instanceof HyperBotsToolError && error.kind === 'refused' && HYPER_APP_DATA_GONE.has(error.message)) return undefined;
      throw error;
    }));
    return [
      ...hyperAggregateSources(views, 'tasks').map(({ view, project }) => ({ viewId: view.id, projectId: project.id, kind: hyperTaskViewKind(view) ?? '' })),
      ...hyperAggregateSources(views, 'calendar').map(({ view, project }) => ({ viewId: view.id, projectId: project.id, kind: 'calendar' })),
    ];
  },
  contacts: workspaceId => services.contacts(workspaceId),
  title: (viewId, rowId, signal) => hyperAppDataTitle(new HyperBotsProjectCore(services.request, userKey, signal), viewId, rowId),
})));
