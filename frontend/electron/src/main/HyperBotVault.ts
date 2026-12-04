import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { HyperBotVaultInput, type HyperBotVaultEntry } from '@shared/HyperBotFiles';
import { hyperBotDiskRead, hyperBotDiskWrite } from './HyperBotDisk';
import { SettingsError } from './settings-error';

const Rows = z.array(HyperBotVaultInput.extend({
  username: z.string().trim().max(200), // Preserve old rows for listing and removal.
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
const VAULT_BYTES = 4 * 1024 * 1024;
type ClipboardOwner = { hash: string; ready: boolean; sequence?: number; currentSequence?: () => number | undefined; release: () => void };
const clipboardOwners = new WeakMap<Clipboard, ClipboardOwner>();
function sequenceChanged(owner: ClipboardOwner) {
  const current = owner.currentSequence?.();
  return current !== undefined && owner.sequence !== undefined && current !== owner.sequence;
}
export function hyperBotClipboardOwned(clipboard: Clipboard) {
  const owner = clipboardOwners.get(clipboard);
  if (!owner) return false;
  if (!owner.ready) return true;
  if (!sequenceChanged(owner)) {
    if (owner.sequence !== undefined) return true;
    try {
      const text = clipboard.readText();
      if (typeof text !== 'string') { void text.catch(() => {}); return true; }
      // An empty read can also mean a transient clipboard lock. The expiry path retries.
      if (!text || clipboardHash(text) === owner.hash) return true;
    } catch { return true; }
  }
  owner.release();
  return false;
}

const metadata = ({ id, label, username, kind, site, notes, createdBy, createdAt, botsMayUse }: VaultRow): HyperBotVaultEntry =>
  ({ id, label, username, kind, ...(site && { site }), ...(notes && { notes }), createdBy, createdAt, botsMayUse });

export class HyperBotVault {
  private readonly file: string;
  private clearTimer?: NodeJS.Timeout;
  private copied?: ClipboardOwner;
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
      const encrypted = hyperBotDiskRead(this.file, VAULT_BYTES);
      return encrypted ? Rows.parse(JSON.parse(this.cipher.decryptString(encrypted))) : [];
    } catch { throw new SettingsError('state', 'The password vault could not be unlocked.'); }
  }

  private write(rows: z.infer<typeof Rows>) {
    try {
      const encrypted = this.cipher.encryptString(JSON.stringify(rows));
      if (encrypted.length > VAULT_BYTES) throw new SettingsError('state', 'The vault is out of space. Remove an entry before saving.');
      hyperBotDiskWrite(this.file, encrypted, true);
    } catch (error) {
      if (error instanceof SettingsError) throw error;
      throw new SettingsError('state', 'The password vault could not be saved.');
    }
  }

  list(): HyperBotVaultEntry[] {
    return this.read().map(metadata);
  }

  add(input: HyperBotVaultInput, createdBy = 'user', id: string = randomUUID(), fields?: Record<string, string>): HyperBotVaultEntry {
    const parsed = HyperBotVaultInput.safeParse(input);
    if (!parsed.success) throw new SettingsError('format', 'Enter valid credential details.');
    const rows = this.read();
    const prior = rows.find(row => row.id === id);
    if (prior) return metadata(prior);
    if (rows.length >= 100) throw new SettingsError('state', 'The vault holds up to 100 entries.');
    const row: VaultRow = { ...parsed.data, id, createdBy, createdAt: new Date().toISOString(), kind: input.kind ?? 'login', botsMayUse: input.botsMayUse ?? false, fields };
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
    const copied: ClipboardOwner = { hash: clipboardHash(row.password), ready: false, currentSequence: this.sequence, release: () => this.releaseClipboard(copied) };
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
    copied.ready = true;
    clearTimeout(this.clearTimer);
    this.copied = copied;
    this.scheduleClear(copied, 30_000);
  }

  private releaseClipboard(copied: ClipboardOwner) {
    if (clipboardOwners.get(this.clipboard) === copied) clipboardOwners.delete(this.clipboard);
    if (this.copied === copied) { clearTimeout(this.clearTimer); this.copied = undefined; }
  }

  private scheduleClear(copied: ClipboardOwner, delay: number, retryDelay = 1000) {
    this.clearTimer = setTimeout(() => { void this.enqueue(() => this.clearClipboard(copied, retryDelay)); }, delay);
    this.clearTimer.unref();
  }

  private async clearClipboard(copied = this.copied, retryDelay = 1000) {
    if (!copied || copied !== this.copied || clipboardOwners.get(this.clipboard) !== copied) return;
    try {
      if (!sequenceChanged(copied)) {
        const text = await this.clipboard.readText();
        if (clipboardOwners.get(this.clipboard) !== copied) return;
        if (clipboardHash(text) === copied.hash && !sequenceChanged(copied)) await this.clipboard.clear();
      }
      copied.release();
    } catch {
      if (clipboardOwners.get(this.clipboard) !== copied) return;
      if (sequenceChanged(copied)) copied.release();
      else this.scheduleClear(copied, retryDelay, Math.min(retryDelay * 2, 30_000));
    }
  }

  stop() {
    this.stopped = true;
    return this.enqueue(async () => { clearTimeout(this.clearTimer); await this.clearClipboard(); });
  }
}
