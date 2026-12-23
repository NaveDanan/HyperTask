import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { HyperAppTransfer } from './HyperAppTransfer';

let dir: string;
beforeEach(async () => { dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'hyper-app-transfer-')); });
afterEach(() => fsp.rm(dir, { recursive: true, force: true }));
const limits = { blob: 10, session: 15, free: 100, slice: 4 };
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
  const handle = transfer.offer(new HyperAppBytes(file, 6, ''));
  await expect(transfer.read(handle, 4)).rejects.toMatchObject({ code: 'badRequest' });
  // A wrong offset drops the offer.
  const again = transfer.offer(new HyperAppBytes(file, 6, ''));
  expect([...await transfer.read(again, 0)]).toEqual([1, 2, 3, 4]);
  expect([...await transfer.read(again, 4)]).toEqual([5, 6]);
  await expect(transfer.read(again, 6)).rejects.toMatchObject({ code: 'badRequest' });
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
