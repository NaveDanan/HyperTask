// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { hyperAttachFiles, hyperAppUploadAdditions, useHyperAppFiles } from './useHyperAppFiles';
import { hyperAppAttachmentType } from '@shared/HyperAppFileTypes';
import { mockLibrary } from './HyperAppFileTestStore';

it('reuses identical attachment snapshots on a build retry while refusing changed bytes with the same name', async () => {
  const existing = [{ id: 'photo', name: 'family.jpg', blob: new Blob([new Uint8Array([1, 2, 3])]) }];
  expect(await hyperAppUploadAdditions(existing, [{ name: 'FAMILY.JPG', data: new Uint8Array([1, 2, 3]) }])).toEqual([]);
  await expect(hyperAppUploadAdditions(existing, [{ name: 'family.jpg', data: new Uint8Array([4, 5, 6]) }])).rejects.toThrow('duplicateFile');
  const additions = await hyperAppUploadAdditions(existing, [{ name: 'second.jpg', data: new Uint8Array([7, 8]) }]);
  expect(additions.map(file => file.name)).toEqual(['second.jpg']);
  expect(new Uint8Array(await additions[0].arrayBuffer())).toEqual(new Uint8Array([7, 8]));
});

afterEach(() => vi.unstubAllGlobals());

it('gives attachments the same real type live as in rehearsal, and keeps other text files plain', async () => {
  const names = ['a.csv', 'b.xlsx', 'c.docx', 'd.pdf', 'e.md', 'f.png'];
  const live = (await hyperAttachFiles([], names.map(name => new File(['x'], name)))).map(file => file.blob.type);
  // Rehearsal (hyperAppUploadAssets) reads the same table.
  expect(live).toEqual(names.map(name => hyperAppAttachmentType(name)));
  expect(live.slice(0, 2)).toEqual(['text/csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']);
  expect((await hyperAttachFiles([], [new File(['<svg/>'], 'logo.svg')]).catch(() => []))[0]?.blob.type ?? 'refused').not.toBe('image/svg+xml');
});

it('gives attachments saved before they were typed by name the type rehearsal gives them', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const store = mockLibrary();
  store.replace({ version: 'v1', files: [{ id: 'a', name: 'sales.csv', blob: new Blob(['x,y'], { type: 'text/plain' }) }, { id: 'b', name: 'n.txt', blob: new Blob(['n'], { type: 'text/plain' }) }] });
  const root = createRoot(document.createElement('div'));
  let library!: ReturnType<typeof useHyperAppFiles>;
  function Probe() { library = useHyperAppFiles('app', true, true); return null; }
  try {
    await act(async () => root.render(<Probe />));
    await act(async () => {});
    expect(library.files.map(file => [file.name, file.blob.type])).toEqual([['sales.csv', 'text/csv'], ['n.txt', 'text/plain']]);
    expect(await library.files[0]!.blob.text()).toBe('x,y');
    expect(library.dirty).toBe(false);
  } finally { await act(async () => root.unmount()); }
});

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
