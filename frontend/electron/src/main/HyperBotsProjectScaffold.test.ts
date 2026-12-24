import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { ErrorCode } from '@shared/protobuf/hyper-error/code_pb';
import { HyperErrorSchema } from '@shared/protobuf/hyper-error/errors_pb';
import { CreateViewPayloadPBSchema, RepeatedViewPBSchema, ViewIdPBSchema, ViewLayoutPB, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { UpdateViewIconPayloadPBSchema } from '@shared/protobuf/hyper-folder/icon_pb';
import { WorkspaceLatestPBSchema, WorkspacePBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { AuthTypePB, WorkspaceTypePB } from '@shared/protobuf/hyper-user/workspace_pb';
import { HYPER_DOCUMENT_MODE_META, hyperDocumentViewExtra, readHyperDocumentFromData, type HyperDocumentMode } from '@shared/HyperDocumentModel';
import { DocumentDataPBSchema } from '@shared/protobuf/hyper-document/entities_pb';
import { hyperBotsReadIdentity } from './HyperBotsHub';
import type { HyperBotsProjectRequest } from './HyperBotsProjectCore';
import {
  HYPER_BOTS_SCAFFOLD_LIMITS,
  hyperBotsScaffoldCard,
  hyperBotsScaffoldProject,
  hyperBotsScaffoldTaskView,
  type HyperBotsScaffoldDeps,
  type HyperBotsScaffoldInput,
  type HyperBotsScaffoldSteps,
} from './HyperBotsProjectScaffold';
import { HyperBotsProjectTasks } from './HyperBotsProjectTasks';
import { hyperBotsProjectTools } from './HyperBotsProjectTools';
import { HyperBotsStore } from './HyperBotsStore';
import { HyperBotWorkspace } from './HyperBotWorkspace';
import { HyperBotsToolError } from './HyperBotsRuntime';
import { Status } from './core/protocol';

const signal = new AbortController().signal;
const ok = <D extends DescMessage>(schema: D, value: MessageInitShape<D>) => ({ status: Status.Ok, payload: toBinary(schema, create(schema, value)) });
const failed = (code: ErrorCode) => ({ ...ok(HyperErrorSchema, { code, msg: 'raw server diagnostic' }), status: Status.Err });
const view = (id: string, name: string, parentViewId = 'space', extra?: object) => create(ViewPBSchema, { id, name, parentViewId, layout: ViewLayoutPB.Document, ...(extra ? { oneOfExtra: { case: 'extra', value: JSON.stringify(extra) } } : {}) });

/** Fake documents and files dependencies that record every call. */
function fakeDeps(overrides: { createPage?: (title: string) => void | { step: string; outcome: 'failed' | 'unknown'; error: string }; createFile?: (name: string) => void; checkContent?: (mode: HyperDocumentMode, content: string) => void } = {}) {
  const calls = { pages: [] as { projectId: string; title: string; mode: HyperDocumentMode; content: string; icon?: string }[], files: [] as { scope: unknown; name: string; bytes: Buffer; meta: unknown; options: unknown }[], checks: 0 };
  const deps: Required<HyperBotsScaffoldDeps> = {
    documents: {
      checkContent: (mode, content) => { calls.checks++; overrides.checkContent?.(mode, content); },
      createProjectDocument: async input => {
        calls.pages.push(input);
        const unfinished = overrides.createPage?.(input.title);
        return { documentId: `doc-${calls.pages.length}`, title: input.title, mode: input.mode, ...(unfinished && { partial: true as const, unfinished }) };
      },
    },
    workspace: {
      createInScope: (scope, name, bytes, _type, meta, options) => {
        calls.files.push({ scope, name, bytes, meta, options }); overrides.createFile?.(name);
        return { name, size: bytes.length, digest: 'd'.repeat(64) };
      },
    },
  };
  return { deps, calls };
}

async function fixture() {
  const profile = create(UserProfilePBSchema, { id: 1n, email: 'owner@example.com', name: 'Owner', userAuthType: AuthTypePB.Server, workspaceType: WorkspaceTypePB.ServerW });
  const state = {
    views: [view('space', 'Team space', 'workspace', { is_space: true }), view('existing', 'Existing project')],
    creates: [] as ReturnType<typeof fromBinary<typeof CreateViewPayloadPBSchema>>[],
    fail: undefined as ((event: string) => ErrorCode | undefined) | undefined,
  };
  const request: HyperBotsProjectRequest = vi.fn(async (event, payload) => {
    const failure = state.fail?.(event);
    if (failure !== undefined) return failed(failure);
    switch (event) {
      case 'GetUserProfile': return ok(UserProfilePBSchema, profile);
      case 'GetCurrentWorkspaceSetting': return ok(WorkspaceLatestPBSchema, { workspaceId: 'workspace' });
      case 'ReadCurrentWorkspace': return ok(WorkspacePBSchema, { id: 'workspace', name: 'Workspace' });
      case 'GetAllViews': return ok(RepeatedViewPBSchema, { items: state.views });
      case 'GetView': {
        const id = fromBinary(ViewIdPBSchema, payload).value, found = state.views.find(item => item.id === id);
        return found ? ok(ViewPBSchema, found) : failed(ErrorCode.RecordNotFound);
      }
      case 'CreateView': {
        const args = fromBinary(CreateViewPayloadPBSchema, payload); state.creates.push(args);
        const created = create(ViewPBSchema, { id: args.oneOfViewId.value ?? `new-${state.creates.length}`, name: args.name, layout: args.layout, parentViewId: args.parentViewId, oneOfExtra: args.oneOfExtra });
        state.views.push(created); return ok(ViewPBSchema, created);
      }
      case 'UpdateViewIcon': fromBinary(UpdateViewIconPayloadPBSchema, payload); return { status: Status.Ok, payload: new Uint8Array() };
      default: throw Error(`Unexpected event ${event}`);
    }
  });
  const identity = await hyperBotsReadIdentity(request);
  const tasks = new HyperBotsProjectTasks(request, identity!.key, { currentSpace: async () => 'space', deliveries: new HyperBotsStore(null) });
  const fake = fakeDeps();
  const tool = hyperBotsProjectTools(tasks, fake.deps).find(item => item.name === 'hypertask_create_project')!;
  // Starter tasks reuse the task writer; the fake core has no database, so record what reaches it.
  const written: Record<string, unknown>[] = [];
  vi.spyOn(tasks as unknown as { writeTask: (input: Record<string, unknown>) => Promise<unknown> }, 'writeTask')
    .mockImplementation(async input => { written.push(input); return { task: { rowId: `row-${written.length}` } }; });
  const run = async (input: unknown, options: { botId?: string; beforeFileWrite?: () => void } = {}) => {
    const args = tool.parse(input), binding = await tool.bind!(args, signal);
    return tool.run(args, signal, binding.fingerprint, { delivery: 'send', approvalId: 'approval', ...options });
  };
  return { state, request, tasks, tool, run, calls: fake.calls, written };
}

const setup = {
  name: 'Launch',
  views: ['kanban', 'gantt', 'calendar', 'grid'],
  homepage: { mode: 'markdown', content: '# Launch\nGoals and owners.' },
  pages: [{ title: 'Brief', mode: 'richtext', content: 'Scope', icon: '📄' }, { title: 'Site', mode: 'html', content: '<h1>Site</h1>' }],
  tasks: [
    { title: 'Kickoff', status: 'To Do', assignees: [{ name: 'Member', email: 'member@example.com' }] },
    { title: 'Build', startDate: '2026-12-07', endDate: '2026-12-18' },
  ],
  files: [{ name: 'notes.md', format: 'md', text: '# Notes' }],
};

describe('hypertask_create_project setup schema', () => {
  it('accepts a full setup, including the table view, and exposes the parts in the JSON schema', async () => {
    const { tool } = await fixture();
    expect(tool.parse(setup)).toMatchObject({ name: 'Launch', views: setup.views, pages: [{ title: 'Brief' }, { title: 'Site' }] });
    expect(Object.keys((tool.parameters as { properties: object }).properties)).toEqual(expect.arrayContaining(['homepage', 'pages', 'tasks', 'files']));
    expect(tool.summarize(tool.parse(setup))).toContain('Set up project');
    expect(tool.summarize(tool.parse({ name: 'Plain' }))).toContain('Create project');
  });

  it('refuses inconsistent or oversized setups before anything is created', async () => {
    const { tool, state } = await fixture();
    const bad: [unknown, RegExp][] = [
      [{ ...setup, description: 'Also a description' }, /homepage replaces/],
      [{ name: 'A', views: ['calendar'], tasks: [{ title: 'Orphan' }] }, /add "gantt" to views/],
      [{ name: 'A', views: ['kanban', 'gantt'], tasks: [{ title: 'Dated', view: 'kanban', startDate: '2026-12-01' }] }, /Dates need a gantt view/],
      [{ name: 'A', views: ['gantt'], tasks: [{ title: 'Backwards', startDate: '2026-12-09', endDate: '2026-12-01' }] }, /endDate must not be before/],
      [{ name: 'A', files: [{ name: 'a.md', format: 'md', text: 'x' }, { name: 'A.md', format: 'md', text: 'y' }] }, /its own name/],
      [{ name: 'A', files: [{ name: 'a.txt', format: 'md', text: 'x' }] }, /must end with the selected format/],
      [{ name: 'A', pages: Array.from({ length: HYPER_BOTS_SCAFFOLD_LIMITS.pages + 1 }, (_, index) => ({ title: `Page ${index}`, mode: 'markdown' })) }, /./],
      [{ name: 'A', views: ['kanban'], tasks: Array.from({ length: HYPER_BOTS_SCAFFOLD_LIMITS.tasks + 1 }, (_, index) => ({ title: `Task ${index}` })) }, /./],
      [{ name: 'A', pages: [{ title: 'Long', mode: 'markdown', content: 'x'.repeat(HYPER_BOTS_SCAFFOLD_LIMITS.pageContent + 1) }] }, /./],
      [{ name: 'A', homepage: { content: 'x' }, pages: [1, 2, 3].map(index => ({ title: `P${index}`, mode: 'markdown', content: 'x'.repeat(HYPER_BOTS_SCAFFOLD_LIMITS.pageContent) })) }, /up to 60000 characters/],
      [{ name: 'A', pages: [{ title: 'Bad‮', mode: 'markdown' }] }, /control characters/],
      [{ name: 'A', homepage: { content: '' } }, /./],
      [{ name: 'A', views: ['kanban', 'board'] }, /./],
      [{ name: 'A', tasks: [], injected: true }, /./],
    ];
    for (const [input, message] of bad) expect(() => tool.parse(input), JSON.stringify(input).slice(0, 80)).toThrow(message);
    expect(state.creates).toHaveLength(0);
  });

  it('places tasks in the view the owner sees on the card', () => {
    expect(hyperBotsScaffoldTaskView({}, ['kanban', 'gantt'])).toBe('kanban');
    expect(hyperBotsScaffoldTaskView({ startDate: '2026-12-01' }, ['kanban', 'gantt'])).toBe('gantt');
    expect(hyperBotsScaffoldTaskView({ startDate: '2026-12-01' }, ['kanban'])).toBe('kanban');
    expect(hyperBotsScaffoldTaskView({ view: 'gantt' }, ['kanban', 'gantt'])).toBe('gantt');
    expect(hyperBotsScaffoldTaskView({}, ['gantt'])).toBe('gantt');
  });
});

describe('hypertask_create_project approval card', () => {
  it('lists every view, page, task and file the setup creates', async () => {
    const { tool, tasks } = await fixture();
    const args = tool.parse(setup) as Parameters<typeof tasks.bindCreateProject>[0];
    const binding = await tasks.bindCreateProject(args, signal);
    expect(binding.projectWrite).toBe(true);
    expect((await tasks.bindCreateProject({ ...args, files: undefined }, signal)).projectWrite).toBeUndefined();
    const card = binding.card!;
    const row = (label: string) => card.find(item => item.label === label)?.value ?? '';
    expect(row('Views')).toBe('Kanban, Gantt, Calendar, Table');
    expect(row('Description')).toContain('See homepage');
    expect(row('Homepage')).toContain(HYPER_DOCUMENT_MODE_META.markdown.label);
    expect(row('Homepage')).toContain('Goals and owners.');
    expect(row('Pages (2)')).toMatch(/1\. 📄 .*Brief.* · .*Rich.* · 5 characters\n2\. .*Site/);
    expect(row('Starter tasks (2)')).toContain('Kickoff⁩ · Kanban · To Do · Member <member@example.com>');
    expect(row('Starter tasks (2)')).toContain('Build⁩ · Gantt · 2026-12-07 – 2026-12-18');
    expect(row('Starter files (1)')).toContain('files/notes.md · MD');
  });

  it('isolates bidirectional text and adds no rows for a plain project', () => {
    expect(hyperBotsScaffoldCard({ name: 'Plain' })).toEqual([]);
    const rows = hyperBotsScaffoldCard({ name: 'A', views: ['kanban'], tasks: [{ title: 'משימה' }] });
    expect(rows[0]!.value).toBe('1. ‎⁨משימה⁩ · Kanban');
  });

  it('binds the whole setup: a changed page or task invalidates the approval', async () => {
    const { tool, tasks, state } = await fixture();
    const args = tool.parse(setup) as Parameters<typeof tasks.bindCreateProject>[0];
    const binding = await tasks.bindCreateProject(args, signal);
    const changed = tool.parse({ ...setup, pages: [{ title: 'Other', mode: 'markdown' }] }) as typeof args;
    expect((await tasks.bindCreateProject(changed, signal)).fingerprint).not.toBe(binding.fingerprint);
    await expect(tasks.createProject(changed, signal, binding.fingerprint, fakeDeps().deps, { botId: 'scout' })).rejects.toThrow(/changed/);
    expect(state.creates).toHaveLength(0);
  });
});

describe('hypertask_create_project setup run', () => {
  it('creates the project, its views, homepage, pages, tasks and files once, and returns every ID', async () => {
    const { run, state, calls, written } = await fixture();
    const beforeFileWrite = vi.fn();
    const result = await run(setup, { botId: 'scout', beforeFileWrite }) as Record<string, unknown> & { projectId: string; views: { viewId: string; kind: string }[] };
    expect(result).toMatchObject({ created: true, views: [{ kind: 'kanban' }, { kind: 'gantt' }, { kind: 'calendar' }, { kind: 'grid' }] });
    expect(result.partial).toBeUndefined();
    expect(state.creates.map(item => item.layout)).toEqual([ViewLayoutPB.Document, ViewLayoutPB.Board, ViewLayoutPB.Grid, ViewLayoutPB.Calendar, ViewLayoutPB.Grid]);
    expect(state.creates[4]!.oneOfExtra.value).toBeUndefined();
    const viewId = (kind: string) => result.views.find(item => item.kind === kind)!.viewId;

    // The homepage is the root page's first content, written by the project create itself.
    const root = state.creates[0]!;
    expect(readHyperDocumentFromData(fromBinary(DocumentDataPBSchema, root.initialData)).markdown).toBe(setup.homepage.content);
    expect(hyperDocumentViewExtra(create(ViewPBSchema, { oneOfExtra: root.oneOfExtra })).mode).toBe('markdown');
    expect(calls.pages.map(item => [item.projectId, item.title, item.mode, item.icon])).toEqual([[result.projectId, 'Brief', 'richtext', '📄'], [result.projectId, 'Site', 'html', undefined]]);
    expect(written).toEqual([
      expect.objectContaining({ title: 'Kickoff', viewId: viewId('kanban'), view: 'board', status: 'To Do', assignees: setup.tasks[0]!.assignees }),
      expect.objectContaining({ title: 'Build', viewId: viewId('gantt'), view: 'gantt', startDate: '2026-12-07', endDate: '2026-12-18' }),
    ]);
    expect(calls.files).toEqual([expect.objectContaining({ scope: { kind: 'project', projectId: result.projectId }, name: 'notes.md', meta: { botId: 'scout', projectName: 'Launch' }, options: { exactName: true } })]);
    expect(calls.files[0]!.bytes.toString()).toBe('# Notes');
    expect(beforeFileWrite).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      homepage: { documentId: result.projectId, mode: 'markdown' },
      pages: [{ title: 'Brief', documentId: 'doc-1' }, { title: 'Site', documentId: 'doc-2' }],
      tasks: [{ title: 'Kickoff', viewId: viewId('kanban'), rowId: 'row-1' }, { title: 'Build', viewId: viewId('gantt'), rowId: 'row-2' }],
      files: [{ name: 'notes.md', size: 7, projectId: result.projectId }],
    });
  });

  it('refuses starter files outside a local bot chat before creating the project', async () => {
    const { run, state, calls } = await fixture();
    await expect(run(setup)).rejects.toThrow(/local bot chat/);
    expect(state.creates).toHaveLength(0);
    expect(calls.pages).toHaveLength(0);
  });

  it('keeps duplicate-name protection: nothing else is created for an existing name', async () => {
    const { run, state, calls, written } = await fixture();
    const result = await run({ ...setup, name: 'Existing project' }, { botId: 'scout' });
    expect(result).toMatchObject({ created: false, duplicate: true, existingProjects: [{ projectId: 'existing' }] });
    expect(state.creates).toHaveLength(0);
    expect([calls.pages.length, written.length, calls.files.length]).toEqual([0, 0, 0]);
  });

  it('reports the created project with its homepage and skips the other parts when a view fails', async () => {
    const { run, state, calls, written } = await fixture();
    state.fail = event => event === 'CreateView' && state.creates.length === 2 ? ErrorCode.InvalidRequest : undefined;
    const result = await run({ name: 'Partial', views: ['kanban', 'gantt'], homepage: setup.homepage, pages: [{ title: 'Brief', mode: 'markdown' }], tasks: [{ title: 'One' }] }) as Record<string, unknown> & { projectId: string };
    expect(result).toMatchObject({ created: true, partial: true, views: [{ kind: 'kanban' }], homepage: { documentId: result.projectId, mode: 'markdown' }, notAttempted: [{ step: 'page', item: 'Brief' }, { step: 'task', item: 'One' }] });
    expect(String(result.message)).toMatch(/not created/);
    expect([calls.pages.length, written.length]).toEqual([0, 0]);
  });

  it('never writes the homepage over the root page after the project appears', async () => {
    const { run, state, request } = await fixture();
    // The owner edits the new root page while the setup is still adding views and pages.
    let ownerEdit = false;
    state.fail = event => { if (event === 'CreateView' && state.creates.length === 1) ownerEdit = true; return undefined; };
    const result = await run({ name: 'Raced', views: ['kanban'], homepage: { mode: 'interactive', content: 'root = Root([Text("Home")])' }, pages: [{ title: 'Brief', mode: 'markdown' }] }) as Record<string, unknown> & { projectId: string };
    expect(ownerEdit).toBe(true);
    expect(result).toMatchObject({ created: true, homepage: { documentId: result.projectId, mode: 'interactive' } });
    expect(result.partial).toBeUndefined();
    const root = state.creates[0]!;
    expect(root.oneOfViewId.value).toBe(result.projectId);
    expect(readHyperDocumentFromData(fromBinary(DocumentDataPBSchema, root.initialData)).openui).toBe('root = Root([Text("Home")])');
    expect(hyperDocumentViewExtra(create(ViewPBSchema, { oneOfExtra: root.oneOfExtra })).mode).toBe('interactive');
    // No document write reached the core after the create: the owner's edit is never replaced.
    const events = vi.mocked(request).mock.calls.map(([event]) => event);
    expect(events.filter(event => /Document|ApplyAction|CreateText/.test(event))).toEqual([]);
  });
});

describe('hyperBotsScaffoldProject', () => {
  const base = { created: true, projectId: 'project', name: 'Launch', views: [{ viewId: 'board', kind: 'kanban' }, { viewId: 'gantt', kind: 'gantt' }] };
  const input: HyperBotsScaffoldInput = {
    name: 'Launch', views: ['kanban', 'gantt'],
    homepage: { mode: 'markdown', content: 'Home' },
    pages: [{ title: 'One', mode: 'markdown', content: '' }, { title: 'Two', mode: 'markdown', content: '' }, { title: 'Three', mode: 'markdown', content: '' }],
    tasks: [{ title: 'A' }, { title: 'B', startDate: '2026-12-01' }, { title: 'C' }],
    files: [{ name: 'readme.txt', format: 'txt', text: 'hello' }],
  };
  const steps = (createTask: HyperBotsScaffoldSteps['createTask'] = async () => ({ task: { rowId: 'row' } })) => {
    const createProject = vi.fn(async () => ({ ...base }));
    return { createProject, createTask: vi.fn(createTask), confirmProject: vi.fn(async (_projectId: string) => {}) };
  };

  it('returns the plain project result when no setup parts are requested', async () => {
    const plan = steps();
    expect(await hyperBotsScaffoldProject({ name: 'Plain' }, signal, {}, undefined, plan)).toEqual(base);
    expect(plan.createTask).not.toHaveBeenCalled();
  });

  it('continues past a certain failure and reports it without retrying', async () => {
    const { deps, calls } = fakeDeps({ createPage: title => { if (title === 'Two') throw new HyperBotsToolError('refused', 'Page rejected'); } });
    const plan = steps();
    const result = await hyperBotsScaffoldProject(input, signal, deps, { botId: 'scout' }, plan);
    expect(calls.pages.map(item => item.title)).toEqual(['One', 'Two', 'Three']);
    expect(plan.createTask).toHaveBeenCalledTimes(3);
    expect(calls.files).toHaveLength(1);
    expect(result).toMatchObject({
      partial: true,
      pages: [{ title: 'One' }, { title: 'Three' }],
      tasks: [{ title: 'A', viewId: 'board' }, { title: 'B', viewId: 'gantt' }, { title: 'C', viewId: 'board' }],
      failed: [{ step: 'page', item: 'Two', outcome: 'failed', error: 'Page rejected' }],
    });
    expect(result.notAttempted).toBeUndefined();
    expect(result.message).toMatch(/do not repeat this call/);
  });

  it('stops after an uncertain outcome and lists what was not attempted', async () => {
    const { deps, calls } = fakeDeps();
    const plan = steps(async task => { if (task.title === 'B') throw new Error('Connection lost after request'); return { task: { rowId: `row-${task.title}` } }; });
    const result = await hyperBotsScaffoldProject(input, signal, deps, { botId: 'scout' }, plan);
    expect(plan.createProject).toHaveBeenCalledTimes(1);
    expect(plan.createTask).toHaveBeenCalledTimes(2);
    expect(calls.files).toHaveLength(0);
    expect(result).toMatchObject({
      partial: true,
      pages: [{ title: 'One' }, { title: 'Two' }, { title: 'Three' }],
      tasks: [{ title: 'A', rowId: 'row-A' }],
      failed: [{ step: 'task', item: 'B', outcome: 'unknown' }],
      notAttempted: [{ step: 'task', item: 'C' }, { step: 'file', item: 'readme.txt' }],
    });
  });

  it('treats a file save that could not roll back as uncertain', async () => {
    const { deps } = fakeDeps({ createFile: () => { throw new Error('The file could not be saved and could not roll back.'); } });
    const result = await hyperBotsScaffoldProject({ name: 'A', files: input.files }, signal, deps, { botId: 'scout' }, steps());
    expect(result).toMatchObject({ partial: true, failed: [{ step: 'file', item: 'readme.txt', outcome: 'unknown' }] });
  });

  it('signs a Word starter file with the bot name (ledger N34)', async () => {
    const { deps, calls } = fakeDeps();
    const files: HyperBotsScaffoldInput['files'] = [{ name: 'brief.docx', format: 'docx', blocks: [{ type: 'paragraph', text: 'Hello' }] }];
    await hyperBotsScaffoldProject({ name: 'A', files }, signal, deps, { botId: 'scout', botName: 'Scout' }, steps());
    const core = await (await JSZip.loadAsync(calls.files[0]!.bytes)).file('docProps/core.xml')!.async('string');
    expect(core).toContain('<dc:creator>Scout</dc:creator>');
  });

  it('checks page content and generates files before the project exists', async () => {
    const invalid = fakeDeps({ checkContent: mode => { if (mode === 'interactive') throw new HyperBotsToolError('args', 'Invalid OpenUI'); } });
    const plan = steps();
    await expect(hyperBotsScaffoldProject({ name: 'A', pages: [{ title: 'Dash', mode: 'interactive', content: 'nope' }] }, signal, invalid.deps, undefined, plan)).rejects.toThrow('Invalid OpenUI');
    await expect(hyperBotsScaffoldProject({ name: 'A', homepage: { mode: 'markdown', content: 'x' } }, signal, {}, undefined, plan)).rejects.toThrow(/unavailable/);
    await expect(hyperBotsScaffoldProject({ name: 'A', files: input.files }, signal, fakeDeps().deps, undefined, plan)).rejects.toThrow(/local bot chat/);
    await expect(hyperBotsScaffoldProject({ name: 'A', files: [{ name: 'bad.json', format: 'json', text: '{nope' }] }, signal, fakeDeps().deps, { botId: 'scout' }, plan)).rejects.toThrow(/bad\.json.*Nothing was created/s);
    expect(plan.createProject).not.toHaveBeenCalled();
  });
});

describe('hypertask_create_project created-with-issue and uncertain items', () => {
  const base = { created: true, projectId: 'project', name: 'Launch', views: [{ viewId: 'board', kind: 'kanban' }] };
  const steps = () => ({ createProject: vi.fn(async () => ({ ...base })), createTask: vi.fn(async () => ({ task: { rowId: 'row' } })), confirmProject: vi.fn(async (_projectId: string) => {}) });
  const pages: HyperBotsScaffoldInput['pages'] = [{ title: 'One', mode: 'markdown', content: '' }, { title: 'Two', mode: 'markdown', content: '' }, { title: 'Three', mode: 'markdown', content: '' }];

  it('lists a page whose icon was refused as created with an issue, never as failed, and goes on', async () => {
    const { deps, calls } = fakeDeps({ createPage: title => title === 'Two' ? { step: 'icon', outcome: 'failed', error: 'No permission' } : undefined });
    const result = await hyperBotsScaffoldProject({ name: 'Launch', pages }, signal, deps, undefined, steps());
    expect(calls.pages).toHaveLength(3);
    expect(result).toMatchObject({
      partial: true, failed: [],
      pages: [{ title: 'One' }, { title: 'Two', documentId: 'doc-2', issue: 'icon' }, { title: 'Three' }],
      issues: [{ step: 'page', item: 'Two', documentId: 'doc-2', unfinished: 'icon', outcome: 'failed', error: 'No permission' }],
    });
    expect(result.message).toMatch(/instead of creating them again/);
  });

  it('stops after a page step with an unknown outcome, keeping the page as created', async () => {
    const { deps, calls } = fakeDeps({ createPage: title => title === 'One' ? { step: 'content', outcome: 'unknown', error: 'Timed out' } : undefined });
    const result = await hyperBotsScaffoldProject({ name: 'Launch', pages }, signal, deps, undefined, steps());
    expect(calls.pages).toHaveLength(1);
    expect(result).toMatchObject({ pages: [{ title: 'One', documentId: 'doc-1' }], issues: [{ item: 'One', outcome: 'unknown' }], notAttempted: [{ item: 'Two' }, { item: 'Three' }] });
  });

  it('reports the requested document ID of a page create whose reply never came', async () => {
    const { deps } = fakeDeps({ createPage: title => { if (title === 'One') throw new HyperBotsToolError('transport', 'Timed out', { documentId: 'requested-id', uncertain: true }); } });
    const result = await hyperBotsScaffoldProject({ name: 'Launch', pages }, signal, deps, undefined, steps());
    expect(result).toMatchObject({ failed: [{ step: 'page', item: 'One', outcome: 'unknown', documentId: 'requested-id' }], notAttempted: [{ item: 'Two' }, { item: 'Three' }] });
  });

  it('rechecks the project right before each file and saves under the exact approved name', async () => {
    const files: HyperBotsScaffoldInput['files'] = [{ name: 'a.txt', format: 'txt', text: 'a' }, { name: 'b.txt', format: 'txt', text: 'b' }];
    const { deps, calls } = fakeDeps();
    const plan = steps();
    const order: string[] = [];
    plan.confirmProject.mockImplementation(async () => { order.push('confirm'); });
    const result = await hyperBotsScaffoldProject({ name: 'Launch', files }, signal, deps, { botId: 'scout', beforeFileWrite: () => order.push('write') }, plan);
    expect(order).toEqual(['confirm', 'write', 'confirm', 'write']);
    expect(plan.confirmProject).toHaveBeenCalledWith('project');
    expect(calls.files.map(file => file.options)).toEqual([{ exactName: true }, { exactName: true }]);
    expect(result.partial).toBeUndefined();

    // A trashed project or a changed workspace: the file is a reported failure and nothing is written.
    const second = fakeDeps();
    const refused = steps();
    refused.confirmProject.mockRejectedValue(new HyperBotsToolError('refused', 'The HyperTask workspace changed.'));
    const failedResult = await hyperBotsScaffoldProject({ name: 'Launch', files: files.slice(0, 1) }, signal, second.deps, { botId: 'scout' }, refused);
    expect(second.calls.files).toEqual([]);
    expect(failedResult).toMatchObject({ partial: true, failed: [{ step: 'file', item: 'a.txt', outcome: 'failed', error: 'The HyperTask workspace changed.' }] });
  });

  it('fails a starter file whose name is already taken instead of saving a renamed copy', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hyper-scaffold-files-'));
    try {
      const workspace = new HyperBotWorkspace(root);
      const scope = { kind: 'project' as const, projectId: randomUUID() };
      workspace.createInScope(scope, 'notes.md', Buffer.from('# Owner'), 'text');
      // Existing callers keep their numbered copy.
      expect(workspace.createInScope(scope, 'notes.md', Buffer.from('# Copy'), 'text').name).toBe('notes (2).md');
      expect(() => workspace.createInScope(scope, 'notes.md', Buffer.from('# Bot'), 'text', undefined, { exactName: true })).toThrow(/already exists/);
      expect(() => workspace.createInScope(scope, 'NOTES.md', Buffer.from('# Bot'), 'text', undefined, { exactName: true })).toThrow(/already exists/);
      const result = await hyperBotsScaffoldProject({ name: 'Launch', files: [{ name: 'notes.md', format: 'md', text: '# Bot' }] }, signal, { workspace }, { botId: 'scout' },
        { ...steps(), createProject: vi.fn(async () => ({ ...base, projectId: scope.projectId })) });
      expect(result).toMatchObject({ partial: true, failed: [{ step: 'file', item: 'notes.md', outcome: 'failed', error: expect.stringMatching(/already exists/) }] });
      expect(workspace.listScope(scope).map(file => file.name).sort()).toEqual(['notes (2).md', 'notes.md']);
      expect(workspace.readInScope(scope, 'notes.md').toString()).toBe('# Owner');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('refuses a starter file when the project was trashed before the write', async () => {
    const { run, state, calls } = await fixture();
    // The project leaves the view list (trash) once the setup reaches its files.
    state.fail = event => {
      if (event === 'GetAllViews' && state.creates.length >= 2 && calls.pages.length) state.views = state.views.filter(item => item.parentViewId === 'workspace' || item.id === 'existing');
      return undefined;
    };
    const result = await run({ name: 'Trashed', views: ['kanban'], pages: [{ title: 'Brief', mode: 'markdown' }], files: [{ name: 'notes.md', format: 'md', text: '# Notes' }] }, { botId: 'scout' });
    expect(calls.files).toEqual([]);
    expect(result).toMatchObject({ partial: true, failed: [{ step: 'file', item: 'notes.md', outcome: 'failed', error: expect.stringMatching(/trash/) }] });
  });
});

describe('hypertask_create_project approval limits', () => {
  /** The largest setup the schema accepts for starter tasks, with every other part present too. */
  const maxSetup = () => ({
    name: 'N'.repeat(150), description: undefined, views: ['kanban', 'gantt', 'calendar', 'grid'], icon: '🚀',
    homepage: { mode: 'markdown', content: 'h'.repeat(HYPER_BOTS_SCAFFOLD_LIMITS.pageContent) },
    pages: Array.from({ length: HYPER_BOTS_SCAFFOLD_LIMITS.pages }, (_, index) => ({ title: `${index}`.padEnd(150, 'p'), mode: 'markdown', content: '', icon: '📄' })),
    tasks: Array.from({ length: HYPER_BOTS_SCAFFOLD_LIMITS.tasks }, (_, index) => ({
      title: `${index}`.padEnd(300, 't'), status: 's'.repeat(100), view: 'gantt', startDate: '2026-12-01', endDate: '2026-12-31',
      assignees: Array.from({ length: 10 }, (_, person) => ({ name: `${person}`.padEnd(150, 'n'), email: `${'e'.repeat(60)}${index}x${person}@${'d'.repeat(60)}.example.com` })),
    })),
    files: Array.from({ length: HYPER_BOTS_SCAFFOLD_LIMITS.files }, (_, index) => ({ name: `${index}`.padEnd(120, 'f') + '.md', format: 'md', text: 'x' })),
  });

  it('splits a maximum-size task list over card rows the store keeps, so the pending approval survives a reload', async () => {
    const { tool, tasks } = await fixture();
    const args = tool.parse(maxSetup()) as Parameters<typeof tasks.bindCreateProject>[0];
    const card = (await tasks.bindCreateProject(args, signal)).card!;
    const taskRows = card.filter(row => row.label.startsWith('Starter tasks'));
    expect(taskRows.length).toBeGreaterThan(1);
    expect(taskRows.map(row => row.label)[0]).toMatch(/^Starter tasks 1–\d+ of 30$/);
    expect(taskRows.flatMap(row => row.value.split('\n'))).toHaveLength(30);
    expect(card.length).toBeLessThanOrEqual(40);
    for (const row of card) expect(row.value.length, row.label).toBeLessThanOrEqual(20_000);

    const root = mkdtempSync(join(tmpdir(), 'hyper-scaffold-card-'));
    try {
      const file = join(root, 'state.json');
      const store = new HyperBotsStore(file);
      const runRow = store.createRun({ roomId: 'dm-scout', botId: 'scout', triggerMessageId: 'm1', model: 'model', transcript: [{ role: 'user', content: 'Set up the project' }] });
      const { approval } = store.createApproval({ runId: runRow.id, roomId: 'dm-scout', botId: 'scout', toolCallId: 'call-1', tool: 'hypertask_create_project', access: 'write', args, summary: 'Set up project', status: 'pending', decidedBy: null, card });
      const reloaded = new HyperBotsStore(file).getApproval(approval.id)!;
      expect(reloaded.status).toBe('pending');
      expect(reloaded.card).toEqual(card);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('hypertask_create_project assignee verification', () => {
  it('exposes starter-task assignee emails so the runtime verifies them like other recipients', async () => {
    const { tool } = await fixture();
    expect(tool.emails!(tool.parse(setup))).toEqual(['member@example.com']);
    expect(tool.emails!(tool.parse({ name: 'Plain' }))).toEqual([]);
  });
});

describe('HyperBotsProjectTasks.projectRef', () => {
  it('reads the project with GetView: its current name, and null when access is refused', async () => {
    const { tasks, request, state } = await fixture();
    const mock = vi.mocked(request);
    const original = mock.getMockImplementation()!;
    mock.mockImplementation(async (event, payload) => event === 'GetView' && fromBinary(ViewIdPBSchema, payload).value === 'existing'
      ? ok(ViewPBSchema, { ...state.views.find(item => item.id === 'existing')!, name: 'Renamed project' }) : original(event, payload));
    expect(await tasks.projectRef('existing', signal)).toEqual({ id: 'existing', name: 'Renamed project' });
    expect(mock.mock.calls.some(([event]) => event === 'GetView')).toBe(true);
    mock.mockImplementation(original);
    state.fail = event => event === 'GetView' ? ErrorCode.NotEnoughPermissions : undefined;
    expect(await tasks.projectRef('existing', signal)).toBeNull();
    expect(await tasks.projectRef('space', signal)).toBeNull();
  });
});
