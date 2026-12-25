import { HyperAgentPlanSchema } from './HyperAgentPlan';
import { HyperAgentStateSchema } from './HyperAgentState';
import type { HyperAgentRunState } from './HyperAgentTypes';
import type { HyperAgentTraceEntry } from '@shared/HyperAgent';
import type { HyperBotsProjectDeliveryState } from './HyperBotsProjectManagement';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type {
  HyperBotsAccess, HyperBotsApproval, HyperBotsApprovalStatus, HyperBotsCardRow, HyperBotsDelivery, HyperBotsDisplayText, HyperBotsMessage, HyperBotsRunStatus, HyperBotsRunSummary, HyperBotsSettings,
} from '@shared/HyperBots';
import { HYPER_BOTS_EDIT_CHANGED, HYPER_BOTS_FILE_CHECKS_MAX, HYPER_BOTS_RUN_END_CAUSES, HYPER_BOTS_STEP_LIMIT,hyperBotApprovalGroupKey, hyperBotIsCoreTool, hyperBotsMailDelivery } from '@shared/HyperBots';
import { HyperBotLegacyA2uiInteractionSchema, HyperBotLegacyA2uiPayloadSchema, HyperBotOpenUiInteractionSchema, HyperBotOpenUiSourceSchema } from '@shared/HyperOpenUiSpec';
import { HYPER_BOT_LEGACY_INTERACTIVE_TEXT, hyperBotLegacyA2uiText } from './HyperBotLegacyA2ui';
import { HYPER_DISTRIBUTE_FROM_GENERAL, HYPER_DISTRIBUTE_FROM_GENERAL_V1, HYPER_NEW_SHARED_PROJECT, HYPER_BOT_ASSET_LIMIT, HyperBotAsset, HyperBotAssetKind } from '@shared/HyperBotSkills';
import { HyperBotPersonalizationState, HyperBotPersonalizationTarget } from '@shared/HyperBotPersonalization';
import { HyperBotArtifact, HyperBotAttachment } from '@shared/HyperBotFiles';
import { HyperBotTemplateDecision, HyperBotTemplateOffer, HyperBotTemplatePicker } from '@shared/HyperBotTemplates';
import { HyperBotSecretRequest, type HyperBotSecretStatus } from '@shared/HyperBotSecrets';
import { HyperBotMemoryActivity } from '@shared/HyperBotNotes';
import { HYPER_BOT_PROMPT_LIMIT } from '@shared/HyperBotPromptContext';
import { hyperBotEmptyProfile } from './HyperBotPersonalization';
import { hyperBotParsePatch } from './HyperBotPatch';

// Durable HyperBots state in one JSON file. Every mutation rewrites it atomically (tmp, fsync, rename);
// a failed write rolls the in-memory state back, so memory never claims what disk does not hold.

// OpenAI chat-completions wire shapes (subset).
export type HyperBotsToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
export type HyperBotsChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string; images?: string[] }
  | { role: 'assistant'; content: string | null; tool_calls?: HyperBotsToolCall[]; incomplete?: string[] }
  | { role: 'tool'; tool_call_id: string; content: string };
export type HyperBotsToolSpec = { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } };
export type HyperBotsRun = HyperBotsRunSummary & { agentState?: HyperAgentRunState; transcript: HyperBotsChatMessage[]; externalSeen?: true; planReminder?: true; openPlanNoticed?: true; planToolSteps?: number; authoring?: HyperBotAssetKind; assetSaved?: boolean; personalizationRevision?: number; botInstance?: string; notesRevision?: string; stepLimit?: number;
  templateChat?: boolean; templateSave?: string; templateDecisions?: HyperBotTemplateDecision[];
  templateDrafts?: { callId: string; content: string }[] };
/** The approval as stored: `fingerprint` binds the call to its destination and never leaves main. */
export type HyperBotsApprovalRecord = HyperBotsApproval & { fingerprint: string | null; customToolId?: string };
/** One planned run of a message: the bot and the model captured when the message was stored. */
export type HyperBotsPlanEntry = { botId: string; model: string; authoring?: HyperBotAssetKind; botInstance?: string; templateChat?: boolean };
export type HyperBotsRecall = { message: HyperBotsMessage; sameText: boolean; live: boolean; plan: HyperBotsPlanEntry[] | null };
export type HyperBotsStored = HyperBotsRecall & { created: boolean; runs: HyperBotsRun[]; added: HyperBotsRun[] };

export const HYPER_BOTS_RECOVER_ERROR = 'HyperTask stopped while this call was running; it was not retried.';
export const HYPER_BOTS_DAMAGED_RUN = 'Stored run was damaged and was stopped.';
export const HYPER_BOTS_DAMAGED_APPROVAL = 'Stored request was damaged; it was not run.';
export const HYPER_BOTS_ORPHAN = JSON.stringify({ error: 'This request no longer applies; the call was not made.' });
export { HYPER_BOTS_EDIT_CHANGED };
export const HYPER_BOTS_ROOM_MESSAGES = 2000;
// Idempotency tombstones (owner messages only) outlive display history so a pruned clientMessageId stays a
// duplicate. ~150 bytes each; past this cap the oldest are forgotten (about 100k owner messages).
export const HYPER_BOTS_TOMBSTONES = 100_000;
/** How many deleted room IDs are remembered so a new room never takes one. */
export const HYPER_BOTS_RETIRED_ROOMS = 1000;
export const HYPER_BOTS_MAX_TRACE_ENTRIES = 120;
const HYPER_BOTS_MAX_TRACE_TEXT = 2000;
const HYPER_BOTS_MAX_TRACE_ERROR = 500;
const HYPER_BOTS_MAX_TRACE_TARGET = 160;
const HYPER_BOTS_MAX_TRACE_ARGS_BYTES = 1024;
const KEEP_TRANSCRIPTS = 50; // finished runs beyond the newest 50 drop their transcript

const TRACE_SENSITIVE_KEY = /pass|secret|token|key|auth|cred|cookie|header|bearer|private|signature|pwd/i;
const TRACE_BULKY_KEY = /^(?:content|body|blocks|sheets|slides|html|markdown|data|bytes|base64|image|images|values|rows|text|messages|items)$/i;
const TRACE_SECRET_VALUE = /(?:\b(?:password|passphrase|access token|api[ _-]?(?:key|token)|pin|otp)\b)\s*(?:is\s+|[=:]\s*)\S+|\b(?:Bearer\s+\S+|Basic\s+[A-Za-z0-9+/=]{8,}|(?:sk[-_]|gh[pousr]_|xox[baprs]-)[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{16,})\b/gi;

/** Redacts credential patterns and clips trace text to a safe length. */
export function hyperBotsSanitizeTraceText(value: string, maxLen = HYPER_BOTS_MAX_TRACE_TEXT): string {
  const cleaned = value
    .replaceAll('\0', '')
    .replace(TRACE_SECRET_VALUE, '[redacted]')
    .trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

type PatchFileVerb = 'edited' | 'created' | 'deleted' | 'moved';
const PATCH_NEWLINE = /\r\n|\n|\r/;

function patchOperations(patch: string) {
  try {
    return hyperBotParsePatch(patch);
  } catch {
    return undefined;
  }
}

/**
 * Files and `fileVerb` (what the patch does to its first file) come from the same parser that applies the patch, so a
 * finished step names the files it really touched and still says deleted or moved (and offers no preview). A patch that
 * parser rejects never ran: it gets no verb, and its names come from a plain scan of the header lines.
 */
function patchFilesFromText(patch: string): { files: string[]; addedLines: number; removedLines: number; fileVerb?: PatchFileVerb } {
  const scanned: string[] = [];
  let addedLines = 0, removedLines = 0;
  for (const line of patch.split(PATCH_NEWLINE)) {
    const header = /^\*\*\* (Update|Add|Delete) File:\s*(.+)$/.exec(line.trim());
    if (header?.[2]) {
      scanned.push(header[2].trim());
      continue;
    }
    if (line.startsWith('+') && !line.startsWith('+++')) addedLines++;
    else if (line.startsWith('-') && !line.startsWith('---')) removedLines++;
  }
  const operations = patchOperations(patch);
  const files = [...new Set((operations?.map(operation => operation.name) ?? scanned).filter(Boolean))];
  const first = operations?.[0];
  const fileVerb: PatchFileVerb | undefined = !first ? undefined
    : first.kind === 'add' ? 'created'
      : first.kind === 'delete' ? 'deleted'
        : first.moveTo ? 'moved' : 'edited';
  return { files, addedLines, removedLines, ...(fileVerb && { fileVerb }) };
}

/** Extracts a concise, safe primary target (filename, query, workbook, issue, etc.) for a tool call. */
export function hyperBotsToolTarget(
  tool: string,
  args: unknown,
  _summary?: string,
  card?: readonly HyperBotsCardRow[] | null,
): string | undefined {
  if (tool === 'vault_request_secret') return undefined;
  const record = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : null;
  if (tool === 'bot_apply_patch') {
    const fromCard = (card ?? [])
      .filter(row => row.id && /^file-(?:add|update|delete|move-from)$/.test(row.id) && typeof row.value === 'string')
      .map(row => row.value.replace(/^files\//, '').trim())
      .filter(Boolean);
    const files = fromCard.length ? fromCard : (typeof record?.patch === 'string' ? patchFilesFromText(record.patch).files : []);
    if (files.length) return hyperBotsSanitizeTraceText(files.slice(0, 3).join(', '), HYPER_BOTS_MAX_TRACE_TARGET);
  }
  if (tool === 'bot_search_files' && record) {
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    const query = typeof record.query === 'string' ? record.query.trim() : '';
    const combined = name && query ? `${name} (${query})` : (query || name);
    if (combined) return hyperBotsSanitizeTraceText(combined, HYPER_BOTS_MAX_TRACE_TARGET);
  }
  if (record) {
    const fields = ['outputName', 'inputName', 'name', 'path', 'file', 'workbook', 'title', 'subject', 'issueKey', 'key', 'query', 'search', 'folder', 'site', 'url', 'projectName', 'templateName', 'templateId'];
    for (const field of fields) {
      const value = record[field];
      if (typeof value === 'string' && value.trim()) {
        return hyperBotsSanitizeTraceText(value, HYPER_BOTS_MAX_TRACE_TARGET);
      }
    }
  }
  if (tool === 'bot_list_files') return record?.projectId ? 'Project files' : 'Bot files';
  return undefined;
}

/** Strips secrets and bulky payloads from tool arguments so persisted trace entries stay compact and safe. */
export function hyperBotsSanitizeTraceArgs(tool: string, args: unknown): Record<string, unknown> | undefined {
  if (tool === 'vault_request_secret') return undefined;
  if (!args || typeof args !== 'object' || Array.isArray(args)) return undefined;
  const record = args as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (tool === 'bot_apply_patch' && typeof record.patch === 'string') {
    const stats = patchFilesFromText(record.patch);
    if (stats.files.length) out.files = stats.files.slice(0, 6).map(f => hyperBotsSanitizeTraceText(f, 80));
    out.addedLines = stats.addedLines;
    out.removedLines = stats.removedLines;
    if (stats.fileVerb) out.fileVerb = stats.fileVerb;
  }
  let count = Object.keys(out).length;
  for (const [k, v] of Object.entries(record)) {
    if (count >= 8) break;
    if (k === 'patch' || TRACE_SENSITIVE_KEY.test(k) || TRACE_BULKY_KEY.test(k)) continue;
    if (tool === 'vault_http_request' && k !== 'method' && k !== 'path' && k !== 'site') continue;
    let safe: unknown;
    if (typeof v === 'string') {
      const clean = hyperBotsSanitizeTraceText(v, 200);
      if (clean) safe = clean;
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      safe = v;
    } else if (typeof v === 'boolean') {
      safe = v;
    } else if (Array.isArray(v) && v.length > 0 && v.every(item => typeof item === 'string')) {
      safe = v.slice(0, 6).map(item => hyperBotsSanitizeTraceText(item, 80)).filter(Boolean);
    }
    if (safe === undefined) continue;
    const candidate = { ...out, [k]: safe };
    if (JSON.stringify(candidate).length > HYPER_BOTS_MAX_TRACE_ARGS_BYTES) break;
    out[k] = safe;
    count++;
  }
  return Object.keys(out).length ? out : undefined;
}

export function hyperBotsSanitizeTraceEntry(entry: HyperAgentTraceEntry): HyperAgentTraceEntry {
  switch (entry.kind) {
    case 'thought':
      return { ...entry, text: hyperBotsSanitizeTraceText(entry.text, HYPER_BOTS_MAX_TRACE_TEXT) };
    case 'tool': {
      const { args: rawArgs, ...rest } = entry;
      const safeArgs = rawArgs ? hyperBotsSanitizeTraceArgs(entry.tool, rawArgs) : undefined;
      return {
        ...rest,
        ...(entry.title !== undefined && { title: hyperBotsSanitizeTraceText(entry.title, 200) }),
        ...(entry.target !== undefined && { target: hyperBotsSanitizeTraceText(entry.target, HYPER_BOTS_MAX_TRACE_TARGET) }),
        ...(safeArgs && { args: safeArgs }),
        ...(entry.error !== undefined && { error: hyperBotsSanitizeTraceText(entry.error, HYPER_BOTS_MAX_TRACE_ERROR) }),
      };
    }
    case 'status':
      return { ...entry, message: hyperBotsSanitizeTraceText(entry.message, HYPER_BOTS_MAX_TRACE_ERROR) };
    case 'plan':
      return copy(entry);
  }
}

const ACTIVE: HyperBotsApprovalStatus[] = ['pending', 'approved', 'executing'];
const Count = z.int().min(0);
const Iso = z.iso.datetime();
const ToolCall = z.object({ id: z.string(), type: z.literal('function'), function: z.object({ name: z.string(), arguments: z.string() }) });
const ChatMessage = z.discriminatedUnion('role', [
  z.object({ role: z.literal('system'), content: z.string() }),
  z.object({ role: z.literal('user'), content: z.string() }),
  z.object({ role: z.literal('assistant'), content: z.string().nullable(), tool_calls: z.array(ToolCall).optional(), incomplete: z.array(z.string()).optional() }),
  z.object({ role: z.literal('tool'), tool_call_id: z.string(), content: z.string() }),
]);
const PlanEntry = z.object({ botId: z.string(), model: z.string(), authoring: HyperBotAssetKind.optional(), botInstance: z.uuid().optional(), templateChat: z.boolean().optional() });
const TurnDecision = z.strictObject({ approved: z.boolean(), delivery: z.enum(['send', 'draft']), coreFingerprints: z.array(z.string()).optional() });
type TurnDecision = z.infer<typeof TurnDecision>;
const MessageRow = z.object({
  id: z.string().min(1), roomId: z.string(), clientMessageId: z.string(),
  author: z.discriminatedUnion('kind', [z.object({ kind: z.literal('user') }), z.object({ kind: z.literal('bot'), botId: z.string() })]),
  text: z.string(), model: z.string().nullable(), runId: z.string().nullable(), hop: Count, createdAt: Iso, seq: Count,
  plan: z.array(PlanEntry).nullable().default(null),
  turnDecision: TurnDecision.optional(),
  turnDecisions: z.array(TurnDecision.extend({ runId: z.string().min(1) })).optional(),
  openui: HyperBotOpenUiSourceSchema.optional().catch(undefined),
  interaction: z.union([HyperBotOpenUiInteractionSchema, HyperBotLegacyA2uiInteractionSchema]).optional().catch(undefined),
  // A2UI-era reply content: no longer rendered, but kept so rewriting the file does not lose it.
  a2ui: HyperBotLegacyA2uiPayloadSchema.optional().catch(undefined),
  attachments: z.array(HyperBotAttachment).max(128).optional().catch(undefined),
  artifacts: z.array(HyperBotArtifact).max(12).optional().catch(undefined),
  secretRequest: HyperBotSecretRequest.optional().catch(undefined),
  templateOffers: z.array(HyperBotTemplateOffer).max(128).optional().catch(undefined),
  runEnd: z.strictObject({ cause: z.enum(HYPER_BOTS_RUN_END_CAUSES) }).optional().catch(undefined),
  fileChecks: z.array(z.strictObject({
    name: z.string().max(260), digest: z.string().max(128), projectId: z.string().max(128).optional(),
    faults: z.array(z.strictObject({ code: z.string().max(40), block: z.string().max(20).optional(), text: z.string().max(160).optional(), value: z.string().max(160).optional() })).max(20),
    more: Count, designSource: z.string().max(260).optional(), unchecked: z.literal(true).optional(), framedLeft: Count.optional(), newFrom: z.string().max(260).optional(),
  })).max(HYPER_BOTS_FILE_CHECKS_MAX).optional().catch(undefined),
  botDraft: z.string().max(HYPER_BOT_PROMPT_LIMIT).optional().catch(undefined),
  uploadKey: z.string().optional(),
  localReplyBy: z.uuid().optional().catch(undefined),
  replyInstance: z.uuid().optional().catch(undefined),
});
const TimestampMs = z.number().finite().nonnegative();
const TraceEntrySchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('thought'), id: z.string().min(1).max(128), step: Count, text: z.string().max(HYPER_BOTS_MAX_TRACE_TEXT),
    startedAt: TimestampMs, finishedAt: TimestampMs.optional(), durationMs: TimestampMs.optional(),
  }),
  z.object({
    kind: z.literal('tool'), id: z.string().min(1).max(128), step: Count, callId: z.string().max(128).optional(),
    approvalId: z.string().max(128).optional(), tool: z.string().max(128), title: z.string().max(256).optional(),
    target: z.string().max(256).optional(), args: z.record(z.string(), z.unknown()).optional(),
    status: z.enum(['running', 'done', 'failed', 'denied']), error: z.string().max(HYPER_BOTS_MAX_TRACE_ERROR).optional(),
    startedAt: TimestampMs, finishedAt: TimestampMs.optional(), durationMs: TimestampMs.optional(),
  }),
  z.object({
    kind: z.literal('plan'), id: z.string().min(1).max(128), step: Count, plan: HyperAgentPlanSchema, at: TimestampMs,
  }),
  z.object({
    kind: z.literal('status'), id: z.string().min(1).max(128), step: Count.optional(), message: z.string().max(HYPER_BOTS_MAX_TRACE_ERROR), at: TimestampMs,
  }),
]);
const RunRow = z.object({
  id: z.string().min(1), roomId: z.string(), botId: z.string(), triggerMessageId: z.string(), model: z.string(),
  status: z.enum(['queued', 'running', 'waiting_approval', 'done', 'failed']), stopReason: z.literal('owner').optional(), steps: Count, error: z.string().nullable(),
  createdAt: Iso, updatedAt: Iso, transcript: z.array(ChatMessage), externalSeen: z.literal(true).optional(), workPlan: HyperAgentPlanSchema.optional().catch(undefined), planReminder: z.literal(true).optional(), openPlanNoticed: z.literal(true).optional(), planToolSteps: Count.optional(),
  startedAt: TimestampMs.optional().catch(undefined), finishedAt: TimestampMs.optional().catch(undefined), durationMs: TimestampMs.optional().catch(undefined),
  trace: z.array(TraceEntrySchema).max(HYPER_BOTS_MAX_TRACE_ENTRIES).optional().catch(undefined),
  agentState: HyperAgentStateSchema.optional().catch(undefined),
  authoring: HyperBotAssetKind.optional(), assetSaved: z.boolean().optional(), personalizationRevision: Count.optional(),
  botInstance: z.uuid().optional(), notesRevision: z.string().optional(),
  templateChat: z.boolean().optional(), templateSave: z.uuid().optional(),
  templatePicker: HyperBotTemplatePicker.optional(), templateDecisions: z.array(HyperBotTemplateDecision).max(4).optional(),
  templateDrafts: z.array(z.strictObject({ callId: z.string(), content: z.string() })).optional(),
  // The step limit read when the run started. A damaged value is dropped, so the run reads the setting again.
  stepLimit: z.int().min(HYPER_BOTS_STEP_LIMIT.min).max(HYPER_BOTS_STEP_LIMIT.max).optional().catch(undefined),
});
const CardRow = z.strictObject({ label: z.string().max(80), value: z.string().max(20000), tone: z.literal('warning').optional(), long: z.boolean().optional(),
  id: z.string().max(64).optional(), count: z.number().int().nonnegative().optional(), folded: z.boolean().optional() });
const DisplayText = z.strictObject({ key: z.string().max(64), values: z.record(z.string().max(64), z.union([z.string().max(4096), z.number()])).optional() });
const ApprovalRow = z.object({
  id: z.string().min(1), runId: z.string(), roomId: z.string(), botId: z.string(), toolCallId: z.string(), tool: z.string(),
  access: z.enum(['read', 'write']), args: z.unknown(), summary: z.string(),
  turnId: z.string().min(1).optional(),
  customToolId: z.uuid().optional(),
  destination: z.string().nullable().default(null), fingerprint: z.string().nullable().default(null),
  destinationText: DisplayText.nullable().optional(),
  // Files from before cards and Send/Save to Drafts load with neither.
  card: z.array(CardRow).max(40).nullable().default(null), delivery: z.enum(['send', 'draft']).nullable().default(null),
  status: z.enum(['pending', 'approved', 'denied', 'executing', 'done', 'failed', 'unknown', 'skipped']),
  decidedBy: z.enum(['policy', 'owner']).nullable(), result: z.string().nullable(), error: z.string().nullable(), createdAt: Iso, updatedAt: Iso,
});
const Tombstone = z.object({ id: z.string().min(1), hash: z.string(), uploadKey: z.string().optional(), model: z.string().nullable(), createdAt: Iso });
const Shape = z.object({
  version: z.literal(1), seq: Count, messages: z.array(MessageRow), runs: z.array(z.unknown()), approvals: z.array(z.unknown()),
  tombstones: z.record(z.string(), Tombstone).default({}),
  settings: z.record(z.string(), z.unknown()).nullable(),
  assets: z.array(HyperBotAsset).default([]),
  hyperDistributionSkillVersion: z.union([z.literal(1), z.literal(2)]).optional(),
  hyperNewSharedProjectSkillVersion: z.literal(1).optional(),
  hyperArtifactSkillsVersion: z.union([z.literal(1), z.literal(2)]).optional(),
  projectDeliveries: z.record(z.string(), z.enum(['started', 'done'])).default({}),
  personalization: z.record(z.string(), z.unknown()).default({}).catch({}),
  memoryActivity: z.array(HyperBotMemoryActivity).max(320).default([]).catch([]),
  botInstances: z.record(z.string(), z.uuid()).optional(),
  roomInstances: z.record(z.string(), z.uuid()).default({}).catch({}),
  retiredRooms: z.array(z.string()).default([]).catch([]),
});

type Stored = HyperBotsMessage & { localReplyBy?: string; replyInstance?: string; uploadKey?: string; seq: number; plan: HyperBotsPlanEntry[] | null;
  turnDecision?: TurnDecision; turnDecisions?: (TurnDecision & { runId: string })[]; a2ui?: unknown[] };
type Tomb = z.infer<typeof Tombstone>;
type State = {
  version: 1; seq: number; messages: Stored[]; runs: HyperBotsRun[]; approvals: HyperBotsApprovalRecord[];
  tombstones: Record<string, Tomb>; settings: HyperBotsSettings | null; assets: HyperBotAsset[];
  personalization: Record<string, HyperBotPersonalizationState>;
  memoryActivity: HyperBotMemoryActivity[];
  botInstances: Record<string, string>;
  /**
   * A random marker per room ID, given on first use and dropped when the room is deleted. A group deleted and created
   * again under the same ID (same name) gets a new marker, so work begun in the old group never lands in the new one.
   */
  roomInstances: Record<string, string>;
  /** IDs of deleted rooms (newest last, up to HYPER_BOTS_RETIRED_ROOMS): a new room never takes one (see usedRoomIds). */
  retiredRooms: string[];
  hyperDistributionSkillVersion?: 1 | 2;
  hyperNewSharedProjectSkillVersion?: 1;
  /** 2: the skills added after the first release (see seedHyperArtifactSkills) were seeded too. */
  hyperArtifactSkillsVersion?: 1 | 2;
  projectDeliveries: Record<string, HyperBotsProjectDeliveryState>;
};
const empty = (): State => ({ version: 1, seq: 0, messages: [], runs: [], approvals: [], tombstones: {}, settings: null, assets: [], personalization: {}, memoryActivity: [], projectDeliveries: {}, botInstances: {}, roomInstances: {}, retiredRooms: [] });
const now = () => new Date().toISOString();
const copy = <T>(value: T): T => structuredClone(value);
const finished = (s: HyperBotsRunStatus) => s === 'done' || s === 'failed';
// A bot reply names the bot instance that wrote it (replyInstance; localReplyBy, a provenance mark, for older replies), so the renderer
// never takes its files from a bot deleted and created again under the same id.
const strip = ({ localReplyBy, replyInstance, seq: _seq, plan: _plan, turnDecision: _decision, turnDecisions: _decisions, uploadKey: _uploadKey, a2ui: _a2ui, ...m }: Stored): HyperBotsMessage =>
  copy({ ...m, ...((replyInstance ?? localReplyBy) && m.author.kind === 'bot' && { botInstance: replyInstance ?? localReplyBy }) });
export const hyperBotsRunSummary = ({ agentState: _agent, transcript: _t, externalSeen: _external, planReminder: _planReminder, openPlanNoticed: _openPlan, planToolSteps: _planSteps, authoring: _a, assetSaved: _s, personalizationRevision: _p, botInstance: _b, notesRevision: _n, stepLimit: _l,
  templateChat: _chat, templateSave: _save, templateDecisions: _choices, templateDrafts: _drafts, ...run }: HyperBotsRun): HyperBotsRunSummary => copy(run);
/** The renderer's view of an approval: the destination fingerprint stays in main. */
export const hyperBotsPublicApproval = ({ fingerprint: _f, customToolId: _c, ...a }: HyperBotsApprovalRecord): HyperBotsApproval => a;
const hash = (text: string) => createHash('sha256').update(text, 'utf8').digest('base64url').slice(0, 22); // 132 bits: plenty to tell two texts apart
const key = (roomId: string, clientMessageId: string) => `${roomId}/${clientMessageId}`;
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const text = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);
const isCount = (v: unknown): v is number => Count.safeParse(v).success;

/** A run row that fails validation is kept as a failed run (never executed); null when it cannot be identified. */
function quarantineRun(row: unknown, t: string): HyperBotsRun | null {
  const r = row as Record<string, unknown> | null;
  if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !r.id) return null;
  return {
    id: r.id, roomId: text(r.roomId), botId: text(r.botId), triggerMessageId: text(r.triggerMessageId), model: text(r.model),
    status: 'failed', steps: isCount(r.steps) ? r.steps : 0, error: HYPER_BOTS_DAMAGED_RUN,
    createdAt: Iso.safeParse(r.createdAt).success ? (r.createdAt as string) : t, updatedAt: t, transcript: [],
  };
}

/** A damaged approval becomes 'unknown': it is never run, and its run gets the unknown-outcome result. */
function quarantineApproval(row: unknown, t: string): HyperBotsApprovalRecord | null {
  const a = row as Record<string, unknown> | null;
  if (!a || typeof a !== 'object' || typeof a.id !== 'string' || !a.id || typeof a.runId !== 'string' || typeof a.toolCallId !== 'string') return null;
  return {
    id: a.id, runId: a.runId, roomId: text(a.roomId), botId: text(a.botId), toolCallId: a.toolCallId, tool: text(a.tool),
    access: a.access === 'read' ? 'read' : 'write', args: null, summary: text(a.summary), destination: null, fingerprint: null, card: null, delivery: null,
    status: 'unknown', decidedBy: null, result: null, error: HYPER_BOTS_DAMAGED_APPROVAL,
    createdAt: Iso.safeParse(a.createdAt).success ? (a.createdAt as string) : t, updatedAt: t,
  };
}

/** Validates a parsed file. Damaged runs/approvals are quarantined; anything else invalid rejects the whole file. */
export function hyperBotsParseState(value: unknown): { state: State; repaired: boolean } | null {
  const shape = Shape.safeParse(value);
  if (!shape.success) return null;
  const t = now();
  let repaired = false;
  const runs: HyperBotsRun[] = [];
  for (const row of shape.data.runs) {
    const ok = RunRow.safeParse(row);
    if (ok.success) { runs.push(ok.data as HyperBotsRun); continue; }
    const q = quarantineRun(row, t);
    if (!q) return null;
    runs.push(q); repaired = true;
  }
  const damaged = new Set(runs.filter((r) => r.error === HYPER_BOTS_DAMAGED_RUN).map((r) => r.id));
  const approvals: HyperBotsApprovalRecord[] = [];
  for (const row of shape.data.approvals) {
    const ok = ApprovalRow.safeParse(row);
    let a = ok.success ? (ok.data as HyperBotsApprovalRecord) : quarantineApproval(row, t);
    if (!a) return null;
    if (!ok.success) repaired = true;
    // A stopped run never resumes: its open requests are closed without a call.
    if (damaged.has(a.runId) && (a.status === 'pending' || a.status === 'approved')) {
      a = { ...a, status: 'skipped', result: HYPER_BOTS_ORPHAN, error: HYPER_BOTS_DAMAGED_RUN, updatedAt: t };
      repaired = true;
    }
    approvals.push(a);
  }
  const messages = shape.data.messages as Stored[];
  // A2UI-era replies whose content lived only in their A2UI messages read as their literal texts.
  for (const m of messages) {
    if (!m.a2ui || m.author.kind !== 'bot' || (m.text.trim() && m.text !== HYPER_BOT_LEGACY_INTERACTIVE_TEXT)) continue;
    m.text = hyperBotLegacyA2uiText(m.a2ui) || m.text;
  }
  const tombstones = shape.data.tombstones as Record<string, Tomb>;
  // Older files have no tombstones: owner messages still on file get theirs now.
  for (const m of messages) {
    const k = key(m.roomId, m.clientMessageId);
    if (m.author.kind === 'user' && !own(tombstones, k)) tombstones[k] = { id: m.id, hash: hash(m.text), uploadKey: m.uploadKey, model: m.model, createdAt: m.createdAt };
  }
  const settings = shape.data.settings as HyperBotsSettings | null;
  const personalization: State['personalization'] = {};
  for (const [botId, row] of Object.entries(shape.data.personalization)) {
    const parsed = HyperBotPersonalizationState.safeParse(row);
    if (parsed.success && HyperBotPersonalizationTarget.shape.botId.safeParse(botId).success) personalization[botId] = parsed.data;
    else repaired = true;
  }
  const botInstances = shape.data.botInstances ?? {};
  if (!shape.data.botInstances) {
    for (const run of runs) if (!finished(run.status)) run.botInstance = instanceFor(botInstances, run.botId);
    for (const message of messages) for (const entry of message.plan ?? []) entry.botInstance = instanceFor(botInstances, entry.botId);
    repaired = true;
  }
  // A run's reply stored before replies named their writer takes it from its run while that is on file, as later ones do
  // (only the run's own reply: hand-offs, Hermes replies and requests of the run are not the bot's reply).
  const runInstances = new Map(runs.flatMap(run => run.botInstance ? [[run.id, run] as const] : []));
  for (const m of messages) {
    const run = m.author.kind === 'bot' && !m.replyInstance && !m.localReplyBy && m.runId && m.clientMessageId === 'run:' + m.runId ? runInstances.get(m.runId) : undefined;
    if (run && m.author.kind === 'bot' && run.botId === m.author.botId) m.replyInstance = run.botInstance;
  }
  return { state: { version: 1, seq: shape.data.seq, messages, runs, approvals, tombstones, settings, assets: shape.data.assets, personalization, memoryActivity: shape.data.memoryActivity, botInstances, roomInstances: { ...shape.data.roomInstances }, retiredRooms: shape.data.retiredRooms.slice(-HYPER_BOTS_RETIRED_ROOMS), projectDeliveries: shape.data.projectDeliveries, hyperNewSharedProjectSkillVersion: shape.data.hyperNewSharedProjectSkillVersion, hyperArtifactSkillsVersion: shape.data.hyperArtifactSkillsVersion, hyperDistributionSkillVersion: shape.data.hyperDistributionSkillVersion }, repaired };
}

function instanceFor(instances: Record<string, string>, botId: string) {
  if (!own(instances, botId)) Object.defineProperty(instances, botId, { value: randomUUID(), enumerable: true, writable: true, configurable: true });
  return instances[botId]!;
}

export class HyperBotsStore {
  readonly file: string | null;
  private state: State;
  private saved: string;

  constructor(file: string | null) {
    this.file = file;
    const loaded = file ? this.load(file) : { state: empty(), repaired: false };
    this.state = loaded.state;
    const repaired = loaded.repaired;
    this.saved = JSON.stringify(this.state);
    // A quarantined run is written back at once so it stays stopped even if nothing else changes.
    if (repaired && file) try { this.write(this.saved); } catch { /* retried with the next write */ }
  }

  private load(file: string): { state: State; repaired: boolean } {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let raw: string;
    try { raw = fs.readFileSync(file, 'utf8'); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { state: empty(), repaired: false };
      throw e;
    }
    try {
      const parsed = hyperBotsParseState(JSON.parse(raw));
      if (parsed) return parsed;
    } catch { /* corrupt: set aside below */ }
    fs.renameSync(file, `${file}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    return { state: empty(), repaired: false };
  }

  /** Applies `change` and persists it; on a failed write the state is restored and the error rethrown. */
  private mutate<T>(change: (s: State) => T): T {
    try {
      const out = change(this.state);
      const json = JSON.stringify(this.state);
      if (this.file) this.write(json);
      this.saved = json;
      return out;
    } catch (e) {
      this.state = JSON.parse(this.saved) as State;
      throw e;
    }
  }

  private write(json: string): void {
    const file = this.file!;
    const tmp = `${file}.tmp`;
    const fd = fs.openSync(tmp, 'w');
    try { fs.writeFileSync(fd, json, 'utf8'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    for (let attempt = 0; ; attempt++) {
      try { fs.renameSync(tmp, file); return; } catch (e) {
        // Windows: a scanner holding the target briefly makes rename fail with EPERM/EBUSY.
        const code = (e as NodeJS.ErrnoException).code;
        if (attempt >= 5 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      }
    }
  }

  settings(): HyperBotsSettings | null { return this.state.settings ? copy(this.state.settings) : null; }
  currentBotInstance(botId: string) { return own(this.state.botInstances, botId) ? this.state.botInstances[botId] : undefined; }
  botInstance(botId: string) { return this.currentBotInstance(botId) ?? this.mutate(st => instanceFor(st.botInstances, botId)); }
  currentRoomInstance(roomId: string) { return own(this.state.roomInstances, roomId) ? this.state.roomInstances[roomId] : undefined; }
  roomInstance(roomId: string) { return this.currentRoomInstance(roomId) ?? this.mutate(st => instanceFor(st.roomInstances, roomId)); }
  /**
   * Room IDs used before and not by a room in `current`: a deleted room's, or one with stored messages, runs or
   * approvals. A new room never takes one of these, so an earlier room's history, queued sends and pending work never
   * show in it or reach it. `sent` also counts the records of sent messages (slower: they outlive history).
   */
  usedRoomIds(current: Iterable<string>, sent = false): Set<string> {
    const live = new Set(current);
    const used = new Set<string>([...this.state.retiredRooms, ...Object.keys(this.state.roomInstances)]);
    for (const row of [...this.state.messages, ...this.state.runs, ...this.state.approvals]) used.add(row.roomId);
    if (sent) for (const k of Object.keys(this.state.tombstones)) used.add(k.slice(0, k.indexOf('/')));
    for (const id of live) used.delete(id);
    return used;
  }
  saveSettings(s: HyperBotsSettings): void {
    this.mutate(st => {
      // A hand-edited file may hold anything as its rooms; only string IDs are remembered.
      const listed: unknown = (st.settings as { rooms?: unknown } | null)?.rooms;
      const previousRooms = Array.isArray(listed) ? listed.flatMap(room => typeof room?.id === 'string' ? [room.id as string] : []) : [];
      st.settings = copy(s);
      const botIds = new Set(s.bots.map(bot => bot.id));
      for (const id of Object.keys(st.botInstances)) if (!botIds.has(id)) delete st.botInstances[id];
      const roomIds = new Set(s.rooms.map(room => room.id));
      const removed = new Set([...previousRooms, ...Object.keys(st.roomInstances)].filter(id => !roomIds.has(id)));
      if (removed.size) st.retiredRooms = [...st.retiredRooms.filter(id => !removed.has(id) && !roomIds.has(id)), ...removed].slice(-HYPER_BOTS_RETIRED_ROOMS);
      for (const id of Object.keys(st.roomInstances)) if (!roomIds.has(id)) delete st.roomInstances[id];
      for (const id of Object.keys(st.personalization)) {
        if (!botIds.has(id)) delete st.personalization[id];
      }
      for (const asset of st.assets) {
        if (asset.scope.kind !== 'dedicated') continue;
        const assigned = asset.scope.botIds.filter(id => botIds.has(id));
        if (assigned.length === asset.scope.botIds.length) continue;
        asset.scope.botIds = assigned;
        asset.revision++;
      }
    });
  }

  personalization(botId: string): HyperBotPersonalizationState {
    return own(this.state.personalization, botId) ? copy(this.state.personalization[botId]!) : hyperBotEmptyProfile();
  }

  savePersonalization(botId: string, profile: HyperBotPersonalizationState): void {
    this.mutate(st => { st.personalization[botId] = copy(profile); });
  }

  memoryActivity(botIds: readonly string[]): HyperBotMemoryActivity[] {
    return this.state.memoryActivity.filter(row => botIds.includes(row.botId)).slice(-20).map(copy);
  }

  recordMemoryActivity(botId: string, summary: string): void {
    this.mutate(st => { st.memoryActivity = [...st.memoryActivity, { id: randomUUID(), botId, at: now(), summary }].slice(-320); });
  }

  seedHyperDistributionSkill(): void {
    if (this.state.hyperDistributionSkillVersion === 2 && this.state.hyperNewSharedProjectSkillVersion === 1) return;
    this.mutate(st => {
      if (st.hyperDistributionSkillVersion !== 2) {
        const existing = st.assets.find(asset => asset.id === HYPER_DISTRIBUTE_FROM_GENERAL.id);
        if (existing && existing.revision === 1 && existing.instructions === HYPER_DISTRIBUTE_FROM_GENERAL_V1.instructions) Object.assign(existing, copy(HYPER_DISTRIBUTE_FROM_GENERAL), { scope: existing.scope });
        else if (!existing && st.hyperDistributionSkillVersion === undefined && st.assets.length < HYPER_BOT_ASSET_LIMIT) st.assets.push(copy(HYPER_DISTRIBUTE_FROM_GENERAL));
        st.hyperDistributionSkillVersion = 2;
      }
      if (st.hyperNewSharedProjectSkillVersion !== 1 && st.assets.length < HYPER_BOT_ASSET_LIMIT) {
        if (!st.assets.some(asset => asset.id === HYPER_NEW_SHARED_PROJECT.id)) st.assets.push(copy(HYPER_NEW_SHARED_PROJECT));
        st.hyperNewSharedProjectSkillVersion = 1;
      }
    });
  }

  /** Adds the given built-in skills once; a skill the owner later edits or deletes is left as they chose. */
  /**
   * Seeds the built-in artifact skills once. A store seeded before `added` existed receives only those skills, so a
   * skill the owner deleted is never restored.
   */
  seedHyperArtifactSkills(skills: readonly HyperBotAsset[], added: readonly string[] = []): void {
    if (this.state.hyperArtifactSkillsVersion === 2) return;
    this.mutate(st => {
      const earlier = st.hyperArtifactSkillsVersion === 1;
      for (const skill of skills) {
        if (st.assets.length >= HYPER_BOT_ASSET_LIMIT) break;
        if (earlier && !added.includes(skill.id)) continue;
        if (!st.assets.some(asset => asset.id === skill.id)) st.assets.push(copy(skill));
      }
      st.hyperArtifactSkillsVersion = 2;
    });
  }

  projectDelivery(key: string): HyperBotsProjectDeliveryState | undefined { return this.state.projectDeliveries[key]; }
  saveProjectDelivery(key: string, state: HyperBotsProjectDeliveryState | null, clearKey?: string): void {
    this.mutate(st => {
      if (state) st.projectDeliveries[key] = state; else delete st.projectDeliveries[key];
      if (clearKey) delete st.projectDeliveries[clearKey];
    });
  }

  assets(): HyperBotAsset[] { return copy(this.state.assets); }

  saveAssets(assets: HyperBotAsset[], authoredRunId?: string): void {
    this.mutate(st => {
      st.assets = copy(assets);
      if (authoredRunId) st.runs.find(run => run.id === authoredRunId)!.assetSaved = true;
    });
  }

  lastOwnerMessage(roomId: string, beforeId?: string): HyperBotsMessage | undefined {
    const end = beforeId === undefined ? this.state.messages.length : this.state.messages.findIndex(message => message.id === beforeId);
    const row = this.state.messages.slice(0, end < 0 ? this.state.messages.length : end).findLast(message => message.roomId === roomId && message.author.kind === 'user');
    return row && strip(row);
  }

  /** The sequence number of the room's newest message (0 when it has none); any new message in the room changes it. */
  roomRevision(roomId: string): number {
    return this.state.messages.findLast(message => message.roomId === roomId)?.seq ?? 0;
  }

  /**
   * The room's messages stored after `afterSeq`, oldest first, each with its sequence number: the newest `limit` of them,
   * or with `from` 'oldest' the earliest `limit` (to page through them in order).
   */
  roomThread(roomId: string, afterSeq: number, limit: number, from: 'newest' | 'oldest' = 'newest'): Array<{ seq: number; message: HyperBotsMessage }> {
    const rows = this.state.messages.filter(message => message.roomId === roomId && message.seq > afterSeq && !message.secretRequest);
    return (from === 'oldest' ? rows.slice(0, limit) : rows.slice(-limit)).map(message => ({ seq: message.seq, message: strip(message) }));
  }

  /** Why the room cannot be cleared now (a run still working, waiting or queued), or null. */
  clearRefusal(roomId: string, busy: (runId: string) => boolean = () => false): string | null {
    return this.state.runs.some(run => run.roomId === roomId && (!finished(run.status) || busy(run.id)))
      ? 'Wait for the bot to finish, or answer its request, before starting a new conversation.' : null;
  }

  /**
   * Starts the room over: every message, run and approval of the room is dropped for good and the room gets a new
   * instance marker, so a send begun before the clear never lands in the new conversation. Tombstones stay, so a
   * dropped message ID is never accepted as new again.
   */
  clearRoom(roomId: string, busy: (runId: string) => boolean = () => false): string | null {
    const refusal = this.clearRefusal(roomId, busy);
    if (refusal) return refusal;
    this.mutate(st => {
      const runs = new Set(st.runs.filter(run => run.roomId === roomId).map(run => run.id));
      st.messages = st.messages.filter(message => message.roomId !== roomId);
      st.runs = st.runs.filter(run => !runs.has(run.id));
      st.approvals = st.approvals.filter(approval => approval.roomId !== roomId && !runs.has(approval.runId));
      st.roomInstances[roomId] = randomUUID();
    });
    return null;
  }

  /** The ID of the room's newest message (null when it has none): the newest one a room snapshot shows. */
  roomHead(roomId: string): string | null {
    return this.state.messages.findLast(message => message.roomId === roomId)?.id ?? null;
  }

  /**
   * Why an owner message cannot be replaced now, or null when it can: it must be a live, typed owner message of the
   * room, no run of the room may still be working or waiting (an approval, a secret card or a queued pass), nothing
   * after it may belong to a run that an earlier message started (dropping it would leave that earlier message with a
   * missing run that a retry could start again), and, when `revision` is given, no message may have been added to the
   * room since the edit started. When `seen` is given (the newest message the owner saw when the editor opened), it must
   * still be the room's newest message, so nothing posted while the editor was open is ever erased.
   */
  editRefusal(roomId: string, messageId: string, busy: (runId: string) => boolean = () => false, revision?: number, seen?: string): string | null {
    const target = this.state.messages.find(message => message.id === messageId);
    if (!target || target.roomId !== roomId) return 'That message is no longer in this chat.';
    if (target.author.kind !== 'user' || target.interaction || target.clientMessageId.includes(':')) return 'Only messages you typed can be edited.';
    if (this.state.runs.some(run => run.roomId === roomId && (!finished(run.status) || busy(run.id)))) return 'Wait for the bot to finish before editing a message.';
    if ((revision !== undefined && this.roomRevision(roomId) !== revision) || (seen !== undefined && this.roomHead(roomId) !== seen)) {
      return HYPER_BOTS_EDIT_CHANGED;
    }
    const later = this.state.messages.filter(message => message.roomId === roomId && message.seq >= target.seq);
    const dropped = new Set(later.map(message => message.id));
    const runs = new Map(this.state.runs.map(run => [run.id, run]));
    if (later.some(message => message.runId && runs.has(message.runId) && !dropped.has(runs.get(message.runId)!.triggerMessageId))) {
      return 'A bot answered an earlier message after this one, so editing here would remove part of that answer. Edit the earlier message, or send a new message instead.';
    }
    return null;
  }

  /**
   * Drops a room's owner message and everything stored after it: later messages, every run they triggered or that
   * replied in them, and those runs' approvals. Tombstones stay, so a dropped message ID is never accepted as new again.
   */
  private truncate(st: State, roomId: string, messageId: string): void {
    const target = st.messages.find(message => message.id === messageId)!;
    const dropped = new Set(st.messages.filter(message => message.roomId === roomId && message.seq >= target.seq).map(message => message.id));
    const runs = new Set(st.runs.filter(run => run.roomId === roomId && dropped.has(run.triggerMessageId)).map(run => run.id));
    for (const message of st.messages) if (dropped.has(message.id) && message.runId) runs.add(message.runId);
    st.messages = st.messages.filter(message => !dropped.has(message.id));
    st.runs = st.runs.filter(run => !runs.has(run.id));
    st.approvals = st.approvals.filter(approval => !runs.has(approval.runId));
  }

  addMessage(input: Omit<HyperBotsMessage, 'id' | 'createdAt'> & { localReplyBy?: string; replyInstance?: string }): { message: HyperBotsMessage; created: boolean; sameText: boolean } {
    const { message, created, sameText } = this.addMessageWithRuns(input, null);
    return { message, created, sameText };
  }

  /**
   * Stores a message and its whole run plan in ONE write. A repeat of (roomId, clientMessageId) creates nothing new,
   * except the planned runs that are missing (with the models captured in the stored plan). A message whose display
   * record was pruned is recalled from its tombstone and never gets runs again.
   */
  addMessageWithRuns(
    input: Omit<HyperBotsMessage, 'id' | 'createdAt'> & { uploadKey?: string; localReplyBy?: string; replyInstance?: string }, plan: HyperBotsPlanEntry[] | null,
    seed: (trigger: HyperBotsMessage, botId: string) => HyperBotsChatMessage[] = () => [],
    replaces?: { messageId: string; busy?: (runId: string) => boolean; revision?: number; seen?: string },
  ): HyperBotsStored {
    const prior = this.recall(input.roomId, input.clientMessageId, input.text, input.uploadKey);
    if (prior) {
      const runs = this.state.runs.filter((r) => r.triggerMessageId === prior.message.id);
      const unchanged = { ...prior, created: false, runs: runs.map(copy), added: [] };
      if (!prior.sameText || !prior.live) return unchanged;
      // A message stored before plans existed adopts the given plan only if it never got any run.
      const adopt = !prior.plan && !runs.length && !!plan?.length;
      const missing = (prior.plan ?? (adopt ? plan! : [])).filter((p) =>
        (!p.botInstance || p.botInstance === this.currentBotInstance(p.botId)) && !runs.some((r) => r.botId === p.botId));
      if (!missing.length) return unchanged;
      return this.mutate((st) => {
        const m = st.messages.find((x) => x.id === prior.message.id)!;
        if (adopt) m.plan = copy(plan);
        const added = missing.map((p) => this.newRun(st, strip(m), p, seed));
        return { ...prior, plan: copy(m.plan), created: false, runs: st.runs.filter((r) => r.triggerMessageId === m.id).map(copy), added: added.map(copy) };
      });
    }
    return this.mutate((st) => {
      // An edit drops the replaced message and everything after it in the same write that stores its replacement, so
      // the new runs are seeded (promptHistory) without the dropped part and a failed write changes nothing.
      if (replaces) {
        const refusal = this.editRefusal(input.roomId, replaces.messageId, replaces.busy, replaces.revision, replaces.seen);
        if (refusal) throw new Error(refusal);
        this.truncate(st, input.roomId, replaces.messageId);
      }
      const m: Stored = {
        id: randomUUID(), roomId: input.roomId, clientMessageId: input.clientMessageId, author: copy(input.author), text: input.text,
        model: input.model ?? null, runId: input.runId ?? null, hop: input.hop, createdAt: now(), seq: ++st.seq, plan: plan ? copy(plan) : null,
        ...(input.localReplyBy && { localReplyBy: input.localReplyBy }), ...(input.replyInstance && { replyInstance: input.replyInstance }),
        ...(input.uploadKey && { uploadKey: input.uploadKey }), ...(input.attachments?.length && { attachments: copy(input.attachments) }),
        ...(input.artifacts?.length && { artifacts: copy(input.artifacts) }),
        ...(input.secretRequest && { secretRequest: copy(input.secretRequest) }),
        ...(input.templateOffers?.length && { templateOffers: copy(input.templateOffers) }),
        ...(input.runEnd && { runEnd: copy(input.runEnd) }),
        ...(input.fileChecks?.length && { fileChecks: copy(input.fileChecks) }), ...(input.botDraft && { botDraft: input.botDraft }),
        ...(input.openui && { openui: input.openui }), ...(input.interaction && { interaction: copy(input.interaction) }),
      };
      st.messages.push(m);
      if (m.author.kind === 'user') this.tombstone(st, m);
      const message = strip(m);
      const added = (plan ?? []).map((p) => this.newRun(st, message, p, seed));
      this.prune(st, m.roomId);
      return { message, sameText: true, live: true, plan: copy(m.plan), created: true, runs: added.map(copy), added: added.map(copy) };
    });
  }

  /** Consume once, atomically with the approval-only run. No user text is synthesized or sent to the model. */
  answerTemplateOffer(messageId: string, offerId: string, call: HyperBotsToolCall | null) {
    return this.mutate(st => {
      const message = st.messages.find(row => row.id === messageId);
      const offer = message?.templateOffers?.find(row => row.id === offerId);
      if (!message || message.author.kind !== 'bot' || !offer || offer.dismissed || offer.saveRunId) throw new Error('This template offer is no longer available.');
      if (!call) { offer.dismissed = true; return; }
      const run = this.newRun(st, strip(message), { botId: message.author.botId, model: message.model ?? '' },
        () => [{ role: 'assistant', content: null, tool_calls: [call] }]);
      run.templateSave = offer.id;
      offer.saveRunId = run.id;
      return run.id;
    });
  }

  setSecretRequestStatus(id: string, status: HyperBotSecretStatus) {
    if (!this.state.messages.some(message => message.id === id && message.secretRequest?.status === 'pending')) return;
    return this.mutate(st => {
      const message = st.messages.find(row => row.id === id)!;
      message.secretRequest!.status = status;
      return strip(message);
    });
  }

  recoverSecretRequests() {
    if (!this.state.messages.some(message => message.secretRequest?.status === 'pending')) return;
    this.mutate(st => {
      for (const message of st.messages) if (message.secretRequest?.status === 'pending') message.secretRequest.status = 'cancelled';
    });
  }

  private newRun(st: State, trigger: HyperBotsMessage, p: HyperBotsPlanEntry, seed: (trigger: HyperBotsMessage, botId: string) => HyperBotsChatMessage[]): HyperBotsRun {
    const t = now();
    const run: HyperBotsRun = {
      id: randomUUID(), roomId: trigger.roomId, botId: p.botId, triggerMessageId: trigger.id, model: p.model,
      status: 'queued', steps: 0, error: null, createdAt: t, updatedAt: t, transcript: copy(seed(trigger, p.botId)),
      botInstance: p.botInstance ?? instanceFor(st.botInstances, p.botId),
      ...(p.authoring && { authoring: p.authoring }),
      ...(p.templateChat && { templateChat: true }),
    };
    st.runs.push(run);
    return run;
  }

  private tombstone(st: State, m: Stored): void {
    st.tombstones[key(m.roomId, m.clientMessageId)] = { id: m.id, hash: hash(m.text), uploadKey: m.uploadKey, model: m.model, createdAt: m.createdAt };
    const keys = Object.keys(st.tombstones);
    // Trim to 90% so the scan runs once per ~10k messages, not on every write at the cap.
    if (keys.length > HYPER_BOTS_TOMBSTONES) for (const k of keys.slice(0, keys.length - Math.floor(HYPER_BOTS_TOMBSTONES * 0.9))) delete st.tombstones[k];
  }

  /**
   * Keeps the newest HYPER_BOTS_ROOM_MESSAGES of a room. Never drops what live work needs: runs that are not
   * done/failed or that own a pending/approved/executing approval, their trigger messages and their replies.
   */
  private prune(st: State, roomId: string): void {
    const room = st.messages.filter((x) => x.roomId === roomId);
    let excess = room.length - HYPER_BOTS_ROOM_MESSAGES;
    if (excess <= 0) return;
    const busy = new Set(st.approvals.filter((a) => ACTIVE.includes(a.status)).map((a) => a.runId));
    const keepRuns = new Set(st.runs.filter((r) => !finished(r.status) || busy.has(r.id)).map((r) => r.id));
    // Preserve hand-off ancestry while any descendant is active so an assistant can track its original request.
    const messages = new Map(room.map((message) => [message.id, message]));
    for (const run of [...st.runs].reverse()) {
      if (!keepRuns.has(run.id)) continue;
      const parentId = messages.get(run.triggerMessageId)?.runId;
      if (parentId) keepRuns.add(parentId);
    }
    const pinned = new Set(st.runs.filter((r) => keepRuns.has(r.id)).map((r) => r.triggerMessageId));
    const dropped = new Set<string>();
    for (const m of room) {
      if (excess <= 0) break;
      if (pinned.has(m.id) || (m.runId !== null && keepRuns.has(m.runId))) continue;
      dropped.add(m.id); excess--;
    }
    if (!dropped.size) return;
    st.messages = st.messages.filter((x) => !dropped.has(x.id));
    const gone = new Set(st.runs.filter((r) => dropped.has(r.triggerMessageId) && !keepRuns.has(r.id)).map((r) => r.id));
    if (gone.size) {
      st.runs = st.runs.filter((r) => !gone.has(r.id));
      st.approvals = st.approvals.filter((a) => !gone.has(a.runId));
    }
  }

  /** Idempotency lookup that survives pruning: the live message, or one rebuilt from its tombstone. */
  recall(roomId: string, clientMessageId: string, messageText: string, uploadKey?: string): HyperBotsRecall | undefined {
    const live = this.state.messages.find((x) => x.roomId === roomId && x.clientMessageId === clientMessageId);
    if (live) return { message: strip(live), sameText: live.text === messageText && live.uploadKey === uploadKey, live: true, plan: copy(live.plan) };
    const k = key(roomId, clientMessageId);
    if (!own(this.state.tombstones, k)) return undefined;
    const t = this.state.tombstones[k];
    const sameText = t.hash === hash(messageText) && t.uploadKey === uploadKey;
    // Only the hash is kept, so the text is known only when it matches.
    return {
      message: { id: t.id, roomId, clientMessageId, author: { kind: 'user' }, text: sameText ? messageText : '', model: t.model, runId: null, hop: 0, createdAt: t.createdAt },
      sameText, live: false, plan: null,
    };
  }

  findMessage(roomId: string, clientMessageId: string): HyperBotsMessage | undefined {
    const m = this.state.messages.find((x) => x.roomId === roomId && x.clientMessageId === clientMessageId);
    return m ? strip(m) : undefined;
  }

  getMessage(id: string): HyperBotsMessage | undefined {
    const m = this.state.messages.find((x) => x.id === id);
    return m ? strip(m) : undefined;
  }

  /** Oldest first; `limit` keeps the newest N (default 100); `beforeSeqOf` only messages stored before that one. */
  listMessages(roomId: string, opts: { limit?: number; beforeSeqOf?: string } = {}): HyperBotsMessage[] {
    const limit = Math.max(0, Math.floor(opts.limit ?? 100));
    let before = Infinity;
    if (opts.beforeSeqOf !== undefined) before = this.state.messages.find((x) => x.id === opts.beforeSeqOf)?.seq ?? -1;
    const all = this.state.messages.filter((x) => x.roomId === roomId && x.seq < before);
    return (limit ? all.slice(-limit) : []).map(strip);
  }

  /** A display-only projection. Never copy model transcripts and completed tool result bodies to open a chat. */
  roomWindow(roomId: string, limit: number, fromMessageId?: string) {
    const all = this.state.messages.filter(message => message.roomId === roomId);
    const anchor = fromMessageId ? all.findIndex(message => message.id === fromMessageId) : -1;
    const tail = Math.max(0, all.length - limit);
    const start = anchor < 0 ? tail : Math.min(anchor, tail);
    const messages = all.slice(start).map(strip);
    const visible = new Set(messages.map(message => message.id));
    const replies = new Set(messages.map(message => message.runId));
    const runs = this.state.runs.filter(run => run.roomId === roomId &&
      (!finished(run.status) || visible.has(run.triggerMessageId) || replies.has(run.id)))
      .map(hyperBotsRunSummary);
    const runIds = new Set(runs.map(run => run.id));
    const approvals = this.state.approvals.filter(row => row.roomId === roomId && (row.status === 'pending' || runIds.has(row.runId)))
      .map(({ fingerprint: _fingerprint, customToolId: _customToolId, ...approval }) => copy({ ...approval, result: null,
        ...(approval.status !== 'pending' && { card: null, args: null }) }));
    return { roomId, messages, hasEarlier: start > 0, runs, approvals };
  }

  /** A voice request owns all initial runs for its message and their hand-offs. Project before copying. */
  assistantExecution(roomId: string, messageId: string, runId: string) {
    const runs = this.state.runs.filter(run => run.roomId === roomId);
    const family = new Set(runs.filter(run => run.triggerMessageId === messageId).map(run => run.id));
    if (!family.has(runId)) return null;

    // Runs are stored in creation order, so their hand-off parents always precede them.
    const parents = new Map<string, string | null>();
    for (const message of this.state.messages) {
      if (message.roomId === roomId) parents.set(message.id, message.runId);
    }
    for (const run of runs) {
      const parentId = parents.get(run.triggerMessageId);
      if (parentId && family.has(parentId)) family.add(run.id);
    }
    const selected = runs.filter(run => family.has(run.id)).map(hyperBotsRunSummary);
    const replies = new Set(selected.filter(run => run.status === 'done').map(run => 'run:' + run.id));
    const reply = this.state.messages.findLast(message =>
      message.roomId === roomId && message.author.kind === 'bot' && replies.has(message.clientMessageId),
    );
    return {
      runs: selected,
      approvals: this.state.approvals.filter(row => row.roomId === roomId && family.has(row.runId))
        .map(row => copy(hyperBotsPublicApproval(row))),
      reply: reply?.author.kind === 'bot' ? { text: reply.text, botId: reply.author.botId } : null,
    };
  }

  /** Recent, complete messages preceding this turn. Bound prompt size even when individual replies are long. */
  promptHistory(trigger: HyperBotsMessage, maxCharacters: number, botId: string, exclude?: (message: HyperBotsMessage) => boolean): string[] {
    const messages = this.state.messages;
    const before = messages.findIndex(message => message.id === trigger.id);
    const history: string[] = [];
    const instance = this.currentBotInstance(botId);
    let remaining = maxCharacters;
    for (let index = before - 1; index >= 0; index--) {
      const message = messages[index]!;
      if (message.roomId !== trigger.roomId || message.secretRequest || exclude?.(message)) continue;
      const author = message.author.kind === 'user' ? (message.interaction ? 'Owner interaction' : 'Owner')
        : instance && message.localReplyBy === instance ? `Local bot @${botId}` : `Bot @${message.author.botId}`;
      const names = [...new Set([...(message.attachments ?? []), ...(message.artifacts ?? [])].map(file => file.name))].slice(0, 8);
      const line = `[${author}]: ${message.text}${names.length ? '\nAttached files (names only): ' + JSON.stringify(names) : ''}`;
      if (line.length + 1 > remaining) break;
      history.push(line);
      remaining -= line.length + 1;
    }
    return history.reverse();
  }

  roomSummaries(rooms: HyperBotsSettings['rooms']) {
    const summaries = new Map(rooms.map(room => [room.id, { preview: '', activeRun: false, pendingApprovals: 0 }]));
    const latest = new Map<string, Stored>();
    for (const message of this.state.messages) latest.set(message.roomId, message);
    for (const [id, room] of summaries) room.preview = latest.get(id)?.text.slice(0, 512) ?? '';
    for (const run of this.state.runs) {
      const room = summaries.get(run.roomId);
      if (room && (run.status === 'running' || run.status === 'queued')) room.activeRun = true;
      if (room && run.status === 'waiting_approval' && run.templatePicker) room.pendingApprovals++;
    }
    const pending = new Set<string>();
    for (const approval of this.state.approvals) {
      const room = summaries.get(approval.roomId);
      const key = hyperBotApprovalGroupKey(approval);
      if (room && approval.status === 'pending' && !pending.has(key)) {
        pending.add(key);
        room.pendingApprovals++;
      }
    }
    return Object.fromEntries(summaries);
  }

  createRun(input: { roomId: string; botId: string; triggerMessageId: string; model: string; transcript: HyperBotsChatMessage[] }): HyperBotsRun {
    return this.mutate((st) => {
      const t = now();
      const run: HyperBotsRun = {
        id: randomUUID(), roomId: input.roomId, botId: input.botId, triggerMessageId: input.triggerMessageId, model: input.model,
        status: 'queued', steps: 0, error: null, createdAt: t, updatedAt: t, transcript: copy(input.transcript),
        botInstance: instanceFor(st.botInstances, input.botId),
      };
      st.runs.push(run);
      return copy(run);
    });
  }

  getRun(id: string): HyperBotsRun | undefined {
    const r = this.state.runs.find((x) => x.id === id);
    return r ? copy(r) : undefined;
  }

  listRuns(filter: { status?: HyperBotsRunStatus[]; roomId?: string } = {}): HyperBotsRun[] {
    return this.state.runs.filter((r) => (!filter.status || filter.status.includes(r.status)) && (filter.roomId === undefined || r.roomId === filter.roomId)).map(copy);
  }

  runsForMessage(messageId: string): HyperBotsRun[] { return this.state.runs.filter((r) => r.triggerMessageId === messageId).map(copy); }

  /** The model is fixed at creation and cannot be patched. */
  updateRun(id: string, patch: Partial<Pick<HyperBotsRun, 'status' | 'transcript' | 'steps' | 'error' | 'personalizationRevision' | 'notesRevision' | 'stepLimit' | 'templatePicker' | 'templateDecisions' | 'templateDrafts' | 'externalSeen' | 'stopReason' | 'workPlan' | 'planReminder' | 'openPlanNoticed' | 'planToolSteps' | 'agentState' | 'startedAt' | 'finishedAt' | 'durationMs' | 'trace'>>): HyperBotsRun {
    if (!this.state.runs.some((r) => r.id === id)) throw new Error(`Run not found: ${id}`);
    if (patch.steps !== undefined && !isCount(patch.steps)) throw new Error(`Invalid step count: ${patch.steps}`);
    return this.mutate((st) => {
      const run = st.runs.find((r) => r.id === id)!;
      if (patch.status !== undefined) run.status = patch.status;
      if (patch.transcript !== undefined) run.transcript = copy(patch.transcript);
      if (patch.steps !== undefined) run.steps = patch.steps;
      if (patch.agentState) run.agentState = HyperAgentStateSchema.parse(patch.agentState);
      if (patch.externalSeen) run.externalSeen = true;
      if (patch.stopReason) run.stopReason = patch.stopReason;
      if (patch.workPlan) run.workPlan = HyperAgentPlanSchema.parse(patch.workPlan);
      if (patch.planReminder) run.planReminder = true;
      if (patch.openPlanNoticed) run.openPlanNoticed = true;
      if (patch.planToolSteps !== undefined) run.planToolSteps = patch.planToolSteps;
      if (patch.startedAt !== undefined && Number.isFinite(patch.startedAt) && patch.startedAt >= 0) run.startedAt = patch.startedAt;
      if (patch.status === 'running' && run.startedAt === undefined) run.startedAt = Date.now();
      if (patch.trace !== undefined) {
        const sanitized = patch.trace.slice(-HYPER_BOTS_MAX_TRACE_ENTRIES).map(hyperBotsSanitizeTraceEntry);
        if (sanitized.length) run.trace = sanitized;
        else delete run.trace;
      }
      if (patch.error !== undefined) run.error = patch.error;
      if ('personalizationRevision' in patch) run.personalizationRevision = patch.personalizationRevision;
      if ('notesRevision' in patch) run.notesRevision = patch.notesRevision;
      if (patch.stepLimit !== undefined) run.stepLimit = patch.stepLimit;
      if ('templatePicker' in patch) run.templatePicker = copy(patch.templatePicker);
      if (patch.templateDecisions) run.templateDecisions = copy(patch.templateDecisions);
      if (patch.templateDrafts?.length) run.templateDrafts = [...run.templateDrafts ?? [], ...copy(patch.templateDrafts)];
      if (run.templateDrafts && patch.transcript?.at(-1)?.role === 'tool') {
        // Hold only failed compositions for the existing single automatic retry. A provider
        // can see the rewritten call in its history but cannot reconstruct its original draft.
        run.templateDrafts = run.templateDrafts.filter(draft => st.approvals.some(a =>
          a.runId === id && a.toolCallId === draft.callId && a.status === 'failed'));
      }
      if (!run.templateDrafts?.length || (patch.status && finished(patch.status))) delete run.templateDrafts;
      if (patch.status && finished(patch.status)) {
        delete run.templatePicker;
        const end = patch.finishedAt ?? Date.now();
        run.finishedAt = end;
        const start = run.startedAt ?? Date.parse(run.createdAt);
        run.durationMs = patch.durationMs ?? (Number.isFinite(start) ? Math.max(0, end - start) : 0);
        if (run.trace?.length) {
          const toolError = patch.error ? hyperBotsSanitizeTraceText(patch.error, HYPER_BOTS_MAX_TRACE_ERROR) : undefined;
          run.trace = run.trace.map(entry =>
            entry.kind === 'tool' && entry.status === 'running'
              ? {
                ...entry,
                status: patch.status === 'done' ? 'done' : 'failed',
                finishedAt: end,
                durationMs: Math.max(0, end - entry.startedAt),
                ...(patch.status !== 'done' && toolError && !entry.error ? { error: toolError } : {}),
              }
              : entry,
          );
        }
      } else {
        if (patch.finishedAt !== undefined && Number.isFinite(patch.finishedAt) && patch.finishedAt >= 0) run.finishedAt = patch.finishedAt;
        if (patch.durationMs !== undefined && Number.isFinite(patch.durationMs) && patch.durationMs >= 0) run.durationMs = patch.durationMs;
      }
      run.updatedAt = now();
      const out = copy(run);
      if (patch.status !== undefined && finished(patch.status)) {
        const done = st.runs.filter((r) => finished(r.status));
        for (const r of done.slice(0, Math.max(0, done.length - KEEP_TRANSCRIPTS))) {
          r.transcript = [];
          delete r.trace;
        }
      }
      return out;
    });
  }

  createApproval(input: {
    runId: string; roomId: string; botId: string; toolCallId: string; tool: string; access: HyperBotsAccess; args: unknown;
    turnId?: string; customToolId?: string; summary: string; status: 'pending' | 'approved' | 'denied'; decidedBy: 'policy' | 'owner' | null;
    destination?: string | null; destinationText?: HyperBotsDisplayText | null; fingerprint?: string | null; card?: HyperBotsCardRow[] | null; delivery?: HyperBotsDelivery | null;
  }): { approval: HyperBotsApprovalRecord; created: boolean } {
    const prior = this.findApproval(input.runId, input.toolCallId);
    if (prior) return { approval: prior, created: false };
    return this.mutate((st) => {
      const t = now();
      const approval: HyperBotsApprovalRecord = {
        id: randomUUID(), runId: input.runId, roomId: input.roomId, botId: input.botId, toolCallId: input.toolCallId, tool: input.tool,
        access: input.access, args: JSON.parse(JSON.stringify(input.args ?? null)), summary: input.summary,
        ...(input.turnId && { turnId: input.turnId }),
        ...(input.customToolId && { customToolId: input.customToolId }),
        destination: input.destination ?? null, ...(input.destinationText && { destinationText: copy(input.destinationText) }),
        fingerprint: input.fingerprint ?? null, card: input.card ? copy(input.card) : null, delivery: input.delivery ?? null, status: input.status,
        decidedBy: input.decidedBy, result: null, error: null, createdAt: t, updatedAt: t,
      };
      st.approvals.push(approval);
      return { approval: copy(approval), created: true };
    });
  }

  findApproval(runId: string, toolCallId: string): HyperBotsApprovalRecord | undefined {
    const a = this.state.approvals.find((x) => x.runId === runId && x.toolCallId === toolCallId);
    return a ? copy(a) : undefined;
  }

  getApproval(id: string): HyperBotsApprovalRecord | undefined {
    const a = this.state.approvals.find((x) => x.id === id);
    return a ? copy(a) : undefined;
  }

  listApprovals(filter: { status?: HyperBotsApprovalStatus[]; runId?: string; roomId?: string } = {}): HyperBotsApprovalRecord[] {
    return this.state.approvals.filter((a) => (!filter.status || filter.status.includes(a.status))
      && (filter.runId === undefined || a.runId === filter.runId) && (filter.roomId === undefined || a.roomId === filter.roomId)).map(copy);
  }

  turnDecision(turnId: string, runId: string): TurnDecision | undefined {
    const turn = this.state.messages.find(m => m.id === turnId && m.author.kind === 'user');
    // Preserve legacy refusals. An old room-wide grant cannot identify which bot the owner saw.
    const decision = turn?.turnDecision?.approved === false ? turn.turnDecision : turn?.turnDecisions?.find(d => d.runId === runId);
    return decision && copy(decision);
  }

  /** Claim this bot's read group and update its waiting calls in the same persisted write. */
  decideTurn(turnId: string, runId: string, decision: TurnDecision): HyperBotsApprovalRecord[] {
    const turn = this.state.messages.find(m => m.id === turnId && m.author.kind === 'user');
    if (!turn || this.turnDecision(turnId, runId)) return [];
    return this.mutate(st => {
      const message = st.messages.find(m => m.id === turnId)!;
      const updated: HyperBotsApprovalRecord[] = [];
      for (const approval of st.approvals) {
        if (approval.runId !== runId || approval.turnId !== turnId || approval.roomId !== turn.roomId) continue;
        if (approval.status !== 'pending' && (approval.status !== 'approved' || decision.approved)) continue;
        approval.status = decision.approved ? 'approved' : 'denied';
        approval.decidedBy = 'owner';
        approval.delivery = decision.approved ? hyperBotsMailDelivery(approval.tool, approval.args, decision.delivery) : null;
        approval.updatedAt = now();
        updated.push(copy(approval));
      }
      // Only the pending reads on this card establish workspace access. Historical rows may carry legacy grants.
      const coreFingerprints = updated.flatMap(a => a.status === 'approved' && a.access === 'read' &&
        hyperBotIsCoreTool(a.tool) && a.fingerprint ? [a.fingerprint] : []);
      (message.turnDecisions ??= []).push({ ...decision, runId, coreFingerprints: [...new Set(coreFingerprints)] });
      return updated;
    });
  }

  /** Compare-and-set: moves the approval to `to` only if its status is one of `from`; null otherwise. */
  transitionApproval(
    id: string, from: HyperBotsApprovalStatus[], to: HyperBotsApprovalStatus,
    patch: {
      decidedBy?: 'policy' | 'owner' | null; result?: string | null; error?: string | null; destination?: string | null; destinationText?: HyperBotsDisplayText | null; fingerprint?: string | null;
      card?: HyperBotsCardRow[] | null; delivery?: HyperBotsDelivery | null; turnId?: null;
    } = {},
  ): HyperBotsApprovalRecord | null {
    const current = this.state.approvals.find((a) => a.id === id);
    if (!current || !from.includes(current.status)) return null;
    return this.mutate((st) => {
      const a = st.approvals.find((x) => x.id === id)!;
      // A reopened cloud card is a new decision. A click on the old card must never approve the new target.
      // The run and tool call IDs still identify the same operation across retries and restarts.
      if (to === 'pending' && a.roomId.startsWith('hypercloud:')) a.id = randomUUID();
      a.status = to; a.updatedAt = now();
      if (patch.decidedBy !== undefined) a.decidedBy = patch.decidedBy;
      if (patch.result !== undefined) a.result = patch.result;
      if (patch.error !== undefined) a.error = patch.error;
      if (patch.destination !== undefined) a.destination = patch.destination;
      if (patch.destinationText !== undefined) { if (patch.destinationText) a.destinationText = copy(patch.destinationText); else delete a.destinationText; }
      if (patch.fingerprint !== undefined) a.fingerprint = patch.fingerprint;
      if (patch.card !== undefined) a.card = patch.card ? copy(patch.card) : null;
      if (patch.delivery !== undefined) a.delivery = patch.delivery;
      if (patch.turnId === null) delete a.turnId;
      return copy(a);
    });
  }

  /**
   * After a restart: calls left executing become 'unknown' (never re-run); running runs are queued again;
   * pending/approved requests of a finished or missing run are closed as 'skipped' (they would never run).
   */
  recover(): { runs: number; approvals: number } {
    const live = new Set(this.state.runs.filter((x) => !finished(x.status)).map((x) => x.id));
    const orphan = (x: HyperBotsApprovalRecord) => (x.status === 'pending' || x.status === 'approved') && !live.has(x.runId);
    const a = this.state.approvals.filter((x) => x.status === 'executing' || orphan(x)).length;
    const r = this.state.runs.filter((x) => x.status === 'running').length;
    if (!a && !r) return { runs: 0, approvals: 0 };
    return this.mutate((st) => {
      const t = now();
      for (const x of st.approvals) {
        if (x.status === 'executing') Object.assign(x, { status: 'unknown', error: HYPER_BOTS_RECOVER_ERROR, updatedAt: t });
        else if (orphan(x)) Object.assign(x, { status: 'skipped', result: HYPER_BOTS_ORPHAN, updatedAt: t });
      }
      for (const x of st.runs) {
        if (x.status === 'running') {
          x.status = 'queued';
          x.updatedAt = t;
          if (x.trace?.length) {
            const end = Date.now();
            x.trace = x.trace.map(entry =>
              entry.kind === 'tool' && entry.status === 'running'
                ? { ...entry, status: 'failed', finishedAt: end, durationMs: Math.max(0, end - entry.startedAt), error: HYPER_BOTS_RECOVER_ERROR }
                : entry,
            );
          }
        }
      }
      return { runs: r, approvals: a };
    });
  }
}
