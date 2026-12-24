import { HyperBotAttachment, HyperBotFileName, type HyperBotArtifact } from '@shared/HyperBotFiles';
import { HyperBotTemplateFormat, type HyperBotTemplateItem, type HyperBotTemplateOffer } from '@shared/HyperBotTemplates';
import type { HyperBotArtifactTemplates } from './HyperBotArtifactTemplates';
import type { HyperBotsApprovalRecord, HyperBotsToolCall } from './HyperBotsStore';
import { HyperBotCreateFile } from './HyperBotGenerateFiles';
import { hyperBotSafeFormula } from './HyperBotSpreadsheetSafety';

export function hyperBotTemplateItems(store: HyperBotArtifactTemplates, format?: HyperBotTemplateFormat): HyperBotTemplateItem[] {
  return store.list().filter(item => !format || item.formats.includes(format)).slice(0, 40)
    .map(({ templateId, name, description, extension, referenceBytes, created }) => ({
      templateId, name, description: description.slice(0, 200), extension, size: referenceBytes, created,
    }));
}

const fields = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** A directive, upload, or the model's own claim of success can never offer a file for saving. */
export function hyperBotTemplateOffers(completed: HyperBotsApprovalRecord[], shown: (HyperBotArtifact | HyperBotAttachment)[],
  uploads: HyperBotAttachment[]): HyperBotTemplateOffer[] {
  if (completed.some(a => a.tool === 'bot_artifact_template_create')) return [];
  return completed.flatMap(a => {
    if (a.status !== 'done' || !a.result) return [];
    const args = fields(a.args);
    if (args.templateId) return [];
    const copy = a.tool === 'bot_artifact_edit' && args.inputName &&
      ['rewrite', 'replace', 'fill', 'xlsx_ops'].includes(String(args.action));
    const create = a.tool === 'bot_artifact_create' || a.tool === 'bot_create_file';
    if (!copy && !(create && (args.templateName || uploads.some(file => file.type === args.format)))) return [];
    let file: HyperBotAttachment;
    try { file = HyperBotAttachment.parse(JSON.parse(a.result).file); } catch { return []; }
    if (!HyperBotTemplateFormat.safeParse(file.type).success || file.botId !== a.botId ||
        !shown.some(ref => ref.digest === file.digest && ref.name === file.name && ref.projectId === file.projectId && ref.botId === file.botId)) return [];
    return [{ id: a.id, file }];
  });
}

/** Inspect a validated creation proposal, leaving an explicit file reference or an operation on an existing file alone. */
export function hyperBotTemplateCandidate(tool: string, parsed: unknown) {
  const args = fields(parsed);
  const format = HyperBotTemplateFormat.safeParse(args.format).data;
  const edit = tool === 'bot_artifact_edit' && args.templateId && args.action === 'rewrite';
  if (!format || args.templateName || (!edit && tool !== 'bot_artifact_create' && tool !== 'bot_create_file')) return;
  const name = HyperBotFileName.safeParse(edit ? args.outputName ?? 'copy.' + format : args.name).data;
  if (!name) return;
  const exact = format === 'docx' || format === 'pptx';
  return { format, name, exact, tool, args };
}

// Basic bot_create_file sheets use different keys. Preserve data cells and explicit formula safety on the styled path.
function workbook(name: string, sheets: unknown) {
  const file = HyperBotCreateFile.parse({ name, format: 'xlsx', sheets });
  if (file.format !== 'xlsx') throw new Error('Expected a workbook.');
  return { title: name, sheets: file.sheets.map(sheet => {
    const width = Math.max(1, sheet.widths?.length ?? 0, ...sheet.rows.map(row => row.length));
    const first = sheet.rows[0];
    const header = sheet.header !== false && first?.length === width && first.every(value => typeof value === 'string' && value);
    const columns = Array.from({ length: width }, (_, i) => ({
      header: header ? first![i] : String(i + 1), width: Math.min(60, sheet.widths?.[i] ?? 19),
    }));
    const rows = sheet.rows.slice(header ? 1 : 0).map(row => row.map(cell => {
      // A bare string beginning with "=" is literal in bot_create_file, but a formula in Artifact Runtime.
      if (typeof cell === 'string') return { value: cell };
      if (!cell || typeof cell !== 'object') return cell;
      const { value, formula, numberFormat } = cell;
      return {
        ...(formula && typeof value === 'string' && value.startsWith('=') ? { formula: hyperBotSafeFormula(value) } : { value }),
        ...(numberFormat && { style: { number_format: numberFormat } }),
      };
    }));
    return { name: sheet.name, columns, header, rows };
  }) };
}

/** Keep the composed content separate from owner instructions and from public approval arguments. */
export function hyperBotTemplateDraft(before: HyperBotsToolCall, after: HyperBotsToolCall) {
  if (before === after || after.function.name !== 'bot_artifact_edit' ||
      !['bot_create_file', 'bot_artifact_create'].includes(before.function.name)) return [];
  const args = fields(JSON.parse(before.function.arguments));
  const draft = args.spec ?? (args.format === 'docx' ? { blocks: args.blocks } : { slides: args.slides });
  return [{ callId: before.id, content: JSON.stringify(draft) }];
}

/** Only the call source changes. Authorization, binding and execution use the resulting tool's ordinary pipeline. */
export function hyperBotApplyTemplate(call: HyperBotsToolCall, candidate: NonNullable<ReturnType<typeof hyperBotTemplateCandidate>>, templateId: string | null) {
  const { name, format, exact, args, tool } = candidate;
  const destination = { destination: args.destination, projectId: args.projectId };
  if (!templateId && tool === 'bot_artifact_edit') return null; // the model must compose a new file instead
  if (!templateId && !args.templateId) return call;
  const target = !templateId ? { ...args, templateId: undefined }
    : exact ? { format, action: 'rewrite', outputName: name, templateId, ...destination }
    : tool === 'bot_create_file' ? { format, name, spec: workbook(name, args.sheets), templateId, ...destination }
    : { ...args, templateId };
  const next = templateId ? exact ? 'bot_artifact_edit' : 'bot_artifact_create' : tool;
  return { ...call, function: { name: next, arguments: JSON.stringify(target) } };
}

/** The one saved template the owner's words name, ignoring a name that only appears inside a longer named one. */
export function hyperBotNamedTemplate<T extends { name: string }>(text: string, items: readonly T[]): T | undefined {
  const fold = (value: string) => ' ' + value.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim() + ' ';
  const words = fold(text);
  // Where each name appears in the request, as [start, end) spans of the folded text.
  const spans = items.map(item => {
    const name = fold(item.name);
    const found: [number, number][] = [];
    if (name.trim().length < 2) return found;
    for (let at = words.indexOf(name); at >= 0; at = words.indexOf(name, at + 1)) found.push([at, at + name.length]);
    return found;
  });
  const named = items.filter((_, i) => spans[i]!.some(([start, end]) => !spans.some((other, j) => j !== i &&
    other.some(([from, to]) => to - from > end - start && from <= start && end <= to))));
  return named.length === 1 ? named[0] : undefined;
}
