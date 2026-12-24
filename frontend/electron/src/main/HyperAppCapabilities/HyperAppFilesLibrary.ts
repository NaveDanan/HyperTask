import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { HyperAppBytes, HyperAppError } from '@shared/HyperAppCapabilities/HyperAppCapability';
import { HYPER_APP_FILE_LIMITS } from '@shared/HyperAppCapabilities/HyperAppFilesContract';
import { hyperAppRetry, hyperAppWriteJson } from './HyperAppGrants';

/** What an app sees of a file it keeps. */
export interface HyperAppFileInfo { id: string; name: string; type: string; size: number; createdAt: number; modifiedAt: number }

const entrySchema = z.strictObject({
  id: z.uuid(), name: z.string().min(1).max(200), type: z.string().max(200), size: z.number().int().min(0),
  createdAt: z.number(), modifiedAt: z.number(), blob: z.uuid(),
  /** The bytes live in the overlay's own blobs folder, not the saved one. */
  staged: z.literal(true).optional(),
  /** A preview's copy of a draft file: the bytes stay in the draft's blobs folder, which the preview never writes. */
  base: z.literal(true).optional(),
});
const trashedSchema = entrySchema.extend({ deletedAt: z.number() });
const indexSchema = z.strictObject({ version: z.literal(1), files: z.array(entrySchema), trash: z.array(trashedSchema) });
/** A draft or a preview: changes over the saved files. `null` hides a saved file. */
const overlaySchema = z.strictObject({ version: z.literal(1), files: z.record(z.uuid(), entrySchema.nullable()), trash: z.array(trashedSchema) });
type Entry = z.infer<typeof entrySchema>;
type Trashed = z.infer<typeof trashedSchema>;
type Index = z.infer<typeof indexSchema>;
type Overlay = z.infer<typeof overlaySchema>;
type View = { index: Index; overlay?: Overlay; files: Entry[] };

/**
 * Where a call reads and writes. `saved` is `<app.dir>/files`; `overlay` is the draft's (`<app.draft>/files`) or a
 * preview session's (`<tmp>/files`) folder of changes, never written to `saved` except by `commit`.
 */
export interface HyperAppLibraryPlace { saved: string; overlay?: string; preview?: boolean; /** A preview's draft overlay, shown under its own changes and never written. */ base?: string }
export interface HyperAppLibraryLimits { quota: number; others: number }

const TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', avif: 'image/avif', bmp: 'image/bmp',
  pdf: 'application/pdf', csv: 'text/csv', tsv: 'text/tab-separated-values', txt: 'text/plain', md: 'text/markdown', json: 'application/json', xml: 'application/xml',
  html: 'text/html', ics: 'text/calendar', vcf: 'text/vcard', zip: 'application/zip', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
/** The Blob's type when it is a plain MIME type, else one guessed from the name. */
export function hyperAppFileType(name: string, given: string) {
  if (/^[a-z]+\/[a-z0-9.+-]{1,100}$/i.test(given)) return given.toLowerCase();
  const extension = path.extname(name).slice(1).toLowerCase();
  return Object.hasOwn(TYPES, extension) ? TYPES[extension] : 'application/octet-stream';
}

/** `name` when no other file has it (ignoring case), else "name (2).ext", "name (3).ext", ... */
export function hyperAppFreeName(files: readonly { id: string; name: string }[], name: string, except?: string) {
  const taken = new Set(files.filter(file => file.id !== except).map(file => file.name.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  const extension = path.extname(name), stem = name.slice(0, name.length - extension.length);
  for (let n = 2; ; n++) {
    const suffix = ` (${n})${extension}`;
    const next = stem.slice(0, Math.max(1, 160 - suffix.length)).trimEnd() + suffix;
    if (!taken.has(next.toLowerCase())) return next;
  }
}

const info = ({ id, name, type, size, createdAt, modifiedAt }: Entry): HyperAppFileInfo => ({ id, name, type, size, createdAt, modifiedAt });
const sum = (files: readonly Entry[]) => files.reduce((total, file) => total + file.size, 0);
const emptyIndex = (): Index => ({ version: 1, files: [], trash: [] });
const emptyOverlay = (): Overlay => ({ version: 1, files: {}, trash: [] });

async function readJson<T>(file: string, schema: z.ZodType<T>, empty: () => T): Promise<T> {
  let text: string;
  try { text = await fsp.readFile(file, 'utf8'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty();
    throw error;
  }
  const parsed = schema.safeParse(JSON.parse(text));
  // A damaged index is never replaced by an empty one: that would lose every file.
  if (!parsed.success) throw new Error(`Unreadable file library index ${file}`);
  return parsed.data;
}

async function move(from: string, to: string) {
  await fsp.mkdir(path.dirname(to), { recursive: true });
  try { await hyperAppRetry(() => fsp.rename(from, to)); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    await fsp.copyFile(from, to); await fsp.rm(from, { force: true });
  }
}
const remove = (file: string) => hyperAppRetry(() => fsp.rm(file, { force: true })).catch(() => {});

/**
 * The app's file library on disk (docs/HYPER_CAPABILITIES.md, files):
 * `<app.dir>/files/index.json` lists the files; their bytes are immutable `blobs/<uuid>` files whose names never
 * come from the app. A draft or preview is an overlay folder with the same layout that reads through to the saved
 * files; `commit` applies a draft. Deleted files stay restorable for `restoreMs`. One write at a time per app.
 */
export class HyperAppLibrary {
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly swept = new Set<string>();

  constructor(private readonly limits: Record<keyof typeof HYPER_APP_FILE_LIMITS, number> = HYPER_APP_FILE_LIMITS, private readonly now: () => number = Date.now) {}

  /** Runs `work` after every earlier write to this app's library. */
  private lock<T>(saved: string, work: () => Promise<T>): Promise<T> {
    const next = (this.queues.get(saved) ?? Promise.resolve()).then(work, work);
    const settled = next.catch(() => {});
    this.queues.set(saved, settled);
    void settled.then(() => { if (this.queues.get(saved) === settled) this.queues.delete(saved); });
    return next;
  }

  private readIndex = (saved: string) => readJson(path.join(saved, 'index.json'), indexSchema, emptyIndex);
  private readOverlay = (overlay: string) => readJson(path.join(overlay, 'overlay.json'), overlaySchema, emptyOverlay);
  private writeIndex = (saved: string, index: Index) => hyperAppWriteJson(path.join(saved, 'index.json'), index);
  private writeOverlay = (overlay: string, value: Overlay) => hyperAppWriteJson(path.join(overlay, 'overlay.json'), value);
  private blobPath = (place: HyperAppLibraryPlace, entry: Entry) => path.join(entry.base ? place.base! : entry.staged ? place.overlay! : place.saved, 'blobs', entry.blob);
  /** Where an entry's bytes are now: a Save app that failed may have moved a staged blob to the saved folder already. */
  private bytesAt(place: HyperAppLibraryPlace, entry: Entry) {
    const file = this.blobPath(place, entry);
    if (existsSync(file)) return file;
    const moved = path.join(place.saved, 'blobs', entry.blob);
    return (entry.staged || entry.base) && existsSync(moved) ? moved : undefined;
  }

  /**
   * Refuses a file (`id`, `size`; it replaces the file with that id, if any) that would not fit. A saved write is also
   * checked with the draft laid over it, as Save app will produce; a preview also has its own limit for the bytes it holds.
   * Answers whether the version it replaces (`retire`: its size, when this place holds it) may be kept for a while.
   */
  private async fit(place: HyperAppLibraryPlace, { index, overlay, files }: View, limits: HyperAppLibraryLimits, add: { id: string; size: number; staged: boolean; blob?: string; retire?: number }, draft?: string) {
    const full = (sizes: number[]) => sizes.length > this.limits.count || limits.others + sizes.reduce((total, size) => total + size, 0) > limits.quota;
    for (const sizes of await this.sizesAfter(place, files, add, draft)) if (full(sizes)) throw new HyperAppError('filesFull');
    const held = place.preview ? sum(Object.values(overlay!.files).filter((file): file is Entry => !!file?.staged && file.id !== add.id)) + (add.staged ? add.size : 0) : 0;
    if (held > this.limits.preview) throw new HyperAppError('filesFull');

    // Deleted and replaced files kept for Undo use the disk too: when they would take the place past its limit,
    // the oldest are let go first (only bytes this place holds itself count). Their number stays below the file
    // count, so the one this write may retire still fits, and empty files cannot pile up either.
    const trash = place.overlay ? overlay!.trash : index.trash;
    const own = (file: Trashed) => !place.overlay || !!file.staged;
    const live = limits.others + sum(files.filter(file => file.id !== add.id)) + add.size;
    const room = place.preview ? Math.min(limits.quota - live, this.limits.preview - held) : limits.quota - live;
    let kept = sum(trash.filter(own)), count = trash.filter(own).length;
    // The replaced version would be the oldest kept, so it is the first to go.
    const keepRetired = add.retire !== undefined && kept + add.retire <= room;
    if (keepRetired) kept += add.retire!;
    const over = () => kept > room || count >= this.limits.count;
    if (!over()) return keepRetired;
    const refs = place.overlay ? overlay : draft ? await this.readOverlay(draft).catch(() => null) : undefined;
    const used = new Set([...files, ...Object.values(refs?.files ?? {}), ...(refs && refs !== overlay ? refs.trash : [])].map(file => file?.blob).concat(add.blob));
    for (const file of [...trash].filter(own).sort((a, b) => a.deletedAt - b.deletedAt)) {
      if (!over()) break;
      trash.splice(trash.indexOf(file), 1);
      kept -= file.size; count--;
      // Without the draft's view (unreadable), keep the bytes: the sweep of a later run finds them.
      // A newer deletion of the same file may share them.
      if (refs !== null && !used.has(file.blob) && !trash.some(other => other.blob === file.blob)) await remove(this.blobPath(place, file));
    }
    return keepRetired;
  }

  /** File sizes after adding or replacing (`add.id`) a file: in this place and, for a saved write, with the draft laid over it. */
  private async sizesAfter(place: HyperAppLibraryPlace, files: readonly Entry[], add: { id: string; size: number }, draft?: string) {
    const after = [...files.filter(file => file.id !== add.id), add];
    const lists = [after.map(file => file.size)];
    if (!place.overlay && draft) {
      // A draft that cannot be read refuses the write rather than being counted as empty.
      const ahead = await this.readOverlay(draft);
      const merged = after.flatMap(file => !Object.hasOwn(ahead.files, file.id) ? [file.size] : ahead.files[file.id] ? [ahead.files[file.id]!.size] : []);
      for (const entry of Object.values(ahead.files)) if (entry && !after.some(file => file.id === entry.id)) merged.push(entry.size);
      lists.push(merged);
    }
    return lists;
  }

  /** The bytes a put would leave, as the quota counts them (the larger of the place and the draft over it). */
  async bytesAfter(place: HyperAppLibraryPlace, add: { id: string; size: number }, draft?: string) {
    const { files } = await this.view(place);
    return Math.max(...(await this.sizesAfter(place, files, add, draft)).map(sizes => sizes.reduce((total, size) => total + size, 0)));
  }

  /** The files a place shows: the saved ones, changed by its overlay. */
  private async view(place: HyperAppLibraryPlace) {
    const index = await this.readIndex(place.saved);
    const overlay = place.overlay ? await this.readOverlay(place.overlay) : undefined;
    // A changed file keeps its place; files the overlay added follow.
    const lay = (below: Entry[], over?: Overlay) => {
      if (!over) return below;
      const out = below.flatMap(file => !Object.hasOwn(over.files, file.id) ? [file] : over.files[file.id] ? [over.files[file.id]!] : []);
      for (const entry of Object.values(over.files)) if (entry && !below.some(file => file.id === entry.id)) out.push(entry);
      return out;
    };
    // A preview shows the draft under its own changes; the draft's bytes are read where they are.
    const base = place.base ? await this.readOverlay(place.base).catch(() => emptyOverlay()) : undefined;
    const marked = base && { ...base, files: Object.fromEntries(Object.entries(base.files).map(([id, entry]) => {
      if (!entry?.staged) return [id, entry];
      const { staged: _, ...rest } = entry;
      return [id, { ...rest, base: true as const }];
    })) };
    const lower = lay(index.files, marked);
    const files = lay(lower, overlay);
    files.sort((a, b) => a.createdAt - b.createdAt);
    return { index, overlay, files, lower };
  }

  /**
   * Removes what nothing refers to any more: deleted files past their restore time, and (once per process)
   * blobs left behind by an interrupted write. A draft's overlay may still use saved blobs, so it is read too.
   */
  private async tidy(place: HyperAppLibraryPlace, index: Index, overlay?: Overlay, draft?: string) {
    const cutoff = this.now() - this.limits.restoreMs;
    // Only a write to the saved files tidies them: a draft or preview never changes the saved index.
    const expired = place.overlay ? [] : index.trash.filter(file => file.deletedAt < cutoff);
    const sweep = !place.overlay && !this.swept.has(place.saved);
    if (expired.length) index.trash = index.trash.filter(file => file.deletedAt >= cutoff);
    if (expired.length || sweep) {
      // Blobs the draft still uses must stay.
      const draftOverlay = !draft ? undefined : draft === place.overlay ? overlay : await this.readOverlay(draft).catch(() => null);
      // Without knowing what the draft uses, remove nothing (the next write tries again).
      if (draftOverlay === null) return;
      // Staged ones too: a Save app that failed after moving them left them here for its retry.
      const refs = (other?: Overlay) => [...Object.values(other?.files ?? {}), ...(other?.trash ?? [])].filter((file): file is Entry => !!file);
      const keep = new Set([...index.files, ...index.trash, ...refs(draftOverlay)].map(file => file.blob));
      for (const file of expired) if (!keep.has(file.blob)) await remove(path.join(place.saved, 'blobs', file.blob));
      if (sweep) {
        this.swept.add(place.saved);
        for (const name of await fsp.readdir(path.join(place.saved, 'blobs')).catch(() => [] as string[])) if (!keep.has(name)) await remove(path.join(place.saved, 'blobs', name));
        for (const name of await fsp.readdir(place.saved).catch(() => [] as string[])) if (name.endsWith('.tmp')) await remove(path.join(place.saved, name));
      }
    }
    if (overlay && place.overlay) {
      const old = overlay.trash.filter(file => file.deletedAt < cutoff);
      if (old.length) {
        overlay.trash = overlay.trash.filter(file => file.deletedAt >= cutoff);
        const keep = new Set(Object.values(overlay.files).filter(Boolean).map(file => file!.blob));
        for (const file of old) if (file.staged && !keep.has(file.blob)) await remove(path.join(place.overlay, 'blobs', file.blob));
      }
    }
  }

  /** Writes what a change did to the place: the overlay, or the saved index. */
  private async save(place: HyperAppLibraryPlace, index: Index, overlay: Overlay | undefined) {
    if (place.overlay) await this.writeOverlay(place.overlay, overlay!);
    else await this.writeIndex(place.saved, index);
  }

  /** Changes one place under the app's lock, after tidying it. */
  private change<T>(place: HyperAppLibraryPlace, work: (view: Awaited<ReturnType<HyperAppLibrary['view']>>) => Promise<T>, draft?: string, signal?: AbortSignal): Promise<T> {
    return this.lock(place.saved, async () => {
      // A call cancelled while it waited (Save app, Cancel and Delete stop the app's calls first) changes nothing.
      signal?.throwIfAborted();
      const view = await this.view(place);
      await this.tidy(place, view.index, view.overlay, draft);
      return work(view);
    });
  }

  async list(place: HyperAppLibraryPlace): Promise<HyperAppFileInfo[]> {
    return (await this.view(place)).files.map(info);
  }

  /** Bytes the place's files use, and how many there are. */
  async stats(place: HyperAppLibraryPlace) {
    const { files } = await this.view(place);
    return { bytes: sum(files), count: files.length };
  }

  /** Bytes of the saved files (what the app keeps when nothing is being edited). */
  async savedBytes(saved: string) {
    return sum((await this.readIndex(saved)).files);
  }

  async get(place: HyperAppLibraryPlace, id: string): Promise<HyperAppBytes> {
    const entry = (await this.view(place)).files.find(file => file.id === id);
    if (!entry) throw new HyperAppError('notFound');
    const file = this.bytesAt(place, entry);
    if (!file) throw new HyperAppError('notFound');
    return new HyperAppBytes(file, entry.size, entry.type);
  }

  /** Adds a file, or replaces the bytes of `replaceId`. The staged upload is moved, never copied. */
  put(place: HyperAppLibraryPlace, input: { name?: string; data: HyperAppBytes; replaceId?: string }, limits: HyperAppLibraryLimits, draft?: string, signal?: AbortSignal): Promise<HyperAppFileInfo> {
    return this.change(place, async ({ index, overlay, files }) => {
      const old = input.replaceId ? files.find(file => file.id === input.replaceId) : undefined;
      if (input.replaceId && !old) throw new HyperAppError('notFound');
      if (input.data.size > this.limits.file) throw new HyperAppError('fileTooLarge');
      // The replaced version this place holds itself is kept for a while, like a deleted file, if it fits.
      const held = old && (place.overlay ? old.staged : true) ? old : undefined;
      const keep = await this.fit(place, { index, overlay, files }, limits, { id: old?.id ?? '', size: input.data.size, staged: true, ...(held ? { retire: held.size } : {}) }, draft);
      const name = hyperAppFreeName(files, input.name ?? old!.name, old?.id), now = this.now();
      const entry: Entry = {
        id: old?.id ?? randomUUID(), name, type: hyperAppFileType(name, input.data.type), size: input.data.size,
        createdAt: old?.createdAt ?? now, modifiedAt: now, blob: randomUUID(), ...(place.overlay ? { staged: true as const } : {}),
      };
      await move(input.data.path, this.blobPath(place, entry));
      try {
        // A replaced version is kept for a minute, so a read in progress can finish.
        const retired = held && keep ? { ...held, deletedAt: now - this.limits.restoreMs + 60_000 } : undefined;
        if (overlay) {
          overlay.files[entry.id] = entry;
          if (retired) overlay.trash.push(retired);
        } else {
          const at = index.files.findIndex(file => file.id === entry.id);
          if (at >= 0) { if (retired) index.trash.push(retired); index.files[at] = entry; } else index.files.push(entry);
        }
        await this.save(place, index, overlay);
      } catch (error) {
        await remove(this.blobPath(place, entry));
        throw error;
      }
      if (held && !keep) await this.dropUnused(place, index, overlay, held, draft);
      return info(entry);
    }, draft, signal);
  }

  /** Removes a replaced version's bytes unless something still refers to them (a draft that cannot be read keeps them). */
  private async dropUnused(place: HyperAppLibraryPlace, index: Index, overlay: Overlay | undefined, file: Entry, draft?: string) {
    const ahead = !overlay && draft ? await this.readOverlay(draft).catch(() => null) : undefined;
    if (ahead === null) return;
    const lists = [index.files, index.trash, ...[overlay, ahead].flatMap(other => other ? [Object.values(other.files), other.trash] : [])];
    if (lists.some(list => list.some(item => item?.blob === file.blob))) return;
    await remove(this.blobPath(place, file));
  }

  rename(place: HyperAppLibraryPlace, id: string, name: string, draft?: string, signal?: AbortSignal): Promise<HyperAppFileInfo> {
    return this.change(place, async ({ index, overlay, files }) => {
      const entry = files.find(file => file.id === id);
      if (!entry) throw new HyperAppError('notFound');
      const next: Entry = { ...entry, name: hyperAppFreeName(files, name, id), type: hyperAppFileType(name, entry.type), modifiedAt: this.now() };
      if (overlay) overlay.files[id] = next;
      else index.files[index.files.findIndex(file => file.id === id)] = next;
      await this.save(place, index, overlay);
      return info(next);
    }, draft, signal);
  }

  /** Deletes a file; `restore` brings it back for `restoreMs`. Deleting a file that is gone already succeeds. */
  delete(place: HyperAppLibraryPlace, id: string, draft?: string, signal?: AbortSignal): Promise<true> {
    return this.change(place, async ({ index, overlay, files, lower }) => {
      const entry = files.find(file => file.id === id);
      if (!entry) return true as const;
      const trashed: Trashed = { ...entry, deletedAt: this.now() };
      if (overlay) {
        if (lower.some(file => file.id === id)) overlay.files[id] = null; else delete overlay.files[id];
        overlay.trash.push(trashed);
      } else {
        index.files = index.files.filter(file => file.id !== id);
        index.trash.push(trashed);
      }
      await this.save(place, index, overlay);
      return true as const;
    }, draft, signal);
  }

  restore(place: HyperAppLibraryPlace, id: string, limits: HyperAppLibraryLimits, draft?: string, signal?: AbortSignal): Promise<HyperAppFileInfo> {
    return this.change(place, async ({ index, overlay, files, lower }) => {
      const live = files.find(file => file.id === id);
      if (live) return info(live);
      const trash = overlay ? overlay.trash : index.trash;
      const at = trash.findLastIndex(file => file.id === id);
      if (at < 0) throw new HyperAppError('notFound');
      // Undo counts like adding the file again (and never lets go of the file it brings back).
      const [{ deletedAt: _, ...entry }] = trash.splice(at, 1);
      try { await this.fit(place, { index, overlay, files }, limits, { id, size: entry.size, staged: !!entry.staged, blob: entry.blob }, draft); } catch (error) {
        trash.splice(at, 0, { ...entry, deletedAt: _ });
        throw error;
      }
      if (!this.bytesAt(place, entry)) throw new HyperAppError('notFound');
      const back: Entry = { ...entry, name: hyperAppFreeName(files, entry.name, id) };
      if (overlay) {
        const saved = lower.find(file => file.id === id);
        // Restoring a saved file the draft deleted just drops the deletion.
        if (saved && saved.blob === back.blob && saved.name === back.name && !back.staged) delete overlay.files[id]; else overlay.files[id] = back;
      } else index.files.push(back);
      await this.save(place, index, overlay);
      return info(back);
    }, draft, signal);
  }

  /** Whether a draft overlay holds changes. */
  async dirty(overlay: string) {
    return Object.keys((await this.readOverlay(overlay).catch(() => emptyOverlay())).files).length > 0;
  }

  /**
   * Save app: applies the draft's changes to the saved files, then empties the draft. Safe to retry: a staged
   * blob already moved is found in the saved folder. Where the saved files changed meanwhile, the draft wins.
   */
  commit(saved: string, overlayDir: string, quota = Number.POSITIVE_INFINITY): Promise<void> {
    return this.lock(saved, async () => {
      const overlay = await this.readOverlay(overlayDir);
      if (!Object.keys(overlay.files).length) return;
      const index = await this.readIndex(saved), now = this.now();
      const retire = (entry: Entry) => index.trash.push({ ...entry, deletedAt: now });
      for (const [id, change] of Object.entries(overlay.files)) {
        const at = index.files.findIndex(file => file.id === id);
        if (!change) { if (at >= 0) { retire(index.files[at]); index.files.splice(at, 1); } continue; }
        const target = path.join(saved, 'blobs', change.blob);
        if (change.staged) {
          const source = path.join(overlayDir, 'blobs', change.blob);
          if (existsSync(source)) await move(source, target);
        }
        if (!existsSync(target)) continue;
        const { staged: _, ...entry } = change;
        entry.name = hyperAppFreeName(index.files, entry.name, id);
        if (at < 0) index.files.push(entry);
        else { if (index.files[at].blob !== entry.blob) retire(index.files[at]); index.files[at] = entry; }
      }
      // Versions kept for Undo expire, and stay within the quota and the file count (oldest go first), as on any saved write.
      const cutoff = now - this.limits.restoreMs;
      const dropped = index.trash.filter(file => file.deletedAt < cutoff);
      index.trash = index.trash.filter(file => file.deletedAt >= cutoff).sort((a, b) => a.deletedAt - b.deletedAt);
      while (index.trash.length && (sum(index.files) + sum(index.trash) > quota || index.trash.length > this.limits.count)) dropped.push(index.trash.shift()!);
      await this.writeIndex(saved, index);
      const used = new Set([...index.files, ...index.trash].map(file => file.blob));
      for (const file of dropped) if (!used.has(file.blob)) await remove(path.join(saved, 'blobs', file.blob));
      // The saved files are final now; the core removes the draft folder next, so a failure here changes nothing.
      await this.writeOverlay(overlayDir, emptyOverlay()).catch(() => {});
    });
  }

  /** Cancel: drops the draft's changes once no write is running (the core then removes the draft folder). */
  discard(saved: string, overlayDir: string): Promise<void> {
    return this.lock(saved, () => hyperAppRetry(() => fsp.rm(overlayDir, { recursive: true, force: true })));
  }

  /** Delete: waits for a write still running, so nothing lands in the folder the core moves away. */
  settle(saved: string): Promise<void> {
    return this.lock(saved, async () => {});
  }

  /** The saved files for the access panel, newest first. */
  async saved(saved: string): Promise<(HyperAppFileInfo & { path: string })[]> {
    const { files } = await this.readIndex(saved);
    return files.map(file => ({ ...info(file), path: path.join(saved, 'blobs', file.blob) })).sort((a, b) => b.modifiedAt - a.modifiedAt);
  }

  /** Deletes every saved file at once (the access panel). Not restorable. */
  clear(saved: string, draft?: string): Promise<void> {
    return this.lock(saved, async () => {
      const index = await this.readIndex(saved);
      if (!index.files.length && !index.trash.length) return;
      // Bytes an open draft still uses stay until it is saved or cancelled (the sweep removes them later).
      const ahead = draft ? await this.readOverlay(draft).catch(() => null) : undefined;
      await this.writeIndex(saved, emptyIndex());
      if (ahead === null) return;
      const keep = new Set([...Object.values(ahead?.files ?? {}), ...(ahead?.trash ?? [])].map(file => file?.blob));
      for (const file of [...index.files, ...index.trash]) if (!keep.has(file.blob)) await remove(path.join(saved, 'blobs', file.blob));
    });
  }
}
