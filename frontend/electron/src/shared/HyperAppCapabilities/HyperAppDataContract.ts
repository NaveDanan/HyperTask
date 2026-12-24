import { z } from 'zod';
import { hyperAppContract } from './HyperAppCapability';

/** What an app may read. Each kind is asked once per app. */
export const HYPER_APP_DATA_KINDS = ['tasks', 'events', 'projects', 'contacts'] as const;
export type HyperAppDataKind = typeof HYPER_APP_DATA_KINDS[number];
/** Items per page of `data.read`, and changes per `data.write` (each write is confirmed with a card). */
export const HYPER_APP_DATA_PAGE = 100;
export const HYPER_APP_DATA_BATCH = 25;
/** How recent the person's last click in the app must be for a write. Long enough for an AI step before it. */
export const HYPER_APP_DATA_WRITE_GESTURE_MS = 300_000;

// Text the card shows exactly as it is written: no control or direction characters that could make the card read
// differently from the stored text, and no coworker mention markup (`@[Name](mailto:...)`), which would tag someone:
// any `@[` is refused, so escaped forms of the markup are too (the SDK writes `@ [`).
const HIDDEN = /[\p{Cc}\p{Bidi_Control}\u200B-\u200D\u2028\u2029\uFEFF]/u;
const HIDDEN_KEEP_LINES = /[\p{Bidi_Control}\u200B-\u200D\u2028\u2029\uFEFF]|(?![\t\n\r])\p{Cc}/u;
const MENTION = /@\[/;
const line = (max: number) => z.string().trim().min(1).max(max).refine(value => !HIDDEN.test(value) && !MENTION.test(value), 'plainText');
/** HyperTask's text cells hold at most 10,000 bytes (UTF-8): 4,000 characters of some scripts are more. */
export const HYPER_APP_DATA_TEXT_BYTES = 10_000;
export const hyperAppUtf8Bytes = (value: string) => new TextEncoder().encode(value).length;
const block = (max: number) => z.string().max(max).refine(value => !HIDDEN_KEEP_LINES.test(value) && !MENTION.test(value), 'plainText')
  .refine(value => hyperAppUtf8Bytes(value) <= HYPER_APP_DATA_TEXT_BYTES, 'tooLong');
const id = z.string().min(1).max(300).regex(/^[\w-]+(?::[\w-]+)?$/);
const when = z.iso.datetime({ offset: true });

const taskFields = { title: line(300), description: block(4000).optional(), status: line(100).optional() };
export const HyperAppDataChange = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('task.create'), ...taskFields, projectId: id.optional() }),
  z.strictObject({ type: z.literal('task.update'), id, ...taskFields, title: taskFields.title.optional() })
    .refine(change => change.title !== undefined || change.description !== undefined || change.status !== undefined, 'empty'),
  z.strictObject({ type: z.literal('event.create'), title: line(300), start: when, end: when.optional(), allDay: z.boolean().optional(), description: block(4000).optional(), projectId: id.optional() })
    .refine(change => change.end === undefined || Date.parse(change.end) >= Date.parse(change.start), 'endBeforeStart'),
]);
export type HyperAppDataChange = z.output<typeof HyperAppDataChange>;

/**
 * The data capability (docs/HYPER_CAPABILITIES.md): the person's own HyperTask tasks, events, projects and contacts
 * in the app's workspace. Reading asks once per kind; every write shows its full text and destination and is
 * confirmed by the person. There is no delete.
 */
export const hyperAppData = hyperAppContract({
  id: 'data',
  methods: {
    /** `{kind, query?, projectId?, from?, to?, offset?, limit?}` -> `{items, nextOffset}`; `nextOffset` is null on the last page. */
    'data.read': {
      args: z.strictObject({
        kind: z.enum(HYPER_APP_DATA_KINDS), query: z.string().trim().max(200).optional(), projectId: id.optional(),
        from: when.optional(), to: when.optional(), offset: z.int().min(0).max(1_000_000).optional(), limit: z.int().min(1).max(HYPER_APP_DATA_PAGE).optional(),
      }).refine(args => !args.from || !args.to || Date.parse(args.to) > Date.parse(args.from), 'toBeforeFrom'),
      timeoutMs: 120_000,
    },
    /** `{changes}` -> `{applied: {index, id}[], failed: {index, error}[], simulated?}`; `simulated` while the app is being edited. */
    'data.write': { args: z.strictObject({ changes: z.array(HyperAppDataChange).min(1).max(HYPER_APP_DATA_BATCH) }), timeoutMs: 120_000, jsonBytes: 512 * 1024 },
  },
  concurrency: 2,
  manifest: [
    { name: 'useHyperTasks', signature: 'useHyperTasks({query?, projectId?}?): {items: {id, title, status, done, due, projectId, assignees: string[]}[], ready, blocked, reload()} (the person\'s HyperTask tasks, at most 500)' },
    { name: 'useHyperEvents', signature: 'useHyperEvents({from, to}): {items: {id, title, start, end, allDay, projectId}[], ready, blocked, reload()} (calendar events between two dates, at most 500)' },
    { name: 'useHyperProjects', signature: 'useHyperProjects(): {items: {id, name}[], ready, blocked, reload()} (at most 500)' },
    { name: 'useHyperContacts', signature: 'useHyperContacts(query?): {items: {id, name, email, phone, company, jobTitle, department}[], ready, blocked, reload()} (work details; at most 500)' },
    { name: 'addTasks', signature: 'addTasks({title, description?, status?, projectId?}[]): Promise<number> (asks the person to confirm; resolves the number added)' },
    { name: 'updateTask', signature: 'updateTask(id, {title?, description?, status?}): Promise<boolean> (asks the person to confirm)' },
    { name: 'addEvents', signature: 'addEvents({title, start, end?, allDay?, description?, projectId?}[]): Promise<number> (asks the person to confirm; resolves the number added)' },
  ],
  prompt: [
    "HyperTask data (the person's own tasks, calendar, projects and contacts; the host asks the person, so never write permission screens):",
    '- Read with `useHyperTasks({query?, projectId?})`, `useHyperEvents({from, to})`, `useHyperProjects()`, `useHyperContacts(query?)`. Each gives `{items, ready, blocked, reload}` with at most 500 items, so narrow with `query`, `projectId` or dates. Pass dates that stay the same between renders (not a fresh `new Date()` with seconds). Show a loading state until `ready`; if `blocked`, show an Empty state that explains the app needs access. Items update by themselves after a write.',
    '- Write with `addTasks([...])`, `updateTask(id, patch)`, `addEvents([...])`, only from a button click. The person confirms every write, so batch related items into one call (at most 25). They never throw: they resolve the number added (0 when refused) or false.',
    '- There is no delete. Never copy HyperTask items into useCollection; read them with the hooks. `useProjectTasks()` is only for the project linked to the app.',
    "- `status` must be the name of a column the task's board already has, as `useHyperTasks` shows it (for example 'To Do', 'Doing', 'Done'); 'No status' clears it. Any other status is not written.",
    '- Dates for events are ISO strings, `YYYY-MM-DD` days or Date objects. Titles are one line; plain text only.',
  ].join('\n'),
  aliases: {
    useTasks: 'useHyperTasks', useHyperTask: 'useHyperTasks', useEvents: 'useHyperEvents', useCalendar: 'useHyperEvents', useCalendarEvents: 'useHyperEvents',
    useProjects: 'useHyperProjects', useContacts: 'useHyperContacts', usePeople: 'useHyperContacts',
    addTask: 'addTasks', createTask: 'addTasks', createTasks: 'addTasks', editTask: 'updateTask', addEvent: 'addEvents', createEvent: 'addEvents', createEvents: 'addEvents',
  },
  mock: {
    // Rehearsal sample data: never real items. Shapes match what main returns.
    'data.read': (args, _state, _method) => {
      const day = (offset: number, hour: number) => { const date = new Date(); date.setDate(date.getDate() + offset); date.setHours(hour, 0, 0, 0); return date.toISOString(); };
      const samples: Record<string, Record<string, unknown>[]> = {
        tasks: [
          { id: 'sample-board:task-1', title: 'Prepare the quarterly report', status: 'To Do', done: false, due: day(3, 0).slice(0, 10), projectId: 'sample-project-1', assignees: ['Dana Levi'] },
          { id: 'sample-board:task-2', title: 'Review supplier contract', status: 'Doing', done: false, due: '', projectId: 'sample-project-1', assignees: [] },
          { id: 'sample-board:task-3', title: 'Send meeting notes', status: 'Done', done: true, due: day(-1, 0).slice(0, 10), projectId: null, assignees: ['Avi Cohen'] },
        ],
        events: [
          { id: 'sample-calendar:event-1', title: 'Team meeting', start: day(1, 9), end: day(1, 10), allDay: false, projectId: null },
          { id: 'sample-calendar:event-2', title: 'Budget review', start: day(2, 0), end: day(2, 0), allDay: true, projectId: 'sample-project-1' },
        ],
        projects: [{ id: 'sample-project-1', name: 'Finance' }, { id: 'sample-project-2', name: 'Office move' }],
        contacts: [
          { id: 'sample-contact-1', name: 'Dana Levi', email: 'dana@example.com', phone: '+972 3 555 0101', company: 'Example Ltd', jobTitle: 'Controller', department: 'Finance' },
          { id: 'sample-contact-2', name: 'Avi Cohen', email: 'avi@example.com', phone: '', company: 'Example Ltd', jobTitle: 'Office manager', department: 'Operations' },
        ],
      };
      const query = String(args?.query ?? '').toLowerCase();
      const list = (samples[String(args?.kind)] ?? []).filter(item => !query || String(item.title ?? item.name ?? '').toLowerCase().includes(query));
      const offset = Number(args?.offset) || 0, limit = Number(args?.limit) || 50;
      return { items: list.slice(offset, offset + limit), nextOffset: offset + limit < list.length ? offset + limit : null };
    },
    'data.write': args => ({ applied: (Array.isArray(args?.changes) ? args.changes : []).map((_: unknown, index: number) => ({ index, id: 'sample:new-' + index })), failed: [] }),
  },
});
