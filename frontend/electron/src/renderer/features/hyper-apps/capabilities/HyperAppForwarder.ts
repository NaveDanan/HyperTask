import {
  HYPER_APP_INFLIGHT_JSON_BYTES, HYPER_APP_MESSAGE_BYTES, HYPER_APP_SLICE_BYTES, hyperAppUtf8Bytes, type HyperAppBlobRef, type HyperAppCapabilityEvent, type HyperAppCard, type HyperAppMode, type HyperAppText,
} from '@shared/HyperAppCapabilities/HyperAppCapability';
import type { HyperAppGenericRequest } from '@shared/HyperAppCode';
import type { HyperAppsApi } from '@shared/HyperApps';

/** The app a frame belongs to, as the host renderer knows it. The frame never supplies any of it. */
export interface HyperAppIdentity {
  id: string; name: string; mode: HyperAppMode; workspaceId: string;
  /** Which edit this is: the page counts up each time Save app or Cancel ends one. */
  draft?: number;
}
export interface HyperAppForwarderState {
  ask?: { id: string; card: HyperAppCard };
  /** Work the person may be waiting for: a capability's label, or bytes on their way. */
  /** The newest call in progress; `id` lets the bar cancel it. */
  progress?: { id: string; label: HyperAppText; fraction?: number };
}
export interface HyperAppForwarderOptions {
  api: Pick<HyperAppsApi, 'capability' | 'onCapability'>;
  app: () => HyperAppIdentity | undefined;
  locale: () => 'he' | 'en-US';
  /** Posts to the app frame. */
  post: (message: unknown) => void;
  channel: string;
  /** Milliseconds since the person's last press in the app, or undefined when there was none. */
  gestureAge: () => number | undefined;
  onState: (state: HyperAppForwarderState) => void;
  slice?: number;
  /** JSON bytes this frame's calls in flight may hold together (HYPER_APP_INFLIGHT_JSON_BYTES). */
  inflight?: number;
}

const MAX_CALLS = 32;
/** Main takes at most this many Blobs in one call, each inside the arguments (not the arguments themselves). */
const MAX_BLOBS = 64;
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
const RESERVED_EVENTS = new Set(['theme', 'progress']);
type Path = (string | number)[];
class Refusal extends Error { constructor(readonly code: string) { super(code); } }

/** Plain JSON for main, with every Blob replaced by null and listed by its path. */
export function hyperAppSplitBlobs(value: unknown): { json: unknown; blobs: { path: Path; blob: Blob }[] } {
  const blobs: { path: Path; blob: Blob }[] = [];
  const seen = new Set<object>();
  const walk = (item: unknown, path: Path): unknown => {
    if (path.length > 32) throw new Refusal('badRequest');
    if (item instanceof Blob) { blobs.push({ path, blob: item }); return null; }
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return item;
    if (typeof item === 'number') return Number.isFinite(item) ? item : null;
    if (item === undefined) return undefined;
    if (typeof item !== 'object') throw new Refusal('badRequest');
    if (item instanceof Date) return Number.isNaN(item.getTime()) ? null : item.toISOString();
    if (seen.has(item)) throw new Refusal('badRequest');
    seen.add(item);
    try {
      if (Array.isArray(item)) return item.map((entry, index) => walk(entry, [...path, index]) ?? null);
      const out: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(item)) {
        if (FORBIDDEN.has(key)) continue;
        const next = walk(entry, [...path, key]);
        if (next !== undefined) out[key] = next;
      }
      return out;
    } finally { seen.delete(item); }
  };
  return { json: walk(value, []) ?? {}, blobs };
}

/** Puts Blobs back at their paths in a reply value. */
function place(value: unknown, path: Path, blob: Blob) {
  let parent = value as Record<string | number, unknown>;
  for (const key of path.slice(0, -1)) {
    if (typeof key === 'string' && FORBIDDEN.has(key)) return value;
    parent = parent?.[key] as Record<string | number, unknown>;
  }
  const last = path.at(-1)!;
  if (!parent || typeof parent !== 'object' || (typeof last === 'string' && FORBIDDEN.has(last))) return value;
  parent[last] = blob;
  return value;
}

/**
 * Forwards an app frame's capability calls to main (docs/HYPER_CAPABILITIES.md): one host session per channel,
 * Blobs uploaded in slices before the call names them, result bytes read back into Blobs, cancellation,
 * progress, app events, and the consent card state for the bar above the frame.
 */
/** JSON bytes of calls between their size check and their answer, shared by every forwarder in this window. */
let rendererInflight = 0;

export class HyperAppForwarder {
  private session?: Promise<string | null>;
  private sessionId?: string;
  private readonly calls = new Map<string, AbortController>();
  private readonly hostCalls = new Set<string>();
  private readonly progress = new Map<string, { label: HyperAppText; fraction?: number }>();
  private ask?: HyperAppForwarderState['ask'];
  private closed = false;
  private readonly off?: () => void;
  private readonly slice: number;

  constructor(private readonly options: HyperAppForwarderOptions) {
    this.slice = options.slice ?? HYPER_APP_SLICE_BYTES;
    this.off = options.api.onCapability?.(event => this.event(event));
  }

  private emit() {
    if (this.closed) return;
    const last = [...this.progress].at(-1);
    this.options.onState({ ask: this.ask, progress: last && { id: last[0], ...last[1] } });
  }

  private reply(id: string, result: { ok: true; value: unknown } | { ok: false; error: string }) {
    if (!this.closed) this.options.post({ version: 1, channel: this.options.channel, id, ...result });
  }

  /** Opens the host session now, so app events reach the frame before its first call. */
  start() { void this.open(); }

  private open(): Promise<string | null> {
    return this.session ??= (async () => {
      const app = this.options.app(), api = this.options.api;
      if (!app || !api.capability) return null;
      const result = await api.capability({ op: 'open', appId: app.id, name: app.name, workspaceId: app.workspaceId, locale: this.options.locale() }).catch(() => null);
      if (!result?.ok) { this.session = undefined; return null; }
      const id = (result.value as { session: string }).session;
      if (this.closed) { void api.capability({ op: 'close', session: id }).catch(() => {}); return null; }
      this.sessionId = id;
      return id;
    })();
  }

  /** Handles one generic request from the frame and always answers it. */
  async call(request: HyperAppGenericRequest) {
    if (request.method === 'host.cancel') {
      const target = (request.args as { id?: unknown } | null)?.id;
      if (typeof target === 'string') this.cancel(target);
      return this.reply(request.id, { ok: true, value: true });
    }
    const api = this.options.api, app = this.options.app(), mode = app?.mode, draft = app?.draft;
    if (!app || !api.capability) return this.reply(request.id, { ok: false, error: 'unavailable' });
    if (this.calls.size >= MAX_CALLS || this.calls.has(request.id)) return this.reply(request.id, { ok: false, error: 'busy' });
    // The press that asked for this call, measured now: a click during a long upload must not count for it.
    const gestureAgeMs = this.options.gestureAge();
    const controller = new AbortController();
    this.calls.set(request.id, controller);
    const transfer = { label: { key: 'hyperApps.access.sending' }, fraction: 0 };
    // Uploads main may still hold: released if this call gives up before main runs it.
    let session: string | null = null, staged: string[] = [], reserved = 0;
    try {
      const { json, blobs } = hyperAppSplitBlobs(request.args);
      // Counted as main counts it, in UTF-8 bytes; main also applies each method's own limit.
      const size = hyperAppUtf8Bytes(JSON.stringify(json ?? {}));
      if (size > HYPER_APP_MESSAGE_BYTES) throw new Refusal('tooLarge');
      if (rendererInflight + size > (this.options.inflight ?? HYPER_APP_INFLIGHT_JSON_BYTES)) throw new Refusal('busy');
      rendererInflight += size; reserved = size;
      // Refused before uploading: main would turn the call away anyway.
      if (blobs.length > MAX_BLOBS || blobs.some(item => !item.path.length)) throw new Refusal('badRequest');
      session = await this.open();
      if (!session) throw new Refusal('unavailable');
      const total = blobs.reduce((sum, item) => sum + item.blob.size, 0);
      let sent = 0;
      const uploads: { path: Path; upload: string }[] = [];
      for (const { path, blob } of blobs) {
        let upload: string | undefined;
        for (let offset = 0; offset < blob.size || upload === undefined; offset += this.slice) {
          if (controller.signal.aborted) throw new Refusal('cancelled');
          const bytes = new Uint8Array(await blob.slice(offset, offset + this.slice).arrayBuffer());
          const put = await api.capability({ op: 'put', session, upload, type: blob.type, bytes });
          if (!put.ok) throw new Refusal(put.error);
          upload = (put.value as { upload: string }).upload;
          if (staged.at(-1) !== upload) staged.push(upload);
          sent += bytes.byteLength;
          // Large transfers show in the bar, so a long wait is explained.
          if (total > 4 * this.slice) { transfer.fraction = sent / total; this.progress.set(request.id, transfer); this.emit(); }
          if (!bytes.byteLength) break;
        }
        uploads.push({ path, upload: upload! });
      }
      this.progress.delete(request.id); this.emit();
      if (controller.signal.aborted) throw new Refusal('cancelled');
      // A draft call whose draft ended (Save app or Cancel) while its bytes were on their way does not run.
      const now = this.options.app();
      if (mode === 'draft' && (now?.mode !== 'draft' || now.draft !== draft)) throw new Refusal('cancelled');
      this.hostCalls.add(request.id);
      const result = await api.capability({ op: 'call', session, id: request.id, mode: mode!, method: request.method, args: json, blobs: uploads, gestureAgeMs });
      this.hostCalls.delete(request.id);
      // A call main ran has deleted its uploads; one it turned away (a bad message) has not, so they are released below.
      if (!result.ok) throw new Refusal(result.error);
      staged = [];
      let value = result.value;
      const refs = 'blobs' in result ? result.blobs : [];
      // Until read to the end, a result holds room in main: one this call gives up on is given back below.
      staged = refs.map(ref => ref.handle);
      for (const ref of refs) { value = place(value, ref.path, await this.download(session, ref, request.id, controller.signal)); staged.shift(); }
      this.reply(request.id, { ok: true, value });
    } catch (error) {
      this.reply(request.id, { ok: false, error: error instanceof Refusal ? error.code : 'failed' });
    } finally {
      rendererInflight -= reserved;
      // Main takes up to 64 ids per release.
      for (let at = 0; session && at < staged.length; at += 64) void api.capability({ op: 'release', session, uploads: staged.slice(at, at + 64) }).catch(() => {});
      this.hostCalls.delete(request.id);
      this.calls.delete(request.id);
      if (this.progress.delete(request.id)) this.emit();
    }
  }

  private async download(session: string, ref: HyperAppBlobRef, id: string, signal: AbortSignal): Promise<Blob> {
    const parts: Uint8Array[] = [];
    const show = ref.size > 4 * this.slice;
    for (let offset = 0; offset < ref.size;) {
      if (signal.aborted) throw new Refusal('cancelled');
      const read = await this.options.api.capability!({ op: 'read', session, handle: ref.handle, offset });
      if (!read.ok) throw new Refusal(read.error);
      const bytes = read.value as Uint8Array;
      if (!bytes.byteLength) throw new Refusal('failed');
      parts.push(bytes); offset += bytes.byteLength;
      if (show) { this.progress.set(id, { label: { key: 'hyperApps.access.receiving' }, fraction: offset / ref.size }); this.emit(); }
    }
    return new Blob(parts as BlobPart[], { type: ref.type });
  }

  cancel(id: string) {
    const controller = this.calls.get(id);
    if (!controller) return;
    controller.abort();
    if (this.hostCalls.has(id) && this.sessionId) void this.options.api.capability?.({ op: 'cancel', session: this.sessionId, id }).catch(() => {});
  }

  answer(answer: 'allow' | 'deny' | 'other' | 'dismiss') {
    const ask = this.ask;
    if (!ask || !this.sessionId) return;
    this.ask = undefined; this.emit();
    void this.options.api.capability?.({ op: 'answer', session: this.sessionId, ask: ask.id, answer }).catch(() => {});
  }

  private event(event: HyperAppCapabilityEvent) {
    if (this.closed || !('session' in event) || event.session !== this.sessionId) return;
    // Main closed it (quit, account switch): the next call opens a new one instead of answering unavailable.
    if (event.type === 'closed') { this.session = undefined; this.sessionId = undefined; if (this.ask) { this.ask = undefined; this.emit(); } return; }
    if (event.type === 'ask') { this.ask = { id: event.ask, card: event.card }; this.emit(); }
    else if (event.type === 'askClose') { if (this.ask?.id === event.ask) { this.ask = undefined; this.emit(); } }
    else if (event.type === 'progress') {
      if (!this.calls.has(event.id)) return;
      if (event.label) { this.progress.set(event.id, { label: event.label, fraction: event.fraction }); this.emit(); }
      if (event.data !== undefined) this.options.post({ type: 'hyper-event', channel: this.options.channel, event: 'progress', id: event.id, data: event.data });
    } else if (event.type === 'event' && !RESERVED_EVENTS.has(event.event)) {
      this.options.post({ type: 'hyper-event', channel: this.options.channel, event: event.event, data: event.data });
    }
  }

  /** Ends the session: main aborts its calls; the frame gets `cancelled` for anything still waiting. */
  close() {
    if (this.closed) return;
    for (const [id, controller] of this.calls) { controller.abort(); this.reply(id, { ok: false, error: 'cancelled' }); }
    this.closed = true;
    this.off?.();
    const api = this.options.api;
    void this.session?.then(id => { if (id) void api.capability?.({ op: 'close', session: id }).catch(() => {}); });
  }
}
