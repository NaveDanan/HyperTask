// Sandboxed Hyper-Bot tools backed by the vendored Artifact Runtime Python CLI.
// Artifact Runtime: Copyright (c) 2026 Artifact Runtime Contributors, MIT License.
// See resources/assets/licenses/Artifact-Runtime-MIT.txt.
import { createHash } from 'node:crypto';
import { hyperOfficeReplaceSummary, hyperRewriteOffice } from './HyperOfficeRewrite';
import { hyperWordReview } from './HyperWordReview';
import { hyperWordPages } from './HyperWordPages';
import { hyperBotLinePage, type HyperBotOfficeLine } from './HyperBotWordIntent';
import { hyperAgentEscapeJson } from './HyperAgentOutput';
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

/** bot_artifact_edit formats whose `replace` may start from a saved template's reference (an exact copy of the package). */
const SAVED_EDIT_FORMATS = ['docx', 'pptx'] as const;
type SavedEditFormat = typeof SAVED_EDIT_FORMATS[number];
const isSavedEditFormat = (format: string): format is SavedEditFormat => (SAVED_EDIT_FORMATS as readonly string[]).includes(format);
/** Where a saved template is read from (the approval's destination for a read of one). */
const SAVED_TEMPLATES = 'Saved file templates (this account)';

const EDIT_ACTIONS_BY_FORMAT: Record<(typeof HYPER_ARTIFACT_EDIT_FORMATS)[number], readonly string[]> = {
  docx: ['rewrite', 'replace', 'merge', 'comments_strip', 'accept_changes'],
  pdf: ['fill', 'merge', 'split', 'rotate'],
  pptx: ['rewrite', 'replace', 'add_slides', 'delete_slides'],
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

const HyperReplacementKey = z.string().min(1).max(4000);
const HyperReplacementValue = z.string().max(4000);
const HyperReplacementRecord = z.record(HyperReplacementKey, HyperReplacementValue);
const hyperReplacementJsonSchema = z.toJSONSchema(HyperReplacementRecord, { target: 'draft-7' });
delete hyperReplacementJsonSchema.$schema;
/** Zod records skip __proto__ entirely. Validate it separately and retain every literal key as an own data property. */
const HyperReplacementMap = z.unknown().superRefine((raw, ctx) => {
  const parsed = HyperReplacementRecord.safeParse(raw);
  if (!parsed.success) for (const issue of parsed.error.issues) ctx.addIssue({ ...issue });
  if (isRecord(raw) && Object.prototype.hasOwnProperty.call(raw, '__proto__')) {
    const value = HyperReplacementValue.safeParse(raw['__proto__']);
    if (!value.success) for (const issue of value.error.issues) ctx.addIssue({ ...issue, path: ['__proto__', ...issue.path] });
  }
}).transform(raw => Object.fromEntries(Object.entries(raw as Record<string, string>))).meta(hyperReplacementJsonSchema);

/** One whole line of a Word or PowerPoint file set by its position, for identical lines that need different texts (N7). */
const HyperLineEdit = z.strictObject({
  id: z.string().regex(/^b[1-9][0-9]{0,5}$/)
    .describe('The line id, for example "b4", from repeatedLines of bot_artifact_inspect action "extract" or from a replace result.'),
  text: z.string().min(1).max(4000).describe('The whole new text of that line, on one line.'),
});

const EditArgsParameters = z.strictObject({
  format: z.enum(HYPER_ARTIFACT_EDIT_FORMATS),
  action: z.enum([
    'rewrite',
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
  inputName: HyperBotFileName.optional()
    .describe('The original file: in your bot folder, the project files folder (with projectId), or attached to this chat. It is never changed.'),
  inputNames: z.array(HyperBotFileName).min(2).max(12).optional(),
  templateId: HyperBotArtifactTemplateId.optional()
    .describe('rewrite or replace on docx/pptx: start from a saved template (bot_artifact_template_list) instead of inputName. Managed rewrite preserves the reference structure and validates the requested text changes before saving.'),
  outputName: HyperBotFileName.optional()
    .describe('A new file name for the result; the original stays unchanged.'),
  replacements: HyperReplacementMap.optional()
    .describe('replace: exact current text (copied from bot_artifact_inspect action "extract", each key within one line) mapped to its new text. Only matched text changes; every key must be found or the call fails. A key changes every place it appears.'),
  edits: z.array(HyperLineEdit).max(200).optional()
    .describe('replace on docx/pptx only: set whole lines by id, for identical lines that need different texts (for example two "PHONE NUMBER" lines, one per person). Take the ids from repeatedLines of bot_artifact_inspect action "extract" on the same source; ids follow the order of the extract. Can be combined with replacements for the other text; no replacement key may appear in an edits text.'),
  parts: z.array(z.string().min(1).max(200).regex(/^(?:word|ppt)\/[^\\\u0000]+\.xml$/)).min(1).max(200).optional()
    .describe('replace on docx/pptx only: exact package part names from extract labels, for example word/document.xml or ppt/slides/slide2.xml. Limit edits to these parts so identical text in other slides, headers, notes or masters stays unchanged.'),
  metadata: z.strictObject({
    title: z.string().max(300).optional(),
    author: z.string().max(200).optional(),
    subject: z.string().max(300).optional(),
  }).optional().describe('Word document properties only, when the owner explicitly requests metadata changes. To change the visible title or a heading, use replacements; leave metadata omitted.'),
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
  storageScope: z.enum(['bot', 'project']).optional()
    .describe('Optional compatibility alias copied from read tools. If present it must equal destination; destination is still required.'),
  ...HyperBotDestinationFields,
});

/**
 * An output name written without its extension ("Letter to Mia Stone") gets the one the action writes, before the
 * owner approves it, so the card shows the saved name and the call does not fail for a missing ".docx". Only a name
 * with no extension at all, or a dot inside a word or name ("Mr. Stone"), is completed.
 */
function withOutputExtension<T extends { outputName?: string; action: string; format: string }>(args: T): T {
  if (!args.outputName || args.action === 'split') return args;
  const ext = hyperBotFileExtension(args.outputName);
  if (ext && /^[a-z0-9]{1,5}$/.test(ext)) return args;
  const named = `${args.outputName}.${expectedOutputType(args as unknown as EditArgsValue).ext}`;
  return HyperBotFileName.safeParse(named).success ? { ...args, outputName: named } : args;
}

const EditArgs = EditArgsParameters.transform(withOutputExtension).superRefine((args, ctx) => {
  hyperBotCheckDestination(args, ctx);
  if (args.storageScope !== undefined && args.storageScope !== args.destination) {
    ctx.addIssue({ code: 'custom', path: ['storageScope'], message: 'storageScope must match destination. Use destination to choose where the file is saved.' });
  }
  if (args.parts && (args.action !== 'replace' || !isSavedEditFormat(args.format) || !args.replacements || !Object.keys(args.replacements).length)) {
    ctx.addIssue({ code: 'custom', path: ['parts'], message: 'parts requires text replacements on docx or pptx.' });
  }
  if (args.parts?.some(part => !part.startsWith(args.format === 'docx' ? 'word/' : 'ppt/') || part.split('/').some(piece => piece === '..' || piece === '.'))) {
    ctx.addIssue({ code: 'custom', path: ['parts'], message: 'parts must name XML parts in the selected document format.' });
  }
  const allowedActions = EDIT_ACTIONS_BY_FORMAT[args.format];
  if (!allowedActions.includes(args.action)) {
    ctx.addIssue({
      code: 'custom',
      path: ['action'],
      message: `Action "${args.action}" is not supported for .${args.format}. Supported: ${allowedActions.join(', ')}.`,
    });
    return;
  }

  if (args.templateId !== undefined) {
    if (!['rewrite', 'replace'].includes(args.action) || !isSavedEditFormat(args.format)) {
      ctx.addIssue({ code: 'custom', path: ['templateId'], message: 'templateId is only for action "rewrite" or "replace" on docx or pptx. To create new content in a saved template\'s style, use bot_artifact_create with templateId.' });
    }
    if (args.inputName !== undefined || args.inputNames !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['templateId'], message: 'Use inputName (a file) or templateId (a saved template), not both.' });
    }
  } else if (args.action === 'merge') {
    if (!args.inputNames?.length) {
      ctx.addIssue({ code: 'custom', path: ['inputNames'], message: 'merge requires inputNames with at least 2 files.' });
    }
  } else if (!args.inputName) {
    const saved = ['rewrite', 'replace'].includes(args.action) && isSavedEditFormat(args.format) ? ' (or templateId for a saved template)' : '';
    ctx.addIssue({ code: 'custom', path: ['inputName'], message: `${args.action} requires inputName${saved}.` });
  }

  if (args.edits?.length) {
    if (args.action !== 'replace' || !isSavedEditFormat(args.format)) {
      ctx.addIssue({ code: 'custom', path: ['edits'], message: 'edits sets lines by id with action "replace" on docx or pptx only.' });
    }
    const ids = args.edits.map(line => line.id);
    const repeated = ids.filter((id, index) => ids.indexOf(id) !== index);
    if (repeated.length) ctx.addIssue({ code: 'custom', path: ['edits'], message: `Each line id may appear once in edits: ${[...new Set(repeated)].join(', ')}.` });
    for (const [index, line] of args.edits.entries()) {
      // The runtime refuses breaks, tabs and blank text in a line; say so before the owner approves.
      if (!line.text.trim() || /[\u0000-\u001f]/.test(line.text)) {
        ctx.addIssue({ code: 'custom', path: ['edits', index, 'text'], message: `The text for ${line.id} must be one nonblank line, without line breaks or tabs.` });
      }
      // Replacements run after the line edits, so a key inside a line's new text would change it again.
      const key = Object.keys(args.replacements ?? {}).find(old => line.text.includes(old));
      if (key !== undefined) ctx.addIssue({ code: 'custom', path: ['edits', index, 'text'], message: `The text for ${line.id} contains the replacement key ${JSON.stringify(key)}, which would change it again. Write that line's final text in edits and leave it out of replacements.` });
    }
  }
  if (args.action === 'rewrite' && (args.replacements || args.edits?.length || args.metadata || args.notes || args.parts || args.operations || args.slides || args.inputNames)) {
    ctx.addIssue({code:'custom',path:['action'],message:'Managed rewrite reads the original owner request. Supply only format, source, outputName and destination; omit replacements, metadata, notes and other edit operations.'});
  }
  if (args.action === 'replace') {
    const hasReplacements = Boolean(args.replacements && Object.keys(args.replacements).length > 0);
    const hasMetadata = Boolean(args.metadata && Object.values(args.metadata).some(Boolean));
    const hasNotes = Boolean(args.notes?.length);
    const hasEdits = Boolean(args.edits?.length);
    if (args.format === 'docx' && !hasReplacements && !hasMetadata && !hasEdits) {
      ctx.addIssue({ code: 'custom', path: ['replacements'], message: 'docx replace requires replacements, edits or metadata.' });
    }
    if (args.format === 'pptx' && !hasReplacements && !hasNotes && !hasEdits) {
      ctx.addIssue({ code: 'custom', path: ['replacements'], message: 'pptx replace requires replacements, edits or notes.' });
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
  name: HyperBotFileName.optional()
    .describe('The file: in your bot folder, a project\'s files folder (with projectId), or attached to this chat.'),
  templateId: HyperBotArtifactTemplateId.optional()
    .describe('Instead of name: a saved .docx or .pptx template from bot_artifact_template_list, read-only (for example "extract" its exact text before bot_artifact_edit replace with templateId).'),
  action: z.enum(['inspect', 'theme', 'verify', 'render', 'comments', 'extract', 'csv_summarize']).default('inspect'),
  pages: z.string().trim().min(1).max(200).optional(),
  rows: z.int().min(1).max(100).optional(),
  dpi: z.int().min(72).max(200).optional(),
  offset: z.int().min(0).max(100_000_000).optional()
    .describe('extract only: character offset into the extracted text. A long extraction comes in parts; pass the nextOffset of the previous result (with the same name or templateId, and pages) to read the next part.'),
  maxChars: z.int().min(1_000).max(HYPER_BOTS_TEXT_PART_MAX).optional()
    .describe(`extract only: largest part of the extracted text to return (default and maximum ${HYPER_BOTS_TEXT_PART_MAX} characters).`),
  lineOffset: z.int().min(0).max(100_000).optional()
    .describe('extract of a Word or PowerPoint file only: where its list of lines with ids starts. Pass the nextLineOffset of the previous result to get the next lines.'),
  ...HyperBotScopeFields,
}).superRefine((args, ctx) => {
  if (args.action !== 'extract' && (args.offset !== undefined || args.maxChars !== undefined || args.lineOffset !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['offset'], message: 'offset, maxChars and lineOffset apply to action "extract" only.' });
  }
  if ((args.name === undefined) === (args.templateId === undefined)) {
    ctx.addIssue({ code: 'custom', path: ['name'], message: 'Pass name (a file) or templateId (a saved template), exactly one.' });
  }
  if (args.templateId !== undefined && (args.projectId !== undefined || args.storageScope !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['templateId'], message: 'A saved template is read from this account\'s saved templates; remove projectId and storageScope.' });
  }
});

/**
 * An `extract` result as one bounded part of the combined text. A PDF lists page sizes instead of repeating every
 * page's text and which pages the part covers; Word and PowerPoint text comes labeled by package part. `again` names
 * what the next call repeats (for example "the same name and pages").
 */
function extractPart(raw: unknown, offset: number, maxChars: number, again: string): Record<string, unknown> {
  if (!isRecord(raw)) return { text: '', textLength: 0, offset: 0, nextOffset: null };
  const paged = Array.isArray(raw.pages);
  const pages = paged ? (raw.pages as unknown[]).filter(isRecord) : [];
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
    ...(paged && { pageCount: pages.length, pages: pages.map(({ page, characters }) => ({ page, characters })) }),
    ...(typeof raw.characters === 'number' && { characters: raw.characters }),
    text: part.text,
    textLength: combined.length,
    offset: part.offset,
    nextOffset: part.nextOffset,
    ...(covered.length && { partPages: [covered[0], covered.at(-1)] }),
    ...(part.nextOffset !== null && {
      truncated: `This part holds characters ${part.offset}-${part.end} of ${combined.length}. Call bot_artifact_inspect again with action "extract", ${again}, and offset: ${part.nextOffset} for the rest${paged ? ' (or narrow pages)' : ''}.`,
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
    // A verifier's render entry may carry no ok of its own; a missing value is not a failure.
    ...(typeof raw.ok === 'boolean' && { ok: raw.ok }),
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

const CARD_REPLACEMENTS = 20;
const CARD_TEXT = 160;
const cardText = (text: string) => JSON.stringify(text.length > CARD_TEXT ? `${text.slice(0, CARD_TEXT - 1).replace(/[\uD800-\uDBFF]$/, '')}…` : text);

/** The text changes on the approval card, so the owner sees what will differ from the original. */
function replacementsRow(replacements: Record<string, string> | undefined): HyperBotsCardRow | undefined {
  const pairs = Object.entries(replacements ?? {});
  if (!pairs.length) return undefined;
  const lines = pairs.slice(0, CARD_REPLACEMENTS).map(([oldText, newText]) => `${cardText(oldText)} → ${cardText(newText)}`);
  if (pairs.length > CARD_REPLACEMENTS) lines.push(`… and ${pairs.length - CARD_REPLACEMENTS} more (see details)`);
  return { label: `Replace (${pairs.length})`, value: lines.join('\n'), long: true };
}

/** Longer replacement text keeps the original's formatting but can still wrap, overflow its box or move later content. */
function layoutWarning(replacements: Record<string, string> | undefined, verified: boolean, longerLines = 0): string | undefined {
  const longer = Object.entries(replacements ?? {}).filter(([oldText, newText]) => newText.length > oldText.length).length + longerLines;
  if (!longer) return undefined;
  return `${longer} replacement${longer === 1 ? ' is' : 's are'} longer than the original text: lines can wrap, and text can overflow its box or move later content to another page or slide.`
    + (verified ? ' Check the verification result before calling the file identical to the original.' : ' Inspect or render the result (or edit again with verify: true) before calling its layout identical to the original.');
}

/** Requested old texts the runtime did not find: by its per-key counts, or all of them when it reports only a zero total. */
function unmatchedReplacements(replacements: Record<string, string> | undefined, result: Record<string, unknown>): string[] {
  const keys = Object.keys(replacements ?? {});
  if (!keys.length) return [];
  const counts = result.replacement_counts;
  if (isRecord(counts)) {
    return keys.filter(key => {
      const count = Object.prototype.hasOwnProperty.call(counts, key) ? counts[key] : undefined;
      return !(typeof count === 'number' && count > 0);
    });
  }
  return result.replacements === 0 ? keys : [];
}

/** One line of a Word or PowerPoint file as the runtime's `blocks` command numbers it; `apply-blocks` takes the same ids. */
/** `backup` marks Word's hidden copy of a text box (mc:Fallback); `backupId` is the hidden copy of a shown line. */
type OfficeLine = HyperBotOfficeLine;
const LINE_LIST_LIMIT = 30;
const LINE_ID_LIMIT = 50;

/** The file's lines with their ids, read by the same runtime command that applies line edits. */
async function readOfficeLines(bridge: HyperArtifactBridge, format: SavedEditFormat, input: string, stagingDir: string, signal: AbortSignal)
  : Promise<{ ok: false; error: string } | { ok: true; lines: OfficeLine[]; sourceSha256: string }> {
  const read = await bridge.runArtifactCli([format, 'blocks', '--input', input], { cwd: stagingDir, signal });
  if (!read.ok) return { ok: false as const, error: read.error };
  const lines = (Array.isArray(read.data.blocks) ? read.data.blocks : []).flatMap((block): OfficeLine[] =>
    isRecord(block) && typeof block.id === 'string' && typeof block.part === 'string' && typeof block.text === 'string'
      ? [{ id: block.id, part: block.part, text: block.text, body: block.body === true, backup: block.backup === true,
        ...(typeof block.backup_id === 'string' && { backupId: block.backup_id }) }] : []);
  return { ok: true as const, lines, sourceSha256: typeof read.data.source_sha256 === 'string' ? read.data.source_sha256 : '' };
}

/**
 * Reads the numbered lines of a Word or PowerPoint file in a files folder (an attached file only with the digest it was
 * attached with), by the command that applies line edits; null when it cannot be read. HyperBotsRuntime uses it to list
 * the lines in a refusal and to check a translated file. It changes nothing, so it needs no approval.
 */
export function hyperBotOfficeLines(workspace: HyperBotWorkspace, bridge: HyperArtifactBridge) {
  return async (file: { scope: HyperBotFileScope; name: string; digest?: string }, signal: AbortSignal): Promise<OfficeLine[] | null> => {
    const format = hyperBotFileExtension(file.name);
    if (!isSavedEditFormat(format)) return null;
    const stagingDir = makeStagingDir();
    try {
      const bytes = workspace.readInScope(file.scope, file.name, file.digest);
      await validateInput(file.name, bytes, signal);
      const staged = path.join(stagingDir, `lines.${format}`);
      fs.writeFileSync(staged, bytes, { mode: 0o600 });
      const read = await readOfficeLines(bridge, format, staged, stagingDir, signal);
      return read.ok ? read.lines : null;
    } catch {
      signal.throwIfAborted();
      return null;
    } finally {
      try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
    }
  };
}

/**
 * Lines that appear more than once, each with the ids of its copies in file order, so each copy can be set on its own.
 * Lines on the pages come first: slide layouts and masters repeat their own placeholder text many times.
 */
function repeatedLines(lines: readonly OfficeLine[]) {
  const byText = new Map<string, OfficeLine[]>();
  for (const line of lines) {
    // A hidden backup copy is not a line the owner sees; it follows its shown line.
    if (line.text.trim() && !line.backup) byText.set(line.text, [...(byText.get(line.text) ?? []), line]);
  }
  const repeated = [...byText.values()].filter(copies => copies.length > 1);
  return [...repeated.filter(copies => copies.some(line => line.body)), ...repeated.filter(copies => !copies.some(line => line.body))]
    .slice(0, LINE_LIST_LIMIT)
    .map(copies => ({ text: changeLineText(copies[0]!.text), ids: copies.slice(0, LINE_ID_LIMIT).map(line => line.id) }));
}

const changeLineText = (text: string) => text.length > CARD_TEXT ? `${text.slice(0, CARD_TEXT - 1).replace(/[\uD800-\uDBFF]$/, '')}…` : text;

/**
 * Sets whole lines by id with the runtime's `apply-blocks`, on the exact source the ids were read from. An unknown id,
 * or one outside the named `parts`, saves nothing: the model reads the ids again instead of a guess landing on another line.
 */
async function applyLineEdits(bridge: HyperArtifactBridge, format: SavedEditFormat, input: string, out: string,
  stagingDir: string, edits: ReadonlyArray<{ id: string; text: string }>, parts: readonly string[] | undefined, signal: AbortSignal) {
  const read = await readOfficeLines(bridge, format, input, stagingDir, signal);
  if (!read.ok) throw new HyperBotsToolError('refused', `${read.error} Nothing was saved.`);
  const byId = new Map(read.lines.map(line => [line.id, line]));
  const unknown = edits.filter(line => !byId.has(line.id)).map(line => line.id);
  if (unknown.length) {
    throw new HyperBotsToolError('refused', `The original has no line ${unknown.slice(0, 5).join(', ')}${unknown.length > 5 ? ` and ${unknown.length - 5} more` : ''} (its lines are b1 to b${read.lines.length}), so nothing was saved. Call bot_artifact_inspect with action "extract" on the same source and take the ids from its lines.`);
  }
  // The approval card shows the parts as the limit of the whole edit, so a line elsewhere is refused.
  const outside = parts ? edits.filter(line => !parts.includes(byId.get(line.id)!.part)) : [];
  if (outside.length) {
    throw new HyperBotsToolError('refused', `${outside.slice(0, 5).map(line => `Line ${line.id} is in ${byId.get(line.id)!.part}`).join('; ')}${outside.length > 5 ? `; and ${outside.length - 5} more` : ''}, outside the parts of this edit, so nothing was saved. Add that part to parts, or leave the line out of edits.`);
  }
  // Word shows a text box from one copy and keeps a hidden backup: setting the hidden copy alone changes nothing the
  // owner sees, so it is refused, and a shown line's backup gets the same text.
  const shownOf = new Map(read.lines.flatMap(line => line.backupId ? [[line.backupId, line.id] as const] : []));
  const hidden = edits.filter(line => byId.get(line.id)!.backup);
  if (hidden.length) {
    throw new HyperBotsToolError('refused', `${hidden.slice(0, 5).map(line => shownOf.has(line.id) ? `${line.id} is the hidden backup copy of text-box line ${shownOf.get(line.id)}` : `${line.id} is a hidden backup copy of a text box`).join('; ')}, so nothing was saved. Set the lines listed in repeatedLines; a text box's backup copy follows its shown line.`);
  }
  const planned = edits.flatMap(({ id, text }) => {
    const backupId = byId.get(id)!.backupId;
    return [{ id, text }, ...(backupId ? [{ id: backupId, text }] : [])];
  });
  const planPath = path.join(stagingDir, 'line-edits.json');
  fs.writeFileSync(planPath, JSON.stringify({ source_sha256: read.sourceSha256, edits: planned }), { encoding: 'utf8', mode: 0o600 });
  const applied = await bridge.runArtifactCli([format, 'apply-blocks', '--input', input, '--plan', planPath, '--out', out], { cwd: stagingDir, signal });
  if (!applied.ok) {
    const detail = applied.details ? ` Details: ${JSON.stringify(applied.details).slice(0, 1000)}` : '';
    throw new HyperBotsToolError('refused', `${applied.error}${detail} Nothing was saved.`);
  }
  return { lines: read.lines, data: applied.data };
}

/** What the line edits changed, line by line, so the reply can name which copy got which text. */
function lineEditSummary(lines: readonly OfficeLine[], edits: ReadonlyArray<{ id: string; text: string }>) {
  const before = new Map(lines.map(line => [line.id, line.text]));
  const same = edits.filter(line => before.get(line.id) === line.text).length;
  return {
    sentence: `Set ${edits.length} line${edits.length === 1 ? '' : 's'} by id exactly as given.`
      + (same ? ` ${same} of them already had that text and changed nothing.` : ''),
    lines: edits.slice(0, LINE_LIST_LIMIT).map(({ id, text }) => ({ id, before: changeLineText(before.get(id) ?? ''), after: changeLineText(text) })),
    ...(edits.length > LINE_LIST_LIMIT && { more_lines: edits.length - LINE_LIST_LIMIT }),
  };
}

/**
 * Replacement keys that changed two or more lines, with those lines' ids. One key gives every copy the same text, so
 * a letter with two identical placeholder lines silently got one value in both; the ids let the model set each copy.
 */
function keysOnSeveralLines(replacements: Record<string, string>, counts: unknown, lines: readonly OfficeLine[], parts: readonly string[] | undefined, skip: ReadonlySet<string>) {
  const found = isRecord(counts) ? counts : {};
  return Object.entries(replacements).flatMap(([key, value]) => {
    const count = Object.hasOwn(found, key) ? found[key] : 0;
    if (key === value || typeof count !== 'number' || count < 2) return [];
    const ids = lines.filter(line => !line.backup && !skip.has(line.id) && (!parts || parts.includes(line.part)) && line.text.includes(key)).map(line => line.id);
    return ids.length > 1 ? [{ text: changeLineText(key), ids: ids.slice(0, LINE_ID_LIMIT) }] : [];
  }).slice(0, LINE_LIST_LIMIT);
}

const SEVERAL_LINES_NOTE = 'Each text in sameTextOnSeveralLines was changed on every listed line. If those lines need different texts, edit the original again with edits: [{id, text}] for those lines instead of that replacement.';
const LINES_NOTE = 'lines lists every line of the file with its id, in file order, including headers, footers and text boxes; Word\'s hidden backup copies of text boxes are left out (each follows its shown line). To change, fill or translate the file while keeping its design, call bot_artifact_edit with action "replace", the same file as inputName and edits: [{id, text}], one entry for each line that changes. A line with more is longer than shown: the text part holds all of it.';
/** An extract with numbered lines stays below this size, leaving room in the stored result for its source fields. */
const EXTRACT_WITH_LINES_BUDGET = 18_500;
const REPEATED_LINES_NOTE = 'These lines appear more than once; ids follow the order of the text above. Hidden backup copies Word keeps of text boxes are left out: each follows its shown line. A replacement key changes every copy the same way. To give copies different texts, call bot_artifact_edit with action "replace" and edits: [{id, text}], one entry per copy.';

function defaultOutputName(args: EditArgsValue): string {
  if (args.outputName) return args.outputName;
  if (args.action === 'merge') {
    const first = args.inputNames![0]!;
    const stem = path.parse(first).name.slice(0, 120);
    return `${stem}-merged.${args.format}`;
  }
  const stem = path.parse(args.inputName ?? args.templateId!.replace(/^artifact-template-/, '')).name.slice(0, 120);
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
        if ('templateId' in args && typeof args.templateId === 'string') return `${base} · ${args.templateId}`;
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


/**
 * Text replacements reach Python as one JSON object in a staged file: an old text may itself contain "=" (or start
 * with "-"), which a `--replace old=new` argument cannot carry unambiguously.
 */
function pushReplacements(cliArgs: string[], replacements: Record<string, string> | undefined, stagingDir: string) {
  if (!replacements || !Object.keys(replacements).length) return;
  const file = path.join(stagingDir, 'replacements.json');
  fs.writeFileSync(file, JSON.stringify(replacements), { encoding: 'utf8', mode: 0o600 });
  cliArgs.push('--replacements-json', file);
}

function editCli(args: EditArgsValue, stagedInputs: string[], outPath: string | undefined, splitDir: string, stagingDir: string): string[] {
  let cliArgs: string[];
  if (args.format === 'docx') {
    if (args.action === 'replace') {
      cliArgs = ['docx', 'edit', '--input', stagedInputs[0]!, '--out', outPath!];
      pushReplacements(cliArgs, args.replacements, stagingDir);
      for (const part of args.parts ?? []) cliArgs.push('--part', part);
      // One `--flag=value` argument each, so a value starting with "-" is never read as an option.
      if (args.metadata?.title) cliArgs.push(`--title=${args.metadata.title}`);
      if (args.metadata?.author) cliArgs.push(`--author=${args.metadata.author}`);
      if (args.metadata?.subject) cliArgs.push(`--subject=${args.metadata.subject}`);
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
      pushReplacements(cliArgs, args.replacements, stagingDir);
      for (const part of args.parts ?? []) cliArgs.push('--part', part);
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
  const readSavedTemplate = (templateId: string) => {
    if (!templates) throw new HyperBotsToolError('refused', 'Saved templates are unavailable in this session.');
    try { return templates.reference(templateId); } catch (error) {
      throw new HyperBotsToolError('refused', error instanceof Error ? error.message : 'The saved template could not be read.');
    }
  };

  const savedTemplate = (templateId: string, format: CreateArgsValue['format']) => {
    const saved = readSavedTemplate(templateId);
    if (!TEMPLATE_EXTENSIONS[format].includes(saved.info.extension)) {
      throw new HyperBotsToolError('refused', `"${saved.info.name}" is a .${saved.info.extension} template; use it for ${saved.info.formats.join(' or ')} files.`);
    }
    return saved;
  };

  /** A saved reference an edit copies: only into a file of its own type (a .docx reference into a .docx). */
  const savedEditSource = (templateId: string, format: SavedEditFormat) => {
    const saved = readSavedTemplate(templateId);
    if (saved.info.extension !== format) {
      throw new HyperBotsToolError('refused', `"${saved.info.name}" is a .${saved.info.extension} template; bot_artifact_edit can copy it only with format "${saved.info.extension}".`);
    }
    return saved;
  };

  /** A saved reference an inspect reads (read-only): Word and PowerPoint references only. */
  const savedInspectSource = (templateId: string) => {
    const saved = readSavedTemplate(templateId);
    if (!isSavedEditFormat(saved.info.extension)) {
      throw new HyperBotsToolError('refused', `"${saved.info.name}" is a .${saved.info.extension} template; bot_artifact_inspect reads saved .docx and .pptx templates only.`);
    }
    return saved;
  };

  /** Just before saving: the saved template is still the one approved (same contents, same name on the card). */
  const confirmSavedTemplate = (approved: ReturnType<typeof readSavedTemplate>, reread: () => ReturnType<typeof readSavedTemplate>) => {
    const now = reread();
    if (now.digest !== approved.digest || now.info.name !== approved.info.name) {
      throw new HyperBotsToolError('refused', `The saved template "${approved.info.name}" changed after this call was approved, so nothing was saved. Propose the call again.`);
    }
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
    // A saved template is read from this account's store, never from a folder; the schema allows it for docx/pptx replace only.
    const savedFormat = args.templateId !== undefined && isSavedEditFormat(args.format) ? args.format : undefined;
    const saved = savedFormat ? savedEditSource(args.templateId!, savedFormat) : undefined;
    const confirmSaved = saved && savedFormat
      ? () => confirmSavedTemplate(saved, () => savedEditSource(saved.info.templateId, savedFormat))
      : undefined;
    const names = saved ? [] : args.action === 'merge' ? args.inputNames! : [args.inputName!];
    for (const input of names) hyperBotValidateArtifactFileName(input, { allowedExtensions: [args.format], label: 'Input file' });
    const locator = inputLocator(workspace, resolved, uploads);
    const inputs = names.map(name => locator.locate(name));
    const images = args.action === 'add_slides'
      ? hyperBotValidateArtifactImagePaths({ slides: args.slides }, locator.names).map(name => locator.locate(name))
      : [];
    const outputLabel = args.action === 'split' ? `Multiple split PDFs from ${args.inputName}` : defaultOutputName(args);
    const card: HyperBotsCardRow[] = [
      { label: 'Action', value: `${args.format.toUpperCase()} · ${args.action}` },
      saved
        ? { label: 'Input', value: `Saved template · ${saved.info.name} (${saved.info.templateId})` }
        : { label: inputs.length > 1 ? 'Inputs' : 'Input', value: inputs.map(inputLabel).join(', ') },
      { label: 'Output', value: args.action === 'split' ? outputLabel : 'files/' + outputLabel },
    ];
    const replaced = args.action === 'replace' ? replacementsRow(args.replacements) : undefined;
    if (replaced) card.push(replaced);
    const lineEdits = args.action === 'replace' ? args.edits ?? [] : [];
    if (lineEdits.length) {
      const rows = lineEdits.slice(0, CARD_REPLACEMENTS).map(line => `Line ${line.id} → ${cardText(line.text)}`);
      if (lineEdits.length > CARD_REPLACEMENTS) rows.push(`… and ${lineEdits.length - CARD_REPLACEMENTS} more (see details)`);
      card.push({ label: `Set lines (${lineEdits.length})`, value: rows.join('\n'), long: true });
    }
    if (args.parts) card.push({ label: 'Text parts', value: args.parts.join(', ') });
    if (args.action === 'rewrite') card.push({label:'Validation',value:'Original request · complete text coverage · source layout and picture positions · automatic correction before saving'});
    if (images.length) card.push({ label: 'Images', value: images.map(inputLabel).join(', ') });
    if (args.pages) card.push({ label: 'Pages', value: args.pages });
    if (args.degrees !== undefined) card.push({ label: 'Rotate', value: `${args.degrees}°` });
    if (args.sheet) card.push({ label: 'Sheet', value: args.sheet });
    if (args.flatten) card.push({ label: 'Flatten form', value: 'Yes' });
    const all = [...inputs, ...images];
    // A saved source is approved by its id, the name the card shows and its contents: a change after approval is refused.
    const fingerprint = (digests: readonly string[]) => inputsFingerprint('artifact-edit', resolved, all, digests, [args.format, args.action, outputLabel,
      ...(args.parts ? ['parts', ...args.parts] : []),
      ...(saved ? ['saved-template', saved.info.templateId, saved.info.name, saved.digest] : [])]);
    return { saved, confirmSaved, inputs, images, all, outputLabel, card, fingerprint };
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
    if (args.templateId) {
      return { destination: SAVED_TEMPLATES, fingerprint: createHash('sha256').update(JSON.stringify(['read-saved-template', args.templateId])).digest('hex') };
    }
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
      'Create a polished, styled Word (.docx), PDF (.pdf), PowerPoint (.pptx), or Excel (.xlsx) file from a structured Artifact Runtime JSON spec (with covers, tables, charts, formulas, themes, optional template inheritance, recalculation, and verification). Always set destination: "project" with the projectId (from hypertask_list_projects) for a file that belongs to a HyperTask project, or "bot" for your bot folder. A template or image may also be a file the owner attached to this chat. To match a saved template, pass its templateId from bot_artifact_template_list instead of templateName. A template (templateName or templateId) lends only its design (theme, fonts, page or slide setup): every page or slide is generated anew from spec and none of the template\'s own content or layout is kept. To keep an existing Word or PowerPoint file exactly and change only some text, use bot_artifact_edit with action "replace" instead.',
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
          if (plan.saved) confirmSavedTemplate(plan.saved, () => savedTemplate(plan.saved!.info.templateId, args.format));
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
      'Copy and rewrite an existing Word (.docx) or PowerPoint (.pptx) with action "rewrite": specify the original inputName (or templateId), new outputName, format and destination. The harness reads the actual owner request, chooses stable text blocks, preserves exact quoted replacements, generates fresh prose with the current model, validates full coverage and rendered layout, automatically fixes text fit and saves only a validated copy. Do not pass replacements, metadata or notes for rewrite; no inspection or helper files are required first. Use this for any same-template/same-structure/reference-file request, including long multi-page rewrites. Other actions support low-level replace (exact text keys, or whole lines by id with edits when identical lines need different texts), merge, PDF fill/split/rotate, spreadsheet operations and slide operations. A file attached to this chat may be an input. Every write needs destination "bot" or "project" (with projectId).',
      EditArgs,
      async (args, signal, fingerprint, options) => {
        const resolved = await resolveScopeOrThrow(args, options);
        const plan = editPlan(args, resolved, options?.uploads);

        const { ext: expectedExt, fileType } = expectedOutputType(args);
        let targetOutputName: string | undefined;
        try {
          targetOutputName = args.action === 'split'
            ? undefined
            : hyperBotValidateArtifactFileName(defaultOutputName(args), {
                allowedExtensions: [expectedExt],
                label: 'Output file',
              });
        } catch (error) {
          // A bad file name is the call's argument: nothing ran, so it is not a failed edit or rewrite.
          throw new HyperBotsToolError('args', error instanceof Error ? error.message : String(error));
        }

        if (args.action === 'xlsx_ops') {
          hyperBotValidateXlsxOpsFormulas(args.operations);
        }

        const stagingDir = makeStagingDir();
        const warnings: string[] = [];
        try {
          const staged = await stageInputs(workspace, plan.all, digests => !fingerprint || plan.fingerprint(digests) === fingerprint,
            stagingDir, (input, index) => index < plan.inputs.length ? `in-${index}-${input.name}` : input.name, signal);
          let stagedInputs = staged.slice(0, plan.inputs.length);
          if (plan.saved) {
            // The reference bytes read with the plan (the approved digest) get the same content checks as any input before Python opens them.
            const savedName = `saved-template.${plan.saved.info.extension}`;
            await validateInput(savedName, plan.saved.bytes, signal);
            const target = path.join(stagingDir, `in-0-${savedName}`);
            fs.writeFileSync(target, plan.saved.bytes, { mode: 0o600 });
            stagedInputs = [target];
          }
          // What the owner gave. The read-back compares with this, not with a step in between.
          const originals = stagedInputs;

          const outPath = targetOutputName ? path.join(stagingDir, `out-${targetOutputName}`) : undefined;
          const splitDir = path.join(stagingDir, 'split');
          // Lines set by id go first, on the exact source their ids were read from; replacements, notes and metadata
          // then apply to that result. Without them the line edits write the output directly.
          const lineEdits = args.action === 'replace' && isSavedEditFormat(args.format) ? args.edits ?? [] : [];
          // Notes and document properties change too: the summary says so, so the reply can name them.
          const alsoSet = [
            ...(args.notes?.length ? [`Set speaker notes on ${args.notes.length} slide${args.notes.length === 1 ? '' : 's'}.`] : []),
            ...(args.metadata && Object.values(args.metadata).some(Boolean) ? [`Set document properties: ${Object.keys(args.metadata).filter(key => args.metadata![key as keyof typeof args.metadata]).join(', ')}.`] : []),
          ];
          const textEdits = Boolean(args.replacements && Object.keys(args.replacements).length)
            || Boolean(args.metadata && Object.values(args.metadata).some(Boolean)) || Boolean(args.notes?.length);
          const linesSet = lineEdits.length
            ? await applyLineEdits(bridge, args.format as SavedEditFormat, stagedInputs[0]!,
              textEdits ? path.join(stagingDir, `lines-${targetOutputName}`) : outPath!, stagingDir, lineEdits, args.parts, signal)
            : undefined;
          if (linesSet && textEdits) stagedInputs = [path.join(stagingDir, `lines-${targetOutputName}`)];
          const cliArgs = args.action === 'rewrite' || (linesSet && !textEdits) ? [] : editCli(args, stagedInputs, outPath, splitDir, stagingDir);
          if (args.action === 'rewrite' && (!options?.officeRewrite?.request || !isSavedEditFormat(args.format))) throw new HyperBotsToolError('refused', 'The original owner request and rewrite model are unavailable.');
          const edited = args.action === 'rewrite'
            ? {ok:true as const,data:await hyperRewriteOffice({bridge,source:stagedInputs[0]!,output:outPath!,directory:stagingDir,format:args.format as SavedEditFormat,context:options!.officeRewrite!,signal})}
            : linesSet && !textEdits
              ? { ok: true as const, data: linesSet.data }
              : await bridge.runArtifactCli(cliArgs, { cwd: stagingDir, signal });
          if (!edited.ok) {
            const detail = edited.details ? ` Details: ${JSON.stringify(edited.details).slice(0, 1000)}` : '';
            // A refused edit publishes nothing; say so, so the reply cannot describe a file that was never saved.
            throw new HyperBotsToolError('refused', `${edited.error}${detail}${args.action === 'replace' ? ' Nothing was saved.' : ''}`);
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
          // A replace whose requested text was not found is not the file the owner asked for. The runtime reports matches per
          // key (replacement_counts); an older one reports only a total.
          const unmatched = args.action === 'replace' ? unmatchedReplacements(args.replacements, edited.data) : [];
          if (unmatched.length) {
            throw new HyperBotsToolError('refused', `Not found in the original${linesSet ? ' outside the lines set by edits' : ''}, so nothing was saved: ${unmatched.slice(0, 5).map(key => cardText(key)).join(', ')}${unmatched.length > 5 ? ` and ${unmatched.length - 5} more` : ''}. Call bot_artifact_inspect with action "extract" and copy the exact current text, each key within one line.`);
          }
          // A key that changed several lines gave them all one text: list those lines so each can get its own (N7).
          const replacements = args.action === 'replace' ? args.replacements ?? {} : {};
          const counts = edited.data.replacement_counts;
          const severalPossible = isSavedEditFormat(args.format) && isRecord(counts)
            && Object.entries(replacements).some(([key, value]) => key !== value && Object.hasOwn(counts, key) && Number(counts[key]) > 1);
          const sourceLines: OfficeLine[] = linesSet?.lines ?? (severalPossible
            ? await readOfficeLines(bridge, args.format as SavedEditFormat, stagedInputs[0]!, stagingDir, signal).then(read => read.ok ? read.lines : [])
            : []);
          const severalLines = severalPossible ? keysOnSeveralLines(replacements, counts, sourceLines, args.parts, new Set(lineEdits.map(line => line.id))) : [];
          hyperBotValidateArtifactSize(bytes);
          await hyperBotValidateDocument(targetOutputName!, bytes, signal);
          // Every Word file is read before it is saved. A fault or a failed review marks the file; it never stops the save.
          const reviewed = fileType === 'docx'
            ? await hyperWordReview({
                bridge, candidate: outPath!, sources: originals, signal, cwd: stagingDir,
                mode: args.action === 'replace' || args.action === 'rewrite' ? 'fill' : 'keep',
              })
            : undefined;
          await hyperBotConfirmScope(resolved, resolveProject);
          plan.confirmSaved?.();
          signal.throwIfAborted();
          options?.beforeFileWrite?.();

          const saved = workspace.createInScope(resolved.scope, targetOutputName!, bytes, fileType, {
            botId: resolved.botId,
            projectName: resolved.project?.name,
          });
          // The pages of a Word file edited from one original (an attached file or a saved template) are compared with the
          // original's after the save, so a slow or failed render never holds back or loses the file.
          const review = reviewed && originals.length === 1 && /\.docx$/i.test(originals[0]!)
            ? await hyperWordPages({ bridge, candidate: outPath!, source: originals[0]!, cwd: stagingDir, signal }, reviewed)
            : reviewed;

          const verification = args.verify && fileType !== 'text'
            ? await runOptionalVerify(bridge, fileType as 'docx' | 'pdf' | 'pptx' | 'xlsx', outPath!, stagingDir, 144, signal, warnings)
            : undefined;
          const lineBefore = new Map(sourceLines.map(line => [line.id, line.text]));
          const longerLines = lineEdits.filter(line => line.text.length > (lineBefore.get(line.id) ?? line.text).length).length;
          const layout = args.action === 'replace' ? layoutWarning(args.replacements, Boolean(verification), longerLines) : undefined;
          if (layout) warnings.push(layout);

          const replaceSummary = args.action === 'replace' && Object.keys(replacements).length
            ? hyperOfficeReplaceSummary(replacements, counts) : undefined;
          const lineSummary = linesSet ? lineEditSummary(linesSet.lines, lineEdits) : undefined;
          const { sentence: lineSentence, ...lineChanges } = lineSummary ?? { sentence: '' };
          const changed = replaceSummary || lineSummary ? {
            ...replaceSummary,
            summary: [lineSentence, ...alsoSet, replaceSummary?.summary ?? 'All other text is unchanged. Describe only these changes to the owner.'].filter(Boolean).join(' '),
            ...lineChanges,
            ...(severalLines.length && { sameTextOnSeveralLines: severalLines, note: SEVERAL_LINES_NOTE }),
          } : undefined;

          return {
            file: saved,
            ...(plan.saved && { savedTemplate: { templateId: plan.saved.info.templateId, name: plan.saved.info.name } }),
            // What this file changed, so the reply describes the file and not the request. Kept when a long result is shortened.
            ...(changed && { changed }),
            ...(args.action === 'rewrite' && typeof edited.data.summary === 'string'
              && { changed: {
                summary: edited.data.summary, changed_blocks: edited.data.changed_blocks, unchanged_blocks: edited.data.unchanged_blocks,
                // Each changed line before and after, so the reply and the owner see exactly what the copy changed.
                ...(Array.isArray(edited.data.changes) && { changes: edited.data.changes }),
                ...(typeof edited.data.more_changes === 'number' && { more_changes: edited.data.more_changes }),
                ...(Array.isArray(edited.data.unfilled_blanks) && { unfilled_blanks: edited.data.unfilled_blanks }),
                ...(Array.isArray(edited.data.sample_text_left) && { sample_text_left: edited.data.sample_text_left }),
              } }),
            result: sanitizePaths(edited.data, stagingDir),
            ...(verification && { verification }),
            ...(review && { review }),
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
      'Deeply inspect a workspace Word, PDF, PowerPoint, Excel, CSV, or image file (in your bot folder, a project\'s files folder with projectId, or attached to this chat), or a saved .docx or .pptx template by templateId instead of name: structure/formulas/overflow/AcroForm fields ("inspect"), design theme/palette ("theme"), structural + visual verification ("verify"), page/slide rendering ("render"), Word comments ("comments"), exact text ("extract": PDF page text, or every editable Word or PowerPoint text including headers, footers, notes and text boxes, one paragraph per line under ===== part ===== labels), or CSV column profiling ("csv_summarize"). Copy bot_artifact_edit replacement keys from a Word or PowerPoint extract, each within one line and without the labels. Lines that appear more than once are listed with the id of each copy in repeatedLines, for bot_artifact_edit edits. A long "extract" result comes in parts: when nextOffset is not null, call again with the same name (or templateId) and pages and offset: nextOffset. A result too large for one reply has its longest fields shortened; use pages to inspect less at once.',
      InspectArgs,
      async (args, signal, _fingerprint, options) => {
        // A saved template is read (read-only) from this account's store; a file from the call's folder or this chat.
        const saved = args.templateId ? savedInspectSource(args.templateId) : undefined;
        const resolved = saved ? undefined : await resolveScopeOrThrow(args, options);
        const cleanName = saved
          ? `saved-template.${saved.info.extension}`
          : hyperBotValidateArtifactFileName(args.name!, { allowedExtensions: HYPER_ARTIFACT_INSPECT_FORMATS, label: 'Input file' });
        const ext = hyperBotFileExtension(cleanName);
        const input = resolved ? inputLocator(workspace, resolved, options?.uploads).locate(cleanName) : undefined;
        const source = saved ? { templateId: saved.info.templateId, templateName: saved.info.name } : { name: cleanName };
        const project = resolved?.project && { projectId: resolved.project.id, projectName: resolved.project.name };

        const stagingDir = makeStagingDir();
        try {
          let staged: string;
          if (saved) {
            // The saved reference gets the same content checks as any input before Python opens it.
            await validateInput(cleanName, saved.bytes, signal);
            staged = path.join(stagingDir, cleanName);
            fs.writeFileSync(staged, saved.bytes, { mode: 0o600 });
          } else {
            const [first] = await stageInputs(workspace, [input!], () => true, stagingDir, entry => entry.name, signal);
            staged = first!;
          }
          const dpi = args.dpi ?? 144;
          let cliArgs: string[];

          if (args.action === 'csv_summarize') {
            if (ext !== 'csv') throw new HyperBotsToolError('refused', 'csv_summarize requires a .csv file.');
            cliArgs = ['csv', 'summarize', '--input', staged];
            if (args.rows !== undefined) cliArgs.push('--rows', String(args.rows));
          } else if (args.action === 'comments') {
            if (ext !== 'docx') throw new HyperBotsToolError('refused', 'comments inspection requires a .docx file.');
            cliArgs = ['docx', 'comments', '--input', staged];
          } else if (args.action === 'extract') {
            if (ext === 'pdf') {
              cliArgs = ['pdf', 'extract', '--input', staged];
              if (args.pages) cliArgs.push('--pages', args.pages);
            } else if (ext === 'docx' || ext === 'pptx') {
              if (args.pages) throw new HyperBotsToolError('refused', 'pages applies to a PDF extract only; a Word or PowerPoint extract returns all of its text.');
              cliArgs = [ext, 'extract', '--input', staged];
            } else {
              throw new HyperBotsToolError('refused', 'extract requires a .pdf, .docx, or .pptx file.');
            }
          } else if (args.action === 'theme') {
            const group = ['docx', 'pdf', 'pptx', 'xlsx'].includes(ext) ? ext : 'pdf';
            cliArgs = [group, 'theme', '--input', staged];
          } else {
            if (!['docx', 'pdf', 'pptx', 'xlsx'].includes(ext)) {
              throw new HyperBotsToolError('refused', `Action "${args.action}" requires a .docx, .pdf, .pptx, or .xlsx file.`);
            }
            cliArgs = [ext, args.action, '--input', staged];
            if (args.action === 'render' || args.action === 'verify') {
              cliArgs.push('--outdir', path.join(stagingDir, args.action), '--dpi', String(dpi));
            }
          }

          const res = await bridge.runArtifactCli(cliArgs, { cwd: stagingDir, signal });
          if (!res.ok) {
            if (args.action === 'verify' && res.data) {
              return {
                ...source,
                action: args.action,
                ...summarizeVerification(res.data, stagingDir),
                ...project,
              };
            }
            throw new HyperBotsToolError('refused', res.error);
          }

          const again = saved ? 'the same templateId' : ext === 'pdf' ? 'the same name and pages' : 'the same name';
          const payload = args.action === 'render'
            ? summarizeRender(res.data, stagingDir)
            : args.action === 'verify'
              ? summarizeVerification(res.data, stagingDir)
              : args.action === 'extract'
                ? extractPart(sanitizePaths(res.data, stagingDir), args.offset ?? 0, args.maxChars ?? HYPER_BOTS_TEXT_PART_MAX, again)
                : sanitizePaths(res.data, stagingDir);
          // Identical lines (two "PHONE NUMBER" lines) cannot get different texts from one replacement key: give each
          // copy its id for bot_artifact_edit edits. Read only when the text repeats a line, by the command that applies them.
          // Every shown line gets its id too (headers, footers, text boxes, signatures and digits-only lines), so each can
          // be set with bot_artifact_edit edits: a translation that keeps the design changes every line by id.
          if (args.action === 'extract' && isSavedEditFormat(ext) && payload && typeof res.data.text === 'string') {
            const read = await readOfficeLines(bridge, ext, staged, stagingDir, signal);
            if (read.ok && read.lines.some(line => line.text.trim() && !line.backup)) {
              const page = hyperBotLinePage(read.lines, args.lineOffset ?? 0);
              Object.assign(payload, { lines: page.lines, lineCount: page.total, nextLineOffset: page.nextLineOffset,
                linesNote: LINES_NOTE + (page.nextLineOffset === null ? '' : ` More lines follow: call again with action "extract", ${again} and lineOffset: ${page.nextLineOffset}.`) });
              const textLines = res.data.text.split('\n').filter(line => line.trim() && !/^===== .+ =====$/.test(line));
              const repeated = new Set(textLines).size < textLines.length ? repeatedLines(read.lines) : [];
              if (repeated.length) Object.assign(payload, { repeatedLines: repeated, repeatedLinesNote: REPEATED_LINES_NOTE });
              // The text part gives way to the numbered lines, so the stored result (HyperAgentOutput MAX_RESULT) is never
              // shortened past a line: its nextOffset then says where the text continues, as for any shorter part.
              const size = () => hyperAgentEscapeJson(JSON.stringify(payload)).length;
              for (let maxChars = args.maxChars ?? HYPER_BOTS_TEXT_PART_MAX; size() > EXTRACT_WITH_LINES_BUDGET && maxChars > 500;) {
                maxChars = Math.max(500, Math.floor(maxChars * 0.7));
                Object.assign(payload, extractPart(sanitizePaths(res.data, stagingDir), args.offset ?? 0, maxChars, again));
              }
              if (size() > EXTRACT_WITH_LINES_BUDGET) delete (payload as Record<string, unknown>).repeatedLines;
            }
          }

          return {
            ...source,
            action: args.action,
            result: payload,
            ...project,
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
