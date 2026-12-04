// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { fromBinary } from '@bufbuild/protobuf';
import {
  HyperDocumentPayloadSchema,
  hyperDocumentDefaultPayload,
  hyperDocumentFingerprint,
  hyperDocumentPayloadsEqual,
  hyperDocumentViewExtra,
  hyperMergeDocumentViewExtra,
  readHyperDocument,
  type HyperDocumentPayload,
  type HyperDocumentRead,
} from '@shared/HyperDocumentModel';
import {
  HYPER_DOCUMENT_WRITE_EVENT,
  hyperDocumentWriteReply,
  hyperDocumentWriteRequest,
  type HyperDocumentWriteInput,
  type HyperDocumentWriteResult,
} from '@shared/HyperDocumentWriter';
import type { DocumentDataPB } from '@shared/protobuf/hyper-document/entities_pb';
import { DocumentNotification } from '@shared/protobuf/hyper-document/notification_pb';
import { HyperErrorSchema } from '@shared/protobuf/hyper-error/errors_pb';
import type { ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import {
  DocumentEventCloseDocument,
  DocumentEventGetDocumentData,
  DocumentEventOpenDocument,
} from '@/backend/events/hyper-document';
import { listen, NotificationSource } from '@/backend/notifications';
import { ViewBackendService } from '@/features/view/view-service';
import { listenView } from '@/features/view-header/view-listener';
import { hyperRegisterUnsavedGuard } from '@/features/tabs/HyperTabGuards';

export type HyperDocumentStatus = 'loading' | 'ready' | 'saving' | 'saved' | 'error' | 'conflict';

export interface HyperDocumentConflict {
  /** The version saved elsewhere (Hyper-Bot, another window or app) while this page had unsaved edits. */
  payload: HyperDocumentPayload;
  fingerprint: string;
}

export interface HyperDocumentSessionSnapshot {
  status: HyperDocumentStatus;
  /** The owner's draft; never replaced by another version while it has unsaved edits. */
  payload: HyperDocumentPayload;
  dirty: boolean;
  error: string | null;
  revision: number;
  /** Set while the draft and a version saved elsewhere disagree; autosave pauses until the owner picks one. */
  conflict?: HyperDocumentConflict | null;
  /** What opening the page imported from or kept for other editors. */
  notice?: string | null;
  /** Saved by a newer HyperTask version: shown read-only. */
  unsupported?: boolean;
}

/** Saves a page through the main-process HyperDocument writer (serialized with Hyper-Bot, version-checked). */
export async function commitHyperDocument(input: HyperDocumentWriteInput): Promise<HyperDocumentWriteResult> {
  const reply = await window.hypertask.core.request(HYPER_DOCUMENT_WRITE_EVENT, hyperDocumentWriteRequest(input));
  if (reply.status === 0) return hyperDocumentWriteReply(reply.payload);
  let message = 'Could not save the page.';
  if (reply.status === 1) {
    try {
      message = fromBinary(HyperErrorSchema, reply.payload).msg || message;
    } catch {
      // keep the generic message
    }
  }
  throw new Error(message);
}

export async function closeHyperDocument(documentId: string): Promise<void> {
  await DocumentEventCloseDocument({ documentId }).catch(() => undefined);
}

/** Reads a page; the fingerprint is the stored version the writer compares against. */
function readPage(doc: DocumentDataPB, view: ViewPB): { shown: HyperDocumentRead; fingerprint: string } {
  const stored = readHyperDocument(doc);
  // A standard document has no state yet; the page's own mode choice decides how it opens.
  const shown = stored.legacy ? readHyperDocument(doc, hyperDocumentViewExtra(view)) : stored;
  // A page longer than the editor holds shows only its start; saving that would delete the rest, so it opens read-only.
  return { shown: shown.clipped ? { ...shown, unsupported: true } : shown, fingerprint: stored.fingerprint };
}

function noticeFor(read: HyperDocumentRead): string | null {
  const parts: string[] = [];
  if (read.clipped) parts.push('This page is too long to edit here, so it opens read-only and shows only its beginning.');
  else if (read.unsupported) parts.push('This page was saved by a newer version of HyperTask, so it opens read-only here.');
  if (read.importedMirrorEdit || (!read.legacy && read.importedBlockIds.length > 0)) {
    parts.push('Changes made to this page in another editor were added to it.');
  }
  if (read.preservedBlocks.length) {
    const kinds = [...new Set(read.preservedBlocks.map((block) => block.type.replace(/_/g, ' ')))].join(', ');
    const count = read.preservedBlocks.length;
    parts.push(`${count} ${count === 1 ? 'block' : 'blocks'} from another editor (${kinds}) can't be shown here and ${count === 1 ? 'is' : 'are'} kept as ${count === 1 ? 'it is' : 'they are'}.`);
  }
  return parts.length ? parts.join(' ') : null;
}

// ---- Unsaved drafts that could not be saved (a conflict or failure at close) are kept on this device ----

const draftKey = (documentId: string) => `hyper-document-draft:${documentId}`;

function readDraft(documentId: string): HyperDocumentPayload | null {
  try {
    const raw = globalThis.localStorage?.getItem(draftKey(documentId));
    if (!raw) return null;
    const parsed = HyperDocumentPayloadSchema.safeParse((JSON.parse(raw) as { payload?: unknown }).payload);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function writeDraft(documentId: string, payload: HyperDocumentPayload) {
  try {
    globalThis.localStorage?.setItem(draftKey(documentId), JSON.stringify({ payload, savedAt: Date.now() }));
  } catch {
    // storage full or unavailable: the draft stays in memory only
  }
}

function clearDraft(documentId: string) {
  try {
    globalThis.localStorage?.removeItem(draftKey(documentId));
  } catch {
    // ignore
  }
}

// ---- Quit flush: main asks every window to save before it stops the core ----

const liveSessions = new Set<HyperDocumentSession>();
const closingSessions = new Set<Promise<void>>();
let quitFlushRegistered = false;
// A tab close the owner did not start (Hyper-Bot) is refused while the page has edits that are not saved yet.
hyperRegisterUnsavedGuard((pageId) => [...liveSessions].some((session) => session.hasUnsavedEdits(pageId)));

/** Saves every open page's pending edit, including pages that are closing. */
export async function hyperFlushOpenDocuments(): Promise<void> {
  await Promise.allSettled([...[...liveSessions].map((session) => session.flush()), ...closingSessions]);
}

function registerQuitFlush() {
  if (quitFlushRegistered) return;
  quitFlushRegistered = true;
  try {
    (globalThis as { hypertask?: Partial<Window['hypertask']> }).hypertask?.core?.onFlushRequest?.(hyperFlushOpenDocuments);
  } catch {
    quitFlushRegistered = false;
  }
}

const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000];

/**
 * A live document page: debounced autosave through the main-process writer, and live reloads when the page
 * changes elsewhere (Hyper-Bot, another window or app).
 *
 * Every save names the stored version the draft is based on, and a reload compares stored versions, so the
 * session never relies on timing: its own saves are recognized by version, a reload never replaces a draft with
 * unsaved edits (including typing that happens while the reload reads), and a version saved elsewhere while the
 * page has unsaved edits becomes a conflict the owner resolves.
 */
export class HyperDocumentSession {
  private view: ViewPB;
  private state: HyperDocumentSessionSnapshot;
  /** The stored version the draft is based on, and its fingerprint. */
  private base: HyperDocumentPayload;
  private baseFingerprint: string | null = null;
  /** Counts local edits, so an edit made while a reload reads is never lost. */
  private generation = 0;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAttempt = 0;
  private saveQueue: Promise<void> = Promise.resolve();
  private writing = false;
  private reloadQueued = false;
  private disposed = false;
  private stopDocListener: (() => void) | null = null;
  private stopViewListener: (() => void) | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly debounceMs: number;
  private readonly retryDelaysMs: readonly number[];
  private readonly onViewUpdated?: (view: ViewPB) => void;

  constructor(
    view: ViewPB,
    options: { debounceMs?: number; retryDelaysMs?: readonly number[]; onViewUpdated?: (view: ViewPB) => void } = {},
  ) {
    this.view = view;
    this.debounceMs = options.debounceMs ?? 450;
    this.retryDelaysMs = options.retryDelaysMs ?? RETRY_DELAYS_MS;
    this.onViewUpdated = options.onViewUpdated;
    const initialExtra = hyperDocumentViewExtra(view);
    const initial = hyperDocumentDefaultPayload(initialExtra.mode ?? 'markdown', {
      markdownView: initialExtra.markdownView ?? 'plain',
    });
    this.base = initial;
    this.state = {
      status: 'loading',
      payload: initial,
      dirty: false,
      error: null,
      revision: 0,
      conflict: null,
      notice: null,
      unsupported: false,
    };
  }

  readonly getSnapshot = (): HyperDocumentSessionSnapshot => this.state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit(patch: Partial<HyperDocumentSessionSnapshot>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      listener();
    }
  }

  async start(): Promise<void> {
    if (this.disposed) return;
    this.emit({ status: 'loading', error: null });
    try {
      const result = await DocumentEventOpenDocument({ documentId: this.view.id });
      if (!result.ok) throw new Error(result.error.msg || 'Could not open document.');
      if (this.disposed) {
        void closeHyperDocument(this.view.id);
        return;
      }
      const { shown, fingerprint } = readPage(result.value, this.view);
      this.base = shown.payload;
      this.baseFingerprint = fingerprint;
      liveSessions.add(this);
      registerQuitFlush();

      // A draft kept from a session that could not save comes back as a conflict, unless storage already has it.
      const draft = readDraft(this.view.id);
      const conflict =
        draft && !hyperDocumentPayloadsEqual(draft, shown.payload) && !shown.unsupported
          ? { payload: shown.payload, fingerprint }
          : null;
      if (!conflict) clearDraft(this.view.id);
      this.emit({
        status: conflict ? 'conflict' : 'ready',
        payload: conflict ? draft! : shown.payload,
        dirty: conflict !== null,
        error: null,
        conflict,
        notice: noticeFor(shown),
        unsupported: shown.unsupported,
        revision: this.state.revision + 1,
      });

      this.stopDocListener = listen<DocumentNotification>(
        NotificationSource.Document,
        (type, result) => {
          if (this.disposed || !result.ok) return;
          if (type === DocumentNotification.DidReceiveUpdate) {
            void this.reloadFromExternalChange();
          }
        },
        this.view.id,
      );

      this.stopViewListener = listenView(this.view.id, {
        onViewUpdated: (updated) => {
          if (this.disposed) return;
          this.view = updated;
          this.onViewUpdated?.(updated);
        },
      });
    } catch (error) {
      if (this.disposed) return;
      this.emit({
        status: 'error',
        error: error instanceof Error ? error.message : 'Could not load document.',
      });
    }
  }

  /** Applies an editor update immediately to UI state and queues a debounced save. */
  update(next: HyperDocumentPayload, options: { immediate?: boolean } = {}): void {
    if (this.disposed || this.state.unsupported) return;
    if (hyperDocumentPayloadsEqual(this.state.payload, next)) return;

    this.generation += 1;
    const dirty = !hyperDocumentPayloadsEqual(this.base, next);
    this.emit({
      payload: next,
      dirty,
      error: null,
      ...(this.state.status === 'error' ? { status: 'ready' as const } : {}),
    });

    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    // While another version is waiting for the owner's choice, edits stay in the draft and are kept on this device.
    if (this.state.conflict) {
      writeDraft(this.view.id, next);
      return;
    }

    if (options.immediate) {
      void this.flush();
      return;
    }

    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.flush();
    }, this.debounceMs);
  }

  /** Saves any pending edit now. Never rejects; failures show in the snapshot and are retried with backoff. */
  flush(): Promise<void> {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const work = this.saveQueue.then(() => this.persistPending());
    this.saveQueue = work.catch(() => undefined);
    return work;
  }

  /** Keeps the current draft on this device if it has unsaved edits (e.g. when the window is closing). */
  preserveDraft(): void {
    if (this.state.dirty) writeDraft(this.view.id, this.state.payload);
  }

  /** This page has edits not saved yet: pending, being written, failed, or in conflict with another version. */
  hasUnsavedEdits(pageId: string): boolean {
    if (this.view.id !== pageId) return false;
    return this.state.dirty || Boolean(this.state.conflict) || this.saveTimer !== null || this.writing;
  }

  private async persistPending(): Promise<void> {
    if (this.baseFingerprint === null || this.state.conflict || this.state.unsupported) return;
    const target = this.state.payload;
    if (hyperDocumentPayloadsEqual(this.base, target)) {
      if (this.state.dirty && !this.disposed) this.emit({ dirty: false, status: 'saved' });
      return;
    }

    this.writing = true;
    if (!this.disposed) this.emit({ status: 'saving', error: null });
    try {
      const result = await commitHyperDocument({ documentId: this.view.id, payload: target, base: this.baseFingerprint });
      this.retryAttempt = 0;
      if (result.status === 'conflict') {
        writeDraft(this.view.id, this.state.payload);
        if (!this.disposed) {
          this.emit({ status: 'conflict', dirty: true, conflict: { payload: result.payload, fingerprint: result.fingerprint } });
        }
        return;
      }
      this.base = target;
      // The base is the version this session saved. Storage holds something else only when another editor wrote right
      // after: the reload then sees a different version and shows it (or a conflict), never pairing theirs with ours.
      this.baseFingerprint = hyperDocumentFingerprint(target);
      if (result.fingerprint !== this.baseFingerprint) this.reloadQueued = true;
      await this.syncViewExtra(target);
      const dirty = !hyperDocumentPayloadsEqual(this.base, this.state.payload);
      if (!dirty) clearDraft(this.view.id);
      if (!this.disposed) this.emit({ status: dirty ? 'saving' : 'saved', dirty, error: null });
    } catch (error) {
      writeDraft(this.view.id, this.state.payload);
      if (!this.disposed) {
        this.emit({
          status: 'error',
          dirty: true,
          error: error instanceof Error ? error.message : 'Could not save document.',
        });
        this.scheduleRetry();
      }
    } finally {
      this.writing = false;
      if (this.reloadQueued && !this.disposed) {
        this.reloadQueued = false;
        void this.reloadFromExternalChange();
      }
    }
  }

  private scheduleRetry() {
    const delay = this.retryDelaysMs[Math.min(this.retryAttempt, this.retryDelaysMs.length - 1)] ?? 30_000;
    this.retryAttempt += 1;
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.flush();
    }, delay);
  }

  private async syncViewExtra(payload: HyperDocumentPayload) {
    const currentExtra = hyperDocumentViewExtra(this.view);
    if (currentExtra.mode === payload.mode && currentExtra.markdownView === payload.markdownView) return;
    const extra = hyperMergeDocumentViewExtra(this.view, { mode: payload.mode, markdownView: payload.markdownView });
    const updated = await ViewBackendService.updateView({ viewId: this.view.id, extra }).catch(() => null);
    if (updated?.ok) this.view = updated.value;
  }

  /**
   * Reloads when the page changed elsewhere. The session's own saves match the stored version and are ignored;
   * a clean page shows the new version; a page with unsaved edits keeps its draft and shows a conflict.
   * `force` reloads even when the stored version looks unchanged.
   */
  async reloadFromExternalChange(force = false): Promise<void> {
    if (this.disposed) return;
    if (this.writing) {
      // Compare after the save settles, against the version it saved.
      this.reloadQueued = true;
      return;
    }
    const generation = this.generation;
    const result = await DocumentEventGetDocumentData({ documentId: this.view.id });
    if (this.disposed || !result.ok) return;
    if (this.writing) {
      this.reloadQueued = true;
      return;
    }

    const { shown, fingerprint } = readPage(result.value, this.view);
    if (!force && fingerprint === this.baseFingerprint && !this.state.conflict) return;

    const draft = this.state.payload;
    if (hyperDocumentPayloadsEqual(shown.payload, draft)) {
      this.base = shown.payload;
      this.baseFingerprint = fingerprint;
      clearDraft(this.view.id);
      this.emit({
        dirty: false,
        conflict: null,
        notice: noticeFor(shown) ?? this.state.notice ?? null,
        ...(this.state.status === 'conflict' ? { status: 'saved' as const } : {}),
      });
      return;
    }

    const hasUnsavedEdits =
      !hyperDocumentPayloadsEqual(this.base, draft) ||
      generation !== this.generation ||
      this.saveTimer !== null ||
      Boolean(this.state.conflict);
    if (hasUnsavedEdits) {
      writeDraft(this.view.id, draft);
      this.emit({ status: 'conflict', dirty: true, conflict: { payload: shown.payload, fingerprint } });
      return;
    }

    this.base = shown.payload;
    this.baseFingerprint = fingerprint;
    this.emit({
      status: 'ready',
      payload: shown.payload,
      dirty: false,
      error: null,
      conflict: null,
      notice: noticeFor(shown),
      unsupported: shown.unsupported,
      revision: this.state.revision + 1,
    });
  }

  /** Resolves a conflict by saving the owner's draft over the other version. */
  keepDraft(): Promise<void> {
    const conflict = this.state.conflict;
    if (!conflict || this.disposed) return Promise.resolve();
    this.base = conflict.payload;
    this.baseFingerprint = conflict.fingerprint;
    this.emit({ conflict: null, status: 'ready', dirty: !hyperDocumentPayloadsEqual(this.base, this.state.payload) });
    return this.flush();
  }

  /** Resolves a conflict by discarding the draft and showing the other version. */
  loadOtherVersion(): void {
    const conflict = this.state.conflict;
    if (!conflict || this.disposed) return;
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.base = conflict.payload;
    this.baseFingerprint = conflict.fingerprint;
    clearDraft(this.view.id);
    this.emit({
      status: 'ready',
      payload: conflict.payload,
      dirty: false,
      error: null,
      conflict: null,
      revision: this.state.revision + 1,
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.stopDocListener?.();
    this.stopDocListener = null;
    this.stopViewListener?.();
    this.stopViewListener = null;
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    liveSessions.delete(this);
    // Kept on this device until the save below lands (or for the owner to resolve next time).
    this.preserveDraft();
    const flushPromise = this.state.dirty && !this.state.conflict ? this.flush() : Promise.resolve();
    this.disposed = true;
    const documentId = this.view.id;
    const closing = flushPromise.finally(() => closeHyperDocument(documentId));
    closingSessions.add(closing);
    void closing.finally(() => closingSessions.delete(closing));
  }
}
