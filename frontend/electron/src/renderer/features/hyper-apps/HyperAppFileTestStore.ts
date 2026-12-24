import { vi } from 'vitest';
import type { HyperLocalFile } from './useHyperAppFiles';

// happy-dom has no IndexedDB. Deliver request success before transaction completion, including
// the abort window used by a failed shelf write. Only completed transactions become visible.
export function mockLibrary() {
  type Record = { version: string; files: HyperLocalFile[] };
  let current: Record | undefined;
  function request<T>(result: T, complete?: () => void) {
    const item = { result, onsuccess: () => {} };
    queueMicrotask(() => { item.onsuccess(); complete?.(); });
    return item;
  }
  function transaction(_name: string, mode = 'readonly') {
    let aborted = false;
    const mutate = (next?: Record) => request(undefined, () => {
      if (!aborted) { current = next; tx.oncomplete(); }
    });
    const tx = {
      oncomplete: () => {}, onabort: () => {},
      abort() { aborted = true; tx.onabort(); },
      // A read-only transaction completes after its read; a write one after its put or delete.
      objectStore: () => ({ get: () => request(current, mode === 'readonly' ? () => tx.oncomplete() : undefined), put: mutate, delete: () => mutate() }),
    };
    return tx;
  }
  vi.stubGlobal('indexedDB', { open: () => request({ transaction, close: () => {} }) });
  return { read: () => current, replace: (value: Record) => { current = value; } };
}
