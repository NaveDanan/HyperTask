import { z } from 'zod';
import type { HyperBotsCardRow } from '@shared/HyperBots';
import {
  HYPER_HUB_WEIGHT_PRESETS, HyperHubSetupScopeSchema, type HyperHubRejectCode, type HyperHubSetupOptions, type HyperHubSetupScope,
  type HyperHubSignal, type HyperHubSnapshot, type HyperHubWeights,
} from '@shared/HyperTaskHub';
import { hyperIsGeneralCalendar, hyperTaskViewKind } from '@shared/HyperTaskView';
import { DatabasePBSchema, DatabaseViewIdPBSchema } from '@shared/protobuf/hyper-database2/database_entities_pb';
import { RepeatedViewPBSchema, ViewLayoutPB, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import {
  hyperBotsCoreEvents, hyperBotsCoreFingerprint, hyperBotsCoreIsolate, hyperBotsCoreLine, hyperBotsCoreTool, hyperBotsCoreVerify,
  hyperBotsCoreVisible, hyperBotsCoreWorkspaceBinding, type HyperBotsCoreContext,
} from './HyperBotsCoreKit';
import type { HyperBotsCoreTaskHubSession } from './HyperBotsCoreHost';
import { HyperBotsToolError, type HyperBotsTool } from './HyperBotsRuntime';
import { hyperBotsDefaultWorkWeek } from './HyperBotsWorkWeek';
import { hyperHubMailConsent } from './hyper-task-hub/HyperHubOutlookSource';

// Settings → Task Hub for Hyper-Bot (part of the core domain "Task Hub", src/main/HyperBotsCoreTaskHub.ts): read every
// section of the page, and change it as the page does. The sources, the owner's names and the working week go through
// the page's own Save (session.applySetup: the same checks, then the Hub restarts on the new setup and reads changed
// sources again); the ranking weights through the ranking editor's save, with its preview on the card; and the consents
// (mail suggestions, status changes in Jira and Newsletter, AI summaries of meeting briefs, Hyper-Bot reading excerpts) through the same Save as a
// separate tool, so an owner can allow one without the other. Each card shows exactly what changes, and its fingerprint
// covers the setup as it was read: a setup changed meanwhile asks again. The tools never write to Jira, Newsletter or
// Outlook themselves.

type Hub = { workspaceId: string; session: HyperBotsCoreTaskHubSession; snapshot: HyperHubSnapshot };
type Version = { scopeGeneration: number; expectedRevision: number };
type Scope = HyperHubSetupScope;
/** What the domain file shares with these tools (its session, version and rejection handling). */
export interface HyperBotsCoreTaskHubShared {
  hub(signal: AbortSignal): Promise<Hub>;
  version(session: HyperBotsCoreTaskHubSession, snapshot: HyperHubSnapshot): Promise<Version>;
  reject(code: HyperHubRejectCode | undefined): never;
  readFingerprint(workspaceId: string): string;
}

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
const DAY_LABEL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
const SIGNALS = [
  { signal: 'slack', key: 'deadlineSlack', label: 'Deadline slack' },
  { signal: 'importance', key: 'importance', label: 'Importance' },
  { signal: 'unblocking', key: 'unblockingOthers', label: 'Unblocking others' },
  { signal: 'age', key: 'age', label: 'Age' },
] as const satisfies readonly { signal: HyperHubSignal; key: string; label: string }[];
const PRESETS = { balanced: 'balanced', 'deadline-first': 'deadlines', 'unblock-others': 'unblock' } as const;
const PRESET_LABEL = { balanced: 'Balanced', deadlines: 'Deadline first', unblock: 'Unblock others' } as const;
const MAX_VIEWS = 60;

function refuse(message: string): never { throw new HyperBotsToolError('refused', message); }
const clip = (text: string, max = 120) => text.length > max ? text.slice(0, max) + '…' : text;
const row = (label: string, value: string, extra?: Partial<HyperBotsCardRow>): HyperBotsCardRow => ({ label, value, ...extra });
const days = (workdays: readonly number[]) => [...workdays].sort((a, b) => a - b).map(day => DAY_LABEL[day]!).join(', ') || 'none';
const windows = (items: readonly { start: string; end: string }[]) => items.map(item => `${item.start}–${item.end}`).join(', ') || 'none';
const total = (weights: HyperHubWeights) => SIGNALS.reduce((sum, { signal }) => sum + weights[signal], 0);
const share = (weights: HyperHubWeights, signal: HyperHubSignal) => { const sum = total(weights); return sum > 0 ? Math.round(100 * weights[signal] / sum) : 0; };
const presetOf = (weights: HyperHubWeights) => HYPER_HUB_WEIGHT_PRESETS.find(preset => SIGNALS.every(({ signal }) => preset.weights[signal] === weights[signal]))?.id ?? null;
const sameSet = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every(item => b.includes(item));
/** Key order does not matter, and consent times are set when a change is saved (an approval covers what changes, not when). */
const stable = (value: unknown): unknown => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().filter(key => key !== 'confirmedAt').map(key => [key, stable((value as Record<string, unknown>)[key])])) : value;
const comparable = (scope: Partial<Scope> | null) => JSON.stringify(stable(scope)) ?? 'null';
/** The parts of a setup that decide what Task Hub reads. */
const sourcesOf = (scope: Scope) => comparable({ jiraProjects: scope.jiraProjects, nativeViews: scope.nativeViews, nativeCalendars: scope.nativeCalendars ?? [],
  outlookCalendar: !!scope.outlookCalendar, newsletterProjects: scope.newsletterProjects ?? [] });
const mailOf = (scope: Scope) => hyperHubMailConsent(scope) ? scope.mail ?? null : null;
const mailLabel = (mail: Scope['mail'] | null) => !mail ? 'Off'
  : `On: ${mail.folders.map(folder => folder === 'inbox' ? 'Inbox (requests to you)' : 'Sent (your promises)').join(' and ')}; excerpts kept ${mail.retentionDays ?? 30} days${mail.importFlags ? '; flagged messages become tasks' : ''}`;
const anySource = (scope: Scope) => scope.jiraProjects.length > 0 || scope.nativeViews.length > 0 || (scope.newsletterProjects ?? []).length > 0 || !!mailOf(scope);
/** A schema issue as one sentence for the model. */
const issue = (error: z.ZodError) => error.issues.slice(0, 3).map(item => `${item.path.join('.') || 'setup'}: ${item.message}`).join('; ');

const viewId = z.string().min(1).max(128).regex(/^[\w-]+$/, 'Use a viewId from hypertask_hub_get_settings.');
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Use 24-hour HH:MM.');
const window = z.strictObject({ start: time, end: time }).refine(value => value.start < value.end, 'start must be before end.');
const settingsArgs = z.strictObject({
  jiraProjects: z.array(z.string().trim().regex(/^[A-Za-z][A-Za-z0-9_]{0,49}$/, 'Use a Jira project key such as ENG.')).max(50).optional()
    .describe('Sources: the full list of Jira project keys Task Hub reads (replaces the list; [] for none).'),
  boards: z.array(viewId).max(100).optional()
    .describe('Sources: the full list of HyperTask boards and Gantt charts Task Hub reads, by viewId from hypertask_hub_get_settings (replaces the list).'),
  calendars: z.array(viewId).max(100).optional()
    .describe('Sources: the full list of HyperTask calendars Task Hub uses for free time, by viewId (replaces the list).'),
  outlookCalendar: z.boolean().optional().describe('Sources: whether Task Hub uses the Outlook calendar for free time (private meetings count only as busy).'),
  newsletterProjects: z.array(z.strictObject({ projectId: z.string().regex(/^[\w-]{1,128}$/), resourceId: z.string().min(1).max(128) })).max(100).optional()
    .describe('Sources: the full list of Newsletter Gantt projects Task Hub reads, each with the resource that is the owner (IDs from hypertask_hub_get_settings).'),
  names: z.array(hyperBotsCoreLine(256)).max(100).optional()
    .describe('You: the full list of names the owner goes by, English and Hebrew spellings (replaces the list). Task Hub uses them to recognize work assigned to the owner.'),
  workdays: z.array(z.enum(DAYS)).min(1).max(7).optional().describe('Working week: the working days.'),
  hours: window.optional().describe('Working week: the working hours, 24-hour HH:MM.'),
  breaks: z.array(window).max(24).optional().describe('Working week: the full list of daily breaks (replaces the list; [] for none).'),
  daysOff: z.array(z.iso.date()).max(366).optional().describe('Working week: the full list of days off as YYYY-MM-DD (replaces the list; keep the ones that stay).'),
  zone: z.string().min(1).max(128).optional().describe('Working week: the IANA time zone, e.g. Asia/Jerusalem.'),
}).refine(args => Object.values(args).some(value => value !== undefined), 'Give at least one setting to change.');
const weight = z.int().min(0).max(100);
const rankingArgs = z.strictObject({
  preset: z.enum(['balanced', 'deadline-first', 'unblock-others']).optional().describe('One of the page’s presets.'),
  weights: z.strictObject({ deadlineSlack: weight.optional(), importance: weight.optional(), unblockingOthers: weight.optional(), age: weight.optional() }).optional()
    .describe('Weights 0–100 to change; the others keep theirs. Each signal counts in proportion to the total (the page shows the share in %).'),
}).refine(args => (args.preset === undefined) !== (args.weights === undefined), 'Give either preset or weights.')
  .refine(args => !args.weights || Object.values(args.weights).some(value => value !== undefined), 'Give at least one weight.');
const permissionArgs = z.strictObject({
  mailSuggestions: z.strictObject({
    on: z.boolean(),
    folders: z.array(z.enum(['inbox', 'sent'])).min(1).max(2).optional().describe('inbox: requests to the owner; sent: the owner’s promises.'),
    keepExcerptsDays: z.union([z.literal(7), z.literal(14), z.literal(30)]).optional(),
    importFlagged: z.boolean().optional().describe('Also turn flagged messages into tasks.'),
  }).optional().describe('Sources → Suggestions from mail: Task Hub suggests tasks from the owner’s mail (each waits in Triage).'),
  statusChangesInJira: z.boolean().optional().describe('Changes to your sources: let Task Hub change Jira issue statuses (each change still asks the owner in a system dialog).'),
  statusChangesInNewsletter: z.boolean().optional().describe('Changes to your sources: let Task Hub change Newsletter Gantt task statuses (each change still asks the owner).'),
  aiSummaries: z.boolean().optional().describe('Privacy: allow AI summaries of meeting briefs (the owner picks the excerpts each time).'),
  botExcerpts: z.boolean().optional().describe('Privacy: let Hyper-Bot read short mail and brief excerpts in Task Hub tool results (sent to the bot’s AI model).'),
}).refine(args => Object.values(args).some(value => value !== undefined), 'Give at least one permission to change.');

export function hyperBotsCoreTaskHubSettingsTools(context: HyperBotsCoreContext, shared: HyperBotsCoreTaskHubShared): HyperBotsTool[] {
  const { hub, version, reject, readFingerprint } = shared;
  const options = (session: HyperBotsCoreTaskHubSession): Promise<HyperHubSetupOptions | null> => {
    try { return session.service.getSetupOptions().catch(() => null); } catch { return Promise.resolve(null); }
  };
  /** The workspace's boards and Gantt charts, and its calendars, as the setup form lists them. */
  const views = async (workspaceId: string, signal: AbortSignal) => {
    const core = hyperBotsCoreEvents(context, signal);
    if (await core.pin() !== workspaceId) reject('scope-changed');
    const { items } = await core.read('GetAllViews', RepeatedViewPBSchema);
    return { core, boards: items.filter(view => hyperTaskViewKind(view)), calendars: items.filter(view => view.layout === ViewLayoutPB.Calendar) };
  };
  const named = (list: readonly ViewPB[], id: string) => hyperBotsCoreIsolate(clip(list.find(view => view.id === id)?.name || 'Untitled'));
  const failed = (error: unknown): never => {
    if (error instanceof HyperBotsToolError) throw error;
    return reject((error as { code?: HyperHubRejectCode }).code);
  };

  /** Every section of Settings → Task Hub, with what can be chosen (boards, calendars, Newsletter resources). */
  const settingsOut = (scope: Scope | null, snapshot: HyperHubSnapshot, available: HyperHubSetupOptions | null, boards: ViewPB[], calendars: ViewPB[], weights: HyperHubWeights) => {
    const week = scope ?? hyperBotsDefaultWorkWeek();
    // Not set up: what the setup form preselects (the workspace's Hyper-Kanban and Hyper-Event).
    const pickedBoards = new Set(scope ? scope.nativeViews.map(view => view.viewId) : boards.filter(view => hyperTaskViewKind(view) === 'general').map(view => view.id));
    const pickedCalendars = new Set(scope ? (scope.nativeCalendars ?? []).map(view => view.viewId) : calendars.filter(hyperIsGeneralCalendar).map(view => view.id));
    const list = (items: ViewPB[], picked: Set<string>) => [...items].sort((a, b) => Number(picked.has(b.id)) - Number(picked.has(a.id))).slice(0, MAX_VIEWS)
      .map(view => ({ viewId: view.id, name: clip(hyperBotsCoreVisible(view.name || 'Untitled')), ...(hyperTaskViewKind(view) && { kind: hyperTaskViewKind(view) }), selected: picked.has(view.id) }));
    const mail = scope && mailOf(scope);
    const writeBack = snapshot.settings.writeBack;
    const owners = new Set((scope?.newsletterProjects ?? []).map(item => item.projectId));
    return {
      setUp: !!scope,
      ...(!scope && { note: 'Task Hub is not set up yet: these are the choices its setup proposes. hypertask_hub_update_settings sets it up.' }),
      sources: {
        jira: { connected: available?.jira.configured ?? null, projects: scope?.jiraProjects.map(project => project.projectId) ?? [],
          ...(!scope && available?.jira.defaultProjectKey && { suggestedProject: available.jira.defaultProjectKey }) },
        boards: list(boards, pickedBoards), ...(boards.length > MAX_VIEWS && { moreBoards: boards.length - MAX_VIEWS }),
        calendars: list(calendars, pickedCalendars), ...(calendars.length > MAX_VIEWS && { moreCalendars: calendars.length - MAX_VIEWS }),
        outlookCalendar: { on: scope ? !!scope.outlookCalendar : !!available?.outlook.available, available: available?.outlook.available ?? null },
        newsletter: { connected: available?.newsletter.configured ?? null, projects: [...(available?.newsletter.projects ?? [])]
          .sort((a, b) => Number(!!owners.has(b.id)) - Number(!!owners.has(a.id))).filter((project, index) => index < 30 || owners.has(project.id)).map(project => ({
          projectId: project.id, name: clip(project.name), resources: project.resources.slice(0, 40).map(resource => ({ resourceId: resource.id, name: clip(resource.name, 80) })),
          owner: scope?.newsletterProjects?.find(item => item.projectId === project.id)?.resourceId ?? null })) },
        mail: { on: !!mail, available: available?.mailbox?.available ?? null,
          ...(mail && { folders: mail.folders, keepExcerptsDays: mail.retentionDays ?? 30, importFlagged: !!mail.importFlags }),
          importFlaggedAvailable: available?.mailbox?.flagsVerified ?? null },
      },
      you: { names: scope?.aliases ?? [] },
      workingWeek: { zone: week.zone, workdays: [...week.workdays].sort((a, b) => a - b).map(day => DAYS[day]), hours: week.hours, breaks: week.breaks ?? [], daysOff: week.daysOff ?? [] },
      changesToSources: {
        jira: { allowed: !!scope?.writeBack?.jira, available: writeBack?.jira.available ?? false },
        newsletter: { allowed: !!scope?.writeBack?.newsletter, available: writeBack?.newsletter.available ?? false },
        outlook: 'read-only: Task Hub never changes mail or meetings',
      },
      ranking: { preset: presetOf(weights), ...Object.fromEntries(SIGNALS.map(({ signal, key }) => [key, { weight: weights[signal], share: share(weights, signal) }])) },
      privacy: { aiSummariesOfMeetingBriefs: !!scope?.ai?.summaries, hyperBotReadsExcerpts: !!scope?.bots?.excerpts },
    };
  };

  // Sources, You and Working week: the setup as the page's Save would build it, and the card that shows what changes.
  const settingsScope = async (args: z.output<typeof settingsArgs>, signal: AbortSignal) => {
    const found = await hub(signal);
    const current = found.session.service.setup.scope;
    const available = await options(found.session);
    const { core, boards, calendars } = await views(found.workspaceId, signal);
    const week = hyperBotsDefaultWorkWeek();
    const base: Scope = current ?? {
      jiraProjects: [], nativeViews: [], nativeCalendars: [], outlookCalendar: !!available?.outlook.available, newsletterProjects: [], mail: null, ai: null,
      writeBack: { jira: false, newsletter: false }, aliases: [], zone: week.zone, workdays: [...week.workdays], hours: { ...week.hours }, breaks: [], daysOff: [],
    };
    for (const id of args.boards ?? []) if (!boards.some(view => view.id === id)) refuse(`No HyperTask board or Gantt chart has view ID ${hyperBotsCoreVisible(id)}. Use a viewId from hypertask_hub_get_settings.`);
    for (const id of args.calendars ?? []) if (!calendars.some(view => view.id === id)) refuse(`No HyperTask calendar has view ID ${hyperBotsCoreVisible(id)}. Use a viewId from hypertask_hub_get_settings.`);
    if (args.jiraProjects?.length && !available?.jira.configured) refuse('Jira is not connected. The owner connects it in Settings → Connections first.');
    if (args.outlookCalendar && !base.outlookCalendar && !available?.outlook.available) refuse('Classic Outlook is not available on this computer now, so Task Hub cannot use its calendar.');
    const newsletter = args.newsletterProjects && [...new Map(args.newsletterProjects.map(item => [item.projectId, item])).values()];
    if (newsletter?.length) {
      if (!available?.newsletter.configured || !available.newsletter.gantt) refuse('Newsletter Gantt projects are not connected. The owner connects Newsletter in Settings → Connections first.');
      for (const item of newsletter) if (!available!.newsletter.projects.find(project => project.id === item.projectId)?.resources.some(resource => resource.id === item.resourceId))
        refuse('Use a Newsletter projectId and one of its resourceIds from hypertask_hub_get_settings.');
    }
    // First setup: the setup form preselects the workspace's Hyper-Kanban and Hyper-Event.
    const boardIds = [...new Set(args.boards ?? (current ? current.nativeViews.map(view => view.viewId) : boards.filter(view => hyperTaskViewKind(view) === 'general').map(view => view.id)))];
    const calendarIds = [...new Set(args.calendars ?? (current ? (current.nativeCalendars ?? []).map(view => view.viewId) : calendars.filter(hyperIsGeneralCalendar).map(view => view.id)))];
    // A view already in the setup keeps its database; a new one is resolved as the form does.
    const resolve = (kept: readonly { databaseId: string; viewId: string }[], ids: string[]) => Promise.all(ids.map(async id =>
      kept.find(view => view.viewId === id) ?? { databaseId: (await core.read('GetDatabase', DatabasePBSchema, DatabaseViewIdPBSchema, { value: id })).id, viewId: id }));
    const [nativeViews, nativeCalendars] = await Promise.all([resolve(base.nativeViews, boardIds), resolve(base.nativeCalendars ?? [], calendarIds)])
      .catch((error: unknown) => error instanceof HyperBotsToolError ? failed(error) : refuse('A selected board or calendar could not be read. Read the settings again.'));
    if (await core.pin() !== found.workspaceId) reject('scope-changed');
    const next: Scope = {
      ...base,
      jiraProjects: args.jiraProjects ? [...new Set(args.jiraProjects.map(key => key.toUpperCase()))].map(projectId => ({ connectionId: 'jira', projectId })) : base.jiraProjects,
      nativeViews, nativeCalendars,
      outlookCalendar: args.outlookCalendar ?? !!base.outlookCalendar,
      newsletterProjects: newsletter ? newsletter.map(item => ({ connectionId: 'newsletter', ...item })) : base.newsletterProjects ?? [],
      aliases: args.names ? [...new Set(args.names)] : base.aliases,
      zone: args.zone ?? base.zone,
      workdays: args.workdays ? [...new Set(args.workdays.map(day => DAYS.indexOf(day)))].sort((a, b) => a - b) : base.workdays,
      hours: args.hours ?? base.hours,
      breaks: args.breaks ?? base.breaks ?? [],
      daysOff: args.daysOff ? [...new Set(args.daysOff)].sort() : base.daysOff ?? [],
    };
    const checked = HyperHubSetupScopeSchema.safeParse(next);
    if (!checked.success) refuse(`Task Hub would not accept that: ${issue(checked.error)}.`);
    if (!anySource(next)) refuse('Task Hub needs at least one source: a Jira project, a HyperTask board, a Newsletter project or suggestions from mail.');
    if (current && comparable(current) === comparable(next)) refuse('Those already are the owner’s Task Hub settings.');

    const rows: HyperBotsCardRow[] = current ? [] : [row('Task Hub', 'Not set up yet: this sets it up with the settings below', { tone: 'warning' })];
    const before = current ?? { ...base, jiraProjects: [], nativeViews: [], nativeCalendars: [], outlookCalendar: false, newsletterProjects: [], aliases: [] };
    const change = (label: string, from: string, to: string) => { if (from !== to || !current) rows.push(row(label, current ? `${from} → ${to}` : to)); };
    const delta = (label: string, from: readonly string[], to: readonly string[], name: (id: string) => string) => {
      const added = to.filter(id => !from.includes(id)), removed = from.filter(id => !to.includes(id));
      if (added.length || removed.length) rows.push(row(label, [...added.map(id => '+ ' + name(id)), ...removed.map(id => '− ' + name(id))].join(', '), { long: true }));
    };
    const projectName = (id: string) => hyperBotsCoreIsolate(clip(available?.newsletter.projects.find(project => project.id === id)?.name ?? id));
    const resourceName = (item: { projectId: string; resourceId: string }) => hyperBotsCoreIsolate(clip(available?.newsletter.projects.find(project => project.id === item.projectId)
      ?.resources.find(resource => resource.id === item.resourceId)?.name ?? item.resourceId, 80));
    change('Jira projects', before.jiraProjects.map(project => project.projectId).join(', ') || 'none', next.jiraProjects.map(project => project.projectId).join(', ') || 'none');
    delta('HyperTask boards', before.nativeViews.map(view => view.viewId), next.nativeViews.map(view => view.viewId), id => named(boards, id));
    delta('Calendars', (before.nativeCalendars ?? []).map(view => view.viewId), (next.nativeCalendars ?? []).map(view => view.viewId), id => named(calendars, id));
    change('Outlook calendar', before.outlookCalendar ? 'used' : 'not used', next.outlookCalendar ? 'used' : 'not used');
    const owner = (items: Scope['newsletterProjects']) => (items ?? []).map(item => `${item.projectId}\u0000${item.resourceId}`);
    delta('Newsletter projects', owner(before.newsletterProjects), owner(next.newsletterProjects), key => {
      const [projectId, resourceId] = key.split('\u0000') as [string, string];
      return `${projectName(projectId)} (as ${resourceName({ projectId, resourceId })})`;
    });
    delta('Names you go by', before.aliases, next.aliases, name => hyperBotsCoreIsolate(name));
    change('Working days', days(before.workdays), days(next.workdays));
    change('Working hours', `${before.hours.start}–${before.hours.end}`, `${next.hours.start}–${next.hours.end}`);
    change('Breaks', windows(before.breaks ?? []), windows(next.breaks ?? []));
    delta('Days off', before.daysOff ?? [], next.daysOff ?? [], date => date);
    change('Time zone', before.zone, next.zone);
    if (sourcesOf(before) !== sourcesOf(next)) rows.push(row('Then', 'Task Hub reads the changed sources again'));
    const fingerprint = hyperBotsCoreFingerprint([context.userKey, found.workspaceId, 'hub-settings', comparable(current), comparable(next)]);
    return { ...found, current, next, fingerprint, boards, calendars, available, binding: { destination: 'Settings → Task Hub', fingerprint, card: rows } };
  };

  // Ranking: the weights as the ranking editor saves them, with its preview on the card.
  const rankingScope = async (args: z.output<typeof rankingArgs>, signal: AbortSignal) => {
    const found = await hub(signal);
    const before = found.session.service.weights;
    const after: HyperHubWeights = args.preset ? { ...HYPER_HUB_WEIGHT_PRESETS.find(preset => preset.id === PRESETS[args.preset!])!.weights } : { ...before };
    for (const { signal, key } of SIGNALS) {
      const value = args.weights?.[key];
      if (value !== undefined) after[signal] = value;
    }
    if (total(after) <= 0) refuse('At least one ranking weight must be above 0.');
    if (SIGNALS.every(({ signal }) => before[signal] === after[signal])) refuse('Those already are the ranking weights.');
    const rows: HyperBotsCardRow[] = [];
    const preset = presetOf(after);
    if (preset) rows.push(row('Preset', PRESET_LABEL[preset]));
    for (const { signal, label } of SIGNALS) {
      if (before[signal] !== after[signal]) rows.push(row(label, `${before[signal]} → ${after[signal]} (${share(before, signal)}% → ${share(after, signal)}%)`));
    }
    try {
      const preview = found.session.service.previewWeights({ ...await version(found.session, found.snapshot), seq: 1, draft: after });
      if (preview.ok) {
        const titles = new Map(found.snapshot.tasks.map(task => [task.id, task.title]));
        rows.push(row('Effect', preview.diff.movedCount === 0 ? 'No task changes place' : `${preview.diff.movedCount} ${preview.diff.movedCount === 1 ? 'task changes' : 'tasks change'} place`));
        const top = preview.diff.topTen.slice(0, 3).map(item => `${item.newPosition}. ${hyperBotsCoreIsolate(clip(titles.get(item.taskId) ?? 'Task', 80))}`);
        if (top.length) rows.push(row('New top 3', top.join(', '), { long: true }));
      }
    } catch { /* the preview is only shown when the Hub can rank now */ }
    const fingerprint = hyperBotsCoreFingerprint([context.userKey, found.workspaceId, 'hub-ranking', before, after]);
    return { ...found, before, after, fingerprint, binding: { destination: 'Settings → Task Hub → Ranking', fingerprint, card: rows } };
  };

  // Consents: mail suggestions, status changes in Jira and Newsletter, AI summaries of meeting briefs.
  const permissionScope = async (args: z.output<typeof permissionArgs>, signal: AbortSignal) => {
    const found = await hub(signal);
    const current = found.session.service.setup.scope;
    if (!current) refuse('Task Hub is not set up yet. Set up its sources first (hypertask_hub_update_settings).');
    const available = await options(found.session);
    const now = { kind: 'instant' as const, iso: new Date().toISOString() };
    const next: Scope = { ...current!, writeBack: { jira: !!current!.writeBack?.jira, newsletter: !!current!.writeBack?.newsletter } };
    const rows: HyperBotsCardRow[] = [];
    if (args.mailSuggestions) {
      const was = mailOf(current!), wanted = args.mailSuggestions;
      if (!wanted.on) next.mail = null;
      else {
        if (!available?.mailbox?.available) refuse('Classic Outlook mail is not available on this computer now.');
        if (wanted.importFlagged && !available!.mailbox!.flagsVerified) refuse('Turning flagged messages into tasks is not available yet.');
        const folders = wanted.folders ? [...new Set(wanted.folders)] : was?.folders ?? ['inbox', 'sent'];
        const retentionDays = wanted.keepExcerptsDays ?? was?.retentionDays ?? 30;
        const importFlags = (wanted.importFlagged ?? !!was?.importFlags) && available!.mailbox!.flagsVerified;
        const same = was && sameSet(was.folders, folders) && (was.retentionDays ?? 30) === retentionDays && !!was.importFlags === importFlags;
        // Every confirmation is a new consent (spec D4.5): the approval on this card is the owner's confirmation. The same
        // choices again confirm them anew (e.g. for another Outlook mailbox, which needs a fresh confirmation).
        next.mail = { enabled: true, folders, retentionDays, importFlags, confirmedAt: now };
        if (same) rows.push(row('Suggestions from mail', `Confirm again: ${mailLabel(next.mail)}`, { long: true }));
      }
      if (comparable({ mail: was }) !== comparable({ mail: next.mail })) {
        const widens = !!next.mail && (!was || next.mail.folders.some(folder => !was.folders.includes(folder)) || (next.mail.retentionDays ?? 30) > (was.retentionDays ?? 30) || (!!next.mail.importFlags && !was.importFlags));
        rows.push(row('Suggestions from mail', `${mailLabel(was)} → ${mailLabel(next.mail)}`, widens ? { tone: 'warning', long: true } : { long: true }));
        if (next.mail && !was) rows.push(row('Mail privacy', 'Task Hub reads the newest text of each message on this computer, skips protected and confidential mail, keeps short excerpts encrypted and sends nothing anywhere. Every suggestion waits in Triage.', { long: true }));
      }
    }
    for (const [source, value, label] of [['jira', args.statusChangesInJira, 'Status changes in Jira'], ['newsletter', args.statusChangesInNewsletter, 'Status changes in Newsletter']] as const) {
      if (value === undefined || value === next.writeBack![source]) continue;
      if (value && !found.snapshot.settings.writeBack?.[source].available)
        refuse(`Task Hub cannot change ${source === 'jira' ? 'Jira' : 'Newsletter'} statuses now. The owner connects ${source === 'jira' ? 'Jira' : 'Newsletter'} in Settings → Connections first.`);
      next.writeBack = { ...next.writeBack!, [source]: value };
      rows.push(row(label, value ? 'Off → Allowed (each change still shows a preview and asks the owner in a system dialog)' : 'Allowed → Off', value ? { tone: 'warning', long: true } : undefined));
    }
    if (args.aiSummaries !== undefined && args.aiSummaries !== !!current!.ai?.summaries) {
      next.ai = args.aiSummaries ? { summaries: true, confirmedAt: now } : null;
      rows.push(row('AI summaries of meeting briefs', args.aiSummaries ? 'Off → Allowed (each summary still asks which excerpts to send to the AI endpoint; Hyper-Bot’s access to excerpts is a separate setting)' : 'Allowed → Off',
        args.aiSummaries ? { tone: 'warning', long: true } : undefined));
    }
    if (args.botExcerpts !== undefined && args.botExcerpts !== !!current!.bots?.excerpts) {
      next.bots = args.botExcerpts ? { excerpts: true, confirmedAt: now } : null;
      rows.push(row('Hyper-Bot reads excerpts', args.botExcerpts ? 'Off → Allowed: Task Hub tools give every bot short mail and brief excerpts, sent to the bot’s AI model' : 'Allowed → Off',
        args.botExcerpts ? { tone: 'warning', long: true } : undefined));
    }
    if (!rows.length) refuse('Those already are Task Hub’s permissions.');
    if (!anySource(next)) refuse('Mail suggestions are Task Hub’s only source, so they cannot be turned off. Add another source first.');
    const fingerprint = hyperBotsCoreFingerprint([context.userKey, found.workspaceId, 'hub-permissions', comparable(current), comparable(next)]);
    return { ...found, current: current!, next, fingerprint, binding: { destination: 'Settings → Task Hub', fingerprint, card: rows } };
  };

  /**
   * The version a change is saved with, read right before saving: Task Hub's sources refresh in the background and each
   * refresh moves its revision, so the version read when the call started would often be stale by now. The setup (or the
   * weights) must still be the one the approval covered.
   */
  const fresh = async (found: Hub, unchanged: () => boolean): Promise<Version> => {
    if (!await found.session.current()) reject('scope-changed');
    if (!unchanged()) refuse('Task Hub settings changed while this ran. Read them again and ask for a new approval.');
    const { scopeGeneration, revision } = found.session.service.version;
    return { scopeGeneration, expectedRevision: revision };
  };
  const save = async (found: Hub, current: Scope | null, next: Scope) => {
    const v = await fresh(found, () => comparable(found.session.service.setup.scope) === comparable(current));
    const setup = await found.session.applySetup(v, next).catch((error: unknown) => {
      // Task Hub refuses a setup that keeps an old mail consent for another Outlook mailbox.
      if ((error as { code?: string }).code === 'invalid' && current && mailOf(current))
        refuse('Task Hub rejected the change. If the Outlook mailbox changed, mail suggestions need confirming again (hypertask_hub_update_permissions with mailSuggestions.on true).');
      return failed(error);
    });
    return setup.scope;
  };
  /** After a save the Hub restarts on the new setup: the result is read from the new session. */
  const after = async (signal: AbortSignal) => {
    const fresh = await hub(signal).catch(() => null);
    if (!fresh) return { saved: true };
    const { boards, calendars } = await views(fresh.workspaceId, signal).catch(() => ({ boards: [], calendars: [] }));
    return { saved: true, settings: settingsOut(fresh.session.service.setup.scope, fresh.snapshot, await options(fresh.session), boards, calendars, fresh.session.service.weights) };
  };

  return [
    hyperBotsCoreTool('hypertask_hub_get_settings', z.strictObject({}),
      'Read Settings → Task Hub: Sources (Jira projects, HyperTask boards and Gantt charts, calendars, Outlook calendar, Newsletter Gantt projects, suggestions from mail), You (the names the owner goes by), Working week, Changes to your sources (status changes in Jira and Newsletter), Ranking (deadline slack, importance, unblocking others, age) and Privacy (AI summaries of meeting briefs, Hyper-Bot reading excerpts), with the boards, calendars and Newsletter resources that can be chosen.',
      () => 'Read Task Hub settings',
      async (_args, signal, approved) => {
        const { workspaceId, session, snapshot } = await hub(signal);
        hyperBotsCoreVerify(approved, readFingerprint(workspaceId));
        const [available, { boards, calendars }] = await Promise.all([options(session), views(workspaceId, signal)]);
        return settingsOut(session.service.setup.scope, snapshot, available, boards, calendars, session.service.weights);
      }, { bind: (_, signal) => hyperBotsCoreWorkspaceBinding(context, signal) }),
    hyperBotsCoreTool('hypertask_hub_update_settings', settingsArgs,
      'Change Settings → Task Hub as its page does: Sources (Jira projects, HyperTask boards and Gantt charts, calendars, Outlook calendar, Newsletter projects), You (the owner’s names) and Working week (working days, hours, breaks, days off, time zone). Lists replace the current ones: read hypertask_hub_get_settings first and keep what stays. Sets Task Hub up when it is not set up yet. Task Hub reads changed sources again. Mail suggestions, status changes and AI summaries: hypertask_hub_update_permissions; ranking: hypertask_hub_set_ranking.',
      () => 'Change Task Hub settings',
      async (args, signal, approved) => {
        const found = await settingsScope(args, signal);
        hyperBotsCoreVerify(approved, found.fingerprint);
        await save(found, found.current, found.next);
        return after(signal);
      }, { bind: async (args, signal) => (await settingsScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_hub_set_ranking', rankingArgs,
      'Change how Task Hub ranks the owner’s tasks (Settings → Task Hub → Ranking): a preset (balanced, deadline-first, unblock-others) or the weight of deadline slack, importance, unblocking others and age. The approval card shows which tasks move.',
      args => args.preset ? `Rank Task Hub with the ${args.preset} preset` : 'Change Task Hub ranking weights',
      async (args, signal, approved) => {
        const found = await rankingScope(args, signal);
        hyperBotsCoreVerify(approved, found.fingerprint);
        const { session, before, after: weights } = found;
        const v = await fresh(found, () => SIGNALS.every(({ signal }) => session.service.weights[signal] === before[signal]));
        await session.service.saveWeights({ ...v, weights }).catch(failed);
        return { saved: true, ranking: Object.fromEntries(SIGNALS.map(({ signal, key }) => [key, { weight: weights[signal], share: share(weights, signal) }])), preset: presetOf(weights) };
      }, { bind: async (args, signal) => (await rankingScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_hub_update_permissions', permissionArgs,
      'Change what Task Hub may read and change (Settings → Task Hub): suggestions from mail (on or off, Inbox and/or Sent, how long excerpts are kept, flagged messages; on with the same choices confirms them again), status changes in Jira and Newsletter, AI summaries of meeting briefs, and whether Hyper-Bot may read Task Hub excerpts. Only when the owner asks for that change.',
      () => 'Change what Task Hub may read and change',
      async (args, signal, approved) => {
        const found = await permissionScope(args, signal);
        hyperBotsCoreVerify(approved, found.fingerprint);
        await save(found, found.current, found.next);
        return after(signal);
      }, { bind: async (args, signal) => (await permissionScope(args, signal)).binding }),
  ];
}
