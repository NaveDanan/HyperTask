// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { create, fromBinary, toBinary, type DescMessage } from '@bufbuild/protobuf';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildHyperDocumentInitialData,
  hyperDocumentDefaultPayload,
  hyperDocumentFingerprint,
  hyperDocumentSwitchMode,
  readHyperDocument,
  readHyperDocumentFromData,
  type HyperDocumentPayload,
} from '@shared/HyperDocumentModel';
import { HyperDocumentCoreFake } from '@shared/HyperDocumentCoreFake';
import { hyperCoreWithDocumentWrites, hyperDocumentWrite } from '@shared/HyperDocumentWriter';
import { DocumentDataPBSchema, OpenDocumentPayloadPBSchema } from '@shared/protobuf/hyper-document/entities_pb';
import { DocumentNotification } from '@shared/protobuf/hyper-document/notification_pb';
import { HyperErrorSchema } from '@shared/protobuf/hyper-error/errors_pb';
import { ViewLayoutPB, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';

const mocks = vi.hoisted(() => ({
  core: null as unknown as HyperDocumentCoreFake,
  updateView: vi.fn(),
  docListeners: new Set<(type: number, result: { ok: true; value: Uint8Array }) => void>(),
  viewListeners: new Set<(view: unknown) => void>(),
}));

async function coreResult<D extends DescMessage | undefined>(event: string, payload: Uint8Array, output?: D) {
  const reply = await mocks.core.request(event, payload);
  if (reply.status === 0) return { ok: true as const, value: output ? fromBinary(output, reply.payload) : undefined };
  return { ok: false as const, error: fromBinary(HyperErrorSchema, reply.payload) };
}
const openPayload = (input: { documentId: string }) => toBinary(OpenDocumentPayloadPBSchema, create(OpenDocumentPayloadPBSchema, input));

vi.mock('@/backend/events/hyper-document', () => ({
  DocumentEventOpenDocument: (input: { documentId: string }) => coreResult('OpenDocument', openPayload(input), DocumentDataPBSchema),
  DocumentEventGetDocumentData: (input: { documentId: string }) => coreResult('GetDocumentData', openPayload(input), DocumentDataPBSchema),
  DocumentEventCloseDocument: (input: { documentId: string }) => coreResult('CloseDocument', openPayload(input)),
}));

vi.mock('@/backend/notifications', () => ({
  NotificationSource: { Document: 'Document', Folder: 'Workspace' },
  listen: (_source: string, handler: (type: number, result: { ok: true; value: Uint8Array }) => void) => {
    mocks.docListeners.add(handler);
    return () => mocks.docListeners.delete(handler);
  },
}));

vi.mock('@/features/view/view-service', () => ({
  ViewBackendService: { updateView: (...args: unknown[]) => mocks.updateView(...args) },
}));

vi.mock('@/features/view-header/view-listener', () => ({
  listenView: (_viewId: string, handlers: { onViewUpdated?: (view: unknown) => void }) => {
    if (handlers.onViewUpdated) mocks.viewListeners.add(handlers.onViewUpdated);
    return () => {
      if (handlers.onViewUpdated) mocks.viewListeners.delete(handlers.onViewUpdated);
    };
  },
}));

import { HyperDocumentSession, hyperFlushOpenDocuments } from './HyperDocumentService';

const DOC = 'doc-1';
const makeView = () => create(ViewPBSchema, { id: DOC, name: 'Project Home', parentViewId: 'proj-1', layout: ViewLayoutPB.Document });
const md = (markdown: string): HyperDocumentPayload => hyperDocumentDefaultPayload('markdown', { markdown });
const stored = () => readHyperDocumentFromData(mocks.core.get(DOC));
const applyCount = () => mocks.core.events.filter((event) => event === 'ApplyAction').length;
/** Hyper-Bot (or any other writer in main) saving the page. */
const botWrites = async (payload: HyperDocumentPayload) => {
  const result = await hyperDocumentWrite(mocks.core.request, { documentId: DOC, payload });
  expect(result.status).toBe('saved');
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('HyperDocumentSession', () => {
  const storage = new Map<string, string>();

  beforeEach(() => {
    vi.clearAllMocks();
    storage.clear();
    mocks.docListeners.clear();
    mocks.viewListeners.clear();
    mocks.core = new HyperDocumentCoreFake();
    mocks.core.docs.set(DOC, buildHyperDocumentInitialData(md('# Initial')));
    // Like the core: every change notifies DidReceiveUpdate (after the write returns).
    mocks.core.onChange = () => queueMicrotask(() => {
      for (const listener of mocks.docListeners) listener(DocumentNotification.DidReceiveUpdate, { ok: true, value: new Uint8Array() });
    });
    const request = hyperCoreWithDocumentWrites(mocks.core.request);
    vi.stubGlobal('window', { hypertask: { core: { request } } });
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
    });
    mocks.updateView.mockImplementation(async ({ extra }: { extra?: string }) => ({
      ok: true,
      value: create(ViewPBSchema, { ...makeView(), ...(extra ? { oneOfExtra: { case: 'extra', value: extra } } : {}) }),
    }));
  });

  const sessions: HyperDocumentSession[] = [];
  const track = (session: HyperDocumentSession) => (sessions.push(session), session);

  afterEach(async () => {
    vi.useRealTimers();
    for (const session of sessions.splice(0)) session.dispose();
    await settle();
    vi.unstubAllGlobals();
  });

  it('saves through the writer, ignores its own echo by version, and shows a page Hyper-Bot changed', async () => {
    const session = track(new HyperDocumentSession(makeView(), { debounceMs: 5000 }));
    await session.start();
    expect(session.getSnapshot()).toMatchObject({ status: 'ready', payload: { markdown: '# Initial' } });

    const edited = { ...session.getSnapshot().payload, mode: 'html' as const, html: '<h1>User Edit</h1>' };
    session.update(edited);
    await session.flush();
    await settle();
    expect(session.getSnapshot()).toMatchObject({ status: 'saved', dirty: false, revision: 1 });
    expect(stored()).toMatchObject({ mode: 'html', html: '<h1>User Edit</h1>' });
    expect(mocks.updateView).toHaveBeenCalledTimes(1);

    // An external write right after the save is not swallowed by a time window.
    await botWrites(hyperDocumentDefaultPayload('interactive', { openui: 'root = Root([Heading("Bot Dashboard", 1)])' }));
    await vi.waitFor(() => expect(session.getSnapshot().payload.mode).toBe('interactive'));
    expect(session.getSnapshot()).toMatchObject({ status: 'ready', dirty: false, revision: 2 });

    session.dispose();
    await vi.waitFor(() => expect(mocks.core.events).toContain('CloseDocument'));
  });

  it('shows another editor’s write that lands between its save and the confirming read, and never saves over it', async () => {
    const session = track(new HyperDocumentSession(makeView(), { debounceMs: 60_000 }));
    await session.start();
    let applied = false, raced = false;
    mocks.core.before = (event) => {
      if (event === 'ApplyAction') applied = true;
      // Right after this session's write, before the writer reads storage back, another editor replaces the page.
      else if (event === 'GetDocumentData' && applied && !raced) {
        raced = true;
        mocks.core.docs.set(DOC, buildHyperDocumentInitialData(md('# Other editor')));
      }
    };
    session.update(md('# Mine'));
    await session.flush();
    mocks.core.before = undefined;
    expect(raced).toBe(true);
    // The queued reload sees a version other than the one this session saved and shows it (the page is clean).
    await vi.waitFor(() => expect(session.getSnapshot().payload).toMatchObject({ markdown: '# Other editor' }));
    expect(session.getSnapshot()).toMatchObject({ dirty: false, conflict: null });
    // The next edit is based on the other editor's version, so nothing of theirs is lost unseen.
    session.update(md('# Other editor, then mine'));
    await session.flush();
    expect(stored().markdown).toBe('# Other editor, then mine');
  });

  it('opens a standard page longer than the editor holds read-only, so a save never cuts off its end', async () => {
    const long = 'x'.repeat(250_000);
    mocks.core.docs.set(DOC, create(DocumentDataPBSchema, {
      pageId: 'p1',
      blocks: {
        p1: { id: 'p1', ty: 'page', data: '{}', parentId: '', childrenId: 'c_root' },
        para: { id: 'para', ty: 'paragraph', data: '{}', parentId: 'p1', childrenId: 'para_c',
          oneOfExternalId: { case: 'externalId', value: 'para_t' }, oneOfExternalType: { case: 'externalType', value: 'text' } },
      },
      meta: { childrenMap: { c_root: { children: ['para'] }, para_c: { children: [] } }, textMap: { para_t: JSON.stringify([{ insert: long }]) } },
    }));
    const session = track(new HyperDocumentSession(makeView(), { debounceMs: 60_000 }));
    await session.start();
    expect(session.getSnapshot()).toMatchObject({ status: 'ready', unsupported: true });
    expect(session.getSnapshot().notice).toContain('too long to edit here');
    const writes = applyCount();
    session.update(md('# Short edit'));
    await session.flush();
    expect(applyCount()).toBe(writes);
    expect(JSON.parse(mocks.core.get(DOC).meta!.textMap.para_t!)[0].insert).toHaveLength(250_000);
  });

  it('keeps typing done while a reload reads and shows a conflict instead of replacing it', async () => {
    const session = track(new HyperDocumentSession(makeView(), { debounceMs: 60_000 }));
    await session.start();
    mocks.docListeners.clear(); // this test drives the reload itself
    await botWrites(md('# Bot version'));
    // The reload starts while the page is clean; the read is slow.
    let release!: () => void;
    const reading = new Promise<void>((resolve) => { release = resolve; });
    mocks.core.before = (event) => (event === 'GetDocumentData' ? reading : undefined);
    const reload = session.reloadFromExternalChange();
    session.update(md('# Initial, plus my typing'));
    release();
    await reload;
    mocks.core.before = undefined;

    expect(session.getSnapshot()).toMatchObject({
      status: 'conflict',
      dirty: true,
      payload: { markdown: '# Initial, plus my typing' },
      conflict: { payload: { markdown: '# Bot version' } },
    });
    // Autosave pauses: nothing overwrites the other version until the owner decides.
    const writes = applyCount();
    await session.flush();
    expect(applyCount()).toBe(writes);
    expect(stored().markdown).toBe('# Bot version');

    await session.keepDraft();
    expect(session.getSnapshot()).toMatchObject({ status: 'saved', dirty: false, conflict: null });
    expect(stored().markdown).toBe('# Initial, plus my typing');
  });

  it('refuses a save based on an old version and can load the other version instead', async () => {
    const session = track(new HyperDocumentSession(makeView(), { debounceMs: 60_000 }));
    await session.start();
    mocks.docListeners.clear(); // the external change notification is lost
    await botWrites(md('# Bot version'));
    session.update(md('# My draft'));
    await session.flush();
    expect(session.getSnapshot()).toMatchObject({ status: 'conflict', payload: { markdown: '# My draft' }, conflict: { payload: { markdown: '# Bot version' } } });
    expect(stored().markdown).toBe('# Bot version');

    session.loadOtherVersion();
    expect(session.getSnapshot()).toMatchObject({ status: 'ready', dirty: false, conflict: null, payload: { markdown: '# Bot version' } });
    session.update(md('# Bot version, edited'));
    await session.flush();
    expect(stored().markdown).toBe('# Bot version, edited');
  });

  it('says Saved only when storage holds the saved version', async () => {
    const session = track(new HyperDocumentSession(makeView(), { debounceMs: 60_000 }));
    await session.start();
    session.update(md('# Saved for real'));
    await session.flush();
    expect(session.getSnapshot().status).toBe('saved');
    expect(readHyperDocument(mocks.core.get(DOC)).fingerprint).toBe(hyperDocumentFingerprint(session.getSnapshot().payload));
  });

  it('backs off between retries when saving keeps failing, then recovers', async () => {
    vi.useFakeTimers();
    const session = track(new HyperDocumentSession(makeView(), { debounceMs: 60_000, retryDelaysMs: [1_000, 4_000] }));
    await session.start();
    let failing = true;
    mocks.core.before = (event) => {
      if (event === 'ApplyAction' && failing) throw new Error('The block is not found');
    };
    session.update(md('# Persisting'));
    const first = session.flush();
    await vi.advanceTimersByTimeAsync(500);
    await first;
    expect(session.getSnapshot()).toMatchObject({ status: 'error', dirty: true });
    const afterFirst = applyCount();
    expect(afterFirst).toBe(3); // the writer re-reads and retries twice, with a short backoff
    // The first save failed at ~200ms; the next try waits a full second.
    await vi.advanceTimersByTimeAsync(600);
    expect(applyCount()).toBe(afterFirst); // no tight retry loop
    await vi.advanceTimersByTimeAsync(400);
    expect(applyCount()).toBe(afterFirst * 2);
    failing = false;
    await vi.advanceTimersByTimeAsync(4_500);
    expect(session.getSnapshot()).toMatchObject({ status: 'saved', dirty: false });
    expect(stored().markdown).toBe('# Persisting');
    session.dispose();
  });

  it('saves pending edits of open and closing pages when the app quits', async () => {
    const open = track(new HyperDocumentSession(makeView(), { debounceMs: 60_000 }));
    await open.start();
    open.update(md('# Typed right before quitting'));
    await hyperFlushOpenDocuments();
    expect(stored().markdown).toBe('# Typed right before quitting');
    expect(open.getSnapshot().dirty).toBe(false);
    open.dispose();
  });

  it("saves a pending edit when the page closes and keeps the other modes' content on a mode switch", async () => {
    const session = track(new HyperDocumentSession(makeView(), { debounceMs: 60_000 }));
    await session.start();

    session.update(hyperDocumentSwitchMode(session.getSnapshot().payload, 'html'), { immediate: true });
    await session.flush();
    const extra = JSON.parse((mocks.updateView.mock.calls[0]![0] as { extra: string }).extra) as Record<string, unknown>;
    expect(extra.hyper_doc_mode).toBe('html');
    expect(stored()).toMatchObject({ mode: 'html', markdown: '# Initial' });
    expect(stored().html).toContain('<h1>Initial</h1>');

    session.update({ ...session.getSnapshot().payload, html: '<h1>Last words</h1>' });
    session.dispose();
    await vi.waitFor(() => expect(mocks.core.events).toContain('CloseDocument'));
    expect(stored().html).toBe('<h1>Last words</h1>');
    expect(storage.size).toBe(0);
  });

  it('keeps a draft that could not be saved at close and offers it again next time', async () => {
    const session = track(new HyperDocumentSession(makeView(), { debounceMs: 60_000 }));
    await session.start();
    mocks.docListeners.clear();
    await botWrites(md('# Bot version'));
    session.update(md('# Unsaved draft'));
    await session.flush(); // conflict
    session.dispose();
    await settle();
    expect(stored().markdown).toBe('# Bot version');

    const reopened = track(new HyperDocumentSession(makeView()));
    await reopened.start();
    expect(reopened.getSnapshot()).toMatchObject({
      status: 'conflict',
      payload: { markdown: '# Unsaved draft' },
      conflict: { payload: { markdown: '# Bot version' } },
    });
    reopened.loadOtherVersion();
    expect(storage.size).toBe(0);
    reopened.dispose();
  });

  it('opens pages with blocks from other editors and tells the owner they are kept', async () => {
    const doc = mocks.core.docs.get(DOC)!;
    const page = doc.blocks[doc.pageId]!;
    doc.blocks.video = create((await import('@shared/protobuf/hyper-document/entities_pb')).BlockPBSchema, { id: 'video', ty: 'video', data: '{"url":"https://example.com/v.mp4"}', parentId: doc.pageId, childrenId: 'video_c' });
    doc.meta!.childrenMap.video_c = { $typeName: 'ChildrenPB', children: [] } as never;
    doc.meta!.childrenMap[page.childrenId]!.children.push('video');
    const session = track(new HyperDocumentSession(makeView(), { debounceMs: 60_000 }));
    await session.start();
    expect(session.getSnapshot().notice).toContain('kept');
    session.update(md('# Edited'));
    await session.flush();
    expect(mocks.core.get(DOC).blocks.video?.ty).toBe('video');
    session.dispose();
  });
});

describe('the quit flush handshake', () => {
  it('registers with the preload once a page opens', async () => {
    const onFlushRequest = vi.fn();
    mocks.core = new HyperDocumentCoreFake();
    mocks.core.docs.set(DOC, buildHyperDocumentInitialData(md('x')));
    vi.stubGlobal('window', { hypertask: { core: { request: mocks.core.request } } });
    vi.stubGlobal('hypertask', { core: { onFlushRequest } });
    vi.resetModules();
    const { HyperDocumentSession: Fresh, hyperFlushOpenDocuments: flushAll } = await import('./HyperDocumentService');
    const session = new Fresh(makeView());
    await session.start();
    expect(onFlushRequest).toHaveBeenCalledWith(flushAll);
    session.dispose();
    vi.unstubAllGlobals();
  });
});
