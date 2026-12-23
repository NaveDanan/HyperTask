import { hyperText } from './HyperTheatreState';
import { hyperToast } from './HyperTheatreOverlayStore';

/**
 * One shared store per storage key over the bridge (`window.hyper.storage`, saved in hyperCodeStorage).
 * - nothing is written before the key has loaded; earlier mutations queue and replay after load;
 * - writes are optimistic, one in flight per key, the latest value wins; a failed write keeps memory;
 * - a key that failed to load is never written (it could overwrite data we could not read).
 */
interface Bridge { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<unknown> }

const memory = new Map<string, unknown>();
const memoryBridge: Bridge = {
  get: async key => (memory.has(key) ? JSON.parse(JSON.stringify(memory.get(key))) : null),
  set: async (key, value) => { memory.set(key, value); return true; },
};

function bridge(): Bridge {
  const storage = (window as unknown as { hyper?: { storage?: Bridge } }).hyper?.storage;
  return storage && typeof storage.get === 'function' && typeof storage.set === 'function' ? storage : memoryBridge;
}

export interface StoreSnapshot { ready: boolean; exists: boolean; value: unknown }
type Mutation = (value: unknown, exists: boolean) => unknown;

interface Entry {
  key: string;
  status: 'idle' | 'loading' | 'ready';
  failed: boolean;
  exists: boolean;
  value: unknown;
  /** The value as loaded, for the `_backup:` copy. */
  raw: unknown;
  queue: Mutation[];
  listeners: Set<() => void>;
  writing: boolean;
  dirty: boolean;
  collection: boolean;
  backedUp: boolean;
  seed?: () => unknown;
  snapshot: StoreSnapshot;
  loaded?: Promise<void>;
}

const entries = new Map<string, Entry>();
const validKey = (key: unknown): key is string => typeof key === 'string' && key.length > 0 && key.length <= 120 && !['__proto__', 'prototype', 'constructor'].includes(key);

export function storeEntry(key: string): Entry {
  let entry = entries.get(key);
  if (!entry) {
    entry = { key, status: 'idle', failed: false, exists: false, value: undefined, raw: undefined, queue: [], listeners: new Set(), writing: false, dirty: false, collection: false, backedUp: false, snapshot: { ready: false, exists: false, value: undefined } };
    entries.set(key, entry);
  }
  return entry;
}

function refresh(entry: Entry) {
  entry.snapshot = { ready: entry.status === 'ready', exists: entry.exists, value: entry.value };
}

function notify(entry: Entry) {
  refresh(entry);
  for (const listener of [...entry.listeners]) listener();
}

let loadToastShown = false;

export function storeLoad(key: string): Promise<void> {
  const entry = storeEntry(key);
  if (entry.loaded) return entry.loaded;
  if (!validKey(key)) {
    entry.failed = true; entry.status = 'ready'; notify(entry);
    return entry.loaded = Promise.resolve();
  }
  entry.status = 'loading';
  entry.loaded = (async () => {
    let value: unknown = null;
    try {
      value = await bridge().get(key);
    } catch {
      entry.failed = true;
      if (!loadToastShown) { loadToastShown = true; hyperToast(hyperText('loadFailed'), { tone: 'danger' }); }
    }
    entry.raw = value;
    entry.exists = value !== null && value !== undefined;
    entry.value = entry.exists ? value : undefined;
    entry.status = 'ready';
    let changed = false;
    if (!entry.exists && entry.seed) { applySeed(entry); changed = true; }
    for (const mutation of entry.queue.splice(0)) { entry.value = mutation(entry.value, entry.exists); entry.exists = true; changed = true; }
    notify(entry);
    if (changed) persist(entry);
  })();
  return entry.loaded;
}

/**
 * Load keys before the first render, so it has data. Gives up waiting after `timeoutMs`; a key still
 * loading then is never written: an edit made over its initial value would replace the saved data.
 */
export function storePreload(keys: readonly string[], timeoutMs = 4000): Promise<void> {
  const valid = [...new Set(keys)].filter(validKey);
  const all = Promise.all(valid.map(key => storeLoad(key))).then(() => undefined);
  const late = new Promise<void>(resolve => setTimeout(() => {
    const slow = valid.map(key => storeEntry(key)).filter(entry => entry.status === 'loading');
    for (const entry of slow) entry.failed = true;
    if (slow.length && !loadToastShown) { loadToastShown = true; hyperToast(hyperText('loadFailed'), { tone: 'danger' }); }
    resolve();
  }, timeoutMs));
  return Promise.race([all, late]);
}

export function storeSubscribe(key: string, listener: () => void) {
  const entry = storeEntry(key);
  entry.listeners.add(listener);
  if (entry.status === 'idle') void storeLoad(key);
  return () => { entry.listeners.delete(listener); };
}

export const storeSnapshot = (key: string) => storeEntry(key).snapshot;

/** Apply a mutation now when loaded, else queue it until the key loads. */
export function storeMutate(key: string, mutation: Mutation) {
  const entry = storeEntry(key);
  if (entry.status !== 'ready') {
    entry.queue.push(mutation);
    if (entry.status === 'idle') void storeLoad(key);
    return;
  }
  entry.value = mutation(entry.value, entry.exists);
  entry.exists = true;
  notify(entry);
  persist(entry);
}

function applySeed(entry: Entry) {
  const seeded = entry.seed?.();
  entry.seed = undefined;
  if (seeded === undefined) return;
  entry.value = seeded;
  entry.exists = true;
}

/**
 * Register starter data. Written only when the key has never existed. When the key is already loaded
 * (called during render) the snapshot changes in place and subscribers are told in a microtask.
 */
export function storeSeed(key: string, seed: () => unknown) {
  const entry = storeEntry(key);
  if (entry.exists || entry.failed || entry.seed) return;
  if (entry.status !== 'ready') { entry.seed = seed; return; }
  entry.seed = seed;
  applySeed(entry);
  if (!entry.exists) return;
  refresh(entry);
  queueMicrotask(() => notify(entry));
  persist(entry);
}

export function storeMarkCollection(key: string) { storeEntry(key).collection = true; }

const jsonSafe = (value: unknown) => (value === undefined ? null : JSON.parse(JSON.stringify(value)));

function persist(entry: Entry) {
  if (entry.failed) return;
  entry.dirty = true;
  if (entry.writing) return;
  entry.writing = true;
  void (async () => {
    try {
      while (entry.dirty) {
        entry.dirty = false;
        try {
          // A backup key past the bridge's 120-character limit would block the write itself, so long keys skip it.
          if (entry.collection && !entry.backedUp && entry.key.length <= 112 && entry.raw !== null && entry.raw !== undefined && !Array.isArray(entry.raw)) {
            await bridge().set('_backup:' + entry.key, jsonSafe(entry.raw));
          }
          entry.backedUp = true;
          await bridge().set(entry.key, jsonSafe(entry.value));
        } catch {
          hyperToast(hyperText('saveFailed'), { tone: 'danger' });
        }
      }
    } finally {
      entry.writing = false;
    }
  })();
}

/** Resolves when every pending write has settled (tests and the rehearsal probe). */
export async function storeIdle() {
  for (let round = 0; round < 50; round++) {
    if (![...entries.values()].some(entry => entry.writing || entry.status === 'loading')) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

/* ------------------------------------------------------------------ Storage shims */

function createStorage(persistValues?: (merge: (loaded: unknown) => Record<string, string>) => void) {
  let values: Record<string, string> = Object.create(null);
  let merged = false;
  /** Loaded values first, then everything set in this page before the load finished. Once. */
  const merge = (loaded: unknown) => {
    if (!merged) {
      merged = true;
      const local = values;
      values = Object.create(null);
      if (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) {
        for (const [key, value] of Object.entries(loaded as Record<string, unknown>)) if (typeof value === 'string') values[key] = value;
      }
      Object.assign(values, local);
    }
    return { ...values };
  };
  const changed = () => persistValues?.(merge);
  const storage = {
    get length() { return Object.keys(values).length; },
    key: (index: number) => Object.keys(values)[index] ?? null,
    getItem: (key: string) => (Object.hasOwn(values, String(key)) ? values[String(key)] : null),
    setItem: (key: string, value: unknown) => { values[String(key)] = String(value); changed(); },
    removeItem: (key: string) => { delete values[String(key)]; changed(); },
    clear: () => { values = Object.create(null); changed(); },
  };
  return { storage, merge };
}

/** `localStorage` (saved under `_ls`) and `sessionStorage` (memory) for code that still uses them. */
export function installStorageShims() {
  const local = createStorage(merge => storeMutate('_ls', previous => merge(previous)));
  const session = createStorage();
  for (const [name, value] of [['localStorage', local.storage], ['sessionStorage', session.storage]] as const) {
    try { Object.defineProperty(window, name, { value, configurable: true, writable: false }); } catch { /* keep the native one */ }
  }
  const entry = storeEntry('_ls');
  entry.listeners.add(() => { if (entry.status === 'ready') local.merge(entry.value); });
}

/** Test helper: forget every entry and the in-memory fallback. */
export function storeResetForTests() { entries.clear(); memory.clear(); loadToastShown = false; }
