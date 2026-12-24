import * as React from 'react';
import { hyperDeclareFields, hyperText } from './HyperTheatreState';
import { hyperToast } from './HyperTheatreOverlayStore';
import { hyperReadBlob } from './HyperTheatreFiles';
import { storeMarkCollection, storeMutate, storeSeed, storeSnapshot, storeSubscribe, type StoreSnapshot } from './HyperTheatreStore';

/** Data hooks over the bridge (docs/HYPER_THEATRE.md 8.3). */
type Item = Record<string, unknown> & { id: string; createdAt: number };

function useEntry(key: string): StoreSnapshot {
  const subscribe = React.useCallback((listener: () => void) => storeSubscribe(key, listener), [key]);
  return React.useSyncExternalStore(subscribe, () => storeSnapshot(key), () => storeSnapshot(key));
}

const newId = () => {
  try { return crypto.randomUUID(); } catch { return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`; }
};
const sameId = (a: unknown, b: unknown) => a !== undefined && a !== null && String(a) === String(b);

const itemCache = new WeakMap<object, Item[]>();
/** Stored rows as items. Rows without an id get a stable positional id until the next write. */
function toItems(value: unknown): Item[] {
  if (!Array.isArray(value)) return [];
  const cached = itemCache.get(value);
  if (cached) return cached;
  const items = value.map((row, index) => {
    if (row && typeof row === 'object' && !Array.isArray(row)) {
      const record = row as Record<string, unknown>;
      return (typeof record.id === 'string' || typeof record.id === 'number' ? record : { ...record, id: `row-${index}` }) as Item;
    }
    return { id: `row-${index}`, createdAt: 0, value: row } as Item;
  });
  itemCache.set(value, items);
  return items;
}

function makeItem(value: unknown, existing: Item[]): Item {
  const base: Record<string, unknown> = value && typeof value === 'object' && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : { value };
  const id = (typeof base.id === 'string' || typeof base.id === 'number') && !existing.some(item => sameId(item.id, base.id)) ? String(base.id) : newId();
  const createdAt = typeof base.createdAt === 'number' && Number.isFinite(base.createdAt) ? base.createdAt : Date.now();
  return { ...base, id, createdAt };
}

export interface HyperCollection<T> {
  items: (T & { id: string; createdAt: number })[];
  ready: boolean;
  add(value: Partial<T> & Record<string, unknown>): string;
  update(id: string, patch: Partial<T> | ((item: T & { id: string; createdAt: number }) => Partial<T>)): void;
  remove(id: string): void;
  clear(): void;
}

/** A saved list of records with `id` and `createdAt`. `update` merges, so unknown fields survive. */
/** 'db:books' is how useTable('books') is saved; a key-value hook reading it would show an empty list. */
function hyperPlainKey(hook: string, key: unknown): string {
  const name = String(key);
  if (name.startsWith('db:')) throw new Error(`"${name}" is the saved name of useTable('${name.slice(3)}'). Read it with useTable('${name.slice(3)}', { fields }), not ${hook}.`);
  return name;
}

export function useCollection<T = Record<string, unknown>>(key: string, options?: { fields?: Record<string, string>; seed?: Partial<T>[] }): HyperCollection<T> {
  const name = hyperPlainKey('useCollection', key);
  storeMarkCollection(name);
  if (options?.fields) hyperDeclareFields(name, options.fields);
  const seed = options?.seed;
  if (Array.isArray(seed) && seed.length) {
    storeSeed(name, () => seed.reduce<Item[]>((rows, row) => [...rows, makeItem(row, rows)], []));
  }
  const snapshot = useEntry(name);
  const items = toItems(snapshot.value) as HyperCollection<T>['items'];
  const api = React.useMemo(() => ({
    add(value: unknown) {
      // The id is fixed now, so it is right even when the write waits for the key to load.
      const item = makeItem(value, toItems(storeSnapshot(name).value));
      storeMutate(name, current => {
        const rows = toItems(current);
        return [...rows, rows.some(row => sameId(row.id, item.id)) ? { ...item, id: newId() } : item];
      });
      return item.id;
    },
    update(id: string, patch: unknown) {
      storeMutate(name, current => toItems(current).map(item => {
        if (!sameId(item.id, id)) return item;
        const change = typeof patch === 'function' ? (patch as (item: Item) => unknown)(item) : patch;
        return change && typeof change === 'object' ? { ...item, ...(change as object), id: item.id } : item;
      }));
    },
    remove(id: string) {
      const rows = toItems(storeSnapshot(name).value);
      const index = rows.findIndex(item => sameId(item.id, id));
      const removed = index >= 0 ? rows[index] : undefined;
      storeMutate(name, current => toItems(current).filter(item => !sameId(item.id, id)));
      if (!removed) return;
      hyperToast(hyperText('removed'), { undo: () => storeMutate(name, current => {
        const now = toItems(current);
        if (now.some(item => sameId(item.id, removed.id))) return now;
        const copy = [...now];
        copy.splice(Math.min(index, copy.length), 0, removed);
        return copy;
      }) });
    },
    clear() {
      const before = toItems(storeSnapshot(name).value);
      storeMutate(name, () => []);
      if (!before.length) return;
      hyperToast(hyperText('cleared'), { undo: () => storeMutate(name, current => {
        const now = toItems(current);
        return [...before.filter(item => !now.some(row => sameId(row.id, item.id))), ...now];
      }) });
    },
  }), [name]);
  return { items, ready: snapshot.ready, ...api } as HyperCollection<T>;
}

/** A saved value. The initial value is used until something is stored and is never written itself. */
export function useStored<T>(key: string, initial: T): [T, (next: T | ((previous: T) => T)) => void] {
  const name = hyperPlainKey('useStored', key);
  const snapshot = useEntry(name);
  const initialRef = React.useRef(initial);
  initialRef.current = initial;
  const value = (snapshot.exists ? snapshot.value : initial) as T;
  const set = React.useCallback((next: T | ((previous: T) => T)) => {
    storeMutate(name, (current, exists) => {
      const previous = (exists ? current : initialRef.current) as T;
      return typeof next === 'function' ? (next as (previous: T) => T)(previous) : next;
    });
  }, [name]);
  return [value, set];
}

/* ------------------------------------------------------------------ Attachments and project */

interface Bridge {
  files?: { list(): Promise<unknown>; pick(): Promise<unknown>; read(id: string, options?: { maxSize?: number }): Promise<unknown> };
  project?: { tasks(): Promise<unknown> };
  context?: () => Promise<unknown>;
}
const bridge = () => (window as unknown as { hyper?: Bridge }).hyper;

export interface HyperAttachment { id: string; name: string; type: string; size: number }

const urlCache = new Map<string, string | null>();
const urlListeners = new Set<() => void>();

/** The host answers "loading" until its files and project are ready: ask again for a while (about 20 s). */
async function whenReady<T>(run: () => Promise<T>, live: () => boolean): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await run(); } catch (error) {
      if (attempt >= 40 || !live()) throw error;
      await new Promise(resolve => setTimeout(resolve, 500));
      if (!live()) throw error;
    }
  }
}

/** Attached files: `files`, `pick()`, a synchronous `url(id, maxSize?)` that loads then re-renders, and `blob(id)`. */
export function useAttachments() {
  const [files, setFiles] = React.useState<HyperAttachment[]>([]);
  const [, rerender] = React.useReducer((n: number) => n + 1, 0);
  const normalize = (value: unknown) => (Array.isArray(value) ? value.filter(file => file && typeof file === 'object' && typeof (file as HyperAttachment).id === 'string') as HyperAttachment[] : []);
  React.useEffect(() => {
    let live = true;
    void whenReady(async () => bridge()?.files?.list(), () => live).then(value => {
      if (!live) return;
      const listed = normalize(value);
      // Reads that failed while the files were loading: the render below asks for them again.
      const ids = new Set(listed.map(file => file.id));
      for (const [key, url] of urlCache) if (url === null && ids.has(key.slice(0, key.lastIndexOf(':')))) urlCache.delete(key);
      setFiles(listed);
    }).catch(() => undefined);
    urlListeners.add(rerender);
    return () => { live = false; urlListeners.delete(rerender); };
  }, []);
  const pick = React.useCallback(async () => {
    try {
      const value = await bridge()?.files?.pick();
      const next = normalize(value);
      setFiles(next);
      return next;
    } catch (error) {
      // The host refused (for example while the app is still being built): say why, once.
      hyperToast(error instanceof Error && error.message ? error.message : hyperText('pickFailed'));
      return [];
    }
  }, []);
  const url = React.useCallback((id: string, maxSize?: number) => {
    const size = typeof maxSize === 'number' ? Math.max(160, Math.min(2048, Math.round(maxSize))) : undefined;
    const key = `${id}:${size ?? 'full'}`;
    if (urlCache.has(key)) return urlCache.get(key) ?? undefined;
    urlCache.set(key, null);
    void bridge()?.files?.read(String(id), size ? { maxSize: size } : undefined).then(value => {
      const dataUrl = (value as { dataUrl?: unknown } | null)?.dataUrl;
      urlCache.set(key, typeof dataUrl === 'string' && dataUrl.startsWith('data:') ? dataUrl : null);
      for (const listener of urlListeners) listener();
    }).catch(() => {
      // Not readable yet (files still loading): a later render asks again.
      setTimeout(() => { if (urlCache.get(key) === null) urlCache.delete(key); }, 1000);
    });
    return undefined;
  }, []);
  return { files, pick, url, blob: hyperReadBlob };
}

/** Tasks of the linked HyperTask project (read only). */
export function useProjectTasks() {
  const [state, setState] = React.useState<{ linked: boolean; loading: boolean; tasks: unknown[] }>({ linked: false, loading: true, tasks: [] });
  React.useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const context = await whenReady(async () => {
          const context = await bridge()?.context?.() as { project?: unknown; projectLoading?: unknown } | undefined;
          if (context?.projectLoading) throw new Error('The project is still loading.');
          return context;
        }, () => live);
        if (!live) return;
        const linked = Boolean(context?.project);
        const tasks = linked ? await bridge()?.project?.tasks() : [];
        if (live) setState({ linked, loading: false, tasks: Array.isArray(tasks) ? tasks : [] });
      } catch {
        if (live) setState(previous => ({ ...previous, loading: false }));
      }
    })();
    return () => { live = false; };
  }, []);
  return state;
}

/** The current time, refreshed every `ms` (default 1000). */
export function useNow(ms = 1000) {
  const [now, setNow] = React.useState(() => new Date());
  React.useEffect(() => {
    const interval = Math.max(16, Number(ms) || 1000);
    const timer = setInterval(() => setNow(new Date()), interval);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}
