import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { safeStorage } from 'electron';
import { HyperCloudId } from '@shared/HyperCloud';

export class HyperCloudJournal {
  readonly workerId: string;

  constructor(private readonly directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const file = join(directory, 'worker-id');
    try { writeFileSync(file, randomUUID(), { flag: 'wx', mode: 0o600, flush: true }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    this.workerId = HyperCloudId.parse(readFileSync(file, 'utf8'));
  }

  private path(identity: { origin: string; userId: string }, runId: string) {
    const key = createHash('sha256').update(JSON.stringify([identity.origin, identity.userId, runId])).digest('hex');
    return join(this.directory, key + '.lease');
  }

  read(identity: { origin: string; userId: string }, runId: string) {
    try {
      return HyperCloudId.parse(safeStorage.decryptString(readFileSync(this.path(identity, runId))));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw new Error('The saved run lease could not be opened.');
    }
  }

  save(identity: { origin: string; userId: string }, runId: string, token: string) {
    if (!safeStorage.isEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
      throw new Error('System encryption is required to save a run lease.');
    }
    const file = this.path(identity, runId);
    writeFileSync(file + '.tmp', safeStorage.encryptString(token), { mode: 0o600, flush: true });
    renameSync(file + '.tmp', file);
  }

  remove(identity: { origin: string; userId: string }, runId: string) {
    try { unlinkSync(this.path(identity, runId)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
}
