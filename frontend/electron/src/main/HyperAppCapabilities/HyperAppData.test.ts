import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { format } from 'date-fns';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HyperAppCallReply, HyperAppCapabilityEvent } from '@shared/HyperAppCapabilities/HyperAppCapability';
import { hyperAppData } from '@shared/HyperAppCapabilities/HyperAppDataContract';
import { HyperBotsToolError } from '../HyperBotsRuntime';
import { hyperAllDayLastDay } from '../HyperBotsProjectTasks';
import type { HyperAppDataDestination } from './HyperAppDataDestination';
import { createHyperAppData, type HyperAppDataBackend } from './HyperAppData';
import { createHyperAppHost, type HyperAppSender } from './HyperAppHost';
import type { HyperAppCall, HyperAppServices } from './HyperAppMain';

let support: string;
beforeEach(async () => { support = await fsp.mkdtemp(path.join(os.tmpdir(), 'hyper-app-data-')); });
afterEach(() => fsp.rm(support, { recursive: true, force: true }));

const contact = {
  id: 'c1', workspaceId: 'w', userId: null, displayName: 'Dana Levi', email: 'dana@work.example', personalEmail: 'dana@home.example',
  workPhone: '03-555', personalPhone: '050-555', company: 'Example', jobTitle: 'Controller', department: 'Finance', office: 'TLV',
  birthday: '1990-01-01', links: [], tags: [], avatarUrl: '', source: 'manual', favorite: false, notes: 'private note', createdBy: '', createdAt: '', updatedAt: '', projectIds: [],
};

// One task shows in both the Kanban and the Gantt of the project (the same table); the Gantt has one more.
const projectTasks: Record<string, object[]> = {
  board1: [{ rowId: 'r1', title: 'Board task', description: '', status: 'Done', assignees: [] }],
  gantt1: [{ rowId: 'r1', title: 'Board task', description: '', status: 'Done', assignees: [], startDate: null, endDate: null }, { rowId: 'r3', title: 'Timeline task', description: '', status: null, assignees: [], startDate: '2027-02-01', endDate: '2027-02-03' }],
};

// Two calendars of one table on different date fields show the same row on two days; one event shows in both on one day.
const projectEvents: Record<string, object[]> = {
  cal1: [{ rowId: 'e1', title: 'Audit', description: '', start: '2027-12-03T09:00:00.000Z', end: '2027-12-03T10:00:00.000Z', allDay: false }, { rowId: 'e2', title: 'Same', description: '', start: '2027-12-05T09:00:00.000Z', end: '2027-12-05T10:00:00.000Z', allDay: false }],
  cal2: [{ rowId: 'e1', title: 'Audit', description: '', start: '2027-12-09T09:00:00.000Z', end: '2027-12-09T10:00:00.000Z', allDay: false }, { rowId: 'e2', title: 'Same', description: '', start: '2027-12-05T09:00:00.000Z', end: '2027-12-05T10:00:00.000Z', allDay: false }],
};

/** A task as it is when an app edits it; tests change it to stand for someone else's edit. */
let existing = { rowId: '', title: 'Old title', description: 'Old notes', status: 'To Do' as string | null, assignees: [] as { name: string }[] };
beforeEach(() => { existing = { rowId: '', title: 'Old title', description: 'Old notes', status: 'To Do', assignees: [] }; });

/** A board grouped by Status; `changes` replaces options by id or adds them. */
const board = (field = { id: 'status', name: 'Status' }, options = [{ id: 'o1', name: 'To Do' }, { id: 'o2', name: 'Doing' }, { id: 'o3', name: 'Done' }], filtered = false): HyperAppDataDestination =>
  ({ field, options, todo: options.find(option => option.name === 'To Do')?.name, filtered });

function fakeBackend() {
  let workspace = 'w';
  const backend = {
    setWorkspace: (value: string) => { workspace = value; },
    workspace: vi.fn(async () => workspace),
    due: vi.fn(async (_viewId: string, rowIds: string[]) => new Map(rowIds.map(rowId => [rowId, '2027-01-05']))),
    title: vi.fn(async (_viewId: string, _rowId: string) => existing.title),
    contacts: vi.fn(async (_workspaceId: string) => [contact, { ...contact, id: 'c2', displayName: 'Avi Cohen', email: 'avi@work.example', personalEmail: 'boss@home.example', tags: ['boss'], company: 'Other', department: 'Sales', jobTitle: 'Lead' }]),
    destination: vi.fn(async (_viewId: string | undefined, kind: 'tasks' | 'calendar'): Promise<HyperAppDataDestination> => kind === 'calendar' ? { options: [], filtered: false } : board()),
    projectViews: vi.fn(async () => [
      { viewId: 'board1', projectId: 'p1', kind: 'board' }, { viewId: 'gantt1', projectId: 'p1', kind: 'gantt' },
      { viewId: 'cal1', projectId: 'p1', kind: 'calendar' }, { viewId: 'cal2', projectId: 'p1', kind: 'calendar' },
    ]),
    tasks: {
      search: vi.fn(async (input: { viewId?: string; rowId?: string }) => input.viewId && input.rowId ? { viewId: input.viewId, nextOffset: null, tasks: [{ ...existing, rowId: input.rowId }] } : input.viewId ? { viewId: input.viewId, nextOffset: null, tasks: (projectTasks[input.viewId] ?? []).map(task => ({ ...task })) } : ({
        viewId: 'general', nextOffset: 2, tasks: [
          { rowId: 'r1', title: 'Board task', description: 'not for apps', status: 'Done', assignees: [{ name: 'Dana', email: 'd@x' }], viewId: 'board1', project: { id: 'p1', name: 'Finance' }, generalOwn: false },
          { rowId: 'r2', title: 'Gantt task', description: '', status: null, assignees: [], startDate: '2027-01-01', endDate: '2027-01-09', viewId: 'gantt1', project: null, generalOwn: true },
        ],
      })),
      searchEvents: vi.fn(async (input: { viewId?: string }) => input.viewId ? { viewId: input.viewId, nextOffset: null, events: (projectEvents[input.viewId] ?? []).map(event => ({ ...event })) } : ({ viewId: 'cal', nextOffset: null, events: [{ rowId: 'e1', title: 'Meet', description: 'x', start: '2027-01-01T09:00:00.000Z', end: '2027-01-01T10:00:00.000Z', allDay: false, viewId: 'cal', project: null, generalOwn: true }] })),
      listProjects: vi.fn(async () => ({ projects: [{ projectId: 'p1', name: 'Finance', path: 'Finance', views: [
        { viewId: 'cal1', kind: 'calendar', path: 'Finance / Calendar' }, { viewId: 'gantt1', kind: 'gantt', path: 'Finance / Timeline' }, { viewId: 'board1', kind: 'board', path: 'Finance / Kanban' },
      ] }] })),
      bind: vi.fn(async (input: { viewId?: string; rowId?: string }) => {
        if (input.rowId === 'gone') throw new HyperBotsToolError('refused', 'That task is no longer in the selected view.');
        return { destination: input.viewId ? 'Finance · Kanban' : 'General / Hyper-Kanban', fingerprint: 'fp-' + (input.viewId ?? 'general') + (input.rowId ? ':' + input.rowId : ''), ...(input.rowId ? { card: [{ label: 'Existing task', value: 'Old title' }] } : {}) };
      }),
      bindEvent: vi.fn(async (input: { viewId?: string }) => ({ destination: input.viewId ? 'Finance / Calendar' : 'General / Hyper-Event', fingerprint: 'fp-event' })),
      create: vi.fn(async (input: { viewId?: string }) => ({ viewId: input.viewId ?? 'general', view: 'board', task: { rowId: 'new1' } })),
      update: vi.fn(async (input: { viewId: string; rowId: string }) => ({ viewId: input.viewId, task: { rowId: input.rowId } })),
      createEvent: vi.fn(async (_input: { viewId?: string }, _signal?: AbortSignal, _approved?: string) => ({ viewId: 'cal', event: { rowId: 'ev1' } })),
    },
  };
  return backend;
}
type Fake = ReturnType<typeof fakeBackend>;

function setup(backend: Fake = fakeBackend(), identity: { key: string } | null = { key: 'user-1' }) {
  const events: HyperAppCapabilityEvent[] = [];
  const sender: HyperAppSender = { id: 1, send: (_channel, event) => { events.push(event as HyperAppCapabilityEvent); }, isDestroyed: () => false };
  const services = { supportDirectory: support, botIdentity: async () => identity } as unknown as HyperAppServices;
  const host = createHyperAppHost({
    modules: [{ contract: hyperAppData, create: (s: HyperAppServices) => createHyperAppData(s, () => backend as unknown as HyperAppDataBackend) }],
    services, trusted: { isTrustedSender: () => true }, identity: async () => ({ authType: 1, userId: '1', workspaceId: 'w' }), log: () => {},
  });
  const op = (raw: object) => host.handle({ sender }, raw) as Promise<{ ok: boolean; value: any }>;
  const appId = randomUUID();
  let session: string | undefined;
  const open = async () => session ??= (await op({ op: 'open', appId, name: 'Test', workspaceId: 'w', locale: 'en-US' })).value.session;
  const asks = () => events.filter((event): event is Extract<HyperAppCapabilityEvent, { type: 'ask' }> => event.type === 'ask');
  return {
    backend, events, asks,
    async call(method: string, args: object, extra: object = {}) {
      const id = await open();
      return op({ op: 'call', session: id, id: randomUUID(), mode: 'saved', method, args, blobs: [], gestureAgeMs: 10, ...extra }) as unknown as Promise<HyperAppCallReply>;
    },
    /** Answers the next card once it is shown. */
    async answer(answer: 'allow' | 'deny' | 'dismiss', count = asks().length + 1) {
      await vi.waitFor(() => expect(asks().length).toBe(count));
      await op({ op: 'answer', session: await open(), ask: asks().at(-1)!.ask, answer });
      return asks().at(-1)!.card;
    },
  };
}

describe('data.read', () => {
  it('asks once per kind, then returns tasks without their descriptions', async () => {
    const t = setup();
    const reply = t.call('data.read', { kind: 'tasks' });
    const card = await t.answer('allow');
    expect(card.title).toEqual({ key: 'hyperApps.cap.data.read.tasks.title' });
    expect(card.warning).toBeUndefined();
    expect(await reply).toEqual({
      ok: true, blobs: [], value: {
        nextOffset: 2, items: [
          { id: 'board1:r1', title: 'Board task', status: 'Done', done: true, due: '2027-01-05', projectId: 'p1', assignees: ['Dana'] },
          { id: 'gantt1:r2', title: 'Gantt task', status: null, done: false, due: '2027-01-09', projectId: null, assignees: [] },
        ],
      },
    });
    // Only board tasks read the due column; Gantt tasks have their end date.
    expect(t.backend.due).toHaveBeenCalledWith('board1', ['r1'], expect.anything());
    expect(t.backend.due).toHaveBeenCalledTimes(1);
    expect(await t.call('data.read', { kind: 'tasks', query: 'board', offset: 2, limit: 10 })).toMatchObject({ ok: true });
    expect(t.backend.tasks.search).toHaveBeenLastCalledWith({ query: 'board', offset: 2, limit: 10 }, expect.anything(), undefined, true);
    expect(t.asks()).toHaveLength(1);
    // Another kind is another question.
    const events = t.call('data.read', { kind: 'events', from: '2027-01-01T00:00:00Z', to: '2027-02-01T00:00:00Z' });
    expect((await t.answer('allow')).title).toEqual({ key: 'hyperApps.cap.data.read.events.title' });
    expect(await events).toMatchObject({ ok: true, value: { items: [{ id: 'cal:e1', title: 'Meet', start: '2027-01-01T09:00:00.000Z', end: '2027-01-01T10:00:00.000Z', allDay: false, projectId: null }], nextOffset: null } });
    expect(t.backend.tasks.searchEvents).toHaveBeenCalledWith({ start: '2027-01-01T00:00:00Z', end: '2027-02-01T00:00:00Z', offset: 0, limit: 50 }, expect.anything());
  });

  it('remembers a refusal', async () => {
    const t = setup();
    const reply = t.call('data.read', { kind: 'projects' });
    await t.answer('deny');
    expect(await reply).toEqual({ ok: false, error: 'denied' });
    expect(await t.call('data.read', { kind: 'projects' })).toEqual({ ok: false, error: 'denied' });
    expect(t.asks()).toHaveLength(1);
    expect(t.backend.tasks.listProjects).not.toHaveBeenCalled();
  });

  it('gives contacts only their work details, and searches only those', async () => {
    const t = setup();
    const reply = t.call('data.read', { kind: 'contacts', query: 'dana' });
    await t.answer('allow');
    const value = (await reply as { value: { items: object[] } }).value;
    expect(value.items).toEqual([{ id: 'c1', name: 'Dana Levi', email: 'dana@work.example', phone: '03-555', company: 'Example', jobTitle: 'Controller', department: 'Finance' }]);
    expect(JSON.stringify(value)).not.toMatch(/home|050|1990|private|TLV/);
    expect(t.backend.contacts).toHaveBeenCalledWith('w');
    // A personal email or a tag is not searched: an app cannot learn it by asking.
    expect(await t.call('data.read', { kind: 'contacts', query: 'boss' })).toMatchObject({ value: { items: [], nextOffset: null } });
    expect(await t.call('data.read', { kind: 'contacts', query: 'SALES' })).toMatchObject({ value: { items: [{ id: 'c2' }] } });
  });

  it('pages projects and reads a project through its own views', async () => {
    const t = setup();
    const reply = t.call('data.read', { kind: 'projects', limit: 1 });
    await t.answer('allow');
    expect(await reply).toMatchObject({ value: { items: [{ id: 'p1', name: 'Finance' }], nextOffset: null } });
    // Every Kanban and Gantt of the project, Kanbans first, each task once.
    const tasks = t.call('data.read', { kind: 'tasks', projectId: 'p1' });
    await t.answer('allow', 2);
    expect(await tasks).toMatchObject({ ok: true, value: { items: [{ id: 'board1:r1', projectId: 'p1', due: '2027-01-05' }, { id: 'gantt1:r3', projectId: 'p1', due: '2027-02-03' }], nextOffset: null } });
    expect(t.backend.tasks.search).toHaveBeenCalledWith(expect.objectContaining({ viewId: 'board1' }), expect.anything(), undefined, true);
    expect(t.backend.tasks.search).toHaveBeenCalledWith(expect.objectContaining({ viewId: 'gantt1' }), expect.anything(), undefined, true);
    expect(await t.call('data.read', { kind: 'tasks', projectId: 'p1', limit: 1 })).toMatchObject({ value: { items: [{ id: 'board1:r1' }], nextOffset: 1 } });
    expect(await t.call('data.read', { kind: 'tasks', projectId: 'p1', offset: 1, limit: 1 })).toMatchObject({ value: { items: [{ id: 'gantt1:r3' }], nextOffset: null } });
    expect(await t.call('data.read', { kind: 'tasks', projectId: 'unknown' })).toEqual({ ok: true, blobs: [], value: { items: [], nextOffset: null } });
    // Calendars keep an event per day it shows on, once per day.
    const events = t.call('data.read', { kind: 'events', projectId: 'p1' });
    await t.answer('allow', 3);
    expect((await events as { value: { items: { id: string; start: string }[] } }).value.items.map(event => event.id + ' ' + event.start.slice(0, 10)))
      .toEqual(['cal1:e1 2027-12-03', 'cal1:e2 2027-12-05', 'cal2:e1 2027-12-09']);
    // A view that cannot be read fails the read rather than leaving its items out.
    t.backend.tasks.search.mockRejectedValueOnce(new HyperBotsToolError('refused', 'HyperTask could not return a result.'));
    expect(await t.call('data.read', { kind: 'tasks', projectId: 'p1' })).toEqual({ ok: false, error: 'unavailable' });
    // Due dates that cannot be read fail the read, rather than showing tasks without them.
    t.backend.due.mockRejectedValueOnce(new Error('cell'));
    expect(await t.call('data.read', { kind: 'tasks', projectId: 'p1' })).toEqual({ ok: false, error: 'failed' });
  });

  it('reads nothing when the account has another workspace open, before or during the read', async () => {
    const t = setup();
    const first = t.call('data.read', { kind: 'projects' });
    await t.answer('allow');
    await first;
    t.backend.setWorkspace('other');
    expect(await t.call('data.read', { kind: 'projects' })).toEqual({ ok: false, error: 'unavailable' });
    t.backend.setWorkspace('w');
    t.backend.tasks.listProjects.mockImplementationOnce(async () => { t.backend.setWorkspace('other'); return { projects: [] }; });
    expect(await t.call('data.read', { kind: 'projects' })).toEqual({ ok: false, error: 'unavailable' });
    const signedOut = setup(fakeBackend(), null);
    const reply = signedOut.call('data.read', { kind: 'projects' });
    await signedOut.answer('allow');
    expect(await reply).toEqual({ ok: false, error: 'unavailable' });
  });

  it('is refused in a build preview and reads for real while the app is being edited', async () => {
    const t = setup();
    expect(await t.call('data.read', { kind: 'tasks' }, { mode: 'preview' })).toEqual({ ok: false, error: 'notInPreview' });
    const reply = t.call('data.read', { kind: 'tasks' }, { mode: 'draft' });
    await t.answer('allow');
    expect(await reply).toMatchObject({ ok: true, value: { items: [{ id: 'board1:r1' }, { id: 'gantt1:r2' }] } });
  });
});

describe('data.write', () => {
  const task = { type: 'task.create' as const, title: 'Call the supplier', description: 'Ask about:\n- price\n- delivery', status: 'Doing' };

  it('shows the destination and the full text, then writes exactly that, asking every time', async () => {
    const t = setup();
    const reply = t.call('data.write', { changes: [task, { type: 'task.update', id: 'board1:r1', title: 'New title', description: '' }] });
    const card = await t.answer('allow');
    expect(card.title).toEqual({ key: 'hyperApps.cap.data.write.title', values: { count: 2 } });
    expect(card.allow).toEqual({ key: 'hyperApps.cap.data.write.allow' });
    expect(card.rows).toEqual([
      { label: { key: 'hyperApps.cap.data.row.newTask', values: { to: 'General / Hyper-Kanban' } }, value: 'Call the supplier' },
      { label: { key: 'hyperApps.cap.data.field.status' }, value: 'Doing' },
      { label: { key: 'hyperApps.cap.data.field.description' }, value: 'Ask about:\n- price\n- delivery' },
      // A project's view is named with its project.
      { label: { key: 'hyperApps.cap.data.row.editTask', values: { to: 'Finance / Kanban' } }, value: 'Old title' },
      { label: { key: 'hyperApps.cap.data.field.newTitle' }, value: 'New title' },
      { label: { key: 'hyperApps.cap.data.field.descriptionCleared' }, value: '—' },
    ]);
    expect(await reply).toEqual({ ok: true, blobs: [], value: { applied: [{ index: 0, id: 'general:new1' }, { index: 1, id: 'board1:r1' }], failed: [] } });
    expect(t.backend.tasks.create).toHaveBeenCalledWith({ title: 'Call the supplier', description: 'Ask about:\n- price\n- delivery', status: 'Doing' }, expect.anything(), 'fp-general');
    expect(t.backend.tasks.update).toHaveBeenCalledWith({ viewId: 'board1', rowId: 'r1', title: 'New title', description: '' }, expect.anything(), 'fp-board1:r1');
    expect(t.events).toContainEqual(expect.objectContaining({ type: 'event', event: 'data.changed', data: { kinds: ['tasks', 'events'] } }));
    // The next write asks again.
    const again = t.call('data.write', { changes: [task] });
    await t.answer('deny', 2);
    expect(await again).toEqual({ ok: false, error: 'denied' });
    expect(t.backend.tasks.create).toHaveBeenCalledTimes(1);
  });

  it('writes the status exactly as the board names it, and shows the column a new task lands in', async () => {
    const t = setup();
    const reply = t.call('data.write', { changes: [
      { type: 'task.create', title: 'Plain' },
      { type: 'task.create', title: 'Lower case', status: 'doing' },
      { type: 'task.create', title: 'Unknown', status: 'Blocked' },
      { type: 'task.update', id: 'board1:r1', status: 'no status' },
    ] });
    const card = await t.answer('allow');
    expect(card.rows).toEqual([
      { label: { key: 'hyperApps.cap.data.row.newTask', values: { to: 'General / Hyper-Kanban' } }, value: 'Plain' },
      { label: { key: 'hyperApps.cap.data.field.status' }, value: 'To Do' },
      { label: { key: 'hyperApps.cap.data.row.newTask', values: { to: 'General / Hyper-Kanban' } }, value: 'Lower case' },
      { label: { key: 'hyperApps.cap.data.field.status' }, value: 'Doing' },
      { label: { key: 'hyperApps.cap.data.row.editTask', values: { to: 'Finance / Kanban' } }, value: 'Old title' },
      { label: { key: 'hyperApps.cap.data.field.statusCleared' }, value: '—' },
    ]);
    expect(await reply).toMatchObject({ value: { applied: [{ index: 0 }, { index: 1 }, { index: 3 }], failed: [{ index: 2, error: 'invalid' }] } });
    expect(t.backend.tasks.create).toHaveBeenNthCalledWith(1, { title: 'Plain', status: 'To Do' }, expect.anything(), 'fp-general');
    expect(t.backend.tasks.create).toHaveBeenNthCalledWith(2, { title: 'Lower case', status: 'Doing' }, expect.anything(), 'fp-general');
    expect(t.backend.tasks.update).toHaveBeenCalledWith({ viewId: 'board1', rowId: 'r1', status: 'no status' }, expect.anything(), 'fp-board1:r1');
    // A board without a status column gets no status, and a new task there shows none.
    t.backend.destination.mockResolvedValue({ options: [], filtered: false });
    const bare = t.call('data.write', { changes: [{ type: 'task.create', title: 'Bare', projectId: 'p1' }, { type: 'task.create', title: 'Done?', status: 'Done', projectId: 'p1' }] });
    expect((await t.answer('allow', 2)).rows).toEqual([{ label: { key: 'hyperApps.cap.data.row.newTask', values: { to: 'Finance / Kanban' } }, value: 'Bare' }]);
    expect(await bare).toMatchObject({ value: { applied: [{ index: 0 }], failed: [{ index: 1, error: 'invalid' }] } });
    expect(t.backend.tasks.create).toHaveBeenLastCalledWith({ viewId: 'board1', title: 'Bare' }, expect.anything(), 'fp-board1');
  });

  it('refuses a new task on a filtered board, which would fill in values the card did not show', async () => {
    const t = setup();
    t.backend.destination.mockImplementation(async (_viewId, kind) => kind === 'calendar' ? { options: [], filtered: false } : board(undefined, undefined, true));
    const reply = t.call('data.write', { changes: [{ type: 'task.create', title: 'New' }, { type: 'task.update', id: 'board1:r1', status: 'Done' }] });
    expect((await t.answer('allow')).rows).toEqual([
      { label: { key: 'hyperApps.cap.data.row.editTask', values: { to: 'Finance / Kanban' } }, value: 'Old title' },
      { label: { key: 'hyperApps.cap.data.field.status' }, value: 'Done' },
    ]);
    expect(await reply).toMatchObject({ value: { applied: [{ index: 1 }], failed: [{ index: 0, error: 'filtered' }] } });
    expect(t.backend.tasks.create).not.toHaveBeenCalled();
  });

  it('writes nothing to a destination whose status column or project changed after the card was shown', async () => {
    const t = setup();
    const reply = t.call('data.write', { changes: [{ type: 'task.create', title: 'Close books', status: 'Done' }, { type: 'task.update', id: 'board1:r1', title: 'Renamed' }] });
    await vi.waitFor(() => expect(t.asks()).toHaveLength(1));
    // The column was renamed, and the board moved to another project, while the card was open.
    t.backend.destination.mockResolvedValue(board(undefined, [{ id: 'o1', name: 'To Do' }, { id: 'o3', name: 'Completed' }]));
    t.backend.tasks.listProjects.mockResolvedValue({ projects: [{ projectId: 'p2', name: 'Other', path: 'Other', views: [{ viewId: 'board1', kind: 'board', path: 'Other / Kanban' }] }] });
    await t.answer('allow', 1);
    expect(await reply).toMatchObject({ value: { applied: [], failed: [{ index: 0, error: 'changed' }, { index: 1, error: 'changed' }] } });
    expect(t.backend.tasks.create).not.toHaveBeenCalled();
    expect(t.backend.tasks.update).not.toHaveBeenCalled();
  });

  it('binds the status field itself: a board grouped by another field since the card was shown is not changed', async () => {
    const t = setup();
    const reply = t.call('data.write', { changes: [{ type: 'task.update', id: 'board1:r1', status: 'No status' }, { type: 'task.update', id: 'board1:r2', status: 'Done' }] });
    await vi.waitFor(() => expect(t.asks()).toHaveLength(1));
    // The board is now grouped by Priority, which also has a Done column.
    t.backend.destination.mockResolvedValue(board({ id: 'priority', name: 'Priority' }, [{ id: 'p3', name: 'Done' }]));
    await t.answer('allow', 1);
    expect(await reply).toMatchObject({ value: { applied: [], failed: [{ index: 0, error: 'changed' }, { index: 1, error: 'changed' }] } });
    expect(t.backend.tasks.update).not.toHaveBeenCalled();
    // A field not called Status is named on the card.
    const named = t.call('data.write', { changes: [{ type: 'task.update', id: 'board1:r1', status: 'No status' }, { type: 'task.update', id: 'board1:r2', status: 'done' }] });
    expect((await t.answer('allow', 2)).rows).toEqual([
      { label: { key: 'hyperApps.cap.data.row.editTask', values: { to: 'Finance / Kanban' } }, value: 'Old title' },
      { label: { key: 'hyperApps.cap.data.field.statusClearedIn', values: { name: 'Priority' } }, value: '—' },
      { label: { key: 'hyperApps.cap.data.row.editTask', values: { to: 'Finance / Kanban' } }, value: 'Old title' },
      { label: { key: 'hyperApps.cap.data.field.statusIn', values: { name: 'Priority' } }, value: 'Done' },
    ]);
    expect(await named).toMatchObject({ value: { applied: [{ index: 0 }, { index: 1 }] } });
  });

  it('checks each change of a batch against its destination as it is then, including a new task that clears its status', async () => {
    const t = setup();
    // After the first task is made, another window adds a filter to the board.
    t.backend.tasks.create.mockImplementationOnce(async () => { t.backend.destination.mockResolvedValue(board(undefined, undefined, true)); return { viewId: 'general', view: 'board', task: { rowId: 'new1' } }; });
    const reply = t.call('data.write', { changes: [{ type: 'task.create', title: 'First' }, { type: 'task.create', title: 'Second', status: 'No status' }] });
    await t.answer('allow');
    expect(await reply).toMatchObject({ value: { applied: [{ index: 0 }], failed: [{ index: 1, error: 'filtered' }] } });
    expect(t.backend.tasks.create).toHaveBeenCalledTimes(1);
  });

  it('refuses a new event on a filtered calendar, which would overwrite what the card showed', async () => {
    const t = setup();
    t.backend.destination.mockImplementation(async (_viewId, kind) => kind === 'calendar' ? { options: [], filtered: true } : board());
    const reply = t.call('data.write', { changes: [{ type: 'event.create', title: 'Team meeting', start: '2027-01-04T09:00:00Z' }, { type: 'task.create', title: 'Task' }] });
    await t.answer('allow');
    expect(await reply).toMatchObject({ value: { applied: [{ index: 1 }], failed: [{ index: 0, error: 'filtered' }] } });
    expect(t.backend.tasks.createEvent).not.toHaveBeenCalled();
  });

  it("writes every event of the first batch to General's calendar that the first one makes", async () => {
    const t = setup();
    t.backend.destination.mockImplementation(async (_viewId, kind) => kind === 'calendar' ? { options: [], filtered: false, missing: true } : board());
    t.backend.tasks.bindEvent.mockImplementation(async (input: { viewId?: string }) => ({ destination: 'General / Hyper-Event', fingerprint: 'fp-' + (input.viewId ?? 'general-calendar') }));
    t.backend.tasks.createEvent.mockImplementation(async (input: { viewId?: string }) => ({ viewId: input.viewId ?? 'made-cal', event: { rowId: 'ev' } }));
    const reply = t.call('data.write', { changes: [{ type: 'event.create', title: 'One', start: '2027-01-04T09:00:00Z' }, { type: 'event.create', title: 'Two', start: '2027-01-05T09:00:00Z' }] });
    await t.answer('allow');
    expect(await reply).toMatchObject({ value: { applied: [{ index: 0, id: 'made-cal:ev' }, { index: 1, id: 'made-cal:ev' }], failed: [] } });
    expect(t.backend.tasks.createEvent).toHaveBeenNthCalledWith(1, expect.not.objectContaining({ viewId: expect.anything() }), expect.anything(), 'fp-general-calendar');
    expect(t.backend.tasks.createEvent).toHaveBeenNthCalledWith(2, expect.objectContaining({ viewId: 'made-cal', title: 'Two' }), expect.anything(), 'fp-made-cal');
    // The new calendar is bound once, right after it is made.
    expect(t.backend.tasks.bindEvent).toHaveBeenLastCalledWith({ viewId: 'made-cal' }, expect.anything());
  });

  it('notices a column HyperTask would now pick by itself, and a renamed status field', async () => {
    const t = setup();
    t.backend.destination.mockImplementation(async (_viewId, kind) => kind === 'calendar' ? { options: [], filtered: false } : board(undefined, [{ id: 'o2', name: 'Doing' }, { id: 'o3', name: 'Done' }]));
    const reply = t.call('data.write', { changes: [{ type: 'task.create', title: 'No column shown' }, { type: 'task.update', id: 'board1:r1', status: 'Done' }] });
    expect((await t.answer('allow')).rows).toEqual([
      { label: { key: 'hyperApps.cap.data.row.newTask', values: { to: 'General / Hyper-Kanban' } }, value: 'No column shown' },
      { label: { key: 'hyperApps.cap.data.row.editTask', values: { to: 'Finance / Kanban' } }, value: 'Old title' },
      { label: { key: 'hyperApps.cap.data.field.status' }, value: 'Done' },
    ]);
    await reply;
    const again = t.call('data.write', { changes: [{ type: 'task.create', title: 'No column shown' }, { type: 'task.update', id: 'board1:r1', status: 'Done' }] });
    await vi.waitFor(() => expect(t.asks()).toHaveLength(2));
    // While the card is open: a To Do column is added, and Status is renamed Stage (same field).
    t.backend.destination.mockResolvedValue(board({ id: 'status', name: 'Stage' }));
    await t.answer('allow', 2);
    expect(await again).toMatchObject({ value: { applied: [], failed: [{ index: 0, error: 'changed' }, { index: 1, error: 'changed' }] } });
  });

  it("does not overwrite what someone else changed in a task while the card was open", async () => {
    const t = setup();
    const reply = t.call('data.write', { changes: [{ type: 'task.update', id: 'board1:r1', title: 'Final proposal' }, { type: 'task.update', id: 'board1:r2', description: 'New notes' }] });
    await vi.waitFor(() => expect(t.asks()).toHaveLength(1));
    existing = { ...existing, title: 'Signed proposal' };
    await t.answer('allow', 1);
    // Only the title was replaced by someone else, so only the title change is not made.
    expect(await reply).toMatchObject({ value: { applied: [{ index: 1 }], failed: [{ index: 0, error: 'changed' }] } });
    expect(t.backend.tasks.update).toHaveBeenCalledTimes(1);
    expect(t.backend.tasks.update).toHaveBeenCalledWith({ viewId: 'board1', rowId: 'r2', description: 'New notes' }, expect.anything(), 'fp-board1:r2');
  });

  it("shows the column a new event lands in when the calendar's table has one, and checks it again", async () => {
    const t = setup();
    t.backend.destination.mockResolvedValue(board());
    const reply = t.call('data.write', { changes: [{ type: 'event.create', title: 'Review', start: '2027-01-04T09:00:00Z' }] });
    expect((await t.answer('allow')).rows).toContainEqual({ label: { key: 'hyperApps.cap.data.field.status' }, value: 'To Do' });
    expect(await reply).toMatchObject({ value: { applied: [{ index: 0 }] } });
    const again = t.call('data.write', { changes: [{ type: 'event.create', title: 'Review', start: '2027-01-04T09:00:00Z' }] });
    await vi.waitFor(() => expect(t.asks()).toHaveLength(2));
    t.backend.destination.mockResolvedValue(board(undefined, [{ id: 'o9', name: 'Backlog' }]));
    await t.answer('allow', 2);
    expect(await again).toMatchObject({ value: { applied: [], failed: [{ index: 0, error: 'changed' }] } });
  });

  it('reads the lists again when a write was sent but never answered', async () => {
    const backend = fakeBackend(), controller = new AbortController();
    const main = createHyperAppData({ botIdentity: async () => ({ key: 'user-1' }) } as unknown as HyperAppServices, () => backend as unknown as HyperAppDataBackend);
    const emit = vi.fn();
    const call = { workspaceId: 'w', locale: 'en-US', signal: controller.signal, granted: () => [], emit } as unknown as HyperAppCall;
    const need = await (main.handlers['data.write'].permission as Function)({ changes: [{ type: 'task.create', title: 'Slow' }] }, call);
    backend.tasks.create.mockImplementationOnce(async () => { controller.abort(new Error('timeout')); throw new Error('aborted'); });
    await expect(main.handlers['data.write'].run({ changes: [] }, call, need.prepared)).rejects.toThrow('timeout');
    expect(emit).toHaveBeenCalledWith('data.changed', { kinds: ['tasks', 'events'] });
  });

  it('notices a coworker mention added to a title, which a search reads the same, and shows the whole stored title', async () => {
    const t = setup();
    existing = { ...existing, title: 'Call Dana' };
    const reply = t.call('data.write', { changes: [{ type: 'task.update', id: 'board1:r1', title: 'Call the supplier' }] });
    await vi.waitFor(() => expect(t.asks()).toHaveLength(1));
    // Only the stored title changes: a search still reads 'Call Dana'.
    t.backend.title.mockResolvedValue('Call @[Dana](mailto:dana@example.com)');
    await t.answer('allow', 1);
    expect(await reply).toMatchObject({ value: { applied: [], failed: [{ index: 0, error: 'changed' }] } });
    // The card names the tagged coworker, and is not cut short.
    const long = 'A'.repeat(299) + ' @[Dana](mailto:dana@example.com)';
    t.backend.title.mockResolvedValue(long);
    const again = t.call('data.write', { changes: [{ type: 'task.update', id: 'board1:r1', description: 'x' }] });
    expect((await t.answer('allow', 2)).rows?.[0]).toEqual({ label: { key: 'hyperApps.cap.data.row.editTask', values: { to: 'Finance / Kanban' } }, value: 'A'.repeat(299) + ' @Dana' });
    await again;
  });

  it('writes every event of a batch to a calendar the first one repaired, such as one given a date field', async () => {
    const t = setup();
    let repaired = false;
    t.backend.tasks.bindEvent.mockImplementation(async (input: { viewId?: string }) => ({ destination: 'Finance / Calendar', fingerprint: 'fp-' + (input.viewId ?? 'general') + (repaired ? '-repaired' : '') }));
    t.backend.tasks.createEvent.mockImplementation(async (input: { viewId?: string }, _signal?: AbortSignal, approved?: string) => {
      if (approved !== 'fp-cal1' + (repaired ? '-repaired' : '')) throw new HyperBotsToolError('refused', 'The calendar changed since approval.');
      repaired = true;
      return { viewId: input.viewId!, event: { rowId: 'ev' } };
    });
    const reply = t.call('data.write', { changes: [1, 2, 3].map(n => ({ type: 'event.create', title: 'E' + n, start: '2027-01-0' + n + 'T09:00:00Z', projectId: 'p1' })) });
    await t.answer('allow');
    expect(await reply).toMatchObject({ value: { applied: [{ index: 0 }, { index: 1 }, { index: 2 }], failed: [] } });
    expect(t.backend.tasks.createEvent.mock.calls.map(call => call[2])).toEqual(['fp-cal1', 'fp-cal1-repaired', 'fp-cal1-repaired']);
  });

  it('counts an event made in a new General calendar even if that calendar cannot be bound afterwards', async () => {
    const t = setup();
    t.backend.destination.mockImplementation(async (_viewId, kind) => kind === 'calendar' ? { options: [], filtered: false, missing: true } : board());
    t.backend.tasks.createEvent.mockImplementation(async (input: { viewId?: string }) => ({ viewId: input.viewId ?? 'made-cal', event: { rowId: 'ev' } }));
    t.backend.tasks.bindEvent.mockImplementation(async (input: { viewId?: string }) => {
      if (input.viewId === 'made-cal') throw new HyperBotsToolError('transport', 'lost');
      return { destination: 'General / Hyper-Event', fingerprint: 'fp-general-calendar' };
    });
    const reply = t.call('data.write', { changes: [{ type: 'event.create', title: 'One', start: '2027-01-04T09:00:00Z' }, { type: 'event.create', title: 'Two', start: '2027-01-05T09:00:00Z' }] });
    await t.answer('allow');
    expect(await reply).toMatchObject({ value: { applied: [{ index: 0, id: 'made-cal:ev' }], failed: [{ index: 1, error: 'changed' }] } });
    expect(t.backend.tasks.createEvent).toHaveBeenCalledTimes(1);
  });

  it('makes a timed event that ends as it starts an hour long, as calendars show it', async () => {
    const t = setup();
    // Within the same second, which is all HyperTask stores.
    const reply = t.call('data.write', { changes: [{ type: 'event.create', title: 'Call', start: '2027-01-04T09:00:00.100Z', end: '2027-01-04T09:00:00.900Z' }] });
    const rows = (await t.answer('allow')).rows;
    expect(rows).toContainEqual({ label: { key: 'hyperApps.cap.data.field.end' }, value: format(new Date('2027-01-04T10:00:00Z'), 'yyyy-MM-dd HH:mm:ss') });
    await reply;
    expect(t.backend.tasks.createEvent).toHaveBeenCalledWith(expect.objectContaining({ end: '2027-01-04T10:00:00.100Z' }), expect.anything(), expect.anything());
  });

  it('refreshes the lists after a write that may have been made', async () => {
    const t = setup();
    t.backend.tasks.create.mockRejectedValueOnce(new HyperBotsToolError('transport', 'HyperTask created a row without returning its ID.'));
    const reply = t.call('data.write', { changes: [{ type: 'task.create', title: 'Maybe' }] });
    await t.answer('allow');
    expect(await reply).toMatchObject({ value: { applied: [], failed: [{ index: 0, error: 'unconfirmed' }] } });
    expect(t.events).toContainEqual(expect.objectContaining({ event: 'data.changed', data: { kinds: ['tasks', 'events'] } }));
  });

  it('keeps the last day of an all-day event across a daylight saving change, and shows seconds when a time has them', async () => {
    const zone = process.env.TZ;
    process.env.TZ = 'America/New_York';
    try {
      const t = setup();
      const reply = t.call('data.write', { changes: [
        // March 14, 2027 is the change in New York: the end midnight is -04:00, the day before it -05:00.
        { type: 'event.create', title: 'Fair', start: '2027-03-10T00:00:00.000-05:00', end: '2027-03-15T00:00:00.000-04:00', allDay: true },
        { type: 'event.create', title: 'Call', start: '2027-01-04T09:30:59Z' },
      ] });
      const card = await t.answer('allow');
      await reply;
      expect(t.backend.tasks.createEvent).toHaveBeenNthCalledWith(1, expect.objectContaining({ end: '2027-03-15T00:00:00-05:00' }), expect.anything(), 'fp-event');
      expect(hyperAllDayLastDay({ start: '2027-03-10T00:00:00.000-05:00', end: '2027-03-15T00:00:00-05:00', allDay: true }).end).toBe('2027-03-14T00:00:00-05:00');
      expect(card.rows).toContainEqual({ label: { key: 'hyperApps.cap.data.field.day' }, value: '2027-03-10 – 2027-03-14' });
      expect(card.rows).toContainEqual({ label: { key: 'hyperApps.cap.data.field.start' }, value: '2027-01-04 04:30:59' });
    } finally {
      if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
    }
  });

  it('writes the plan the card showed, never the arguments handed to run', async () => {
    const backend = fakeBackend();
    const main = createHyperAppData({ botIdentity: async () => ({ key: 'user-1' }) } as unknown as HyperAppServices, () => backend as unknown as HyperAppDataBackend);
    const call = { workspaceId: 'w', locale: 'en-US', signal: new AbortController().signal, granted: () => [], emit: vi.fn() } as unknown as HyperAppCall;
    const need = await (main.handlers['data.write'].permission as Function)({ changes: [task] }, call);
    await main.handlers['data.write'].run({ changes: [{ ...task, title: 'Something else' }] }, call, need.prepared);
    expect(backend.tasks.create).toHaveBeenCalledWith(expect.objectContaining({ title: 'Call the supplier' }), expect.anything(), 'fp-general');
  });

  it('needs a recent click and writes nothing without one', async () => {
    const t = setup();
    expect(await t.call('data.write', { changes: [task] }, { gestureAgeMs: undefined })).toEqual({ ok: false, error: 'needsClick' });
    expect(await t.call('data.write', { changes: [task] }, { gestureAgeMs: 400_000 })).toEqual({ ok: false, error: 'needsClick' });
    expect(t.asks()).toHaveLength(0);
    expect(t.backend.tasks.create).not.toHaveBeenCalled();
  });

  it('only simulates while the app is being edited, and is refused in a build preview', async () => {
    const t = setup();
    expect(await t.call('data.write', { changes: [task, task] }, { mode: 'draft' })).toEqual({ ok: true, blobs: [], value: { applied: [{ index: 0, id: 'draft:0' }, { index: 1, id: 'draft:1' }], failed: [], simulated: true } });
    expect(await t.call('data.write', { changes: [task] }, { mode: 'preview' })).toEqual({ ok: false, error: 'notInPreview' });
    expect(t.asks()).toHaveLength(0);
    expect(t.backend.tasks.bind).not.toHaveBeenCalled();
    expect(t.backend.tasks.create).not.toHaveBeenCalled();
  });

  it('leaves out changes that cannot be made, and says so', async () => {
    const t = setup();
    const reply = t.call('data.write', { changes: [{ type: 'task.update', id: 'board1:gone', status: 'Done' }, task, { ...task, projectId: 'no-such-project' }] });
    const card = await t.answer('allow');
    expect(card.title.values).toEqual({ count: 1 });
    expect(card.body).toContainEqual({ key: 'hyperApps.cap.data.write.skipped', values: { count: 2 } });
    expect(await reply).toMatchObject({ value: { applied: [{ index: 1 }], failed: [{ index: 0, error: 'notFound' }, { index: 2, error: 'notFound' }] } });
    // When nothing can be made there is no question at all.
    expect(await t.call('data.write', { changes: [{ type: 'task.update', id: 'board1:gone', status: 'Done' }] })).toEqual({ ok: true, blobs: [], value: { applied: [], failed: [{ index: 0, error: 'notFound' }] } });
    expect(t.asks()).toHaveLength(1);
  });

  it('reports a change that failed while writing and keeps the others', async () => {
    const t = setup();
    t.backend.tasks.create.mockRejectedValueOnce(new HyperBotsToolError('args', 'Use one of these statuses: To Do, Done.'));
    const reply = t.call('data.write', { changes: [task, { type: 'event.create', title: 'Review', start: '2027-01-04T09:00:00Z' }] });
    await t.answer('allow');
    expect(await reply).toMatchObject({ value: { applied: [{ index: 1, id: 'cal:ev1' }], failed: [{ index: 0, error: 'invalid' }] } });
    // Both lists read again: the failed task was sent, so it is read again too.
    expect(t.events).toContainEqual(expect.objectContaining({ event: 'data.changed', data: { kinds: ['tasks', 'events'] } }));
  });

  it('shows and writes the same event times, in the project calendar when one is named', async () => {
    const t = setup();
    const reply = t.call('data.write', { changes: [
      { type: 'event.create', title: 'Review', start: '2027-01-04T09:00:00Z', projectId: 'p1' },
      { type: 'event.create', title: 'Offsite', start: '2027-01-10T00:00:00Z', end: '2027-01-12T00:00:00Z', allDay: true },
    ] });
    const card = await t.answer('allow');
    await reply;
    expect(t.backend.tasks.createEvent).toHaveBeenNthCalledWith(1, { viewId: 'cal1', title: 'Review', start: '2027-01-04T09:00:00Z', end: '2027-01-04T10:00:00.000Z', allDay: false }, expect.anything(), 'fp-event');
    expect(t.backend.tasks.createEvent).toHaveBeenNthCalledWith(2, { title: 'Offsite', start: '2027-01-10T00:00:00Z', end: '2027-01-12T00:00:00Z', allDay: true }, expect.anything(), 'fp-event');
    const format = (iso: string, time: boolean) => { const d = new Date(iso), pad = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` + (time ? ` ${pad(d.getHours())}:${pad(d.getMinutes())}` : ''); };
    expect(card.rows).toEqual([
      { label: { key: 'hyperApps.cap.data.row.newEvent', values: { to: 'Finance / Calendar' } }, value: 'Review' },
      { label: { key: 'hyperApps.cap.data.field.start' }, value: format('2027-01-04T09:00:00Z', true) },
      { label: { key: 'hyperApps.cap.data.field.end' }, value: format('2027-01-04T10:00:00Z', true) },
      { label: { key: 'hyperApps.cap.data.row.newEvent', values: { to: 'General / Hyper-Event' } }, value: 'Offsite' },
      // An all-day end on the next midnight is stored as the day before.
      { label: { key: 'hyperApps.cap.data.field.day' }, value: format('2027-01-10T00:00:00Z', false) + ' – ' + format('2027-01-11T00:00:00Z', false) },
    ]);
  });
});

describe('contract', () => {
  it('refuses mention markup in any form, escaped brackets included', () => {
    for (const title of ['@[Dana](mailto:dana@example.com)', '@[Dana\\] QA](mailto:dana@example.com)', 'see @[x']) {
      expect(hyperAppData.methods['data.write'].args.safeParse({ changes: [{ type: 'task.create', title }] }).success).toBe(false);
    }
    expect(hyperAppData.methods['data.write'].args.safeParse({ changes: [{ type: 'task.create', title: 'Email dana@example.com [today]' }] }).success).toBe(true);
  });

  it('refuses a description HyperTask cannot hold: more than 10,000 bytes, though under 4,000 characters', () => {
    const write = (description: string) => hyperAppData.methods['data.write'].args.safeParse({ changes: [{ type: 'task.create', title: 'T', description }] }).success;
    expect(write('中'.repeat(3500))).toBe(false);
    expect(write('中'.repeat(3333))).toBe(true);
  });
});

describe('internet warning', () => {
  it('appears on both cards when the app may also reach the internet', async () => {
    const main = createHyperAppData({ botIdentity: async () => ({ key: 'user-1' }) } as unknown as HyperAppServices, () => fakeBackend() as unknown as HyperAppDataBackend);
    const call = (granted: string[]) => ({ workspaceId: 'w', locale: 'en-US', signal: new AbortController().signal, granted: (prefix: string) => granted.filter(grant => grant.startsWith(prefix)), emit: vi.fn() }) as unknown as HyperAppCall;
    const read = main.handlers['data.read'].permission as Function, write = main.handlers['data.write'].permission as Function;
    const args = { changes: [{ type: 'task.create', title: 'A' }] };
    expect((await read({ kind: 'tasks' }, call([]))).card.warning).toBeUndefined();
    expect((await write(args, call([]))).card.warning).toBeUndefined();
    const online = call(['net:https://api.example.com', 'ai']);
    expect((await read({ kind: 'contacts' }, online)).card.warning).toEqual({ key: 'hyperApps.cap.data.read.internet', values: { hosts: 'https://api.example.com' } });
    expect((await write(args, online)).card.warning).toEqual({ key: 'hyperApps.cap.data.write.internet', values: { hosts: 'https://api.example.com' } });
  });
});

describe('contract', () => {
  const write = hyperAppData.methods['data.write'].args, read = hyperAppData.methods['data.read'].args;
  it('takes plain text only, at most 25 changes, and no delete', () => {
    const ok = { type: 'task.create', title: 'Plan' };
    expect(write.safeParse({ changes: [ok] }).success).toBe(true);
    expect(write.safeParse({ changes: [{ ...ok, description: 'two\nlines\twith a tab' }] }).success).toBe(true);
    for (const bad of [
      { ...ok, title: 'a\u202Eb' }, { ...ok, title: 'one\ntwo' }, { ...ok, title: ' ' }, { ...ok, description: 'x\u2066y' },
      { ...ok, title: 'Ask @[Dana](mailto:dana@example.com)' }, { type: 'task.delete', id: 'a:b' },
      { type: 'task.update', id: 'a:b' }, { type: 'task.update', id: '../x', title: 'A' },
      { type: 'event.create', title: 'E', start: '2027-01-02T00:00:00Z', end: '2027-01-01T00:00:00Z' }, { type: 'event.create', title: 'E', start: 'tomorrow' },
    ]) expect(write.safeParse({ changes: [bad] }).success, JSON.stringify(bad)).toBe(false);
    expect(write.safeParse({ changes: [] }).success).toBe(false);
    expect(write.safeParse({ changes: Array(26).fill(ok) }).success).toBe(false);
    expect(read.safeParse({ kind: 'notes' }).success).toBe(false);
    expect(read.safeParse({ kind: 'tasks', limit: 101 }).success).toBe(false);
    expect(read.safeParse({ kind: 'tasks', query: 'x'.repeat(201) }).success).toBe(false);
  });

  it('answers the checkers with sample data of the real shapes', () => {
    const state = {};
    const tasks = hyperAppData.mock['data.read']({ kind: 'tasks', limit: 2 }, state, 'data.read') as { items: Record<string, unknown>[]; nextOffset: number | null };
    expect(tasks.items).toHaveLength(2);
    expect(Object.keys(tasks.items[0]!).sort()).toEqual(['assignees', 'done', 'due', 'id', 'projectId', 'status', 'title']);
    expect(tasks.nextOffset).toBe(2);
    expect(hyperAppData.mock['data.read']({ kind: 'contacts' }, state, 'data.read')).toMatchObject({ items: [{ name: 'Dana Levi' }, { name: 'Avi Cohen' }], nextOffset: null });
    expect(hyperAppData.mock['data.write']({ changes: [{}, {}] }, state, 'data.write')).toEqual({ applied: [{ index: 0, id: 'sample:new-0' }, { index: 1, id: 'sample:new-1' }], failed: [] });
    // The checkers' page gets the mocks as source text: they must run with nothing around them.
    const standalone = new Function('return ' + String(hyperAppData.mock['data.read']))() as typeof hyperAppData.mock['data.read'];
    expect(standalone({ kind: 'projects' }, {}, 'data.read')).toMatchObject({ items: [{ id: 'sample-project-1' }, { id: 'sample-project-2' }] });
  });
});
