// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { hyperAppUploadAdditions, useHyperAppFiles, type HyperLocalFile } from './useHyperAppFiles';

it('reuses identical attachment snapshots on a build retry while refusing changed bytes with the same name', async () => {
  const existing = [{ id: 'photo', name: 'family.jpg', blob: new Blob([new Uint8Array([1, 2, 3])]) }];
  expect(await hyperAppUploadAdditions(existing, [{ name: 'FAMILY.JPG', data: new Uint8Array([1, 2, 3]) }])).toEqual([]);
  await expect(hyperAppUploadAdditions(existing, [{ name: 'family.jpg', data: new Uint8Array([4, 5, 6]) }])).rejects.toThrow('duplicateFile');
  const additions = await hyperAppUploadAdditions(existing, [{ name: 'second.jpg', data: new Uint8Array([7, 8]) }]);
  expect(additions.map(file => file.name)).toEqual(['second.jpg']);
  expect(new Uint8Array(await additions[0].arrayBuffer())).toEqual(new Uint8Array([7, 8]));
});

// happy-dom has no IndexedDB. Deliver request success before transaction completion, including
// the abort window used by a failed shelf write. Only completed transactions become visible.
function mockLibrary() {
  type Record = { version: string; files: HyperLocalFile[] };
  let current: Record | undefined;
  function request<T>(result: T, complete?: () => void) {
    const item = { result, onsuccess: () => {} };
    queueMicrotask(() => { item.onsuccess(); complete?.(); });
    return item;
  }
  function transaction() {
    let aborted = false;
    const mutate = (next?: Record) => request(undefined, () => {
      if (!aborted) { current = next; tx.oncomplete(); }
    });
    const tx = {
      oncomplete: () => {}, onabort: () => {},
      abort() { aborted = true; tx.onabort(); },
      objectStore: () => ({ get: () => request(current), put: mutate, delete: () => mutate() }),
    };
    return tx;
  }
  vi.stubGlobal('indexedDB', { open: () => request({ transaction, close: () => {} }) });
  return { read: () => current, replace: (value: Record) => { current = value; } };
}

afterEach(() => vi.unstubAllGlobals());

it.each([true, false])('clears the dirty guard after committing the final removal (editing=%s)', async editing => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const store = mockLibrary();
  const root = createRoot(document.createElement('div'));
  let library!: ReturnType<typeof useHyperAppFiles>;
  function Probe() { library = useHyperAppFiles('app', editing, false); return null; }
  const shelf = { commit: vi.fn(() => true), rollback: vi.fn() };
  try {
    await act(async () => root.render(<Probe />));
    await act(async () => { await library.add([new File(['memo'], 'note.txt')]); });
    if (editing) await act(async () => { await library.save(shelf); });
    expect(library.dirty).toBe(false);
    const original = store.read()!;
    const id = library.files[0]!.id;
    if (editing) {
      await act(async () => { await library.remove(id); });
      expect(library.dirty).toBe(true);
      store.replace({ ...original, version: 'changed elsewhere' });
      await act(async () => { expect(await library.save(shelf)).toBe(false); });
      expect(library.error).toBe('fileConflict');
      expect(library.dirty).toBe(true);
      expect(shelf.commit).toHaveBeenCalledTimes(1);
      store.replace(original);
      shelf.commit.mockReturnValueOnce(false);
      await act(async () => { expect(await library.save(shelf)).toBe(false); });
      expect(store.read()).toBe(original);
      expect(library.dirty).toBe(true);
      await act(async () => { expect(await library.save(shelf)).toBe(true); });
    } else await act(async () => { expect(await library.remove(id)).toBe(true); });
    expect(store.read()).toBeUndefined();
    expect(library.files).toEqual([]);
    expect(library.error).toBe('');
    expect(library.working).toBe(false);
    expect(library.dirty).toBe(false);
  } finally { act(() => root.unmount()); }
});
