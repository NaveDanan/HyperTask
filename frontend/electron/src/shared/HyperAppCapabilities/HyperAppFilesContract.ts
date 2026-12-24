import { z } from 'zod';
import { HyperBotFileName } from '../HyperBotFiles';
import { HYPER_APP_BLOB_BYTES, hyperAppBytes, hyperAppContract } from './HyperAppCapability';

/** File types an app may save to the computer. Checked again on the path the person chose. */
export const HYPER_APP_SAVE_TYPES = ['pdf', 'xlsx', 'docx', 'pptx', 'csv', 'tsv', 'txt', 'md', 'json', 'xml', 'ics', 'vcf', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'mp3', 'wav', 'mp4', 'webm', 'zip'] as const;
/** How recent the person's last click in the app must be for `files.save`. */
export const HYPER_APP_SAVE_GESTURE_MS = 300_000;

const MB = 1024 * 1024;
/**
 * The app's file library. `app` is what every app may keep without asking (counting all of its data, a
 * database too); `large` after the person allows more storage once. `preview` caps what a preview may add.
 * Deleted files can be restored for `restoreMs`.
 */
export const HYPER_APP_FILE_LIMITS = {
  file: HYPER_APP_BLOB_BYTES, app: 500 * MB, large: 5 * 1024 * MB, count: 5000, preview: 200 * MB, restoreMs: 10 * 60_000,
} as const;
/** The grant behind the larger storage limit. */
export const HYPER_APP_FILES_LARGE = 'files.large';
/** Event every open window of the app receives after its files changed. */
export const HYPER_APP_FILES_CHANGED = 'files.changed';

const fileId = z.uuid();
const TEN_MINUTES = 600_000;

/**
 * The files capability (docs/HYPER_CAPABILITIES.md): the app's own file library (`library.*`, `useFiles`,
 * `FileDrop`) and copies saved to the computer through the system Save dialog (`files.save`, `saveFile`).
 */
export const hyperAppFiles = hyperAppContract({
  id: 'files',
  methods: {
    /**
     * `{name, data}` or `{name, id}` (a file the app keeps) -> `{saved, name?}`. No time limit: the person may
     * keep the dialog open.
     */
    'files.save': {
      args: z.strictObject({ name: HyperBotFileName, data: hyperAppBytes(HYPER_APP_BLOB_BYTES).optional(), id: fileId.optional() })
        .refine(args => (args.data === undefined) !== (args.id === undefined), 'Give data or id.'),
      timeoutMs: 0,
    },
    /** `{}` -> `HyperFile[]`, oldest first. */
    'library.list': { args: z.strictObject({}) },
    /** `{name, data}` adds a file; `{data, replaceId, name?}` replaces one's bytes (and name). -> `HyperFile` */
    'library.put': {
      args: z.strictObject({ name: HyperBotFileName.optional(), data: hyperAppBytes(HYPER_APP_FILE_LIMITS.file), replaceId: fileId.optional() })
        .refine(args => args.name !== undefined || args.replaceId !== undefined, 'Give a name.'),
      timeoutMs: TEN_MINUTES,
    },
    /** `{id}` -> `{data: Blob}` */
    'library.get': { args: z.strictObject({ id: fileId }), timeoutMs: TEN_MINUTES },
    /** `{id, name}` -> `HyperFile` */
    'library.rename': { args: z.strictObject({ id: fileId, name: HyperBotFileName }) },
    /** `{id}` -> `true`; restorable for ten minutes. */
    'library.delete': { args: z.strictObject({ id: fileId }) },
    /** `{id}` -> `HyperFile` */
    'library.restore': { args: z.strictObject({ id: fileId }) },
    /** `{}` -> `{used, quota, count}`; `used` counts all of the app's data. */
    'library.usage': { args: z.strictObject({}) },
  },
  manifest: [
    {
      name: 'useFiles',
      signature: 'useFiles() -> {files:{id, name, type:MIME, size:bytes, modifiedAt:ms, attached}[], ready, add(data:Blob|File|file|HTMLCanvasElement|Uint8Array|string, name?):Promise<file>, replace(id, data?|{accept?}, name?):Promise<file|undefined> (no data: opens the chooser), rename(id, name):Promise<file>, remove(id):Promise<void> (shows Undo), pick({accept?, multiple?}?):Promise<file[]> (stores them), blob(id):Promise<Blob>, url(id, maxSize?):string|undefined (images, audio, video; re-renders when loaded)} (files the app keeps on this computer; attached = added in the chat, read-only, listed last)',
    },
    { name: 'FileDrop', signature: 'FileDrop({accept?:".pdf,image/*", multiple?:true, label?, hint?, disabled?, onFiles?(files), children?}) (drop zone and file picker; stores the files in useFiles; children replace the default icon and text)' },
    { name: 'saveFile', signature: 'saveFile(name, data:Blob|file from useFiles|HTMLCanvasElement|Uint8Array|string): Promise<boolean> (system Save dialog; true when saved, false when cancelled or refused, never rejects; the type follows the name, e.g. .png, .jpg, .csv)' },
  ],
  prompt: [
    'Files (import from \'hyper\'):',
    '- `const { files, ready, add, replace, rename, remove, pick, blob, url } = useFiles()` is the app\'s file library. Files stay on this computer, survive restarts and are shared by every component that calls useFiles. Each file is `{id, name, type, size, modifiedAt, attached}`: type is a MIME type, size is in bytes, modifiedAt is in milliseconds. `ready` turns true once both the app\'s files and the files attached in the chat are listed: read files you import once only after it.',
    '- Let people add files with `<FileDrop accept=".pdf,image/*" />` (drop or click). It stores the files itself; `onFiles(files)` gets the stored files. Children replace its default icon and text. For a button, call `pick({accept, multiple})` in its onClick.',
    '- Keep anything large or binary as a file. Records keep only the file id (`fileId: file.id`), never the bytes or a data URL; blob, url and saveFile take that id.',
    '- `url(file.id, 400)` gives a source for `<img>`, `<audio>` and `<video>`: undefined until loaded, and maxSize shrinks images. For other types show an icon and the name. Read bytes with `await blob(file.id)`.',
    '- `add(data, name)` stores a Blob, File, file from useFiles, canvas, Uint8Array or text you made. Same names get " (2)".',
    '- `replace(id, {accept})` (or `replace(id)`) opens the chooser and swaps in the chosen file with its name; it resolves undefined when the person cancels or picks a type accept does not allow. `replace(id, data, name?)` swaps in data you have. The id stays; type and size follow the new data; the name stays unless one is given.',
    '- `rename(id, name)` changes only the name, as given with its extension; a name already taken gets " (2)".',
    '- `remove(id)` deletes at once and shows a message with Undo, which brings the file back with the same id. Do not ask for confirmation first.',
    '- Files with `attached: true` were added in the chat and come after the app\'s own: read them (url, blob, saveFile), never rename, replace or remove them. `files.filter(file => !file.attached)` is the app\'s own.',
    `- Limits: one file up to 1 GB; an app keeps up to 500 MB, then HyperTask asks the person once for up to 5 GB; at most ${HYPER_APP_FILE_LIMITS.count} files.`,
    '- add, replace, rename, remove and blob show their own message when they fail and then reject: catch to stop your flow, do not show a second message. pick, FileDrop and saveFile never reject; pick and FileDrop resolve the files they stored ([] when the person cancels) and explain any they could not store.',
    '- Call pick and replace(id) first in a click handler, before any await: the chooser opens only right after a click.',
    'Saving copies: `saveFile(name, data)` opens the system Save dialog and shows its own messages (Saved, or why it could not save). It resolves true when saved and false otherwise. `data` may be a file from useFiles.',
    'Call saveFile from a button click: it needs a click in the app within the last 5 minutes, so awaiting other work first is fine.',
    `It saves only these types: ${HYPER_APP_SAVE_TYPES.join(', ')}. Show a Save button only for files whose name ends in one of them. Never use <a download>, window.print, an <input type="file"> of your own, or a file-saving or upload library.`,
  ].join('\n'),
  aliases: {
    downloadFile: 'saveFile', exportFile: 'saveFile', saveAs: 'saveFile', download: 'saveFile', writeFile: 'saveFile',
    useFileStore: 'useFiles', useUploads: 'useFiles', useStoredFiles: 'useFiles', useLibrary: 'useFiles', useFileLibrary: 'useFiles',
    Dropzone: 'FileDrop', DropZone: 'FileDrop', FileUpload: 'FileDrop', FileInput: 'FileDrop', FilePicker: 'FileDrop', Upload: 'FileDrop', Uploader: 'FileDrop',
  },
  packageHints: [
    [/^file-saver$|^downloadjs$|^js-file-download$/, "Use saveFile(name, data) from 'hyper'."],
    [/^react-dropzone$|^react-dropzone-uploader$|^filepond$|^react-filepond$|^uppy$|^@uppy\//, "Use <FileDrop /> and useFiles() from 'hyper'."],
    [/^idb$|^idb-keyval$|^localforage$|^dexie$/, "Keep files with useFiles() and records with useTable() from 'hyper'."],
  ],
  mock: {
    'files.save': args => ({ saved: true, name: String(args?.name ?? 'file') }),
    'library.list': (_args, state) => (state.files ?? []).map((file: any) => ({ ...file, data: undefined })),
    'library.put': (args, state) => {
      const files: any[] = state.files ??= [];
      const old = args?.replaceId ? files.find(file => file.id === args.replaceId) : undefined;
      if (args?.replaceId && !old) return null;
      const data = args?.data, now = Date.now();
      const file = {
        id: old?.id ?? globalThis.crypto.randomUUID(),
        name: String(args?.name ?? old?.name ?? 'file'), type: String(data?.type ?? ''), size: Number(data?.size ?? 0), createdAt: old?.createdAt ?? now, modifiedAt: now, data,
      };
      if (old) files.splice(files.indexOf(old), 1, file); else files.push(file);
      return { ...file, data: undefined };
    },
    'library.get': (args, state) => ({ data: (state.files ?? []).find((file: any) => file.id === args?.id)?.data ?? null }),
    'library.rename': (args, state) => {
      const file = (state.files ?? []).find((item: any) => item.id === args?.id);
      if (file) file.name = String(args?.name ?? file.name);
      return file ? { ...file, data: undefined } : null;
    },
    'library.delete': (args, state) => {
      const files: any[] = state.files ?? [], at = files.findIndex(file => file.id === args?.id);
      if (at >= 0) (state.trash ??= []).push(...files.splice(at, 1));
      return true;
    },
    'library.restore': (args, state) => {
      const trash: any[] = state.trash ?? [], at = trash.findIndex(file => file.id === args?.id);
      if (at < 0) return null;
      const [file] = trash.splice(at, 1);
      (state.files ??= []).push(file);
      return { ...file, data: undefined };
    },
    'library.usage': (_args, state) => ({ used: (state.files ?? []).reduce((sum: number, file: any) => sum + file.size, 0), quota: 524_288_000, count: (state.files ?? []).length }),
  },
});
