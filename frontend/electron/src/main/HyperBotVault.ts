import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { HyperBotVaultInput, type HyperBotVaultEntry } from '@shared/HyperBotFiles';
import { hyperBotDiskRead, hyperBotDiskWrite } from './HyperBotDisk';
import { SettingsError } from './settings-error';

const Rows = z.array(HyperBotVaultInput.extend({
  id: z.uuid(), kind: HyperBotVaultInput.shape.kind.unwrap().default('login'), botsMayUse: z.boolean().default(false),
  createdBy: z.string().regex(/^[a-z0-9-]{1,32}$/).default('user'), createdAt: z.iso.datetime().default('1970-01-01T00:00:00.000Z'),
  fields: z.record(z.string(), z.string().max(4096)).optional(),
})).max(100);
type VaultRow = z.output<typeof Rows>[number];
type Cipher = {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend?(): string;
  encryptString(text: string): Buffer;
  decryptString(data: Buffer): string;
};
type Clipboard = { writeText(text: string): void | Promise<void>; readText(): string | Promise<string>; clear(): void | Promise<void> };
const clipboardHash = (text: string) => createHash('sha256').update(text).digest('hex');
const clipboardOwners = new WeakMap<Clipboard, object>();
export const hyperBotClipboardOwned = (clipboard: Clipboard) => clipboardOwners.has(clipboard);

const metadata = ({ id, label, username, kind, site, notes, createdBy, createdAt, botsMayUse }: VaultRow): HyperBotVaultEntry =>
  ({ id, label, username, kind, ...(site && { site }), ...(notes && { notes }), createdBy, createdAt, botsMayUse });

export class HyperBotVault {
  private readonly file: string;
  private clearTimer?: NodeJS.Timeout;
  private copied?: { hash: string; sequence?: number };
  private queue: Promise<unknown> = Promise.resolve();
  private stopped = false;

  constructor(directory: string, private readonly cipher: Cipher, private readonly clipboard: Clipboard, private readonly sequence?: () => number | undefined) {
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
    return this.read().map(metadata);
  }

  add(input: HyperBotVaultInput, createdBy = 'user', id: string = randomUUID(), fields?: Record<string, string>): HyperBotVaultEntry {
    const rows = this.read();
    const prior = rows.find(row => row.id === id);
    if (prior) return metadata(prior);
    if (rows.length >= 100) throw new SettingsError('state', 'The vault holds up to 100 entries.');
    const row: VaultRow = { ...input, id, createdBy, createdAt: new Date().toISOString(), kind: input.kind ?? 'login', botsMayUse: input.botsMayUse ?? false, fields };
    this.write([...rows, row]);
    return metadata(row);
  }

  setBotAccess(id: string, botsMayUse: boolean) {
    const rows = this.read();
    const row = rows.find(row => row.id === id);
    if (!row) throw new SettingsError('state', 'This vault entry is unavailable.');
    row.botsMayUse = botsMayUse;
    this.write(rows);
  }

  listForBots() {
    return this.read().filter(row => row.botsMayUse).map(({ id, label, username, kind, site, createdBy }) => ({ id, label, kind, site, username, createdBy }));
  }

  withCredential<T>(id: string, action: (entry: HyperBotVaultEntry, secret: string) => T): T {
    const row = this.read().find(row => row.id === id && row.botsMayUse);
    if (!row) throw new SettingsError('state', 'This credential is unavailable to bots.');
    return action(metadata(row), row.password);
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
    const previous = clipboardOwners.get(this.clipboard);
    const copied: NonNullable<HyperBotVault['copied']> = { hash: clipboardHash(row.password) };
    clipboardOwners.set(this.clipboard, copied);
    try { await this.clipboard.writeText(row.password); }
    catch {
      if (clipboardOwners.get(this.clipboard) === copied) {
        if (previous) clipboardOwners.set(this.clipboard, previous);
        else clipboardOwners.delete(this.clipboard);
      }
      throw new SettingsError('state', 'The password could not be copied.');
    }
    copied.sequence = this.sequence?.();
    clearTimeout(this.clearTimer);
    this.copied = copied;
    this.scheduleClear(copied, 30_000);
  }

  private scheduleClear(copied: NonNullable<HyperBotVault['copied']>, delay: number, attempt = 0) {
    this.clearTimer = setTimeout(() => { void this.enqueue(() => this.clearClipboard(copied, attempt)); }, delay);
    this.clearTimer.unref();
  }

  private async clearClipboard(copied = this.copied, attempt = 0) {
    if (!copied || copied !== this.copied || clipboardOwners.get(this.clipboard) !== copied) return;
    try {
      const currentSequence = this.sequence?.();
      if (copied.sequence === undefined || currentSequence === undefined || currentSequence === copied.sequence) {
        const text = await this.clipboard.readText();
        if (clipboardOwners.get(this.clipboard) !== copied) return;
        if (clipboardHash(text) === copied.hash && (currentSequence === undefined || currentSequence === this.sequence?.())) await this.clipboard.clear();
      }
      if (clipboardOwners.get(this.clipboard) === copied) clipboardOwners.delete(this.clipboard);
      this.copied = undefined;
    } catch { if (attempt < 10) this.scheduleClear(copied, 1000, attempt + 1); }
  }

  stop() {
    this.stopped = true;
    return this.enqueue(async () => { clearTimeout(this.clearTimer); await this.clearClipboard(); });
  }
}
