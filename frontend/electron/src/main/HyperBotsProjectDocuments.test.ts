// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';
import { describe, expect, it, vi } from 'vitest';
import {
  buildHyperDocumentInitialData,
  hyperDocumentDefaultPayload,
  hyperDocumentViewExtra,
  readHyperDocumentFromData,
} from '@shared/HyperDocumentModel';
import { HYPER_BOTS_DEFAULT_SETTINGS, HYPER_BOTS_TOOLS, hyperBotsToolPolicy, hyperBotsWithProjectDocuments, type HyperBotsSettings, type HyperBotsToolName } from '@shared/HyperBots';
import { HYPER_DOCUMENT_PROJECT_TOOL_SPECS } from '@shared/HyperDocumentProjectToolSpecs';
import { hyperOpenUiDocumentPrompt } from '@shared/HyperOpenUiSpec';
import { randomUUID } from 'node:crypto';
import {
  ApplyActionPayloadPBSchema,
  BlockActionTypePB,
  CloseDocumentPayloadPBSchema,
  DocumentDataPBSchema,
  OpenDocumentPayloadPBSchema,
  TextDeltaPayloadPBSchema,
  type DocumentDataPB,
} from '@shared/protobuf/hyper-document/entities_pb';
import { ErrorCode } from '@shared/protobuf/hyper-error/code_pb';
import { HyperErrorSchema } from '@shared/protobuf/hyper-error/errors_pb';
import { UpdateViewIconPayloadPBSchema } from '@shared/protobuf/hyper-folder/icon_pb';
import {
  CreateViewPayloadPBSchema,
  RepeatedViewPBSchema,
  UpdateViewPayloadPBSchema,
  ViewIdPBSchema,
  ViewLayoutPB,
  ViewPBSchema,
  type ViewPB,
} from '@shared/protobuf/hyper-folder/view_pb';
import { WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { AuthTypePB, WorkspaceTypePB } from '@shared/protobuf/hyper-user/workspace_pb';
import { hyperBotsReadIdentity } from './HyperBotsHub';
import type { HyperBotsProjectRequest } from './HyperBotsProjectCore';
import { HyperBotsTools } from './HyperBotsConnectors';
import type { HyperBotsEngine } from './HyperBotsEngine';
import { HyperBotsRuntime, HyperBotsToolError, hyperBotsStoredResult } from './HyperBotsRuntime';
import { HyperBotsStore, type HyperBotsChatMessage } from './HyperBotsStore';
import {
  HYPER_BOTS_DOCUMENT_GUIDE_SECTION_MAX,
  HYPER_BOTS_PROJECT_DOCUMENT_OPENUI,
  HYPER_BOTS_PROJECT_DOCUMENT_TOOLS,
  HyperBotsProjectDocuments,
  hyperBotsProjectDocumentGuide,
  hyperBotsProjectDocumentGuideSections,
  hyperBotsProjectDocumentTools,
  type HyperBotsProjectDocumentsOptions,
} from './HyperBotsProjectDocuments';
import { Status } from './core/protocol';

const signal = new AbortController().signal;
const ok = <D extends DescMessage>(schema: D, value: MessageInitShape<D>) => ({
  status: Status.Ok,
  payload: toBinary(schema, create(schema, value)),
});
const empty = () => ({ status: Status.Ok, payload: new Uint8Array() });
const failed = (code: ErrorCode, msg = 'error') => ({
  ...ok(HyperErrorSchema, { code, msg }),
  status: Status.Err,
});

function makeView(
  id: string,
  name: string,
  parentViewId: string,
  extra?: object,
  layout = ViewLayoutPB.Document,
  locked = false,
): ViewPB {
  return create(ViewPBSchema, {
    id,
    name,
    parentViewId,
    layout,
    ...(extra ? { oneOfExtra: { case: 'extra', value: JSON.stringify(extra) } } : {}),
    ...(locked ? { oneOfIsLocked: { case: 'isLocked', value: true } } : {}),
  });
}

function makeEmptyDoc(text = ''): DocumentDataPB {
  return create(DocumentDataPBSchema, {
    pageId: 'page_0',
    blocks: {
      page_0: { id: 'page_0', ty: 'page', data: '{}', parentId: '', childrenId: 'c_root' },
      p_0: {
        id: 'p_0',
        ty: 'paragraph',
        data: '{}',
        parentId: 'page_0',
        childrenId: 'c_p0',
        oneOfExternalId: { case: 'externalId', value: 't_0' },
        oneOfExternalType: { case: 'externalType', value: 'text' },
      },
    },
    meta: {
      childrenMap: { c_root: { children: ['p_0'] }, c_p0: { children: [] } },
      textMap: { t_0: JSON.stringify([{ insert: text }]) },
    },
  });
}

function applyActionsToMockDoc(doc: DocumentDataPB, payload: ReturnType<typeof fromBinary<typeof ApplyActionPayloadPBSchema>>) {
  const page = doc.blocks[doc.pageId]!;
  const childrenMap = doc.meta!.childrenMap;
  for (const action of payload.actions) {
    const p = action.payload;
    const block = p?.oneOfBlock.case === 'block' ? p.oneOfBlock.value : undefined;
    if (!block) continue;
    const parentId = p?.oneOfParentId.case === 'parentId' ? p.oneOfParentId.value : block.parentId || page.id;
    const parent = doc.blocks[parentId] ?? page;
    const list = childrenMap[parent.childrenId]?.children ?? [];
    if (!childrenMap[parent.childrenId]) {
      childrenMap[parent.childrenId] = create(DocumentDataPBSchema).meta?.childrenMap[''] ?? { $typeName: 'ChildrenPB', children: list };
    }

    if (action.action === BlockActionTypePB.Insert) {
      doc.blocks[block.id] = block;
      const prevId = p?.oneOfPrevId.case === 'prevId' ? p.oneOfPrevId.value : undefined;
      if (prevId) {
        const idx = list.indexOf(prevId);
        if (idx >= 0) list.splice(idx + 1, 0, block.id);
        else list.push(block.id);
      } else {
        list.unshift(block.id);
      }
      childrenMap[parent.childrenId]!.children = list;
    } else if (action.action === BlockActionTypePB.Update) {
      doc.blocks[block.id] = block;
    } else if (action.action === BlockActionTypePB.Delete) {
      delete doc.blocks[block.id];
      childrenMap[parent.childrenId]!.children = list.filter((id) => id !== block.id);
    }
  }
}

async function fixture(options: HyperBotsProjectDocumentsOptions = {}) {
  const profile = create(UserProfilePBSchema, {
    id: 1n,
    email: 'owner@example.com',
    name: 'Owner',
    userAuthType: AuthTypePB.Local,
    workspaceType: WorkspaceTypePB.LocalW,
  });

  const projectRootDoc = makeEmptyDoc('Initial project summary');
  const childDoc = buildHyperDocumentInitialData(
    hyperDocumentDefaultPayload('markdown', { markdown: '# Architecture\n\nDetails here.' }),
  );

  const state = {
    workspaceId: 'ws-1',
    views: [
      makeView('space-1', 'Workspace Space', 'ws-1', { is_space: true }),
      makeView('general', 'General', 'space-1', { hyper_general_project: true }),
      makeView('proj-1', 'Apollo Launch', 'space-1'),
      makeView('doc-child', 'Architecture', 'proj-1', { hyper_doc_mode: 'markdown', hyper_doc_markdown_view: 'plain' }),
      makeView('board-1', 'Hyper-Kanban', 'proj-1', undefined, ViewLayoutPB.Board),
      makeView('proj-locked', 'Frozen Project', 'space-1', undefined, ViewLayoutPB.Document, true),
    ] as ViewPB[],
    docs: new Map<string, DocumentDataPB>([
      ['proj-1', projectRootDoc],
      ['doc-child', childDoc],
      ['proj-locked', makeEmptyDoc('Locked')],
    ]),
    opened: new Set<string>(),
    closed: [] as string[],
    icons: [] as Array<{ viewId: string; emoji: string }>,
    applyCount: 0,
  };

  const request: HyperBotsProjectRequest = vi.fn(async (event, payload) => {
    switch (event) {
      case 'GetUserProfile':
        return ok(UserProfilePBSchema, profile);
      case 'GetCurrentWorkspaceSetting':
        return ok(WorkspaceLatestPBSchema, { workspaceId: state.workspaceId });
      case 'GetAllViews':
        return ok(RepeatedViewPBSchema, { items: state.views });
      case 'GetView': {
        const id = fromBinary(ViewIdPBSchema, payload).value;
        const found = state.views.find((v) => v.id === id);
        return found ? ok(ViewPBSchema, found) : failed(ErrorCode.RecordNotFound);
      }
      case 'CreateView': {
        const args = fromBinary(CreateViewPayloadPBSchema, payload);
        const id = args.oneOfViewId.case === 'viewId' ? args.oneOfViewId.value : `view-${state.views.length + 1}`;
        const created = create(ViewPBSchema, {
          id,
          name: args.name,
          parentViewId: args.parentViewId,
          layout: args.layout,
          oneOfExtra: args.oneOfExtra,
        });
        state.views.push(created);
        if (args.initialData.length > 0) {
          state.docs.set(id, fromBinary(DocumentDataPBSchema, args.initialData));
        } else {
          state.docs.set(id, makeEmptyDoc());
        }
        return ok(ViewPBSchema, created);
      }
      case 'UpdateView': {
        const args = fromBinary(UpdateViewPayloadPBSchema, payload);
        const target = state.views.find((v) => v.id === args.viewId);
        if (!target) return failed(ErrorCode.RecordNotFound);
        if (args.oneOfName.case === 'name') target.name = args.oneOfName.value;
        if (args.oneOfExtra.case === 'extra') target.oneOfExtra = args.oneOfExtra;
        return empty();
      }
      case 'UpdateViewIcon': {
        const args = fromBinary(UpdateViewIconPayloadPBSchema, payload);
        if (args.oneOfIcon.case === 'icon') {
          state.icons.push({ viewId: args.viewId, emoji: args.oneOfIcon.value.value });
        }
        return empty();
      }
      case 'GetDocumentData': {
        const { documentId } = fromBinary(OpenDocumentPayloadPBSchema, payload);
        const doc = state.docs.get(documentId);
        return doc ? ok(DocumentDataPBSchema, doc) : failed(ErrorCode.RecordNotFound);
      }
      case 'OpenDocument': {
        const { documentId } = fromBinary(OpenDocumentPayloadPBSchema, payload);
        const doc = state.docs.get(documentId);
        if (!doc) return failed(ErrorCode.RecordNotFound);
        state.opened.add(documentId);
        return ok(DocumentDataPBSchema, doc);
      }
      case 'CloseDocument': {
        const { documentId } = fromBinary(CloseDocumentPayloadPBSchema, payload);
        state.opened.delete(documentId);
        state.closed.push(documentId);
        return empty();
      }
      case 'CreateText': {
        const args = fromBinary(TextDeltaPayloadPBSchema, payload);
        const doc = state.docs.get(args.documentId);
        if (!doc || !state.opened.has(args.documentId)) return failed(ErrorCode.InvalidRequest);
        if (args.oneOfDelta.case === 'delta') {
          doc.meta!.textMap[args.textId] = args.oneOfDelta.value;
        }
        return empty();
      }
      case 'ApplyAction': {
        const args = fromBinary(ApplyActionPayloadPBSchema, payload);
        const doc = state.docs.get(args.documentId);
        if (!doc || !state.opened.has(args.documentId)) return failed(ErrorCode.InvalidRequest);
        applyActionsToMockDoc(doc, args);
        state.applyCount += 1;
        return empty();
      }
      default:
        throw new Error(`Unexpected event ${event}`);
    }
  });

  const identity = await hyperBotsReadIdentity(request);
  const service = new HyperBotsProjectDocuments(request, identity!.key, options);
  const tools = hyperBotsProjectDocumentTools(service);
  const tool = (name: string) => tools.find((item) => item.name === name)!;
  const invoke = async (name: string, input: unknown) => {
    const t = tool(name);
    const parsed = t.parse(input);
    const bound = await t.bind!(parsed, signal);
    return t.run(parsed, signal, bound.fingerprint);
  };

  return { state, request, service, tools, tool, invoke };
}

describe('HyperBotsProjectDocuments', () => {
  it('lists project root and child documents while ignoring non-document views', async () => {
    const { invoke } = await fixture();
    const result = (await invoke('hypertask_list_project_documents', { projectId: 'proj-1' })) as {
      projectId: string;
      projectName: string;
      documents: Array<{ documentId: string; title: string; isRoot: boolean; mode: string }>;
    };

    expect(result.projectId).toBe('proj-1');
    expect(result.projectName).toBe('Apollo Launch');
    expect(result.documents).toHaveLength(2);
    expect(result.documents[0]).toMatchObject({ documentId: 'proj-1', title: 'Apollo Launch', isRoot: true, mode: 'markdown' });
    expect(result.documents[1]).toMatchObject({ documentId: 'doc-child', title: 'Architecture', isRoot: false, mode: 'markdown' });
  });

  it('reads both legacy project root documents and structured HyperDocuments', async () => {
    const { invoke } = await fixture();

    const rootRead = (await invoke('hypertask_read_document', { documentId: 'proj-1' })) as Record<string, unknown>;
    expect(rootRead).toMatchObject({
      documentId: 'proj-1',
      projectId: 'proj-1',
      isRoot: true,
      mode: 'markdown',
      markdown: 'Initial project summary',
      plainText: 'Initial project summary',
    });

    const childRead = (await invoke('hypertask_read_document', { documentId: 'doc-child' })) as Record<string, unknown>;
    expect(childRead).toMatchObject({
      documentId: 'doc-child',
      projectId: 'proj-1',
      isRoot: false,
      title: 'Architecture',
      markdown: '# Architecture\n\nDetails here.',
    });
  });

  it('creates an interactive OpenUI dashboard document inside a project, validates OpenUI, sets icon, and closes cleanly', async () => {
    const validateOpenUi = vi.fn((code: string) => ({
      valid: code.includes('Root('),
      errors: code.includes('Root(') ? [] : ['Missing Root statement'],
    }));
    const { invoke, state } = await fixture({ validateOpenUi });

    // Rejects invalid OpenUI during bind/create
    await expect(
      invoke('hypertask_create_document', {
        projectId: 'proj-1',
        title: 'Broken Dashboard',
        mode: 'interactive',
        content: 'not valid openui',
      }),
    ).rejects.toThrow('Missing Root statement');

    // Accepts valid OpenUI dashboard
    const created = (await invoke('hypertask_create_document', {
      projectId: 'proj-1',
      title: 'Executive Dashboard',
      mode: 'interactive',
      content: 'root = Root([Heading("Apollo KPIs", 1), Metric("Velocity", "92%")])',
      icon: '📊',
    })) as { created: boolean; documentId: string; mode: string; title: string };

    expect(created.created).toBe(true);
    expect(created.mode).toBe('interactive');
    expect(created.title).toBe('Executive Dashboard');
    expect(validateOpenUi).toHaveBeenCalled();
    expect(state.closed).toContain(created.documentId);
    expect(state.icons).toContainEqual({ viewId: created.documentId, emoji: '📊' });

    // Verify stored CRDT payload matches
    const storedDoc = state.docs.get(created.documentId)!;
    const restored = readHyperDocumentFromData(storedDoc);
    expect(restored.mode).toBe('interactive');
    expect(restored.openui).toContain('Apollo KPIs');
  });

  it('updates a project root homepage and appends only where appending cannot replace content, without closing open tabs', async () => {
    const { invoke, state } = await fixture();

    // Edit the project's root homepage into an interactive page
    const updatedRoot = (await invoke('hypertask_update_document', {
      documentId: 'proj-1',
      mode: 'interactive',
      content: 'root = Root([Heading("Apollo Home", 1)])',
    })) as { updated: boolean; isRoot: boolean; mode: string };

    expect(updatedRoot).toMatchObject({ updated: true, isRoot: true, mode: 'interactive' });
    expect(state.applyCount).toBeGreaterThan(0);
    expect(state.closed).not.toContain('proj-1');
    expect(readHyperDocumentFromData(state.docs.get('proj-1')!).openui).toBe(
      'root = Root([Heading("Apollo Home", 1)])',
    );

    // Appending to an interactive page with content is refused before approval and nothing is written: merged
    // statements that reuse a name (root included) would replace the dashboard.
    const applied = state.applyCount;
    for (const content of ['root = Root([Text("Only this")])', 'subtitle = Text("Launch checklist ready")']) {
      await expect(invoke('hypertask_update_document', { documentId: 'proj-1', content, append: true })).rejects.toThrow(/cannot be appended to.*edits/);
    }
    expect(state.applyCount).toBe(applied);
    expect(readHyperDocumentFromData(state.docs.get('proj-1')!).openui).toBe('root = Root([Heading("Apollo Home", 1)])');

    // Update child doc title + append Markdown
    await invoke('hypertask_update_document', {
      documentId: 'doc-child',
      title: 'System Architecture',
      content: '## Security\n\nZero-trust boundaries.',
      append: true,
    });
    const childView = state.views.find((v) => v.id === 'doc-child')!;
    expect(childView.name).toBe('System Architecture');
    expect(readHyperDocumentFromData(state.docs.get('doc-child')!).markdown).toContain('## Security');
  });

  it('refuses appending to an HTML page with content but appends to empty HTML and interactive pages', async () => {
    const { invoke, state } = await fixture();
    const html = (await invoke('hypertask_create_document', { projectId: 'proj-1', title: 'Site', mode: 'html', content: '<main><h1>Site</h1></main>' })) as { documentId: string };
    await expect(invoke('hypertask_update_document', { documentId: html.documentId, content: '<section>More</section>', append: true })).rejects.toThrow(/HTML pages with content cannot be appended to/);
    expect(readHyperDocumentFromData(state.docs.get(html.documentId)!).html).toBe('<main><h1>Site</h1></main>');

    const emptyHtml = (await invoke('hypertask_create_document', { projectId: 'proj-1', title: 'Blank site', mode: 'html' })) as { documentId: string };
    await invoke('hypertask_update_document', { documentId: emptyHtml.documentId, content: '<h1>First</h1>', append: true });
    expect(readHyperDocumentFromData(state.docs.get(emptyHtml.documentId)!).html).toBe('<h1>First</h1>');

    const emptyDash = (await invoke('hypertask_create_document', { projectId: 'proj-1', title: 'Blank dash', mode: 'interactive' })) as { documentId: string };
    await invoke('hypertask_update_document', { documentId: emptyDash.documentId, content: 'root = Root([Text("First")])', append: true });
    expect(readHyperDocumentFromData(state.docs.get(emptyDash.documentId)!).openui).toBe('root = Root([Text("First")])');
  });

  it('refuses General, non-document views, locked projects, and tampered approval fingerprints', async () => {
    const { invoke, tool } = await fixture();

    await expect(invoke('hypertask_list_project_documents', { projectId: 'general' })).rejects.toThrow('General');
    await expect(invoke('hypertask_read_document', { documentId: 'board-1' })).rejects.toThrow('not a Document');
    await expect(
      invoke('hypertask_create_document', { projectId: 'proj-locked', title: 'Blocked', mode: 'markdown', content: 'x' }),
    ).rejects.toThrow('locked');
    await expect(
      invoke('hypertask_update_document', { documentId: 'proj-locked', content: 'blocked' }),
    ).rejects.toThrow('locked');

    // Tampered fingerprint refused
    const createTool = tool('hypertask_create_document');
    const args = createTool.parse({ projectId: 'proj-1', title: 'Spec', mode: 'markdown', content: '# Spec' });
    await expect(createTool.run(args, signal, 'bad-fingerprint')).rejects.toThrow('changed since approval');
  });
});

describe('HyperBotsProjectDocuments wiring', () => {
  it('registers every document tool in the shared tool catalog with matching access', async () => {
    const { tools } = await fixture();
    expect(tools.map((item) => item.name)).toEqual([...HYPER_BOTS_PROJECT_DOCUMENT_TOOLS]);
    for (const item of tools) {
      expect(HYPER_BOTS_TOOLS[item.name]).toMatchObject({ access: item.access, group: 'hypertask-projects' });
    }
    expect(HYPER_BOTS_TOOLS.hypertask_create_document.access).toBe('write');
    expect(HYPER_BOTS_TOOLS.hypertask_update_document).toMatchObject({ access: 'write', requiresExplicitAllow: true });
    expect(() => new HyperBotsTools(tools)).not.toThrow();
  });

  it('approves creating pages by the write policy and editing pages only with an explicit allow', () => {
    const settings: HyperBotsSettings = { ...HYPER_BOTS_DEFAULT_SETTINGS, permissionLevel: 'full' };
    const bot = { ...HYPER_BOTS_DEFAULT_SETTINGS.bots[0]!, permissionLevel: 'full' as const, toolPolicies: undefined };
    // Full access runs new pages without asking, but an edit can overwrite the owner's writing, so it asks.
    expect(hyperBotsToolPolicy(settings, bot, 'hypertask_create_document')).toBe('allow');
    expect(hyperBotsToolPolicy(settings, bot, 'hypertask_update_document')).toBe('ask');
    // Supervised asks for both.
    const supervised = { ...bot, permissionLevel: 'supervised' as const };
    expect(hyperBotsToolPolicy(settings, supervised, 'hypertask_create_document')).toBe('ask');
    expect(hyperBotsToolPolicy(settings, supervised, 'hypertask_update_document')).toBe('ask');
    // The owner's explicit per-tool choice wins in both directions.
    expect(hyperBotsToolPolicy(settings, { ...supervised, toolPolicies: { hypertask_update_document: 'allow' } }, 'hypertask_update_document')).toBe('allow');
    expect(hyperBotsToolPolicy(settings, { ...bot, toolPolicies: { hypertask_create_document: 'ask' } }, 'hypertask_create_document')).toBe('ask');
  });

  it('gives bots that already use project tools the document tools once, never more write access than they had', () => {
    const legacy: HyperBotsSettings = {
      ...HYPER_BOTS_DEFAULT_SETTINGS,
      projectDocumentsVersion: undefined,
      bots: [
        { ...HYPER_BOTS_DEFAULT_SETTINGS.bots[0]!, tools: ['hypertask_list_projects', 'hypertask_create_task', 'hypertask_update_task'] },
        { ...HYPER_BOTS_DEFAULT_SETTINGS.bots[1]!, tools: ['jira_search_issues'] },
        { id: 'viewer', name: 'Viewer', instructions: '', model: '', tools: ['hypertask_list_projects', 'hypertask_search_tasks'] },
        { id: 'maker', name: 'Maker', instructions: '', model: '', permissionLevel: 'full', tools: ['hypertask_list_projects', 'hypertask_create_task'], toolPolicies: { hypertask_create_task: 'ask' } },
      ],
    };
    const migrated = hyperBotsWithProjectDocuments(legacy);
    expect(migrated.projectDocumentsVersion).toBe(1);
    expect(migrated.bots[0]!.tools).toEqual(['hypertask_list_projects', 'hypertask_create_task', 'hypertask_update_task', ...HYPER_BOTS_PROJECT_DOCUMENT_TOOLS]);
    expect(migrated.bots[1]!.tools).toEqual(['jira_search_issues']);
    // Reading projects gives reading pages only; creating tasks gives creating pages, and an Ask for it carries over.
    expect(migrated.bots[2]!.tools).toEqual(['hypertask_list_projects', 'hypertask_search_tasks', 'hypertask_list_project_documents', 'hypertask_read_document']);
    expect(migrated.bots[3]!.tools).toEqual(['hypertask_list_projects', 'hypertask_create_task', 'hypertask_list_project_documents', 'hypertask_read_document', 'hypertask_create_document']);
    expect(hyperBotsToolPolicy(migrated, migrated.bots[3]!, 'hypertask_create_document')).toBe('ask');
    // An owner who later removes the tools keeps that choice.
    const removed = { ...migrated, bots: [{ ...migrated.bots[0]!, tools: ['hypertask_list_projects'] as HyperBotsToolName[] }, migrated.bots[1]!] };
    expect(hyperBotsWithProjectDocuments(removed)).toBe(removed);
    expect(HYPER_BOTS_DEFAULT_SETTINGS.bots[0]!.tools).toEqual(expect.arrayContaining([...HYPER_BOTS_PROJECT_DOCUMENT_TOOLS]));
  });

  it('lists documents with a compact guide index and serves the guide in sections that fit a tool result', async () => {
    const { invoke } = await fixture(HYPER_BOTS_PROJECT_DOCUMENT_OPENUI);
    const result = (await invoke('hypertask_list_project_documents', { projectId: 'proj-1' })) as {
      authoringGuide: { modes: string; sections: Array<{ section: string; covers: string[] }> };
    };
    expect(JSON.stringify(result).length).toBeLessThan(5_000);
    expect(result.authoringGuide.modes).toContain('"interactive"');
    expect(result.authoringGuide.modes).toContain('"html"');

    const sections = hyperBotsProjectDocumentGuideSections();
    expect(result.authoringGuide.sections.map((item) => item.section)).toEqual(sections.map((item) => item.section));
    const texts: string[] = [];
    for (const { section } of result.authoringGuide.sections) {
      const read = (await invoke('hypertask_read_document', { guideSection: section })) as { text: string; nextSection: string | null };
      expect(JSON.stringify(read).length).toBeLessThan(HYPER_BOTS_DOCUMENT_GUIDE_SECTION_MAX + 1_000);
      texts.push(read.text);
    }
    // Every section together is the complete guide: nothing is dropped or cut.
    expect(texts.join('\n\n')).toBe(hyperBotsProjectDocumentGuide());
    expect(texts.slice(1).join('\n')).toBe(hyperOpenUiDocumentPrompt({ tools: HYPER_DOCUMENT_PROJECT_TOOL_SPECS }));
    const guide = texts.join('\n');
    for (const needle of ['root = Root(', 'project_tasks', 'NavigateView']) expect(guide).toContain(needle);
    await expect(invoke('hypertask_read_document', { guideSection: 'nope' })).rejects.toThrow('Unknown guide section');
    await expect(invoke('hypertask_read_document', { documentId: 'proj-1', guideSection: 'modes' })).rejects.toThrow();
  });

  it('gives a bot turn the complete guide through the runtime without truncation', async () => {
    const { tools } = await fixture(HYPER_BOTS_PROJECT_DOCUMENT_OPENUI);
    const sections = hyperBotsProjectDocumentGuideSections();
    const calls: Array<{ messages: HyperBotsChatMessage[] }> = [];
    const toolMessages = (input: { messages: HyperBotsChatMessage[] }) =>
      input.messages.filter((m) => m.role === 'tool').map((m) => (m as { content: string }).content);
    const engine: HyperBotsEngine = {
      async complete(input) {
        calls.push(structuredClone(input));
        const seen = toolMessages(input).length;
        const message = seen === 0
          ? { role: 'assistant' as const, content: null, tool_calls: [{ id: 'list', type: 'function' as const, function: { name: 'hypertask_list_project_documents', arguments: JSON.stringify({ projectId: 'proj-1' }) } }] }
          : seen === 1
            ? { role: 'assistant' as const, content: null, tool_calls: sections.map(({ section }) => ({ id: `guide-${section}`, type: 'function' as const, function: { name: 'hypertask_read_document', arguments: JSON.stringify({ guideSection: section }) } })) }
            : { role: 'assistant' as const, content: 'Done.' };
        return { message, finishReason: 'stop' };
      },
    };
    const store = new HyperBotsStore(null);
    const runtime = new HyperBotsRuntime({
      store, engine, defaultModel: async () => 'm',
      tools: { get: (name) => tools.find((t) => t.name === name), specs: (names) => names.flatMap((n) => tools.filter((t) => t.name === n).map((t) => ({ type: 'function' as const, function: { name: t.name, description: t.description, parameters: t.parameters } }))) },
    });
    runtime.saveSettings({
      ...HYPER_BOTS_DEFAULT_SETTINGS,
      bots: [{ id: 'scout', name: 'Scout', instructions: 'Write pages.', model: 'm', tools: ['hypertask_list_project_documents', 'hypertask_read_document'], permissionLevel: 'full' }],
      rooms: [{ id: 'ops', name: 'Ops', botIds: ['scout'] }],
    });
    runtime.savePersonalization({ botId: 'scout', revision: runtime.personalization('scout').revision, change: { type: 'mode', mode: 'off' } });
    await runtime.post({ roomId: 'dm-scout', clientMessageId: randomUUID(), text: 'Build a dashboard page.' });
    await runtime.idle();

    const results = toolMessages(calls.at(-1)!).map((content) => (JSON.parse(content) as { untrusted_data: Record<string, unknown> }).untrusted_data);
    expect(results).toHaveLength(1 + sections.length);
    // Each result reaches the model as structured JSON (a result over the cap would arrive as a cut string).
    for (const result of results) expect(typeof result).toBe('object');
    expect(results.slice(1).map((result) => result.text).join('\n\n')).toBe(hyperBotsProjectDocumentGuide());
    expect((results[0]!.authoringGuide as { modes: string }).modes).toBe(sections[0]!.text);
  });

  it('converts the existing content when a bot changes only the mode', async () => {
    const { invoke, state } = await fixture(HYPER_BOTS_PROJECT_DOCUMENT_OPENUI);
    await invoke('hypertask_update_document', { documentId: 'doc-child', mode: 'html' });
    const html = readHyperDocumentFromData(state.docs.get('doc-child')!);
    expect(html.mode).toBe('html');
    expect(html.html).toContain('<h1>Architecture</h1>');
    await invoke('hypertask_update_document', { documentId: 'doc-child', mode: 'interactive' });
    const interactive = readHyperDocumentFromData(state.docs.get('doc-child')!);
    expect(interactive.mode).toBe('interactive');
    expect(interactive.openui).toContain('Architecture');
    expect(HYPER_BOTS_PROJECT_DOCUMENT_OPENUI.validateOpenUi(interactive.openui).valid).toBe(true);
  });

  it('renames a standard document without converting or deleting its blocks', async () => {
    const { invoke, state } = await fixture();
    const before = toBinary(DocumentDataPBSchema, state.docs.get('proj-1')!);
    await invoke('hypertask_update_document', { documentId: 'proj-1', title: 'Apollo Home' });
    expect(state.views.find((v) => v.id === 'proj-1')!.name).toBe('Apollo Home');
    expect(toBinary(DocumentDataPBSchema, state.docs.get('proj-1')!)).toEqual(before);
    expect(state.applyCount).toBe(0);
  });

  it('reports a created page whose icon was refused as created with an issue, and an unconfirmed create with the requested ID', async () => {
    const { invoke, state, request } = await fixture();
    const mock = vi.mocked(request);
    const original = mock.getMockImplementation()!;
    mock.mockImplementation(async (event, payload) => event === 'UpdateViewIcon' ? failed(ErrorCode.NotEnoughPermissions) : original(event, payload));
    const created = (await invoke('hypertask_create_document', { projectId: 'proj-1', title: 'Brief', mode: 'markdown', content: '# Brief', icon: '📄' })) as Record<string, unknown>;
    expect(created).toMatchObject({ created: true, partial: true, documentId: expect.any(String), unfinished: { step: 'icon', outcome: 'failed' } });
    expect(String(created.message)).toMatch(/Do not create it again/);
    expect(state.views.some(view => view.id === created.documentId)).toBe(true);

    // A CreateView whose reply never came is reported with the ID it asked for, as an uncertain outcome.
    mock.mockImplementation(async (event, payload) => event === 'CreateView' ? failed(ErrorCode.ResponseTimeout) : original(event, payload));
    const error = await invoke('hypertask_create_document', { projectId: 'proj-1', title: 'Notes', mode: 'markdown', content: 'x' }).then(() => null, (e: unknown) => e) as HyperBotsToolError;
    expect(error).toBeInstanceOf(HyperBotsToolError);
    expect(error.kind).toBe('transport');
    expect(error.progress).toEqual({ documentId: expect.any(String), uncertain: true });
    expect(error.message).toContain((error.progress as { documentId: string }).documentId);
  });

  it('refuses instead of overwriting when the page changes while the edit is saved', async () => {
    const { invoke, state, request } = await fixture();
    const mock = vi.mocked(request);
    const original = mock.getMockImplementation()!;
    let reads = 0;
    mock.mockImplementation(async (event, payload) => {
      // The owner saves the page between the bot's read and its write.
      if (event === 'OpenDocument' && ++reads === 1) {
        state.docs.set('doc-child', buildHyperDocumentInitialData(hyperDocumentDefaultPayload('markdown', { markdown: '# Owner typed this' })));
      }
      return original(event, payload);
    });
    await expect(invoke('hypertask_update_document', { documentId: 'doc-child', content: '# Bot rewrite' })).rejects.toThrow('changed while');
    expect(readHyperDocumentFromData(state.docs.get('doc-child')!).markdown).toBe('# Owner typed this');
  });

  it('validates interactive pages with the real OpenUI document library before approval', async () => {
    const { invoke, state } = await fixture(HYPER_BOTS_PROJECT_DOCUMENT_OPENUI);
    await expect(invoke('hypertask_create_document', {
      projectId: 'proj-1', title: 'Broken', mode: 'interactive', content: 'title = Heading("No root", 1)',
    })).rejects.toThrow('could not be validated');

    const dashboard = [
      'root = Root([title, kpis])',
      'title = Heading("Apollo Dashboard", "h1")',
      'kpis = Grid([m1, m2], 2)',
      'm1 = Metric("Open Tasks", 12)',
      'm2 = Metric("Completed", 34)',
    ].join('\n');
    const created = (await invoke('hypertask_create_document', {
      projectId: 'proj-1', title: 'Apollo Dashboard', mode: 'interactive', content: dashboard,
    })) as { documentId: string; mode: string };
    expect(created.mode).toBe('interactive');
    expect(readHyperDocumentFromData(state.docs.get(created.documentId)!).openui).toBe(dashboard);

    // Appending statements to the dashboard is refused (a reused name, root included, would replace the page);
    // targeted edits change it instead.
    for (const content of ['m2 = Metric("Completed", 40)', 'root = Root([Heading("Replaced", "h1")])']) {
      await expect(invoke('hypertask_update_document', { documentId: created.documentId, content, append: true })).rejects.toThrow(/use hypertask_update_document with edits/);
    }
    expect(readHyperDocumentFromData(state.docs.get(created.documentId)!).openui).toBe(dashboard);
    await invoke('hypertask_update_document', {
      documentId: created.documentId, edits: [{ find: 'Metric("Completed", 34)', replace: 'Metric("Completed", 40)' }],
    });
    const edited = readHyperDocumentFromData(state.docs.get(created.documentId)!).openui;
    expect(edited).toContain('Metric("Completed", 40)');
    expect(edited).toContain('root = Root([title, kpis])');
  });

  /** A structured Markdown page longer than one tool result (the audit's page had 23,171 characters). */
  const longMarkdown = (target = 23_171) => {
    const lines: string[] = ['# Release handbook', ''];
    for (let section = 1; lines.join('\n').length < target; section++) {
      lines.push(`## Section ${section}`, '', `- [ ] Step ${section}.1: "check" the \\build\\ output`, `- [x] Step ${section}.2: notify the team`, '', `| Owner | Due |`, `| --- | --- |`, `| Team ${section} | Q${(section % 4) + 1} |`, '');
    }
    lines.push('## Tail', '', 'The last line of the handbook.');
    return lines.join('\n');
  };

  it('reads a long page in structured parts that each fit a tool result and together rebuild it', async () => {
    const { invoke, state } = await fixture();
    const markdown = longMarkdown();
    expect(markdown.length).toBeGreaterThan(23_000);
    state.docs.set('doc-child', buildHyperDocumentInitialData(hyperDocumentDefaultPayload('markdown', { markdown })));

    const parts: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const read = (await invoke('hypertask_read_document', { documentId: 'doc-child', ...(offset ? { offset } : {}) })) as Record<string, unknown>;
      expect(read).toMatchObject({ documentId: 'doc-child', mode: 'markdown', contentField: 'markdown', contentLength: markdown.length, offset });
      // Each part reaches the model as structured JSON, well inside the runtime's result cap.
      const stored = hyperBotsStoredResult('hypertask_read_document', read);
      expect(stored.length).toBeLessThan(16_000);
      expect(typeof JSON.parse(stored)).toBe('object');
      parts.push(read.markdown as string);
      if (read.nextOffset !== null) {
        expect(read.truncated).toContain(`offset: ${read.nextOffset}`);
        // A part ends at a line boundary, so headings and table rows stay whole.
        expect((read.markdown as string).endsWith('\n')).toBe(true);
        expect(read.plainText).toBeUndefined();
      }
      offset = read.nextOffset as number | null;
    }
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join('')).toBe(markdown);
    expect(parts.at(-1)).toContain('The last line of the handbook.');

    // A smaller page size is honoured; reads past the end return an empty, complete part.
    const small = (await invoke('hypertask_read_document', { documentId: 'doc-child', maxChars: 2_000 })) as { markdown: string; nextOffset: number };
    expect(small.markdown.length).toBeLessThanOrEqual(2_000);
    expect(small.nextOffset).toBe(small.markdown.length);
    await expect(invoke('hypertask_read_document', { documentId: 'doc-child', offset: markdown.length + 5 })).resolves.toMatchObject({ markdown: '', nextOffset: null });
    // Paging applies to pages, not to guide sections.
    await expect(invoke('hypertask_read_document', { guideSection: 'modes', offset: 10 })).rejects.toThrow();
  });

  it('applies exact find/replace edits to a long page without rewriting it', async () => {
    const { invoke, tool, state } = await fixture();
    const markdown = longMarkdown();
    state.docs.set('doc-child', buildHyperDocumentInitialData(hyperDocumentDefaultPayload('markdown', { markdown })));

    const updated = await invoke('hypertask_update_document', {
      documentId: 'doc-child',
      edits: [
        { find: 'The last line of the handbook.', replace: 'The last line of the handbook, revised $& kept literally.' },
        { find: '# Release handbook', replace: '# Release handbook v2' },
      ],
    });
    expect(updated).toMatchObject({ updated: true, mode: 'markdown' });
    const saved = readHyperDocumentFromData(state.docs.get('doc-child')!).markdown;
    expect(saved).toBe(markdown
      .replace('The last line of the handbook.', () => 'The last line of the handbook, revised $& kept literally.')
      .replace('# Release handbook', '# Release handbook v2'));

    // The approval card shows the changes, not the whole page.
    const bound = await tool('hypertask_update_document').bind!(tool('hypertask_update_document').parse({ documentId: 'doc-child', edits: [{ find: '## Tail', replace: '## Appendix' }] }), signal);
    expect(bound.card).toEqual(expect.arrayContaining([
      { label: 'Action', value: 'Edit content (1 change)' },
      expect.objectContaining({ label: 'Changes', long: true, value: expect.stringContaining('## Appendix') }),
    ]));

    await expect(invoke('hypertask_update_document', { documentId: 'doc-child', edits: [{ find: 'not on the page', replace: 'x' }] })).rejects.toThrow('not found');
    await expect(invoke('hypertask_update_document', { documentId: 'doc-child', edits: [{ find: '- [x] Step', replace: 'x' }] })).rejects.toThrow('more than once');
    expect(() => tool('hypertask_update_document').parse({ documentId: 'doc-child', content: 'x', edits: [{ find: 'a', replace: 'b' }] })).toThrow();
    expect(() => tool('hypertask_update_document').parse({ documentId: 'doc-child', append: true, edits: [{ find: 'a', replace: 'b' }] })).toThrow();
    await expect(invoke('hypertask_update_document', { documentId: 'doc-child', mode: 'html', edits: [{ find: '## Tail', replace: '## End' }] })).rejects.toThrow('mode');
    expect(readHyperDocumentFromData(state.docs.get('doc-child')!).markdown).toBe(saved);
  });

  it('creates an HTML homepage that opens in HTML mode', async () => {
    const { invoke, state } = await fixture(HYPER_BOTS_PROJECT_DOCUMENT_OPENUI);
    const created = (await invoke('hypertask_create_document', {
      projectId: 'proj-1', title: 'Homepage', mode: 'html', content: '<section><h1>Apollo</h1><p>Welcome</p></section>',
    })) as { documentId: string; mode: string };
    const view = state.views.find((item) => item.id === created.documentId)!;
    expect(hyperDocumentViewExtra(view).mode).toBe('html');
    expect(readHyperDocumentFromData(state.docs.get(created.documentId)!)).toMatchObject({ mode: 'html', html: '<section><h1>Apollo</h1><p>Welcome</p></section>' });
  });
});
