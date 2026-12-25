import { tr, plural } from '@/i18n';
import {
  HYPER_BOTS_TOOLS,
  HYPER_BOTS_TOOL_GROUPS,
  HYPER_CLOUD_RUN_APPROVAL, HYPER_CLOUD_REPLY_APPROVAL,
  hyperBotsDraftOnly,
  type HyperBotsApproval,
  type HyperBotsCardRow,
  type HyperBotsDisplayText,
  type HyperBotsToolGroup,
} from '@shared/HyperBots';

export type HyperBotApprovalRiskLevel = 'read' | 'write' | 'high';
export type HyperBotApprovalRiskKind = 'read' | 'write' | 'send' | 'delete';
export interface HyperBotApprovalRisk {
  level: HyperBotApprovalRiskLevel;
  kind: HyperBotApprovalRiskKind;
  label: string;
}

export interface HyperBotApprovalButtons {
  approve: string;
  decline: string;
  draft?: string;
  /** The bot asked for a draft: Save to Drafts (`draft`) is the only way to approve it. */
  draftOnly?: boolean;
}

type ApprovalShape = Pick<HyperBotsApproval, 'tool' | 'access'> & Partial<Pick<HyperBotsApproval, 'args' | 'card'>>;

const DELETE_TOOLS = new Set([
  'outlook_delete_message',
  'outlook_delete_event',
  'outlook_cancel_event',
]);

const SEND_TOOLS = new Set([
  'outlook_send_message',
  'outlook_reply_message',
  'outlook_forward_message',
  'outlook_respond_meeting',
  'outlook_forward_event',
  'hypertask_share_project',
  'vault_http_request',
]);

export function hyperBotToolLabel(tool: string, translate: typeof tr): string {
  const key = 'hyperBots.tools.label.' + tool;
  const label = translate(key);
  return label === key ? HYPER_BOTS_TOOLS[tool as keyof typeof HYPER_BOTS_TOOLS]?.label ?? tool : label;
}
export function hyperBotToolGroupLabel(group: HyperBotsToolGroup, translate: typeof tr): string {
  const key = 'hyperBots.tools.group.' + group;
  const label = translate(key);
  return label === key ? HYPER_BOTS_TOOL_GROUPS[group] : label;
}
function groupReadTarget(group: HyperBotsToolGroup): string {
  const key = 'hyperBots.approval.target.' + group;
  const target = tr(key);
  return target === key ? hyperBotToolGroupLabel(group, tr) : target;
}
/** What a read tool reads: its own target when its group says something else (people search is not "your mail"). */
function toolReadTarget(tool: string): string | null {
  const key = 'hyperBots.approval.target.' + tool;
  const target = tr(key);
  if (target !== key) return target;
  const group = HYPER_BOTS_TOOLS[tool as keyof typeof HYPER_BOTS_TOOLS]?.group;
  return group ? groupReadTarget(group) : null;
}
const lowerFirst = (text: string) => text ? text[0]!.toLowerCase() + text.slice(1) : text;
const upperFirst = (text: string) => text ? text[0]!.toUpperCase() + text.slice(1) : text;
const activeLocale = () => { try { return document.documentElement.lang || undefined; } catch { return undefined; } };
function listOf(parts: string[], locale?: string): string {
  try { return new Intl.ListFormat(locale ?? activeLocale(), { type: 'conjunction' }).format(parts); }
  catch { return parts.join(', '); }
}

/** The operations of a file patch, counted from the card main built from the patch itself (one row per file). */
export type HyperBotPatchKind = 'add' | 'update' | 'move' | 'delete';
const PATCH_ROWS: Record<string, HyperBotPatchKind> = { 'file-add': 'add', 'file-update': 'update', 'file-move-from': 'move', 'file-delete': 'delete' };
const PATCH_ORDER: HyperBotPatchKind[] = ['add', 'update', 'move', 'delete'];
export function hyperBotPatchOperations(card: readonly HyperBotsCardRow[] | null | undefined): Partial<Record<HyperBotPatchKind, number>> | null {
  const counts: Partial<Record<HyperBotPatchKind, number>> = {};
  for (const row of card ?? []) {
    const kind = row.id ? PATCH_ROWS[row.id] : undefined;
    if (kind) counts[kind] = (counts[kind] ?? 0) + 1;
  }
  return Object.keys(counts).length ? counts : null;
}
const isPatch = (approval: ApprovalShape) => approval.tool === 'bot_apply_patch';
/** "delete 2 files", or each kind named: "edit 1 file and delete 2 files". `button` gives the button's wording. */
function patchPhrase(counts: Partial<Record<HyperBotPatchKind, number>>, button: boolean, locale?: string): string {
  const parts = PATCH_ORDER.filter(kind => counts[kind]).map(kind => plural(`hyperBots.approval.patch.${button ? 'button' : 'action'}.${kind}`, counts[kind]!));
  const text = listOf(parts, locale);
  return button ? upperFirst(text) : text;
}

export function hyperBotApprovalRisk(approval: ApprovalShape): HyperBotApprovalRisk {
  if (approval.tool === HYPER_CLOUD_REPLY_APPROVAL) {
    return { level: 'high', kind: 'send', label: tr('hyperBots.approval.postsToRoom') };
  }
  const tool = HYPER_BOTS_TOOLS[approval.tool as keyof typeof HYPER_BOTS_TOOLS];
  if (tool?.destructive || DELETE_TOOLS.has(approval.tool) || (isPatch(approval) && hyperBotPatchOperations(approval.card)?.delete)) {
    return { level: 'high', kind: 'delete', label: tool?.destructive ? tr('hyperBots.approval.destructive') : tr('hyperBots.approval.deletes') };
  }
  if (tool?.delivery || SEND_TOOLS.has(approval.tool)) {
    // A draft is saved in Outlook, never sent.
    if (hyperBotsDraftOnly(approval.tool, approval.args)) return { level: 'write', kind: 'write', label: tr('hyperBots.approval.savesDraft') };
    return { level: 'high', kind: 'send', label: tr('hyperBots.approval.sends') };
  }
  if (approval.access === 'write') {
    return { level: 'write', kind: 'write', label: tr('hyperBots.approval.changesData') };
  }
  return { level: 'read', kind: 'read', label: tr('hyperBots.approval.readOnly') };
}

export function hyperBotApprovalHeadlineAction(approval: ApprovalShape, locale?: string): string {
  if (approval.tool === HYPER_CLOUD_RUN_APPROVAL) return tr('hyperBots.approval.startInRoom');
  if (approval.tool === HYPER_CLOUD_REPLY_APPROVAL) return tr('hyperBots.approval.replyInRoom');
  const operations = isPatch(approval) ? hyperBotPatchOperations(approval.card) : null;
  if (operations) return patchPhrase(operations, false, locale);
  if (hyperBotsDraftOnly(approval.tool, approval.args)) {
    const draftKey = 'hyperBots.approval.draftAction.' + approval.tool;
    const draft = tr(draftKey);
    if (draft !== draftKey) return draft;
  }
  const actionKey = 'hyperBots.approval.action.' + approval.tool;
  const action = tr(actionKey);
  if (action !== actionKey) return action;
  const tool = HYPER_BOTS_TOOLS[approval.tool as keyof typeof HYPER_BOTS_TOOLS];
  if (tool?.label) return lowerFirst(hyperBotToolLabel(approval.tool, tr));
  return tr('hyperBots.approval.runTool', { namedArgs: { tool: approval.tool } });
}

/** A turn of reads is named by what its steps actually do: one kind of step by its own action, several by what they read. */
export function hyperBotTurnHeadlineAction(approvals: readonly ApprovalShape[], locale?: string): string {
  const allRead = approvals.every(item => item.access === 'read');
  if (!allRead) return tr('hyperBots.approval.runSteps');
  const tools = [...new Set(approvals.map(item => item.tool))];
  if (tools.length === 1) return hyperBotApprovalHeadlineAction(approvals[0]!, locale);
  const targets = [...new Set(tools.map(toolReadTarget).filter((target): target is string => !!target))];
  if (targets.length === 1) return tr('hyperBots.approval.readTarget', { namedArgs: { target: targets[0]! } });
  if (targets.length === 2) return tr('hyperBots.approval.readTargets', { namedArgs: { first: targets[0]!, second: targets[1]! } });
  return tr('hyperBots.approval.readYourData');
}

export function hyperBotFormatActors(names: readonly string[]): { text: string; plural: boolean } {
  const unique = [...new Set(names.filter(Boolean))];
  if (unique.length === 0) return { text: tr('hyperBots.approval.bot'), plural: false };
  if (unique.length === 1) return { text: unique[0]!, plural: false };
  if (unique.length === 2) return { text: tr('hyperBots.approval.twoActors', { namedArgs: { first: unique[0]!, second: unique[1]! } }), plural: true };
  return { text: plural('hyperBots.approval.actors', unique.length), plural: true };
}

/** The refuse button records a denial on every card, so it always says so ("Don't allow"), never "Cancel". */
export function hyperBotApprovalButtons(approval: ApprovalShape, locale?: string): HyperBotApprovalButtons {
  const decline = tr('hyperBots.approval.deny');
  if (approval.tool === HYPER_CLOUD_RUN_APPROVAL) return { approve: tr('hyperBots.approval.startRequest'), decline };
  if (approval.tool === HYPER_CLOUD_REPLY_APPROVAL) {
    return { approve: tr('hyperBots.approval.allowReply'), decline };
  }
  if (approval.tool === 'hypertask_share_project') {
    return { approve: tr('hyperBots.approval.shareInvite'), decline };
  }
  const tool = HYPER_BOTS_TOOLS[approval.tool as keyof typeof HYPER_BOTS_TOOLS];
  if (tool?.delivery) {
    if (hyperBotsDraftOnly(approval.tool, approval.args)) return { approve: tr('hyperBots.approval.saveDraft'), draft: tr('hyperBots.approval.saveDraft'), draftOnly: true, decline };
    return { approve: tr('hyperBots.approval.send'), draft: tr('hyperBots.approval.saveDraft'), decline };
  }
  if (approval.access === 'read') {
    return { approve: tr('hyperBots.approval.allowRead'), decline };
  }
  const operations = isPatch(approval) ? hyperBotPatchOperations(approval.card) : null;
  if (operations) return { approve: patchPhrase(operations, true, locale), decline };
  const key = 'hyperBots.approval.effect.' + approval.tool;
  const verb = tr(key);
  return { approve: verb === key ? tr('hyperBots.approval.allow') : verb, decline };
}

export function hyperBotTurnButtons(approvals: readonly Pick<HyperBotsApproval, 'access'>[]): HyperBotApprovalButtons {
  const allRead = approvals.every(item => item.access === 'read');
  return {
    approve: allRead ? tr('hyperBots.approval.allowRead') : tr('hyperBots.approval.allowActions'),
    decline: tr('hyperBots.approval.deny'),
  };
}

export interface HyperBotDestinationGroup {
  destination: string | null;
  items: HyperBotsApproval[];
}

export function hyperBotGroupApprovalsByDestination(approvals: readonly HyperBotsApproval[]): HyperBotDestinationGroup[] {
  const groups: HyperBotDestinationGroup[] = [];
  const byKey = new Map<string, HyperBotDestinationGroup>();
  for (const item of approvals) {
    const dest = item.destination?.trim() || null;
    const key = dest ?? '__none__';
    const existing = byKey.get(key);
    if (existing) {
      existing.items.push(item);
    } else {
      const created: HyperBotDestinationGroup = { destination: dest, items: [item] };
      byKey.set(key, created);
      groups.push(created);
    }
  }
  return groups;
}

/** A catalog template filled with its values (a `count` picks the plural form); null when the catalog has no such entry. */
export function hyperBotDisplayText(text: HyperBotsDisplayText | null | undefined): string | null {
  if (!text) return null;
  const key = 'hyperBots.approval.text.' + text.key;
  const values = Object.fromEntries(Object.entries(text.values ?? {}).map(([name, value]) => [name, String(value)]));
  const count = text.values?.count;
  const out = typeof count === 'number' ? plural(key, count, { namedArgs: values }) : tr(key, { namedArgs: values });
  return out === key || out.startsWith(key + '.') ? null : out;
}

/** The approval's destination in the owner's language; English shows main's own text. */
export function hyperBotApprovalDestination(approval: Pick<HyperBotsApproval, 'destination' | 'destinationText'>, locale: string): string | null {
  if (!approval.destination) return null;
  if (locale === 'en-US') return approval.destination;
  return hyperBotDisplayText(approval.destinationText) ?? approval.destination;
}

const rowValue = (card: readonly HyperBotsCardRow[] | null | undefined, id: string) => card?.find(row => row.id === id)?.value;
const idsOf = (args: unknown) => Array.isArray((args as { ids?: unknown } | null)?.ids) ? ((args as { ids: unknown[] }).ids).length : null;
/** Summaries main writes in English that the renderer can build from the call's own values, in the owner's language. */
function summaryText(approval: ApprovalShape): HyperBotsDisplayText | null {
  const args = approval.args as Record<string, unknown> | null | undefined;
  switch (approval.tool) {
    case 'outlook_move_messages': {
      const count = idsOf(args), folder = rowValue(approval.card, 'move-to');
      return count !== null && folder ? { key: 'summary.outlook_move_messages', values: { count, folder } } : null;
    }
    // outlook_update_messages has no template: main's text names each change (flag, read state, categories) and a
    // count-only translation would hide them, so it is shown as main wrote it.
    case 'outlook_delete_message': return { key: 'summary.outlook_delete_message' };
    case 'outlook_read_message': return { key: 'summary.outlook_read_message' };
    case 'outlook_create_mail_folder':
      return typeof args?.name === 'string' ? { key: 'summary.outlook_create_mail_folder', values: { name: `⁨${args.name}⁩` } } : null;
    default: return null;
  }
}

const isoOf = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) && !Number.isNaN(Date.parse(value)) ? new Date(value) : null;
/** An exact instant in the owner's locale and zone: date, time (seconds when it has them) and the zone's name. */
function dateTimeOptions(date: Date, timeZone?: string): Intl.DateTimeFormatOptions {
  return {
    year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    ...(date.getUTCSeconds() ? { second: '2-digit' } : {}), timeZoneName: 'short', ...(timeZone ? { timeZone } : {}),
  };
}
function formatInstant(date: Date, locale?: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(locale, dateTimeOptions(date, timeZone)).format(date);
}
function formatSpan(start: Date, end: Date, locale?: string, timeZone?: string): string {
  const fmt = new Intl.DateTimeFormat(locale, dateTimeOptions(start.getUTCSeconds() ? start : end, timeZone));
  return typeof fmt.formatRange === 'function' ? fmt.formatRange(start, end) : `${fmt.format(start)} – ${fmt.format(end)}`;
}
/** The exact text main's summary gives an instant (OutlookTools utcText), so only that structured fragment is replaced. */
const utcText = (iso: string) => {
  const value = new Date(iso).toISOString();
  return `${value.slice(0, value.slice(17, 19) !== '00' ? 19 : 16)} UTC`;
};
/** Replaces the last occurrence of `fragment`: main writes the date filters after the quoted subject and sender. */
function replaceLast(text: string, fragment: string, next: string): string {
  const at = text.lastIndexOf(fragment);
  return at < 0 ? text : text.slice(0, at) + next + text.slice(at + fragment.length);
}

/**
 * A decided step's one-line summary: in another language than English, the template-built summary when the tool has
 * one; otherwise main's own text, exactly as English always showed it.
 */
export function hyperBotStepSummary(approval: ApprovalShape & Pick<HyperBotsApproval, 'summary'>, locale: string): string {
  if (locale !== 'en-US') {
    const translated = hyperBotDisplayText(summaryText(approval));
    if (translated) return translated;
  }
  return approval.summary;
}

/**
 * The approval's summary for the card. Only structured date filters are reformatted, from the call's own values, into
 * the owner's locale and zone with the exact cutoff (date, time, zone); a subject, a sender and every other text the bot
 * or the owner typed stay exactly as given. In another language than English the Outlook organizing summaries are
 * built from their templates. Anything else is main's text unchanged.
 */
export function hyperBotFormatApprovalSummary(approval: ApprovalShape & Pick<HyperBotsApproval, 'summary'>, locale?: string, timeZone?: string): string {
  const { summary } = approval;
  const args = approval.args as Record<string, unknown> | null | undefined;
  if (locale && locale !== 'en-US') {
    const translated = hyperBotDisplayText(summaryText(approval));
    if (translated) return translated;
  }
  if (approval.tool === 'outlook_list_events') {
    const start = isoOf(args?.start), end = isoOf(args?.end);
    if (!start || !end) return summary;
    return replaceLast(summary, `${utcText(start.toISOString()).slice(0, -4)} to ${utcText(end.toISOString())}`, formatSpan(start, end, locale, timeZone));
  }
  if (approval.tool === 'outlook_list_messages') {
    let out = summary;
    // Main writes " before …" after " since …": the later one is replaced first so the earlier one is found after it.
    for (const field of ['before', 'since'] as const) {
      const date = isoOf(args?.[field]);
      if (!date) continue;
      out = replaceLast(out, ` ${field} ${utcText(date.toISOString())}`, ` ${field} ${formatInstant(date, locale, timeZone)}`);
    }
    return out;
  }
  return summary;
}

export type HyperBotToolRowCategory = 'explore' | 'edit' | 'command' | 'action';

export type HyperBotToolRowStatus = 'running' | 'done' | 'failed' | 'denied';

export interface HyperBotFormattedToolRow {
  category: HyperBotToolRowCategory;
  verb: string;
  target?: string;
  fileName?: string;
  range?: string;
  addedLines?: number;
  removedLines?: number;
  commandLabel?: string;
  isError?: boolean;
  errorText?: string;
  /** What a patch did to its first file (a deleted or moved file is gone under this name). */
  fileVerb?: 'edited' | 'created' | 'deleted' | 'moved';
}

type HyperBotFileVerb = 'edited' | 'created' | 'deleted' | 'moved' | 'savedTemplate';
/**
 * A file step claims its change only once it is done. While it runs it says Editing, a failed or declined step says
 * Could not edit, and a step whose outcome is unknown says May have edited.
 */
function fileStepVerb(verb: HyperBotFileVerb, status: HyperBotToolRowStatus, uncertain: boolean | undefined, translate: typeof tr): string {
  const state = uncertain ? 'unknown' : status === 'running' ? 'running' : status === 'failed' || status === 'denied' ? 'failed' : null;
  return translate(state ? `hyperBots.cot.verbState.${verb}.${state}` : 'hyperBots.cot.verb.' + verb);
}

function fileBasename(raw: string): string {
  const cleaned = raw.trim().replace(/^files[\\/]/i, '');
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? cleaned;
}

function firstStringArg(args: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
  if (!args) return undefined;
  for (const key of keys) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return undefined;
}

function patchStatsFromArgs(args: Record<string, unknown> | undefined): { fileName?: string; addedLines?: number; removedLines?: number; verbKey?: 'edited' | 'created' | 'deleted' | 'moved' } {
  if (!args) return {};
  const added = typeof args.addedLines === 'number' && Number.isFinite(args.addedLines) ? args.addedLines : undefined;
  const removed = typeof args.removedLines === 'number' && Number.isFinite(args.removedLines) ? args.removedLines : undefined;
  const files = Array.isArray(args.files) ? args.files.filter((f): f is string => typeof f === 'string' && !!f.trim()) : [];
  if (added !== undefined || removed !== undefined || files.length) {
    // A stored step keeps what the patch did to its first file; older ones do not, and their verb is unknown.
    const verbKey = (['edited', 'created', 'deleted', 'moved'] as const).find(verb => verb === args.fileVerb);
    return { fileName: files[0] ? fileBasename(files[0]) : undefined, addedLines: added, removedLines: removed, verbKey };
  }
  if (typeof args.patch !== 'string') return {};
  const lines = args.patch.split(/\r?\n/);
  let plus = 0;
  let minus = 0;
  let fileName: string | undefined;
  let verbKey: 'edited' | 'created' | 'deleted' | 'moved' = 'edited';
  for (const line of lines) {
    const op = /^\*\*\*\s+(Add|Update|Delete)\s+File:\s+(.+)$/.exec(line);
    if (op && !fileName) {
      fileName = fileBasename(op[2]!);
      verbKey = op[1] === 'Add' ? 'created' : op[1] === 'Delete' ? 'deleted' : 'edited';
      continue;
    }
    if (/^\*\*\*\s+Move to:\s+/.test(line)) {
      verbKey = 'moved';
      continue;
    }
    if (line.startsWith('+') && !line.startsWith('+++')) plus++;
    else if (line.startsWith('-') && !line.startsWith('---')) minus++;
  }
  return {
    fileName,
    ...(plus > 0 || minus > 0 ? { addedLines: plus, removedLines: minus } : {}),
    verbKey,
  };
}

/** Strips redundant leading "<Tool Label> · " prefixes that Hyper-Bot file/artifact tools emit in summary strings. */
function cleanSummaryTarget(tool: string, summary: string | undefined, translate: typeof tr): string | undefined {
  if (!summary?.trim()) return undefined;
  let text = summary.trim();
  const labels = [
    hyperBotToolLabel(tool, translate),
    HYPER_BOTS_TOOLS[tool as keyof typeof HYPER_BOTS_TOOLS]?.label,
  ].filter((v): v is string => Boolean(v));
  for (const label of labels) {
    if (text.toLowerCase() === label.toLowerCase()) return undefined;
    const prefix = label + ' · ';
    if (text.toLowerCase().startsWith(prefix.toLowerCase())) {
      text = text.slice(prefix.length).trim();
    }
  }
  return text || undefined;
}

/**
 * Formats a tool step into Antigravity's clean borderless row anatomy:
 * - File reads/inspections: `Analyzed [icon] basename`
 * - File edits/creates: `Edited [icon] basename +N -M`
 * - Searches/listings: `Searched "query"` / `Listed workspace files`
 * - Actions/commands: `Ran <concise summary>`
 * Never duplicates tool labels or appends "(allowed by policy)".
 */
export function hyperBotFormatToolRow(
  input: {
    tool: string;
    title?: string;
    target?: string;
    args?: Record<string, unknown>;
    status: HyperBotToolRowStatus;
    error?: string;
    /** The approval ended with an unknown outcome: the step may or may not have changed anything. */
    uncertain?: boolean;
  },
  translate: typeof tr = tr,
): HyperBotFormattedToolRow {
  const { tool, title, target, args, status, error, uncertain } = input;
  const isError = status === 'failed';
  const cleanedTarget = target?.trim() || cleanSummaryTarget(tool, title, translate);
  const rawFile = firstStringArg(args, ['name', 'outputName', 'inputName', 'path', 'file']);

  if (tool === 'bot_read_file') {
    const file = rawFile ? fileBasename(rawFile) : cleanedTarget ? fileBasename(cleanedTarget) : undefined;
    const offset = typeof args?.offset === 'number' ? args.offset : undefined;
    const limit = typeof args?.limit === 'number' ? args.limit : undefined;
    // Offsets and limits count UTF-16 characters, not lines (main/HyperBotFileTools.ts), so the range says characters,
    // counted from 1. The numbers are isolated so they keep their order in a right-to-left row.
    const range = offset !== undefined && offset > 0 && limit
      ? translate('hyperBots.cot.charRange', { namedArgs: { range: `\u2066${offset + 1}\u2013${offset + limit}\u2069` } })
      : undefined;
    return {
      category: 'explore',
      verb: translate('hyperBots.cot.verb.analyzed'),
      fileName: file,
      target: file ?? cleanedTarget,
      range,
      isError,
      errorText: error,
    };
  }

  if (tool === 'bot_artifact_inspect') {
    const file = rawFile ? fileBasename(rawFile) : cleanedTarget ? fileBasename(cleanedTarget) : undefined;
    const pages = typeof args?.pages === 'string' && args.pages.trim() ? `p.${args.pages.trim()}` : undefined;
    return {
      category: 'explore',
      verb: translate('hyperBots.cot.verb.inspected'),
      fileName: file,
      target: file ?? cleanedTarget,
      range: pages,
      isError,
      errorText: error,
    };
  }

  if (tool === 'bot_list_files' || tool === 'bot_artifact_template_list') {
    return {
      category: 'explore',
      verb: translate('hyperBots.cot.verb.listed'),
      target: cleanedTarget ?? translate('hyperBots.cot.workspaceFiles'),
      isError,
      errorText: error,
    };
  }

  if (tool === 'bot_search_files') {
    const query = firstStringArg(args, ['query']);
    const file = rawFile ? fileBasename(rawFile) : undefined;
    return {
      category: 'explore',
      verb: translate('hyperBots.cot.verb.searched'),
      fileName: file,
      target: query ? `"${query}"` : cleanedTarget,
      isError,
      errorText: error,
    };
  }

  if (tool === 'bot_apply_patch') {
    const stats = patchStatsFromArgs(args);
    let file = stats.fileName ?? (rawFile ? fileBasename(rawFile) : undefined);
    if (!file && cleanedTarget) {
      const m = /^(?:Update|Add|Delete|Move)\s+(.+)$/i.exec(cleanedTarget);
      file = fileBasename(m ? m[1]!.split(',')[0]! : cleanedTarget);
    }
    const verbKey = stats.verbKey ?? 'edited';
    return {
      category: 'edit',
      verb: fileStepVerb(verbKey, status, uncertain, translate),
      fileVerb: stats.verbKey,
      fileName: file,
      target: file ?? cleanedTarget,
      addedLines: stats.addedLines,
      removedLines: stats.removedLines,
      isError,
      errorText: error,
    };
  }

  if (tool === 'bot_create_file' || tool === 'bot_artifact_create') {
    const file = rawFile ? fileBasename(rawFile) : cleanedTarget ? fileBasename(cleanedTarget) : undefined;
    return {
      category: 'edit',
      verb: fileStepVerb('created', status, uncertain, translate),
      fileName: file,
      target: file ?? cleanedTarget,
      isError,
      errorText: error,
    };
  }

  if (tool === 'bot_artifact_template_create') {
    // Saving a template copies a file into the template library; it does not edit the file.
    const templateName = firstStringArg(args, ['templateName']);
    const file = rawFile ? fileBasename(rawFile) : undefined;
    return {
      category: 'edit',
      verb: fileStepVerb('savedTemplate', status, uncertain, translate),
      fileName: templateName ? undefined : file,
      target: templateName ?? file ?? cleanedTarget,
      isError,
      errorText: error,
    };
  }

  if (tool === 'bot_artifact_edit') {
    const file = rawFile ? fileBasename(rawFile) : cleanedTarget ? fileBasename(cleanedTarget) : undefined;
    return {
      category: 'edit',
      verb: fileStepVerb('edited', status, uncertain, translate),
      fileName: file,
      target: file ?? cleanedTarget,
      isError,
      errorText: error,
    };
  }

  const meta = HYPER_BOTS_TOOLS[tool as keyof typeof HYPER_BOTS_TOOLS];
  const isRead = meta?.access === 'read' || /^(?:.*_)?(?:list|read|get|search|find|inspect)_/.test(tool);
  if (isRead) {
    const summaryText = cleanedTarget ?? hyperBotToolLabel(tool, translate);
    return {
      category: tool.includes('document') || tool.includes('excel') ? 'explore' : 'action',
      verb: translate('hyperBots.cot.verb.read'),
      target: summaryText,
      isError,
      errorText: error,
    };
  }

  const commandLabel = title?.trim() || cleanedTarget || hyperBotToolLabel(tool, translate);
  return {
    category: 'action',
    verb: status === 'running' ? translate('hyperBots.cot.verb.running') : translate('hyperBots.cot.verb.ran'),
    target: commandLabel,
    commandLabel,
    isError,
    errorText: error,
  };
}

/** Builds Antigravity's natural comma-joined group headline: e.g. "Explored files, edited files". */
export function hyperBotToolGroupHeadline(
  categories: readonly HyperBotToolRowCategory[],
  running: boolean,
  translate: typeof tr = tr,
  /** Categories whose only steps are still running: they read "editing files…", never "edited files". */
  unfinished?: ReadonlySet<HyperBotToolRowCategory>,
): string {
  const unique: HyperBotToolRowCategory[] = [];
  for (const cat of categories) if (!unique.includes(cat)) unique.push(cat);
  if (!unique.length) return translate(running ? 'hyperBots.cot.group.acting' : 'hyperBots.cot.group.action');
  if (unique.length === 1) {
    const only = unique[0]!;
    if (running) {
      const activeKey =
        only === 'explore' ? 'exploring' : only === 'edit' ? 'editing' : only === 'command' ? 'running' : 'acting';
      return translate('hyperBots.cot.group.' + activeKey);
    }
    return translate('hyperBots.cot.group.' + only);
  }
  const firstKey = unique[0]!;
  const activeHead = { explore: 'exploring', edit: 'editing', command: 'running', action: 'acting' } as const;
  const head = translate('hyperBots.cot.group.' + (unfinished?.has(firstKey) ? activeHead[firstKey] : firstKey));
  const rest = unique.slice(1).map(cat => {
    const clause = unfinished?.has(cat)
      ? cat === 'explore' ? 'clauseExploring' : cat === 'edit' ? 'clauseEditing' : cat === 'command' ? 'clauseRunning' : 'clauseActing'
      : cat === 'explore'
        ? 'clauseExplore'
        : cat === 'edit'
          ? 'clauseEdit'
          : cat === 'command'
            ? 'clauseCommand'
            : 'clauseAction';
    return translate('hyperBots.cot.group.' + clause);
  });
  return [head, ...rest].join(', ');
}

