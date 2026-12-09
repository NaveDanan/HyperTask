import { z } from 'zod';
import type { HyperBotsCardRow } from '@shared/HyperBots';
import {
  HyperHubFeedbackSchema, type HyperHubAgendaItem, type HyperHubDate, type HyperHubFeedbackEvent, type HyperHubRejectCode,
  type HyperHubSnapshot, type HyperHubState, type HyperHubTaskView,
} from '@shared/HyperTaskHub';
import type { HyperMeetingBrief } from '@shared/HyperMeetingBrief';
import {
  hyperBotsCoreEvents, hyperBotsCoreFingerprint, hyperBotsCoreIsolate, hyperBotsCoreLine, hyperBotsCoreNamed, hyperBotsCorePage, hyperBotsCoreSlice, hyperBotsCoreTool,
  hyperBotsCoreVerify, hyperBotsCoreWorkspaceBinding, type HyperBotsCoreContext, type HyperBotsCoreFactory,
} from './HyperBotsCoreKit';
import type { HyperBotsCoreTaskHubSession } from './HyperBotsCoreHost';
import { HyperBotsToolError } from './HyperBotsRuntime';
import { hyperBotsCoreTaskHubSettingsTools } from './HyperBotsCoreTaskHubSettings';

// Core domain "Task Hub" (catalog: src/shared/HyperBotsCoreTaskHub.ts). Uses the Hub service the window uses
// (registerHyperTaskHubIpc(...).bots → context.host.taskHub), for the runtime's account and the workspace the call runs
// in, with the Hub's own checks: every change carries the scope generation and revision of the snapshot its approval
// was checked against (so a Hub that changed since rejects it), and the Hub re-verifies access to the card's source
// before it records anything. A write's approval covers the card as the owner saw it (title, status, pin, snooze), and
// a board write the exact board (its stable ID); a card that changed since asks again. Opening the Hub for a bot only
// reads: it never writes to Hyper-Kanban, and reading a brief never marks it viewed. Mail and brief excerpts reach the
// model only while the owner lets Hyper-Bot read them (Settings → Task Hub → Privacy, `setup.bots.excerpts`; a consent of
// its own, apart from AI summaries of briefs). Settings → Task Hub itself: src/main/HyperBotsCoreTaskHubSettings.ts.

const REJECTIONS: Record<HyperHubRejectCode, string> = {
  'scope-changed': 'Task Hub changed (account, workspace or setup). Read Task Hub again.',
  'revision-conflict': 'Task Hub changed while this ran. Read Task Hub again and retry.',
  unavailable: 'Task Hub could not do that now: a source may be offline, or the card is not ready to start.',
  'access-denied': 'Task Hub could not verify access to that card or its source. Read Task Hub again.',
  invalid: 'Task Hub rejected that change.',
};
const STATE_LABEL: Record<HyperHubState, string> = { review: 'Triage', ready: 'Next', doing: 'Doing', waiting: 'Waiting', done: 'Done', dismissed: 'Dismissed' };
const QUADRANTS = ['urgent-important', 'important', 'urgent', 'neither'] as const;
const QUADRANT_LABEL = { 'urgent-important': 'Urgent and important', important: 'Important', urgent: 'Urgent', neither: 'Neither' } as const;
const ACTIONS = ['accept', 'dismiss', 'set-state', 'snooze', 'not-today', 'pin', 'unpin', 'rename', 'set-quadrant'] as const;
const MEETING_ACTIONS = { 'mark-prepared': 'Mark as prepared', 'add-prep-task': 'Add a preparation task', 'block-before': 'Block 15 minutes before it to prepare' } as const;
const YEAR = 366 * 24 * 3600_000;

const clip = (text: string, max = 200) => text.length > max ? text.slice(0, max) + '…' : text;
const fold = (text: string) => text.normalize('NFKC').toLocaleLowerCase();
const row = (label: string, value: string, extra?: Partial<HyperBotsCardRow>): HyperBotsCardRow => ({ label, value, ...extra });
const date = (value?: HyperHubDate) => !value ? undefined : value.kind === 'instant' ? value.iso : value.date;
const at = (iso: string) => { try { return new Date(iso).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'; } catch { return iso; } };

const taskId = z.uuid().describe('Card ID from hypertask_hub_list_tasks.');
const meetingId = z.string().min(1).max(2048).regex(/^[\w.:@~+=/-]+$/, 'Use a meeting ID from hypertask_hub_list_tasks.').describe('Meeting ID from hypertask_hub_list_tasks (meetings).');
const listArgs = z.strictObject({
  states: z.array(z.enum(['review', 'ready', 'doing', 'waiting', 'done', 'dismissed'])).min(1).max(6).optional()
    .describe('Only cards in these statuses (review is Triage, ready is Next). By default every status except done and dismissed.'),
  query: hyperBotsCoreLine(100).optional().describe('Only cards whose title contains this text.'),
  ...hyperBotsCorePage,
});
const briefArgs = z.strictObject({ meetingId });
const updateArgs = z.strictObject({
  taskId,
  action: z.enum(ACTIONS).describe('accept (Triage → Next), dismiss, set-state, snooze, not-today, pin, unpin, rename, set-quadrant.'),
  state: z.enum(['ready', 'doing', 'waiting', 'done']).optional().describe('With set-state: the new status.'),
  until: z.iso.datetime({ offset: true }).optional().describe('With snooze: when the card comes back, ISO 8601 with an offset.'),
  title: hyperBotsCoreLine(1024).optional().describe('With rename: the card’s new title in Task Hub (the source item keeps its own).'),
  quadrant: z.enum(QUADRANTS).optional().describe('With set-quadrant: the priority matrix quadrant.'),
}).superRefine((args, ctx) => {
  const needs = { 'set-state': 'state', snooze: 'until', rename: 'title', 'set-quadrant': 'quadrant' } as const;
  const wanted = needs[args.action as keyof typeof needs];
  for (const field of ['state', 'until', 'title', 'quadrant'] as const) {
    if (field === wanted && args[field] === undefined) ctx.addIssue({ code: 'custom', path: [field], message: `${args.action} needs ${field}.` });
    if (field !== wanted && args[field] !== undefined) ctx.addIssue({ code: 'custom', path: [field], message: `${field} is only used with ${Object.entries(needs).find(([, f]) => f === field)?.[0]}.` });
  }
});
const meetingArgs = z.strictObject({
  meetingId, action: z.enum(['mark-prepared', 'add-prep-task', 'block-before']),
  title: hyperBotsCoreLine(1024).optional().describe('With add-prep-task: the task title (default “Meeting preparation”).'),
}).refine(args => args.title === undefined || args.action === 'add-prep-task', 'title is only used with add-prep-task.');
const boardArgs = z.strictObject({ taskId });

/** `excerpts`: the owner lets Hyper-Bot read Task Hub excerpts, so a triage card's mail excerpt may reach the model. */
function taskOut(task: HyperHubTaskView, rank: number | undefined, excerpts: boolean) {
  return {
    id: task.id, title: clip(task.title, 300), state: task.state, ...(rank !== undefined && { rank }),
    ...(task.pinned && { pinned: true }), ...(task.snoozeUntil && { snoozedUntil: task.snoozeUntil.iso }),
    ...(task.due && { due: date(task.due) }), ...(task.planned && { planned: date(task.planned) }),
    ...(task.ownerPriority !== undefined && { priority: task.ownerPriority }),
    sources: task.sources.slice(0, 5).map(source => ({ kind: source.kind, label: clip(source.label, 120), ...(source.stale && { stale: true }) })),
    ...(task.people.length && { people: task.people.slice(0, 5).map(person => ({ name: clip(person.name, 80), role: person.role })) }),
    ...(task.meetingIds.length && { meetingIds: task.meetingIds.slice(0, 5) }),
    ...(task.mirror && { onBoard: task.mirror.exists, ...(!task.mirror.exists && { canAddToBoard: task.mirror.eligible }) }),
    ...(task.reviewSpan && excerpts && { triageExcerpt: clip(task.reviewSpan.excerpt, 200) }),
  };
}
const meetingOut = (item: HyperHubAgendaItem) => item.private ? null : {
  id: item.id, title: clip(item.title ?? 'Meeting', 200), start: item.interval.start.iso, end: item.interval.end.iso,
  ...(item.meeting && { readiness: item.meeting.readiness, briefViewed: item.meeting.viewed }),
};

type Brief = Extract<HyperMeetingBrief, { eligible: true }>;
/** A meeting brief for the model: bounded items with subjects and short excerpts (no message IDs or store paths). */
function briefOut(brief: Brief, excerpt: number) {
  const item = (entry: Brief['openActions'][number] | Brief['priorDecisions'][number]) => ({
    subject: clip(entry.subject, 200), ...(entry.excerpt && excerpt && { excerpt: clip(entry.excerpt, excerpt) }), at: entry.sourceTime.iso,
    ...(entry.stale && { stale: true }), ...('due' in entry && entry.due && { due: date(entry.due) }), ...('kind' in entry && { kind: entry.kind }),
  });
  const list = <T extends Brief['openActions'][number] | Brief['priorDecisions'][number]>(items: readonly T[]) => items.slice(0, 10).map(item);
  return {
    meeting: { title: clip(brief.meeting.subject, 200), start: brief.meeting.interval.start.iso, end: brief.meeting.interval.end.iso,
      ...(brief.meeting.organizer && { organizer: clip(brief.meeting.organizer.name, 80) }),
      attendees: brief.meeting.attendees.slice(0, 30).map(person => clip(person.name, 80)), ...(brief.meeting.joinUrl && { hasJoinLink: true }) },
    readiness: brief.readiness,
    openActions: list(brief.openActions), decisionsDue: list(brief.decisionsDue), relatedIssues: list(brief.relatedIssues), blockers: list(brief.blockers),
    openWithAttendees: list(brief.openWithAttendees), priorDecisions: list(brief.priorDecisions), linkedDocuments: list(brief.linkedDocuments),
    threads: brief.threads.slice(0, 5).map(thread => thread.messages.slice(0, 3).map(item)),
  };
}

export const hyperBotsCoreTaskHubTools: HyperBotsCoreFactory = (context: HyperBotsCoreContext) => {
  const readFingerprint = (workspaceId: string) => hyperBotsCoreFingerprint([context.userKey, workspaceId]);
  const reject = (code: HyperHubRejectCode | undefined): never => { throw new HyperBotsToolError('refused', REJECTIONS[code ?? 'unavailable']); };
  /** The Hub of the runtime's account, in the workspace this call runs in. */
  const hub = async (signal: AbortSignal): Promise<{ workspaceId: string; session: HyperBotsCoreTaskHubSession; snapshot: HyperHubSnapshot }> => {
    const workspaceId = await hyperBotsCoreEvents(context, signal).pin();
    const access = context.host?.taskHub;
    if (!access) throw new HyperBotsToolError('refused', 'Task Hub is not available.');
    const session = await access.open(context.userKey).catch(() => null);
    if (!session || session.accountId !== context.userKey) throw new HyperBotsToolError('refused', 'Task Hub is not open for this account. The owner opens Task Hub once to start it.');
    if (session.workspaceId !== workspaceId) throw new HyperBotsToolError('refused', 'Task Hub is working in another workspace. Start another request in the current workspace.');
    return { workspaceId, session, snapshot: session.service.snapshot() };
  };
  /**
   * The version a change carries: the one of the snapshot the approval was checked against (never the Hub's newer
   * revision, which the approval did not see), with the session checked again right before it is sent.
   */
  const version = async (session: HyperBotsCoreTaskHubSession, snapshot: HyperHubSnapshot) => {
    if (!await session.current()) reject('scope-changed');
    return { scopeGeneration: snapshot.scopeGeneration, expectedRevision: snapshot.revision };
  };
  /** Settings → Task Hub → Privacy: mail and brief excerpts are sent to the model only with the owner's consent for Hyper-Bot. */
  const excerptsAllowed = (session: HyperBotsCoreTaskHubSession) => { try { return !!session.service.setup.scope?.bots?.excerpts; } catch { return false; } };
  const findTask = (snapshot: HyperHubSnapshot, id: string) => {
    const task = snapshot.tasks.find(item => item.id === id);
    if (!task) throw new HyperBotsToolError('refused', 'No Task Hub card with that ID. Use an ID from hypertask_hub_list_tasks.');
    return task;
  };
  const findMeeting = (snapshot: HyperHubSnapshot, id: string) => {
    const meeting = snapshot.agenda?.find(item => item.id === id);
    if (!meeting || meeting.private || !meeting.isMeeting) throw new HyperBotsToolError('refused', 'No meeting with that ID in Task Hub. Use an ID from hypertask_hub_list_tasks (meetings).');
    return meeting;
  };

  // Each write has one scope: the card or meeting as it is now, its approval card and its fingerprint (bind and run).
  const updateScope = async (args: z.output<typeof updateArgs>, signal: AbortSignal) => {
    const found = await hub(signal);
    const task = findTask(found.snapshot, args.taskId);
    if (task.state === 'dismissed') throw new HyperBotsToolError('refused', 'That card was dismissed. The owner can restore it in Task Hub.');
    if (args.action === 'accept' && task.state !== 'review') throw new HyperBotsToolError('refused', 'Only Triage cards are accepted. Use set-state for other cards.');
    if (args.action === 'set-quadrant' && ['done', 'review'].includes(task.state)) throw new HyperBotsToolError('refused', 'Triage and Done cards have no priority quadrant.');
    if (args.until !== undefined) {
      const until = Date.parse(args.until);
      if (!(until > Date.now()) || until - Date.now() > YEAR) throw new HyperBotsToolError('refused', 'Snooze until a time in the next year.');
    }
    const change = {
      accept: 'Accept into Next', dismiss: 'Dismiss (hide it from Task Hub; undo there)', 'set-state': `Status ${STATE_LABEL[task.state]} → ${STATE_LABEL[args.state ?? 'ready']}`,
      snooze: `Snooze until ${at(args.until ?? '')}`, 'not-today': 'Snooze until the next working day', pin: 'Pin to top', unpin: 'Unpin',
      rename: `Rename to ${hyperBotsCoreIsolate(args.title ?? '')}`, 'set-quadrant': `Priority: ${QUADRANT_LABEL[args.quadrant ?? 'neither']}`,
    }[args.action];
    const fingerprint = hyperBotsCoreFingerprint([context.userKey, found.workspaceId, 'hub-task', task.id, task.title, task.state, task.pinned, task.snoozeUntil?.iso,
      args.action, args.state, args.until, args.title, args.quadrant]);
    const card = [row('Card', hyperBotsCoreIsolate(clip(task.title))), row('Change', change, args.action === 'dismiss' ? { tone: 'warning' } : undefined)];
    return { ...found, task, fingerprint, binding: { destination: 'Task Hub', fingerprint, card } };
  };
  const meetingScope = async (args: z.output<typeof meetingArgs>, signal: AbortSignal) => {
    const found = await hub(signal);
    const meeting = findMeeting(found.snapshot, args.meetingId);
    const fingerprint = hyperBotsCoreFingerprint([context.userKey, found.workspaceId, 'hub-meeting', meeting.id, meeting.title, meeting.interval.start.iso, args.action, args.title]);
    const card = [row('Meeting', `${hyperBotsCoreIsolate(clip(meeting.title ?? 'Meeting'))} · ${at(meeting.interval.start.iso)}`), row('Change', MEETING_ACTIONS[args.action]),
      ...(args.title ? [row('Task', hyperBotsCoreIsolate(args.title))] : [])];
    return { ...found, meeting, fingerprint, binding: { destination: 'Task Hub', fingerprint, card } };
  };
  const boardScope = async (args: z.output<typeof boardArgs>, signal: AbortSignal) => {
    const found = await hub(signal);
    const task = findTask(found.snapshot, args.taskId);
    if (task.mirror?.exists) throw new HyperBotsToolError('refused', 'That card is already on the Hyper-Kanban board.');
    if (!task.mirror?.eligible || ['review', 'dismissed'].includes(task.state)) throw new HyperBotsToolError('refused', 'That card cannot be added to Hyper-Kanban (accept it first, or it has no linkable source).');
    const document = found.session.document();
    // The Hub throws its rejection (HyperHubRejection.code) rather than returning it.
    const { preview } = await found.session.service.previewMirror({ ...await version(found.session, found.snapshot), taskId: task.id }, document)
      .catch((error: unknown) => reject((error as { code?: HyperHubRejectCode }).code));
    // The board by its stable ID: a replacement board with the same name is another destination (null: none yet).
    const boardId = found.session.service.mirrorBoard(preview.token);
    if (boardId === undefined) return reject('unavailable');
    const fingerprint = hyperBotsCoreFingerprint([context.userKey, found.workspaceId, 'hub-board', task.id, boardId, preview.title, preview.link, preview.destination, preview.audience]);
    const card = [row('Card', hyperBotsCoreIsolate(clip(preview.title))), row('Board', boardId ? hyperBotsCoreNamed(preview.destination, boardId) : `${hyperBotsCoreIsolate(preview.destination)} (created with this card)`),
      row('Visible to', hyperBotsCoreIsolate(preview.audience), { tone: 'warning' }), row('Link', clip(preview.link, 300), { long: true })];
    return { ...found, task, document, token: preview.token, destination: preview.destination, fingerprint, binding: { destination: `Hyper-Kanban board ${hyperBotsCoreIsolate(preview.destination)}`, fingerprint, card } };
  };
  const send = async (session: HyperBotsCoreTaskHubSession, event: HyperHubFeedbackEvent) => {
    const checked = HyperHubFeedbackSchema.safeParse(event);
    if (!checked.success) return reject('invalid');
    const result = await session.service.sendFeedback(checked.data);
    if (!result.ok) return reject(result.code);
    return result.ledgerEntryId;
  };

  return [
    ...hyperBotsCoreTaskHubSettingsTools(context, { hub, version, reject, readFingerprint }),
    hyperBotsCoreTool('hypertask_hub_list_tasks', listArgs,
      'Read Task Hub: cards (tasks gathered from Jira, Outlook, HyperTask projects and other sources) in rank order with status, due dates, sources and whether they are on Hyper-Kanban; each source’s sync status; and upcoming meetings (IDs for hypertask_hub_get_meeting_brief). Paged.',
      args => args.query ? `Find Task Hub cards matching ${hyperBotsCoreIsolate(args.query)}` : 'Read Task Hub cards',
      async (args, signal, approved) => {
        const { workspaceId, session, snapshot } = await hub(signal);
        hyperBotsCoreVerify(approved, readFingerprint(workspaceId));
        const excerpts = excerptsAllowed(session);
        const states = new Set<HyperHubState>(args.states ?? ['review', 'ready', 'doing', 'waiting']);
        const ranks = new Map(snapshot.ranking.map((entry, index) => [entry.taskId, index + 1]));
        const query = args.query && fold(args.query);
        const tasks = snapshot.tasks.filter(task => states.has(task.state) && (!query || fold(task.title).includes(query)))
          .sort((a, b) => (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity))
          .map(task => taskOut(task, ranks.get(task.id), excerpts));
        const counts: Partial<Record<HyperHubState, number>> = {};
        for (const task of snapshot.tasks) counts[task.state] = (counts[task.state] ?? 0) + 1;
        const first = (args.offset ?? 0) === 0;
        return {
          asOf: snapshot.asOf.iso, setupComplete: snapshot.settings.setupComplete, counts,
          ...(!excerpts && snapshot.tasks.some(task => task.reviewSpan) && { excerpts: 'left out: the owner has not let Hyper-Bot read Task Hub excerpts (Settings → Task Hub → Privacy)' }),
          ...(first && {
            sources: snapshot.sources.slice(0, 30).map(source => ({ kind: source.kind, label: clip(source.label, 120), status: source.status, lastSuccess: source.lastSuccess?.iso ?? null })),
            meetings: (snapshot.agenda ?? []).filter(item => item.isMeeting && Date.parse(item.interval.end.iso) > Date.now()).slice(0, 15).flatMap(item => meetingOut(item) ?? []),
          }),
          ...hyperBotsCoreSlice(tasks, args.offset, args.limit ?? 30, 14_000),
        };
      }, { bind: (_, signal) => hyperBotsCoreWorkspaceBinding(context, signal) }),
    hyperBotsCoreTool('hypertask_hub_get_meeting_brief', briefArgs,
      'Read Task Hub’s brief for an upcoming meeting: attendees, open actions, decisions due, related issues, blockers, prior decisions, linked documents and related mail threads (with excerpts only when the owner lets Hyper-Bot read them). Reading it does not mark the brief as viewed (only the owner opening it does).',
      () => 'Read a meeting brief',
      async (args, signal, approved) => {
        const { workspaceId, session, snapshot } = await hub(signal);
        hyperBotsCoreVerify(approved, readFingerprint(workspaceId));
        findMeeting(snapshot, args.meetingId);
        const result = await session.service.getBrief({ ...await version(session, snapshot), meetingId: args.meetingId }, { markViewed: false });
        if (!result.ok) return reject(result.code);
        if (!result.brief.eligible) return { meetingId: args.meetingId, eligible: false, note: 'Task Hub has no brief for this meeting.' };
        // Excerpts only with the owner's consent for Hyper-Bot; without it subjects, dates and people stay.
        const allowed = excerptsAllowed(session);
        // Keep the result well under the stored-result cap: shorter excerpts first, then none.
        for (const excerpt of allowed ? [300, 120, 0] : [0]) {
          const out = { meetingId: args.meetingId, eligible: true, ...briefOut(result.brief, excerpt),
            ...(!allowed && { excerpts: 'left out: the owner has not let Hyper-Bot read Task Hub excerpts (Settings → Task Hub → Privacy)' }) };
          if (JSON.stringify(out).length < 16_000 || excerpt === 0) return out;
        }
      }, { bind: (_, signal) => hyperBotsCoreWorkspaceBinding(context, signal) }),
    hyperBotsCoreTool('hypertask_hub_update_task', updateArgs,
      'Change a Task Hub card as its menu does: accept a Triage card, dismiss it, set its status (ready = Next, doing, waiting, done), snooze it until a time or until the start of the next working day of the owner’s Task Hub week (not-today), pin or unpin it, rename it in Task Hub, or set its priority quadrant. The change can be undone in Task Hub.',
      args => ({
        accept: 'Accept a Task Hub card into Next', dismiss: 'Dismiss a Task Hub card', 'set-state': `Move a Task Hub card to ${STATE_LABEL[args.state ?? 'ready']}`,
        snooze: 'Snooze a Task Hub card', 'not-today': 'Snooze a Task Hub card until the next working day', pin: 'Pin a Task Hub card', unpin: 'Unpin a Task Hub card',
        rename: `Rename a Task Hub card to ${hyperBotsCoreIsolate(args.title ?? '')}`, 'set-quadrant': 'Set a Task Hub card’s priority',
      }[args.action]),
      async (args, signal, approved) => {
        const { session, snapshot, task, fingerprint } = await updateScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        const v = await version(session, snapshot);
        const target = { ...v, targetId: task.id };
        const event: HyperHubFeedbackEvent = args.action === 'set-state' ? { ...target, type: 'set-state', state: args.state! }
          : args.action === 'snooze' ? { ...target, type: 'snooze', until: { kind: 'instant', iso: new Date(args.until!).toISOString() } }
          : args.action === 'rename' ? { ...target, type: 'edit', title: args.title! }
          : args.action === 'set-quadrant' ? { ...v, type: 'set-matrix-quadrant', taskId: task.id, quadrant: args.quadrant! }
          : { ...target, type: args.action };
        const ledgerEntryId = await send(session, event);
        const after = session.service.snapshot().tasks.find(item => item.id === task.id);
        return { taskId: task.id, action: args.action, ...(after && { state: after.state, title: clip(after.title, 300), pinned: after.pinned }), undoId: ledgerEntryId };
      }, { bind: async (args, signal) => (await updateScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_hub_meeting_prep', meetingArgs,
      'Prepare for a meeting in Task Hub: mark it prepared, add a preparation task, or block the 15 minutes before it for preparation.',
      args => `${MEETING_ACTIONS[args.action]} for a meeting`,
      async (args, signal, approved) => {
        const { session, snapshot, meeting, fingerprint } = await meetingScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        const v = await version(session, snapshot);
        const event: HyperHubFeedbackEvent = args.action === 'add-prep-task' ? { ...v, meetingId: meeting.id, type: 'add-prep-task', ...(args.title && { title: args.title }) }
          : { ...v, meetingId: meeting.id, type: args.action };
        return { meetingId: meeting.id, action: args.action, undoId: await send(session, event) };
      }, { bind: async (args, signal) => (await meetingScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_hub_add_to_board', boardArgs,
      'Add a Task Hub card to the workspace’s Hyper-Kanban board, as “Add to Hyper-Kanban” does: a new board row with the card’s title and a link to its source, visible to the board’s members.',
      () => 'Add a Task Hub card to Hyper-Kanban',
      async (args, signal, approved) => {
        const { session, task, document, token, destination, fingerprint } = await boardScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        await session.service.applyMirror(token, document).catch((error: unknown) => reject((error as { code?: HyperHubRejectCode }).code));
        return { taskId: task.id, addedTo: destination };
      }, { bind: async (args, signal) => (await boardScope(args, signal)).binding }),
  ];
};
