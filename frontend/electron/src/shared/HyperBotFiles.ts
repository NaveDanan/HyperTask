import { z } from 'zod';
import { HyperBotSecretKind, HyperBotSecretSite } from './HyperBotSecrets';

export const HYPER_BOT_FILE_BYTES = 16 * 1024 * 1024;
export const HYPER_BOT_IMAGE_BYTES = 5 * 1024 * 1024;
export const HYPER_BOT_UPLOAD_BYTES = 24 * 1024 * 1024;
export const HYPER_BOT_UPLOAD_COUNT = 4;
export const HYPER_BOT_IMAGE_COUNT = 3;
export const HYPER_BOT_FILE_READ_LENGTH = 6000;

const textExtensions = ['txt', 'md', 'csv', 'json', 'log', 'c', 'cpp', 'cs', 'css', 'html', 'js', 'jsx', 'ps1', 'py', 'rb', 'rs', 'sh', 'sql', 'toml', 'ts', 'tsx', 'xml', 'yaml', 'yml'];
const documentExtensions = ['pdf', 'docx', 'xlsx', 'pptx'];
const imageExtensions = ['png', 'jpg', 'jpeg', 'webp', 'gif'];
export const HYPER_BOT_FILE_ACCEPT = [...imageExtensions, ...documentExtensions, ...textExtensions].map(ext => '.' + ext).join(',');
export const hyperBotFileExtension = (name: string) => /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';
export const hyperBotIsTextFile = (name: string) => textExtensions.includes(hyperBotFileExtension(name));
export const hyperBotSupportsUpload = (name: string) => hyperBotIsTextFile(name) || [...imageExtensions, ...documentExtensions].includes(hyperBotFileExtension(name));
/** Plain text that opens in its default app; other text (scripts and code, which may run) is shown in its folder. */
export const HYPER_BOT_LAUNCHABLE_TEXT: ReadonlySet<string> = new Set(['txt', 'md', 'csv', 'log']);
/** Whether "open in default app" opens a temporary copy of this file; otherwise the file is shown in its folder. */
export const hyperBotLaunchesCopy = (name: string) =>
  hyperBotSupportsUpload(name) && (!hyperBotIsTextFile(name) || HYPER_BOT_LAUNCHABLE_TEXT.has(hyperBotFileExtension(name)));

export const HyperBotFileName = z.string().min(1).max(160).refine(name =>
  name === name.trim() && !name.startsWith('.') && !name.endsWith('.') &&
  !/[\x00-\x1f\x7f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/u.test(name) &&
  !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])(?:\s*\.|$)/iu.test(name),
'Use a safe file name without folders or reserved characters.');
export function hyperBotWorkspaceFileName(path: string) {
  return HyperBotFileName.safeParse(path.replace(/^\.\//, '').replace(/^files\//, '')).data;
}
export const HyperBotFileBotId = z.string().regex(/^[a-z0-9-]{1,32}$/);
export const HyperBotProjectId = z.uuid();
export const HyperBotProjectName = z.string().trim().min(1).max(200);
export const HyperBotFileDigest = z.string().regex(/^[a-f0-9]{64}$/);
export const HyperBotFileType = z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'pdf', 'docx', 'xlsx', 'pptx', 'text']);
export type HyperBotFileType = z.infer<typeof HyperBotFileType>;
export type HyperBotFileScope =
  | { kind: 'bot'; botId: string }
  | { kind: 'project'; projectId: string };
export type HyperBotProjectRef = { id: string; name: string };
export type HyperBotProjectResolver = (projectId: string) => Promise<HyperBotProjectRef | null>;
/** A project's files folder (<account>/projects/<projectId>/files), shared by every bot of the account. */
export type HyperBotProjectFolder = { projectId: string; files: number; size: number; modifiedAt?: string };
export const HyperBotFileInfo = z.strictObject({
  name: HyperBotFileName,
  size: z.int().min(0),
  modifiedAt: z.string().optional(),
});
export type HyperBotFileInfo = z.infer<typeof HyperBotFileInfo>;
export const HyperBotAttachment = HyperBotFileInfo.extend({
  size: HyperBotFileInfo.shape.size.max(HYPER_BOT_FILE_BYTES),
  botId: HyperBotFileBotId,
  type: HyperBotFileType,
  digest: HyperBotFileDigest,
  botInstance: z.uuid().optional(),
  projectId: HyperBotProjectId.optional(),
  projectName: HyperBotProjectName.optional(),
});
export type HyperBotAttachment = z.infer<typeof HyperBotAttachment>;
export const HyperBotArtifact = HyperBotAttachment.omit({ type: true }).extend({
  label: z.string().min(1).max(160).optional(), sheet: z.string().min(1).max(31).optional(), range: z.string().min(1).max(32).optional(),
});
export type HyperBotArtifact = z.infer<typeof HyperBotArtifact>;
/** The largest file the preview panel reads (the bot file limit). */
export const HYPER_BOT_PREVIEW_BYTES = HYPER_BOT_FILE_BYTES;
/** Main's error for a file that is gone, or that changed since the digest it was addressed with. */
export const HYPER_BOT_FILE_GONE = 'This file was removed or changed.';
/** A stored file's bytes, as the preview panel reads them. */
export type HyperBotFileBytes = { name: string; size: number; data: Uint8Array };
export const HyperBotFileTarget = z.strictObject({
  botId: HyperBotFileBotId,
  name: HyperBotFileName,
  digest: HyperBotFileDigest.optional(),
  botInstance: z.uuid().optional(),
  projectId: HyperBotProjectId.optional(),
  projectName: HyperBotProjectName.optional(),
  /** A file of the bot's brain in its files folder: memory/<name> or soul/<name> (never with projectId). */
  folder: z.enum(['memory', 'soul']).optional(),
});
export type HyperBotFileTarget = z.infer<typeof HyperBotFileTarget>;
/** A file in a project's files folder, addressed without any bot (the project page's Files section). */
export const HyperBotProjectFileTarget = z.strictObject({
  projectId: HyperBotProjectId,
  name: HyperBotFileName,
  digest: HyperBotFileDigest.optional(),
});
export type HyperBotProjectFileTarget = z.infer<typeof HyperBotProjectFileTarget>;

export const HyperBotUploads = z.array(z.strictObject({
  name: HyperBotFileName,
  data: z.instanceof(Uint8Array).refine(data => data.byteLength > 0 && data.byteLength <= HYPER_BOT_FILE_BYTES, 'A file is empty or exceeds 16 MB.'),
})).max(HYPER_BOT_UPLOAD_COUNT).refine(files => files.reduce((total, file) => total + file.data.byteLength, 0) <= HYPER_BOT_UPLOAD_BYTES, 'Attachments can total up to 24 MB.');
export type HyperBotUpload = z.infer<typeof HyperBotUploads>[number];

export const HyperBotVaultUsername = z.string().trim().max(200).refine(name => !name.includes(':'), 'Enter a username without a colon.');
export const HyperBotVaultInput = z.strictObject({
  label: z.string().trim().min(1).max(100),
  username: HyperBotVaultUsername,
  password: z.string().min(1).max(4096),
  kind: HyperBotSecretKind.optional(), site: HyperBotSecretSite.optional(),
  notes: z.string().max(1000).optional(), botsMayUse: z.boolean().optional(),
});
export type HyperBotVaultInput = z.infer<typeof HyperBotVaultInput>;
export type HyperBotVaultEntry = Omit<HyperBotVaultInput, 'password' | 'kind' | 'botsMayUse'> & {
  id: string; kind: 'login' | 'token'; botsMayUse: boolean; createdBy: string; createdAt: string;
};
