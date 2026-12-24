import { format } from 'date-fns';
import { HyperAppError, type HyperAppCard, type HyperAppText } from '@shared/HyperAppCapabilities/HyperAppCapability';
import { HYPER_APP_DATA_PAGE, HYPER_APP_DATA_WRITE_GESTURE_MS, hyperAppData, type HyperAppDataChange, type HyperAppDataKind } from '@shared/HyperAppCapabilities/HyperAppDataContract';
import type { HyperContact } from '@shared/HyperProjectCollab';
import { HyperBotsProjectCore } from '../HyperBotsProjectCore';
import { HyperBotsProjectTasks, hyperAllDayLastDay } from '../HyperBotsProjectTasks';
import { HyperBotsToolError } from '../HyperBotsRuntime';
import { hyperAppDataDue } from './HyperAppDataDue';
import { hyperAppDataStatuses } from './HyperAppDataStatus';
import { hyperAppMain, type HyperAppCall, type HyperAppMain, type HyperAppServices } from './HyperAppMain';

/** The HyperTask side the capability reads and writes through (HyperBotsProjectTasks, used as it is). */
export interface HyperAppDataBackend {
  tasks: Pick<HyperBotsProjectTasks, 'search' | 'searchEvents' | 'listProjects' | 'bind' | 'bindEvent' | 'create' | 'update' | 'createEvent'>;
  /** The workspace the signed-in account has open now; refuses when the account changed. */
  workspace(signal: AbortSignal): Promise<string>;
  /** Due dates of board tasks, by row. */
  due(viewId: string, rowIds: string[], signal: AbortSignal): Promise<Map<string, string>>;
  /** The status columns of a task view (General's Kanban without one), and the column a new task lands in. */
  statuses(viewId: string | undefined, signal: AbortSignal): Promise<{ names: string[]; todo?: string }>;
  contacts(workspaceId: string): Promise<HyperContact[]>;
}

const DONE = new Set(['done', 'complete', 'completed', 'closed', 'resolved', 'finished']);
const statusKey = (value: string) => value.trim().toLowerCase().replace(/[\s_-]+/g, '');
const key = (prefix: string, values?: HyperAppText['values']): HyperAppText => ({ key: 'hyperApps.cap.data.' + prefix, ...(values ? { values } : {}) });
const page = <T>(items: T[], offset: number, limit: number) => ({ items: items.slice(offset, offset + limit), nextOffset: offset + limit < items.length ? offset + limit : null });
const splitId = (id: string) => { const [viewId, rowId] = id.split(':'); return { viewId: viewId!, rowId }; };

/** One change the person confirmed: where it goes, the binding it was shown with, and what is written. */
interface Plan { index: number; change: HyperAppDataChange; fingerprint: string; viewId?: string; rowId?: string; write: Record<string, unknown> }
interface Prepared { plans: Plan[]; failed: { index: number; error: string }[] }

/** A failure of one change, as a stable code the app can read. */
function changeError(error: unknown, signal: AbortSignal): string {
  if (signal.aborted) throw signal.reason;
  if (error instanceof HyperAppError) return error.code;
  if (error instanceof HyperBotsToolError) return error.kind === 'args' ? 'invalid' : error.kind === 'refused' ? 'refused' : error.kind === 'transport' ? 'unconfirmed' : 'failed';
  return 'failed';
}

/**
 * Event times on the card in this computer's time zone, as `2027-01-04 09:30`: the same in every language, since the
 * card follows HyperTask's language and the app may run in another.
 */
const when = (iso: string, allDay: boolean) => format(new Date(iso), allDay ? 'yyyy-MM-dd' : 'yyyy-MM-dd HH:mm');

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

  /**
   * The projects of the workspace: for each, its task views (Kanbans, then Gantts) and calendars, and every project
   * view's full name ("Launch / Kanban") so a card names the project and not only the view.
   */
  async function projectIndex(backend: HyperAppDataBackend, signal: AbortSignal) {
    const { projects } = await backend.tasks.listProjects({}, signal);
    const paths = new Map<string, string>(), byId = new Map<string, { tasks: string[]; calendars: string[] }>();
    for (const project of projects) {
      for (const view of project.views) paths.set(view.viewId, view.path);
      const of = (kind: string) => project.views.filter(view => view.kind === kind).map(view => view.viewId);
      byId.set(project.projectId, { tasks: [...of('board'), ...of('gantt')], calendars: of('calendar') });
    }
    return { paths, project: (id: string) => byId.get(id) ?? null };
  }

  /**
   * Items of one project, gathered from each of its views in turn (one task can show in a Kanban and a Gantt of the same
   * table, so a row is kept once), up to `want`.
   */
  async function gather<T extends { rowId: string }>(viewIds: string[], want: number, signal: AbortSignal, fetch: (viewId: string, offset: number) => Promise<{ items: T[]; nextOffset: number | null }>) {
    const seen = new Set<string>(), items: (T & { viewId: string })[] = [];
    for (const viewId of viewIds) {
      let offset: number | null = 0;
      while (offset !== null && items.length < want) {
        const found: { items: T[]; nextOffset: number | null } = await fetch(viewId, offset).catch(error => {
          signal.throwIfAborted();
          // A view of the project that is locked or gone is left out; the others still answer.
          if (error instanceof HyperBotsToolError && error.kind === 'refused') return { items: [], nextOffset: null };
          throw error;
        });
        for (const item of found.items) if (!seen.has(item.rowId)) { seen.add(item.rowId); items.push({ ...item, viewId }); }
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
            const views = (await projectIndex(backend, signal)).project(args.projectId)?.tasks ?? [];
            const all = await gather(views, offset + limit + 1, signal, async (viewId, at) => {
              const found = await backend.tasks.search({ viewId, ...(query ? { query } : {}), offset: at, limit: HYPER_APP_DATA_PAGE }, signal, undefined, true);
              return { items: found.tasks, nextOffset: found.nextOffset };
            });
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
            const views = (await projectIndex(backend, signal)).project(args.projectId)?.calendars ?? [];
            const all = await gather(views, offset + limit + 1, signal, async (viewId, at) => {
              const found = await backend.tasks.searchEvents({ viewId, ...window, offset: at, limit: HYPER_APP_DATA_PAGE }, signal);
              return { items: found.events, nextOffset: found.nextOffset };
            });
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
    let indexed: ReturnType<typeof projectIndex> | undefined;
    const projects = () => indexed ??= projectIndex(backend, signal);
    // A project view is named with its project ("Launch / Kanban"); General keeps the name the binding gives it.
    const where = async (viewId: string | undefined, destination: string) => (viewId && (await projects()).paths.get(viewId)) || destination;
    const columns = new Map<string, Promise<{ names: string[]; todo?: string }>>();
    /**
     * The status written, exactly as the board names it, so the card and the task agree: an exact column name (any
     * case or spacing), 'No status' to clear, or on a new task the column HyperTask would pick by itself.
     */
    const statusFor = async (viewId: string | undefined, status: string | undefined, creating: boolean) => {
      if (status !== undefined && statusKey(status) === 'nostatus') return { write: status, cleared: true };
      if (!status && !creating) return undefined;
      let known = columns.get(viewId ?? '');
      if (!known) { known = backend.statuses(viewId, signal); columns.set(viewId ?? '', known); }
      const { names, todo } = await known;
      if (!status) return todo ? { write: todo, cleared: false } : undefined;
      const name = names.find(option => statusKey(option) === statusKey(status));
      if (!name) throw new HyperAppError('invalid');
      return { write: name, cleared: false };
    };
    const statusRow = (status: { write: string; cleared: boolean } | undefined) => !status ? [] : [status.cleared ? { label: key('field.statusCleared'), value: '—' } : { label: key('field.status'), value: status.write }];
    for (const [index, change] of changes.entries()) {
      try {
        if (change.type === 'event.create') {
          const viewId = change.projectId ? (await projects()).project(change.projectId)?.calendars[0] : undefined;
          if (change.projectId && !viewId) throw new HyperAppError('notFound');
          const allDay = change.allDay ?? false;
          // The end is fixed here (one hour later, or the same day), so the card shows the end that is stored. createEvent
          // stores an all-day end that falls on the next midnight as its last day; the card shows that day.
          const event = { title: change.title, start: change.start, end: change.end ?? new Date(Date.parse(change.start) + (allDay ? 0 : 3_600_000)).toISOString(), allDay, ...(change.description !== undefined ? { description: change.description } : {}) };
          const binding = await backend.tasks.bindEvent({ ...(viewId ? { viewId } : {}), ...event }, signal);
          const shown = hyperAllDayLastDay(event);
          rows.push({ label: key('row.newEvent', { to: await where(viewId, binding.destination) }), value: change.title });
          if (allDay) rows.push({ label: key('field.day'), value: when(shown.start, true) + (Date.parse(shown.end) > Date.parse(shown.start) ? ' – ' + when(shown.end, true) : '') });
          else rows.push({ label: key('field.start'), value: when(shown.start, false) }, { label: key('field.end'), value: when(shown.end, false) });
          if (change.description) rows.push({ label: key('field.description'), value: change.description });
          plans.push({ index, change, fingerprint: binding.fingerprint, write: { ...(viewId ? { viewId } : {}), ...event } });
        } else if (change.type === 'task.create') {
          const viewId = change.projectId ? (await projects()).project(change.projectId)?.tasks[0] : undefined;
          if (change.projectId && !viewId) throw new HyperAppError('notFound');
          const status = await statusFor(viewId, change.status, true);
          const write = { ...(viewId ? { viewId } : {}), title: change.title, ...(change.description ? { description: change.description } : {}), ...(status ? { status: status.write } : {}) };
          const binding = await backend.tasks.bind(write, signal);
          rows.push({ label: key('row.newTask', { to: await where(viewId, binding.destination) }), value: change.title }, ...statusRow(status));
          if (change.description) rows.push({ label: key('field.description'), value: change.description });
          plans.push({ index, change, fingerprint: binding.fingerprint, viewId, write });
        } else {
          const { viewId, rowId } = splitId(change.id);
          if (!rowId) throw new HyperAppError('notFound');
          const status = await statusFor(viewId, change.status, false);
          const write = { viewId, rowId, ...(change.title !== undefined ? { title: change.title } : {}), ...(change.description !== undefined ? { description: change.description } : {}), ...(status ? { status: status.write } : {}) };
          const binding = await backend.tasks.bind(write, signal);
          const existing = binding.card?.find(row => row.label === 'Existing task')?.value ?? '';
          rows.push({ label: key('row.editTask', { to: await where(viewId, binding.destination) }), value: existing });
          if (change.title !== undefined) rows.push({ label: key('field.newTitle'), value: change.title });
          rows.push(...statusRow(status));
          if (change.description !== undefined) rows.push(change.description ? { label: key('field.description'), value: change.description } : { label: key('field.descriptionCleared'), value: '—' });
          plans.push({ index, change, fingerprint: binding.fingerprint, viewId, rowId, write });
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
          const kinds = new Set<HyperAppDataKind>();
          try {
            for (const item of prepared.plans) {
              signal.throwIfAborted();
              try {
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
                failed.push({ index: item.index, error: changeError(error, signal) });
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
  statuses: (viewId, signal) => hyperAppDataStatuses(new HyperBotsProjectCore(services.request, userKey, signal), viewId),
  contacts: workspaceId => services.contacts(workspaceId),
})));
