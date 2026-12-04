// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';
import { describe, expect, it, vi } from 'vitest';
import {
  buildHyperDocumentInitialData, hyperDocumentDefaultPayload, hyperDocumentViewExtra, readHyperDocument, type HyperDocumentPayloadInput, type HyperDocumentMode,
} from '@shared/HyperDocumentModel';
import { HyperDocumentCoreFake } from '@shared/HyperDocumentCoreFake';
import { HYPER_BOTS_DEFAULT_SETTINGS, HYPER_BOTS_TOOLS, hyperBotsToolPolicy, type HyperBotConfig, type HyperBotsPermissionLevel } from '@shared/HyperBots';
import { hyperBotsCoreDomainTools } from '@shared/HyperBotsCoreTools';
import { DocumentDataPBSchema, type DocumentDataPB } from '@shared/protobuf/hyper-document/entities_pb';
import { ErrorCode } from '@shared/protobuf/hyper-error/code_pb';
import { HyperErrorSchema } from '@shared/protobuf/hyper-error/errors_pb';
import { UpdateViewIconPayloadPBSchema } from '@shared/protobuf/hyper-folder/icon_pb';
import {
  CreateViewPayloadPBSchema, RepeatedViewPBSchema, UpdateViewPayloadPBSchema, ViewIdPBSchema, ViewLayoutPB, ViewPBSchema, type ViewPB,
} from '@shared/protobuf/hyper-folder/view_pb';
import { WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { AuthTypePB } from '@shared/protobuf/hyper-user/workspace_pb';
import { hyperBotsReadIdentity } from './HyperBotsHub';
import { HyperBotsTools } from './HyperBotsConnectors';
import { hyperBotsCoreApplyEdits, hyperBotsCoreDocumentsWith } from './HyperBotsCoreDocuments';
import { hyperBotsCoreTools } from './HyperBotsCoreTools';
import type { HyperBotsProjectRequest } from './HyperBotsProjectCore';
import { HyperBotsToolError } from './HyperBotsRuntime';
import { Status } from './core/protocol';

const signal = new AbortController().signal;
const ok = <D extends DescMessage>(schema: D, value: MessageInitShape<D>) => ({ status: Status.Ok, payload: toBinary(schema, create(schema, value)) });
const empty = () => ({ status: Status.Ok, payload: new Uint8Array() });
const failed = (code: ErrorCode) => ({ ...ok(HyperErrorSchema, { code, msg: 'raw diagnostic' }), status: Status.Err });
const extra = (value: object) => ({ oneOfExtra: { case: 'extra' as const, value: JSON.stringify(value) } });
const page = (id: string, name: string, parentViewId: string, over: Exclude<MessageInitShape<typeof ViewPBSchema>, ViewPB> = {}) =>
  create(ViewPBSchema, { id, name, parentViewId, layout: ViewLayoutPB.Document, ...over });
const hyperDoc = (mode: HyperDocumentMode, content: HyperDocumentPayloadInput) => buildHyperDocumentInitialData(hyperDocumentDefaultPayload(mode, content));

/** A standard (AppFlowy-style) document: two paragraphs and a table block this editor cannot show. */
function standardDoc(): DocumentDataPB {
  const block = (id: string, ty: string, text?: string) => ({ id, ty, data: '{}', parentId: 'page', childrenId: `c_${id}`,
    ...(text !== undefined && { oneOfExternalId: { case: 'externalId' as const, value: `t_${id}` }, oneOfExternalType: { case: 'externalType' as const, value: 'text' } }) });
  return create(DocumentDataPBSchema, {
    pageId: 'page',
    blocks: { page: { id: 'page', ty: 'page', data: '{}', parentId: '', childrenId: 'c_page' }, p1: block('p1', 'paragraph', 'Quarterly goals'), tbl: block('tbl', 'table'), p2: block('p2', 'paragraph', 'Hire two engineers') },
    meta: {
      childrenMap: { c_page: { children: ['p1', 'tbl', 'p2'] }, c_p1: { children: [] }, c_tbl: { children: [] }, c_p2: { children: [] } },
      textMap: { t_p1: JSON.stringify([{ insert: 'Quarterly goals' }]), t_p2: JSON.stringify([{ insert: 'Hire two engineers' }]) },
    },
  });
}

async function fixture() {
  const docs = new HyperDocumentCoreFake();
  docs.docs.set('notes', hyperDoc('markdown', { markdown: '# Notes\n\nShip the beta on Friday.\n\nReview the plan.' }));
  docs.docs.set('legacy', standardDoc());
  docs.docs.set('site', hyperDoc('html', { html: '<h1>Welcome</h1><p>Our team</p>' }));
  docs.docs.set('locked', hyperDoc('markdown', { markdown: 'Policy' }));
  docs.docs.set('general', hyperDoc('markdown', { markdown: '' }));
  const state = {
    workspaceId: 'workspace',
    views: [
      page('workspace', 'Workspace root', ''),
      page('space', 'Team space', 'workspace', extra({ is_space: true })),
      page('notes', 'Notes', 'space', extra({ hyper_doc_mode: 'markdown' })),
      page('legacy', 'Goals', 'notes'),
      page('site', 'Homepage', 'space', extra({ hyper_doc_mode: 'html' })),
      page('board', 'Roadmap', 'space', { layout: ViewLayoutPB.Board }),
      page('locked', 'Policy', 'space', { oneOfIsLocked: { case: 'isLocked', value: true } }),
      page('general', 'General', 'space', extra({ hyper_general_project: true })),
    ] as ViewPB[],
    calls: [] as { event: string; payload: unknown }[],
    fail: undefined as ((event: string) => ErrorCode | undefined) | undefined,
  };
  const profile = create(UserProfilePBSchema, { id: 7n, email: 'owner@example.com', name: 'Owner', userAuthType: AuthTypePB.Server });
  const record = <D extends DescMessage>(event: string, schema: D, payload: Uint8Array) => { const value = fromBinary(schema, payload); state.calls.push({ event, payload: value }); return value; };
  const request: HyperBotsProjectRequest = vi.fn(async (event: string, payload: Uint8Array) => {
    const failure = state.fail?.(event);
    if (failure !== undefined) return failed(failure);
    switch (event) {
      case 'GetUserProfile': return ok(UserProfilePBSchema, profile);
      case 'GetCurrentWorkspaceSetting': return ok(WorkspaceLatestPBSchema, { workspaceId: state.workspaceId });
      case 'GetAllViews': return ok(RepeatedViewPBSchema, { items: state.views });
      case 'GetView': {
        const found = state.views.find(view => view.id === fromBinary(ViewIdPBSchema, payload).value);
        return found ? ok(ViewPBSchema, found) : failed(ErrorCode.RecordNotFound);
      }
      case 'CreateView': {
        const args = record(event, CreateViewPayloadPBSchema, payload);
        const id = args.oneOfViewId.case === 'viewId' ? args.oneOfViewId.value : `new-${state.views.length}`;
        const created = page(id, args.name, args.parentViewId, { layout: args.layout, oneOfExtra: args.oneOfExtra });
        state.views.push(created);
        docs.docs.set(id, fromBinary(DocumentDataPBSchema, args.initialData));
        return ok(ViewPBSchema, created);
      }
      case 'UpdateView': {
        const args = record(event, UpdateViewPayloadPBSchema, payload);
        const view = state.views.find(item => item.id === args.viewId)!;
        if (args.oneOfExtra.case === 'extra') view.oneOfExtra = args.oneOfExtra;
        return empty();
      }
      case 'UpdateViewIcon': record(event, UpdateViewIconPayloadPBSchema, payload); return empty();
      case 'OpenDocument': case 'GetDocumentData': case 'CloseDocument': case 'CreateText': case 'ApplyAction': case 'GetDocumentText': {
        if (!['GetDocumentData', 'OpenDocument'].includes(event)) state.calls.push({ event, payload: null });
        return docs.request(event, payload);
      }
      default: throw new Error(`Unexpected event ${event}`);
    }
  });
  const identity = await hyperBotsReadIdentity(request);
  const validateOpenUi = vi.fn((code: string) => code.includes('BROKEN') ? { valid: false, errors: ['Unknown component BROKEN'] } : { valid: true, errors: [] });
  const tools = hyperBotsCoreDocumentsWith({ validateOpenUi })({ request, userKey: identity!.key });
  const tool = (name: string) => tools.find(item => item.name === name)!;
  /** As the runtime does it: parse, bind when proposed, then run with the approved fingerprint. */
  const exec = async (name: string, args: unknown) => {
    const found = tool(name), parsed = found.parse(args);
    const approved = found.bind ? await found.bind(parsed, signal) : null;
    return { binding: approved, result: await found.run(parsed, signal, approved?.fingerprint) as Record<string, unknown> };
  };
  const stored = (id: string) => readHyperDocument(docs.get(id), hyperDocumentViewExtra(state.views.find(view => view.id === id)!)).payload;
  const writes = () => state.calls.map(entry => entry.event);
  return { state, docs, request, tools, tool, exec, stored, writes, identity: identity!, validateOpenUi };
}

const refusal = async (promise: Promise<unknown>, pattern: RegExp) => {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(HyperBotsToolError);
  expect((error as HyperBotsToolError).kind).not.toBe('transport');
  expect((error as Error).message).toMatch(pattern);
};

describe('documents core domain', () => {
  it('registers four tools; rewriting needs an explicit Allow like hypertask_update_document, adding does not', async () => {
    const { tools } = await fixture();
    expect(tools.map(tool => tool.name).sort()).toEqual([...hyperBotsCoreDomainTools('core-documents')].sort());
    expect(HYPER_BOTS_TOOLS.hypertask_edit_doc_page).toMatchObject({ access: 'write', requiresExplicitAllow: true });
    expect(HYPER_BOTS_TOOLS.hypertask_edit_doc_page).not.toHaveProperty('destructive');
    expect(HYPER_BOTS_TOOLS.hypertask_update_document.requiresExplicitAllow).toBe(true);
    for (const name of ['hypertask_create_doc_page', 'hypertask_append_doc_page', 'hypertask_read_doc_page'] as const) expect(HYPER_BOTS_TOOLS[name]).not.toHaveProperty('requiresExplicitAllow');
    const settings = structuredClone(HYPER_BOTS_DEFAULT_SETTINGS);
    const bot = (level: HyperBotsPermissionLevel, over: Partial<HyperBotConfig> = {}): HyperBotConfig => ({ id: 'b', name: 'B', instructions: '', model: '', tools: [], permissionLevel: level, ...over });
    for (const level of ['supervised', 'elevated', 'full'] as const) {
      expect(hyperBotsToolPolicy(settings, bot(level), 'hypertask_edit_doc_page')).toBe(hyperBotsToolPolicy(settings, bot(level), 'hypertask_update_document'));
      expect(hyperBotsToolPolicy(settings, bot(level), 'hypertask_edit_doc_page')).toBe('ask');
      expect(hyperBotsToolPolicy(settings, bot(level), 'hypertask_append_doc_page')).toBe(level === 'full' ? 'allow' : 'ask');
    }
    expect(hyperBotsToolPolicy(settings, bot('supervised', { toolPolicies: { hypertask_edit_doc_page: 'allow' } }), 'hypertask_edit_doc_page')).toBe('allow');
    // Loading the domain stays small.
    const specs = JSON.stringify(new HyperBotsTools(tools).specs(tools.map(tool => tool.name))).length;
    expect(specs).toBeLessThan(8_000);
    for (const tool of tools) expect(tool.parameters).toMatchObject({ type: 'object', additionalProperties: false });
  });

  it('validates arguments strictly', async () => {
    const t = await fixture();
    const bad: [string, unknown][] = [
      ['hypertask_read_doc_page', {}], ['hypertask_read_doc_page', { viewId: 'notes', guideSection: 'modes' }], ['hypertask_read_doc_page', { guideSection: 'modes', offset: 5 }],
      ['hypertask_read_doc_page', { viewId: 'notes', maxChars: 50_000 }], ['hypertask_read_doc_page', { viewId: 'a b' }], ['hypertask_read_doc_page', { viewId: 'notes', extra: 1 }],
      ['hypertask_create_doc_page', { parentId: 'space', title: 'Two\nlines' }], ['hypertask_create_doc_page', { parentId: 'space', title: 'x', mode: 'pdf' }],
      ['hypertask_create_doc_page', { parentId: 'space', title: 'x', content: 'y'.repeat(200_001) }], ['hypertask_create_doc_page', { parentId: 'space', title: 'x', icon: 'ab' }],
      ['hypertask_append_doc_page', { viewId: 'notes', content: '   ' }], ['hypertask_append_doc_page', { viewId: 'notes' }],
      ['hypertask_edit_doc_page', { viewId: 'notes' }], ['hypertask_edit_doc_page', { viewId: 'notes', content: 'x', edits: [{ find: 'a', replace: 'b' }], version: 'v' }],
      ['hypertask_edit_doc_page', { viewId: 'notes', content: 'whole page' }], ['hypertask_edit_doc_page', { viewId: 'notes', edits: [{ find: 'a', replace: 'b' }], mode: 'html' }],
      ['hypertask_edit_doc_page', { viewId: 'notes', edits: [] }], ['hypertask_edit_doc_page', { viewId: 'notes', edits: [{ find: '', replace: 'b' }] }],
      ['hypertask_edit_doc_page', { viewId: 'notes', edits: [{ find: 'a', replace: 'b', extra: 1 }] }], ['hypertask_edit_doc_page', { viewId: 'notes', content: 'x', version: 'bad version' }],
    ];
    for (const [name, args] of bad) expect(() => t.tool(name).parse(args), `${name} ${JSON.stringify(args)}`).toThrow(HyperBotsToolError);
  });

  it('reads a HyperDocument page with its version, and a long page in parts that join back', async () => {
    const t = await fixture();
    const { result, binding } = await t.exec('hypertask_read_doc_page', { viewId: 'notes' });
    expect(binding?.destination).toBe('HyperTask workspace ID workspace');
    expect(result).toMatchObject({ viewId: 'notes', title: 'Notes', path: 'Team space / Notes', mode: 'markdown', contentField: 'markdown', markdown: '# Notes\n\nShip the beta on Friday.\n\nReview the plan.', nextOffset: null });
    expect(result.version).toBe(readHyperDocument(t.docs.get('notes')).fingerprint);
    const html = (await t.exec('hypertask_read_doc_page', { viewId: 'site' })).result;
    expect(html).toMatchObject({ mode: 'html', contentField: 'html', html: '<h1>Welcome</h1><p>Our team</p>', plainText: expect.stringContaining('Welcome') });

    const long = Array.from({ length: 3_000 }, (_, index) => `Line ${index} with "quotes" and \\ slashes`).join('\n');
    t.docs.docs.set('notes', hyperDoc('markdown', { markdown: long }));
    let offset: number | null = 0, joined = '';
    for (let parts = 0; offset !== null; parts++) {
      expect(parts).toBeLessThan(40);
      const part: Record<string, unknown> = (await t.exec('hypertask_read_doc_page', { viewId: 'notes', offset })).result;
      expect(JSON.stringify(part).length).toBeLessThan(20_000);
      joined += part.markdown as string;
      offset = part.nextOffset as number | null;
      if (offset !== null) expect(part.truncated).toMatch(/offset/);
    }
    expect(joined).toBe(long);
    expect(t.writes()).toEqual([]);
  });

  it('reads a standard page as Markdown and reports the blocks it keeps', async () => {
    const t = await fixture();
    const { result } = await t.exec('hypertask_read_doc_page', { viewId: 'legacy' });
    expect(result).toMatchObject({ mode: 'markdown', markdown: 'Quarterly goals\n\nHire two engineers', standardPage: expect.any(String), keptBlocks: { count: 1, types: ['table'] } });
    expect(t.writes()).toEqual([]);
  });

  it('reads the authoring guide', async () => {
    const t = await fixture();
    const { result } = await t.exec('hypertask_read_doc_page', { guideSection: 'modes' });
    expect(result).toMatchObject({ guideSection: 'modes', nextSection: expect.any(String) });
    await refusal(t.exec('hypertask_read_doc_page', { guideSection: 'nope' }), /Unknown guide section/);
  });

  it('refuses pages that are not document pages', async () => {
    const t = await fixture();
    await refusal(t.exec('hypertask_read_doc_page', { viewId: 'board' }), /Kanban board, not a document page/);
    await refusal(t.exec('hypertask_read_doc_page', { viewId: 'space' }), /Spaces have no page content/);
    await refusal(t.exec('hypertask_read_doc_page', { viewId: 'general' }), /General page/);
    await refusal(t.exec('hypertask_read_doc_page', { viewId: 'missing' }), /No page with that ID/);
    await refusal(t.exec('hypertask_append_doc_page', { viewId: 'board', content: 'x' }), /not a document page/);
  });

  it('creates a document page under any page, through the shared writer, with an icon', async () => {
    const t = await fixture();
    const { binding, result } = await t.exec('hypertask_create_doc_page', { parentId: 'site', title: 'Team', content: '# Team\n\nAlice', icon: '👥' });
    expect(binding?.card).toEqual(expect.arrayContaining([{ label: 'Title', value: '⁨Team⁩' }, { label: 'Mode', value: 'Markdown' }, { label: 'Icon', value: '👥' }]));
    expect(binding?.destination).toContain('Homepage');
    expect(result).toMatchObject({ title: 'Team', mode: 'markdown', parentId: 'site', path: 'Team space / Homepage / Team', version: expect.any(String) });
    const created = t.state.calls.find(entry => entry.event === 'CreateView')!.payload as { layout: ViewLayoutPB; setAsCurrent: boolean; oneOfExtra: { value: string } };
    expect(created).toMatchObject({ layout: ViewLayoutPB.Document, setAsCurrent: false });
    expect(JSON.parse(created.oneOfExtra.value)).toMatchObject({ hyper_doc_mode: 'markdown', hyper_doc_markdown_view: 'rendered' });
    expect(t.stored(result.viewId as string).markdown).toBe('# Team\n\nAlice');
    expect(t.writes()).toEqual(expect.arrayContaining(['CloseDocument', 'UpdateViewIcon']));
    // An interactive page is validated before anything is created.
    await expect(t.exec('hypertask_create_doc_page', { parentId: 'space', title: 'Dash', mode: 'interactive', content: 'root = BROKEN()' })).rejects.toMatchObject({ kind: 'args', message: expect.stringMatching(/BROKEN/) });
    const interactive = (await t.exec('hypertask_create_doc_page', { parentId: 'space', title: 'Dash', mode: 'interactive', content: 'root = Card()' })).result;
    expect(t.stored(interactive.viewId as string)).toMatchObject({ mode: 'interactive', openui: 'root = Card()' });
    await refusal(t.exec('hypertask_create_doc_page', { parentId: 'locked', title: 'x' }), /locked/);
    await refusal(t.exec('hypertask_create_doc_page', { parentId: 'missing', title: 'x' }), /No page/);
  });

  it('appends a section without changing existing text; an interactive page with content is not appended to', async () => {
    const t = await fixture();
    const { binding, result } = await t.exec('hypertask_append_doc_page', { viewId: 'notes', content: '## Risks\n\nNone yet.' });
    expect(binding?.card).toEqual(expect.arrayContaining([{ label: 'Page', value: '⁨Notes⁩' }, { label: 'Action', value: 'Add a section at the end' }]));
    expect(t.stored('notes').markdown).toBe('# Notes\n\nShip the beta on Friday.\n\nReview the plan.\n\n## Risks\n\nNone yet.');
    expect(result).toMatchObject({ viewId: 'notes', mode: 'markdown', version: readHyperDocument(t.docs.get('notes')).fingerprint });
    // Merging a section that names root (or any existing statement) again would replace the dashboard: refused
    // before approval, so no card ever describes it as an addition.
    t.docs.docs.set('site', hyperDoc('interactive', { openui: 'root = Root([Heading("Old dashboard", "h1")])' }));
    await refusal(t.exec('hypertask_append_doc_page', { viewId: 'site', content: 'root = Root([Heading("New dashboard", "h1")])' }), /cannot be appended.*hypertask_edit_doc_page/);
    await refusal(t.exec('hypertask_append_doc_page', { viewId: 'site', content: 'note = Text("hi")' }), /cannot be appended/);
    expect(t.stored('site').openui).toBe('root = Root([Heading("Old dashboard", "h1")])');
    // An empty interactive page takes the section as its program.
    t.docs.docs.set('site', hyperDoc('interactive', { openui: '' }));
    const first = await t.exec('hypertask_append_doc_page', { viewId: 'site', content: 'root = Card()' });
    expect(first.binding?.card).toEqual(expect.arrayContaining([{ label: 'Action', value: 'Add the first content to an empty page' }]));
    expect(t.stored('site').openui).toBe('root = Card()');
    await refusal(t.exec('hypertask_append_doc_page', { viewId: 'locked', content: 'x' }), /locked/);
  });

  it('converts a standard page on its first change as the editor does, keeping blocks it cannot show, and says so on the card', async () => {
    const t = await fixture();
    const { binding, result } = await t.exec('hypertask_append_doc_page', { viewId: 'legacy', content: 'Open a Berlin office' });
    expect(binding?.card).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'Format', tone: 'warning' }), expect.objectContaining({ label: 'Kept as is', value: expect.stringContaining('table') }),
    ]));
    expect(result).toMatchObject({ converted: true });
    const after = readHyperDocument(t.docs.get('legacy'));
    expect(after.legacy).toBe(false);
    expect(after.payload.markdown).toBe('Quarterly goals\n\nHire two engineers\n\nOpen a Berlin office');
    expect(t.docs.get('legacy').blocks.tbl).toBeDefined();
    expect(after.preservedBlocks.map(block => block.id)).toEqual(['tbl']);
  });

  it('edits with exact find/replace and refuses missing or ambiguous text', async () => {
    const t = await fixture();
    const { binding } = await t.exec('hypertask_edit_doc_page', { viewId: 'notes', edits: [{ find: 'Friday', replace: 'Monday' }, { find: 'Review the plan.', replace: '' }] });
    expect(binding?.card).toEqual(expect.arrayContaining([{ label: 'Action', value: 'Edit content (2 changes)' }, expect.objectContaining({ label: 'Changes', long: true })]));
    expect(t.stored('notes').markdown).toBe('# Notes\n\nShip the beta on Monday.\n\n');
    await refusal(t.exec('hypertask_edit_doc_page', { viewId: 'notes', edits: [{ find: 'Tuesday', replace: 'x' }] }), /not on the page/);
    t.docs.docs.set('notes', hyperDoc('markdown', { markdown: 'a b a' }));
    await refusal(t.exec('hypertask_edit_doc_page', { viewId: 'notes', edits: [{ find: 'a', replace: 'c' }] }), /more than once/);
    expect(() => hyperBotsCoreApplyEdits('x', [{ find: 'x', replace: 'y'.repeat(10) }])).not.toThrow();
  });

  it('rewrites a whole page only from the version that was read, optionally in another mode', async () => {
    const t = await fixture();
    const { version } = (await t.exec('hypertask_read_doc_page', { viewId: 'site' })).result as { version: string };
    const { binding, result } = await t.exec('hypertask_edit_doc_page', { viewId: 'site', content: '# Welcome\n\nNew text', mode: 'markdown', version });
    expect(binding?.card).toEqual(expect.arrayContaining([expect.objectContaining({ label: 'Action', tone: 'warning', value: expect.stringMatching(/^Replace all content/) })]));
    expect(result).toMatchObject({ mode: 'markdown' });
    expect(t.stored('site')).toMatchObject({ mode: 'markdown', markdown: '# Welcome\n\nNew text' });
    // The page's own mode choice follows, as the editor's mode switch does.
    expect(hyperDocumentViewExtra(t.state.views.find(view => view.id === 'site')!)).toMatchObject({ mode: 'markdown' });
    // The old version no longer matches.
    await refusal(t.exec('hypertask_edit_doc_page', { viewId: 'site', content: 'again', version }), /changed since you read it/);
    await refusal(t.exec('hypertask_append_doc_page', { viewId: 'site', content: 'again', version }), /changed since you read it/);
  });

  it('refuses when the page changed after approval, and when it changes while being saved', async () => {
    const t = await fixture();
    const edit = t.tool('hypertask_edit_doc_page'), args = edit.parse({ viewId: 'notes', edits: [{ find: 'Friday', replace: 'Monday' }] });
    const approved = await edit.bind!(args, signal);
    // Someone edits the page after the owner approved the change: the approval no longer covers it.
    t.docs.docs.set('notes', hyperDoc('markdown', { markdown: '# Notes\n\nShip the beta on Friday.\n\nReview the plan.\n\nAdded by the owner.' }));
    await refusal(edit.run(args, signal, approved.fingerprint), /changed since approval/);
    expect(t.stored('notes').markdown).toContain('Added by the owner.');

    // A change racing the save itself: the writer refuses instead of saving over it.
    const fresh = await edit.bind!(args, signal);
    let raced = false;
    t.docs.before = (event, documentId) => {
      if (event === 'OpenDocument' && documentId === 'notes' && !raced) { raced = true; t.docs.docs.set('notes', hyperDoc('markdown', { markdown: 'Rewritten in an open editor' })); }
    };
    await refusal(edit.run(args, signal, fresh.fingerprint), /changed while this change was being saved/);
    expect(t.stored('notes').markdown).toBe('Rewritten in an open editor');
    expect(t.writes()).not.toContain('ApplyAction');
  });

  it('binds to the account and workspace', async () => {
    const t = await fixture();
    const append = t.tool('hypertask_append_doc_page'), args = append.parse({ viewId: 'notes', content: 'x' });
    const approved = await append.bind!(args, signal);
    // An approval for other content is not this call's approval.
    const otherArgs = append.parse({ viewId: 'notes', content: 'y' });
    await refusal(append.run(otherArgs, signal, approved.fingerprint), /changed since approval/);
    t.state.workspaceId = 'other';
    await refusal(append.run(args, signal, approved.fingerprint), /changed since approval|No page/);
    const read = t.tool('hypertask_read_doc_page');
    await refusal(read.run(read.parse({ viewId: 'notes' }), signal, 'stale-fingerprint'), /No page|changed since approval/);
    const other = hyperBotsCoreTools({ request: t.request, userKey: 'someone-else' }).find(tool => tool.name === 'hypertask_append_doc_page')!;
    await refusal(other.bind!(args, signal), /account changed/);
    expect(t.writes()).toEqual([]);
  });

  it('refuses a page saved by a newer HyperTask version and a page grown past the size limit', async () => {
    const t = await fixture();
    const doc = t.docs.get('notes');
    const state = Object.values(doc.blocks).find(block => block.ty === 'hyper_document_state')!;
    state.data = JSON.stringify({ version: 99 });
    t.docs.docs.set('notes', doc);
    expect((await t.exec('hypertask_read_doc_page', { viewId: 'notes' })).result).toHaveProperty('readOnly');
    await refusal(t.exec('hypertask_append_doc_page', { viewId: 'notes', content: 'x' }), /newer version/);
    t.docs.docs.set('notes', hyperDoc('markdown', { markdown: 'z'.repeat(199_990) }));
    await refusal(t.exec('hypertask_append_doc_page', { viewId: 'notes', content: 'more text here' }), /at most 200000/);
  });

  it('edits a standard page longer than one page against its complete text, and never cuts it', async () => {
    const t = await fixture();
    const marker = 'The beginning that can be shortened', tail = 'TAIL-OF-ORIGINAL';
    const original = marker + 'x'.repeat(200_005 - marker.length - tail.length) + tail;
    const doc = standardDoc();
    doc.meta!.textMap.t_p1 = JSON.stringify([{ insert: original }]);
    doc.meta!.childrenMap.c_page!.children = ['p1'];
    delete doc.blocks.p2; delete doc.blocks.tbl;
    t.docs.docs.set('legacy', doc);
    const read = (await t.exec('hypertask_read_doc_page', { viewId: 'legacy', offset: 199_000 })).result;
    expect(read).toMatchObject({ contentLength: original.length, tooLong: expect.stringMatching(/200005 characters/) });
    expect(read.markdown).toContain(tail);
    // An edit that leaves it too long is refused rather than cut.
    await refusal(t.exec('hypertask_edit_doc_page', { viewId: 'legacy', edits: [{ find: tail, replace: tail + '!' }] }), /200006 characters.*at most 200000/);
    expect(t.writes()).not.toContain('ApplyAction');
    // A shortening edit keeps everything after it.
    const { result } = await t.exec('hypertask_edit_doc_page', { viewId: 'legacy', edits: [{ find: marker, replace: 'Short' }] });
    expect(result).toMatchObject({ converted: true });
    const stored = t.stored('legacy').markdown;
    expect(stored.startsWith('Short')).toBe(true);
    expect(stored.endsWith(tail)).toBe(true);
    expect(stored).toHaveLength(original.length - marker.length + 'Short'.length);
  });

  it('needs a new approval when a block the editor keeps as is appears after approval', async () => {
    const t = await fixture();
    t.docs.docs.set('legacy', (() => { const doc = standardDoc(); delete doc.blocks.tbl; doc.meta!.childrenMap.c_page!.children = ['p1', 'p2']; return doc; })());
    const edit = t.tool('hypertask_edit_doc_page'), args = edit.parse({ viewId: 'legacy', edits: [{ find: 'Quarterly', replace: 'Yearly' }] });
    const approved = await edit.bind!(args, signal);
    expect(approved.card?.map(row => row.label)).not.toContain('Kept as is');
    t.docs.docs.set('legacy', standardDoc());
    const newer = await edit.bind!(args, signal);
    expect(newer.card?.map(row => row.label)).toContain('Kept as is');
    expect(newer.fingerprint).not.toBe(approved.fingerprint);
    await refusal(edit.run(args, signal, approved.fingerprint), /changed since approval/);
    // A change inside a kept block (the card shows only its type) is covered too.
    const before = await edit.bind!(args, signal);
    const doc = t.docs.get('legacy');
    doc.blocks.tbl!.data = JSON.stringify({ rowsLen: 3 });
    t.docs.docs.set('legacy', doc);
    expect((await edit.bind!(args, signal)).fingerprint).not.toBe(before.fingerprint);
  });

  it('refuses when the page is locked after the preflight, and writes nothing', async () => {
    const t = await fixture();
    const append = t.tool('hypertask_append_doc_page'), args = append.parse({ viewId: 'notes', content: 'Appended after lock' });
    const approved = await append.bind!(args, signal);
    t.docs.before = (event, documentId) => {
      if (event === 'OpenDocument' && documentId === 'notes') t.state.views.find(view => view.id === 'notes')!.oneOfIsLocked = { case: 'isLocked', value: true };
    };
    await refusal(append.run(args, signal, approved.fingerprint), /locked before the change was applied/);
    expect(t.writes()).not.toContain('ApplyAction');
    expect(t.stored('notes').markdown).not.toContain('Appended after lock');
  });

  it('reports a committed change as saved when the mode setting step fails or is cancelled', async () => {
    const t = await fixture();
    const controller = new AbortController();
    t.docs.onChange = () => controller.abort();
    const append = t.tool('hypertask_append_doc_page'), args = append.parse({ viewId: 'legacy', content: 'Committed append' });
    const approved = await append.bind!(args, controller.signal);
    const result = await append.run(args, controller.signal, approved.fingerprint) as Record<string, unknown>;
    expect(result).toMatchObject({ partial: true, converted: true, version: readHyperDocument(t.docs.get('legacy')).fingerprint, warning: expect.stringMatching(/content was saved/) });
    expect(t.stored('legacy').markdown).toContain('Committed append');
  });

  it('creating a page does not write over a change made right after CreateView', async () => {
    const t = await fixture();
    const create = t.tool('hypertask_create_doc_page'), args = create.parse({ parentId: 'space', title: 'Create race', content: 'BOT CREATE' });
    const approved = await create.bind!(args, signal);
    let edited = '';
    t.docs.before = (event, documentId) => {
      // The owner opens the new page and saves before the bot's follow-up step.
      if (event === 'OpenDocument' && !edited) {
        edited = documentId;
        t.docs.docs.set(documentId, hyperDoc('markdown', { markdown: 'BOT CREATE\n\nOWNER EDIT' }));
      }
    };
    const result = await create.run(args, signal, approved.fingerprint) as Record<string, unknown>;
    expect(result).toMatchObject({ viewId: edited, note: expect.stringMatching(/changed by someone else/) });
    expect(t.stored(edited).markdown).toBe('BOT CREATE\n\nOWNER EDIT');
    expect(t.writes()).not.toContain('ApplyAction');
    // A core that started a default (empty, standard) page gets the content, based on that pristine version.
    t.docs.before = (event, documentId) => {
      if (event === 'OpenDocument' && documentId !== edited && !t.docs.opened.has(documentId)) {
        const blank = standardDoc();
        blank.meta!.childrenMap.c_page!.children = [];
        t.docs.docs.set(documentId, blank);
      }
    };
    const fallback = await create.run(args, signal, approved.fingerprint) as Record<string, unknown>;
    expect(fallback).toMatchObject({ version: expect.any(String) });
    expect(fallback).not.toHaveProperty('note');
    expect(t.stored(fallback.viewId as string).markdown).toBe('BOT CREATE');
  });
});
