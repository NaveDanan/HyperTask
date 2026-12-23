import { z } from 'zod';
import { HyperBotFileName } from '../HyperBotFiles';
import { HYPER_APP_BLOB_BYTES, hyperAppBytes, hyperAppContract } from './HyperAppCapability';

/** File types an app may save to the computer. Checked again on the path the person chose. */
export const HYPER_APP_SAVE_TYPES = ['pdf', 'xlsx', 'docx', 'pptx', 'csv', 'tsv', 'txt', 'md', 'json', 'xml', 'ics', 'vcf', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'mp3', 'wav', 'mp4', 'webm', 'zip'] as const;
/** How recent the person's last click in the app must be for `files.save`. */
export const HYPER_APP_SAVE_GESTURE_MS = 300_000;

/**
 * The files capability (docs/HYPER_CAPABILITIES.md). This version saves copies through the system Save dialog;
 * the app's own file library (`library.*`, `useFiles`, `FileDrop`) comes next.
 */
export const hyperAppFiles = hyperAppContract({
  id: 'files',
  methods: {
    /** `{name, data}` -> `{saved, name?}`. No time limit: the person may keep the dialog open. */
    'files.save': { args: z.strictObject({ name: HyperBotFileName, data: hyperAppBytes(HYPER_APP_BLOB_BYTES) }), timeoutMs: 0 },
  },
  manifest: [
    { name: 'saveFile', signature: 'saveFile(name, data:Blob|HTMLCanvasElement|Uint8Array|string): Promise<boolean> (system Save dialog; false if cancelled; the type follows the name, e.g. .png, .jpg, .csv)' },
  ],
  prompt: [
    'Saving files: `saveFile(name, data)` opens the system Save dialog and resolves false when the person cancels.',
    'Call it directly from a button click: it needs a recent click in the app.',
    `It saves only these types: ${HYPER_APP_SAVE_TYPES.join(', ')}. Never use <a download>, window.print or a file-saving library.`,
  ].join('\n'),
  aliases: { downloadFile: 'saveFile', exportFile: 'saveFile', saveAs: 'saveFile', download: 'saveFile', writeFile: 'saveFile' },
  packageHints: [[/^file-saver$|^downloadjs$|^js-file-download$/, "Use saveFile(name, data) from 'hyper'."]],
  mock: { 'files.save': args => ({ saved: true, name: String(args?.name ?? 'file') }) },
});
