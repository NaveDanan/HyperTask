import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fromBinary } from '@bufbuild/protobuf';
import { z } from 'zod';
import {
  HYPER_APP_DEFAULT_JSON_BYTES, HYPER_APP_DEFAULT_TIMEOUT_MS, HYPER_APP_INFLIGHT_JSON_BYTES, HYPER_APP_MESSAGE_BYTES, HYPER_APP_SLICE_BYTES, HyperAppBytes, HyperAppError, hyperAppUtf8Bytes,
  type HyperAppBlobRef, type HyperAppCallReply, type HyperAppCapabilityEvent, type HyperAppCapabilityId, type HyperAppCard, type HyperAppContract,
  type HyperAppGrantView, type HyperAppMethodSpec, type HyperAppMode, type HyperAppPanel,
} from '@shared/HyperAppCapabilities/HyperAppCapability';
import { HyperAppsChannel } from '@shared/HyperApps';
import { WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { HyperAppGrants, hyperAppRetry, type HyperAppGrant } from './HyperAppGrants';
import type { HyperAppCall, HyperAppHandler, HyperAppHooked, HyperAppMain, HyperAppModule, HyperAppNeed, HyperAppServices, HyperAppStore } from './HyperAppMain';
import { HyperAppTransfer, type HyperAppTransferLimits } from './HyperAppTransfer';

export const HyperAppCapabilityChannel = { invoke: HyperAppsChannel.capability, event: HyperAppsChannel.capabilityEvent } as const;

/** The parts of a WebContents the host uses (tests pass a fake). */
export interface HyperAppSender {
  id: number;
  send(channel: string, payload: unknown): void;
  isDestroyed(): boolean;
  on?(event: string, listener: (...args: any[]) => void): unknown;
  once?(event: string, listener: (...args: any[]) => void): unknown;
}
export interface HyperAppIpcEvent { sender: HyperAppSender; senderFrame?: unknown }
export interface HyperAppIdentity { authType: number; userId: string; workspaceId: string }
export interface HyperAppHostOptions {
  modules: readonly HyperAppModule<any>[];
  services: HyperAppServices;
  trusted: { isTrustedSender(event: any): boolean };
  /** Who is signed in and which workspace is open; read from the core by default. */
  identity?: () => Promise<HyperAppIdentity | null>;
  /** How long running calls get before Save app, Cancel or Delete aborts them. */
  graceMs?: number;
  transfer?: HyperAppTransferLimits;
  /** JSON bytes all calls in flight may hold together (HYPER_APP_INFLIGHT_JSON_BYTES). */
  inflightBytes?: number;
  freeSpace?: (dir: string) => Promise<number>;
  log?: (message: string, error: unknown) => void;
}

type Answer = 'allow' | 'deny' | 'other' | 'dismiss';
interface Ask { id: string; card: HyperAppCard; resolve(answer: Answer): void; waiters: number; done: boolean }
interface Running { id: string; controller: AbortController; grant?: string; app: AppState; session: Session }
interface Session {
  id: string; sender: HyperAppSender; appId: string; appName: string; workspaceId: string; locale: 'he' | 'en-US';
  account: string; store: HyperAppStore; app: AppState; tmp: string; transfer: HyperAppTransfer;
  controller: AbortController; calls: Map<string, Running>; asks: Map<string, Ask>; cards: Promise<unknown>; closed: boolean;
  /** The app's draft generation when each upload of this session began. */
  stamps: Map<string, number>;
}
interface AppState {
  key: string; store: HyperAppStore;
  draftGrants: Map<string, HyperAppGrant>; memory: Map<string, unknown>;
  lock: Promise<void> | null; shared: Map<string, Promise<Answer>>; dirty: boolean;
  /** Save app, Cancel and Delete start a new draft generation; a draft call from an older one is refused. */
  generation: number;
  /** Windows (sender ids) whose calls wrote to the current draft; it is dropped when one of them goes away. */
  drafters: Set<number>;
  /** Deleted or dropped by stop(): no new session, and lifecycle work still queued on it does not run. */
  retired: boolean;
}

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
const uuid = z.uuid();
const workspace = z.string().min(1).max(200);
const segment = z.union([z.string().min(1).max(200), z.number().int().min(0).max(100_000)]);
const OpSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('open'), appId: uuid, name: z.string().min(1).max(200), workspaceId: workspace, locale: z.enum(['he', 'en-US']) }),
  z.strictObject({ op: z.literal('close'), session: uuid }),
  z.strictObject({ op: z.literal('call'), session: uuid, id: uuid, mode: z.enum(['saved', 'draft', 'preview']), method: z.string().regex(/^[a-z]+\.[a-zA-Z]+$/).max(80),
    args: z.unknown(), blobs: z.array(z.strictObject({ path: z.array(segment).min(1).max(32), upload: uuid })).max(64), gestureAgeMs: z.number().min(0).optional() }),
  z.strictObject({ op: z.literal('cancel'), session: uuid, id: uuid }),
  z.strictObject({ op: z.literal('answer'), session: uuid, ask: uuid, answer: z.enum(['allow', 'deny', 'other', 'dismiss']) }),
  z.strictObject({ op: z.literal('put'), session: uuid, upload: uuid.optional(), type: z.string().max(200), bytes: z.instanceof(Uint8Array) }),
  z.strictObject({ op: z.literal('release'), session: uuid, uploads: z.array(uuid).max(64) }),
  z.strictObject({ op: z.literal('read'), session: uuid, handle: uuid, offset: z.number().int().min(0) }),
  z.strictObject({ op: z.enum(['commit', 'discard', 'forget']), appId: uuid, workspaceId: workspace }),
  z.strictObject({ op: z.literal('panel'), appId: uuid, workspaceId: workspace, locale: z.enum(['he', 'en-US']).optional() }),
  z.strictObject({ op: z.literal('revoke'), appId: uuid, workspaceId: workspace, grant: z.string().min(1).max(300) }),
  z.strictObject({ op: z.literal('act'), appId: uuid, workspaceId: workspace, capability: z.string().max(40), row: z.string().max(300), action: z.string().max(80), value: z.string().max(2000).optional() }),
]);
type Op = z.infer<typeof OpSchema>;

/** Reads the signed-in user and the open workspace from the core (the renderer is not asked). */
export async function hyperAppReadIdentity(request: HyperAppServices['request']): Promise<HyperAppIdentity | null> {
  const empty = new Uint8Array();
  const [profile, setting] = await Promise.all([request('GetUserProfile', empty), request('GetCurrentWorkspaceSetting', empty)]);
  if (profile.status !== 0 || setting.status !== 0) return null;
  const user = fromBinary(UserProfilePBSchema, profile.payload), workspaceId = fromBinary(WorkspaceLatestPBSchema, setting.payload).workspaceId;
  return user.id === 0n || !workspaceId ? null : { authType: user.userAuthType, userId: user.id.toString(), workspaceId };
}

/**
 * The capability host (docs/HYPER_CAPABILITIES.md): IPC sessions, the only caller of handlers, and the only
 * place that decides permission. Everything a capability does not implement itself lives here: consent cards,
 * stored grants, gestures, preview and draft rules, concurrency lanes, time limits, cancellation, bytes,
 * Save app / Cancel / Delete, and account changes.
 */
export function createHyperAppHost(options: HyperAppHostOptions) {
  const root = path.join(options.services.supportDirectory, 'hyper_apps');
  const staging = path.join(root, '.staging'), trash = path.join(root, '.trash');
  const grants = new HyperAppGrants();
  const graceMs = options.graceMs ?? 5000;
  const log = options.log ?? ((message, error) => console.error('[hyper-apps] ' + message, error));
  const identity = options.identity ?? (() => hyperAppReadIdentity(options.services.request));
  const modules = options.modules.map(module => ({ contract: module.contract as HyperAppContract, main: module.create(options.services) as HyperAppMain }));
  const methods = new Map<string, { capability: HyperAppCapabilityId; spec: HyperAppMethodSpec; handler: HyperAppHandler<unknown> }>();
  for (const { contract, main } of modules) for (const [name, spec] of Object.entries(contract.methods)) {
    const handler = (main.handlers as Record<string, HyperAppHandler<unknown>>)[name];
    if (!handler || methods.has(name)) throw new Error(`Capability method ${name} has no handler or is declared twice.`);
    methods.set(name, { capability: contract.id, spec, handler });
  }
  const lanes = new Map<HyperAppCapabilityId, { running: number; waiting: (() => void)[] }>();
  const inflightLimit = options.inflightBytes ?? HYPER_APP_INFLIGHT_JSON_BYTES;
  let inflight = 0;
  const sessions = new Map<string, Session>();
  const apps = new Map<string, AppState>();
  const watched = new WeakSet<object>();
  let account: { hash: string; dir: string } | null = null;
  let ready: Promise<void> | undefined;
  /** stop() still removing drafts: new requests wait for it, so they cannot write into a folder being removed. */
  let stopping: Promise<void> = Promise.resolve();
  /** Counts stop() calls, and each window's closes, so an open that spans one is refused. */
  let stops = 0;
  const closes = new Map<number, number>();

  /** Wipes staging (drafts never outlive the process) and finishes interrupted trash removal. */
  function prepare() {
    return ready ??= (async () => {
      await hyperAppRetry(() => fsp.rm(staging, { recursive: true, force: true })).catch(error => log('could not clear staging', error));
      await hyperAppRetry(() => fsp.rm(trash, { recursive: true, force: true })).catch(error => log('could not clear trash', error));
    })();
  }

  function storeFor(accountHash: string, workspaceId: string, appId: string): HyperAppStore {
    const workspaceHash = hash(workspaceId);
    return {
      appId, key: `${workspaceHash}/${appId}`, dir: path.join(root, accountHash, workspaceHash, appId),
      draft: path.join(staging, accountHash, workspaceHash, appId), accountDir: path.join(root, accountHash),
    };
  }
  function appState(store: HyperAppStore, accountHash: string): AppState {
    const key = `${accountHash}/${store.key}`;
    let state = apps.get(key);
    if (!state) apps.set(key, state = { key, store, draftGrants: new Map(), memory: new Map(), lock: null, shared: new Map(), dirty: false, generation: 0, drafters: new Set(), retired: false });
    return state;
  }
  async function current() {
    let value: HyperAppIdentity | null;
    try { value = await identity(); } catch (error) { log('could not read the signed-in account', error); value = null; }
    if (!value) throw new HyperAppError('unavailable');
    return { ...value, account: hash([value.authType, value.userId]) };
  }

  const send = (sender: HyperAppSender, event: HyperAppCapabilityEvent) => { if (!sender.isDestroyed()) sender.send(HyperAppCapabilityChannel.event, event); };
  const sessionsOf = (app: AppState) => [...sessions.values()].filter(session => session.app === app);
  const emitTo = (app: AppState, name: string, data: unknown) => { for (const other of sessionsOf(app)) send(other.sender, { type: 'event', session: other.id, event: name, data }); };
  const hooked = (app: AppState): HyperAppHooked => ({ ...app.store, emit: (name, data) => emitTo(app, name, data) });
  const callsOf = (app: AppState) => sessionsOf(app).flatMap(session => [...session.calls.values()]);

  async function storedGrants(app: AppState, mode: HyperAppMode): Promise<Map<string, HyperAppGrant>> {
    const stored = new Map(Object.entries(await grants.read(app.store.dir)));
    if (mode === 'draft') for (const [grant, value] of app.draftGrants) stored.set(grant, value);
    return stored;
  }

  async function usage(store: HyperAppStore) {
    let total = 0;
    for (const { main } of modules) if (main.usage) total += await main.usage(store).catch(() => 0);
    return total;
  }

  async function updateDirty(app: AppState) {
    let dirty = app.draftGrants.size > 0;
    for (const { main } of modules) if (!dirty && main.dirty) dirty = await main.dirty(app.store).catch(() => true);
    if (dirty === app.dirty) return;
    app.dirty = dirty;
    const senders = new Set(sessionsOf(app).map(session => session.sender));
    for (const sender of senders) send(sender, { type: 'dirty', appId: app.store.appId, value: dirty });
  }

  async function closeSession(session: Session) {
    if (session.closed) return;
    session.closed = true;
    sessions.delete(session.id);
    send(session.sender, { type: 'closed', session: session.id });
    session.controller.abort(new HyperAppError('cancelled'));
    for (const ask of session.asks.values()) ask.resolve('dismiss');
    await session.transfer.close();
    await hyperAppRetry(() => fsp.rm(session.tmp, { recursive: true, force: true })).catch(() => {});
    await hyperAppRetry(() => fsp.rm(path.dirname(session.tmp), { recursive: true, force: true })).catch(() => {});
  }

  /** Save app, Cancel and Delete: close the app's cards, give running calls `graceMs`, then abort them; new calls wait. */
  async function withLock<T>(app: AppState, work: () => Promise<T>): Promise<T> {
    while (app.lock) await app.lock;
    if (app.retired) throw new HyperAppError('cancelled');
    let release!: () => void;
    app.lock = new Promise<void>(resolve => { release = resolve; });
    try {
      for (const session of sessionsOf(app)) for (const ask of session.asks.values()) ask.resolve('dismiss');
      const running = callsOf(app);
      if (running.length) {
        const settled = Promise.all(running.map(call => new Promise<void>(resolve => {
          if (!call.session.calls.has(call.id)) return resolve();
          call.controller.signal.addEventListener('abort', () => resolve(), { once: true });
          const check = setInterval(() => { if (!call.session.calls.has(call.id)) { clearInterval(check); resolve(); } }, 20);
          call.controller.signal.addEventListener('abort', () => clearInterval(check), { once: true });
        })));
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([settled, new Promise<void>(resolve => { timer = setTimeout(resolve, graceMs); })]);
        clearTimeout(timer);
        for (const call of running) call.controller.abort(new HyperAppError('cancelled'));
      }
      return await work();
    } finally { app.lock = null; release(); }
  }

  /** Ends the current draft generation, at the start and again at the end, so a draft call that arrives meanwhile is refused too. */
  async function endDraft(app: AppState, work: () => Promise<void>) {
    app.generation++;
    // A failed Save app keeps the draft for a retry, and with it the windows that wrote it.
    try { await work(); app.drafters.clear(); } finally { app.generation++; }
  }

  function discardDraft(app: AppState) {
    return endDraft(app, async () => {
      for (const { main } of modules) await main.discard?.(hooked(app)).catch(error => log('discard failed', error));
      // A new map: a handler still holding the old one cannot write into the next draft.
      app.draftGrants.clear(); app.memory = new Map();
      await hyperAppRetry(() => fsp.rm(app.store.draft, { recursive: true, force: true })).catch(() => {});
      await updateDirty(app);
    });
  }

  /** Delete: close the app, mark it, let each capability forget it, then move its folder away. Replayed after a crash. */
  async function forgetApp(app: AppState) {
    app.retired = true;
    for (const session of sessionsOf(app)) await closeSession(session);
    await fsp.mkdir(app.store.dir, { recursive: true });
    await fsp.writeFile(path.join(app.store.dir, '.deleted'), String(Date.now()));
    for (const { main } of modules) await main.forget?.(hooked(app));
    app.draftGrants.clear(); app.memory = new Map();
    await hyperAppRetry(() => fsp.rm(app.store.draft, { recursive: true, force: true })).catch(() => {});
    const target = path.join(trash, randomUUID());
    await fsp.mkdir(trash, { recursive: true });
    await hyperAppRetry(() => fsp.rename(app.store.dir, target));
    await hyperAppRetry(() => fsp.rm(target, { recursive: true, force: true })).catch(error => log('could not remove a deleted app', error));
    apps.delete(app.key);
  }

  async function replayDeletes(accountHash: string) {
    const dir = path.join(root, accountHash);
    for (const workspaceDir of await fsp.readdir(dir).catch(() => [] as string[])) {
      if (!/^[0-9a-f]{32}$/.test(workspaceDir)) continue;
      for (const appId of await fsp.readdir(path.join(dir, workspaceDir)).catch(() => [] as string[])) {
        if (!uuid.safeParse(appId).success || !existsSync(path.join(dir, workspaceDir, appId, '.deleted'))) continue;
        const store: HyperAppStore = { appId, key: `${workspaceDir}/${appId}`, dir: path.join(dir, workspaceDir, appId), draft: path.join(staging, accountHash, workspaceDir, appId), accountDir: dir };
        await forgetApp(appState(store, accountHash)).catch(error => log('could not finish deleting an app', error));
      }
    }
  }

  function watch(sender: HyperAppSender) {
    if (watched.has(sender)) return;
    watched.add(sender);
    // The renderer's unmount never runs when its page goes away: close its sessions and drop their drafts here,
    // so a stale draft cannot reach the next Save app.
    const gone = () => { void closeSender(sender.id, true); };
    sender.once?.('destroyed', gone);
    sender.on?.('render-process-gone', gone);
    sender.on?.('did-navigate', gone);
  }
  async function closeSender(id: number, discard: boolean) {
    closes.set(id, (closes.get(id) ?? 0) + 1);
    const closing = [...sessions.values()].filter(session => session.sender.id === id);
    for (const session of closing) await closeSession(session);
    // Every draft this window wrote, also through a session it already replaced.
    if (discard) for (const app of [...apps.values()].filter(app => app.drafters.has(id))) await withLock(app, () => discardDraft(app)).catch(() => {});
  }

  function sessionFor(event: HyperAppIpcEvent, id: string) {
    const session = sessions.get(id);
    if (!session || session.closed || session.sender.id !== event.sender.id) throw new HyperAppError('unavailable');
    return session;
  }

  /** Waits for a free place in the capability's lane. */
  function enterLane(contract: HyperAppContract, signal: AbortSignal): Promise<() => void> {
    const limit = contract.concurrency;
    if (!limit) return Promise.resolve(() => {});
    let lane = lanes.get(contract.id);
    if (!lane) lanes.set(contract.id, lane = { running: 0, waiting: [] });
    const own = lane;
    const leave = () => { own.running--; own.waiting.shift()?.(); };
    if (own.running < limit) { own.running++; return Promise.resolve(leave); }
    return new Promise((resolve, reject) => {
      const go = () => { signal.removeEventListener('abort', stop); own.running++; resolve(leave); };
      const stop = () => { const at = own.waiting.indexOf(go); if (at >= 0) own.waiting.splice(at, 1); reject(signal.reason); };
      own.waiting.push(go);
      signal.addEventListener('abort', stop, { once: true });
    });
  }

  /** Shows a card in the session; one at a time per session. Calls asking for the same grant share one card. */
  function ask(session: Session, card: HyperAppCard, grant: string | undefined, signal: AbortSignal): Promise<Answer> {
    const shared = grant ? session.app.shared.get(grant) : undefined;
    const answer = shared ?? (() => {
      let entry!: Ask;
      let result: Promise<Answer> | undefined;
      const answered = new Promise<Answer>(resolve => {
        entry = { id: randomUUID(), card, waiters: 0, done: false, resolve: value => {
          // Answered (or given up before it showed): a later call for the grant gets a card of its own.
          entry.done = true;
          if (grant && result && session.app.shared.get(grant) === result) session.app.shared.delete(grant);
          if (session.asks.get(entry.id) === entry) { session.asks.delete(entry.id); send(session.sender, { type: 'askClose', session: session.id, ask: entry.id }); }
          resolve(value);
        } };
      });
      const shown = session.cards.then(() => {
        if (session.closed || !entry.waiters || entry.done) { entry.resolve('dismiss'); return answered; }
        session.asks.set(entry.id, entry);
        send(session.sender, { type: 'ask', session: session.id, ask: entry.id, card });
        return answered;
      });
      session.cards = shown.catch(() => {});
      result = shown.finally(() => { if (grant && session.app.shared.get(grant) === result) session.app.shared.delete(grant); });
      (result as Promise<Answer> & { entry?: Ask }).entry = entry;
      if (grant) session.app.shared.set(grant, result);
      return result;
    })();
    const entry = (answer as Promise<Answer> & { entry?: Ask }).entry;
    if (entry) entry.waiters++;
    return new Promise<Answer>((resolve, reject) => {
      const stop = () => {
        if (entry && --entry.waiters <= 0) entry.resolve('dismiss');
        reject(signal.reason);
      };
      if (signal.aborted) return stop();
      signal.addEventListener('abort', stop, { once: true });
      void answer.then(value => { signal.removeEventListener('abort', stop); resolve(value); });
    });
  }

  /** Replaces staged uploads in the arguments; every path segment must name an existing own property. */
  async function revive(session: Session, args: unknown, blobs: { path: (string | number)[]; upload: string }[]) {
    for (const blob of blobs) {
      let parent: unknown = args;
      for (const [index, key] of blob.path.entries()) {
        if (typeof key === 'string' && FORBIDDEN.has(key)) throw new HyperAppError('badRequest');
        if (!parent || typeof parent !== 'object' || Array.isArray(parent) !== (typeof key === 'number') || !Object.hasOwn(parent, key)) throw new HyperAppError('badRequest');
        if (index === blob.path.length - 1) {
          if ((parent as Record<string | number, unknown>)[key] !== null) throw new HyperAppError('badRequest');
          (parent as Record<string | number, unknown>)[key] = await session.transfer.take(blob.upload);
        } else parent = (parent as Record<string | number, unknown>)[key];
      }
    }
  }

  /** Turns HyperAppBytes in a result into handles the renderer reads back as Blobs. */
  function pack(session: Session, value: unknown): { value: unknown; blobs: HyperAppBlobRef[] } {
    const found: { path: (string | number)[]; bytes: HyperAppBytes }[] = [];
    const walk = (item: unknown, at: (string | number)[], depth: number): unknown => {
      if (depth > 32) throw new HyperAppError('failed');
      if (item instanceof HyperAppBytes) { found.push({ path: at, bytes: item }); return null; }
      if (Array.isArray(item)) return item.map((entry, index) => walk(entry, [...at, index], depth + 1));
      if (item && typeof item === 'object' && Object.getPrototypeOf(item) === Object.prototype) {
        return Object.fromEntries(Object.entries(item).filter(([key]) => !FORBIDDEN.has(key)).map(([key, entry]) => [key, walk(entry, [...at, key], depth + 1)]));
      }
      return item === undefined ? null : item;
    };
    const packed = walk(value, [], 0);
    // All of a result's bytes are offered together, so a refusal leaves none half offered.
    const handles = session.transfer.offer(found.map(item => item.bytes));
    return { value: packed, blobs: found.map(({ path: at, bytes }, index) => ({ path: at, handle: handles[index]!, size: bytes.size, type: bytes.type })) };
  }

  const codeOf = (error: unknown): string => {
    if (error instanceof HyperAppError) return error.code;
    log('a capability call failed', error);
    return 'failed';
  };

  async function call(event: HyperAppIpcEvent, op: Extract<Op, { op: 'call' }>): Promise<HyperAppCallReply> {
    const session = sessionFor(event, op.session);
    if (session.calls.has(op.id)) throw new HyperAppError('badRequest');
    // The draft this call belongs to, taken on arrival (and when its uploads began): after Save app or Cancel it is refused.
    const generation = Math.min(session.app.generation, ...op.blobs.map(blob => session.stamps.get(blob.upload) ?? Infinity));
    const stale = () => op.mode === 'draft' && session.app.generation !== generation;
    const controller = new AbortController();
    const running: Running = { id: op.id, controller, app: session.app, session };
    session.calls.set(op.id, running);
    const signal = AbortSignal.any([session.controller.signal, controller.signal]);
    const uploads = op.blobs.map(blob => blob.upload);
    let leave: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reserved = 0;
    try {
      const method = methods.get(op.method);
      if (!method) throw new HyperAppError('unavailable');
      const contract = modules.find(module => module.contract.id === method.capability)!.contract;
      let json: string;
      try { json = JSON.stringify(op.args ?? {}); } catch { throw new HyperAppError('badRequest'); }
      // Bytes, as the limits say: a character can take up to four.
      const size = hyperAppUtf8Bytes(json);
      if (size > Math.min(method.spec.jsonBytes ?? HYPER_APP_DEFAULT_JSON_BYTES, HYPER_APP_MESSAGE_BYTES)) throw new HyperAppError('tooLarge');
      // Held until the call ends, while it waits for a card, the lane or a lock.
      if (inflight + size > inflightLimit) throw new HyperAppError('busy');
      inflight += size; reserved = size;
      const who = await current();
      if (who.account !== session.account || who.workspaceId !== session.workspaceId) throw new HyperAppError('unavailable');
      const raw = JSON.parse(json) as unknown;
      await revive(session, raw, op.blobs);
      const parsed = method.spec.args.safeParse(raw);
      if (!parsed.success) throw new HyperAppError(parsed.error.issues.some(issue => issue.message === 'fileTooLarge') ? 'tooLarge' : 'badRequest');
      const args = parsed.data;
      while (session.app.lock) await session.app.lock;
      signal.throwIfAborted();
      if (stale()) throw new HyperAppError('cancelled');
      const app = session.app;
      if (op.mode === 'draft') app.drafters.add(session.sender.id);
      const held = await storedGrants(app, op.mode);
      signal.throwIfAborted();
      if (stale()) throw new HyperAppError('cancelled');
      const context: HyperAppCall = {
        ...app.store, sessionId: session.id, name: op.method, appName: session.appName, locale: session.locale, mode: op.mode, workspaceId: session.workspaceId,
        tmp: session.tmp, signal, memory: op.mode === 'draft' ? app.memory : new Map(),
        progress: update => { if (!signal.aborted) send(session.sender, { type: 'progress', session: session.id, id: op.id, fraction: update.fraction, label: update.label, data: update.data }); },
        emit: (name, data) => emitTo(app, name, data),
        granted: prefix => [...held].filter(([grant, value]) => grant.startsWith(prefix) && value.state === 'allow').map(([grant]) => grant),
        usage: () => usage(app.store),
      };
      if (op.mode !== 'saved') {
        const rule = method.handler[op.mode];
        if (rule === 'refuse') throw new HyperAppError('notInPreview');
        if (typeof rule === 'function') return { ok: true, ...pack(session, await rule(args, context)) };
      }
      const gestureOk = (ms: number) => op.gestureAgeMs !== undefined && op.gestureAgeMs <= ms;
      const need: HyperAppNeed | null = method.handler.permission === 'silent' ? null : await method.handler.permission(args, context);
      signal.throwIfAborted();
      if (need?.ask === 'never') { if (!gestureOk(need.gesture.ms)) throw new HyperAppError('needsClick'); }
      else if (need) {
        if (op.mode === 'preview') throw new HyperAppError('notInPreview');
        const stored = need.ask === 'once' ? held.get(need.grant) : undefined;
        if (stored?.state === 'deny') throw new HyperAppError('denied');
        if (stored?.state === 'allow') {
          if (need.gesture?.on === 'call' && !gestureOk(need.gesture.ms)) throw new HyperAppError('needsClick');
        } else {
          if (need.gesture && !gestureOk(need.gesture.ms)) throw new HyperAppError('needsClick');
          // A once card is shared by its grant; an every card only when the capability names a share key (kept apart from grants).
          const shareKey = need.ask === 'once' ? need.grant : need.share === undefined ? undefined : 'share\u0000' + need.share;
          const answer = await ask(session, need.card, shareKey, signal);
          signal.throwIfAborted();
          // Closed without an answer (or by Save app): nothing is stored, so Access has nothing to change.
          if (answer === 'dismiss') throw new HyperAppError('dismissed');
          if (need.ask === 'once' && (answer === 'allow' || answer === 'deny')) {
            const grant: HyperAppGrant = { state: answer, at: Date.now(), label: need.label };
            if (op.mode === 'draft') { app.draftGrants.set(need.grant, grant); await updateDirty(app); }
            else await grants.update(app.store.dir, { [need.grant]: grant });
            held.set(need.grant, grant);
          }
          if (answer === 'deny') throw new HyperAppError('denied');
          context.answer = answer === 'other' ? 'other' : 'allow';
        }
        // A once grant is checked again before running, unless this call ran on the card's third answer, which stores nothing.
        if (need.ask === 'once' && context.answer !== 'other') running.grant = need.grant;
      }
      leave = await enterLane(contract, signal);
      while (app.lock) await app.lock;
      signal.throwIfAborted();
      if (session.closed || stale() || existsSync(path.join(app.store.dir, '.deleted'))) throw new HyperAppError('cancelled');
      if (running.grant && (await storedGrants(app, op.mode)).get(running.grant)?.state !== 'allow') throw new HyperAppError('denied');
      const limit = method.spec.timeoutMs ?? HYPER_APP_DEFAULT_TIMEOUT_MS;
      if (limit > 0) timer = setTimeout(() => controller.abort(new HyperAppError('timeout')), limit);
      const result = await new Promise<unknown>((resolve, reject) => {
        const stop = () => reject(signal.reason);
        if (signal.aborted) return stop();
        signal.addEventListener('abort', stop, { once: true });
        Promise.resolve().then(() => method.handler.run(args, context, need?.prepared)).then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
      });
      signal.throwIfAborted();
      return { ok: true, ...pack(session, result) };
    } catch (error) {
      return { ok: false, error: codeOf(error instanceof HyperAppError || !signal.aborted ? error : signal.reason) };
    } finally {
      // The call's bytes stay counted until its cleanup ends and it is answered.
      try {
        clearTimeout(timer);
        leave?.();
        session.calls.delete(op.id);
        await session.transfer.release(uploads);
        for (const upload of uploads) session.stamps.delete(upload);
        if (op.mode === 'draft' && !session.closed) await updateDirty(session.app);
      } finally {
        inflight -= reserved;
      }
    }
  }

  async function appFor(op: { appId: string; workspaceId: string }, anyWorkspace = false) {
    const who = await current();
    if (!anyWorkspace && who.workspaceId !== op.workspaceId) throw new HyperAppError('denied');
    return appState(storeFor(who.account, op.workspaceId, op.appId), who.account);
  }

  /** What an open saw before its first wait: a stop() or its window going away after this refuses it. */
  type Seen = { stops: number; closed: number };
  async function handleOp(event: HyperAppIpcEvent, op: Op, seen: Seen): Promise<unknown> {
    switch (op.op) {
      case 'open': {
        await prepare();
        const who = await current();
        if (who.workspaceId !== op.workspaceId) throw new HyperAppError('denied');
        const store = storeFor(who.account, op.workspaceId, op.appId);
        if (existsSync(path.join(store.dir, '.deleted'))) throw new HyperAppError('unavailable');
        const id = randomUUID(), base = path.join(staging, 'sessions', id);
        const session: Session = {
          id, sender: event.sender, appId: op.appId, appName: op.name, workspaceId: op.workspaceId, locale: op.locale, account: who.account, store,
          app: appState(store, who.account), tmp: path.join(base, 'tmp'), transfer: new HyperAppTransfer(path.join(base, 'up'), options.transfer, options.freeSpace),
          controller: new AbortController(), calls: new Map(), asks: new Map(), cards: Promise.resolve(), closed: false, stamps: new Map(),
        };
        await fsp.mkdir(session.tmp, { recursive: true });
        // Delete, stop() or the window going away may have happened meanwhile: such a session would outlive the cleanup.
        if (stops !== seen.stops || (closes.get(event.sender.id) ?? 0) !== seen.closed || session.app.retired || apps.get(session.app.key) !== session.app) {
          await hyperAppRetry(() => fsp.rm(base, { recursive: true, force: true })).catch(() => {});
          throw new HyperAppError('unavailable');
        }
        sessions.set(id, session);
        return { session: id };
      }
      case 'close': { const session = sessions.get(op.session); if (session && session.sender.id === event.sender.id) await closeSession(session); return true; }
      case 'call': return call(event, op);
      case 'cancel': { sessionFor(event, op.session).calls.get(op.id)?.controller.abort(new HyperAppError('cancelled')); return true; }
      case 'answer': { sessionFor(event, op.session).asks.get(op.ask)?.resolve(op.answer); return true; }
      case 'put': {
        const session = sessionFor(event, op.session), generation = session.app.generation;
        const put = await session.transfer.put(op);
        if (!op.upload) session.stamps.set(put.upload, generation);
        return put;
      }
      case 'release': {
        const session = sessionFor(event, op.session);
        await session.transfer.discard(op.uploads);
        for (const upload of op.uploads) session.stamps.delete(upload);
        return true;
      }
      case 'read': return sessionFor(event, op.session).transfer.read(op.handle, op.offset);
      case 'commit': {
        const app = await appFor(op);
        await withLock(app, () => endDraft(app, async () => {
          for (const { main } of modules) await main.commit?.(hooked(app));
          if (app.draftGrants.size) await grants.update(app.store.dir, Object.fromEntries(app.draftGrants));
          app.draftGrants.clear(); app.memory = new Map();
          await hyperAppRetry(() => fsp.rm(app.store.draft, { recursive: true, force: true })).catch(() => {});
          await updateDirty(app);
        }));
        return true;
      }
      case 'discard': { const app = await appFor(op, true); await withLock(app, () => discardDraft(app)); return true; }
      case 'forget': { const app = await appFor(op); await withLock(app, () => forgetApp(app)); return true; }
      case 'panel': {
        const app = await appFor(op);
        const stored = await grants.read(app.store.dir);
        // An answer given while editing replaces the stored one until Save app or Cancel.
        const listed: HyperAppGrantView[] = Object.entries(stored).filter(([grant]) => !app.draftGrants.has(grant)).map(([grant, value]) => ({ grant, ...value }));
        for (const [grant, value] of app.draftGrants) listed.push({ grant, ...value, draft: true });
        const panel: HyperAppPanel = { usage: await usage(app.store), grants: listed, sections: [] };
        for (const { contract, main } of modules) if (main.panel) {
          const rows = await main.panel(app.store, op.locale ?? 'en-US').catch(error => { log('panel failed', error); return []; });
          if (rows.length) panel.sections.push({ capability: contract.id, rows });
        }
        return panel;
      }
      case 'revoke': {
        const app = await appFor(op);
        await grants.update(app.store.dir, { [op.grant]: null });
        app.draftGrants.delete(op.grant);
        for (const running of callsOf(app)) if (running.grant === op.grant) running.controller.abort(new HyperAppError('denied'));
        for (const { main } of modules) await main.revoked?.(hooked(app), op.grant).catch(error => log('revoke failed', error));
        await updateDirty(app);
        return true;
      }
      case 'act': {
        const app = await appFor(op);
        const module = modules.find(item => item.contract.id === op.capability);
        if (!module?.main.act) throw new HyperAppError('unavailable');
        await module.main.act(hooked(app), op.row, op.action, op.value);
        return true;
      }
    }
  }

  return {
    /** One IPC request. Never throws: the reply is `{ok, value}` or `{ok:false, error:code}`. */
    async handle(event: HyperAppIpcEvent, raw: unknown): Promise<{ ok: true; value: unknown } | HyperAppCallReply> {
      try {
        if (!options.trusted.isTrustedSender(event)) throw new HyperAppError('denied');
        const parsed = OpSchema.safeParse(raw);
        if (!parsed.success) throw new HyperAppError('badRequest');
        // Taken before waiting for an earlier stop(): the window is watched and anything after this is seen.
        if (parsed.data.op === 'open') watch(event.sender);
        const seen: Seen = { stops, closed: closes.get(event.sender.id) ?? 0 };
        await stopping;
        const value = await handleOp(event, parsed.data, seen);
        // A call already carries its own reply shape.
        if (parsed.data.op === 'call') return value as HyperAppCallReply;
        return { ok: true, value };
      } catch (error) { return { ok: false, error: codeOf(error) }; }
    },
    /** An account is signed in (also after a failed switch): finish interrupted deletes, then start the modules. */
    async start() {
      await prepare();
      let who: Awaited<ReturnType<typeof current>> | null = null;
      try { who = await current(); } catch { /* signed out */ }
      if (!who) return;
      if (account?.hash !== who.account) {
        if (account) void this.stop();
        account = { hash: who.account, dir: path.join(root, who.account) };
        await replayDeletes(who.account);
        for (const { main } of modules) { try { main.start?.({ dir: account.dir }); } catch (error) { log('start failed', error); } }
      }
    },
    /** Quit or account switch: close every session, drop every draft, stop the modules. Resolves once the sessions are closed. */
    stop(): Promise<void> {
      const closing = [...sessions.values()].map(session => closeSession(session).catch(error => log('could not close a session', error)));
      const dropped = [...apps.values()];
      stops++;
      for (const app of dropped) { app.retired = true; app.generation++; }
      apps.clear();
      if (account) for (const { main } of modules) { try { main.stop?.(); } catch (error) { log('stop failed', error); } }
      account = null;
      // Drafts never outlive a stop: each capability discards, then the core removes the draft folder.
      const previous = stopping;
      return stopping = Promise.all([previous, ...closing]).then(async () => {
        for (const app of dropped) {
          // Save app, Cancel or Delete already running on it finishes first; queued ones see `retired` and do not run.
          while (app.lock) await app.lock;
          app.drafters.clear(); app.draftGrants.clear(); app.memory = new Map();
          for (const { main } of modules) await main.discard?.(hooked(app)).catch(error => log('discard failed', error));
          await hyperAppRetry(() => fsp.rm(app.store.draft, { recursive: true, force: true })).catch(() => {});
        }
      });
    },
    /** Closes a window's sessions (tests; main closes them itself when the window goes away). */
    closeSender: (id: number) => closeSender(id, true),
    slice: HYPER_APP_SLICE_BYTES,
  };
}
export type HyperAppHost = ReturnType<typeof createHyperAppHost>;
