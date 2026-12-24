import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HyperAppTransfer } from './HyperAppTransfer';

let dir: string;
beforeEach(async () => { dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'hyper-app-transfer-')); });
afterEach(() => fsp.rm(dir, { recursive: true, force: true }));
const limits = { blob: 10, session: 15, free: 100, slice: 4, offers: 10 };
const bytes = (length: number, fill = 1) => new Uint8Array(length).fill(fill);

it('appends slices in order and hands the upload to one call', async () => {
  const transfer = new HyperAppTransfer(path.join(dir, 'up'), limits, async () => 1000);
  const { upload } = await transfer.put({ type: 'a/b', bytes: bytes(4, 1) });
  expect(await transfer.put({ upload, type: '', bytes: bytes(3, 2) })).toEqual({ upload, size: 7 });
  const taken = await transfer.take(upload);
  expect(taken).toMatchObject({ size: 7, type: 'a/b' });
  expect([...await fsp.readFile(taken.path)]).toEqual([1, 1, 1, 1, 2, 2, 2]);
  await expect(transfer.take(upload)).rejects.toMatchObject({ code: 'badRequest' });
  await expect(transfer.put({ upload, type: '', bytes: bytes(1) })).rejects.toMatchObject({ code: 'badRequest' });
  await transfer.release([upload]);
  await expect(fsp.stat(taken.path)).rejects.toBeDefined();
});

it('enforces the slice, Blob, session and free-space limits', async () => {
  let free = 1000;
  const transfer = new HyperAppTransfer(path.join(dir, 'up'), limits, async () => free);
  await expect(transfer.put({ type: '', bytes: bytes(5) })).rejects.toMatchObject({ code: 'tooLarge' });
  const { upload } = await transfer.put({ type: '', bytes: bytes(4) });
  await transfer.put({ upload, type: '', bytes: bytes(4) });
  await expect(transfer.put({ upload, type: '', bytes: bytes(4) })).rejects.toMatchObject({ code: 'tooLarge' });
  const second = await transfer.put({ type: '', bytes: bytes(4) });
  await expect(transfer.put({ upload: second.upload, type: '', bytes: bytes(4) })).rejects.toMatchObject({ code: 'tooLarge' });
  free = 103;
  const fresh = new HyperAppTransfer(path.join(dir, 'other'), limits, async () => free);
  await expect(fresh.put({ type: '', bytes: bytes(4) })).rejects.toMatchObject({ code: 'diskFull' });
  expect(await fresh.put({ type: '', bytes: bytes(3) })).toMatchObject({ size: 3 });
});

it('reads an offered result front to back, once', async () => {
  const transfer = new HyperAppTransfer(path.join(dir, 'up'), limits, async () => 1000);
  const file = path.join(dir, 'result');
  await fsp.writeFile(file, Uint8Array.from([1, 2, 3, 4, 5, 6]));
  const { HyperAppBytes } = await import('@shared/HyperAppCapabilities/HyperAppCapability');
  const [handle] = transfer.offer([new HyperAppBytes(file, 6, '')]);
  await expect(transfer.read(handle!, 4)).rejects.toMatchObject({ code: 'badRequest' });
  // A wrong offset drops the offer.
  const [again] = transfer.offer([new HyperAppBytes(file, 6, '')]);
  expect([...await transfer.read(again!, 0)]).toEqual([1, 2, 3, 4]);
  expect([...await transfer.read(again!, 4)]).toEqual([5, 6]);
  await expect(transfer.read(again!, 6)).rejects.toMatchObject({ code: 'badRequest' });
});

it('refuses new work and removes its folder once closed', async () => {
  const transfer = new HyperAppTransfer(path.join(dir, 'up'), limits, async () => 1000);
  await transfer.put({ type: '', bytes: bytes(2) });
  await transfer.close();
  await expect(fsp.stat(path.join(dir, 'up'))).rejects.toBeDefined();
  await expect(transfer.put({ type: '', bytes: bytes(1) })).rejects.toMatchObject({ code: 'cancelled' });
});

it('keeps uploads running side by side within the session limit', async () => {
  const transfer = new HyperAppTransfer(path.join(dir, 'up'), limits, async () => 1000);
  const first = await transfer.put({ type: '', bytes: bytes(4) });
  const results = await Promise.allSettled([
    transfer.put({ upload: first.upload, type: '', bytes: bytes(4) }), transfer.put({ type: '', bytes: bytes(4) }), transfer.put({ type: '', bytes: bytes(4) }),
  ]);
  expect(results.map(result => result.status === 'fulfilled' ? 'ok' : (result.reason as { code: string }).code).sort()).toEqual(['ok', 'ok', 'tooLarge']);
});

it('discards uploads no call took and frees their room', async () => {
  const transfer = new HyperAppTransfer(path.join(dir, 'up'), limits, async () => 1000);
  const kept = await transfer.put({ type: '', bytes: bytes(4) });
  const taken = await transfer.take(kept.upload);
  const left = await transfer.put({ type: '', bytes: bytes(4) });
  await transfer.put({ upload: left.upload, type: '', bytes: bytes(4) });
  await expect(transfer.put({ type: '', bytes: bytes(4) })).rejects.toMatchObject({ code: 'tooLarge' });
  await transfer.discard([left.upload, kept.upload]);
  // The taken upload stays for its call; the abandoned one is gone and its room is free again.
  expect((await fsp.stat(taken.path)).size).toBe(4);
  expect((await fsp.readdir(path.join(dir, 'up'))).length).toBe(1);
  expect((await transfer.put({ type: '', bytes: bytes(4) })).size).toBe(4);
});

it('finishes a short write before counting the slice', async () => {
  const open = fsp.open.bind(fsp);
  const spy = vi.spyOn(fsp, 'open').mockImplementation(async (...args: Parameters<typeof fsp.open>) => {
    const handle = await open(...args);
    const write = handle.write.bind(handle) as (buffer: Uint8Array, offset: number, length: number, position: number) => Promise<{ bytesWritten: number }>;
    // At most two bytes per write, as a disk under pressure may do.
    (handle as unknown as { write: typeof write }).write = (buffer, offset, length, position) => write(buffer, offset, Math.min(2, length), position);
    return handle;
  });
  try {
    const transfer = new HyperAppTransfer(path.join(dir, 'up'), limits, async () => 1000);
    const { upload } = await transfer.put({ type: '', bytes: Uint8Array.of(1, 2, 3, 4) });
    await transfer.put({ upload, type: '', bytes: Uint8Array.of(5, 6, 7, 8) });
    expect([...await fsp.readFile((await transfer.take(upload)).path)]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(spy).toHaveBeenCalled();
  } finally { spy.mockRestore(); }
});

it('removes a new upload whose first write fails, since the app never got its id', async () => {
  const closes = vi.fn();
  const open = fsp.open.bind(fsp);
  const spy = vi.spyOn(fsp, 'open').mockImplementation(async (...args: Parameters<typeof fsp.open>) => {
    const handle = await open(...args);
    const close = handle.close.bind(handle);
    (handle as unknown as { close: () => Promise<void> }).close = () => { closes(); return close(); };
    (handle as unknown as { write: () => Promise<never> }).write = () => Promise.reject(Object.assign(new Error('quota'), { code: 'EDQUOT' }));
    return handle;
  });
  try {
    const transfer = new HyperAppTransfer(path.join(dir, 'up'), limits, async () => 1000);
    await expect(transfer.put({ type: '', bytes: bytes(4) })).rejects.toBeDefined();
    expect(closes).toHaveBeenCalledTimes(1);
    expect(await fsp.readdir(path.join(dir, 'up'))).toEqual([]);
  } finally { spy.mockRestore(); }
});

it('never removes a file it did not create', async () => {
  const spy = vi.spyOn(fsp, 'open').mockRejectedValueOnce(Object.assign(new Error('exists'), { code: 'EEXIST' }));
  const rm = vi.spyOn(fsp, 'rm');
  try {
    const transfer = new HyperAppTransfer(path.join(dir, 'up'), limits, async () => 1000);
    await expect(transfer.put({ type: '', bytes: bytes(4) })).rejects.toBeDefined();
    expect(rm).not.toHaveBeenCalled();
    // The failed upload is not left in the session either.
    expect(await transfer.put({ type: '', bytes: bytes(4) })).toMatchObject({ size: 4 });
  } finally { spy.mockRestore(); rm.mockRestore(); }
});

it('leaves nothing behind when the session closes while an upload is being set up', async () => {
  let free!: (value: number) => void;
  const transfer = new HyperAppTransfer(path.join(dir, 'up'), limits, () => new Promise(resolve => { free = resolve; }));
  const pending = transfer.put({ type: '', bytes: bytes(4) });
  await vi.waitFor(() => expect(free).toBeDefined());
  await transfer.close();
  free(1000);
  await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
  expect(fs.existsSync(path.join(dir, 'up'))).toBe(false);
});

it('closes the file it opened when the session closed while the file was opening', async () => {
  let opened!: () => void;
  const closes = vi.fn();
  const open = fsp.open.bind(fsp);
  const spy = vi.spyOn(fsp, 'open').mockImplementation(async (...args: Parameters<typeof fsp.open>) => {
    const handle = await open(...args);
    const close = handle.close.bind(handle);
    (handle as unknown as { close: () => Promise<void> }).close = () => { closes(); return close(); };
    await new Promise<void>(resolve => { opened = resolve; });
    return handle;
  });
  try {
    const transfer = new HyperAppTransfer(path.join(dir, 'up'), limits, async () => 1000);
    const pending = transfer.put({ type: '', bytes: bytes(4) });
    await vi.waitFor(() => expect(opened).toBeDefined());
    await transfer.close();
    opened();
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
    expect(closes).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(path.join(dir, 'up'))).toBe(false);
  } finally { spy.mockRestore(); }
});

it('bounds the results a session has not read yet, and frees the room as they are read', async () => {
  const transfer = new HyperAppTransfer(path.join(dir, 'up'), limits, async () => 1000);
  const file = path.join(dir, 'result');
  await fsp.writeFile(file, Uint8Array.from([1, 2, 3, 4, 5, 6]));
  const { HyperAppBytes } = await import('@shared/HyperAppCapabilities/HyperAppCapability');
  const six = () => new HyperAppBytes(file, 6, '');
  const [first] = transfer.offer([six()]);
  // 6 + 6 would pass the room of 10: refused as a whole, nothing half offered.
  expect(() => transfer.offer([six()])).toThrow(expect.objectContaining({ code: 'busy' }));
  expect(() => transfer.offer([new HyperAppBytes(file, 2, ''), six()])).toThrow(expect.objectContaining({ code: 'busy' }));
  // Larger than the room itself: never fits.
  expect(() => transfer.offer([new HyperAppBytes(file, 11, '')])).toThrow(expect.objectContaining({ code: 'tooLarge' }));
  await transfer.read(first!, 0); await transfer.read(first!, 4);
  const [second] = transfer.offer([six()]);
  // Given up after one slice (the app cancelled): the room comes back.
  await transfer.read(second!, 0);
  await transfer.discard([second!]);
  expect(transfer.offer([six()])).toHaveLength(1);
});

it('keeps nothing for an empty result, which the renderer never reads', async () => {
  const transfer = new HyperAppTransfer(path.join(dir, 'up'), limits, async () => 1000);
  const { HyperAppBytes } = await import('@shared/HyperAppCapabilities/HyperAppCapability');
  for (let index = 0; index < 3; index++) expect(transfer.offer([new HyperAppBytes(path.join(dir, 'empty'), 0, '')])).toHaveLength(1);
  expect((transfer as unknown as { offers: Map<string, unknown> }).offers.size).toBe(0);
});
