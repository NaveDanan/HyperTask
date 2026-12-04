// Sandboxed Hyper-Bot tools backed by the vendored Artifact Runtime Python CLI.
// Artifact Runtime: Copyright (c) 2026 Artifact Runtime Contributors, MIT License.
// See resources/assets/licenses/Artifact-Runtime-MIT.txt.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import {
  HyperBotFileName,
  hyperBotFileExtension,
  type HyperBotAttachment,
  type HyperBotFileScope,
  type HyperBotFileType,
  type HyperBotProjectResolver,
} from '@shared/HyperBotFiles';
import type { HyperBotsAccess, HyperBotsCardRow } from '@shared/HyperBots';
import type { HyperArtifactBridge, HyperArtifactSchemaKind } from './HyperArtifactBridge';
import {
  HYPER_ARTIFACT_CREATE_FORMATS,
  HYPER_ARTIFACT_EDIT_FORMATS,
  HYPER_ARTIFACT_INSPECT_FORMATS,
  hyperBotValidateArtifactFileName,
  hyperBotValidateArtifactImagePaths,
  hyperBotValidateArtifactSize,
  hyperBotValidateWorkbookSpecFormulas,
  hyperBotValidateXlsxOpsFormulas,
} from './HyperBotArtifactValidation';
import { hyperBotValidateContent, hyperBotValidateDocument } from './HyperBotDocuments';
import {
  HyperBotDestinationFields,
  HyperBotScopeFields,
  hyperBotCheckDestination,
  hyperBotConfirmScope,
  hyperBotResolveFileScope,
  hyperBotScopeBinding,
  hyperBotStoredArgs,
  type HyperBotResolvedScope,
  type HyperBotScopedRunOptions,
  type HyperBotToolContext,
} from './HyperBotFileTools';
import { HYPER_BOT_REPLY_ATTACHMENTS, HyperBotsToolError, type HyperBotsBinding } from './HyperBotsRuntime';
import { hyperBotSafeCsv } from './HyperBotSpreadsheetSafety';
import { HYPER_BOTS_TEXT_PART_MAX, hyperBotsTextPart } from './HyperBotsTextPart';
import type { HyperBotWorkspace } from './HyperBotWorkspace';
import { HyperBotArtifactTemplateId, type HyperBotArtifactTemplates } from './HyperBotArtifactTemplates';

export const HYPER_BOT_ARTIFACT_TOOL_NAMES = [
  'bot_artifact_schema',
  'bot_artifact_create',
  'bot_artifact_edit',
  'bot_artifact_inspect',
] as const;

export type HyperBotArtifactToolName = typeof HYPER_BOT_ARTIFACT_TOOL_NAMES[number];

export interface HyperBotArtifactTool {
  name: HyperBotArtifactToolName;
  access: HyperBotsAccess;
  description: string;
  parameters: Record<string, unknown>;
  parse(args: unknown): unknown;
  parseStored(args: unknown): unknown;
  summarize(args: unknown): string;
  run(
    args: unknown,
    signal: AbortSignal,
    fingerprint?: string | null,
    options?: HyperBotScopedRunOptions,
  ): Promise<unknown>;
  bind?(args: unknown, signal: AbortSignal, botId?: string, context?: HyperBotToolContext): Promise<HyperBotsBinding>;
}

const TEMPLATE_EXTENSIONS: Record<(typeof HYPER_ARTIFACT_CREATE_FORMATS)[number], readonly string[]> = {
  docx: ['docx', 'dotx'],
  pptx: ['pptx'],
  xlsx: ['xlsx'],
  pdf: ['docx', 'pptx', 'xlsx', 'pdf', 'png', 'jpg', 'jpeg', 'webp'],
};

const EDIT_ACTIONS_BY_FORMAT: Record<(typeof HYPER_ARTIFACT_EDIT_FORMATS)[number], readonly string[]> = {
  docx: ['replace', 'merge', 'comments_strip', 'accept_changes'],
  pdf: ['fill', 'merge', 'split', 'rotate'],
  pptx: ['replace', 'add_slides', 'delete_slides'],
  xlsx: ['xlsx_ops', 'recalc', 'to_csv'],
  csv: ['to_xlsx'],
};

const TOOL_LABELS: Record<HyperBotArtifactToolName, string> = {
  bot_artifact_schema: 'Read artifact schema',
  bot_artifact_create: 'Create styled artifact',
  bot_artifact_edit: 'Edit artifact',
  bot_artifact_inspect: 'Inspect artifact',
};

const SchemaArgs = z.strictObject({
  kind: z.enum(['document', 'pdf', 'presentation', 'spreadsheet']),
});

const CreateArgsParameters = z.strictObject({
  name: HyperBotFileName,
  format: z.enum(HYPER_ARTIFACT_CREATE_FORMATS),
  spec: z.record(z.string(), z.unknown()),
  templateName: HyperBotFileName.optional(),
  templateId: HyperBotArtifactTemplateId.optional()
    .describe('A saved template from bot_artifact_template_list to inherit its design. Use instead of templateName.'),
  recalc: z.boolean().optional(),
  verify: z.boolean().optional(),
  render: z.boolean().optional(),
  dpi: z.int().min(72).max(200).optional(),
  ...HyperBotDestinationFields,
});
const CreateArgs = CreateArgsParameters.superRefine((args, ctx) => {
  hyperBotCheckDestination(args, ctx);
  if (args.templateName && args.templateId) {
    ctx.addIssue({ code: 'custom', path: ['templateId'], message: 'Use templateName (a file) or templateId (a saved template), not both.' });
  }
});
type CreateArgsValue = z.output<typeof CreateArgs>;

const EditArgsParameters = z.strictObject({
  format: z.enum(HYPER_ARTIFACT_EDIT_FORMATS),
  action: z.enum([
    'replace',
    'merge',
    'comments_strip',
    'accept_changes',
    'fill',
    'split',
    'rotate',
    'add_slides',
    'delete_slides',
    'xlsx_ops',
    'recalc',
    'to_csv',
    'to_xlsx',
  ]),
  inputName: HyperBotFileName.optional(),
  inputNames: z.array(HyperBotFileName).min(2).max(12).optional(),
  outputName: HyperBotFileName.optional(),
  replacements: z.record(z.string().min(1).max(500), z.string().max(4000)).optional(),
  metadata: z.strictObject({
    title: z.string().max(300).optional(),
    author: z.string().max(200).optional(),
    subject: z.string().max(300).optional(),
  }).optional(),
  notes: z.array(z.strictObject({ slide: z.int().min(1).max(500), text: z.string().max(8000) })).max(50).optional(),
  slides: z.array(z.record(z.string(), z.unknown())).min(1).max(50).optional(),
  before: z.int().min(1).max(500).optional(),
  slideIndices: z.array(z.int().min(1).max(500)).min(1).max(100).optional(),
  formData: z.record(
    z.string().min(1).max(200),
    z.union([z.string().max(4000), z.boolean(), z.number(), z.array(z.string().max(400)).max(50)]),
  ).optional(),
  flatten: z.boolean().optional(),
  pages: z.string().trim().min(1).max(200).optional(),
  degrees: z.int().optional(),
  operations: z.array(z.record(z.string(), z.unknown())).min(1).max(200).optional(),
  sheet: z.string().trim().min(1).max(31).regex(/^[^\\/*?:\[\]]+$/).optional(),
  verify: z.boolean().optional(),
  ...HyperBotDestinationFields,
});

const EditArgs = EditArgsParameters.superRefine((args, ctx) => {
  hyperBotCheckDestination(args, ctx);
  const allowedActions = EDIT_ACTIONS_BY_FORMAT[args.format];
  if (!allowedActions.includes(args.action)) {
    ctx.addIssue({
      code: 'custom',
      path: ['action'],
      message: `Action "${args.action}" is not supported for .${args.format}. Supported: ${allowedActions.join(', ')}.`,
    });
    return;
  }

  if (args.action === 'merge') {
    if (!args.inputNames?.length) {
      ctx.addIssue({ code: 'custom', path: ['inputNames'], message: 'merge requires inputNames with at least 2 files.' });
    }
  } else if (!args.inputName) {
    ctx.addIssue({ code: 'custom', path: ['inputName'], message: `${args.action} requires inputName.` });
  }

  if (args.action === 'replace') {
    const hasReplacements = Boolean(args.replacements && Object.keys(args.replacements).length > 0);
    const hasMetadata = Boolean(args.metadata && Object.values(args.metadata).some(Boolean));
    const hasNotes = Boolean(args.notes?.length);
    if (args.format === 'docx' && !hasReplacements && !hasMetadata) {
      ctx.addIssue({ code: 'custom', path: ['replacements'], message: 'docx replace requires replacements or metadata.' });
    }
    if (args.format === 'pptx' && !hasReplacements && !hasNotes) {
      ctx.addIssue({ code: 'custom', path: ['replacements'], message: 'pptx replace requires replacements or notes.' });
    }
  }
  if (args.action === 'fill' && (!args.formData || !Object.keys(args.formData).length)) {
    ctx.addIssue({ code: 'custom', path: ['formData'], message: 'pdf fill requires a non-empty formData object.' });
  }
  if (args.action === 'rotate') {
    if (args.degrees === undefined || args.degrees % 90 !== 0 || args.degrees % 360 === 0) {
      ctx.addIssue({ code: 'custom', path: ['degrees'], message: 'pdf rotate requires degrees as a non-zero multiple of 90 (90, 180, or 270).' });
    }
  }
  if (args.action === 'add_slides' && !args.slides?.length) {
    ctx.addIssue({ code: 'custom', path: ['slides'], message: 'add_slides requires a non-empty slides array.' });
  }
  if (args.action === 'delete_slides' && !args.slideIndices?.length) {
    ctx.addIssue({ code: 'custom', path: ['slideIndices'], message: 'delete_slides requires slideIndices (1-based).' });
  }
  if (args.action === 'xlsx_ops' && !args.operations?.length) {
    ctx.addIssue({ code: 'custom', path: ['operations'], message: 'xlsx_ops requires a non-empty operations array.' });
  }
  if (args.action === 'to_csv' && !args.sheet) {
    ctx.addIssue({ code: 'custom', path: ['sheet'], message: 'xlsx to_csv requires a sheet name.' });
  }
});

type EditArgsValue = z.output<typeof EditArgs>;

const InspectArgs = z.strictObject({
  name: HyperBotFileName,
  action: z.enum(['inspect', 'theme', 'verify', 'render', 'comments', 'extract', 'csv_summarize']).default('inspect'),
  pages: z.string().trim().min(1).max(200).optional(),
  rows: z.int().min(1).max(100).optional(),
  dpi: z.int().min(72).max(200).optional(),
  offset: z.int().min(0).max(100_000_000).optional()
    .describe('extract only: character offset into the extracted text. A long extraction comes in parts; pass the nextOffset of the previous result (with the same pages) to read the next part.'),
  maxChars: z.int().min(1_000).max(HYPER_BOTS_TEXT_PART_MAX).optional()
    .describe(`extract only: largest part of the extracted text to return (default and maximum ${HYPER_BOTS_TEXT_PART_MAX} characters).`),
  ...HyperBotScopeFields,
}).refine(args => args.action === 'extract' || (args.offset === undefined && args.maxChars === undefined), {
  message: 'offset and maxChars apply to action "extract" only.',
  path: ['offset'],
});

/**
 * A `pdf extract` result as one bounded part of the combined text: page sizes instead of repeating every page's text,
 * which pages the part covers, and how to read the next part.
 */
function extractPart(raw: unknown, offset: number, maxChars: number): Record<string, unknown> {
  if (!isRecord(raw)) return { text: '', textLength: 0, offset: 0, nextOffset: null };
  const pages = Array.isArray(raw.pages) ? raw.pages.filter(isRecord) : [];
  const combined = typeof raw.text === 'string'
    ? raw.text
    : pages.map(page => `===== Page ${String(page.page)} =====\n\n${typeof page.text === 'string' ? page.text.trim() : ''}`).join('\n\n');
  const part = hyperBotsTextPart(combined, offset, maxChars);
  // The pages this part covers: the page whose marker precedes the part's start through the last marker inside it.
  const markers = [...combined.matchAll(/^===== Page (\d+) =====$/gm)].map(match => ({ at: match.index, page: Number(match[1]) }));
  const covered = markers.filter((marker, index) => marker.at < part.end && (markers[index + 1]?.at ?? combined.length) > part.offset).map(marker => marker.page);
  return {
    ...(typeof raw.ok === 'boolean' && { ok: raw.ok }),
    ...(typeof raw.input === 'string' && { input: raw.input }),
    pageCount: pages.length,
    pages: pages.map(({ page, characters }) => ({ page, characters })),
    ...(typeof raw.characters === 'number' && { characters: raw.characters }),
    text: part.text,
    textLength: combined.length,
    offset: part.offset,
    nextOffset: part.nextOffset,
    ...(covered.length && { partPages: [covered[0], covered.at(-1)] }),
    ...(part.nextOffset !== null && {
      truncated: `This part holds characters ${part.offset}-${part.end} of ${combined.length}. Call bot_artifact_inspect again with action "extract", the same name and pages, and offset: ${part.nextOffset} for the rest (or narrow pages).`,
    }),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function makeStagingDir(): string {
  return fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hypertask-artifact-'));
}

export function sanitizePaths(value: unknown, stagingDir: string): unknown {
  if (typeof value === 'string') {
    const normalized = value.replaceAll('\\', '/');
    const stageNorm = stagingDir.replaceAll('\\', '/');
    if (normalized.toLowerCase().startsWith(stageNorm.toLowerCase())) {
      return path.basename(value);
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(item => sanitizePaths(item, stagingDir));
  }
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sanitizePaths(v, stagingDir)]));
  }
  return value;
}

function summarizeRender(raw: unknown, stagingDir: string): Record<string, unknown> | undefined {
  if (!isRecord(raw)) return undefined;
  const pages = Array.isArray(raw.pages)
    ? raw.pages.filter(isRecord).map(page => ({
        page: page.page,
        file: typeof page.path === 'string' ? path.basename(page.path) : undefined,
        width: page.width,
        height: page.height,
        blank: Boolean(page.blank),
      }))
    : [];
  return {
    ok: raw.ok === true,
    ...(typeof raw.backend === 'string' && { backend: raw.backend }),
    ...(typeof raw.page_count === 'number' && { pageCount: raw.page_count }),
    ...(pages.length ? { pages } : {}),
    ...(typeof raw.error === 'string' && { error: sanitizePaths(raw.error, stagingDir) }),
  };
}

function summarizeVerification(raw: unknown, stagingDir: string): Record<string, unknown> | undefined {
  if (!isRecord(raw)) return undefined;
  return {
    ok: raw.ok === true,
    ...(Array.isArray(raw.checks) && { checks: sanitizePaths(raw.checks, stagingDir) }),
    ...(Array.isArray(raw.warnings) && { warnings: sanitizePaths(raw.warnings, stagingDir) }),
    ...(Array.isArray(raw.errors) && { errors: sanitizePaths(raw.errors, stagingDir) }),
    ...(raw.render !== undefined && { render: summarizeRender(raw.render, stagingDir) }),
    ...(isRecord(raw.inspection) && { inspection: sanitizePaths(raw.inspection, stagingDir) }),
  };
}

function defaultOutputName(args: EditArgsValue): string {
  if (args.outputName) return args.outputName;
  if (args.action === 'merge') {
    const first = args.inputNames![0]!;
    const stem = path.parse(first).name.slice(0, 120);
    return `${stem}-merged.${args.format}`;
  }
  const stem = path.parse(args.inputName!).name.slice(0, 120);
  if (args.action === 'to_csv') {
    const safeSheet = (args.sheet ?? 'sheet').replace(/[^A-Za-z0-9._ -]+/g, '_').trim() || 'sheet';
    return `${stem}.${safeSheet}.csv`;
  }
  if (args.action === 'to_xlsx') return `${stem}.xlsx`;
  if (args.action === 'recalc') return `${stem}-recalculated.xlsx`;
  if (args.action === 'fill') return `${stem}-filled.pdf`;
  if (args.action === 'rotate') return `${stem}-rotated.pdf`;
  if (args.action === 'comments_strip') return `${stem}-clean.docx`;
  if (args.action === 'accept_changes') return `${stem}-accepted.docx`;
  return `${stem}-edited.${args.format}`;
}

function expectedOutputType(args: EditArgsValue): { ext: string; fileType: HyperBotFileType } {
  if (args.action === 'to_csv') return { ext: 'csv', fileType: 'text' };
  if (args.action === 'to_xlsx') return { ext: 'xlsx', fileType: 'xlsx' };
  if (args.format === 'docx' || args.format === 'pdf' || args.format === 'pptx' || args.format === 'xlsx') {
    return { ext: args.format, fileType: args.format };
  }
  return { ext: 'xlsx', fileType: 'xlsx' };
}

function artifactTool<S extends z.ZodType>(
  name: HyperBotArtifactToolName,
  access: HyperBotsAccess,
  description: string,
  schema: S,
  perform: (
    args: z.output<S>,
    signal: AbortSignal,
    fingerprint: string | null | undefined,
    options: HyperBotScopedRunOptions | undefined,
  ) => Promise<unknown>,
  parameters: z.ZodType = schema,
  bind?: HyperBotArtifactTool['bind'],
): HyperBotArtifactTool {
  // Write calls stored before `destination` existed keep the folder they were approved for.
  const stored = hyperBotStoredArgs(schema, access === 'write');
  return {
    name,
    access,
    description,
    parameters: z.toJSONSchema(parameters, { target: 'draft-7', io: 'input' }),
    parse: args => schema.parse(args),
    parseStored: args => stored.parse(args),
    summarize: args => {
      const base = TOOL_LABELS[name];
      if (args && typeof args === 'object') {
        if ('name' in args && typeof args.name === 'string') return `${base} · ${args.name}`;
        if ('outputName' in args && typeof args.outputName === 'string') return `${base} · ${args.outputName}`;
        if ('inputName' in args && typeof args.inputName === 'string') return `${base} · ${args.inputName}`;
        if ('kind' in args && typeof args.kind === 'string') return `${base} · ${args.kind}`;
      }
      return base;
    },
    ...(bind && { bind }),
    async run(args, signal, fingerprint, options) {
      signal.throwIfAborted();
      try {
        return await perform(stored.parse(args), signal, fingerprint, options);
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof HyperBotsToolError) throw error;
        throw new HyperBotsToolError('refused', error instanceof Error ? error.message : 'The artifact operation failed.');
      }
    },
  };
}

/** A file an artifact call reads: from its own folder, or (read-only) a file the owner attached to the request. */
export type ArtifactInput = { name: string; scope: HyperBotFileScope; upload?: HyperBotAttachment };

/**
 * Where a call's input files are found. Files attached to a chat are saved in the bot folder, so a call for a project
 * may read them there (as attached, by digest) without copying them into the project.
 */
export function inputLocator(workspace: HyperBotWorkspace, resolved: HyperBotResolvedScope, uploads: readonly HyperBotAttachment[] = []) {
  const own = new Set(workspace.listScope(resolved.scope).map(file => file.name));
  const attached = new Map(resolved.scope.kind === 'project'
    ? uploads.filter(file => file.botId === resolved.botId && !file.projectId).map(file => [file.name, file] as const)
    : []);
  return {
    names: new Set([...own, ...attached.keys()]) as ReadonlySet<string>,
    locate(name: string): ArtifactInput {
      if (own.has(name)) return { name, scope: resolved.scope };
      const upload = attached.get(name);
      if (upload) return { name, scope: { kind: 'bot', botId: resolved.botId }, upload };
      throw new HyperBotsToolError('refused', `"${name}" was not found in ${resolved.destination}${attached.size ? ' or among the files attached to this chat' : ''}.`);
    },
  };
}

export const inputLabel = (input: ArtifactInput) => input.upload ? `${input.name} (attached to this chat)` : 'files/' + input.name;
const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

/** Reads an input once; an attached file is used only with the contents it was attached with. */
export function readInput(workspace: HyperBotWorkspace, input: ArtifactInput) {
  const bytes = workspace.readInScope(input.scope, input.name, input.upload?.digest);
  return { input, bytes, digest: sha256(bytes) };
}

/** Inputs get the same content checks as uploads before Python opens them (a file may have been placed in the folder directly). */
export async function validateInput(name: string, bytes: Buffer, signal: AbortSignal) {
  try {
    if (hyperBotFileExtension(name) === 'dotx') {
      // A Word template is a Word package with another content type.
      if (!bytes.subarray(0, 4).equals(Buffer.from('PK\x03\x04'))) throw new Error('The file contents do not match its format.');
      await hyperBotValidateContent(bytes, 'docx', signal);
    } else {
      await hyperBotValidateDocument(name, bytes, signal);
    }
  } catch (error) {
    signal.throwIfAborted();
    throw new HyperBotsToolError('refused', `${name}: ${error instanceof Error ? error.message : 'Invalid file contents.'}`);
  }
}

const changedAfterApproval = () =>
  new HyperBotsToolError('refused', 'An input file changed after this call was approved, so nothing was created. Propose the call again.');

function inputsFingerprint(kind: string, resolved: HyperBotResolvedScope, inputs: readonly ArtifactInput[], digests: readonly string[], extra: unknown[]) {
  return createHash('sha256')
    .update(JSON.stringify([kind, resolved.scope, inputs.map((input, index) => [input.name, !!input.upload, digests[index]]), ...extra]))
    .digest('hex');
}

/** Reads the inputs, checks they are the approved ones (when a fingerprint is given), validates and stages them. */
async function stageInputs(
  workspace: HyperBotWorkspace,
  inputs: readonly ArtifactInput[],
  approved: (digests: string[]) => boolean,
  stagingDir: string,
  stagedName: (input: ArtifactInput, index: number) => string,
  signal: AbortSignal,
): Promise<string[]> {
  const read = inputs.map(input => readInput(workspace, input));
  if (!approved(read.map(entry => entry.digest))) throw changedAfterApproval();
  const staged: string[] = [];
  for (const [index, entry] of read.entries()) {
    await validateInput(entry.input.name, entry.bytes, signal);
    const target = path.join(stagingDir, stagedName(entry.input, index));
    fs.writeFileSync(target, entry.bytes, { mode: 0o600 });
    staged.push(target);
  }
  return staged;
}

const isInside = (parent: string, target: string) => {
  const relative = path.relative(parent, target);
  return !!relative && !relative.startsWith('..') && !path.isAbsolute(relative);
};

async function runOptionalVerify(
  bridge: HyperArtifactBridge,
  format: 'docx' | 'pdf' | 'pptx' | 'xlsx',
  artifactPath: string,
  stagingDir: string,
  dpi: number,
  signal: AbortSignal,
  warnings: string[],
): Promise<Record<string, unknown> | undefined> {
  const verifyDir = path.join(stagingDir, 'verify');
  const verified = await bridge.runArtifactCli(
    [format, 'verify', '--input', artifactPath, '--outdir', verifyDir, '--dpi', String(dpi)],
    { cwd: stagingDir, signal },
  );
  if (verified.ok) {
    return summarizeVerification(verified.data, stagingDir);
  }
  if (verified.data) {
    return summarizeVerification(verified.data, stagingDir);
  }
  // If render backend is unavailable (e.g. no Office/LibreOffice), still provide structural inspection.
  warnings.push(`Verification render unavailable: ${verified.error}`);
  const inspected = await bridge.runArtifactCli([format, 'inspect', '--input', artifactPath], {
    cwd: stagingDir,
    signal,
  });
  if (inspected.ok) {
    return {
      ok: true,
      visualReviewPending: true,
      inspection: sanitizePaths(inspected.data, stagingDir),
    };
  }
  return undefined;
}


function editCli(args: EditArgsValue, stagedInputs: string[], outPath: string | undefined, splitDir: string, stagingDir: string): string[] {
  let cliArgs: string[];
  if (args.format === 'docx') {
    if (args.action === 'replace') {
      cliArgs = ['docx', 'edit', '--input', stagedInputs[0]!, '--out', outPath!];
      for (const [oldText, newText] of Object.entries(args.replacements ?? {})) {
        cliArgs.push('--replace', `${oldText}=${newText}`);
      }
      if (args.metadata?.title) cliArgs.push('--title', args.metadata.title);
      if (args.metadata?.author) cliArgs.push('--author', args.metadata.author);
      if (args.metadata?.subject) cliArgs.push('--subject', args.metadata.subject);
    } else if (args.action === 'merge') {
      cliArgs = ['docx', 'merge', ...stagedInputs.flatMap(file => ['--input', file]), '--out', outPath!];
    } else if (args.action === 'comments_strip') {
      cliArgs = ['docx', 'comments', '--input', stagedInputs[0]!, '--strip', '--out', outPath!];
    } else {
      cliArgs = ['docx', 'accept-changes', '--input', stagedInputs[0]!, '--out', outPath!];
    }
  } else if (args.format === 'pdf') {
    if (args.action === 'fill') {
      const dataPath = path.join(stagingDir, 'form-data.json');
      fs.writeFileSync(dataPath, JSON.stringify(args.formData, null, 2), 'utf8');
      cliArgs = ['pdf', 'fill', '--input', stagedInputs[0]!, '--data', dataPath, '--out', outPath!];
      if (args.flatten) cliArgs.push('--flatten');
    } else if (args.action === 'merge') {
      cliArgs = ['pdf', 'merge', ...stagedInputs.flatMap(file => ['--input', file]), '--out', outPath!];
    } else if (args.action === 'split') {
      cliArgs = ['pdf', 'split', '--input', stagedInputs[0]!, '--outdir', splitDir];
      if (args.pages) cliArgs.push('--pages', args.pages);
    } else {
      cliArgs = ['pdf', 'rotate', '--input', stagedInputs[0]!, '--degrees', String(args.degrees!), '--out', outPath!];
      if (args.pages) cliArgs.push('--pages', args.pages);
    }
  } else if (args.format === 'pptx') {
    if (args.action === 'replace') {
      cliArgs = ['pptx', 'edit', '--input', stagedInputs[0]!, '--out', outPath!];
      for (const [oldText, newText] of Object.entries(args.replacements ?? {})) {
        cliArgs.push('--replace', `${oldText}=${newText}`);
      }
      for (const note of args.notes ?? []) {
        cliArgs.push('--notes', `${note.slide}=${note.text}`);
      }
    } else if (args.action === 'add_slides') {
      const slidesPath = path.join(stagingDir, 'slides.json');
      fs.writeFileSync(slidesPath, JSON.stringify({ slides: args.slides }, null, 2), 'utf8');
      cliArgs = ['pptx', 'add', '--input', stagedInputs[0]!, '--spec', slidesPath, '--out', outPath!];
      if (args.before !== undefined) cliArgs.push('--before', String(args.before));
    } else {
      cliArgs = ['pptx', 'delete', '--input', stagedInputs[0]!, '--slides', args.slideIndices!.join(','), '--out', outPath!];
    }
  } else if (args.format === 'xlsx') {
    if (args.action === 'xlsx_ops') {
      const opsPath = path.join(stagingDir, 'ops.json');
      fs.writeFileSync(opsPath, JSON.stringify(args.operations, null, 2), 'utf8');
      cliArgs = ['xlsx', 'edit', '--input', stagedInputs[0]!, '--ops', opsPath, '--out', outPath!];
    } else if (args.action === 'recalc') {
      cliArgs = ['xlsx', 'recalc', '--input', stagedInputs[0]!, '--out', outPath!];
    } else {
      cliArgs = ['xlsx', 'to-csv', '--input', stagedInputs[0]!, '--sheet', args.sheet!, '--out', outPath!];
    }
  } else {
    cliArgs = ['csv', 'to-xlsx', '--input', stagedInputs[0]!, '--out', outPath!];
    if (args.sheet) cliArgs.push('--sheet', args.sheet);
  }
  return cliArgs;
}

export function hyperBotArtifactTools(
  workspace: HyperBotWorkspace,
  bridge: HyperArtifactBridge,
  resolveProject?: HyperBotProjectResolver,
  /** The account's saved templates (bot_artifact_create templateId); absent in sessions without a template store. */
  templates?: HyperBotArtifactTemplates,
): HyperBotArtifactTool[] {
  const storedCreate = hyperBotStoredArgs(CreateArgs, true);
  const storedEdit = hyperBotStoredArgs(EditArgs, true);
  const resolveScopeOrThrow = async (
    args: { projectId?: string; storageScope?: 'project' | 'bot'; destination?: 'bot' | 'project' },
    options?: HyperBotScopedRunOptions,
  ) => {
    if (!options?.botId) {
      throw new HyperBotsToolError('refused', 'The bot folder is unavailable.');
    }
    // A write uses only the folder it names; a read may follow the run's project context.
    return hyperBotResolveFileScope(options.botId, args, args.destination ? undefined : options.projectId, resolveProject);
  };

  /** A saved template's reference, read once per plan; its digest is part of the approval fingerprint. */
  const savedTemplate = (templateId: string, format: CreateArgsValue['format']) => {
    if (!templates) throw new HyperBotsToolError('refused', 'Saved templates are unavailable in this session.');
    let saved: ReturnType<HyperBotArtifactTemplates['reference']>;
    try { saved = templates.reference(templateId); } catch (error) {
      throw new HyperBotsToolError('refused', error instanceof Error ? error.message : 'The saved template could not be read.');
    }
    if (!TEMPLATE_EXTENSIONS[format].includes(saved.info.extension)) {
      throw new HyperBotsToolError('refused', `"${saved.info.name}" is a .${saved.info.extension} template; use it for ${saved.info.formats.join(' or ')} files.`);
    }
    return saved;
  };

  /** What a create call reads and writes, shared by its approval and its run. */
  const createPlan = (args: CreateArgsValue, resolved: HyperBotResolvedScope, uploads?: readonly HyperBotAttachment[]) => {
    const cleanName = hyperBotValidateArtifactFileName(args.name, { allowedExtensions: [args.format], label: 'Output file' });
    const locator = inputLocator(workspace, resolved, uploads);
    // Pre-flight spec safety checks before spawning Python.
    let images: string[] = [];
    if (args.format === 'xlsx') {
      hyperBotValidateWorkbookSpecFormulas(args.spec);
    } else {
      images = hyperBotValidateArtifactImagePaths(args.spec, locator.names);
    }
    const template = args.templateName
      ? locator.locate(hyperBotValidateArtifactFileName(args.templateName, { allowedExtensions: TEMPLATE_EXTENSIONS[args.format], label: 'Template file' }))
      : undefined;
    const saved = args.templateId ? savedTemplate(args.templateId, args.format) : undefined;
    const inputs = [...(template ? [template] : []), ...images.map(name => locator.locate(name))];
    const card: HyperBotsCardRow[] = [
      { label: 'Create', value: 'files/' + cleanName },
      { label: 'Format', value: args.format.toUpperCase() },
      ...(template ? [{ label: 'Template', value: inputLabel(template) }] : []),
      ...(saved ? [{ label: 'Template', value: `Saved template · ${saved.info.name} (${saved.info.templateId})` }] : []),
      ...(images.length ? [{ label: 'Images', value: inputs.slice(template ? 1 : 0).map(inputLabel).join(', ') }] : []),
    ];
    // The project and the saved template are approved by the names the card shows: a rename after approval is refused.
    const fingerprint = (digests: readonly string[]) => inputsFingerprint('artifact-create', resolved, inputs, digests,
      [cleanName, args.format, resolved.project?.name ?? null, ...(saved ? [saved.info.templateId, saved.info.name, saved.digest] : [])]);
    return { cleanName, template, saved, inputs, card, fingerprint };
  };

  /** What an edit call reads and writes, shared by its approval and its run. */
  const editPlan = (args: EditArgsValue, resolved: HyperBotResolvedScope, uploads?: readonly HyperBotAttachment[]) => {
    const names = args.action === 'merge' ? args.inputNames! : [args.inputName!];
    for (const input of names) hyperBotValidateArtifactFileName(input, { allowedExtensions: [args.format], label: 'Input file' });
    const locator = inputLocator(workspace, resolved, uploads);
    const inputs = names.map(name => locator.locate(name));
    const images = args.action === 'add_slides'
      ? hyperBotValidateArtifactImagePaths({ slides: args.slides }, locator.names).map(name => locator.locate(name))
      : [];
    const outputLabel = args.action === 'split' ? `Multiple split PDFs from ${args.inputName}` : defaultOutputName(args);
    const card: HyperBotsCardRow[] = [
      { label: 'Action', value: `${args.format.toUpperCase()} · ${args.action}` },
      { label: inputs.length > 1 ? 'Inputs' : 'Input', value: inputs.map(inputLabel).join(', ') },
      { label: 'Output', value: args.action === 'split' ? outputLabel : 'files/' + outputLabel },
    ];
    if (images.length) card.push({ label: 'Images', value: images.map(inputLabel).join(', ') });
    if (args.pages) card.push({ label: 'Pages', value: args.pages });
    if (args.degrees !== undefined) card.push({ label: 'Rotate', value: `${args.degrees}°` });
    if (args.sheet) card.push({ label: 'Sheet', value: args.sheet });
    if (args.flatten) card.push({ label: 'Flatten form', value: 'Yes' });
    const all = [...inputs, ...images];
    const fingerprint = (digests: readonly string[]) => inputsFingerprint('artifact-edit', resolved, all, digests, [args.format, args.action, outputLabel]);
    return { inputs, images, all, outputLabel, card, fingerprint };
  };

  const writeBinding = (resolved: HyperBotResolvedScope, fingerprint: string, card: HyperBotsCardRow[]): HyperBotsBinding => ({
    destination: resolved.destination,
    fingerprint,
    card,
    newFilesOnly: true,
    ...(resolved.scope.kind === 'project' && { projectWrite: true as const }),
  });

  const bindCreate: NonNullable<HyperBotArtifactTool['bind']> = async (rawArgs, signal, botId, context) => {
    signal.throwIfAborted();
    if (!botId) throw new Error('The bot folder is unavailable.');
    const args = storedCreate.parse(rawArgs);
    const resolved = await hyperBotResolveFileScope(botId, args, undefined, resolveProject);
    const plan = createPlan(args, resolved, context?.uploads);
    return writeBinding(resolved, plan.fingerprint(plan.inputs.map(input => readInput(workspace, input).digest)), plan.card);
  };

  const bindEdit: NonNullable<HyperBotArtifactTool['bind']> = async (rawArgs, signal, botId, context) => {
    signal.throwIfAborted();
    if (!botId) throw new Error('The bot folder is unavailable.');
    const args = storedEdit.parse(rawArgs);
    const resolved = await hyperBotResolveFileScope(botId, args, undefined, resolveProject);
    const plan = editPlan(args, resolved, context?.uploads);
    return writeBinding(resolved, plan.fingerprint(plan.all.map(input => readInput(workspace, input).digest)), plan.card);
  };

  const bindRead: NonNullable<HyperBotArtifactTool['bind']> = async (rawArgs, signal, botId) => {
    signal.throwIfAborted();
    if (!botId) throw new Error('The bot folder is unavailable.');
    const args = InspectArgs.parse(rawArgs);
    return hyperBotScopeBinding(await hyperBotResolveFileScope(botId, args, undefined, resolveProject), 'read');
  };

  return [
    artifactTool(
      'bot_artifact_schema',
      'read',
      'Return the strict JSON Schema for an Artifact Runtime spec ("document", "pdf", "presentation", or "spreadsheet"). Call this before bot_artifact_create when crafting rich styled specs so every field name is exact.',
      SchemaArgs,
      async ({ kind }, signal) => {
        const result = await bridge.getSchema(kind as HyperArtifactSchemaKind, signal);
        if (!result.ok) {
          throw new HyperBotsToolError('refused', result.error);
        }
        return { kind: result.kind, schema: result.schema };
      },
    ),

    artifactTool(
      'bot_artifact_create',
      'write',
      'Create a polished, styled Word (.docx), PDF (.pdf), PowerPoint (.pptx), or Excel (.xlsx) file from a structured Artifact Runtime JSON spec (with covers, tables, charts, formulas, themes, optional template inheritance, recalculation, and verification). Always set destination: "project" with the projectId (from hypertask_list_projects) for a file that belongs to a HyperTask project, or "bot" for your bot folder. A template or image may also be a file the owner attached to this chat. To match a saved template, pass its templateId from bot_artifact_template_list instead of templateName.',
      CreateArgs,
      async (args, signal, fingerprint, options) => {
        const resolved = await resolveScopeOrThrow(args, options);
        const plan = createPlan(args, resolved, options?.uploads);
        const { cleanName, template } = plan;

        const stagingDir = makeStagingDir();
        const warnings: string[] = [];
        try {
          const staged = await stageInputs(workspace, plan.inputs, digests => !fingerprint || plan.fingerprint(digests) === fingerprint,
            stagingDir, input => input === template ? `template-${input.name}` : input.name, signal);
          let templatePath = template ? staged[0] : undefined;
          if (plan.saved) {
            // The saved reference gets the same content checks as any input before Python opens it.
            const savedName = `saved-template.${plan.saved.info.extension}`;
            await validateInput(savedName, plan.saved.bytes, signal);
            templatePath = path.join(stagingDir, savedName);
            fs.writeFileSync(templatePath, plan.saved.bytes, { mode: 0o600 });
          }

          const specPath = path.join(stagingDir, 'spec.json');
          const outPath = path.join(stagingDir, cleanName);
          fs.writeFileSync(specPath, JSON.stringify(args.spec, null, 2), 'utf8');

          const dpi = args.dpi ?? 144;
          const cliArgs = [args.format, 'create', '--spec', specPath, '--out', outPath];
          if (templatePath) cliArgs.push('--template', templatePath);
          if (args.render) {
            cliArgs.push('--render', '--render-dir', path.join(stagingDir, 'render'), '--dpi', String(dpi));
          }

          const created = await bridge.runArtifactCli(cliArgs, { cwd: stagingDir, signal });
          if (!created.ok) {
            const detail = created.details ? ` Details: ${JSON.stringify(created.details).slice(0, 1000)}` : '';
            throw new HyperBotsToolError('refused', `${created.error}${detail}`);
          }

          let finalPath = outPath;
          let recalcSummary: Record<string, unknown> | undefined;
          if (args.format === 'xlsx' && args.recalc) {
            const recalcPath = path.join(stagingDir, 'recalculated.xlsx');
            const recalc = await bridge.runArtifactCli(['xlsx', 'recalc', '--input', finalPath, '--out', recalcPath], {
              cwd: stagingDir,
              signal,
            });
            if (recalc.ok && fs.existsSync(recalcPath)) {
              finalPath = recalcPath;
              recalcSummary = {
                ok: true,
                ...(typeof recalc.data.backend === 'string' && { backend: recalc.data.backend }),
              };
            } else {
              warnings.push(`Workbook recalculation skipped: ${recalc.ok ? 'no recalculated output' : recalc.error}`);
            }
          }

          const verification = args.verify !== false
            ? await runOptionalVerify(bridge, args.format, finalPath, stagingDir, dpi, signal, warnings)
            : undefined;

          const bytes = fs.readFileSync(finalPath);
          hyperBotValidateArtifactSize(bytes);
          await hyperBotValidateDocument(cleanName, bytes, signal);
          // Just before saving: the project keeps its approved name, and a saved template is still the approved one.
          await hyperBotConfirmScope(resolved, resolveProject, { sameName: true });
          if (plan.saved) {
            const now = savedTemplate(plan.saved.info.templateId, args.format);
            if (now.digest !== plan.saved.digest || now.info.name !== plan.saved.info.name) {
              throw new HyperBotsToolError('refused', `The saved template "${plan.saved.info.name}" changed after this call was approved, so nothing was saved. Propose the call again.`);
            }
          }
          signal.throwIfAborted();
          options?.beforeFileWrite?.();

          const saved = workspace.createInScope(resolved.scope, cleanName, bytes, args.format, {
            botId: resolved.botId,
            projectName: resolved.project?.name,
          });

          const renderSummary = summarizeRender(created.data.render, stagingDir);
          if (Array.isArray(created.data.warnings)) {
            for (const warning of created.data.warnings) {
              warnings.push(typeof warning === 'string' ? warning : JSON.stringify(sanitizePaths(warning, stagingDir)));
            }
          }

          return {
            file: saved,
            ...(recalcSummary && { recalc: recalcSummary }),
            ...(renderSummary && { render: renderSummary }),
            ...(verification && { verification }),
            warnings,
          };
        } finally {
          try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
        }
      },
      CreateArgsParameters,
      bindCreate,
    ),

    artifactTool(
      'bot_artifact_edit',
      'write',
      'Edit or transform existing Office, PDF, or CSV files into new files: Word (replace text/metadata, merge, strip comments, accept tracked changes), PDF (fill/flatten AcroForms, merge, split, rotate), PowerPoint (replace text/notes, add/delete slides), Excel (structured cell/sheet ops, recalc, to_csv), and CSV (to_xlsx). Always set destination: "project" with projectId to read and save in a project\'s files folder, or "bot" for your bot folder. An input may also be a file the owner attached to this chat.',
      EditArgs,
      async (args, signal, fingerprint, options) => {
        const resolved = await resolveScopeOrThrow(args, options);
        const plan = editPlan(args, resolved, options?.uploads);

        const { ext: expectedExt, fileType } = expectedOutputType(args);
        const targetOutputName = args.action === 'split'
          ? undefined
          : hyperBotValidateArtifactFileName(defaultOutputName(args), {
              allowedExtensions: [expectedExt],
              label: 'Output file',
            });

        if (args.action === 'xlsx_ops') {
          hyperBotValidateXlsxOpsFormulas(args.operations);
        }

        const stagingDir = makeStagingDir();
        const warnings: string[] = [];
        try {
          const staged = await stageInputs(workspace, plan.all, digests => !fingerprint || plan.fingerprint(digests) === fingerprint,
            stagingDir, (input, index) => index < plan.inputs.length ? `in-${index}-${input.name}` : input.name, signal);
          const stagedInputs = staged.slice(0, plan.inputs.length);

          const outPath = targetOutputName ? path.join(stagingDir, `out-${targetOutputName}`) : undefined;
          const splitDir = path.join(stagingDir, 'split');
          const cliArgs = editCli(args, stagedInputs, outPath, splitDir, stagingDir);

          const edited = await bridge.runArtifactCli(cliArgs, { cwd: stagingDir, signal });
          if (!edited.ok) {
            const detail = edited.details ? ` Details: ${JSON.stringify(edited.details).slice(0, 1000)}` : '';
            throw new HyperBotsToolError('refused', `${edited.error}${detail}`);
          }

          if (args.action === 'split') {
            const splitEntries = Array.isArray(edited.data.files) ? edited.data.files.filter(isRecord) : [];
            const sourceStem = path.parse(args.inputName!).name.slice(0, 100);
            // The parts are checked by size first: the folder must hold all of them before any is read into memory.
            const parts = splitEntries.flatMap((entry, idx) => {
              const filePath = typeof entry.path === 'string' ? path.resolve(stagingDir, entry.path) : '';
              const stat = filePath && isInside(stagingDir, filePath) ? fs.lstatSync(filePath, { throwIfNoEntry: false }) : undefined;
              if (!stat?.isFile()) return [];
              hyperBotValidateArtifactSize(stat.size);
              const rawName = path.basename(filePath).replace(/^in-0-/, '');
              const name = hyperBotValidateArtifactFileName(
                rawName.endsWith('.pdf') ? rawName : `${sourceStem}-part-${idx + 1}.pdf`,
                { allowedExtensions: ['pdf'], label: 'Split PDF' },
              );
              return [{ name, filePath, size: stat.size }];
            });
            if (!parts.length) {
              throw new HyperBotsToolError('refused', 'PDF split produced no output files.');
            }
            workspace.assertCapacity(resolved.scope, parts.length, parts.reduce((total, part) => total + part.size, 0));
            const prepared: { name: string; bytes: Buffer }[] = [];
            for (const part of parts) {
              const bytes = fs.readFileSync(part.filePath);
              hyperBotValidateArtifactSize(bytes);
              await hyperBotValidateDocument(part.name, bytes, signal);
              prepared.push({ name: part.name, bytes });
            }
            await hyperBotConfirmScope(resolved, resolveProject);
            signal.throwIfAborted();
            options?.beforeFileWrite?.();
            // One save call keeps the split atomic: a failed part rolls back the parts already written.
            const savedFiles: HyperBotAttachment[] = workspace.saveInScope([resolved.scope], prepared.map(item => ({
              name: item.name,
              bytes: item.bytes,
              type: 'pdf' as const,
              digest: sha256(item.bytes),
            })), { botId: resolved.botId, projectName: resolved.project?.name });
            return {
              file: savedFiles[0],
              files: savedFiles,
              fileCount: savedFiles.length,
              ...(savedFiles.length > HYPER_BOT_REPLY_ATTACHMENTS && {
                note: `All ${savedFiles.length} parts were saved in ${resolved.destination}; your reply attaches the first ${HYPER_BOT_REPLY_ATTACHMENTS}.`,
              }),
              warnings,
            };
          }

          let bytes = fs.readFileSync(outPath!);
          if (args.action === 'to_csv') {
            bytes = Buffer.from(hyperBotSafeCsv(bytes.toString('utf8')), 'utf8');
          }
          hyperBotValidateArtifactSize(bytes);
          await hyperBotValidateDocument(targetOutputName!, bytes, signal);
          await hyperBotConfirmScope(resolved, resolveProject);
          signal.throwIfAborted();
          options?.beforeFileWrite?.();

          const saved = workspace.createInScope(resolved.scope, targetOutputName!, bytes, fileType, {
            botId: resolved.botId,
            projectName: resolved.project?.name,
          });

          const verification = args.verify && fileType !== 'text'
            ? await runOptionalVerify(bridge, fileType as 'docx' | 'pdf' | 'pptx' | 'xlsx', outPath!, stagingDir, 144, signal, warnings)
            : undefined;

          return {
            file: saved,
            result: sanitizePaths(edited.data, stagingDir),
            ...(verification && { verification }),
            warnings,
          };
        } finally {
          try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
        }
      },
      EditArgsParameters,
      bindEdit,
    ),

    artifactTool(
      'bot_artifact_inspect',
      'read',
      'Deeply inspect a workspace Word, PDF, PowerPoint, Excel, CSV, or image file (in your bot folder, a project\'s files folder with projectId, or attached to this chat): structure/formulas/overflow/AcroForm fields ("inspect"), design theme/palette ("theme"), structural + visual verification ("verify"), page/slide rendering ("render"), Word comments ("comments"), PDF page text extraction ("extract"), or CSV column profiling ("csv_summarize"). A long "extract" result comes in parts: when nextOffset is not null, call again with the same name and pages and offset: nextOffset. A result too large for one reply has its longest fields shortened; use pages to inspect less at once.',
      InspectArgs,
      async (args, signal, _fingerprint, options) => {
        const resolved = await resolveScopeOrThrow(args, options);
        const cleanName = hyperBotValidateArtifactFileName(args.name, {
          allowedExtensions: HYPER_ARTIFACT_INSPECT_FORMATS,
          label: 'Input file',
        });
        const ext = hyperBotFileExtension(cleanName);
        const input = inputLocator(workspace, resolved, options?.uploads).locate(cleanName);

        const stagingDir = makeStagingDir();
        try {
          const [staged] = await stageInputs(workspace, [input], () => true, stagingDir, entry => entry.name, signal);
          const dpi = args.dpi ?? 144;
          let cliArgs: string[];

          if (args.action === 'csv_summarize') {
            if (ext !== 'csv') throw new HyperBotsToolError('refused', 'csv_summarize requires a .csv file.');
            cliArgs = ['csv', 'summarize', '--input', staged!];
            if (args.rows !== undefined) cliArgs.push('--rows', String(args.rows));
          } else if (args.action === 'comments') {
            if (ext !== 'docx') throw new HyperBotsToolError('refused', 'comments inspection requires a .docx file.');
            cliArgs = ['docx', 'comments', '--input', staged!];
          } else if (args.action === 'extract') {
            if (ext !== 'pdf') throw new HyperBotsToolError('refused', 'extract requires a .pdf file.');
            cliArgs = ['pdf', 'extract', '--input', staged!];
            if (args.pages) cliArgs.push('--pages', args.pages);
          } else if (args.action === 'theme') {
            const group = ['docx', 'pdf', 'pptx', 'xlsx'].includes(ext) ? ext : 'pdf';
            cliArgs = [group, 'theme', '--input', staged!];
          } else {
            if (!['docx', 'pdf', 'pptx', 'xlsx'].includes(ext)) {
              throw new HyperBotsToolError('refused', `Action "${args.action}" requires a .docx, .pdf, .pptx, or .xlsx file.`);
            }
            cliArgs = [ext, args.action, '--input', staged!];
            if (args.action === 'render' || args.action === 'verify') {
              cliArgs.push('--outdir', path.join(stagingDir, args.action), '--dpi', String(dpi));
            }
          }

          const res = await bridge.runArtifactCli(cliArgs, { cwd: stagingDir, signal });
          if (!res.ok) {
            if (args.action === 'verify' && res.data) {
              return {
                name: cleanName,
                action: args.action,
                ...summarizeVerification(res.data, stagingDir),
                ...(resolved.project && { projectId: resolved.project.id, projectName: resolved.project.name }),
              };
            }
            throw new HyperBotsToolError('refused', res.error);
          }

          const payload = args.action === 'render'
            ? summarizeRender(res.data, stagingDir)
            : args.action === 'verify'
              ? summarizeVerification(res.data, stagingDir)
              : args.action === 'extract'
                ? extractPart(sanitizePaths(res.data, stagingDir), args.offset ?? 0, args.maxChars ?? HYPER_BOTS_TEXT_PART_MAX)
                : sanitizePaths(res.data, stagingDir);

          return {
            name: cleanName,
            action: args.action,
            result: payload,
            ...(resolved.project && { projectId: resolved.project.id, projectName: resolved.project.name }),
          };
        } finally {
          try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
        }
      },
      InspectArgs,
      bindRead,
    ),
  ];
}
