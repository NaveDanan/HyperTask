import { format } from 'date-fns';
import { HyperAppError, type HyperAppCard, type HyperAppText } from '@shared/HyperAppCapabilities/HyperAppCapability';
import { HYPER_APP_DATA_PAGE, HYPER_APP_DATA_WRITE_GESTURE_MS, hyperAppData, type HyperAppDataChange, type HyperAppDataKind } from '@shared/HyperAppCapabilities/HyperAppDataContract';
import type { HyperContact } from '@shared/HyperProjectCollab';
import { hyperAggregateSources } from '@shared/HyperGeneralAggregation';
import { hyperTaskViewKind } from '@shared/HyperTaskView';
import { hyperReadProjectViews } from '../HyperGeneralAggregation';
import { HyperBotsProjectCore } from '../HyperBotsProjectCore';
import { HyperBotsProjectTasks, hyperAllDayLastDay } from '../HyperBotsProjectTasks';
import { HyperBotsToolError } from '../HyperBotsRuntime';
import { hyperAppDataDue } from './HyperAppDataDue';
import { hyperAppDataDestination, type HyperAppDataDestination } from './HyperAppDataDestination';
import { hyperAppMain, type HyperAppCall, type HyperAppMain, type HyperAppServices } from './HyperAppMain';

/** The HyperTask side the capability reads and writes through (HyperBotsProjectTasks, used as it is). */
export interface HyperAppDataBackend {
  tasks: Pick<HyperBotsProjectTasks, 'search' | 'searchEvents' | 'listProjects' | 'bind' | 'bindEvent' | 'create' | 'update' | 'createEvent'>;
  /** The workspace the signed-in account has open now; refuses when the account changed. */
  workspace(signal: AbortSignal): Promise<string>;
  /** Due dates of board tasks, by row. */
  due(viewId: string, rowIds: string[], signal: AbortSignal): Promise<Map<string, string>>;
  /** What a task written to a view (General's Kanban without one) gets that the app did not say: its status columns and filters. */
  destination(viewId: string | undefined, signal: AbortSignal): Promise<HyperAppDataDestination>;
  /**
   * The project views HyperTask's own all-projects reads use (open, not locked, nor under a locked view), by project:
   * `kind` is board, gantt or calendar.
   */
  projectViews(signal: AbortSignal): Promise<{ viewId: string; projectId: string; kind: string }[]>;
  contacts(workspaceId: string): Promise<HyperContact[]>;
}

const DONE = new Set(['done', 'complete', 'completed', 'closed', 'resolved', 'finished']);
const statusKey = (value: string) => value.trim().toLowerCase().replace(/[\s_-]+/g, '');
const key = (prefix: string, values?: HyperAppText['values']): HyperAppText => ({ key: 'hyperApps.cap.data.' + prefix, ...(values ? { values } : {}) });
const page = <T>(items: T[], offset: number, limit: number) => ({ items: items.slice(offset, offset + limit), nextOffset: offset + limit < items.length ? offset + limit : null });
const splitId = (id: string) => { const [viewId, rowId] = id.split(':'); return { viewId: viewId!, rowId }; };

/**
 * One change the person confirmed: where it goes, the binding it was shown with, and what is written. `path` is the
 * project view name the card showed, and `status` the column it showed (null for none), both checked again when the
 * change is written.
 */
interface Plan { index: number; change: HyperAppDataChange; fingerprint: string; viewId?: string; rowId?: string; path?: string; status?: string | null; write: Record<string, unknown> }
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
  const offset = -before.getTimezoneOffset(), pad = (n: number) => String(Math.abs(n)).padStart(2, '0');
  return format(date, 'yyyy-MM-dd') + 'T00:00:00' + (offset < 0 ? '-' : '+') + pad(Math.trunc(offset / 60)) + ':' + pad(offset % 60);
}

/** Destinations read once per write, by view. */
function destinationCache(backend: HyperAppDataBackend, signal: AbortSignal) {
  const known = new Map<string, Promise<HyperAppDataDestination>>();
  return (viewId: string | undefined) => {
    let destination = known.get(viewId ?? '');
    if (!destination) { destination = backend.destination(viewId, signal); known.set(viewId ?? '', destination); }
    return destination;
  };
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
          for (const [view, rows] of boards) for (const [row, date] of await backend.due(view, rows, signal).catch(() => new Map<string, string>())) due.set(view + ':' + row, date);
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
     * is refused on a filtered view, where HyperTask would fill in values the card did not show.
     */
    const statusFor = async (viewId: string | undefined, status: string | undefined, creating: boolean) => {
      if (creating && (await destinations(viewId)).filtered) throw new HyperAppError('filtered');
      if (status !== undefined && statusKey(status) === 'nostatus') return { write: status, cleared: true };
      if (!status && !creating) return undefined;
      const { names, todo } = await destinations(viewId);
      if (!status) return todo ? { write: todo, cleared: false } : undefined;
      const name = names.find(option => statusKey(option) === statusKey(status));
      if (!name) throw new HyperAppError('invalid');
      return { write: name, cleared: false };
    };
    const statusRow = (status: { write: string; cleared: boolean } | undefined) => !status ? [] : [status.cleared ? { label: key('field.statusCleared'), value: '—' } : { label: key('field.status'), value: status.write }];
    /** The status checked again when the change is written: null when the card showed none on a new task. */
    const checked = (status: { write: string; cleared: boolean } | undefined, creating: boolean) => status?.cleared ? undefined : status ? status.write : creating ? null : undefined;
    for (const [index, change] of changes.entries()) {
      try {
        if (change.type === 'event.create') {
          const viewId = change.projectId ? (await project(change.projectId)).calendars[0] : undefined;
          if (change.projectId && !viewId) throw new HyperAppError('notFound');
          const allDay = change.allDay ?? false;
          // The end is fixed here (one hour later, or the same day), so the card shows the end that is stored. createEvent
          // stores an all-day end that falls on a later midnight as its last day; the card shows that day.
          let end = change.end ?? new Date(Date.parse(change.start) + (allDay ? 0 : 3_600_000)).toISOString();
          if (allDay && format(new Date(end), 'yyyy-MM-dd') > format(new Date(change.start), 'yyyy-MM-dd')) end = allDayEnd(end);
          const event = { title: change.title, start: change.start, end, allDay, ...(change.description !== undefined ? { description: change.description } : {}) };
          const binding = await backend.tasks.bindEvent({ ...(viewId ? { viewId } : {}), ...event }, signal);
          const shown = hyperAllDayLastDay(event), to = await where(viewId, binding.destination);
          rows.push({ label: key('row.newEvent', { to: to.shown }), value: change.title });
          if (allDay) rows.push({ label: key('field.day'), value: when(shown.start, true) + (Date.parse(shown.end) > Date.parse(shown.start) ? ' – ' + when(shown.end, true) : '') });
          else rows.push({ label: key('field.start'), value: when(shown.start, false) }, { label: key('field.end'), value: when(shown.end, false) });
          if (change.description) rows.push({ label: key('field.description'), value: change.description });
          plans.push({ index, change, fingerprint: binding.fingerprint, viewId, path: to.path, write: { ...(viewId ? { viewId } : {}), ...event } });
        } else if (change.type === 'task.create') {
          const viewId = change.projectId ? (await project(change.projectId)).tasks[0] : undefined;
          if (change.projectId && !viewId) throw new HyperAppError('notFound');
          const status = await statusFor(viewId, change.status, true);
          const write = { ...(viewId ? { viewId } : {}), title: change.title, ...(change.description ? { description: change.description } : {}), ...(status ? { status: status.write } : {}) };
          const binding = await backend.tasks.bind(write, signal);
          const to = await where(viewId, binding.destination);
          rows.push({ label: key('row.newTask', { to: to.shown }), value: change.title }, ...statusRow(status));
          if (change.description) rows.push({ label: key('field.description'), value: change.description });
          plans.push({ index, change, fingerprint: binding.fingerprint, viewId, path: to.path, status: checked(status, true), write });
        } else {
          const { viewId, rowId } = splitId(change.id);
          if (!rowId) throw new HyperAppError('notFound');
          const status = await statusFor(viewId, change.status, false);
          const write = { viewId, rowId, ...(change.title !== undefined ? { title: change.title } : {}), ...(change.description !== undefined ? { description: change.description } : {}), ...(status ? { status: status.write } : {}) };
          const binding = await backend.tasks.bind(write, signal);
          const existing = binding.card?.find(row => row.label === 'Existing task')?.value ?? '';
          const to = await where(viewId, binding.destination);
          rows.push({ label: key('row.editTask', { to: to.shown }), value: existing });
          if (change.title !== undefined) rows.push({ label: key('field.newTitle'), value: change.title });
          rows.push(...statusRow(status));
          if (change.description !== undefined) rows.push(change.description ? { label: key('field.description'), value: change.description } : { label: key('field.descriptionCleared'), value: '—' });
          plans.push({ index, change, fingerprint: binding.fingerprint, viewId, rowId, path: to.path, status: checked(status, false), write });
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
        async run(_args, call, prepared: Prepared | undefined) {
          // Only what the card showed is written: the plans, never the arguments again.
          if (!prepared) throw new HyperAppError('failed');
          if (!prepared.plans.length) return { applied: [], failed: prepared.failed };
          const { backend } = await open(call);
          const signal = call.signal, applied: { index: number; id: string }[] = [], failed = [...prepared.failed];
          const kinds = new Set<HyperAppDataKind>(), destinations = destinationCache(backend, signal);
          let paths: ReturnType<typeof viewPaths> | undefined;
          /** The destination still has the project name and status column the card showed, or the change is not made. */
          const unchanged = async (item: Plan) => {
            if (item.viewId && (await (paths ??= viewPaths(backend, signal))).get(item.viewId) !== item.path) throw new HyperAppError('changed');
            if (item.status === undefined) return;
            const now = await destinations(item.viewId);
            if (item.change.type === 'task.create' && now.filtered) throw new HyperAppError('filtered');
            if (item.status === null ? now.todo !== undefined : !now.names.includes(item.status)) throw new HyperAppError('changed');
          };
          try {
            for (const item of prepared.plans) {
              signal.throwIfAborted();
              try {
                await unchanged(item);
                if (item.change.type === 'event.create') {
                  const saved = await backend.tasks.createEvent(item.write as Parameters<HyperAppDataBackend['tasks']['createEvent']>[0], signal, item.fingerprint);
                  applied.push({ index: item.index, id: saved.viewId + ':' + saved.event.rowId }); kinds.add('events');
                } else if (item.change.type === 'task.create') {
                  const saved = await backend.tasks.create(item.write as Parameters<HyperAppDataBackend['tasks']['create']>[0], signal, item.fingerprint);
                  applied.push({ index: item.index, id: saved.viewId + ':' + saved.task.rowId }); kinds.add('tasks');
                } else {
                  await backend.tasks.update(item.write as Parameters<HyperAppDataBackend['tasks']['update']>[0], signal, item.fingerprint);
                  applied.push({ index: item.index, id: item.viewId + ':' + item.rowId }); kinds.add('tasks');
                }
              } catch (error) {
                const code = changeError(error, signal);
                // An uncertain write may have been made: the app's lists read again.
                if (code === 'unconfirmed') kinds.add(item.change.type === 'event.create' ? 'events' : 'tasks');
                failed.push({ index: item.index, error: code });
              }
            }
          } finally {
            if (kinds.size) call.emit('data.changed', { kinds: [...kinds] });
          }
          return { applied, failed: failed.sort((a, b) => a.index - b.index) };
        },
      },
    },
  };
}

/** The data capability in main: HyperTask tasks, events, projects and contacts through HyperBotsProjectTasks. */
export const hyperAppDataMain = hyperAppMain(hyperAppData, services => createHyperAppData(services, userKey => ({
  tasks: new HyperBotsProjectTasks(services.request, userKey, { currentSpace: services.currentSpace }),
  workspace: signal => new HyperBotsProjectCore(services.request, userKey, signal).pin(),
  due: (viewId, rowIds, signal) => hyperAppDataDue(new HyperBotsProjectCore(services.request, userKey, signal), viewId, rowIds),
  destination: (viewId, signal) => hyperAppDataDestination(new HyperBotsProjectCore(services.request, userKey, signal), viewId),
  projectViews: async signal => {
    const views = await hyperReadProjectViews(new HyperBotsProjectCore(services.request, userKey, signal));
    return [
      ...hyperAggregateSources(views, 'tasks').map(({ view, project }) => ({ viewId: view.id, projectId: project.id, kind: hyperTaskViewKind(view) ?? '' })),
      ...hyperAggregateSources(views, 'calendar').map(({ view, project }) => ({ viewId: view.id, projectId: project.id, kind: 'calendar' })),
    ];
  },
  contacts: workspaceId => services.contacts(workspaceId),
})));
