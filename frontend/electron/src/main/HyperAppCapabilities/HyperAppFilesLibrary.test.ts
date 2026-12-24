import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HyperAppBytes } from '@shared/HyperAppCapabilities/HyperAppCapability';
import { HYPER_APP_FILE_LIMITS } from '@shared/HyperAppCapabilities/HyperAppFilesContract';
import { HyperAppLibrary, hyperAppFileType, hyperAppFreeName, type HyperAppLibraryPlace } from './HyperAppFilesLibrary';

let dir: string, saved: string, draft: string, preview: string, clock: number;
const unlimited = { quota: Number.MAX_SAFE_INTEGER, others: 0 };
const small = { ...HYPER_APP_FILE_LIMITS, count: 3, preview: 10 };
const library = (limits: Record<keyof typeof HYPER_APP_FILE_LIMITS, number> = HYPER_APP_FILE_LIMITS) => new HyperAppLibrary(limits, () => clock);
beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'hyper-app-library-'));
  saved = path.join(dir, 'app', 'files'); draft = path.join(dir, 'draft', 'files'); preview = path.join(dir, 'tmp', 'files');
  clock = 1_000_000;
});
afterEach(() => fsp.rm(dir, { recursive: true, force: true }));

/** An upload as the host stages it: a file in the session's folder, moved by put. */
async function upload(content: string, type = 'text/plain') {
  const file = path.join(dir, 'up-' + randomUUID());
  await fsp.writeFile(file, content);
  return new HyperAppBytes(file, Buffer.byteLength(content), type);
}
const read = async (lib: HyperAppLibrary, place: HyperAppLibraryPlace, id: string) => fsp.readFile((await lib.get(place, id)).path, 'utf8');
const names = async (lib: HyperAppLibrary, place: HyperAppLibraryPlace) => (await lib.list(place)).map(file => file.name);
const blobs = async (folder: string) => (await fsp.readdir(path.join(folder, 'blobs')).catch(() => [])).length;
const S: HyperAppLibraryPlace = { get saved() { return saved; } };
const D: HyperAppLibraryPlace = { get saved() { return saved; }, get overlay() { return draft; } };
const P: HyperAppLibraryPlace = { get saved() { return saved; }, get overlay() { return preview; }, preview: true };

describe('names and types', () => {
  it('numbers a taken name before its extension, ignoring case', () => {
    const files = [{ id: 'a', name: 'Report.pdf' }, { id: 'b', name: 'report (2).pdf' }];
    expect(hyperAppFreeName(files, 'report.pdf')).toBe('report (3).pdf');
    expect(hyperAppFreeName(files, 'report.pdf', 'a')).toBe('report.pdf');
    expect(hyperAppFreeName(files, 'notes')).toBe('notes');
    expect(hyperAppFreeName([{ id: 'a', name: 'x'.repeat(160) }], 'x'.repeat(160)).length).toBeLessThanOrEqual(160);
  });
  it('keeps a plain MIME type and guesses from the name otherwise', () => {
    expect(hyperAppFileType('a.bin', 'image/png')).toBe('image/png');
    expect(hyperAppFileType('a.pdf', '')).toBe('application/pdf');
    expect(hyperAppFileType('a.pdf', 'text/html; charset=utf-8')).toBe('application/pdf');
    expect(hyperAppFileType('a.unknown', '')).toBe('application/octet-stream');
    expect(hyperAppFileType('a.constructor', '')).toBe('application/octet-stream');
  });
});

describe('saved files', () => {
  it('adds, reads, renames, replaces and lists files oldest first', async () => {
    const lib = library();
    const data = await upload('hello');
    const a = await lib.put(S, { name: 'a.txt', data }, unlimited);
    expect(existsSync(data.path)).toBe(false); // moved, not copied
    clock++;
    const b = await lib.put(S, { name: 'A.txt', data: await upload('second') }, unlimited);
    expect(b.name).toBe('A (2).txt');
    expect(await read(lib, S, a.id)).toBe('hello');
    expect((await lib.rename(S, b.id, 'a.txt')).name).toBe('a (2).txt');
    clock++;
    const replaced = await lib.put(S, { data: await upload('HELLO!'), replaceId: a.id }, unlimited);
    expect(replaced).toMatchObject({ id: a.id, name: 'a.txt', size: 6, createdAt: a.createdAt });
    expect(replaced.modifiedAt).toBeGreaterThan(a.modifiedAt);
    expect(await read(lib, S, a.id)).toBe('HELLO!');
    expect(await names(lib, S)).toEqual(['a.txt', 'a (2).txt']);
    await expect(lib.put(S, { data: await upload('x'), replaceId: randomUUID() }, unlimited)).rejects.toMatchObject({ code: 'notFound' });
    await expect(lib.get(S, randomUUID())).rejects.toMatchObject({ code: 'notFound' });
  });

  it('restores a deleted file for ten minutes, then removes its bytes', async () => {
    const lib = library();
    const a = await lib.put(S, { name: 'a.txt', data: await upload('keep me') }, unlimited);
    expect(await lib.delete(S, a.id)).toBe(true);
    expect(await lib.delete(S, a.id)).toBe(true);
    expect(await names(lib, S)).toEqual([]);
    await lib.put(S, { name: 'a.txt', data: await upload('new') }, unlimited);
    const back = await lib.restore(S, a.id, unlimited);
    expect(back.name).toBe('a (2).txt');
    expect(await read(lib, S, a.id)).toBe('keep me');
    await lib.delete(S, a.id);
    clock += HYPER_APP_FILE_LIMITS.restoreMs + 1;
    await lib.put(S, { name: 'b.txt', data: await upload('b') }, unlimited);
    await expect(lib.restore(S, a.id, unlimited)).rejects.toMatchObject({ code: 'notFound' });
    expect(await blobs(saved)).toBe(2);
  });

  it('refuses a file over the quota, counting what the app keeps elsewhere, and past the file count', async () => {
    const lib = library(small);
    await lib.put(S, { name: 'a.txt', data: await upload('12345') }, { quota: 10, others: 0 });
    await expect(lib.put(S, { name: 'b.txt', data: await upload('123456') }, { quota: 10, others: 0 })).rejects.toMatchObject({ code: 'filesFull' });
    await expect(lib.put(S, { name: 'b.txt', data: await upload('12') }, { quota: 10, others: 4 })).rejects.toMatchObject({ code: 'filesFull' });
    // Replacing frees the old size first.
    await lib.put(S, { data: await upload('1234567890'), replaceId: (await lib.list(S))[0].id }, { quota: 10, others: 0 });
    await lib.put(S, { name: 'b', data: await upload('') }, unlimited);
    await lib.put(S, { name: 'c', data: await upload('') }, unlimited);
    await expect(lib.put(S, { name: 'd', data: await upload('') }, unlimited)).rejects.toMatchObject({ code: 'filesFull' });
    expect(await blobs(saved)).toBe(3); // three files: the replaced version had no room under the quota, so it went at once
  });

  it('refuses an Undo that would go past the quota, and keeps the file restorable', async () => {
    const lib = library();
    const a = await lib.put(S, { name: 'a.txt', data: await upload('12345') }, { quota: 10, others: 0 });
    await lib.delete(S, a.id);
    await lib.put(S, { name: 'b.txt', data: await upload('1234') }, { quota: 10, others: 0 });
    await expect(lib.restore(S, a.id, { quota: 8, others: 0 })).rejects.toMatchObject({ code: 'filesFull' });
    expect((await lib.restore(S, a.id, unlimited)).name).toBe('a.txt');
  });

  it('lets go of the oldest deleted files when keeping them would pass the quota', async () => {
    const lib = library();
    const limits = { quota: 10, others: 0 };
    const a = await lib.put(S, { name: 'a.txt', data: await upload('123456') }, limits);
    await lib.delete(S, a.id);
    clock++;
    const b = await lib.put(S, { name: 'b.txt', data: await upload('1234') }, limits);
    await lib.delete(S, b.id);
    // 6 + 4 kept for Undo; adding 5 leaves room for 5 more: a goes, b stays.
    await lib.put(S, { name: 'c.txt', data: await upload('12345') }, limits);
    expect(await blobs(saved)).toBe(2);
    await expect(lib.restore(S, a.id, unlimited)).rejects.toMatchObject({ code: 'notFound' });
    expect((await lib.restore(S, b.id, limits)).name).toBe('b.txt');
  });

  it('keeps the replaced version for Undo only while it fits the quota', async () => {
    const lib = library();
    const limits = { quota: 10, others: 0 };
    const a = await lib.put(S, { name: 'a.txt', data: await upload('123456') }, limits);
    // 5 live leaves room for 5: the replaced 6 bytes go at once.
    await lib.put(S, { data: await upload('abcde'), replaceId: a.id }, limits);
    expect(await blobs(saved)).toBe(1);
    // 4 live leaves room for 6: the replaced 5 bytes stay for a while.
    await lib.put(S, { data: await upload('wxyz'), replaceId: a.id }, limits);
    expect(await blobs(saved)).toBe(2);
    expect(await read(lib, S, a.id)).toBe('wxyz');
    // In a draft too, for the versions the draft holds itself.
    const d = await lib.put(D, { name: 'd.txt', data: await upload('12') }, limits, draft);
    await lib.put(D, { data: await upload('12345'), replaceId: d.id }, limits, draft);
    expect(await blobs(draft)).toBe(1);
  });

  it('keeps no more deleted files than the file count, empty ones too', async () => {
    const lib = library(small);
    for (let round = 0; round < 8; round++) {
      clock++;
      await lib.delete(S, (await lib.put(S, { name: 'empty.txt', data: await upload('') }, unlimited)).id);
    }
    const index = JSON.parse(await fsp.readFile(path.join(saved, 'index.json'), 'utf8'));
    expect(index.trash.length).toBeLessThanOrEqual(small.count);
    expect(await blobs(saved)).toBeLessThanOrEqual(small.count);
  });

  it('counts the draft that Save app will apply when the saved files grow', async () => {
    const lib = library();
    await lib.put(D, { name: 'd.txt', data: await upload('123456') }, { quota: 10, others: 0 }, draft);
    await expect(lib.put(S, { name: 's.txt', data: await upload('12345') }, { quota: 10, others: 0 }, draft)).rejects.toMatchObject({ code: 'filesFull' });
    await lib.put(S, { name: 's.txt', data: await upload('1234') }, { quota: 10, others: 0 }, draft);
    // A saved file the draft deleted does not count when it is replaced.
    const [s] = (await lib.list(S));
    await lib.delete(D, s.id, draft);
    await lib.put(S, { data: await upload('12345'), replaceId: s.id }, { quota: 10, others: 0 }, draft);
    // A draft that cannot be read refuses the write.
    await fsp.writeFile(path.join(draft, 'overlay.json'), '{"version":1');
    await expect(lib.put(S, { name: 't.txt', data: await upload('1') }, unlimited, draft)).rejects.toThrow();
  });

  it('never replaces a damaged index with an empty one', async () => {
    const lib = library();
    await lib.put(S, { name: 'a.txt', data: await upload('a') }, unlimited);
    await fsp.writeFile(path.join(saved, 'index.json'), '{"version":1,"files":[{"id":"x"}]}');
    await expect(lib.list(S)).rejects.toThrow();
    await expect(lib.put(S, { name: 'b.txt', data: await upload('b') }, unlimited)).rejects.toThrow();
    expect(await fsp.readFile(path.join(saved, 'index.json'), 'utf8')).toContain('"id":"x"');
  });

  it('removes bytes an interrupted write left behind, once per run', async () => {
    await library().put(S, { name: 'a.txt', data: await upload('a') }, unlimited);
    await fsp.writeFile(path.join(saved, 'blobs', randomUUID()), 'orphan');
    await fsp.writeFile(path.join(saved, 'index.json.' + randomUUID() + '.tmp'), '{}');
    const fresh = library();
    await fresh.put(S, { name: 'b.txt', data: await upload('b') }, unlimited);
    expect(await blobs(saved)).toBe(2);
    expect((await fsp.readdir(saved)).filter(name => name.endsWith('.tmp'))).toEqual([]);
  });

  it('runs one write at a time per app', async () => {
    const lib = library();
    const added = await Promise.all(Array.from({ length: 12 }, async (_, n) => lib.put(S, { name: 'same.txt', data: await upload(String(n)) }, unlimited)));
    expect(new Set(added.map(file => file.name)).size).toBe(12);
    expect(await lib.list(S)).toHaveLength(12);
  });

  it('changes nothing for a call cancelled while it waited', async () => {
    const lib = library(), controller = new AbortController();
    controller.abort();
    await expect(lib.put(S, { name: 'a.txt', data: await upload('a') }, unlimited, undefined, controller.signal)).rejects.toBeDefined();
    expect(await lib.list(S)).toEqual([]);
  });
});

describe('drafts', () => {
  it('keeps changes out of the saved files until commit, which is safe to retry', async () => {
    const lib = library();
    const kept = await lib.put(S, { name: 'kept.txt', data: await upload('kept') }, unlimited);
    const gone = await lib.put(S, { name: 'gone.txt', data: await upload('gone') }, unlimited);
    expect(await lib.dirty(draft)).toBe(false);
    const added = await lib.put(D, { name: 'new.txt', data: await upload('new') }, unlimited, draft);
    await lib.put(D, { data: await upload('KEPT'), replaceId: kept.id }, unlimited, draft);
    await lib.delete(D, gone.id, draft);
    await lib.rename(D, added.id, 'renamed.txt', draft);
    expect(await lib.dirty(draft)).toBe(true);
    expect(await names(lib, D)).toEqual(['kept.txt', 'renamed.txt']);
    expect(await names(lib, S)).toEqual(['kept.txt', 'gone.txt']);
    expect(await read(lib, S, kept.id)).toBe('kept');
    expect(await read(lib, D, kept.id)).toBe('KEPT');

    await lib.commit(saved, draft);
    await lib.commit(saved, draft);
    expect(await lib.dirty(draft)).toBe(false);
    expect(await names(lib, S)).toEqual(['kept.txt', 'renamed.txt']);
    expect(await read(lib, S, kept.id)).toBe('KEPT');
    expect(await read(lib, S, added.id)).toBe('new');
    expect(await blobs(draft)).toBe(0);
  });

  it('finishes a commit that stopped after moving the bytes', async () => {
    const lib = library();
    const added = await lib.put(D, { name: 'a.txt', data: await upload('a') }, unlimited, draft);
    const [blob] = await fsp.readdir(path.join(draft, 'blobs'));
    await fsp.mkdir(path.join(saved, 'blobs'), { recursive: true });
    await fsp.rename(path.join(draft, 'blobs', blob), path.join(saved, 'blobs', blob));
    // Meanwhile the draft still reads it, and a restart's sweep of the saved blobs keeps it.
    expect(await read(lib, D, added.id)).toBe('a');
    await lib.delete(D, added.id, draft);
    await lib.restore(D, added.id, unlimited, draft);
    await library().put(S, { name: 'b.txt', data: await upload('b') }, unlimited, draft);
    await lib.commit(saved, draft);
    expect(await read(lib, S, added.id)).toBe('a');
  });

  it('restores a file deleted in the draft, and discard drops every change', async () => {
    const lib = library();
    const a = await lib.put(S, { name: 'a.txt', data: await upload('a') }, unlimited);
    await lib.delete(D, a.id, draft);
    await lib.restore(D, a.id, unlimited, draft);
    expect(await lib.dirty(draft)).toBe(false);
    const b = await lib.put(D, { name: 'b.txt', data: await upload('b') }, unlimited, draft);
    await lib.delete(D, b.id, draft);
    expect(await names(lib, D)).toEqual(['a.txt']);
    expect((await lib.restore(D, b.id, unlimited, draft)).name).toBe('b.txt');
    await lib.discard(saved, draft);
    expect(existsSync(draft)).toBe(false);
    expect(await names(lib, D)).toEqual(['a.txt']);
    expect(await names(lib, S)).toEqual(['a.txt']);
  });

  it('keeps the versions Save app replaced within the quota', async () => {
    const lib = library();
    const a = await lib.put(S, { name: 'a.txt', data: await upload('1234') }, unlimited);
    for (const next of ['5678', 'abcd', 'efgh']) {
      clock++;
      await lib.put(D, { data: await upload(next), replaceId: a.id }, unlimited, draft);
      await lib.commit(saved, draft, 10);
    }
    // 4 live bytes leave room for one 4-byte version kept for Undo; older ones are gone, bytes included.
    expect(await read(lib, S, a.id)).toBe('efgh');
    expect(await blobs(saved)).toBe(2);
  });

  it('keeps bytes a newer deleted file still uses when it lets go of an older one', async () => {
    const lib = library();
    const a = await lib.put(S, { name: 'a.txt', data: await upload('123456') }, unlimited);
    // Renamed in the draft, deleted from the saved files, then back on Save app: both deletions share the bytes.
    await lib.rename(D, a.id, 'b.txt', draft);
    await lib.delete(S, a.id, draft);
    await lib.commit(saved, draft);
    clock++;
    await lib.delete(S, a.id);
    // 6 + 6 kept for Undo; adding 5 to a quota of 11 leaves room for 6: the older deletion goes.
    await lib.put(S, { name: 'c.txt', data: await upload('12345') }, { quota: 11, others: 0 });
    expect(await read(lib, S, (await lib.restore(S, a.id, unlimited)).id)).toBe('123456');
  });

  it('keeps the bytes Undo brings back when it lets go of an older deletion that shares them', async () => {
    const lib = library();
    const a = await lib.put(S, { name: 'a.txt', data: await upload('123456') }, unlimited);
    await lib.rename(D, a.id, 'b.txt', draft);
    await lib.delete(S, a.id, draft);
    await lib.commit(saved, draft);
    clock++;
    await lib.delete(S, a.id);
    // Bringing back 6 under a quota of 11 leaves room for 5: the older deletion goes, its shared bytes stay.
    expect(await read(lib, S, (await lib.restore(S, a.id, { quota: 11, others: 0 })).id)).toBe('123456');
  });

  it('never changes the saved index from a draft', async () => {
    const lib = library();
    const a = await lib.put(S, { name: 'a.txt', data: await upload('a') }, unlimited);
    await lib.delete(S, a.id);
    clock += HYPER_APP_FILE_LIMITS.restoreMs + 1;
    const before = await fsp.readFile(path.join(saved, 'index.json'), 'utf8');
    await library().put(D, { name: 'd.txt', data: await upload('d') }, unlimited, draft);
    expect(await fsp.readFile(path.join(saved, 'index.json'), 'utf8')).toBe(before);
  });

  it('keeps saved bytes a draft still shows when the saved file is deleted and the run restarts', async () => {
    const lib = library();
    const a = await lib.put(S, { name: 'a.txt', data: await upload('a') }, unlimited);
    await lib.rename(D, a.id, 'renamed.txt', draft);
    await lib.delete(S, a.id);
    clock += HYPER_APP_FILE_LIMITS.restoreMs + 1;
    await library().put(S, { name: 'b.txt', data: await upload('b') }, unlimited, draft);
    expect(await read(lib, D, a.id)).toBe('a');
    await lib.commit(saved, draft);
    expect(await names(lib, S)).toEqual(['renamed.txt', 'b.txt']);
  });
});

describe('previews', () => {
  it('show the draft under their own changes and never change it', async () => {
    const lib = library();
    const a = await lib.put(S, { name: 'a.txt', data: await upload('a') }, unlimited);
    const d = await lib.put(D, { name: 'd.txt', data: await upload('d') }, unlimited, draft);
    const PD: HyperAppLibraryPlace = { saved, overlay: preview, preview: true, base: draft };
    expect(await names(lib, PD)).toEqual(['a.txt', 'd.txt']);
    expect(await read(lib, PD, d.id)).toBe('d');
    await lib.rename(PD, d.id, 'p.txt');
    expect(await read(lib, PD, d.id)).toBe('d');
    await lib.delete(PD, a.id);
    expect(await names(lib, PD)).toEqual(['p.txt']);
    await lib.delete(PD, d.id);
    expect(await names(lib, PD)).toEqual([]);
    expect((await lib.restore(PD, d.id, unlimited)).name).toBe('p.txt');
    expect(await names(lib, D)).toEqual(['a.txt', 'd.txt']);
    expect(await read(lib, D, d.id)).toBe('d');
    expect(await blobs(preview)).toBe(0);
  });

  it('writes only to their own folder and stop at the preview limit', async () => {
    const lib = library(small);
    const a = await lib.put(S, { name: 'a.txt', data: await upload('a') }, unlimited);
    await lib.put(P, { name: 'p.txt', data: await upload('123456') }, unlimited);
    await lib.delete(P, a.id);
    expect(await names(lib, P)).toEqual(['p.txt']);
    expect(await names(lib, S)).toEqual(['a.txt']);
    await expect(lib.put(P, { name: 'q.txt', data: await upload('12345') }, unlimited)).rejects.toMatchObject({ code: 'filesFull' });
    expect(await blobs(preview)).toBe(1);
    // Files kept for Undo count against the preview's limit too: the deleted one makes room.
    const [p] = await lib.list(P);
    await lib.delete(P, p.id);
    await lib.put(P, { name: 'q.txt', data: await upload('123456') }, unlimited);
    expect(await blobs(preview)).toBe(1);
    await expect(lib.restore(P, p.id, unlimited)).rejects.toMatchObject({ code: 'notFound' });
  });
});

describe('the access panel', () => {
  it('lists saved files newest first and clears them all', async () => {
    const lib = library();
    await lib.put(S, { name: 'a.txt', data: await upload('a') }, unlimited);
    clock++;
    await lib.put(S, { name: 'b.txt', data: await upload('b') }, unlimited);
    expect((await lib.saved(saved)).map(file => file.name)).toEqual(['b.txt', 'a.txt']);
    expect(await lib.savedBytes(saved)).toBe(2);
    await lib.clear(saved);
    expect(await lib.list(S)).toEqual([]);
    expect(await blobs(saved)).toBe(0);
  });

  it('keeps the bytes an open draft still uses when everything is deleted', async () => {
    const lib = library();
    const a = await lib.put(S, { name: 'a.txt', data: await upload('a') }, unlimited);
    await lib.put(S, { name: 'b.txt', data: await upload('b') }, unlimited);
    await lib.rename(D, a.id, 'renamed.txt', draft);
    await lib.clear(saved, draft);
    expect(await names(lib, S)).toEqual([]);
    expect(await read(lib, D, a.id)).toBe('a');
    expect(await blobs(saved)).toBe(1);
  });
});
