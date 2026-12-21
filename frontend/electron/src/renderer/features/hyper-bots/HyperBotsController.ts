import { tr } from '@/i18n';
import { hyperValidChoice } from '@shared/HyperModels';
import type { HyperBotUpload } from '@shared/HyperBotFiles';
import { hyperBotSafeChatCredential } from '@shared/HyperBotSecrets';
import type { IpcResult } from '@shared/api';
import { HYPER_BOTS_EDIT_CHANGED, hyperBotApprovalGroupKey, type HyperBotsApi, type HyperBotsDelivery, type HyperBotsEvent, type HyperBotsMessage, type HyperBotsSettings, type HyperBotsSnapshot } from '@shared/HyperBots';
/**
 * How an edit ended. A refusal may carry its reason; when it was refused because the chat changed, `seenMessageId` is
 * the newest message now shown, for the open editor to save against next.
 */
export type HyperBotsEditOutcome = { ok: true } | { ok: false; message?: string; seenMessageId?: string };
/**
 * The open message editor of a room: the edited message, the newest message the next Save is checked against, the
 * draft, and why the last save was refused. Kept outside the transcript, so a re-render that remounts the message (a
 * regrouped or reloaded history) never loses the draft.
 */
export interface HyperBotsEditSession { readonly messageId: string; readonly seen: string; readonly draft: string; readonly notice?: string }
/** A rejected invoke (no handler, window closing) reads as a failure, so no busy flag or 'opening' phase sticks. */
function hyperBotsSettled(api: HyperBotsApi): Pick<HyperBotsApi, 'open' | 'snapshot' | 'post' | 'act' | 'edit' | 'decide' | 'saveSettings' | 'models' | 'resetRoom' | 'onEvent'> {
  const failure = (error: unknown): IpcResult<never> => ({ ok: false, kind: 'other', message: error instanceof Error ? error.message : String(error) });
  const wrap = <A extends unknown[], T>(call: (...args: A) => Promise<IpcResult<T>>) => (...args: A): Promise<IpcResult<T>> => {
    try { return Promise.resolve(call(...args)).catch(failure); } catch (error) { return Promise.resolve(failure(error)); }
  };
  return {
    open: wrap(args => api.open(args)), snapshot: wrap(args => api.snapshot(args)), post: wrap(input => api.post(input)),
    act: wrap(input => api.act(input)), edit: wrap(input => api.edit(input)),
    decide: wrap(args => api.decide(args)), saveSettings: wrap(settings => api.saveSettings(settings)), models: wrap(() => api.models()),
    resetRoom: wrap(args => api.resetRoom(args)),
    onEvent: listener => api.onEvent(listener),
  };
}
export interface HyperBotsRoomSummary {
  preview: string;
  pendingApprovals: number;
  activeRun: boolean;
  unread: boolean;
}
/** A one-line sidebar preview: replies are Markdown, so code blocks, link targets and emphasis marks are dropped. */
export const hyperBotsPreviewText = (text: string) => text.replace(/```[\s\S]*?```/g, ' ').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, '').replace(/\*\*|__|~~|`/g, '').replace(/\s+/g, ' ').trim().slice(0, 160);
export function hyperBotsRoomSummary(snapshot: HyperBotsSnapshot, unread = false): HyperBotsRoomSummary {
  const last = snapshot.messages.at(-1);
  return { preview: last ? hyperBotsPreviewText(last.text) : '',
    pendingApprovals: new Set(snapshot.approvals.filter(row => row.status === 'pending').map(hyperBotApprovalGroupKey)).size
      + snapshot.runs.filter(run => run.status === 'waiting_approval' && run.templatePicker).length,
    activeRun: snapshot.runs.some(row => row.status === 'queued' || row.status === 'running'), unread };
}
export interface HyperBotsViewState {
  loadingEarlier?: boolean;
  summaries?: Record<string, HyperBotsRoomSummary>;
  phase: 'idle' | 'opening' | 'ready' | 'unavailable';
  snapshot: HyperBotsSnapshot | null;
  /** Model IDs the endpoint offers; [] until loaded or when discovery is unavailable. */
  models: string[];
  sending: boolean;
  saving: boolean;
  /** Approvals with a decision in flight. */
  deciding: string[];
  /** The last send or decision failure; it stays until the next action. */
  error?: string;
  /** Why the last sent message differs from the draft; it stays until the next send. */
  notice?: string;
  /** A new conversation is starting: the bots save what matters to memory, then the history is cleared. */
  resetting?: boolean;
  /** What starting a new conversation did (saved to memory or not); it stays until the next action. */
  info?: string;
  /** A new conversation was not started because a bot could not save what matters: the owner may clear anyway. */
  resetKept?: boolean;
  /** The last settings save failure. */
  settingsError?: string;
  /** Why the room could not be opened or reloaded; a successful read clears it. */
  syncError?: string;
}
export type HyperBotsOutboxState = 'sending' | 'uncertain' | 'accepted';
export interface HyperBotsOutboxEntry { readonly roomId: string; readonly text: string; readonly model: string | null; readonly clientMessageId: string; readonly fileKey?: string; state: HyperBotsOutboxState; attempts: number; /** The draft this post was made from, when the sent text differs. */ typed?: string }
/**
 * The composer's draft and every unconfirmed post, outside any page or controller, so a remount never holds a stale
 * copy. An identical retry (same room, text and model) of an unaccepted post reuses its ID; other uncertain posts keep
 * theirs. Once any attempt is accepted, overlapping attempts count as accepted too, and the sent draft is cleared.
 */
export class HyperBotsOutbox {
  private entries: HyperBotsOutboxEntry[] = [];
  private readonly drafts = new Map<string, string>();
  private readonly files = new Map<string, HyperBotUpload[]>();
  private readonly fileIds = new WeakMap<HyperBotUpload, number>();
  private fileSequence = 0;
  private readonly emptyUploads: HyperBotUpload[] = [];
  private model = '';
  private readonly modelKey?: string;
  constructor(userId?: string) {
    if (!userId || typeof window === 'undefined') return;
    this.modelKey = 'hypertask.hyperBots.model.v1.' + userId;
    try {
      const saved = localStorage.getItem(this.modelKey);
      if (saved && hyperValidChoice(saved)) this.model = saved;
    } catch { /* Storage may be disabled. */ }
  }
  private readonly listeners = new Set<() => void>();
  readonly subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private changed() { for (const listener of this.listeners) listener(); }
  readonly draft = (roomId: string) => this.drafts.get(roomId) ?? '';
  readonly setDraft = (roomId: string, text: string) => { if (this.draft(roomId) !== text) { this.drafts.set(roomId, text); this.changed(); } };
  private readonly edits = new Map<string, HyperBotsEditSession>();
  /** The room's open message editor, if any (one per room). */
  readonly editing = (roomId: string): HyperBotsEditSession | undefined => this.edits.get(roomId);
  readonly setEditing = (roomId: string, session: HyperBotsEditSession | undefined) => {
    if (this.edits.get(roomId) === session) return;
    if (session) this.edits.set(roomId, session); else this.edits.delete(roomId);
    this.changed();
  };
  readonly uploads = (roomId: string) => this.files.get(roomId) ?? this.emptyUploads;
  readonly setUploads = (roomId: string, uploads: HyperBotUpload[]) => {
    if (uploads.length) this.files.set(roomId, uploads);
    else this.files.delete(roomId);
    this.changed();
  };
  /** The composer's model choice; '' means each bot's own model. */
  readonly getModel = () => this.model;
  readonly setModel = (model: string) => {
    if (this.model === model) return;
    this.model = model;
    if (this.modelKey) {
      try {
        if (model) localStorage.setItem(this.modelKey, model);
        else localStorage.removeItem(this.modelKey);
      } catch { /* The outbox still owns this session's selection. */ }
    }
    this.changed();
  };
  readonly list = (roomId: string) => this.entries.filter(entry => entry.roomId === roomId).map(entry => ({ ...entry }));
  /** Starts an attempt and returns the entry whose ID it must carry. */
  begin(roomId: string, text: string, model: string | null, uuid: () => string, uploads?: HyperBotUpload[], typed = text): HyperBotsOutboxEntry {
    const fileKey = uploads?.length ? uploads.map(upload => {
      const id = this.fileIds.get(upload) ?? ++this.fileSequence;
      this.fileIds.set(upload, id);
      return id;
    }).join(',') : undefined;
    let entry = this.entries.find(row => row.roomId === roomId && row.text === text && row.model === model && row.fileKey === fileKey && row.state !== 'accepted');
    if (!entry) this.entries.push(entry = { roomId, text, model, clientMessageId: uuid(), ...(fileKey && { fileKey }), state: 'sending', attempts: 0 });
    entry.attempts++;
    entry.state = 'sending';
    if (typed !== text) entry.typed = typed;
    else delete entry.typed;
    this.changed();
    return entry;
  }
  /** Ends an attempt; true when the room holds the message, whichever attempt delivered it. */
  end(entry: HyperBotsOutboxEntry, ok: boolean, uploads?: HyperBotUpload[]): boolean {
    entry.attempts--;
    if (ok && entry.state !== 'accepted') {
      entry.state = 'accepted';
      this.drafts.set(entry.roomId, hyperBotsDraftAfterSend(this.draft(entry.roomId), entry.typed ?? entry.text));
      if (uploads?.length) this.setUploads(entry.roomId, this.uploads(entry.roomId).filter(file => !uploads.includes(file)));
    } else if (entry.state === 'sending' && !entry.attempts) entry.state = 'uncertain';
    if (entry.state === 'accepted' && !entry.attempts) this.entries = this.entries.filter(row => row !== entry);
    this.changed();
    return entry.state === 'accepted';
  }
}
const OUTBOXES = new Map<string, HyperBotsOutbox>();
/** One outbox per signed-in user for the life of the window, so one user's drafts never show for another. */
export function hyperBotsOutbox(userId: string) {
  let outbox = OUTBOXES.get(userId);
  if (!outbox) OUTBOXES.set(userId, outbox = new HyperBotsOutbox(userId));
  return outbox;
}
const IDLE: Pick<HyperBotsViewState, 'sending' | 'saving' | 'deciding'> = { sending: false, saving: false, deciding: [] };
const INITIAL: HyperBotsViewState = { phase: 'idle', snapshot: null, models: [], ...IDLE };
const INITIAL_MESSAGES = 16;
const EARLIER_MESSAGES = 40;
/** One room of bots. Events only trigger snapshot reads; nothing is resent to recover. */
export class HyperBotsController {
  private state = INITIAL;
  private readonly listeners = new Set<() => void>();
  private generation = 0;
  private settingsRevision = 0;
  private disposed = false;
  private started = false;
  private offEvent?: () => void;
  private refreshing?: { generation: number; done: Promise<void> };
  private refreshAgain = false;
  private windowSize = INITIAL_MESSAGES;
  /** An event arrived before the room was open. */
  private missed = false;
  private modelsLoaded = false;
  private readonly summaryReads = new Map<string, { generation: number; again: boolean; done: Promise<void> }>();
  /** Edit retry IDs by room, message and sent text. */
  private readonly edits = new Map<string, string>();
  private readonly api: ReturnType<typeof hyperBotsSettled>;
  constructor(api: HyperBotsApi, readonly outbox: HyperBotsOutbox, private readonly uuid: () => string = () => crypto.randomUUID()) { this.api = hyperBotsSettled(api); }
  readonly getState = () => this.state;
  readonly subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private set(patch: Partial<HyperBotsViewState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  private current(generation: number) { return !this.disposed && generation === this.generation; }
  /** Listens first, then opens, so no change between the two is missed. Restartable after dispose. Main knows the user. */
  async start(roomId?: string) {
    this.disposed = false; this.started = true; this.missed = false;
    const generation = ++this.generation;
    this.offEvent ??= this.api.onEvent(event => this.receive(event));
    this.set({ phase: 'opening', error: undefined, syncError: undefined, settingsError: undefined, ...IDLE });
    this.windowSize = INITIAL_MESSAGES;
    const opened = await this.api.open({ roomId: roomId ?? this.state.snapshot?.roomId, limit: INITIAL_MESSAGES });
    if (!this.current(generation)) return;
    if (!opened.ok) { this.set({ phase: 'unavailable', syncError: opened.message }); return; }
    const shown = await this.withEditedMessage(opened.value, generation);
    if (!shown) return;
    this.applySnapshot(shown);
    void this.loadModels();
    void this.sweep();
    if (this.missed) { this.missed = false; void this.refresh(); }
  }
  /**
   * The snapshot a room opens with. A room left with an edit draft whose message is older than the window read is read
   * again from that message on (as refresh does), so the editor opens on it instead of reporting it gone. Undefined
   * when a newer navigation took over meanwhile.
   */
  private async withEditedMessage(snapshot: HyperBotsSnapshot, generation: number): Promise<HyperBotsSnapshot | undefined> {
    const edited = this.outbox.editing(snapshot.roomId)?.messageId;
    if (!edited || snapshot.messages.some(message => message.id === edited)) return snapshot;
    const result = await this.api.snapshot({ roomId: snapshot.roomId, limit: INITIAL_MESSAGES, fromMessageId: edited });
    if (!this.current(generation)) return undefined;
    if (!result.ok) return snapshot;
    // The window keeps the edited message, as a refresh would.
    this.windowSize = Math.max(INITIAL_MESSAGES, Math.min(100_000, result.value.messages.length));
    return { ...result.value, connections: snapshot.connections };
  }
  private applySnapshot(snapshot: HyperBotsSnapshot) {
    const summaries = snapshot.roomSummaries ? Object.fromEntries(Object.entries(snapshot.roomSummaries).map(([id, row]) => [id, {
      ...row, preview: hyperBotsPreviewText(row.preview), unread: this.state.summaries?.[id]?.unread ?? false,
    }])) : this.state.summaries;
    this.set({ phase: 'ready', snapshot, syncError: undefined, summaries: { ...summaries,
      [snapshot.roomId]: hyperBotsRoomSummary(snapshot) } });
  }
  /** Navigation cancels stale reads, never the outbox: each room retains its own draft and retry IDs. */
  async select(roomId: string) {
    if (this.disposed || roomId === this.state.snapshot?.roomId && this.state.phase === 'ready') return;
    if (!this.state.snapshot?.settings.rooms.some(room => room.id === roomId)) return;
    const generation = ++this.generation;
    this.set({ phase: 'opening', error: undefined, syncError: undefined, loadingEarlier: false, ...IDLE });
    const result = await this.api.open({ roomId, limit: INITIAL_MESSAGES });
    if (!this.current(generation)) return;
    if (!result.ok) { this.set({ phase: this.state.snapshot ? 'ready' : 'unavailable', syncError: result.message }); return; }
    this.windowSize = INITIAL_MESSAGES;
    const shown = await this.withEditedMessage(result.value, generation);
    if (!shown) return;
    this.applySnapshot(shown);
    void this.sweep();
    if (this.missed) { this.missed = false; void this.refresh(); }
  }
  /** A single sweep after open/settings; event reads are coalesced separately per other room. */
  private async sweep() {
    const snapshot = this.state.snapshot;
    if (!snapshot || snapshot.roomSummaries) return;
    await Promise.all(snapshot.settings.rooms.filter(room => room.id !== snapshot.roomId).map(room => this.readSummary(room.id)));
  }
  private readSummary(roomId: string): Promise<void> {
    const generation = this.generation;
    const existing = this.summaryReads.get(roomId);
    if (existing?.generation === generation) { existing.again = true; return existing.done; }
    const read = { generation, again: false, done: Promise.resolve() };
    const run = async () => {
      do {
        read.again = false;
        const result = await this.api.snapshot({ roomId });
        if (!this.current(generation)) return;
        if (result.ok && this.state.snapshot?.roomId !== roomId && this.state.snapshot?.settings.rooms.some(room => room.id === roomId)) {
          this.set({ summaries: { ...this.state.summaries, [roomId]: hyperBotsRoomSummary(result.value, this.state.summaries?.[roomId]?.unread) } });
        }
      } while (read.again);
    };
    read.done = run().finally(() => { if (this.summaryReads.get(roomId) === read) this.summaryReads.delete(roomId); });
    this.summaryReads.set(roomId, read);
    return read.done;
  }
  /** Reversible, so a StrictMode effect replay can start again. */
  dispose() {
    this.disposed = true; this.generation++;
    this.offEvent?.(); this.offEvent = undefined;
  }
  /** Once per controller; a failed discovery is tried again on the next start. */
  private async loadModels() {
    if (this.modelsLoaded) return;
    this.modelsLoaded = true;
    const result = await this.api.models();
    if (result.ok) this.set({ models: result.value }); else this.modelsLoaded = false;
  }
  private receive(event: HyperBotsEvent) {
    if (this.disposed) return;
    // Live agent events have their own bounded UI state; never refresh a full snapshot per plan/note.
    if (event.type === 'agent') return;
    if (event.type === 'skills' || event.type === 'templates' || event.type === 'personalization') return;
    const snapshot = this.state.snapshot;
    if (this.state.phase !== 'ready' || !snapshot) { this.missed = true; return; }
    if (event.type === 'connections') { void this.refresh(); return; }
    if (event.type === 'settings') { void this.refresh().then(() => this.sweep()); return; }
    if (event.roomId === snapshot.roomId) {
      if (event.type === 'reset') this.windowSize = INITIAL_MESSAGES;
      void this.refresh();
      return;
    }
    if (!snapshot.settings.rooms.some(room => room.id === event.roomId)) return;
    const previous = this.state.summaries?.[event.roomId] ?? { preview: '', pendingApprovals: 0, activeRun: false, unread: false };
    this.set({ summaries: { ...this.state.summaries, [event.roomId]: { ...previous, unread: previous.unread || event.type === 'message',
      ...(event.type === 'run' ? { activeRun: event.status === 'running' || event.status === 'queued' } : {}) } } });
    if (snapshot.roomSummaries) void this.refresh();
    else void this.readSummary(event.roomId);
  }
  /** Coalesced per generation: one read at a time, repeated once if more refreshes arrived meanwhile. */
  refresh(): Promise<void> {
    if (this.disposed || this.state.phase === 'opening') return Promise.resolve();
    const generation = this.generation;
    if (this.refreshing?.generation === generation) { this.refreshAgain = true; return this.refreshing.done; }
    const run = async () => {
      do {
        this.refreshAgain = false;
        const roomId = this.state.snapshot?.roomId;
        if (!roomId) return;
        const revision = this.settingsRevision;
        const shown = this.state.snapshot?.messages ?? [];
        // A message being edited stays in the window, however many messages arrive after it: the window then starts at
        // it (or at the earliest message already loaded, when that is earlier), so the open editor never scrolls away.
        const edited = this.outbox.editing(roomId)?.messageId;
        const keep = edited && !shown.some(message => message.id === edited) ? edited : undefined;
        const fromMessageId = keep ?? (this.windowSize > INITIAL_MESSAGES || edited ? shown[0]?.id : undefined);
        const result = await this.api.snapshot({ roomId, limit: this.windowSize, ...(fromMessageId && { fromMessageId }) });
        if (!this.current(generation)) return;
        // A read begun before a settings save must not erase newly created rooms or tool changes.
        if (revision !== this.settingsRevision) { this.refreshAgain = true; continue; }
        // An editor opened after this read began is not anchored in the response: read again from its message.
        if (this.outbox.editing(roomId)?.messageId !== edited) { this.refreshAgain = true; continue; }
        if (!result.ok) { this.set({ syncError: result.message }); return; }
        // A window widened to keep an edited message stays that wide, as after "Load earlier", so it never shrinks
        // under the reader when the editor closes.
        if (edited) this.windowSize = Math.max(this.windowSize, Math.min(100_000, result.value.messages.length));
        this.applySnapshot(result.value);
      } while (this.refreshAgain);
    };
    const refreshing = { generation, done: run().finally(() => { if (this.refreshing === refreshing) this.refreshing = undefined; }) };
    this.refreshing = refreshing;
    return refreshing.done;
  }
  /** Reloads the room, or opens it again when it never opened. */
  readonly reload = () => this.state.snapshot || !this.started ? this.refresh() : this.start();
  async loadEarlier() {
    const snapshot = this.state.snapshot;
    if (!snapshot?.hasEarlier || this.state.phase !== 'ready' || this.state.loadingEarlier) return;
    const generation = this.generation;
    this.windowSize = Math.min(100_000, snapshot.messages.length + EARLIER_MESSAGES);
    this.set({ loadingEarlier: true });
    try { await this.refresh(); }
    finally { if (this.current(generation)) this.set({ loadingEarlier: false }); }
  }
  /** Resolves true once the room accepted the message. A failed post keeps its ID in the outbox for an identical retry. */
  async send(text: string, model: string | null = null, uploads?: HyperBotUpload[]): Promise<boolean> {
    const snapshot = this.state.snapshot;
    if (!snapshot || this.state.phase !== 'ready' || this.state.sending || (!text.trim() && !uploads?.length)) return false;
    const typed = text;
    text = hyperBotSafeChatCredential(text);
    // The draft still holds the typed secret, so it is cleared against what was typed, not what was sent.
    const entry = this.outbox.begin(snapshot.roomId, text, model || null, this.uuid, uploads, typed);
    const generation = this.generation;
    this.set({ sending: true, error: undefined, info: undefined, resetKept: false, notice: text === typed ? undefined
      : tr('hyperBots.controller.removedCredential') });
    const result = await this.api.post({ roomId: snapshot.roomId, clientMessageId: entry.clientMessageId, text, model: entry.model, ...(uploads?.length && { uploads }) });
    // Recorded even when this controller is gone, so whichever page is open now sees the message as sent.
    // The room deduplicates by ID, so an attempt that failed after an identical one was accepted was accepted too.
    const accepted = this.outbox.end(entry, result.ok, uploads);
    if (!this.current(generation)) return accepted;
    this.set({ sending: false, ...(accepted || result.ok ? {} : { error: result.message }) });
    void this.refresh();
    return accepted;
  }
  /**
   * Replaces a sent owner message: main drops it and everything after it (replies, tool calls, approvals) and the bots
   * answer the new text from scratch. Refused while a bot of the room is still answering or waiting, and while a send or
   * another edit is in flight. An identical retry (same message and text) reuses its ID, so it is never applied twice.
   * `seenMessageId` is the room's newest message when the editor opened: main refuses the edit if anything was posted
   * since, so saving never erases a message (or its replies) sent while the editor was open. Such a refusal is not shown
   * as a chat error: the room is read again and the outcome carries the refusal and the newest message now shown, so the
   * editor stays open with the draft and a second, deliberate Save applies the edit against the newer history.
   * Saving the text the message already has is a no-op in main (nothing is dropped and no bot runs again).
   */
  async edit(messageId: string, text: string, seenMessageId: string): Promise<HyperBotsEditOutcome> {
    const snapshot = this.state.snapshot;
    if (!snapshot || this.state.phase !== 'ready' || this.state.sending || !text.trim() || !seenMessageId || hyperBotsRoomBusy(snapshot)) return { ok: false };
    const message = snapshot.messages.find(row => row.id === messageId);
    if (!message || !hyperBotsEditable(message)) return { ok: false };
    const typed = text;
    text = hyperBotSafeChatCredential(text);
    const key = JSON.stringify([snapshot.roomId, messageId, text]);
    const clientMessageId = this.edits.get(key) ?? this.uuid();
    this.edits.set(key, clientMessageId);
    const generation = this.generation;
    this.set({ sending: true, error: undefined, notice: text === typed ? undefined
      : tr('hyperBots.controller.removedCredential') });
    const result = await this.api.edit({ roomId: snapshot.roomId, messageId, clientMessageId, seenMessageId, text });
    if (result.ok) {
      this.edits.delete(key);
      // The editor closes once main took the edit, even if this page is gone meanwhile.
      if (this.outbox.editing(snapshot.roomId)?.messageId === messageId) this.outbox.setEditing(snapshot.roomId, undefined);
    }
    if (!this.current(generation)) return result.ok ? { ok: true } : { ok: false, message: result.message };
    const changed = !result.ok && result.message === HYPER_BOTS_EDIT_CHANGED;
    this.set({ sending: false, ...(result.ok || changed ? {} : { error: result.message }) });
    if (result.ok) { void this.refresh(); return { ok: true }; }
    if (!changed) { void this.refresh(); return { ok: false, message: result.message }; }
    // The newer messages are read before the editor takes the newest one as seen, so they are on screen when it does.
    await this.refresh();
    const newest = this.current(generation) && this.state.snapshot?.roomId === snapshot.roomId ? this.state.snapshot.messages.at(-1)?.id : undefined;
    return { ok: false, message: result.message, ...(newest && { seenMessageId: newest }) };
  }
  readonly act: HyperBotsApi['act'] = async input => {
    if (this.state.phase !== 'ready' || this.state.snapshot?.roomId !== input.roomId) {
      return { ok: false, kind: 'state', message: tr('hyperBots.controller.openRoomForReply') };
    }
    const result = await this.api.act(input);
    if (this.state.snapshot?.roomId === input.roomId) void this.refresh();
    return result;
  };
  /**
   * Starts a new conversation in the open room. Main first lets each bot of the room record what is important from the
   * thread in its brain (MEMORY.md / SOUL.md), then drops the history for good. Refused while a bot is still answering
   * or waiting; drafts stay.
   */
  async newConversation(force = false): Promise<boolean> {
    const snapshot = this.state.snapshot;
    if (!snapshot || this.state.phase !== 'ready' || this.state.resetting || this.state.sending || hyperBotsRoomBusy(snapshot)) return false;
    const generation = this.generation;
    this.set({ resetting: true, error: undefined, notice: undefined, info: undefined, resetKept: false });
    const result = await this.api.resetRoom({ roomId: snapshot.roomId, ...(force && { force }) });
    const cleared = result.ok && result.value.cleared;
    if (cleared) this.outbox.setEditing(snapshot.roomId, undefined);
    if (!this.current(generation)) return cleared;
    const names = (ids: readonly string[]) => ids.map(id => snapshot.settings.bots.find(bot => bot.id === id)?.name ?? id).join(', ');
    this.set({ resetting: false, ...(!result.ok ? { error: result.message }
      : !result.value.cleared ? { info: tr('hyperBots.chat.newConversationKept', { namedArgs: { names: names(result.value.failed) } }), resetKept: true }
      : { info: result.value.failed.length ? tr('hyperBots.chat.newConversationMemoryFailed', { namedArgs: { names: names(result.value.failed) } })
        : result.value.remembered.length ? tr('hyperBots.chat.newConversationSaved')
        : result.value.skipped.length ? tr('hyperBots.chat.newConversationMemoryOff') : tr('hyperBots.chat.newConversationStarted') }) });
    if (cleared) this.windowSize = INITIAL_MESSAGES;
    void this.refresh();
    return cleared;
  }
  /** `delivery`: Send or Save to Drafts, given only when approving a mail write. */
  async decide(approvalId: string, approved: boolean, delivery?: HyperBotsDelivery): Promise<boolean> {
    if (this.state.deciding.includes(approvalId)) return false;
    const generation = this.generation;
    this.set({ deciding: [...this.state.deciding, approvalId], error: undefined });
    const result = await this.api.decide(delivery ? { approvalId, approved, delivery } : { approvalId, approved });
    if (!this.current(generation)) return result.ok;
    this.set({ deciding: this.state.deciding.filter(id => id !== approvalId), ...(result.ok ? {} : { error: result.message }) });
    void this.refresh();
    return result.ok;
  }
  async saveSettings(settings: HyperBotsSettings): Promise<boolean> {
    if (this.state.saving) return false;
    const generation = this.generation;
    this.set({ saving: true, settingsError: undefined });
    const result = await this.api.saveSettings(settings);
    if (!this.current(generation)) return result.ok;
    if (!result.ok) { this.set({ saving: false, settingsError: result.message }); return false; }
    const snapshot = this.state.snapshot;
    this.settingsRevision++;
    this.set({ saving: false, ...(snapshot ? { snapshot: { ...snapshot, settings: result.value } } : {}) });
    if (snapshot && !result.value.rooms.some(room => room.id === snapshot.roomId)) {
      const first = result.value.bots[0];
      const fallback = result.value.rooms.find(room => room.kind === 'direct' && room.botIds[0] === first?.id) ?? result.value.rooms[0];
      if (fallback) await this.select(fallback.id);
    } else void this.refresh();
    void this.sweep();
    return true;
  }
}
/** After a send succeeds, only the text that was sent is cleared; anything typed meanwhile stays. */
export const hyperBotsDraftAfterSend = (current: string, sent: string) => current === sent ? '' : current;
/** A bot of the room is still answering, or waits for an approval or a secure card. */
export const hyperBotsRoomBusy = (snapshot: Pick<HyperBotsSnapshot, 'runs'>) =>
  snapshot.runs.some(run => run.status === 'queued' || run.status === 'running' || run.status === 'waiting_approval');
/** Only a message the owner typed can be edited; a click on an interactive reply is not one. */
export const hyperBotsEditable = (message: HyperBotsMessage) => message.author.kind === 'user' && !message.interaction;
