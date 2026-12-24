import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { HyperAppText } from '@shared/HyperAppCapabilities/HyperAppCapability';

const RETRY = new Set(['EPERM', 'EBUSY', 'EACCES']);
/** Windows antivirus or indexing can hold a file for a moment: retry a rename or a removal a few times. */
export async function hyperAppRetry<T>(work: () => Promise<T>, attempts = 6): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try { return await work(); } catch (error) {
      if (attempt >= attempts || !RETRY.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await new Promise(resolve => setTimeout(resolve, 40 * attempt));
    }
  }
}

/** Writes JSON through a temporary file and a rename, so a crash leaves the old file or the new one. */
export async function hyperAppWriteJson(file: string, value: unknown) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  const handle = await fsp.open(temporary, 'wx');
  try { await handle.writeFile(JSON.stringify(value)); await handle.sync(); } finally { await handle.close(); }
  try { await hyperAppRetry(() => fsp.rename(temporary, file)); } catch (error) { await fsp.rm(temporary, { force: true }); throw error; }
}

export interface HyperAppGrant { state: 'allow' | 'deny'; at: number; label: HyperAppText }
const text = z.strictObject({ key: z.string().max(200), values: z.record(z.string(), z.union([z.string().max(500), z.number()])).optional() });
const file = z.strictObject({ version: z.literal(1), grants: z.record(z.string().min(1).max(300), z.strictObject({ state: z.enum(['allow', 'deny']), at: z.number(), label: text })) });

/**
 * `<app.dir>/grants.json`: the answers the person gave this app. A missing or unreadable file grants nothing.
 * Only this module writes it, one write at a time per app; a file it cannot read is never overwritten.
 */
export class HyperAppGrants {
  private readonly queues = new Map<string, Promise<unknown>>();

  async read(dir: string): Promise<Record<string, HyperAppGrant>> {
    return this.load(dir).catch(() => Object.create(null));
  }

  /** The stored grants; none when the file does not exist yet. Throws when it exists but cannot be read. */
  private async load(dir: string): Promise<Record<string, HyperAppGrant>> {
    let raw: string;
    try { raw = await fsp.readFile(path.join(dir, 'grants.json'), 'utf8'); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return Object.create(null);
      throw error;
    }
    return Object.assign(Object.create(null), file.parse(JSON.parse(raw)).grants);
  }

  /** Applies `change` to the stored grants (null removes). */
  update(dir: string, change: Record<string, HyperAppGrant | null>): Promise<void> {
    const run = async () => {
      const grants = await this.load(dir);
      for (const [grant, value] of Object.entries(change)) { if (value) grants[grant] = value; else delete grants[grant]; }
      await hyperAppWriteJson(path.join(dir, 'grants.json'), file.parse({ version: 1, grants }));
    };
    const next = (this.queues.get(dir) ?? Promise.resolve()).then(run, run);
    const settled = next.catch(() => {});
    this.queues.set(dir, settled);
    void settled.then(() => { if (this.queues.get(dir) === settled) this.queues.delete(dir); });
    return next;
  }
}
