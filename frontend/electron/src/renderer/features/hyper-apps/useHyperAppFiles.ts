import { useEffect, useState } from 'react';
import { hyperBotIsTextFile, HyperBotFileName, HYPER_BOT_FILE_BYTES } from '@shared/HyperBotFiles';
import type { HyperBotUpload } from '@shared/HyperBotFiles';
import { HYPER_APP_ATTACH_EXTENSIONS, hyperAppAttachmentType } from '@shared/HyperAppFileTypes';

const accepted = HYPER_APP_ATTACH_EXTENSIONS;
export const hyperAppAccept = accepted.map(extension => '.' + extension).join(',');
export interface HyperLocalFile { id: string; name: string; blob: Blob }
interface HyperFileCollection { version: string; files: HyperLocalFile[] }
const empty: HyperFileCollection = { version: '', files: [] };

/** Retrying generation keeps its already attached byte snapshots. A changed file
 * with the same name still conflicts, as it does in the ordinary file picker. */
export async function hyperAppUploadAdditions(existing: HyperLocalFile[], uploads: HyperBotUpload[]) {
  const additions: File[] = [];
  for (const upload of uploads) {
    const saved = existing.find(file => file.name.toLowerCase() === upload.name.toLowerCase());
    if (saved) {
      const bytes = new Uint8Array(await saved.blob.arrayBuffer());
      if (bytes.length !== upload.data.length || bytes.some((value, index) => value !== upload.data[index])) throw new Error('duplicateFile');
    } else additions.push(new File([new Uint8Array(upload.data)], upload.name));
  }
  return additions;
}

export async function hyperAttachFiles(existing: HyperLocalFile[], incoming: File[]) {
  if (incoming.length + existing.length > 40 ||
    incoming.reduce((sum, file) => sum + file.size, 0) + existing.reduce((sum, item) => sum + item.blob.size, 0) > 64 * 1024 ** 2) {
    throw new Error('filesFull');
  }
  const names = new Set(existing.map(f => f.name.toLowerCase()));
  const additions: HyperLocalFile[] = [];
  for (const file of incoming) {
    const name = HyperBotFileName.safeParse(file.name).data;
    const extension = name?.split('.').pop()?.toLowerCase();
    if (!name || !name.includes('.') || !extension || (!accepted.includes(extension) && !hyperBotIsTextFile(name)) || !file.size || file.size > HYPER_BOT_FILE_BYTES) {
      throw new Error('unsupportedFile');
    }
    if (names.has(name.toLowerCase())) throw new Error('duplicateFile');
    names.add(name.toLowerCase());
    // Snapshot the bytes, not a handle to the owner's original file. Never render HTML or SVG.
    const blob = new Blob([await file.arrayBuffer()], { type: hyperAppAttachmentType(name) });
    additions.push({ name, blob, id: crypto.randomUUID() });
  }
  return [...existing, ...additions];
}

// Store blobs outside the JSON shelf. The scope includes auth type, account, workspace and app UUID.
// Compare within a single transaction so an older window cannot silently replace newer attachments.
type ShelfChange = { commit: () => boolean; rollback: () => void };
function library(scope: string, write?: { expected: string; files: HyperLocalFile[]; shelf?: ShelfChange }) {
  return new Promise<HyperFileCollection>((resolve, reject) => {
    const request = indexedDB.open('hypertask.apps.files', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('apps');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction('apps', write ? 'readwrite' : 'readonly');
      db.close();
      const store = transaction.objectStore('apps');
      const read = store.get(scope);
      let result = empty;
      transaction.oncomplete = () => resolve(result);
      let committed = false, conflict = false, shelfFailed = false;
      transaction.onabort = () => {
        if (committed) write?.shelf?.rollback();
        reject(transaction.error ?? new Error(conflict ? 'fileConflict' : shelfFailed ? 'shelfFailed' : 'storageFailed'));
      };
      read.onsuccess = () => {
        result = read.result ?? empty;
        if (!write) return;
        if (result.version !== write.expected) { conflict = true; return transaction.abort(); }
        result = write.files.length ? { version: crypto.randomUUID(), files: write.files } : empty;
        const mutation = write.files.length ? store.put(result, scope) : store.delete(scope);
        // Only touch the shelf after the blob write succeeds, while we can still abort it.
        mutation.onsuccess = () => {
          if (!write.shelf) return;
          committed = write.shelf.commit();
          if (!committed) { shelfFailed = true; transaction.abort(); }
        };
      };
    };
  });
}

export function useHyperAppFiles(scope: string, editing: boolean, savedApp: boolean) {
  const [saved, setSaved] = useState(empty);
  const [files, setFiles] = useState(empty.files);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(savedApp && typeof indexedDB !== 'undefined');
  useEffect(() => {
    if (!loading) return;
    let live = true;
    void library(scope).then(collection => {
      // Snapshots saved before attachments were typed by name get today's type, as rehearsal gives them.
      const typed = { ...collection, files: collection.files.map(file => {
        const type = hyperAppAttachmentType(file.name);
        return file.blob.type === type ? file : { ...file, blob: file.blob.slice(0, file.blob.size, type) };
      }) };
      if (live) { setSaved(typed); setFiles(typed.files); }
    }).catch(() => { if (live) setFailed(true); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [scope, loading]);

  async function update(next: () => Promise<HyperLocalFile[]>, shelf?: ShelfChange) {
    setError('');
    setWorking(true);
    try {
      const values = await next();
      if (shelf || !editing) {
        const committed = await library(scope, { expected: saved.version, files: values, shelf });
        setSaved(committed);
        setFiles(committed.files);
      } else setFiles(values);
      return true;
    } catch (reason) {
      const key = reason instanceof Error ? reason.message : '';
      if (key !== 'shelfFailed') setError(['unsupportedFile', 'duplicateFile', 'filesFull', 'fileConflict'].includes(key) ? key : 'storageFailed');
      return false;
    } finally { setWorking(false); }
  }
  return {
    files, working, loading, failed, error, dirty: saved.files !== files,
    add: (input: File[]) => update(() => hyperAttachFiles(files, input)),
    stageUploads: async (uploads: HyperBotUpload[]) => {
      const incoming = await hyperAppUploadAdditions(files, uploads);
      let staged = files;
      if (incoming.length && !await update(async () => { staged = await hyperAttachFiles(files, incoming); return staged; })) throw new Error('storageFailed');
      return uploads.map(upload => {
        const file = staged.find(file => file.name.toLowerCase() === upload.name.toLowerCase())!;
        return { id: file.id, name: file.name, type: file.blob.type, size: file.blob.size };
      });
    },
    remove: (id: string) => update(async () => files.filter(f => f.id !== id)),
    reset: () => { setFiles(saved.files); setError(''); },
    save: async (shelf: ShelfChange) => files === saved.files ? shelf.commit() : update(async () => files, shelf),
    clear: async (shelf: ShelfChange) => typeof indexedDB === 'undefined' && !files.length
      ? shelf.commit() : update(async () => [], shelf),
  };
}
