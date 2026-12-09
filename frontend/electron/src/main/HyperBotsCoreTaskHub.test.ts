import { describe, expect, it, vi } from 'vitest';
import { fromBinary } from '@bufbuild/protobuf';
import type { HyperHubFeedbackEvent, HyperHubSetupOptions, HyperHubSetupScope, HyperHubSnapshot, HyperHubTaskView, HyperHubWeights } from '@shared/HyperTaskHub';
import type { HyperMeetingBrief } from '@shared/HyperMeetingBrief';
import { DatabasePBSchema, DatabaseViewIdPBSchema } from '@shared/protobuf/hyper-database2/database_entities_pb';
import { RepeatedViewPBSchema, ViewLayoutPB } from '@shared/protobuf/hyper-folder/view_pb';
import type { HyperBotsCoreTaskHubSession } from './HyperBotsCoreHost';
import { hyperCoreExec, hyperCoreFake, hyperCoreRefusal as refusal, hyperCoreView, ok, signal } from './HyperBotsCoreHost.test-support';
import { hyperBotsCoreTaskHubTools } from './HyperBotsCoreTaskHub';
import { HyperHubRejection } from './hyper-task-hub/HyperTaskHubService';

const ID = { a: '0f6a1b2c-3d4e-4f50-8a61-72b3c4d5e6f7', b: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', c: '2b3c4d5e-6f70-4b8c-9d0e-1f2a3b4c5d6e' };
const instant = (iso: string) => ({ kind: 'instant' as const, iso });
const task = (id: string, title: string, state: HyperHubTaskView['state'], extra: Partial<HyperHubTaskView> = {}): HyperHubTaskView => ({
  id, title, state, stateChangedAt: instant('2026-12-01T09:00:00.000Z'), firstSeenAt: instant('2026-12-01T09:00:00.000Z'),
  authoritativeCompletion: { done: false } as never, sourceStatus: {}, effortMinutes: 45, effortIsEstimate: true,
  sources: [{ evidenceId: 'ev-' + id, connectionId: 'jira', kind: 'jira', role: 'origin', label: 'HT-1 ' + title, handle: 'h', openable: true, stale: false }] as never,
  people: [{ id: 'p', name: 'Dana', role: 'assignee' }], meetingIds: [], blocks: [], blockedBy: [], pinned: false, ...extra,
});

const extra = (value: object) => ({ oneOfExtra: { case: 'extra', value: JSON.stringify(value) } });
const VIEWS = [
  hyperCoreView('kanban-1', 'Hyper-Kanban', { layout: ViewLayoutPB.Board, ...extra({ hyper_general_kanban: true }) }),
  hyperCoreView('board-2', 'Team board', { layout: ViewLayoutPB.Board }),
  hyperCoreView('cal-1', 'Hyper-Event', { layout: ViewLayoutPB.Calendar, ...extra({ hyper_general_calendar: true }) }),
  hyperCoreView('doc-1', 'Notes', { layout: ViewLayoutPB.Document }),
];
const SCOPE: HyperHubSetupScope = {
  jiraProjects: [{ connectionId: 'jira', projectId: 'ENG' }], nativeViews: [{ databaseId: 'db-kanban-1', viewId: 'kanban-1' }], nativeCalendars: [],
  outlookCalendar: true, newsletterProjects: [], mail: null, ai: { summaries: true, confirmedAt: instant('2026-12-01T09:00:00.000Z') },
  bots: { excerpts: true, confirmedAt: instant('2026-12-01T09:00:00.000Z') },
  writeBack: { jira: false, newsletter: false }, aliases: ['Dana Levi'], zone: 'Asia/Jerusalem', workdays: [0, 1, 2, 3, 4],
  hours: { start: '09:00', end: '18:00' }, breaks: [], daysOff: ['2026-12-24'], meetingLinks: [{ meetingId: 'm-1', evidenceId: 'e-1' }],
};

async function fixture(options: { workspaceId?: string; account?: string; scope?: HyperHubSetupScope | null } = {}) {
  const core = await hyperCoreFake((event, payload) => event === 'GetAllViews' ? ok(RepeatedViewPBSchema, { items: VIEWS })
    : event === 'GetDatabase' ? ok(DatabasePBSchema, { id: 'db-' + fromBinary(DatabaseViewIdPBSchema, payload).value }) : undefined);
  const future = new Date(Date.now() + 2 * 3600_000).toISOString(), futureEnd = new Date(Date.now() + 3 * 3600_000).toISOString();
  const state = {
    revision: 5,
    tasks: [
      task(ID.a, 'Fix login', 'ready', { mirror: { exists: false, eligible: true }, due: instant('2026-12-10T00:00:00.000Z') }),
      task(ID.b, 'Maybe a task', 'review', { reviewSpan: { excerpt: 'can you look at…', rule: 'r', confidence: 0.9, evidenceId: 'x' } }),
      task(ID.c, 'Old', 'done'),
    ],
    sent: [] as HyperHubFeedbackEvent[],
    current: true,
    /** Runs when the tool checks the session right before sending (the Hub may change meanwhile). */
    onCurrent: undefined as (() => void) | undefined,
    mirrorDocs: [] as object[],
    boardId: 'board-1' as string | null,
    scope: options.scope === undefined ? structuredClone(SCOPE) : options.scope,
    weights: { slack: 45, importance: 25, unblocking: 20, age: 10 } as HyperHubWeights,
    applied: [] as HyperHubSetupScope[],
    options: { jira: { configured: true }, mailbox: { available: true, flagsVerified: false }, outlook: { available: true },
      newsletter: { configured: true, gantt: true, projects: [{ id: 'np-1', name: 'Launch plan', resources: [{ id: 'r-1', name: 'Dana' }, { id: 'r-2', name: 'Avi' }] }] } } as HyperHubSetupOptions,
  };
  const snapshot = (): HyperHubSnapshot => ({
    revision: state.revision, scopeGeneration: 2, asOf: instant('2026-12-04T10:00:00.000Z'), tasks: state.tasks,
    ranking: [{ taskId: ID.b }, { taskId: ID.a }] as never,
    sources: [{ connectionId: 'jira', kind: 'jira', label: 'Jira', status: 'fresh', lastSuccess: instant('2026-12-04T09:59:00.000Z'), coverage: [] }],
    agenda: [{ id: 'mtg-1', interval: { start: instant(future), end: instant(futureEnd) }, allDay: false, availability: 'busy', sourceKind: 'outlook-calendar',
      private: false, isMeeting: true, title: 'Weekly sync', meeting: { verifiedEligible: true, readiness: 'none', viewed: false } }],
    settings: { setupComplete: true, zone: 'UTC', workdays: [1, 2, 3, 4, 5], weights: state.weights,
      writeBack: { jira: { enabled: false, available: true }, newsletter: { enabled: false, available: false } } },
  });
  const brief: HyperMeetingBrief = { briefVersion: 'v1', eligible: true,
    meeting: { id: 'm', revision: '1', sourceTime: instant(future), stale: false, subject: 'Weekly sync', manual: false, score: 0, reasons: [],
      interval: { start: instant(future), end: instant(futureEnd) }, attendees: [{ id: 'a', name: 'Dana' } as never], joinUrl: 'https://example.test/join' },
    readiness: 'none', viewed: false, prewarmAt: instant(future), refreshAt: instant(future),
    openActions: [{ id: 'w', revision: '1', sourceTime: instant(future), stale: false, subject: 'HT-1 Fix login', excerpt: 'x'.repeat(2_000), manual: false, score: 60, reasons: [], kind: 'jira' as never }],
    decisionsDue: [], relatedIssues: [], blockers: [], openWithAttendees: [], threads: [], priorDecisions: [], linkedDocuments: [] };
  const service: HyperBotsCoreTaskHubSession['service'] = {
    snapshot,
    get version() { return { scopeGeneration: 2, revision: state.revision }; },
    getBrief: vi.fn(async () => ({ scopeGeneration: 2, revision: state.revision, ok: true as const, brief, summariesAvailable: false })),
    sendFeedback: vi.fn(async (event: HyperHubFeedbackEvent) => {
      state.sent.push(event);
      if (event.expectedRevision !== state.revision) return { scopeGeneration: 2, revision: state.revision, ok: false as const, code: 'revision-conflict' as const };
      state.revision++;
      return { scopeGeneration: 2, revision: state.revision, ok: true as const, ledgerEntryId: 'ledger-1' };
    }),
    previewMirror: vi.fn(async (v, doc) => {
      state.mirrorDocs.push(doc);
      if (v.expectedRevision !== state.revision) throw new HyperHubRejection('revision-conflict');
      return { scopeGeneration: 2, revision: state.revision, ok: true as const, preview: { token: crypto.randomUUID(), title: 'Fix login', link: 'https://jira.example.test/browse/HT-1', destination: 'Hyper-Kanban', audience: 'Acme workspace' } };
    }) as never,
    mirrorBoard: vi.fn(() => state.boardId),
    applyMirror: vi.fn(async (_token: string, doc: object) => {
      state.mirrorDocs.push(doc);
      return { scopeGeneration: 2, revision: state.revision, ok: true as const, handle: 'board-handle' };
    }) as never,
    get setup() { return { scopeGeneration: 2, revision: state.revision, scope: state.scope as never }; },
    get weights() { return { ...state.weights }; },
    getSetupOptions: vi.fn(async () => state.options),
    previewWeights: vi.fn((v: { seq: number }) => ({ scopeGeneration: 2, revision: state.revision, ok: true as const, seq: v.seq, diff: { rows: [], movedCount: 2,
      topTen: [{ taskId: ID.a, oldPosition: 2, newPosition: 1, oldScoreCents: 0, newScoreCents: 0, signalDeltaCents: { slack: 0, importance: 0, unblocking: 0, age: 0 } }] } })) as never,
    saveWeights: vi.fn(async (v: { expectedRevision: number; weights: HyperHubWeights }) => {
      if (v.expectedRevision !== state.revision) throw new HyperHubRejection('revision-conflict');
      state.weights = v.weights; state.revision++;
      return { scopeGeneration: 2, revision: state.revision, ok: true as const };
    }) as never,
  };
  const session: HyperBotsCoreTaskHubSession = {
    service, accountId: options.account ?? core.userKey, workspaceId: options.workspaceId ?? 'ws-1',
    current: async () => { state.onCurrent?.(); return state.current; }, document: () => { const token = {}; return { window: token, frame: token, trusted: () => true, confirm: async () => false }; },
    applySetup: vi.fn(async (v: { expectedRevision: number }, scope: HyperHubSetupScope) => {
      if (v.expectedRevision !== state.revision) throw new HyperHubRejection('revision-conflict');
      state.applied.push(scope); state.scope = scope; state.revision++;
      return { scopeGeneration: 3, revision: state.revision, scope };
    }),
  };
  const tools = hyperBotsCoreTaskHubTools({ request: core.request, userKey: core.userKey, host: { taskHub: { open: async key => key === core.userKey ? session : null } } });
  return { state, service, session, tools, ...hyperCoreExec(tools) };
}

describe('Task Hub core tools', () => {
  it('lists open cards in rank order with sources, meetings and source status', async () => {
    const { exec } = await fixture();
    const { result } = await exec('hypertask_hub_list_tasks', {});
    expect(result).toMatchObject({ setupComplete: true, counts: { ready: 1, review: 1, done: 1 }, total: 2,
      sources: [{ kind: 'jira', label: 'Jira', status: 'fresh' }], meetings: [{ id: 'mtg-1', title: 'Weekly sync', readiness: 'none' }] });
    expect((result.items as { id: string }[]).map(item => item.id)).toEqual([ID.b, ID.a]);
    expect((result.items as Record<string, unknown>[])[1]).toMatchObject({ title: 'Fix login', state: 'ready', rank: 2, due: '2026-12-10T00:00:00.000Z', onBoard: false, canAddToBoard: true });
    expect((await exec('hypertask_hub_list_tasks', { states: ['done'] })).result.items).toMatchObject([{ id: ID.c }]);
  });

  it('refuses when the Hub belongs to another workspace or is not open for this account', async () => {
    await refusal((await fixture({ workspaceId: 'ws-9' })).exec('hypertask_hub_list_tasks', {}), /another workspace/);
    await refusal((await fixture({ account: 'someone-else' })).exec('hypertask_hub_list_tasks', {}), /not open for this account/);
    const core = await hyperCoreFake(() => undefined);
    await refusal(hyperCoreExec(hyperBotsCoreTaskHubTools({ request: core.request, userKey: core.userKey })).exec('hypertask_hub_list_tasks', {}), /not available/);
  });

  it('reads a meeting brief with bounded excerpts', async () => {
    const { exec, service } = await fixture();
    const { result } = await exec('hypertask_hub_get_meeting_brief', { meetingId: 'mtg-1' });
    // A bot's read leaves the brief's viewed state alone.
    expect(service.getBrief).toHaveBeenCalledWith({ scopeGeneration: 2, expectedRevision: 5, meetingId: 'mtg-1' }, { markViewed: false });
    expect(result).toMatchObject({ eligible: true, meeting: { title: 'Weekly sync', attendees: ['Dana'], hasJoinLink: true }, openActions: [{ subject: 'HT-1 Fix login', kind: 'jira' }] });
    expect(((result.openActions as { excerpt: string }[])[0].excerpt).length).toBeLessThanOrEqual(301);
    await refusal(exec('hypertask_hub_get_meeting_brief', { meetingId: 'other' }), /No meeting with that ID/);
  });

  it('sends the card action the board offers, with the Hub’s current version', async () => {
    const { exec, state, tool } = await fixture();
    const update = tool('hypertask_hub_update_task');
    expect(update.summarize(update.parse({ taskId: ID.a, action: 'set-state', state: 'done' }))).toBe('Move a Task Hub card to Done');
    const { binding, result } = await exec('hypertask_hub_update_task', { taskId: ID.a, action: 'set-state', state: 'done' });
    expect(binding?.card).toEqual([{ label: 'Card', value: '⁨Fix login⁩' }, { label: 'Change', value: 'Status Next → Done' }]);
    expect(state.sent.at(-1)).toEqual({ scopeGeneration: 2, expectedRevision: 5, targetId: ID.a, type: 'set-state', state: 'done' });
    expect(result).toMatchObject({ taskId: ID.a, action: 'set-state', undoId: 'ledger-1' });
    await exec('hypertask_hub_update_task', { taskId: ID.b, action: 'accept' });
    expect(state.sent.at(-1)).toMatchObject({ type: 'accept', targetId: ID.b, expectedRevision: 6 });
    await exec('hypertask_hub_update_task', { taskId: ID.a, action: 'rename', title: 'Fix the login page' });
    expect(state.sent.at(-1)).toMatchObject({ type: 'edit', title: 'Fix the login page' });
    await exec('hypertask_hub_update_task', { taskId: ID.a, action: 'set-quadrant', quadrant: 'important' });
    expect(state.sent.at(-1)).toMatchObject({ type: 'set-matrix-quadrant', taskId: ID.a, quadrant: 'important' });
    const until = new Date(Date.now() + 86_400_000).toISOString();
    await exec('hypertask_hub_update_task', { taskId: ID.a, action: 'snooze', until });
    expect(state.sent.at(-1)).toMatchObject({ type: 'snooze', until: { kind: 'instant', iso: until } });
  });

  it('sends the revision of the snapshot the approval was checked against, never a newer one', async () => {
    const { exec, state } = await fixture();
    // The Hub moves on (another change lands) between the check and the send.
    state.onCurrent = () => { state.onCurrent = undefined; state.revision++; state.tasks = state.tasks.map(item => item.id === ID.a ? { ...item, title: 'Changed task' } : item); };
    await refusal(exec('hypertask_hub_update_task', { taskId: ID.a, action: 'rename', title: 'Approved name' }), /changed while this ran/);
    expect(state.sent).toEqual([expect.objectContaining({ expectedRevision: 5, title: 'Approved name' })]);
    expect(state.tasks.find(item => item.id === ID.a)?.title).toBe('Changed task');
  });

  it('validates each action’s fields strictly', async () => {
    const { tool } = await fixture();
    const update = tool('hypertask_hub_update_task');
    expect(() => update.parse({ taskId: ID.a, action: 'set-state' })).toThrow();
    expect(() => update.parse({ taskId: ID.a, action: 'pin', state: 'done' })).toThrow();
    expect(() => update.parse({ taskId: 'not-a-uuid', action: 'pin' })).toThrow();
    expect(() => update.parse({ taskId: ID.a, action: 'snooze', until: 'tomorrow' })).toThrow();
    expect(() => update.parse({ taskId: ID.a, action: 'delete' })).toThrow();
  });

  it('refuses when the card changed after approval, and reports Hub rejections', async () => {
    const { tool, state, exec } = await fixture();
    const update = tool('hypertask_hub_update_task');
    const args = update.parse({ taskId: ID.a, action: 'pin' });
    const binding = await update.bind!(args, signal);
    state.tasks = state.tasks.map(item => item.id === ID.a ? { ...item, title: 'Fix login (renamed)' } : item);
    await refusal(update.run(args, signal, binding.fingerprint), /changed since approval/);
    expect(state.sent).toHaveLength(0);
    await refusal(exec('hypertask_hub_update_task', { taskId: ID.b, action: 'set-quadrant', quadrant: 'urgent' }), /no priority quadrant/);
    await refusal(exec('hypertask_hub_update_task', { taskId: ID.a, action: 'accept' }), /Only Triage cards/);
    state.current = false;
    await refusal(exec('hypertask_hub_update_task', { taskId: ID.a, action: 'unpin' }), /Task Hub changed/);
  });

  it('prepares for a meeting', async () => {
    const { exec, state } = await fixture();
    const { binding } = await exec('hypertask_hub_meeting_prep', { meetingId: 'mtg-1', action: 'add-prep-task', title: 'Read the spec' });
    expect(binding?.card).toContainEqual({ label: 'Task', value: '⁨Read the spec⁩' });
    expect(state.sent.at(-1)).toEqual({ scopeGeneration: 2, expectedRevision: 5, meetingId: 'mtg-1', type: 'add-prep-task', title: 'Read the spec' });
    await exec('hypertask_hub_meeting_prep', { meetingId: 'mtg-1', action: 'mark-prepared' });
    expect(state.sent.at(-1)).toMatchObject({ type: 'mark-prepared' });
  });

  it('adds a card to Hyper-Kanban: the preview and the apply use one document, and the card shows who sees it', async () => {
    const { exec, state, service, tool } = await fixture();
    expect(tool('hypertask_hub_add_to_board').summarize({ taskId: ID.a })).toBe('Add a Task Hub card to Hyper-Kanban');
    const { binding, result } = await exec('hypertask_hub_add_to_board', { taskId: ID.a });
    expect(binding?.card).toContainEqual({ label: 'Visible to', value: '⁨Acme workspace⁩', tone: 'warning' });
    expect(result).toEqual({ taskId: ID.a, addedTo: 'Hyper-Kanban' });
    expect(service.applyMirror).toHaveBeenCalledTimes(1);
    // bind's preview, run's preview, run's apply: the apply uses the run preview's document.
    expect(state.mirrorDocs[2]).toBe(state.mirrorDocs[1]);
    await refusal(exec('hypertask_hub_add_to_board', { taskId: ID.b }), /cannot be added/);
  });

  it('leaves mail and brief excerpts out while the owner has not let Hyper-Bot read them', async () => {
    const { exec, state } = await fixture();
    // AI summaries of briefs are a separate consent: on, but Hyper-Bot's access is off.
    state.scope = { ...state.scope!, bots: null };
    const list = (await exec('hypertask_hub_list_tasks', {})).result;
    expect(JSON.stringify(list)).not.toContain('can you look at');
    expect(list.excerpts).toMatch(/Privacy/);
    const brief = (await exec('hypertask_hub_get_meeting_brief', { meetingId: 'mtg-1' })).result;
    expect((brief.openActions as Record<string, unknown>[])[0]).not.toHaveProperty('excerpt');
    expect(brief).toMatchObject({ openActions: [{ subject: 'HT-1 Fix login' }], excerpts: expect.stringMatching(/Privacy/) });
    // With the consent, the triage excerpt is there.
    state.scope = { ...state.scope!, bots: { excerpts: true } };
    expect(JSON.stringify((await exec('hypertask_hub_list_tasks', {})).result)).toContain('can you look at');
  });

  it('reads every section of Settings → Task Hub with what can be chosen', async () => {
    const { exec } = await fixture();
    const { result } = await exec('hypertask_hub_get_settings', {});
    expect(result).toMatchObject({
      setUp: true,
      sources: {
        jira: { connected: true, projects: ['ENG'] },
        boards: [{ viewId: 'kanban-1', name: 'Hyper-Kanban', kind: 'general', selected: true }, { viewId: 'board-2', name: 'Team board', kind: 'board', selected: false }],
        calendars: [{ viewId: 'cal-1', name: 'Hyper-Event', selected: false }],
        outlookCalendar: { on: true, available: true },
        newsletter: { connected: true, projects: [{ projectId: 'np-1', name: 'Launch plan', owner: null, resources: [{ resourceId: 'r-1', name: 'Dana' }, { resourceId: 'r-2', name: 'Avi' }] }] },
        mail: { on: false, available: true, importFlaggedAvailable: false },
      },
      you: { names: ['Dana Levi'] },
      workingWeek: { zone: 'Asia/Jerusalem', workdays: ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday'], hours: { start: '09:00', end: '18:00' }, daysOff: ['2026-12-24'] },
      changesToSources: { jira: { allowed: false, available: true }, newsletter: { allowed: false, available: false } },
      ranking: { preset: 'balanced', deadlineSlack: { weight: 45, share: 45 }, importance: { weight: 25, share: 25 }, unblockingOthers: { weight: 20, share: 20 }, age: { weight: 10, share: 10 } },
      privacy: { aiSummariesOfMeetingBriefs: true, hyperBotReadsExcerpts: true },
    });
    // Not set up: the choices the setup form proposes.
    const fresh = (await (await fixture({ scope: null })).exec('hypertask_hub_get_settings', {})).result;
    expect(fresh).toMatchObject({ setUp: false, note: expect.stringMatching(/not set up/), sources: { boards: [{ viewId: 'kanban-1', selected: true }, { viewId: 'board-2', selected: false }], calendars: [{ viewId: 'cal-1', selected: true }] } });
  });

  it('changes sources, names and the working week through the page’s save, keeping what it does not edit', async () => {
    const { exec, state } = await fixture();
    const { binding, result } = await exec('hypertask_hub_update_settings', {
      boards: ['kanban-1', 'board-2'], names: ['Dana Levi', 'דנה לוי'], workdays: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'],
      hours: { start: '08:00', end: '17:00' }, daysOff: ['2026-12-24', '2026-12-31'], newsletterProjects: [{ projectId: 'np-1', resourceId: 'r-1' }],
    });
    expect(binding?.card).toEqual([
      { label: 'HyperTask boards', value: '+ ⁨Team board⁩', long: true },
      { label: 'Newsletter projects', value: '+ ⁨Launch plan⁩ (as ⁨Dana⁩)', long: true },
      { label: 'Names you go by', value: '+ ⁨דנה לוי⁩', long: true },
      { label: 'Working days', value: 'Sunday, Monday, Tuesday, Wednesday, Thursday → Monday, Tuesday, Wednesday, Thursday, Friday' },
      { label: 'Working hours', value: '09:00–18:00 → 08:00–17:00' },
      { label: 'Days off', value: '+ 2026-12-31', long: true },
      { label: 'Then', value: 'Task Hub reads the changed sources again' },
    ]);
    expect(state.applied).toHaveLength(1);
    expect(state.applied[0]).toMatchObject({
      nativeViews: [{ databaseId: 'db-kanban-1', viewId: 'kanban-1' }, { databaseId: 'db-board-2', viewId: 'board-2' }],
      newsletterProjects: [{ connectionId: 'newsletter', projectId: 'np-1', resourceId: 'r-1' }], workdays: [1, 2, 3, 4, 5],
      // Untouched: consents, links and the rest of the setup.
      ai: { summaries: true }, meetingLinks: [{ meetingId: 'm-1', evidenceId: 'e-1' }], jiraProjects: [{ projectId: 'ENG' }], outlookCalendar: true,
    });
    expect(result).toMatchObject({ saved: true, settings: { you: { names: ['Dana Levi', 'דנה לוי'] } } });
  });

  it('checks a settings change as the page does and asks again when the setup changed since approval', async () => {
    const { exec, state, tool } = await fixture();
    await refusal(exec('hypertask_hub_update_settings', { boards: ['doc-1'] }), /No HyperTask board/);
    await refusal(exec('hypertask_hub_update_settings', { calendars: ['board-2'] }), /No HyperTask calendar/);
    await refusal(exec('hypertask_hub_update_settings', { jiraProjects: [], boards: [] }), /at least one source/);
    await refusal(exec('hypertask_hub_update_settings', { newsletterProjects: [{ projectId: 'np-1', resourceId: 'r-9' }] }), /resourceId/);
    await refusal(exec('hypertask_hub_update_settings', { zone: 'Mars/Base' }), /would not accept/);
    await refusal(exec('hypertask_hub_update_settings', { names: ['Dana Levi'] }), /already/);
    expect(() => tool('hypertask_hub_update_settings').parse({ hours: { start: '18:00', end: '09:00' } })).toThrow();
    expect(() => tool('hypertask_hub_update_settings').parse({})).toThrow();
    state.options = { ...state.options, jira: { configured: false } };
    await refusal(exec('hypertask_hub_update_settings', { jiraProjects: ['OPS'] }), /Jira is not connected/);
    const update = tool('hypertask_hub_update_settings');
    const args = update.parse({ zone: 'Europe/London' });
    const approval = await update.bind!(args, signal);
    expect(approval.card).toEqual([{ label: 'Time zone', value: 'Asia/Jerusalem → Europe/London' }]);
    state.scope = { ...state.scope!, aliases: ['Someone else'] };
    await refusal(update.run(args, signal, approval.fingerprint), /changed since approval/);
    expect(state.applied).toHaveLength(0);
  });

  it('sets Task Hub up with the choices its setup form proposes', async () => {
    const { exec, state } = await fixture({ scope: null });
    const { binding } = await exec('hypertask_hub_update_settings', { names: ['Dana'] });
    expect(binding?.card?.[0]).toEqual({ label: 'Task Hub', value: 'Not set up yet: this sets it up with the settings below', tone: 'warning' });
    expect(binding?.card).toContainEqual({ label: 'HyperTask boards', value: '+ ⁨Hyper-Kanban⁩', long: true });
    expect(state.applied[0]).toMatchObject({ nativeViews: [{ viewId: 'kanban-1' }], nativeCalendars: [{ viewId: 'cal-1' }], outlookCalendar: true, aliases: ['Dana'], mail: null, ai: null });
  });

  it('changes the ranking with the preview on the card', async () => {
    const { exec, state, tool } = await fixture();
    expect(tool('hypertask_hub_set_ranking').summarize({ preset: 'deadline-first' })).toBe('Rank Task Hub with the deadline-first preset');
    const { binding, result } = await exec('hypertask_hub_set_ranking', { preset: 'deadline-first' });
    expect(binding?.card).toEqual([
      { label: 'Preset', value: 'Deadline first' }, { label: 'Deadline slack', value: '45 → 65 (45% → 65%)' }, { label: 'Importance', value: '25 → 20 (25% → 20%)' },
      { label: 'Unblocking others', value: '20 → 10 (20% → 10%)' }, { label: 'Age', value: '10 → 5 (10% → 5%)' },
      { label: 'Effect', value: '2 tasks change place' }, { label: 'New top 3', value: '1. ⁨Fix login⁩', long: true },
    ]);
    expect(state.weights).toEqual({ slack: 65, importance: 20, unblocking: 10, age: 5 });
    expect(result).toMatchObject({ saved: true, preset: 'deadlines', ranking: { deadlineSlack: { weight: 65, share: 65 } } });
    await exec('hypertask_hub_set_ranking', { weights: { age: 25 } });
    expect(state.weights).toEqual({ slack: 65, importance: 20, unblocking: 10, age: 25 });
    // Same shares, other weights: the card still shows what changes.
    expect((await exec('hypertask_hub_set_ranking', { weights: { deadlineSlack: 13, importance: 4, unblockingOthers: 2, age: 5 } })).binding?.card)
      .toContainEqual({ label: 'Deadline slack', value: '65 → 13 (54% → 54%)' });
    await refusal(exec('hypertask_hub_set_ranking', { weights: { age: 5 } }), /already/);
    await refusal(exec('hypertask_hub_set_ranking', { weights: { deadlineSlack: 0, importance: 0, unblockingOthers: 0, age: 0 } }), /above 0/);
    expect(() => tool('hypertask_hub_set_ranking').parse({ preset: 'balanced', weights: { age: 1 } })).toThrow();
  });

  it('changes what Task Hub may read and change, with the consent on the card', async () => {
    const { exec, state } = await fixture();
    const { binding } = await exec('hypertask_hub_update_permissions', { mailSuggestions: { on: true, folders: ['inbox'], keepExcerptsDays: 14 }, statusChangesInJira: true });
    expect(binding?.card).toEqual([
      { label: 'Suggestions from mail', value: 'Off → On: Inbox (requests to you); excerpts kept 14 days', tone: 'warning', long: true },
      expect.objectContaining({ label: 'Mail privacy' }),
      { label: 'Status changes in Jira', value: 'Off → Allowed (each change still shows a preview and asks the owner in a system dialog)', tone: 'warning', long: true },
    ]);
    expect(state.applied[0]).toMatchObject({ mail: { enabled: true, folders: ['inbox'], retentionDays: 14, importFlags: false, confirmedAt: { kind: 'instant' } }, writeBack: { jira: true, newsletter: false } });
    await refusal(exec('hypertask_hub_update_permissions', { statusChangesInNewsletter: true }), /cannot change Newsletter/);
    await refusal(exec('hypertask_hub_update_permissions', { mailSuggestions: { on: true, importFlagged: true } }), /flagged/);
    await exec('hypertask_hub_update_permissions', { aiSummaries: false });
    expect(state.applied.at(-1)).toMatchObject({ ai: null, mail: { folders: ['inbox'] } });
    await refusal(exec('hypertask_hub_update_permissions', { aiSummaries: false }), /already/);
    await refusal((await fixture({ scope: null })).exec('hypertask_hub_update_permissions', { aiSummaries: true }), /not set up/);
  });

  it('saves with the version read right before saving, and refuses when the setup itself changed meanwhile', async () => {
    const { exec, state, tool } = await fixture();
    // A background refresh commits between the call's start and its save: the change still goes through.
    state.onCurrent = () => { state.onCurrent = undefined; state.revision += 3; };
    await exec('hypertask_hub_update_settings', { names: ['Dana Levi', 'Dana'] });
    expect(state.applied).toHaveLength(1);
    state.onCurrent = () => { state.onCurrent = undefined; state.revision++; };
    await exec('hypertask_hub_set_ranking', { preset: 'unblock-others' });
    expect(state.weights).toEqual({ slack: 30, importance: 20, unblocking: 45, age: 5 });
    // The setup changed after the approval was checked: no save.
    const update = tool('hypertask_hub_update_settings');
    const args = update.parse({ zone: 'Europe/London' });
    const approval = await update.bind!(args, signal);
    state.onCurrent = () => { state.onCurrent = undefined; state.scope = { ...state.scope!, aliases: ['Someone'] }; };
    await refusal(update.run(args, signal, approval.fingerprint), /changed while this ran/);
    expect(state.applied).toHaveLength(1);
  });

  it('confirms mail suggestions again, and explains a save Task Hub refuses for another mailbox', async () => {
    const { exec, state, session } = await fixture();
    state.scope = { ...state.scope!, mail: { enabled: true, folders: ['inbox'], retentionDays: 14, importFlags: false, confirmedAt: instant('2026-12-01T09:00:00.000Z') } };
    const { binding } = await exec('hypertask_hub_update_permissions', { mailSuggestions: { on: true } });
    expect(binding?.card).toEqual([{ label: 'Suggestions from mail', value: 'Confirm again: On: Inbox (requests to you); excerpts kept 14 days', long: true }]);
    expect((state.applied[0]!.mail as { confirmedAt: { iso: string } }).confirmedAt.iso).not.toBe('2026-12-01T09:00:00.000Z');
    vi.mocked(session.applySetup).mockRejectedValueOnce(new HyperHubRejection('invalid'));
    await refusal(exec('hypertask_hub_update_settings', { names: ['Dana'] }), /mail suggestions need confirming again/);
  });

  it('lets Hyper-Bot read excerpts only with its own consent on the card', async () => {
    const { exec, state } = await fixture();
    state.scope = { ...state.scope!, bots: null };
    const { binding } = await exec('hypertask_hub_update_permissions', { botExcerpts: true });
    expect(binding?.card).toEqual([{ label: 'Hyper-Bot reads excerpts', value: 'Off → Allowed: Task Hub tools give every bot short mail and brief excerpts, sent to the bot’s AI model', tone: 'warning', long: true }]);
    expect(state.applied[0]).toMatchObject({ bots: { excerpts: true, confirmedAt: { kind: 'instant' } }, ai: { summaries: true } });
  });

  it('binds a board write to the board’s stable ID: a same-named replacement board asks again', async () => {
    const { tool, state, service } = await fixture();
    const add = tool('hypertask_hub_add_to_board');
    const args = add.parse({ taskId: ID.a });
    const approval = await add.bind!(args, signal);
    expect(approval.card).toContainEqual({ label: 'Board', value: '⁨Hyper-Kanban⁩ · ID board-1' });
    state.boardId = 'board-2';
    await refusal(add.run(args, signal, approval.fingerprint), /changed since approval/);
    expect(service.applyMirror).not.toHaveBeenCalled();
    // No board yet: the card says it is created with this card.
    state.boardId = null;
    expect((await add.bind!(args, signal)).card).toContainEqual({ label: 'Board', value: '⁨Hyper-Kanban⁩ (created with this card)' });
  });
});
