import { z } from 'zod';
import { createHash } from 'node:crypto';
import {
  HYPER_BOT_FILE_READ_LENGTH,
  HyperBotFileName,
  HyperBotProjectId,
  type HyperBotAttachment,
  type HyperBotFileScope,
  type HyperBotProjectRef,
  type HyperBotProjectResolver,
} from '@shared/HyperBotFiles';
import { HYPER_BOTS_TOOLS, type HyperBotsToolName } from '@shared/HyperBots';
import { HyperBotCreateFile, HyperBotCreateFileParameters, hyperBotGenerateFile } from './HyperBotGenerateFiles';
import { HyperBotsToolError, type HyperBotsBinding, type HyperBotsTool } from './HyperBotsRuntime';
import { HyperBotPatchOutcomeError, type HyperBotWorkspace } from './HyperBotWorkspace';
import { hyperBotParsePatch } from './HyperBotPatch';
import { hyperBotValidateDocument } from './HyperBotDocuments';

export type HyperBotScopedRunOptions = NonNullable<Parameters<HyperBotsTool['run']>[3]> & {
  projectId?: string;
};

export type HyperBotResolvedScope = {
  scope: HyperBotFileScope;
  botId: string;
  project?: HyperBotProjectRef;
  destination: string;
};

/** What the runtime knows about the request a call belongs to: the files the owner attached to it (bot folder). */
export type HyperBotToolContext = { uploads?: readonly HyperBotAttachment[] };

/** Reads: the bot folder unless a projectId names a project's files folder. */
export const HyperBotScopeFields = {
  projectId: HyperBotProjectId.optional().describe('Optional dedicated HyperTask project ID (from hypertask_list_projects) to use that project\'s files folder instead of the bot folder.'),
  storageScope: z.enum(['project', 'bot']).optional().describe('Optional override: "project" requires a project context or projectId; "bot" explicitly targets the bot folder.'),
};

/** Writes: the folder a file is saved in is an explicit part of every call, never a default. */
export const HyperBotDestinationFields = {
  destination: z.enum(['bot', 'project']).describe('Required: where the file is saved. Use "project" with projectId for any file that belongs to or was requested for a HyperTask project (it goes to that project\'s files folder); use "bot" only for your own working files in your bot folder.'),
  projectId: HyperBotProjectId.optional().describe('Required when destination is "project": the dedicated project ID from hypertask_list_projects. Look it up first; never guess one.'),
};
export type HyperBotDestinationArgs = { destination: 'bot' | 'project'; projectId?: string };

export function hyperBotCheckDestination(args: Partial<HyperBotDestinationArgs>, ctx: z.RefinementCtx) {
  if (args.destination === 'project' && !args.projectId) {
    ctx.addIssue({ code: 'custom', path: ['projectId'], message: 'destination "project" needs the projectId from hypertask_list_projects.' });
  }
  if (args.destination === 'bot' && args.projectId) {
    ctx.addIssue({ code: 'custom', path: ['projectId'], message: 'Set destination to "project" to save in a project folder, or remove projectId.' });
  }
}

/**
 * Write calls stored before `destination` existed (approvals and transcripts) keep the folder they were bound to and
 * shown with: a projectId or storageScope "project" meant the project folder, anything else the bot folder.
 */
export function hyperBotLegacyDestination(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value) || 'destination' in value) return value;
  const { storageScope, ...rest } = value as Record<string, unknown>;
  return { ...rest, destination: storageScope !== 'bot' && (rest.projectId !== undefined || storageScope === 'project') ? 'project' : 'bot' };
}

async function resolveProjectScope(botId: string, projectId: string, resolveProject?: HyperBotProjectResolver): Promise<HyperBotResolvedScope> {
  const parsedId = HyperBotProjectId.safeParse(projectId);
  if (!parsedId.success) {
    throw new Error(`Invalid projectId "${projectId}". Call hypertask_list_projects to find a valid dedicated project ID.`);
  }
  if (!resolveProject) {
    throw new Error('Project file folders are unavailable in this session.');
  }
  const project = await resolveProject(parsedId.data);
  if (!project || project.id !== parsedId.data) {
    throw new Error(`Project "${parsedId.data}" was not found or is inaccessible. Call hypertask_list_projects to find a valid dedicated project ID.`);
  }
  return {
    scope: { kind: 'project', projectId: project.id },
    botId,
    project,
    destination: 'Project folder · ' + project.name,
  };
}

export async function hyperBotResolveFileScope(
  botId: string,
  args: { projectId?: string; storageScope?: 'project' | 'bot'; destination?: 'bot' | 'project' },
  contextProjectId: string | undefined,
  resolveProject?: HyperBotProjectResolver,
): Promise<HyperBotResolvedScope> {
  // A write names its folder; only that folder is used.
  if (args.destination === 'bot') {
    if (args.projectId) throw new Error('Set destination to "project" to save in a project folder, or remove projectId.');
    return { scope: { kind: 'bot', botId }, botId, destination: 'Bot folder' };
  }
  if (args.destination === 'project') {
    if (!args.projectId) throw new Error('destination "project" needs the projectId from hypertask_list_projects.');
    return resolveProjectScope(botId, args.projectId, resolveProject);
  }
  if (args.storageScope === 'bot') {
    if (args.projectId) {
      throw new Error('Cannot specify both storageScope "bot" and a projectId.');
    }
    return { scope: { kind: 'bot', botId }, botId, destination: 'Bot folder' };
  }

  const effectiveProjectId = args.projectId ?? contextProjectId;
  if (!effectiveProjectId) {
    if (args.storageScope === 'project') {
      throw new Error('Specify a projectId from hypertask_list_projects when storageScope is "project".');
    }
    return { scope: { kind: 'bot', botId }, botId, destination: 'Bot folder' };
  }
  return resolveProjectScope(botId, effectiveProjectId, resolveProject);
}

/**
 * Immediately before a write: the project must still be one the owner can access (it may have changed during generation).
 * `sameName`: also refuse when the project now shows another name than the one the owner approved.
 */
export async function hyperBotConfirmScope(resolved: HyperBotResolvedScope, resolveProject?: HyperBotProjectResolver, options?: { sameName?: boolean }): Promise<void> {
  if (resolved.scope.kind !== 'project') return;
  const projectId = resolved.scope.projectId;
  const project = await resolveProject?.(projectId).catch(() => null);
  if (!project || project.id !== projectId) {
    throw new HyperBotsToolError('refused', `The project "${resolved.project?.name ?? projectId}" is no longer accessible, so nothing was saved.`);
  }
  if (options?.sameName && project.name !== resolved.project?.name) {
    throw new HyperBotsToolError('refused', `The project "${resolved.project?.name ?? projectId}" was renamed after this call was approved, so nothing was saved. Propose the call again.`);
  }
}

/** The binding of a call that reads or writes `resolved`: its folder is the approval's destination. */
export function hyperBotScopeBinding(resolved: HyperBotResolvedScope, kind: string, extra: unknown[] = []): HyperBotsBinding {
  return {
    destination: resolved.destination,
    fingerprint: createHash('sha256').update(JSON.stringify([kind, resolved.scope, ...extra])).digest('hex'),
  };
}

const Offset = z.int().min(0).optional();
const List = z.strictObject({ offset: Offset, limit: z.int().min(1).max(40).optional(), ...HyperBotScopeFields });
const Read = z.strictObject({ name: HyperBotFileName, offset: Offset, limit: z.int().min(1).max(HYPER_BOT_FILE_READ_LENGTH).optional(), ...HyperBotScopeFields });
const Search = z.strictObject({
  query: z.string().trim().min(1).max(120),
  name: HyperBotFileName.optional(),
  offset: Offset,
  limit: z.int().min(1).max(8).optional(),
  ...HyperBotScopeFields,
});
const PatchParameters = z.strictObject({ patch: z.string().min(1).max(32_000), ...HyperBotDestinationFields });
const Patch = PatchParameters.superRefine(hyperBotCheckDestination);

const CreateFileParametersWithScope = HyperBotCreateFileParameters.extend(HyperBotDestinationFields);
const CreateFileWithScope = CreateFileParametersWithScope.superRefine((value, ctx) => {
  hyperBotCheckDestination(value, ctx);
  const { projectId: _p, destination: _d, ...fileFields } = value;
  const parsed = HyperBotCreateFile.safeParse(fileFields);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
    }
  }
});

/** Parses calls the runtime stored, including write calls stored before `destination` existed. */
export function hyperBotStoredArgs<S extends z.ZodType>(schema: S, legacy: boolean): z.ZodType<z.output<S>> {
  return (legacy ? z.preprocess(hyperBotLegacyDestination, schema) : schema) as unknown as z.ZodType<z.output<S>>;
}

function fileTool<S extends z.ZodType>(
  name: HyperBotsToolName,
  description: string,
  schema: S,
  perform: (
    botId: string,
    args: z.output<S>,
    signal: AbortSignal,
    options: HyperBotScopedRunOptions,
    fingerprint: string | null | undefined,
  ) => unknown | Promise<unknown>,
  parameters: z.ZodType = schema,
  resolveProject?: HyperBotProjectResolver,
): HyperBotsTool {
  const stored = hyperBotStoredArgs(schema, HYPER_BOTS_TOOLS[name].access === 'write');
  return {
    name,
    access: HYPER_BOTS_TOOLS[name].access,
    description,
    parameters: z.toJSONSchema(parameters, { target: 'draft-7', io: 'input' }),
    parse: args => schema.parse(args),
    parseStored: args => stored.parse(args),
    summarize: args => HYPER_BOTS_TOOLS[name].label + (args && typeof args === 'object' && 'name' in args ? ' · ' + args.name : ''),
    async run(args, signal, fingerprint, options) {
      signal.throwIfAborted();
      const scoped = options as HyperBotScopedRunOptions | undefined;
      if (!scoped?.botId) throw new HyperBotsToolError('refused', 'The bot folder is unavailable.');
      try { return await perform(scoped.botId, stored.parse(args), signal, scoped, fingerprint); }
      catch (error) {
        signal.throwIfAborted();
        if (error instanceof HyperBotPatchOutcomeError) throw error;
        if (error instanceof HyperBotsToolError) throw error;
        throw new HyperBotsToolError('refused', error instanceof Error ? error.message : 'The folder operation failed.');
      }
    },
    // Every file call names its folder on the approval and activity record, resolved when it is proposed and again
    // right before it runs.
    bind: async (args, signal, botId) => {
      signal.throwIfAborted();
      if (!botId) throw new Error('The bot folder is unavailable.');
      const parsed = stored.parse(args) as { projectId?: string; storageScope?: 'project' | 'bot'; destination?: 'bot' | 'project' };
      return hyperBotScopeBinding(await hyperBotResolveFileScope(botId, parsed, undefined, resolveProject), 'read');
    },
  };
}

const changedAfterApproval = () => new HyperBotsToolError('refused', 'A file changed after this call was approved, so nothing was changed. Read it again and propose a new edit.');
/** A new file is bound to the folder and the exact name it is saved under. */
const createBinding = (resolved: HyperBotResolvedScope, name: string) => hyperBotScopeBinding(resolved, 'create', [name]);
const nameChanged = (asked: string, now: string) => new HyperBotsToolError('refused',
  `The name "${asked}" would now be saved as "${now}", not the name the owner approved, so nothing was saved. Propose the call again so the owner sees the new name.`);

/** One line naming what a patch does to each file: "Delete notes.md, old.md; Add plan.md". */
function patchSummary(patch: unknown): string {
  try {
    const parts = new Map<string, string[]>();
    for (const operation of hyperBotParsePatch(String(patch))) {
      const moveTo = operation.kind === 'update' ? operation.moveTo : undefined;
      const verb = moveTo ? 'Move' : operation.kind === 'add' ? 'Add' : operation.kind === 'delete' ? 'Delete' : 'Update';
      parts.set(verb, [...parts.get(verb) ?? [], moveTo ? `${operation.name} to ${moveTo}` : operation.name]);
    }
    return [...parts].map(([verb, names]) => `${verb} ${names.join(', ')}`).join('; ') || HYPER_BOTS_TOOLS.bot_apply_patch.label;
  } catch { return HYPER_BOTS_TOOLS.bot_apply_patch.label; }
}

function patchPlan(workspace: HyperBotWorkspace, resolved: HyperBotResolvedScope, patch: string) {
  const operations = hyperBotParsePatch(patch);
  const known = new Set(workspace.listScope(resolved.scope).map(file => file.name));
  const digests = new Map<string, string>();
  const card = operations.flatMap(operation => {
    const { name, kind } = operation;
    if (kind !== 'add') {
      if (!known.has(name)) throw new Error('File not found: ' + name);
      digests.set(name, workspace.referenceInScope(resolved.scope, name, { botId: resolved.botId, projectName: resolved.project?.name }).digest);
    }
    const moveTo = kind === 'update' ? operation.moveTo : undefined;
    // Each row's id names the operation, so the card's headline, risk and button say what the patch really does.
    if (moveTo) return [{ id: 'file-move-from', label: 'Move from', value: 'files/' + name }, { id: 'file-move-to', label: 'Move to', value: 'files/' + moveTo }];
    return [{ id: 'file-' + kind, label: kind === 'add' ? 'Add' : kind === 'delete' ? 'Delete' : 'Update', value: 'files/' + name }];
  });
  const fingerprint = createHash('sha256').update(JSON.stringify([resolved.scope, card, [...digests.values()]])).digest('hex');
  return { operations, card, digests, fingerprint };
}

function bindPatch(workspace: HyperBotWorkspace, resolveProject?: HyperBotProjectResolver): NonNullable<HyperBotsTool['bind']> {
  const stored = hyperBotStoredArgs(Patch, true);
  return async (args, signal, botId) => {
    signal.throwIfAborted();
    if (!botId) throw new Error('The bot folder is unavailable.');
    const parsed = stored.parse(args);
    const resolved = await hyperBotResolveFileScope(botId, parsed, undefined, resolveProject);
    const { operations, card, fingerprint } = patchPlan(workspace, resolved, parsed.patch);
    return {
      destination: resolved.destination,
      fingerprint,
      card,
      ...(operations.every(operation => operation.kind === 'add') && { newFilesOnly: true as const }),
      ...(resolved.scope.kind === 'project' && { projectWrite: true as const }),
    };
  };
}

async function verifyFile(workspace: HyperBotWorkspace, file: ReturnType<HyperBotWorkspace['createInScope']>, signal: AbortSignal) {
  try {
    const { text, truncated, extractionWarnings, ...structure } = await workspace.extract(file, signal);
    const warnings = [
      ...(truncated ? ['Text extraction reached its limit.'] : []),
      ...(!text ? ['No readable text was found.'] : []),
      ...(extractionWarnings ? [extractionWarnings + ' warning(s) from the Word extractor.'] : []),
    ];
    return { readable: true, ...structure, preview: text.slice(0, 800).split('\n').slice(0, 8).join('\n'), warnings };
  } catch {
    return { readable: false, warnings: [signal.aborted ? 'Read-back was interrupted.' : 'The saved file could not be read back.'] };
  }
}

export function hyperBotFileTools(workspace: HyperBotWorkspace, resolveProject?: HyperBotProjectResolver): HyperBotsTool[] {
  const storedCreate = hyperBotStoredArgs(CreateFileWithScope, true);
  const tool: typeof fileTool = (name, description, schema, perform, parameters = schema) =>
    fileTool(name, description, schema, perform, parameters, resolveProject);
  return [
    tool(
      'bot_list_files',
      'List files in your bot folder or a specific project\'s files folder (pass projectId from hypertask_list_projects) with names, byte sizes, and modified timestamps. Use offset and limit to page, passing nextOffset to continue.',
      List,
      async (botId, { offset = 0, limit = 40, projectId, storageScope }, _signal, options) => {
        const resolved = await hyperBotResolveFileScope(botId, { projectId, storageScope }, options.projectId, resolveProject);
        const files = workspace.listScope(resolved.scope);
        return {
          files: files.slice(offset, offset + limit),
          nextOffset: offset + limit < files.length ? offset + limit : null,
          ...(resolved.project && { projectId: resolved.project.id, projectName: resolved.project.name }),
        };
      },
    ),
    tool(
      'bot_read_file',
      'Read extracted text from a text, PDF, Word, Excel or PowerPoint file in your bot folder or a project\'s files folder (pass projectId). Offsets and limits are in UTF-16 characters. Pass nextOffset to continue.',
      Read,
      async (botId, { name, offset = 0, limit = HYPER_BOT_FILE_READ_LENGTH, projectId, storageScope }, signal, options) => {
        const resolved = await hyperBotResolveFileScope(botId, { projectId, storageScope }, options.projectId, resolveProject);
        const { text, truncated } = await workspace.extractInScope(resolved.scope, name, signal);
        return {
          name,
          offset,
          text: text.slice(offset, offset + limit),
          nextOffset: offset + limit < text.length ? offset + limit : null,
          truncated,
          ...(resolved.project && { projectId: resolved.project.id, projectName: resolved.project.name }),
        };
      },
    ),
    tool(
      'bot_search_files',
      'Grep extracted text for a literal phrase (case-insensitive), optionally in one file, inside your bot folder or a project\'s files folder (pass projectId). Returns up to three matching lines per file with line and character offsets.',
      Search,
      async (botId, { name, query, offset = 0, limit = 8, projectId, storageScope }, signal, options) => {
        const resolved = await hyperBotResolveFileScope(botId, { projectId, storageScope }, options.projectId, resolveProject);
        const result = await workspace.searchInScope(resolved.scope, query, { name, offset, limit }, signal);
        return {
          ...result,
          ...(resolved.project && { projectId: resolved.project.id, projectName: resolved.project.name }),
        };
      },
    ),
    {
      ...tool(
      'bot_create_file',
      'Create and attach a new file to your reply. A new Word file is plain: it never has the design (pictures, frames, headers, footers, colours, fonts) of a file the owner attached, so never use this to translate, change or keep the design of an attached file; edit that file with bot_artifact_edit instead. Always set destination: "project" with the projectId (from hypertask_list_projects) for a file that belongs to a HyperTask project, so it is saved in that project\'s files folder; "bot" saves it in your bot folder. Supply a matching name and format. Word takes blocks, Excel takes sheets, PowerPoint takes slides, and md/txt/csv/json/html take text. For an Excel formula use {"value":"=SUM(A1:A5)","formula":true}; ordinary strings stay text. A numbered suffix is added to duplicate names.',
      CreateFileWithScope,
      async (botId, rawArgs, signal, options, fingerprint) => {
        const { projectId, destination, ...fileFields } = rawArgs;
        const createArgs = HyperBotCreateFile.parse(fileFields);
        const resolved = await hyperBotResolveFileScope(botId, { projectId, destination }, undefined, resolveProject);
        const { bytes, type } = await hyperBotGenerateFile(createArgs, { author: options.botName });
        await hyperBotValidateDocument(createArgs.name, bytes, signal);
        await hyperBotConfirmScope(resolved, resolveProject);
        signal.throwIfAborted();
        // Right before writing: the name the card showed must still be the one the file gets. A file saved under that
        // name meanwhile would move the new one to another name, so nothing is written and the owner is asked again.
        const name = workspace.availableName(resolved.scope, createArgs.name);
        if (fingerprint && createBinding(resolved, name).fingerprint !== fingerprint) throw nameChanged(createArgs.name, name);
        options.beforeFileWrite?.();
        const file = workspace.createInScope(resolved.scope, name, bytes, type, {
          botId,
          projectName: resolved.project?.name,
        }, { exactName: true });
        return { file, verification: await verifyFile(workspace, file, signal) };
      },
      CreateFileParametersWithScope,
      ),
      // Resolving the folder when the call is proposed shows it on the approval row and refuses an unknown project
      // before anything is generated. The card names the file as it will be saved: "report (2).xlsx" when report.xlsx exists.
      bind: async (args, signal, botId) => {
        signal.throwIfAborted();
        if (!botId) throw new Error('The bot folder is unavailable.');
        const { projectId, destination, name } = storedCreate.parse(args);
        const resolved = await hyperBotResolveFileScope(botId, { projectId, destination }, undefined, resolveProject);
        const saved = workspace.availableName(resolved.scope, name);
        return {
          ...createBinding(resolved, saved),
          card: [{ label: 'Create', value: 'files/' + saved }],
          newFilesOnly: true as const,
          ...(resolved.scope.kind === 'project' && { projectWrite: true as const }),
        };
      },
    },
    {
      ...tool(
        'bot_apply_patch',
        'Edit .md, .txt, .csv, .json, or .html in your bot folder (destination "bot") or a project\'s files folder (destination "project" with projectId). Use Codex apply_patch syntax: *** Begin Patch, then *** Add File: name (+ lines), *** Delete File: name, or *** Update File: name (optional *** Move to: name, then @@ or @@ context and lines prefixed with space, - or +). End with *** End Patch. Names are relative to the files folder. Read a changed file to verify it and use :artifact{path="file name"} (with projectId="..." for project files) in your reply to share it.',
        Patch,
        async (botId, { patch, projectId, destination }, _signal, options, fingerprint) => {
          const resolved = await hyperBotResolveFileScope(botId, { projectId, destination }, undefined, resolveProject);
          await hyperBotConfirmScope(resolved, resolveProject);
          // The patch applies only to the contents the owner approved: the same plan, read again now, must match.
          const plan = patchPlan(workspace, resolved, patch);
          if (fingerprint && plan.fingerprint !== fingerprint) throw changedAfterApproval();
          const result = workspace.applyPatchInScope(resolved.scope, patch, options.beforeFileWrite, plan.digests);
          return {
            ...result,
            ...(resolved.project && { projectId: resolved.project.id, projectName: resolved.project.name }),
          };
        },
        PatchParameters,
      ),
      bind: bindPatch(workspace, resolveProject),
      summarize: args => patchSummary((args as { patch?: unknown } | null)?.patch),
    },
  ];
}
