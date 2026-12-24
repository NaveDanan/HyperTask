import * as React from 'react';
import { useAttachments } from '../HyperTheatreData';
import { hyperReadBlob, hyperToBlob } from '../HyperTheatreFiles';
import { cn } from '../HyperTheatreFormat';
import { hyperToast } from '../HyperTheatreOverlayStore';
import { hyperHebrew } from '../HyperTheatreState';
import { hyperErrorCode, hyperInvoke, hyperInvokeToast, hyperOn, hyperQuietCode } from './HyperAppInvoke';
import './HyperAppSdkFiles.css';

/**
 * SDK of the files capability (docs/HYPER_CAPABILITIES.md): the app's file library (`useFiles`, `FileDrop`) and
 * `saveFile`. The library lives in main; the frame only ever holds ids, plain data and Blobs.
 */

/** A file the app keeps, or one attached in the chat (`attached`, read-only). */
export interface HyperFile { id: string; name: string; type: string; size: number; modifiedAt?: number; attached?: boolean }
const isHyperFile = (value: unknown): value is HyperFile =>
  !!value && typeof value === 'object' && !(value instanceof Blob) && typeof (value as { id?: unknown }).id === 'string' && typeof (value as { name?: unknown }).name === 'string';

const STRINGS = {
  en: {
    saved: 'Saved', unavailable: 'Saving files is not available here yet.', failed: 'Could not save the file.',
    unsupportedType: 'This kind of file cannot be saved. Use a name ending in .pdf, .xlsx, .csv, .png or another common type.',
    notHere: 'Choose another folder: this one belongs to HyperTask.', fileTooLarge: 'This file is too large to save.',
    needsClick: 'Click the save button again to choose where to save.', busy: 'A save window is already open.',
    libraryUnavailable: 'Keeping files is not available here yet.', libraryFailed: 'Could not store the file. Try again.',
    tooBig: 'This file is larger than 1 GB.', filesFull: 'This app has no room for more files. Delete some, or allow more storage under Access.',
    notFound: 'This file is no longer here.', attachedReadOnly: 'Files added in the chat can only be read here.',
    removed: 'Deleted', wrongType: 'This app does not take this kind of file:', dropLabel: 'Add files', dropHint: 'Drop files here or click to choose',
    dropBusy: 'Adding…',
  },
  he: {
    saved: 'נשמר:', unavailable: 'שמירת קבצים עדיין לא זמינה כאן.', failed: 'לא ניתן לשמור את הקובץ.',
    unsupportedType: 'אי אפשר לשמור קובץ מהסוג הזה. אפשר להשתמש בשם שמסתיים ב-.pdf, .xlsx, .csv, .png או בסוג נפוץ אחר.',
    notHere: 'צריך לבחור תיקייה אחרת: התיקייה הזו שייכת ל-HyperTask.', fileTooLarge: 'הקובץ גדול מדי לשמירה.',
    needsClick: 'צריך ללחוץ שוב על כפתור השמירה כדי לבחור איפה לשמור.', busy: 'חלון שמירה כבר פתוח.',
    libraryUnavailable: 'שמירת קבצים באפליקציה עדיין לא זמינה כאן.', libraryFailed: 'לא ניתן לשמור את הקובץ. כדאי לנסות שוב.',
    tooBig: 'הקובץ גדול מ-1 GB.', filesFull: 'אין באפליקציה מקום לקבצים נוספים. אפשר למחוק קבצים או לאשר נפח נוסף בהרשאות.',
    notFound: 'הקובץ כבר לא כאן.', attachedReadOnly: 'קבצים שצורפו בצ׳אט אפשר רק לקרוא כאן.',
    removed: 'נמחק:', wrongType: 'האפליקציה לא מקבלת קבצים מהסוג הזה:', dropLabel: 'הוספת קבצים', dropHint: 'אפשר לגרור קבצים לכאן או ללחוץ כדי לבחור',
    dropBusy: 'מוסיפים…',
  },
} as const;
type Key = keyof typeof STRINGS.en;
const text = (key: Key) => STRINGS[hyperHebrew() ? 'he' : 'en'][key];
/** A safe file name of at most 120 characters; a long one is shortened before its extension. */
const cleanName = (name: unknown) => {
  const clean = String(name ?? '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '-').replace(/^[\s.]+|[\s.]+$/g, '');
  if (clean.length <= 120) return clean || 'file';
  const extension = /\.[^.\s]{1,16}$/.exec(clean)?.[0] ?? '';
  return clean.slice(0, 120 - extension.length).replace(/[\s.]+$/, '') + extension;
};
const failure = (code: string) => Object.assign(new Error(code), { code });

/* ---------------------------------------------------------------- Library state shared by every useFiles */

interface Library { files: HyperFile[]; ready: boolean }
let library: Library = { files: [], ready: false };
const listeners = new Set<() => void>();
let started = false, loading: Promise<void> | undefined, again = false;
const publish = (files: HyperFile[], ready = true) => { library = { files, ready }; for (const listener of listeners) listener(); };
const asFile = (value: unknown): HyperFile | undefined => isHyperFile(value)
  ? { id: value.id, name: value.name, type: String(value.type ?? ''), size: Number(value.size) || 0, modifiedAt: Number(value.modifiedAt) || 0, attached: false }
  : undefined;
const upsert = (file: HyperFile) => publish(library.files.some(item => item.id === file.id) ? library.files.map(item => item.id === file.id ? file : item) : [...library.files, file]);

/** Lists the library again (after a change in another window, or when the person comes back to the app). */
function refresh(): Promise<void> {
  if (loading) { again = true; return loading; }
  loading = (async () => {
    try {
      const value = await hyperInvoke<unknown[]>('library.list', {});
      publish((Array.isArray(value) ? value : []).map(asFile).filter((file): file is HyperFile => !!file));
    } catch {
      // Not served here (or the app is closing): an empty, ready library.
      if (!library.ready) publish([]);
    } finally {
      loading = undefined;
      if (again) { again = false; void refresh(); }
    }
  })();
  return loading;
}
function start() {
  if (started) return;
  started = true;
  void refresh();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = () => { clearTimeout(timer); timer = setTimeout(() => void refresh(), 80); };
  hyperOn('files.changed', soon);
  // The access panel can delete files while the app is open: look again when the person comes back.
  addEventListener('focus', soon);
}

/** Shows the message for a failed library call and returns the Error to reject with. */
function failed(error: unknown, fallback: Key = 'libraryFailed'): Error {
  const code = hyperErrorCode(error);
  if (hyperQuietCode(code)) return failure(code);
  const own: Partial<Record<string, Key>> = {
    tooLarge: 'tooBig', fileTooLarge: 'tooBig', filesFull: 'filesFull', denied: 'filesFull', notFound: 'notFound',
    attachedReadOnly: 'attachedReadOnly', unavailable: 'libraryUnavailable',
  };
  if (own[code]) hyperToast(text(own[code]!), { tone: code === 'notFound' || code === 'attachedReadOnly' ? undefined : 'danger' });
  else if (!hyperInvokeToast(error)) hyperToast(text(fallback), { tone: 'danger' });
  return error instanceof Error && 'code' in error ? error : failure(code);
}
/** Waits for the first list of the library, so a kept file is never taken for a chat attachment while it loads. */
async function loaded() {
  start();
  if (!library.ready) await refresh();
}
const readOnly = async (id: string) => { await loaded(); return library.files.some(file => file.id === id) ? undefined : failure('attachedReadOnly'); };
/** A kept file or a chat attachment named by its id, where a file was expected (a record keeps only `fileId`). */
async function known(value: unknown): Promise<HyperFile | undefined> {
  if (typeof value !== 'string' || !value || value.length > 200 || /^(data|blob):/.test(value)) return undefined;
  await loaded();
  const kept = library.files.find(file => file.id === value);
  if (kept) return kept;
  const list = (window as unknown as { hyper?: { files?: { list?: () => Promise<unknown> } } }).hyper?.files?.list;
  const attached = await Promise.resolve(list?.()).catch(() => undefined);
  const found = Array.isArray(attached) ? attached.find(item => isHyperFile(item) && item.id === value) : undefined;
  return found ? { id: found.id, name: found.name, type: String(found.type ?? ''), size: Number(found.size) || 0, attached: true } : undefined;
}

const DEFAULT_NAMES: Record<string, string> = { 'image/png': 'image.png', 'image/jpeg': 'image.jpg', 'image/webp': 'image.webp', 'text/plain': 'notes.txt', 'text/csv': 'table.csv', 'application/json': 'data.json', 'application/pdf': 'document.pdf' };
const nameFor = (data: unknown, blob: Blob) => typeof File !== 'undefined' && data instanceof File && data.name ? data.name
  : isHyperFile(data) ? data.name : DEFAULT_NAMES[blob.type] ?? 'file';

async function addFile(data: unknown, name?: string): Promise<HyperFile> {
  try {
    const blob = await hyperFileBlob(data, name ? cleanName(name) : '');
    const value = await hyperInvoke('library.put', { name: cleanName(name ?? nameFor(data, blob)), data: blob });
    const file = asFile(value);
    if (!file) throw failure('failed');
    upsert(file);
    return file;
  } catch (error) { throw failed(error); }
}
/** Swaps the bytes of a kept file. Without data it opens the chooser (undefined when cancelled) and takes the chosen name. */
async function replaceFile(id: string, data?: unknown, name?: string): Promise<HyperFile | undefined> {
  const refused = await readOnly(id);
  if (refused) throw failed(refused);
  // `replace(id)` or `replace(id, {accept})`: the person chooses the new version.
  const options = data && typeof data === 'object' && !isHyperFile(data) && Object.getPrototypeOf(data) === Object.prototype ? data as { accept?: string } : undefined;
  if (data === undefined || options) {
    const accept = options?.accept === undefined ? undefined : String(options.accept);
    const [chosen] = await chooseFiles({ accept, multiple: false });
    if (!chosen) return undefined;
    if (!hyperAccepts(chosen, accept)) { hyperToast(`${text('wrongType')} ${chosen.name}`); return undefined; }
    data = chosen;
    name ??= chosen.name;
  }
  try {
    const old = library.files.find(file => file.id === id);
    // The new name, when given, picks how a canvas is encoded.
    const blob = await hyperFileBlob(data, name ? cleanName(name) : old?.name ?? '');
    const value = await hyperInvoke('library.put', { replaceId: id, data: blob, ...(name ? { name: cleanName(name) } : {}) });
    const file = asFile(value);
    if (!file) throw failure('failed');
    upsert(file);
    return file;
  } catch (error) { throw failed(error); }
}
async function renameFile(id: string, name: string): Promise<HyperFile> {
  const refused = await readOnly(id);
  if (refused) throw failed(refused);
  try {
    const file = asFile(await hyperInvoke('library.rename', { id, name: cleanName(name) }));
    if (!file) throw failure('failed');
    upsert(file);
    return file;
  } catch (error) { throw failed(error); }
}
async function restoreFile(id: string) {
  try { const file = asFile(await hyperInvoke('library.restore', { id })); if (file) upsert(file); } catch (error) { failed(error); }
}
async function removeFile(id: string): Promise<void> {
  const refused = await readOnly(id);
  if (refused) throw failed(refused);
  const gone = library.files.find(file => file.id === id)!;
  try { await hyperInvoke('library.delete', { id }); } catch (error) { throw failed(error); }
  publish(library.files.filter(file => file.id !== id));
  hyperToast(`${text('removed')} ${gone.name}`, { undo: () => void restoreFile(id) });
}
async function fileBlob(id: string): Promise<Blob> {
  await loaded();
  if (!library.files.some(file => file.id === id)) return hyperReadBlob(id);
  const value = await hyperInvoke<{ data?: unknown }>('library.get', { id }).catch(error => { throw failed(error); });
  if (!(value?.data instanceof Blob)) throw failed(failure('notFound'));
  return value.data;
}

/** Whether a file matches an `accept` list such as ".pdf,image/*,text/csv". */
export function hyperAccepts(file: { name: string; type: string }, accept?: string) {
  const rules = String(accept ?? '').split(',').map(rule => rule.trim().toLowerCase()).filter(Boolean);
  if (!rules.length) return true;
  const name = file.name.toLowerCase(), type = (file.type || '').toLowerCase();
  return rules.some(rule => rule.startsWith('.') ? name.endsWith(rule) : rule.endsWith('/*') ? type.startsWith(rule.slice(0, -1)) : type === rule);
}

/** Stores the files that match `accept`, one by one; says which were refused. Resolves the stored ones. */
async function addAll(list: File[], accept?: string): Promise<HyperFile[]> {
  const stored: HyperFile[] = [];
  for (const file of list) {
    if (!hyperAccepts(file, accept)) { hyperToast(`${text('wrongType')} ${file.name}`); continue; }
    try { stored.push(await addFile(file, file.name)); } catch (error) {
      // The storage is full or the host is gone: the rest would fail the same way.
      if (['filesFull', 'denied', 'dismissed', 'unavailable', 'cancelled', 'diskFull'].includes(hyperErrorCode(error))) break;
    }
  }
  return stored;
}

/** The system file chooser. Resolves the chosen files ([] when cancelled) without storing them. */
function chooseFiles(options: { accept?: string; multiple?: boolean } = {}): Promise<File[]> {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    if (options.accept) input.accept = String(options.accept);
    input.multiple = options.multiple !== false;
    input.hidden = true;
    let done = false;
    const finish = (files: File[]) => {
      if (done) return;
      done = true; input.remove();
      resolve(files);
    };
    input.addEventListener('change', () => finish([...input.files ?? []]));
    input.addEventListener('cancel', () => finish([]));
    document.body.append(input);
    input.click();
  });
}
/** The system file chooser, from inside the app. Call it directly in a click. Resolves the files it stored. */
const pickFiles = async (options: { accept?: string; multiple?: boolean } = {}) => addAll(await chooseFiles(options), options.accept);

/* ---------------------------------------------------------------- Object URLs (at most four loads at once) */

const urls = new Map<string, string | null>();
const waiting: (() => Promise<void>)[] = [];
let active = 0;
const pump = () => {
  while (active < 4 && waiting.length) {
    const job = waiting.shift()!;
    active++;
    void job().finally(() => { active--; pump(); });
  }
};
/** A smaller copy of an image so its longest side is `max` pixels. Other types come back unchanged. */
async function shrink(blob: Blob, max: number): Promise<Blob> {
  if (!/^image\/(png|jpeg|webp|gif|avif|bmp)$/.test(blob.type) || typeof createImageBitmap !== 'function') return blob;
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    if (scale >= 1) return blob;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>(resolve => canvas.toBlob(result => resolve(result ?? blob), blob.type === 'image/jpeg' ? 'image/jpeg' : 'image/webp', 0.9));
  } finally { bitmap.close(); }
}
/** Frees URLs of files that are gone or changed. */
function sweepUrls() {
  const live = new Set(library.files.map(file => `${file.id}:${file.modifiedAt}`));
  for (const [key, url] of urls) {
    if (live.has(key.slice(0, key.lastIndexOf(':')))) continue;
    if (url) URL.revokeObjectURL(url);
    urls.delete(key);
  }
}
listeners.add(sweepUrls);
function fileUrl(id: string, maxSize?: number): string | undefined {
  const file = library.files.find(item => item.id === id);
  if (!file) return undefined;
  const size = typeof maxSize === 'number' && Number.isFinite(maxSize) ? Math.max(32, Math.min(4096, Math.round(maxSize))) : 0;
  const key = `${id}:${file.modifiedAt}:${size}`;
  if (urls.has(key)) return urls.get(key) ?? undefined;
  urls.set(key, null);
  waiting.push(async () => {
    try {
      const value = await hyperInvoke<{ data?: unknown }>('library.get', { id });
      if (!(value?.data instanceof Blob) || !urls.has(key)) return;
      const blob = size ? await shrink(value.data, size) : value.data;
      if (!urls.has(key)) return;
      urls.set(key, URL.createObjectURL(blob));
      publish(library.files, library.ready);
    } catch {
      // Not readable now (busy, for one): renders ask again after a while.
      setTimeout(() => { if (urls.get(key) === null) { urls.delete(key); publish(library.files, library.ready); } }, 5000);
    }
  });
  pump();
  return undefined;
}

/* ---------------------------------------------------------------- Hooks and components */

const subscribe = (listener: () => void) => { start(); listeners.add(listener); return () => { listeners.delete(listener); }; };
const snapshot = () => library;

/** The app's files on this computer, with the files attached in the chat (read-only) after them. */
export function useFiles() {
  const state = React.useSyncExternalStore(subscribe, snapshot, snapshot);
  const attachments = useAttachments();
  const files = React.useMemo(() => [
    ...state.files,
    ...attachments.files.map(file => ({ id: file.id, name: file.name, type: file.type, size: file.size, modifiedAt: 0, attached: true })),
  ], [state.files, attachments.files]);
  const attachedUrl = attachments.url;
  // Ready once both lists are in, so an app that reads its files when `ready` turns true sees the attached ones too.
  const ready = state.ready && attachments.ready;
  return React.useMemo(() => ({
    files, ready,
    add: (data: unknown, name?: string) => addFile(data, name),
    replace: (id: string, data?: unknown, name?: string) => replaceFile(String(id), data, name),
    rename: (id: string, name: string) => renameFile(String(id), name),
    remove: (id: string) => removeFile(String(id)),
    pick: (options?: { accept?: string; multiple?: boolean }) => pickFiles(options),
    blob: (id: string) => fileBlob(String(id)),
    url: (id: string, maxSize?: number) => library.files.some(file => file.id === String(id)) ? fileUrl(String(id), maxSize) : attachedUrl(String(id), maxSize),
  }), [files, ready, attachedUrl]);
}

type Div = Omit<React.HTMLAttributes<HTMLDivElement>, 'children' | 'onDrop'>;
/** A drop zone that also opens the file chooser. Stores what it receives; `onFiles` gets the stored files. */
export function FileDrop({ accept, multiple = true, label, hint, onFiles, children, disabled, className, ...rest }: Div & {
  accept?: string; multiple?: boolean; label?: React.ReactNode; hint?: React.ReactNode; onFiles?: (files: HyperFile[]) => void;
  children?: React.ReactNode; disabled?: boolean;
}) {
  const [over, setOver] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  React.useSyncExternalStore(subscribe, snapshot, snapshot);
  const take = async (stored: Promise<HyperFile[]>) => {
    setBusy(true);
    try { const files = await stored; if (files.length) onFiles?.(files); } finally { setBusy(false); }
  };
  const choose = () => { if (!busy && !disabled) void take(pickFiles({ accept, multiple })); };
  const drag = (event: React.DragEvent) => {
    if (disabled || !event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setOver(true);
  };
  return <div role="button" tabIndex={disabled ? -1 : 0} aria-disabled={disabled || undefined} aria-busy={busy || undefined}
    className={cn('hy-filedrop', className)} data-hyper-kind="FileDrop" data-over={over || undefined} data-busy={busy || undefined} {...rest}
    onClick={event => { rest.onClick?.(event); if (!event.defaultPrevented) choose(); }}
    onKeyDown={event => { rest.onKeyDown?.(event); if (!event.defaultPrevented && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); choose(); } }}
    onDragEnter={drag} onDragOver={drag}
    onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); }}
    onDrop={event => {
      if (disabled) return;
      event.preventDefault();
      setOver(false);
      const files = [...event.dataTransfer?.files ?? []];
      if (files.length && !busy) void take(addAll(multiple ? files : files.slice(0, 1), accept));
    }}>
    {children ?? <>
      {/* Lucide "upload" (ISC; see src/shared/HyperTheatre/NOTICE.md). */}
      <svg className="hy-filedrop__icon" aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3v12" /><path d="m17 8-5-5-5 5" /><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      </svg>
      <span className="hy-filedrop__label" dir="auto">{busy ? text('dropBusy') : label ?? text('dropLabel')}</span>
      <span className="hy-filedrop__hint" dir="auto">{hint ?? text('dropHint')}</span>
    </>}
  </div>;
}

/* ---------------------------------------------------------------- Save to the computer */

/**
 * The bytes of any file-like value as a Blob: a Blob or File, a `HyperFile` (one the app keeps, or a chat
 * attachment), a canvas, a Uint8Array, a data: or blob: URL, or text. Other capabilities use it to accept
 * the same sources as `saveFile`.
 */
export async function hyperFileBlob(source: unknown, name = ''): Promise<Blob> {
  source = await known(source) ?? source;
  if (isHyperFile(source)) {
    if (source.attached !== false) await loaded();
    if (source.attached === false || library.files.some(file => file.id === (source as HyperFile).id)) {
      const result = await hyperInvoke<{ data?: unknown }>('library.get', { id: source.id });
      if (!(result?.data instanceof Blob)) throw failure('notFound');
      return result.data;
    }
    return hyperReadBlob(source.id);
  }
  return hyperToBlob(source, name);
}

/** Opens the system Save dialog. Resolves false when the person cancels or saving is not possible (after a message). */
export async function hyperSaveFile(name: unknown, data: unknown): Promise<boolean> {
  const fileName = cleanName(name);
  try {
    // A file the app keeps goes straight from its library to the chosen place.
    const source = await known(data) ?? data;
    if (isHyperFile(source) && source.attached !== false) await loaded();
    const kept = isHyperFile(source) && (source.attached === false || library.files.some(file => file.id === source.id)) ? source : undefined;
    const args = kept ? { name: fileName, id: kept.id } : { name: fileName, data: await hyperFileBlob(source, fileName) };
    const result = await hyperInvoke<{ saved?: unknown; name?: unknown } | null>('files.save', args);
    if (!result?.saved) return false;
    hyperToast(`${text('saved')} ${typeof result.name === 'string' && result.name ? result.name : fileName}`);
    return true;
  } catch (error) {
    const code = hyperErrorCode(error);
    if (hyperQuietCode(code)) return false;
    if (code === 'tooLarge') hyperToast(text('fileTooLarge'), { tone: 'danger' });
    else if (code === 'notFound') hyperToast(text('notFound'));
    else if (['unavailable', 'failed', 'unsupportedType', 'notHere', 'fileTooLarge', 'needsClick', 'busy'].includes(code)) hyperToast(text(code as Key), { tone: code === 'failed' ? 'danger' : undefined });
    else if (!hyperInvokeToast(error)) hyperToast(text('failed'), { tone: 'danger' });
    return false;
  }
}

export const sdk: Record<string, unknown> = {
  saveFile: (name: string, data: unknown) => hyperSaveFile(name, data),
  useFiles,
  FileDrop,
};
