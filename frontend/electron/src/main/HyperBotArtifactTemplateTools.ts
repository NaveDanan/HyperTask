// Hyper-Bot tools for reusable artifact templates (Artifact Runtime template-creator skill).
// Artifact Runtime: Copyright (c) 2026 Artifact Runtime Contributors, MIT License.
// See resources/assets/licenses/Artifact-Runtime-MIT.txt.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { HyperBotFileName, hyperBotFileExtension, type HyperBotProjectResolver } from '@shared/HyperBotFiles';
import { HYPER_BOTS_TOOLS, type HyperBotsCardRow } from '@shared/HyperBots';
import type { HyperArtifactBridge } from './HyperArtifactBridge';
import { inputLabel, inputLocator, makeStagingDir, readInput, sanitizePaths, validateInput } from './HyperBotArtifactTools';
import {
  HYPER_BOT_ARTIFACT_TEMPLATE_EXTENSIONS,
  HyperBotArtifactTemplateId,
  hyperBotArtifactTemplateIdFor,
  type HyperBotArtifactTemplateExtension,
  type HyperBotArtifactTemplates,
} from './HyperBotArtifactTemplates';
import { HyperBotScopeFields, hyperBotConfirmScope, hyperBotResolveFileScope, type HyperBotResolvedScope, type HyperBotScopedRunOptions } from './HyperBotFileTools';
import { hyperBotsCoreSlice } from './HyperBotsCoreKit';
import { HyperBotsToolError, type HyperBotsBinding, type HyperBotsTool, type HyperBotsToolContext } from './HyperBotsRuntime';
import type { HyperBotWorkspace } from './HyperBotWorkspace';

const DESTINATION = 'Saved file templates (this account)';
/** A list page's longest description; the full one (with theme and warnings) comes from templateId. */
const LIST_DESCRIPTION = 160;

const singleLine = (max: number) => z.string().trim().min(1).max(max).refine(value => !/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value), 'Use one line without control characters.');

export const HyperBotArtifactTemplateCreateArgs = z.strictObject({
  name: HyperBotFileName.describe('The reference file (.pptx, .docx, .xlsx or .pdf): in your bot folder, a project\'s files folder (pass projectId), or attached to this chat.'),
  templateName: singleLine(80).refine(value => /[\p{L}\p{N}]/u.test(value), 'Include at least one letter or digit.')
    .describe('Display name recognizable in a list, e.g. "Quarterly Operations Deck". Unique per account.'),
  description: z.string().trim().min(1).max(500).describe('When to use the template: the artifact type and the style or audience it is for.'),
  ...HyperBotScopeFields,
});
export const HyperBotArtifactTemplateListArgs = z.strictObject({
  query: singleLine(100).optional().describe('Only templates whose name or description contains this text.'),
  templateId: HyperBotArtifactTemplateId.optional().describe('Read one template in full: description, theme and warnings.'),
  offset: z.int().min(0).max(1_000).optional().describe('Skip this many templates (paging; pass nextOffset).'),
  limit: z.int().min(1).max(40).optional().describe('Templates per page (default 40).'),
});
type CreateArgs = z.output<typeof HyperBotArtifactTemplateCreateArgs>;

const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const refused = (message: string) => new HyperBotsToolError('refused', message);

export function hyperBotArtifactTemplateTools(
  workspace: HyperBotWorkspace,
  bridge: HyperArtifactBridge,
  templates: HyperBotArtifactTemplates,
  resolveProject?: HyperBotProjectResolver,
): HyperBotsTool[] {
  /** What a create call reads and saves, shared by its approval and its run. */
  const plan = (args: CreateArgs, resolved: HyperBotResolvedScope, uploads?: HyperBotsToolContext['uploads']) => {
    const ext = hyperBotFileExtension(args.name) as HyperBotArtifactTemplateExtension;
    if (!HYPER_BOT_ARTIFACT_TEMPLATE_EXTENSIONS.includes(ext)) throw refused('Templates are made from .pptx, .docx, .xlsx or .pdf files.');
    // Only the call's own folder (or the chat's attachments) is read: never a path outside the bot or project folder.
    const input = inputLocator(workspace, resolved, uploads).locate(args.name);
    const templateId = hyperBotArtifactTemplateIdFor(args.templateName);
    if (templates.exists(templateId)) throw refused(`A saved template "${templateId}" already exists. Choose another templateName.`);
    const card: HyperBotsCardRow[] = [
      { label: 'Template', value: `${args.templateName} (${templateId})` },
      { label: 'Reference', value: `${inputLabel(input)} · ${input.upload ? 'Chat attachment' : resolved.destination}` },
      { label: 'Description', value: args.description, long: true },
      { label: 'Saved in', value: 'This account\'s saved file templates. A template keeps a full copy of the reference file, including content its preview does not show.' },
    ];
    // The owner approves the source project and the template by the names the card shows: a rename after approval is refused.
    const fingerprint = (digest: string) => sha256(['artifact-template-create', resolved.scope, resolved.project?.name ?? null, input.name, !!input.upload, digest, args.templateName, args.description]);
    return { ext, input, templateId, card, fingerprint };
  };

  const scope = (botId: string, args: CreateArgs) => hyperBotResolveFileScope(botId, args, undefined, resolveProject);

  const create: HyperBotsTool = {
    name: 'bot_artifact_template_create',
    access: HYPER_BOTS_TOOLS.bot_artifact_template_create.access,
    description: 'Save a reference PowerPoint, Word, Excel or PDF file as a reusable template (Artifact Runtime template-creator): it packages a copy of the file with its theme (fonts, colors, page or slide setup) and a preview image in this account\'s saved templates. The file can be in your bot folder, a project\'s files folder (pass projectId) or attached to this chat. Inspect the file first; the template keeps its full contents. Later, pass the returned templateId to bot_artifact_edit with action "rewrite" to preserve its structure and change the requested text. bot_artifact_create only inherits its design for a newly composed file.',
    parameters: z.toJSONSchema(HyperBotArtifactTemplateCreateArgs, { target: 'draft-7', io: 'input' }),
    parse: args => HyperBotArtifactTemplateCreateArgs.parse(args),
    summarize: args => `${HYPER_BOTS_TOOLS.bot_artifact_template_create.label} · ${(args as CreateArgs).templateName}`,
    bind: async (raw, signal, botId, context): Promise<HyperBotsBinding> => {
      signal.throwIfAborted();
      if (!botId) throw new Error('The bot folder is unavailable.');
      const args = HyperBotArtifactTemplateCreateArgs.parse(raw);
      const p = plan(args, await scope(botId, args), context?.uploads);
      const referenceDigest = readInput(workspace, p.input).digest;
      return { destination: DESTINATION, fingerprint: p.fingerprint(referenceDigest), referenceDigest, card: p.card };
    },
    async run(raw, signal, fingerprint, options) {
      signal.throwIfAborted();
      const scoped = options as HyperBotScopedRunOptions | undefined;
      if (!scoped?.botId) throw refused('The bot folder is unavailable.');
      let stagingDir: string | undefined;
      try {
        const args = HyperBotArtifactTemplateCreateArgs.parse(raw);
        const resolved = await scope(scoped.botId, args);
        const p = plan(args, resolved, scoped.uploads);
        const read = readInput(workspace, p.input);
        if (fingerprint && p.fingerprint(read.digest) !== fingerprint) {
          throw refused('The reference file changed after this call was approved, so no template was saved. Propose the call again.');
        }
        await validateInput(p.input.name, read.bytes, signal);
        templates.assertCapacity(read.bytes.length);
        stagingDir = makeStagingDir();
        const reference = path.join(stagingDir, `reference.${p.ext}`);
        fs.writeFileSync(reference, read.bytes, { mode: 0o600 });
        const outDir = path.join(stagingDir, 'out');
        fs.mkdirSync(outDir);
        const result = await bridge.createTemplate({ reference, outDir, name: args.templateName, description: args.description }, { cwd: stagingDir, signal });
        if (!result.ok) {
          const details = result.details ? ` Details: ${JSON.stringify(sanitizePaths(result.details, stagingDir)).slice(0, 800)}` : '';
          throw refused(`${String(sanitizePaths(result.error, stagingDir))}${details}`);
        }
        signal.throwIfAborted();
        // Just before publishing: the source project is still accessible under the name the owner approved.
        await hyperBotConfirmScope(resolved, resolveProject, { sameName: true });
        signal.throwIfAborted();
        scoped.beforeFileWrite?.();
        const template = templates.publish(outDir, { referenceDigest: read.digest, extension: p.ext });
        return {
          template,
          referenceDigest: read.digest,
          source: inputLabel(p.input),
          ...(resolved.project && { projectId: resolved.project.id, projectName: resolved.project.name }),
          next: p.ext==='docx' || p.ext==='pptx'
            ? `Copy this template with bot_artifact_edit, action "rewrite", templateId "${template.templateId}" and format "${p.ext}". The harness preserves its structure and validates the requested changes.`
            : `Create files in this style with bot_artifact_create and templateId "${template.templateId}" (format ${template.formats.join(' or ')}).`,
        };
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof HyperBotsToolError) throw error;
        throw refused(error instanceof Error ? error.message : 'The template could not be saved.');
      } finally {
        if (stagingDir) try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
      }
    },
  };

  const list: HyperBotsTool = {
    name: 'bot_artifact_template_list',
    access: HYPER_BOTS_TOOLS.bot_artifact_template_list.access,
    description: 'List the reusable file templates saved in this account (from bot_artifact_template_create): templateId, name, a short description, kind, the bot_artifact_create formats each can serve and how many packaging warnings it has. Paged: when nextOffset is present, call again with offset: nextOffset. Pass templateId here to read one template in full (description, theme, warnings), or to bot_artifact_edit action "rewrite" to copy a Word/PowerPoint template while changing text. bot_artifact_create inherits only the design for newly composed files.',
    parameters: z.toJSONSchema(HyperBotArtifactTemplateListArgs, { target: 'draft-7', io: 'input' }),
    parse: args => HyperBotArtifactTemplateListArgs.parse(args),
    summarize: () => HYPER_BOTS_TOOLS.bot_artifact_template_list.label,
    bind: async (_raw, signal, botId) => {
      signal.throwIfAborted();
      return { destination: DESTINATION, fingerprint: sha256(['artifact-template-list', botId ?? '']) };
    },
    async run(raw, signal) {
      signal.throwIfAborted();
      const args = HyperBotArtifactTemplateListArgs.parse(raw);
      if (args.templateId) {
        try { return { templates: [templates.get(args.templateId)], count: 1 }; } catch (error) {
          throw refused(error instanceof Error ? error.message : 'The template could not be read.');
        }
      }
      const query = args.query?.toLowerCase();
      const all = templates.list().filter(info => !query || `${info.name}\n${info.description}`.toLowerCase().includes(query));
      // A page lists each template briefly and is sized to fit one stored result, so the runtime never cuts it.
      const brief = all.map(info => {
        const shortened = info.description.length > LIST_DESCRIPTION;
        return {
          templateId: info.templateId, name: info.name,
          description: shortened ? `${info.description.slice(0, LIST_DESCRIPTION - 1).replace(/[\uD800-\uDBFF]$/, '')}…` : info.description,
          ...(shortened && { descriptionShortened: true }),
          kind: info.kind, formats: info.formats, ...(info.warnings.length && { warningCount: info.warnings.length }),
        };
      });
      const { items, total, offset, nextOffset, note } = hyperBotsCoreSlice(brief, args.offset ?? 0, args.limit ?? 40);
      return {
        templates: items,
        count: total,
        offset,
        ...(nextOffset !== undefined && { nextOffset }),
        ...(nextOffset !== undefined && { note: note ?? `Showing ${items.length} of ${total}; call again with offset ${nextOffset} for the rest, or narrow with query.` }),
        ...(!all.length && { note: query ? 'No saved template matches.' : 'No saved templates yet. Save one with bot_artifact_template_create.' }),
      };
    },
  };

  return [list, create];
}
