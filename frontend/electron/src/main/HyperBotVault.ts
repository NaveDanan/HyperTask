import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { HyperBotVaultInput, type HyperBotVaultEntry } from '@shared/HyperBotFiles';
import { hyperBotDiskRead, hyperBotDiskWrite } from './HyperBotDisk';
import { SettingsError } from './settings-error';

const Rows = z.array(HyperBotVaultInput.extend({ id: z.uuid() })).max(100);
type Cipher = {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend?(): string;
  encryptString(text: string): Buffer;
  decryptString(data: Buffer): string;
};
type Clipboard = { writeText(text: string): void | Promise<void>; readText(): string | Promise<string>; clear(): void | Promise<void> };
const clipboardHash = (text: string) => createHash('sha256').update(text).digest('hex');

export class HyperBotVault {
  private readonly file: string;
  private clearTimer?: NodeJS.Timeout;
  private copied?: string;
  private queue: Promise<unknown> = Promise.resolve();
  private stopped = false;

  constructor(directory: string, private readonly cipher: Cipher, private readonly clipboard: Clipboard) {
    this.file = path.join(directory, 'vault.enc');
  }

  private read() {
    if (!this.cipher.isEncryptionAvailable() || (process.platform === 'linux' && this.cipher.getSelectedStorageBackend?.() === 'basic_text')) {
      throw new SettingsError('unsupported', 'OS encryption is unavailable. Unlock or configure your system’s secure storage to use the vault.');
    }
    try {
      const encrypted = hyperBotDiskRead(this.file, 4 * 1024 * 1024);
      return encrypted ? Rows.parse(JSON.parse(this.cipher.decryptString(encrypted))) : [];
    } catch { throw new SettingsError('state', 'The password vault could not be unlocked.'); }
  }

  private write(rows: z.infer<typeof Rows>) {
    try { hyperBotDiskWrite(this.file, this.cipher.encryptString(JSON.stringify(rows)), true); }
    catch { throw new SettingsError('state', 'The password vault could not be saved.'); }
  }

  list(): HyperBotVaultEntry[] {
    return this.read().map(({ id, label, username }) => ({ id, label, username }));
  }

  add(input: HyperBotVaultInput) {
    const rows = this.read();
    if (rows.length >= 100) throw new SettingsError('state', 'The vault holds up to 100 entries.');
    this.write([...rows, { ...input, id: randomUUID() }]);
  }

  remove(id: string) {
    const rows = this.read();
    const remaining = rows.filter(row => row.id !== id);
    if (remaining.length !== rows.length) this.write(remaining);
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.catch(() => {}).then(operation);
    this.queue = next;
    return next;
  }

  copy(id: string) { return this.enqueue(() => this.writeClipboard(id)); }

  private async writeClipboard(id: string) {
    if (this.stopped) throw new SettingsError('state', 'The password vault is unavailable.');
    const row = this.read().find(entry => entry.id === id);
    if (!row) throw new SettingsError('state', 'This password entry is unavailable.');
    try { await this.clipboard.writeText(row.password); }
    catch { throw new SettingsError('state', 'The password could not be copied.'); }
    clearTimeout(this.clearTimer);
    const copied = clipboardHash(row.password);
    this.copied = copied;
    this.clearTimer = setTimeout(() => { void this.enqueue(() => this.clearClipboard(copied)); }, 30_000);
    this.clearTimer.unref();
  }

  private async clearClipboard(copied = this.copied) {
    if (!copied || copied !== this.copied) return;
    this.copied = undefined;
    try { if (clipboardHash(await this.clipboard.readText()) === copied) await this.clipboard.clear(); }
    catch { /* clipboard may be locked */ }
  }

  stop() {
    this.stopped = true;
    return this.enqueue(async () => { clearTimeout(this.clearTimer); await this.clearClipboard(); });
  }
}
