import { randomUUID } from 'node:crypto';
import fsp, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { HYPER_APP_BLOB_BYTES, HYPER_APP_SLICE_BYTES, HyperAppBytes, HyperAppError } from '@shared/HyperAppCapabilities/HyperAppCapability';
import { hyperAppRetry } from './HyperAppGrants';

/** `offers`: bytes of results offered and not read to the end yet, which the renderer holds while it reads them. */
export interface HyperAppTransferLimits { blob: number; session: number; free: number; slice: number; offers: number }
export const HYPER_APP_TRANSFER_LIMITS: HyperAppTransferLimits = {
  blob: HYPER_APP_BLOB_BYTES, session: 2 * HYPER_APP_BLOB_BYTES, free: HYPER_APP_BLOB_BYTES, slice: HYPER_APP_SLICE_BYTES, offers: HYPER_APP_BLOB_BYTES,
};

interface Upload { path: string; size: number; type: string; handle: FileHandle | null; busy: boolean; taken: boolean }
interface Offer { bytes: HyperAppBytes; next: number; handle: FileHandle | null; busy: boolean }

/**
 * Bytes between the host renderer and main for one session, in slices: the renderer uploads a Blob argument
 * (`put`) before the call names it, and reads a result's bytes back (`read`). Uploads live in the session's
 * staging folder; a call takes them, and they are deleted when the call ends or the session closes.
 */
export class HyperAppTransfer {
  private readonly uploads = new Map<string, Upload>();
  private readonly offers = new Map<string, Offer>();
  private staged = 0;
  private offered = 0;
  private closed = false;

  constructor(private readonly dir: string, private readonly limits: HyperAppTransferLimits = HYPER_APP_TRANSFER_LIMITS,
    private readonly freeSpace: (dir: string) => Promise<number> = hyperAppFreeSpace) {}

  /** Appends one slice to an upload (a new one when `upload` is absent). Returns the upload id and its size so far. */
  async put(input: { upload?: string; type: string; bytes: Uint8Array }): Promise<{ upload: string; size: number }> {
    if (this.closed) throw new HyperAppError('cancelled');
    if (input.bytes.byteLength > this.limits.slice) throw new HyperAppError('tooLarge');
    let id = input.upload, upload = id ? this.uploads.get(id) : undefined;
    if (id !== undefined && (!upload || upload.taken)) throw new HyperAppError('badRequest');
    if (upload?.busy) throw new HyperAppError('busy');
    const length = input.bytes.byteLength;
    if ((upload?.size ?? 0) + length > this.limits.blob || this.staged + length > this.limits.session) throw new HyperAppError('tooLarge');
    // Reserved before any await, so uploads running side by side cannot pass the session limit together.
    this.staged += length;
    let written = false, created = false, owned = false;
    try {
      if (length && await this.freeSpace(this.dir) < this.limits.free + length) throw new HyperAppError('diskFull');
      if (!upload) {
        await fsp.mkdir(this.dir, { recursive: true });
        id = randomUUID();
        upload = { path: path.join(this.dir, 'up-' + id), size: 0, type: input.type.slice(0, 200), handle: null, busy: false, taken: false };
        this.uploads.set(id, upload); created = true;
        upload.handle = await fsp.open(upload.path, 'wx'); owned = true;
        // The session closed while this upload was being set up: remove what it just made.
        if (this.closed) {
          // close() may already have dropped it from the map, before this handle existed.
          await upload.handle.close().catch(() => {}); upload.handle = null;
          if (this.uploads.get(id) === upload) this.uploads.delete(id);
          await hyperAppRetry(() => fsp.rm(this.dir, { recursive: true, force: true })).catch(() => {});
          throw new HyperAppError('cancelled');
        }
      }
      upload.busy = true;
      try {
        if (this.closed || !upload.handle) throw new HyperAppError('cancelled');
        // A short write is finished before the slice counts, so a stored upload is never missing bytes.
        for (let done = 0; done < length;) {
          const { bytesWritten } = await upload.handle.write(input.bytes, done, length - done, upload.size + done);
          if (!bytesWritten) throw new HyperAppError('failed');
          done += bytesWritten;
        }
        upload.size += length; written = true;
      } finally { upload.busy = false; }
    } finally {
      if (!written) {
        this.staged -= length;
        // A new upload whose first slice failed: the app never got its id, so nothing else can release it.
        if (created && upload) {
          const failed = upload;
          await failed.handle?.close().catch(() => {}); failed.handle = null;
          if (this.uploads.get(id!) === failed) this.uploads.delete(id!);
          if (owned) await hyperAppRetry(() => fsp.rm(failed.path, { force: true })).catch(() => {});
        }
      }
    }
    return { upload: id!, size: upload.size };
  }

  /** A finished upload as bytes for one call; nothing can append to it afterwards. */
  async take(id: string): Promise<HyperAppBytes> {
    const upload = this.uploads.get(id);
    if (!upload || upload.taken || upload.busy) throw new HyperAppError('badRequest');
    upload.taken = true;
    await upload.handle?.close().catch(() => {}); upload.handle = null;
    return new HyperAppBytes(upload.path, upload.size, upload.type);
  }

  /** Deletes uploads once the call that took them has ended. */
  async release(ids: Iterable<string>) {
    for (const id of ids) {
      const upload = this.uploads.get(id);
      if (!upload) continue;
      this.uploads.delete(id); this.staged -= upload.size;
      await upload.handle?.close().catch(() => {});
      await hyperAppRetry(() => fsp.rm(upload.path, { force: true })).catch(() => {});
    }
  }

  /**
   * Deletes uploads no call took and closes results not read to the end: the host renderer gave up on them
   * (cancelled, or a slice failed), so their room is free again.
   */
  async discard(ids: Iterable<string>) {
    const list = [...ids];
    for (const id of list) { const offer = this.offers.get(id); if (offer && !offer.busy) await this.drop(id); }
    await this.release(list.filter(id => { const upload = this.uploads.get(id); return !!upload && !upload.taken && !upload.busy; }));
  }

  /** Registers result bytes the renderer may read once, front to back. */
  /**
   * Offers one call's result bytes, all or none: `busy` while results not read yet leave too little room,
   * `tooLarge` when they would never fit.
   */
  offer(items: HyperAppBytes[]): string[] {
    if (this.closed) throw new HyperAppError('cancelled');
    const size = items.reduce((sum, item) => sum + item.size, 0);
    if (size > this.limits.offers) throw new HyperAppError('tooLarge');
    if (this.offered + size > this.limits.offers) throw new HyperAppError('busy');
    this.offered += size;
    return items.map(bytes => {
      const handle = randomUUID();
      // The renderer makes an empty Blob without reading: nothing to keep for it.
      if (bytes.size) this.offers.set(handle, { bytes, next: 0, handle: null, busy: false });
      return handle;
    });
  }

  /** The next slice of an offered result, starting at `offset`. The last slice closes the handle. */
  async read(id: string, offset: number): Promise<Uint8Array> {
    const offer = this.offers.get(id);
    if (!offer || offer.busy) throw new HyperAppError('badRequest');
    if (offset !== offer.next) { await this.drop(id); throw new HyperAppError('badRequest'); }
    offer.busy = true;
    try {
      offer.handle ??= await fsp.open(offer.bytes.path, 'r');
      const length = Math.min(this.limits.slice, offer.bytes.size - offset);
      const buffer = new Uint8Array(length);
      let done = 0;
      while (done < length) {
        const { bytesRead } = await offer.handle.read(buffer, done, length - done, offset + done);
        if (!bytesRead) throw new HyperAppError('failed');
        done += bytesRead;
      }
      offer.next = offset + length;
      if (offer.next >= offer.bytes.size) await this.drop(id);
      return buffer;
    } catch (error) {
      await this.drop(id);
      throw error;
    } finally { offer.busy = false; }
  }

  private async drop(id: string) {
    const offer = this.offers.get(id);
    if (!offer) return;
    this.offers.delete(id); this.offered -= offer.bytes.size;
    await offer?.handle?.close().catch(() => {});
  }

  /** Closes every handle and deletes the session's staging folder. */
  async close() {
    this.closed = true;
    for (const id of [...this.offers.keys()]) await this.drop(id);
    await this.release([...this.uploads.keys()]);
    await hyperAppRetry(() => fsp.rm(this.dir, { recursive: true, force: true })).catch(() => {});
  }
}

export async function hyperAppFreeSpace(dir: string): Promise<number> {
  let at = dir;
  for (;;) {
    try { const stats = await fsp.statfs(at); return stats.bavail * stats.bsize; } catch (error) {
      const parent = path.dirname(at);
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === at) return Number.POSITIVE_INFINITY;
      at = parent;
    }
  }
}
