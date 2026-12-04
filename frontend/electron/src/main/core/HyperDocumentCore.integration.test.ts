// Copyright (c) HyperTask by NaveDanan. All rights reserved.
// HyperDocument storage against the real core binary: concurrent writers and other editors' blocks.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  HYPER_DOCUMENT_STATE_BLOCK_TYPE,
  buildHyperDocumentWritePlan,
  hyperDocumentDefaultPayload,
  readHyperDocumentFromData,
  type HyperDocumentPayload,
} from '@shared/HyperDocumentModel';
import {
  ApplyActionPayloadPBSchema,
  BlockActionTypePB,
  DocumentDataPBSchema,
  DocumentTextPBSchema,
  OpenDocumentPayloadPBSchema,
  TextDeltaPayloadPBSchema,
  type DocumentDataPB,
} from '@shared/protobuf/hyper-document/entities_pb';
import { HyperErrorSchema } from '@shared/protobuf/hyper-error/errors_pb';
import { CreateViewPayloadPBSchema, RepeatedViewPBSchema, ViewLayoutPB, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { GetWorkspaceViewPBSchema, WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { SignUpPayloadPBSchema } from '@shared/protobuf/hyper-user/auth_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { AuthTypePB } from '@shared/protobuf/hyper-user/workspace_pb';
import { hyperDocumentWrite } from '../HyperDocumentWriter';
import { coreBinaryPath } from './binary';
import { CoreProcess } from './process';
import { Status } from './protocol';

const binary = coreBinaryPath(path.resolve(__dirname, '../../..'), false);
const describeWithCore = fs.existsSync(binary) ? describe : describe.skip;

describeWithCore('HyperDocument storage (real core binary)', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hypertask-hyperdoc-test-'));
  const core = new CoreProcess(binary);
  const request = core.request.bind(core);
  let parentId = '';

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
  const stateBlocks = (doc: DocumentDataPB) => Object.values(doc.blocks).filter(block => block.ty === HYPER_DOCUMENT_STATE_BLOCK_TYPE);
  async function legacyDocument(name: string, lines: string[]) {
    const view = await call('CreateView', ViewPBSchema, [CreateViewPayloadPBSchema, { parentViewId: parentId, name, layout: ViewLayoutPB.Document, setAsCurrent: false }]);
    const doc = await open(view.id);
    const paragraph = Object.values(doc.blocks).find(block => block.ty === 'paragraph')!;
    const textId = paragraph.oneOfExternalId.case === 'externalId' ? paragraph.oneOfExternalId.value : '';
    await write('ApplyTextDeltaEvent', [TextDeltaPayloadPBSchema, { documentId: view.id, textId, oneOfDelta: { case: 'delta', value: JSON.stringify([{ insert: lines[0] }]) } }]);
    return view.id;
  }
  /** Applies a write plan the way the pre-fix clients did: texts first, then one ApplyAction. */
  async function applyPlan(documentId: string, plan: ReturnType<typeof buildHyperDocumentWritePlan>) {
    for (const item of plan.textsToCreate) {
      await write('CreateText', [TextDeltaPayloadPBSchema, { documentId, textId: item.textId, oneOfDelta: { case: 'delta', value: item.delta } }]);
    }
    await write('ApplyAction', [ApplyActionPayloadPBSchema, { documentId, actions: plan.actions }]);
  }

  beforeAll(async () => {
    await core.start(() => {});
    expect(await core.init({
      root: dataDir, app_version: '0.11.4', custom_app_path: dataDir, origin_app_path: dataDir,
      device_id: 'electron-hyperdoc-test', platform: 'windows', authenticator_type: 0,
      hypertask_cloud_config: { base_url: '', ws_base_url: '', gotrue_url: '' }, envs: {},
    })).toBe(0);
    await call('SignUp', UserProfilePBSchema, [SignUpPayloadPBSchema, { email: 'anon@hypertask.io', name: 'Me', password: 'Guest!@123456', authType: AuthTypePB.Local, deviceId: 'electron-hyperdoc-test' }]);
    const setting = await call('GetCurrentWorkspaceSetting', WorkspaceLatestPBSchema);
    const views = await call('ReadWorkspaceViews', RepeatedViewPBSchema, [GetWorkspaceViewPBSchema, { value: setting.workspaceId }]);
    parentId = views.items[0]!.id;
  }, 60_000);

  afterAll(async () => {
    await core.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('converges when two writers save from the same legacy snapshot (no partial commit, one state block)', async () => {
    const documentId = await legacyDocument('Concurrent legacy', ['Legacy text']);
    const snapshot = await open(documentId);
    const first = hyperDocumentDefaultPayload('markdown', { markdown: 'First writer' });
    const second = hyperDocumentDefaultPayload('markdown', { markdown: 'Second writer' });
    await applyPlan(documentId, buildHyperDocumentWritePlan(snapshot, first));
    // The stale second plan must fail before committing anything, or succeed completely.
    let secondFailed = false;
    try {
      await applyPlan(documentId, buildHyperDocumentWritePlan(snapshot, second));
    } catch {
      secondFailed = true;
    }
    const after = await open(documentId);
    expect(stateBlocks(after)).toHaveLength(1);
    const stored = readHyperDocumentFromData(after).markdown;
    expect(stored).toBe(secondFailed ? 'First writer' : 'Second writer');
    expect(await text(documentId)).toContain(stored);
    // Re-reading is stable.
    expect(readHyperDocumentFromData(await open(documentId)).markdown).toBe(stored);
  });

  it('serializes concurrent HyperDocument writers through the main-process writer', async () => {
    const documentId = await legacyDocument('Concurrent writer', ['Legacy text']);
    const base = (await import('@shared/HyperDocumentModel')).readHyperDocument(await open(documentId)).fingerprint;
    const payload = (markdown: string): HyperDocumentPayload => hyperDocumentDefaultPayload('markdown', { markdown });
    const results = await Promise.all([
      hyperDocumentWrite(request, { documentId, payload: payload('From the page'), base }),
      hyperDocumentWrite(request, { documentId, payload: payload('From the bot'), base }),
    ]);
    // Exactly one wins; the other reports a conflict instead of overwriting.
    expect(results.map(result => result.status).sort()).toEqual(['conflict', 'saved']);
    const after = await open(documentId);
    expect(stateBlocks(after)).toHaveLength(1);
    const stored = readHyperDocumentFromData(after).markdown;
    expect(['From the page', 'From the bot']).toContain(stored);
    expect(await text(documentId)).toContain(stored);
  });

  it('keeps blocks it cannot represent and imports edits other editors make to the mirror', async () => {
    const documentId = await legacyDocument('Legacy with video', ['Intro paragraph']);
    const doc = await open(documentId);
    const page = doc.blocks[doc.pageId]!;
    await write('ApplyAction', [ApplyActionPayloadPBSchema, { documentId, actions: [{
      action: BlockActionTypePB.Insert,
      payload: {
        oneOfBlock: { case: 'block', value: { id: 'video_1', ty: 'video', data: JSON.stringify({ url: 'https://example.com/v.mp4' }), parentId: doc.pageId, childrenId: 'video_1_children' } },
        oneOfParentId: { case: 'parentId', value: page.id },
        oneOfPrevId: { case: 'prevId', value: doc.meta!.childrenMap[page.childrenId]!.children[0]! },
      },
    }] }]);

    const saved = await hyperDocumentWrite(request, { documentId, payload: hyperDocumentDefaultPayload('markdown', { markdown: 'Intro paragraph\n\n## Added by HyperDocument' }) });
    expect(saved.status).toBe('saved');
    const afterSave = await open(documentId);
    expect(afterSave.blocks.video_1?.ty).toBe('video');

    // A standard editor changes the mirror paragraph's text.
    const mirror = Object.values(afterSave.blocks).find(block => block.ty === 'paragraph' && JSON.parse(block.data || '{}').hyper_text_mirror === true)!;
    const mirrorTextId = mirror.oneOfExternalId.case === 'externalId' ? mirror.oneOfExternalId.value : '';
    const current = JSON.parse(afterSave.meta!.textMap[mirrorTextId]!) as Array<{ insert: string }>;
    const length = current.reduce((sum, op) => sum + op.insert.length, 0);
    await write('ApplyTextDeltaEvent', [TextDeltaPayloadPBSchema, { documentId, textId: mirrorTextId, oneOfDelta: { case: 'delta', value: JSON.stringify([{ retain: length }, { insert: '\n\nWritten in another app' }]) } }]);
    expect(await text(documentId)).toContain('Written in another app');

    const imported = (await import('@shared/HyperDocumentModel')).readHyperDocument(await open(documentId));
    expect(imported.importedMirrorEdit).toBe(true);
    expect(imported.payload.markdown).toContain('Written in another app');
    expect(imported.preservedBlocks.map(block => block.type)).toEqual(['video']);

    // The next HyperDocument save keeps the imported text and the video.
    const next = { ...imported.payload, markdown: `${imported.payload.markdown}\n\nMore` };
    expect((await hyperDocumentWrite(request, { documentId, payload: next, base: imported.fingerprint })).status).toBe('saved');
    const final = await open(documentId);
    expect(readHyperDocumentFromData(final).markdown).toContain('Written in another app');
    expect(final.blocks.video_1?.ty).toBe('video');
    expect(await text(documentId)).toContain('Written in another app');
  });
});
