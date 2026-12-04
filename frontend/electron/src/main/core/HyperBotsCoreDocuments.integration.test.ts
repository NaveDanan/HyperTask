// Copyright (c) HyperTask by NaveDanan. All rights reserved.
// Hyper-Bot document and search tools against the real core binary: races with the owner, the open editor and
// locks, long pages, and search continuations.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readHyperDocument, readHyperDocumentFromData } from '@shared/HyperDocumentModel';
import {
  ApplyActionPayloadPBSchema,
  BlockActionTypePB,
  DocumentDataPBSchema,
  DocumentTextPBSchema,
  OpenDocumentPayloadPBSchema,
  TextDeltaPayloadPBSchema,
} from '@shared/protobuf/hyper-document/entities_pb';
import { DocumentNotification } from '@shared/protobuf/hyper-document/notification_pb';
import { GetFieldPayloadPBSchema, RepeatedFieldPBSchema } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { CreateRowPayloadPBSchema, RowMetaPBSchema } from '@shared/protobuf/hyper-database2/row_entities_pb';
import { HyperErrorSchema } from '@shared/protobuf/hyper-error/errors_pb';
import { CreateViewPayloadPBSchema, RepeatedViewPBSchema, ViewIdPBSchema, ViewLayoutPB, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { GetWorkspaceViewPBSchema, WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { SubscribeObjectSchema } from '@shared/protobuf/hyper-notification/subject_pb';
import { SignUpPayloadPBSchema } from '@shared/protobuf/hyper-user/auth_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { AuthTypePB } from '@shared/protobuf/hyper-user/workspace_pb';
import { hyperBotsCoreDocumentsTools } from '../HyperBotsCoreDocuments';
import { hyperBotsCoreSearchTools } from '../HyperBotsCoreSearch';
import { hyperBotsReadIdentity } from '../HyperBotsHub';
import { hyperDocumentWrite } from '../HyperDocumentWriter';
import { coreBinaryPath } from './binary';
import { CoreProcess } from './process';
import { Status } from './protocol';

const binary = coreBinaryPath(path.resolve(__dirname, '../../..'), false);
const describeWithCore = fs.existsSync(binary) ? describe : describe.skip;

type CoreRequest = (event: string, payload: Uint8Array) => Promise<{ status: number; payload: Uint8Array }>;
interface SearchResult {
  items: { id: string; snippet?: string; title: string }[];
  total: number;
  nextCursor?: string;
  changedSinceSearch?: string;
}

describeWithCore('Hyper-Bot document tools (real core binary)', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hypertask-hyperbot-doc-test-'));
  const core = new CoreProcess(binary);
  const request: CoreRequest = core.request.bind(core);
  const signal = new AbortController().signal;
  let parentId = '';
  let userKey = '';

  async function call<O extends DescMessage>(event: string, output: O, input?: [DescMessage, object]) {
    const payload = input ? toBinary(input[0], create(input[0], input[1] as MessageInitShape<DescMessage>)) : new Uint8Array();
    const reply = await core.request(event, payload);
    if (reply.status !== Status.Ok) throw new Error(`${event} failed: ${fromBinary(HyperErrorSchema, reply.payload).msg}`);
    return fromBinary(output, reply.payload);
  }
  async function write(event: string, input: [DescMessage, object]) {
    const reply = await core.request(event, toBinary(input[0], create(input[0], input[1] as MessageInitShape<DescMessage>)));
    if (reply.status !== Status.Ok) throw new Error(`${event} failed: ${fromBinary(HyperErrorSchema, reply.payload).msg}`);
  }
  const open = (documentId: string) => call('OpenDocument', DocumentDataPBSchema, [OpenDocumentPayloadPBSchema, { documentId }]);
  const text = async (documentId: string) => (await call('GetDocumentText', DocumentTextPBSchema, [OpenDocumentPayloadPBSchema, { documentId }])).text;
  /** The paragraph text of a new standard (non-HyperDocument) page, written as the page editor types it. */
  async function paragraphTextId(documentId: string) {
    const paragraph = Object.values((await open(documentId)).blocks).find(block => block.ty === 'paragraph')!;
    return paragraph.oneOfExternalId.case === 'externalId' ? paragraph.oneOfExternalId.value : '';
  }
  async function standardDocument(name: string, content: string, attributes?: Record<string, unknown>) {
    const view = await call('CreateView', ViewPBSchema, [CreateViewPayloadPBSchema, { parentViewId: parentId, name, layout: ViewLayoutPB.Document, setAsCurrent: false }]);
    const textId = await paragraphTextId(view.id);
    await write('ApplyTextDeltaEvent', [TextDeltaPayloadPBSchema, { documentId: view.id, textId, oneOfDelta: { case: 'delta', value: JSON.stringify([{ insert: content, ...(attributes && { attributes }) }]) } }]);
    return view.id;
  }
  function documentTool(name: string, through: CoreRequest = request) {
    return hyperBotsCoreDocumentsTools({ request: through, userKey }).find(tool => tool.name === name)!;
  }
  async function invoke(name: string, input: unknown, through: CoreRequest = request, stop = signal) {
    const tool = documentTool(name, through);
    const args = tool.parse(input);
    const binding = await tool.bind!(args, stop);
    return { binding, result: await tool.run(args, stop, binding.fingerprint) };
  }
  beforeAll(async () => {
    await core.start(() => {});
    expect(await core.init({
      root: dataDir, app_version: '0.11.4', custom_app_path: dataDir, origin_app_path: dataDir,
      device_id: 'electron-hyperbot-doc-test', platform: 'windows', authenticator_type: 0,
      hypertask_cloud_config: { base_url: '', ws_base_url: '', gotrue_url: '' }, envs: {},
    })).toBe(0);
    await call('SignUp', UserProfilePBSchema, [SignUpPayloadPBSchema, { email: 'anon@hypertask.io', name: 'Me', password: 'Guest!@123456', authType: AuthTypePB.Local, deviceId: 'electron-hyperbot-doc-test' }]);
    const setting = await call('GetCurrentWorkspaceSetting', WorkspaceLatestPBSchema);
    const views = await call('ReadWorkspaceViews', RepeatedViewPBSchema, [GetWorkspaceViewPBSchema, { value: setting.workspaceId }]);
    parentId = views.items[0]!.id;
    userKey = (await hyperBotsReadIdentity(request))!.key;
  }, 60_000);

  afterAll(async () => {
    await core.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('refuses to append to an interactive page instead of replacing its dashboard', async () => {
    const { result } = await invoke('hypertask_create_doc_page', {
      parentId, title: 'Interactive dashboard', mode: 'interactive', content: 'root = Root([Heading("Old dashboard", "h1")])',
    });
    const documentId = (result as { viewId: string }).viewId;
    await expect(invoke('hypertask_append_doc_page', { viewId: documentId, content: 'root = Root([Heading("New dashboard", "h1")])' }))
      .rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/Interactive pages cannot be appended to/) });
    expect(readHyperDocumentFromData(await open(documentId)).openui).toContain('Old dashboard');
    expect(await text(documentId)).toContain('Old dashboard');
  });

  it('keeps the tail of a near-limit standard page through a targeted edit', async () => {
    const marker = 'The beginning that can be shortened';
    const tail = 'TAIL-OF-ORIGINAL';
    const original = marker + 'x'.repeat(199_999 - marker.length - tail.length) + tail;
    const documentId = await standardDocument('Long standard page', original, { bold: true });
    // Converted, the page is longer than a HyperDocument page holds; an edit that keeps it that long is refused.
    await expect(invoke('hypertask_edit_doc_page', { viewId: documentId, edits: [{ find: tail, replace: tail + 'MORE' }] }))
      .rejects.toThrow(/at most 200000/);
    expect(await text(documentId)).toBe(original);
    await invoke('hypertask_edit_doc_page', { viewId: documentId, edits: [{ find: marker, replace: 'Short' }] });
    const stored = readHyperDocumentFromData(await open(documentId)).markdown;
    expect(stored.startsWith('**Short')).toBe(true);
    expect(stored.endsWith(tail + '**')).toBe(true);
  });

  it('keeps a save the owner makes between creating the view and writing its content', async () => {
    let editedId = '';
    const raced: CoreRequest = async (event, payload) => {
      const reply = await request(event, payload);
      if (event === 'CreateView' && reply.status === Status.Ok) {
        editedId = fromBinary(ViewPBSchema, reply.payload).id;
        const snapshot = readHyperDocument(await open(editedId));
        const save = await hyperDocumentWrite(request, {
          documentId: editedId, base: snapshot.fingerprint, payload: { ...snapshot.payload, markdown: 'OWNER EDIT' },
        });
        expect(save.status).toBe('saved');
      }
      return reply;
    };
    const { result } = await invoke('hypertask_create_doc_page', { parentId, title: 'Create race', content: 'BOT CREATE' }, raced);
    expect(result).toMatchObject({ viewId: editedId, note: expect.any(String) });
    expect(readHyperDocumentFromData(await open(editedId)).markdown).toBe('OWNER EDIT');
  });

  it('writes the content of a page it creates when nobody touched it', async () => {
    const { result } = await invoke('hypertask_create_doc_page', { parentId, title: 'Plain create', content: 'BOT CREATE' });
    const viewId = (result as { viewId: string }).viewId;
    expect(result).not.toHaveProperty('note');
    expect(readHyperDocumentFromData(await open(viewId)).markdown).toBe('BOT CREATE');
  });

  it('keeps an open editor’s edit that lands between the writer’s read and its apply', async () => {
    const id = await standardDocument('Native editor race', 'Owner starting text');
    const textId = await paragraphTextId(id);
    let raced = false;
    const racing: CoreRequest = async (event, payload) => {
      if (event === 'ApplyAction' && !raced) {
        raced = true;
        await write('ApplyTextDeltaEvent', [TextDeltaPayloadPBSchema, { documentId: id, textId, oneOfDelta: { case: 'delta', value: '[{"insert":"NATIVE CHANGE "}]' } }]);
      }
      return request(event, payload);
    };
    // The core refuses the stale apply; the writer re-reads, sees another version than approved, and writes nothing.
    await expect(invoke('hypertask_append_doc_page', { viewId: id, content: 'Bot appended text' }, racing))
      .rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/changed while this change was being saved/) });
    expect(raced).toBe(true);
    const after = await text(id);
    expect(after).toContain('NATIVE CHANGE Owner starting text');
    expect(after).not.toContain('Bot appended text');
  });

  it('sends an edit back for approval when a block it keeps appears after approval', async () => {
    const id = await standardDocument('New table after approval', 'initial');
    const tool = documentTool('hypertask_edit_doc_page');
    const args = tool.parse({ viewId: id, edits: [{ find: 'initial', replace: 'updated' }] });
    const approved = await tool.bind!(args, signal);
    const doc = await open(id);
    const page = doc.blocks[doc.pageId]!;
    await write('ApplyAction', [ApplyActionPayloadPBSchema, { documentId: id, actions: [{
      action: BlockActionTypePB.Insert,
      payload: {
        oneOfBlock: { case: 'block', value: { id: 'table_n1', ty: 'table', data: '{}', parentId: doc.pageId, childrenId: 'table_n1_children' } },
        oneOfParentId: { case: 'parentId', value: doc.pageId },
        oneOfPrevId: { case: 'prevId', value: doc.meta!.childrenMap[page.childrenId]!.children[0]! },
      },
    }] }]);
    expect((await tool.bind!(args, signal)).fingerprint).not.toBe(approved.fingerprint);
    await expect(tool.run(args, signal, approved.fingerprint)).rejects.toThrow(/changed since approval/);
    expect(await text(id)).toContain('initial');
  });

  it('reports a committed append that is cancelled afterwards as a partial success', async () => {
    const id = await standardDocument('Cancelled after commit', 'Owner starting text');
    const controller = new AbortController();
    const aborting: CoreRequest = async (event, payload) => {
      const reply = await request(event, payload);
      if (event === 'ApplyAction') controller.abort();
      return reply;
    };
    const { result } = await invoke('hypertask_append_doc_page', { viewId: id, content: 'Committed append' }, aborting, controller.signal);
    expect(result).toMatchObject({ viewId: id, partial: true, warning: expect.stringMatching(/content was saved/) });
    expect(await text(id)).toContain('Committed append');
  });

  it('does not write to a page that is locked after the change was approved', async () => {
    const id = await standardDocument('Lock race', 'Locked document source');
    let locked = false;
    const locking: CoreRequest = async (event, payload) => {
      if (event === 'OpenDocument' && !locked) {
        locked = true;
        await write('LockView', [ViewIdPBSchema, { value: id }]);
      }
      return request(event, payload);
    };
    const tool = documentTool('hypertask_append_doc_page', locking);
    const args = tool.parse({ viewId: id, content: 'Appended after lock' });
    const binding = await tool.bind!(args, signal);
    await expect(tool.run(args, signal, binding.fingerprint)).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/locked/) });
    expect(locked).toBe(true);
    expect(await text(id)).toBe('Locked document source');
  });

  it('notifies the open editor of a bot change, and a stale editor save becomes a conflict', async () => {
    const id = await standardDocument('Editor open', 'old document');
    const base = readHyperDocument(await open(id)).fingerprint;
    const updates: number[] = [];
    const listener = (bytes: Uint8Array) => {
      const subject = fromBinary(SubscribeObjectSchema, bytes);
      if (subject.source === 'Document' && subject.id === id) updates.push(subject.ty);
    };
    core.on('notification', listener);
    try {
      await invoke('hypertask_append_doc_page', { viewId: id, content: 'first bot edit' });
      await vi.waitFor(() => expect(updates).toContain(DocumentNotification.DidReceiveUpdate));
    } finally {
      core.off('notification', listener);
    }
    const stale = await hyperDocumentWrite(request, { documentId: id, base, payload: { ...readHyperDocument(await open(id)).payload, markdown: 'old document\n\nowner draft' } });
    expect(stale).toMatchObject({ status: 'conflict', payload: { markdown: expect.stringContaining('first bot edit') } });
    expect(await text(id)).not.toContain('owner draft');
  });
});

describeWithCore('Hyper-Bot search (real core binary)', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hypertask-hyperbot-search-test-'));
  const core = new CoreProcess(binary);
  const request: CoreRequest = core.request.bind(core);
  const signal = new AbortController().signal;
  let parentId = '';
  let userKey = '';

  async function call<O extends DescMessage>(event: string, output: O, input?: [DescMessage, object]) {
    const payload = input ? toBinary(input[0], create(input[0], input[1] as MessageInitShape<DescMessage>)) : new Uint8Array();
    const reply = await core.request(event, payload);
    if (reply.status !== Status.Ok) throw new Error(`${event} failed: ${fromBinary(HyperErrorSchema, reply.payload).msg}`);
    return fromBinary(output, reply.payload);
  }
  async function standardDocument(name: string, content: string) {
    const view = await call('CreateView', ViewPBSchema, [CreateViewPayloadPBSchema, { parentViewId: parentId, name, layout: ViewLayoutPB.Document, setAsCurrent: false }]);
    const doc = await call('OpenDocument', DocumentDataPBSchema, [OpenDocumentPayloadPBSchema, { documentId: view.id }]);
    const paragraph = Object.values(doc.blocks).find(block => block.ty === 'paragraph')!;
    const textId = paragraph.oneOfExternalId.case === 'externalId' ? paragraph.oneOfExternalId.value : '';
    const reply = await core.request('ApplyTextDeltaEvent', toBinary(TextDeltaPayloadPBSchema, create(TextDeltaPayloadPBSchema, {
      documentId: view.id, textId, oneOfDelta: { case: 'delta', value: JSON.stringify([{ insert: content }]) },
    })));
    expect(reply.status).toBe(Status.Ok);
    return view.id;
  }
  // One instance, as the app builds the tools once per signed-in user: its search snapshots back the cursors.
  let searchTool: ReturnType<typeof hyperBotsCoreSearchTools>[number] | undefined;
  async function search(input: unknown) {
    const tool = searchTool ??= hyperBotsCoreSearchTools({ request, userKey })[0];
    const args = tool!.parse(input);
    const binding = await tool!.bind!(args, signal);
    return await tool!.run(args, signal, binding.fingerprint, { delivery: null }) as SearchResult;
  }
  async function edit(viewId: string, find: string, replace: string) {
    const tool = hyperBotsCoreDocumentsTools({ request, userKey }).find(tool => tool.name === 'hypertask_edit_doc_page')!;
    const args = tool.parse({ viewId, edits: [{ find, replace }] });
    const binding = await tool.bind!(args, signal);
    await tool.run(args, signal, binding.fingerprint);
  }

  beforeAll(async () => {
    await core.start(() => {});
    expect(await core.init({
      root: dataDir, app_version: '0.11.4', custom_app_path: dataDir, origin_app_path: dataDir,
      device_id: 'electron-hyperbot-search-test', platform: 'windows', authenticator_type: 0,
      hypertask_cloud_config: { base_url: '', ws_base_url: '', gotrue_url: '' }, envs: {},
    })).toBe(0);
    await call('SignUp', UserProfilePBSchema, [SignUpPayloadPBSchema, { email: 'anon@hypertask.io', name: 'Me', password: 'Guest!@123456', authType: AuthTypePB.Local, deviceId: 'electron-hyperbot-search-test' }]);
    const setting = await call('GetCurrentWorkspaceSetting', WorkspaceLatestPBSchema);
    const views = await call('ReadWorkspaceViews', RepeatedViewPBSchema, [GetWorkspaceViewPBSchema, { value: setting.workspaceId }]);
    parentId = views.items[0]!.id;
    userKey = (await hyperBotsReadIdentity(request))!.key;
  }, 60_000);

  afterAll(async () => {
    await core.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('finds words far into a long document', async () => {
    const documentId = await standardDocument('Search long text', 'a'.repeat(16_100) + ' needleatarbitrarydepth שלום');
    const result = await search({ query: 'needleatarbitrarydepth', sources: ['documents'], parentId });
    expect(result.items.map(item => item.id)).toContain(documentId);
  });

  it('does not return a page’s old contents on a continuation after it was edited', async () => {
    await standardDocument('Hebrew exact', 'תקציב');
    const later = await standardDocument('Hebrew continuation', 'תוכנית תקציב לשנה הבאה');
    const args = { query: 'תקציב', sources: ['documents'], parentId, limit: 1 };
    const first = await search(args);
    expect(first).toMatchObject({ total: 2, nextCursor: expect.any(String) });
    await edit(later, 'תקציב', 'עבודה');
    const continued = await search({ ...args, cursor: first.nextCursor });
    expect(continued).toMatchObject({ items: [], changedSinceSearch: expect.stringMatching(/^1 result/) });
  });

  it('continues each search’s own result list when another search runs in between', async () => {
    const a = await standardDocument('First stable result', 'cursorprobe');
    const b = await standardDocument('Second stable result', 'cursorprobe bar');
    const args = { query: 'cursorprobe', sources: ['titles', 'documents'], parentId, limit: 1 };
    const first = await search(args);
    expect(first.items[0]?.id).toBe(a);
    const promoted = await standardDocument('cursorprobe', 'different source');
    const other = await search(args);
    expect(other.items[0]?.id).toBe(promoted);
    const continued = await search({ ...args, cursor: first.nextCursor });
    expect(continued.items.map(item => item.id)).toEqual([b]);
  });

  it('finds a database row in Hebrew', async () => {
    const grid = await call('CreateView', ViewPBSchema, [CreateViewPayloadPBSchema, { parentViewId: parentId, name: 'Real row search', layout: ViewLayoutPB.Grid, setAsCurrent: false }]);
    const fields = await call('GetFields', RepeatedFieldPBSchema, [GetFieldPayloadPBSchema, { viewId: grid.id }]);
    const primary = fields.items.find(field => field.isPrimary)!;
    const row = await call('CreateRow', RowMetaPBSchema, [CreateRowPayloadPBSchema, { viewId: grid.id, rowPosition: { position: 0 }, data: { [primary.id]: 'משימה לחיפוש' } }]);
    const result = await search({ query: 'משימה לחיפוש', sources: ['rows'], parentId });
    expect(result.items.find(item => item.id === row.id)?.title).toBe('משימה לחיפוש');
  });
});
