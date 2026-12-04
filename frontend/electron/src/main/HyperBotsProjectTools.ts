import { z } from 'zod';
import { HYPER_BOTS_TOOLS, type HyperBotsProjectToolName } from '@shared/HyperBots';
import { hyperBotsParseArgs } from './HyperBotsOutlookTools';
import type { HyperBotsProjectTasks } from './HyperBotsProjectTasks';
import { HYPER_BOTS_PROJECT_VIEW_KINDS, HYPER_BOTS_SCAFFOLD_LIMITS, hyperBotsCheckScaffold, hyperBotsHasScaffold, hyperBotsScaffoldFields, type HyperBotsScaffoldDeps, type HyperBotsScaffoldRunOptions } from './HyperBotsProjectScaffold';
import type { HyperBotsTool } from './HyperBotsRuntime';

const kind = z.enum(['general', 'board', 'gantt']);
/** Owner-facing names for hypertask_create_project_view kinds. */
export const hyperBotsProjectViewKind = { board: 'Kanban', gantt: 'Gantt', calendar: 'calendar', grid: 'table' } as const;
const line = (max: number) => z.string().trim().min(1).max(max).refine(value => !/[\r\n]/.test(value), 'Use one line.');
const destination = {
  view: kind.optional().describe('Use general for HyperHome, board for a project Kanban, or gantt for a Gantt view. Defaults to general when no view ID is given.'),
  viewId: line(128).optional().describe('View ID returned by hypertask_list_task_views. Required for a project Kanban or Gantt view.'),
};
const assignees = z.array(z.strictObject({ name: line(150), email: z.email().max(320) })).max(20);
const schedule = {
  startDate: z.iso.date().optional().describe('Gantt start as a local calendar date, YYYY-MM-DD.'),
  endDate: z.iso.date().optional().describe('Gantt end as an inclusive local calendar date, YYYY-MM-DD.'),
};
export const HyperBotsSourceReference = z.strictObject({ subject: line(300), id: line(1000).optional(), link: z.url().max(2000).optional() }).refine(value => value.id || value.link, 'Include the source message ID or link.');
const changes = {
  title: line(300),
  description: z.string().max(10_000).optional(),
  status: line(100).optional().describe('Column name, such as To Do, Doing, Done, or No status to clear an existing status.'),
  assignees: assignees.optional().describe('Set the task’s People field to these coworkers. Use verified names and emails from directory results or the user. An empty list clears it.'),
  ...schedule,
};
const rowId = line(128).describe('Task row ID returned by hypertask_search_tasks or hypertask_create_task.');
const listViewsArgs = z.strictObject({ view: kind.optional(), query: line(100).optional() });
const searchArgs = z.strictObject({ ...destination, query: line(200).optional(), rowId: rowId.optional(), offset: z.int().min(0).optional(), limit: z.int().min(1).max(30).optional() });
const peopleArgs = z.strictObject({ query: line(150) });
const createArgs = z.strictObject({ ...destination, ...changes, source: HyperBotsSourceReference.optional() });
const updateArgs = z.strictObject({
  ...destination, ...changes, title: changes.title.optional(), rowId,
  addAssignees: assignees.min(1).optional().describe('Tag these coworkers while keeping the task’s current assignees.'),
  clearSchedule: z.boolean().optional().describe('Clear a Gantt task’s dates.'),
}).refine(input => [input.title, input.description, input.status, input.assignees, input.addAssignees, input.startDate, input.endDate, input.clearSchedule || undefined].some(value => value !== undefined), 'Specify at least one task change.');

const listProjectsArgs = z.strictObject({ query: line(100).optional() });
const projectViewArgs = z.strictObject({ projectId: line(128), kind: z.enum(['board', 'gantt', 'calendar', 'grid']).describe('board (Kanban), gantt, calendar or grid (table).'), name: line(150).optional() });
const projectName = line(150).refine(value => !/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value), 'Use a name without control characters.');
const newProjectArgs = z.strictObject({
  name: projectName, description: z.string().max(10_000).optional(),
  icon: line(32).refine(value => [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value)].length === 1 && /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3]/u.test(value), 'Use one emoji.').optional(),
  views: z.array(z.enum(HYPER_BOTS_PROJECT_VIEW_KINDS)).max(HYPER_BOTS_SCAFFOLD_LIMITS.views).refine(values => new Set(values).size === values.length, 'List each view once.').optional()
    .describe('Views created inside the project: kanban (board by status), gantt (timeline), calendar (events) and grid (table).'),
  allowDuplicate: z.boolean().optional().describe('Only true after the owner explicitly confirms creating another project with the same name. Otherwise returns the existing project IDs without creating.'),
  ...hyperBotsScaffoldFields,
}).superRefine(hyperBotsCheckScaffold);
const projectMembersArgs = z.strictObject({ projectId: line(128) });
const shareProjectArgs = z.strictObject({
  projectId: line(128),
  people: z.array(z.strictObject({ name: projectName, email: z.email().max(320).toLowerCase() })).min(1).max(20)
    .refine(people => new Set(people.map(person => person.email)).size === people.length, 'List each email once.'),
  accessLevel: z.enum(['readOnly', 'readAndComment', 'readAndWrite', 'fullAccess']),
});
export type HyperBotsCreateProject = z.output<typeof newProjectArgs>;
export type HyperBotsProjectMembers = z.output<typeof projectMembersArgs>;
export type HyperBotsShareProject = z.output<typeof shareProjectArgs>;
const moveTaskArgs = z.strictObject({ ...destination, rowId, targetViewId: line(128) });
const calendarDestination = { viewId: line(128).optional().describe('Native calendar view ID; defaults to General Hyper-Event.') };
const eventChanges = { title: line(300), description: z.string().max(10_000).optional(), start: z.iso.datetime({ offset: true }), end: z.iso.datetime({ offset: true }).optional(), allDay: z.boolean().optional(), source: HyperBotsSourceReference.optional() };
const listCalendarsArgs = z.strictObject({ query: line(100).optional() });
const searchEventsArgs = z.strictObject({ ...calendarDestination, query: line(200).optional(), rowId: rowId.optional(), start: z.iso.datetime({ offset: true }).optional(), end: z.iso.datetime({ offset: true }).optional(), offset: z.int().min(0).optional(), limit: z.int().min(1).max(30).optional() });
const createEventArgs = z.strictObject({ ...calendarDestination, ...eventChanges });
const updateEventArgs = z.strictObject({ ...calendarDestination, ...eventChanges, title: eventChanges.title.optional(), start: eventChanges.start.optional(), rowId }).refine(input => Object.keys(eventChanges).some(key => input[key as keyof typeof input] !== undefined), 'Specify an event change.');
const moveEventArgs = z.strictObject({ ...calendarDestination, rowId, targetViewId: line(128) });
export type HyperBotsListProjects = z.output<typeof listProjectsArgs>;
export type HyperBotsCreateProjectView = z.output<typeof projectViewArgs>;
export type HyperBotsMoveTask = z.output<typeof moveTaskArgs>;
export type HyperBotsEventSearch = z.output<typeof searchEventsArgs>;
export type HyperBotsEventCreate = z.output<typeof createEventArgs>;
export type HyperBotsEventUpdate = z.output<typeof updateEventArgs>;
export type HyperBotsEventMove = z.output<typeof moveEventArgs>;

export type HyperBotsProjectCreate = z.output<typeof createArgs>;
export type HyperBotsProjectUpdate = z.output<typeof updateArgs>;
export type HyperBotsProjectSearch = z.output<typeof searchArgs>;
export type HyperBotsProjectListViews = z.output<typeof listViewsArgs>;
export type HyperBotsProjectFindPeople = z.output<typeof peopleArgs>;
export type HyperBotsProjectDestination = Pick<HyperBotsProjectCreate, 'view' | 'viewId'>;

export function hyperBotsProjectTools(tasks: HyperBotsProjectTasks, scaffold: HyperBotsScaffoldDeps = {}): HyperBotsTool[] {
  const tool = <S extends z.ZodType>(name: HyperBotsProjectToolName, schema: S, description: string,
    summarize: (args: z.output<S>) => string, run: (args: z.output<S>, signal: AbortSignal, fingerprint?: string | null) => Promise<unknown>,
    bind: (args: z.output<S>, signal: AbortSignal) => ReturnType<NonNullable<HyperBotsTool['bind']>>): HyperBotsTool => ({
    name, access: HYPER_BOTS_TOOLS[name].access, description, parameters: z.toJSONSchema(schema),
    parse: args => hyperBotsParseArgs(schema, args), summarize: args => summarize(args as z.output<S>),
    run: (args, signal, fingerprint) => run(args as z.output<S>, signal, fingerprint),
    bind: (args, signal) => bind(args as z.output<S>, signal),
  });
  return [
    {
      ...tool('hypertask_create_project', newProjectArgs, 'Create and set up a complete top-level project in the current sidebar space in one approved call: optional emoji and description, views (kanban, gantt, calendar, grid), a homepage (the root page in markdown, richtext, html or interactive OpenUI mode), extra document pages, starter tasks (status, Gantt dates, verified assignees) and starter text/Word/Excel/PowerPoint files in the project files folder. Use it for any "create/set up a project" request instead of separate create calls; read the page authoring guide (hypertask_read_document with guideSection) before writing interactive pages. Ask the owner before creating a project when no fitting project exists. A duplicate name returns existing IDs and creates nothing; set allowDuplicate only after the owner explicitly asks for a second project. A partial result lists what was created; never repeat the call.',
        args => (hyperBotsHasScaffold(args) ? 'Set up project “\u200E\u2068' : 'Create project “\u200E\u2068') + args.name + '\u2069”',
        async () => { throw new Error('Run options required.'); }, (args, signal) => tasks.bindCreateProject(args, signal)),
      // Starter-task assignees are tagged by email, so they must be verified like any other recipient.
      emails: args => ((args as HyperBotsCreateProject).tasks ?? []).flatMap(task => (task.assignees ?? []).map(person => person.email)),
      run: (args, signal, fingerprint, options) => tasks.createProject(args as HyperBotsCreateProject, signal, fingerprint, scaffold, options as HyperBotsScaffoldRunOptions | undefined),
    },
    tool('hypertask_list_project_members', projectMembersArgs, 'List the dedicated project’s explicitly shared people and their access levels, plus current workspace members. Sharing requires a HyperCloud sign-in.',
      () => 'List project and workspace members', (args, signal, fingerprint) => tasks.listProjectMembers(args, signal, fingerprint), (args, signal) => tasks.bindProjectMembers(args, signal)),
    {
      ...tool('hypertask_share_project', shareProjectArgs, 'Share a dedicated project with verified people at readOnly, readAndComment, readAndWrite or fullAccess. Use emails only from hypertask_find_people, outlook_search_people or the owner’s own words. Ask the owner before inviting non-members. A separate Share and invite approval covers the listed workspace Member invitations and page access. An invite can remain pending or have an unknown outcome. Never resend it automatically. HyperCloud sign-in required.',
        () => 'Share a HyperTask project', async () => { throw new Error('Delivery choice required.'); }, (args, signal) => tasks.bindShareProject(args, signal)),
      emails: args => (args as HyperBotsShareProject).people.map(person => person.email),
      run: (args, signal, fingerprint, options) => tasks.shareProject(args as HyperBotsShareProject, signal, fingerprint, options?.delivery, options?.approvalId),
    },
    tool('hypertask_list_projects', listProjectsArgs, 'List dedicated top-level projects with their Kanban, Gantt and native calendar view IDs and paths. General is an aggregate, never a project target.',
      () => 'List HyperTask projects', (args, signal, fingerprint) => tasks.listProjects(args, signal, fingerprint), (_, signal) => tasks.bindWorkspace(signal)),
    tool('hypertask_create_project_view', projectViewArgs, 'Create a missing Kanban, Gantt, native Calendar or table (grid) inside a project returned by hypertask_list_projects. Reuses an existing view of that kind.',
      args => `Add a ${hyperBotsProjectViewKind[args.kind]} view to a project`, (args, signal, fingerprint) => tasks.createProjectView(args, signal, fingerprint), (args, signal) => tasks.bindProjectView(args, signal)),
    tool('hypertask_move_task', moveTaskArgs, 'Move a task into a dedicated project Kanban or Gantt, preserving its content. Task Hub mirrors retain their aggregate card and receive a project assignment; a repeated assignment reuses the destination mirror. The task remains visible in General as a project item. Review partial results before retrying.',
      () => 'Move task to a project', (args, signal, fingerprint) => tasks.moveTask(args, signal, fingerprint), (args, signal) => tasks.bindMoveTask(args, signal)),
    tool('hypertask_list_calendars', listCalendarsArgs, 'List native HyperTask calendars, including General, with project paths. These tools do not send Outlook invitations.',
      () => 'List HyperTask calendars', (args, signal, fingerprint) => tasks.listCalendars(args, signal, fingerprint), (_, signal) => tasks.bindWorkspace(signal)),
    tool('hypertask_search_events', searchEventsArgs, 'Read native calendar events with descriptions and date ranges. General searches include all accessible project calendars, labelled with project, generalOwn and source viewId. Outlook overlays are read with outlook_list_events instead.',
      () => 'Search HyperTask events', (args, signal, fingerprint) => tasks.searchEvents(args, signal, fingerprint), (args, signal) => tasks.bindEvent({ ...args, rowId: undefined }, signal)),
    tool('hypertask_create_event', createEventArgs, 'Create a native calendar event in General or a project. Use ISO timestamps with offsets. An optional Outlook source reference is appended to the description; mail is not sent.',
      args => `Create event “\u2068${args.title}\u2069”`, (args, signal, fingerprint) => tasks.createEvent(args, signal, fingerprint), (args, signal) => tasks.bindEvent(args, signal)),
    tool('hypertask_update_event', updateEventArgs, 'Update a native calendar event after searching for its row ID.',
      () => 'Edit a HyperTask event', (args, signal, fingerprint) => tasks.updateEvent(args, signal, fingerprint), (args, signal) => tasks.bindEvent(args, signal)),
    tool('hypertask_move_event', moveEventArgs, 'Move a native calendar event to a project calendar, retaining the source until the destination is fully saved. It stays visible in General as a project item.',
      () => 'Move event to a project', (args, signal, fingerprint) => tasks.moveEvent(args, signal, fingerprint), (args, signal) => tasks.bindMoveEvent(args, signal)),
    tool('hypertask_list_task_views', listViewsArgs,
      'Find Kanban and Gantt views by workspace path or view name. Use the returned view ID for a specific project.',
      args => args.query ? `Find HyperTask views matching “${args.query}”` : 'List Kanban and Gantt views',
      (args, signal, fingerprint) => tasks.listViews(args, signal, fingerprint), (_, signal) => tasks.bindWorkspace(signal)),
    tool('hypertask_search_tasks', searchArgs,
      'Find native HyperTask tasks by title or look up a task by row ID. General searches include all accessible project boards and Gantt views, deduplicated and labelled with project, generalOwn and source viewId. Results include status, assignees and Gantt dates. Use before editing an existing task.',
      args => args.query ? `Find tasks matching “${args.query}”` : 'Read HyperTask tasks',
      (args, signal, fingerprint) => tasks.search(args, signal, fingerprint), (args, signal) => tasks.bindSearch(args, signal)),
    tool('hypertask_find_people', peopleArgs,
      'Find a coworker in the current HyperTask workspace by name or email. Use the returned name and email to tag that person. Ask which person when there are multiple matches.',
      args => `Find workspace coworkers matching “${args.query}”`,
      (args, signal, fingerprint) => tasks.findPeople(args, signal, fingerprint), (_, signal) => tasks.bindWorkspace(signal)),
    tool('hypertask_create_task', createArgs,
      'Create a native HyperTask task in HyperHome General Kanban, a project Kanban, or a Gantt view. Use view discovery for a specific project. Linked views of the same database share the task.',
      args => `Create task “${args.title}”`, (args, signal, fingerprint) => tasks.create(args, signal, fingerprint), (args, signal) => tasks.bind(args, signal)),
    tool('hypertask_update_task', updateArgs,
      'Edit a native HyperTask task’s title, description, status, assignees, or Gantt schedule. Search in the target view to find its row ID. For tagging without removing current assignees, use addAssignees.',
      args => args.title ? `Update task title to “${args.title}”` : 'Update an existing HyperTask task',
      (args, signal, fingerprint) => tasks.update(args, signal, fingerprint), (args, signal) => tasks.bind(args, signal)),
  ];
}
