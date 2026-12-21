// Saved artifact templates: reference files packaged by the Artifact Runtime template-creator, kept per HyperTask
// account in <account>/artifact-templates/<templateId>/ (a new folder; no existing data moves).
// Artifact Runtime: Copyright (c) 2026 Artifact Runtime Contributors, MIT License.
// See resources/assets/licenses/Artifact-Runtime-MIT.txt.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { HYPER_BOT_FILE_BYTES } from '@shared/HyperBotFiles';
import { HyperBotArtifactTemplateId } from '@shared/HyperBotTemplates';
import { hyperBotDiskDirectory, hyperBotDiskMoveFolder, hyperBotDiskRead, hyperBotDiskWrite } from './HyperBotDisk';

/** Reference extensions the template-creator packages for bots, and the bot_artifact_create formats each can serve. */
export const HYPER_BOT_ARTIFACT_TEMPLATE_FORMATS = {
  docx: ['docx', 'pdf'],
  pptx: ['pptx', 'pdf'],
  xlsx: ['xlsx', 'pdf'],
  pdf: ['pdf'],
} as const;
export type HyperBotArtifactTemplateExtension = keyof typeof HYPER_BOT_ARTIFACT_TEMPLATE_FORMATS;
export const HYPER_BOT_ARTIFACT_TEMPLATE_EXTENSIONS = Object.keys(HYPER_BOT_ARTIFACT_TEMPLATE_FORMATS) as HyperBotArtifactTemplateExtension[];
const KINDS: Record<HyperBotArtifactTemplateExtension, string> = { docx: 'document', pptx: 'presentation', xlsx: 'spreadsheet', pdf: 'pdf' };

export const HYPER_BOT_ARTIFACT_TEMPLATE_LIMITS = {
  templates: 40,
  referenceBytes: HYPER_BOT_FILE_BYTES,
  previewBytes: 8 * 1024 * 1024,
  /** SKILL.md, the manifest and agents/openai.yaml. */
  textBytes: 256 * 1024,
  storeBytes: 256 * 1024 * 1024,
} as const;

/** The generator's folder name: artifact-template-<slug of the display name>, at most 64 characters. */
export { HyperBotArtifactTemplateId };

/** Mirror templates/creator.py. Keep non-ASCII names verbatim in the UI and distinct on disk. */
export function hyperBotArtifactTemplateIdFor(name: string): string {
  if (/[^\x00-\x7f]/u.test(name.trim())) {
    const digest = createHash('sha256').update(name.trim().normalize('NFC').toLowerCase()).digest('hex');
    return 'artifact-template-u-' + digest.slice(0, 16);
  }
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'artifact';
  return 'artifact-template-' + slug.slice(0, 64 - 'artifact-template-'.length).replace(/-+$/, '');
}

const MANIFEST = 'artifact-template.json';
const PREVIEW = 'assets/preview.png';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const Manifest = z.object({
  schema_version: z.literal(1),
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000),
  kind: z.string(),
  extension: z.string(),
  created: z.string().max(40).optional(),
  reference: z.string(),
  preview: z.literal(PREVIEW),
  skill_name: z.string().max(100).optional(),
  theme: z.record(z.string(), z.unknown()),
  warnings: z.array(z.string().max(4000)).max(50).default([]),
}).superRefine((manifest, ctx) => {
  const ext = manifest.extension.replace(/^\./, '') as HyperBotArtifactTemplateExtension;
  if (!HYPER_BOT_ARTIFACT_TEMPLATE_EXTENSIONS.includes(ext) || manifest.extension !== '.' + ext) {
    ctx.addIssue({ code: 'custom', message: 'Unsupported reference type.' });
    return;
  }
  if (manifest.kind !== KINDS[ext]) ctx.addIssue({ code: 'custom', message: 'The template kind does not match its reference.' });
  if (manifest.reference !== `assets/reference.${ext}`) ctx.addIssue({ code: 'custom', message: 'The template points to an unexpected reference file.' });
});

export interface HyperBotArtifactTemplateInfo {
  templateId: string;
  name: string;
  description: string;
  kind: string;
  /** Reference extension without the dot. */
  extension: HyperBotArtifactTemplateExtension;
  /** bot_artifact_create formats that can use it. */
  formats: string[];
  created?: string;
  theme?: Record<string, unknown>;
  warnings: string[];
  referenceBytes: number;
  previewBytes: number;
}

export class HyperBotArtifactTemplateError extends Error {}

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const fileSize = (target: string) => {
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  return stat?.isFile() ? stat.size : 0;
};

function parseManifest(bytes: Buffer, templateId: string): Omit<HyperBotArtifactTemplateInfo, 'referenceBytes' | 'previewBytes'> {
  let raw: unknown;
  try { raw = JSON.parse(bytes.toString('utf8').replace(/^﻿/, '')); } catch { throw new HyperBotArtifactTemplateError('The template manifest is not valid JSON.'); }
  const parsed = Manifest.safeParse(raw);
  if (!parsed.success) throw new HyperBotArtifactTemplateError(`The template manifest is invalid: ${parsed.error.issues[0]?.message ?? 'unknown problem'}`);
  const manifest = parsed.data;
  const extension = manifest.extension.slice(1) as HyperBotArtifactTemplateExtension;
  const theme = JSON.stringify(manifest.theme).length <= 4000 ? manifest.theme : undefined;
  return {
    templateId, name: manifest.name, description: manifest.description, kind: manifest.kind, extension,
    formats: [...HYPER_BOT_ARTIFACT_TEMPLATE_FORMATS[extension]],
    ...(manifest.created && { created: manifest.created }),
    ...(theme && { theme }),
    warnings: manifest.warnings.map(warning => warning.slice(0, 600)),
  };
}

/** Relative paths of every regular file in a generated package; links and other entries are refused. */
function packageFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, prefix: string, depth: number) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const stat = fs.lstatSync(path.join(dir, entry.name));
      if (stat.isDirectory() && depth < 2) walk(path.join(dir, entry.name), relative, depth + 1);
      else if (stat.isFile() && stat.nlink === 1) out.push(relative);
      else throw new HyperBotArtifactTemplateError(`The generated template contains an unexpected entry: ${relative}`);
      if (out.length > 16) throw new HyperBotArtifactTemplateError('The generated template contains too many files.');
    }
  };
  walk(root, '', 0);
  return out.sort();
}

/** The account's saved templates. Templates are only added; one with the same id is never replaced. */
export class HyperBotArtifactTemplates {
  readonly root: string;

  constructor(account: string) {
    this.root = path.join(account, 'artifact-templates');
  }

  private folder(templateId: string) {
    return path.join(this.root, HyperBotArtifactTemplateId.parse(templateId));
  }

  exists(templateId: string): boolean {
    return hyperBotDiskDirectory(this.folder(templateId), false);
  }

  /** One template's details; throws when it is missing or damaged. */
  get(templateId: string): HyperBotArtifactTemplateInfo {
    const parsed = HyperBotArtifactTemplateId.safeParse(templateId);
    if (!parsed.success) throw new HyperBotArtifactTemplateError(parsed.error.issues[0]!.message);
    const folder = this.folder(parsed.data);
    const manifest = hyperBotDiskRead(path.join(folder, MANIFEST), HYPER_BOT_ARTIFACT_TEMPLATE_LIMITS.textBytes);
    if (!manifest) throw new HyperBotArtifactTemplateError(`No saved template "${parsed.data}". Call bot_artifact_template_list.`);
    const info = parseManifest(manifest, parsed.data);
    const referenceBytes = fileSize(path.join(folder, 'assets', `reference.${info.extension}`));
    if (!referenceBytes) throw new HyperBotArtifactTemplateError(`The saved template "${parsed.data}" has lost its reference file.`);
    return { ...info, referenceBytes, previewBytes: fileSize(path.join(folder, 'assets', 'preview.png')) };
  }

  /** Every readable template, by name. Damaged or unsafe folders are skipped. */
  list(): HyperBotArtifactTemplateInfo[] {
    if (!hyperBotDiskDirectory(this.root, false)) return [];
    return fs.readdirSync(this.root, { withFileTypes: true }).flatMap(entry => {
      if (!entry.isDirectory() || !HyperBotArtifactTemplateId.safeParse(entry.name).success) return [];
      try { return [this.get(entry.name)]; } catch { return []; }
    }).sort((a, b) => a.name.localeCompare(b.name) || a.templateId.localeCompare(b.templateId));
  }

  /** The packaged reference, read once (bot_artifact_create stages it as --template). */
  reference(templateId: string): { info: HyperBotArtifactTemplateInfo; bytes: Buffer; digest: string } {
    const info = this.get(templateId);
    const bytes = hyperBotDiskRead(path.join(this.folder(templateId), 'assets', `reference.${info.extension}`), HYPER_BOT_ARTIFACT_TEMPLATE_LIMITS.referenceBytes);
    if (!bytes) throw new HyperBotArtifactTemplateError(`The saved template "${templateId}" has lost its reference file.`);
    return { info, bytes, digest: sha256(bytes) };
  }

  /** Refuses before generation when another template cannot be stored. */
  assertCapacity(referenceBytes: number) {
    const all = this.list();
    if (all.length >= HYPER_BOT_ARTIFACT_TEMPLATE_LIMITS.templates) {
      throw new HyperBotArtifactTemplateError(`This account holds up to ${HYPER_BOT_ARTIFACT_TEMPLATE_LIMITS.templates} saved templates.`);
    }
    const used = all.reduce((total, info) => total + info.referenceBytes + info.previewBytes, 0);
    if (used + referenceBytes + HYPER_BOT_ARTIFACT_TEMPLATE_LIMITS.previewBytes > HYPER_BOT_ARTIFACT_TEMPLATE_LIMITS.storeBytes) {
      throw new HyperBotArtifactTemplateError('Saved templates are limited to 256 MB per account.');
    }
  }

  /**
   * Checks a package the template-creator wrote under `outDir` (exactly the expected files, an untouched copy of the
   * reference, a PNG preview) and publishes it under its id. An existing template is never replaced.
   */
  publish(outDir: string, expected: { referenceDigest: string; extension: HyperBotArtifactTemplateExtension }): HyperBotArtifactTemplateInfo {
    const folders = fs.readdirSync(outDir, { withFileTypes: true }).filter(entry => !entry.name.startsWith('.'));
    const templateId = folders.length === 1 && folders[0]!.isDirectory() ? HyperBotArtifactTemplateId.safeParse(folders[0]!.name) : undefined;
    if (!templateId?.success) throw new HyperBotArtifactTemplateError('The template-creator did not produce one template folder.');
    const source = path.join(outDir, templateId.data);
    if (!fs.lstatSync(source).isDirectory()) throw new HyperBotArtifactTemplateError('The generated template folder is unsafe.');
    const reference = `assets/reference.${expected.extension}`;
    const required = ['SKILL.md', MANIFEST, 'agents/openai.yaml', reference, PREVIEW].sort();
    const files = packageFiles(source);
    if (files.length !== required.length || files.some((file, index) => file !== required[index])) {
      throw new HyperBotArtifactTemplateError(`The generated template has unexpected files: ${files.join(', ')}`);
    }
    const limits: Record<string, number> = { [reference]: HYPER_BOT_ARTIFACT_TEMPLATE_LIMITS.referenceBytes, [PREVIEW]: HYPER_BOT_ARTIFACT_TEMPLATE_LIMITS.previewBytes };
    const contents = new Map<string, Buffer>();
    for (const file of files) {
      const target = path.join(source, ...file.split('/'));
      const limit = limits[file] ?? HYPER_BOT_ARTIFACT_TEMPLATE_LIMITS.textBytes;
      if (fs.lstatSync(target).size > limit) throw new HyperBotArtifactTemplateError(`The generated ${file} is too large.`);
      contents.set(file, fs.readFileSync(target));
    }
    const info = parseManifest(contents.get(MANIFEST)!, templateId.data);
    if (info.extension !== expected.extension) throw new HyperBotArtifactTemplateError('The generated template has a different reference type.');
    if (sha256(contents.get(reference)!) !== expected.referenceDigest) throw new HyperBotArtifactTemplateError('The packaged reference differs from the source file.');
    if (!contents.get(PREVIEW)!.subarray(0, PNG.length).equals(PNG)) throw new HyperBotArtifactTemplateError('The template preview is not a PNG image.');

    this.assertCapacity(contents.get(reference)!.length);
    hyperBotDiskDirectory(this.root, true);
    const destination = this.folder(templateId.data);
    if (hyperBotDiskDirectory(destination, false)) {
      throw new HyperBotArtifactTemplateError(`A saved template "${templateId.data}" already exists. Choose another template name.`);
    }
    const incoming = path.join(this.root, `.incoming-${randomUUID()}`);
    try {
      for (const [file, bytes] of contents) hyperBotDiskWrite(path.join(incoming, ...file.split('/')), bytes, false);
      hyperBotDiskMoveFolder(incoming, destination);
    } catch (error) {
      try { fs.rmSync(incoming, { recursive: true, force: true }); } catch { /* a leftover .incoming folder is ignored by list() */ }
      if ((error as NodeJS.ErrnoException).code === 'EEXIST' || (error as NodeJS.ErrnoException).code === 'ENOTEMPTY' || (error as NodeJS.ErrnoException).code === 'EPERM') {
        throw new HyperBotArtifactTemplateError(`A saved template "${templateId.data}" already exists. Choose another template name.`);
      }
      throw error;
    }
    return this.get(templateId.data);
  }
}
