import { describe, expect, it, vi } from 'vitest';
import type { HyperHubFeedbackEvent, HyperHubSnapshot, HyperHubTaskView } from '@shared/HyperTaskHub';
import type { HyperMeetingBrief } from '@shared/HyperMeetingBrief';
import type { HyperBotsCoreTaskHubSession } from './HyperBotsCoreHost';
import { hyperCoreExec, hyperCoreFake, hyperCoreRefusal as refusal, signal } from './HyperBotsCoreHost.test-support';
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

async function fixture(options: { workspaceId?: string; account?: string } = {}) {
  const core = await hyperCoreFake(() => undefined);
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
  };
  const snapshot = (): HyperHubSnapshot => ({
    revision: state.revision, scopeGeneration: 2, asOf: instant('2026-12-04T10:00:00.000Z'), tasks: state.tasks,
    ranking: [{ taskId: ID.b }, { taskId: ID.a }] as never,
    sources: [{ connectionId: 'jira', kind: 'jira', label: 'Jira', status: 'fresh', lastSuccess: instant('2026-12-04T09:59:00.000Z'), coverage: [] }],
    agenda: [{ id: 'mtg-1', interval: { start: instant(future), end: instant(futureEnd) }, allDay: false, availability: 'busy', sourceKind: 'outlook-calendar',
      private: false, isMeeting: true, title: 'Weekly sync', meeting: { verifiedEligible: true, readiness: 'none', viewed: false } }],
    settings: { setupComplete: true, zone: 'UTC', workdays: [1, 2, 3, 4, 5], weights: { slack: 45, importance: 25, unblocking: 20, age: 10 } },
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
  };
  const session: HyperBotsCoreTaskHubSession = {
    service, accountId: options.account ?? core.userKey, workspaceId: options.workspaceId ?? 'ws-1',
    current: async () => { state.onCurrent?.(); return state.current; }, document: () => { const token = {}; return { window: token, frame: token, trusted: () => true, confirm: async () => false }; },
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
