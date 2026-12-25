import { hyperValidChoice } from '@shared/HyperModels';
import { BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { HYPER_BOT_LAUNCHABLE_TEXT, HYPER_BOT_PREVIEW_BYTES, HyperBotFileTarget, HyperBotProjectFileTarget, HyperBotProjectId, HyperBotUploads, type HyperBotFileBytes, type HyperBotFileScope, HyperBotVaultInput, hyperBotFileExtension, hyperBotIsTextFile, hyperBotSupportsUpload } from '@shared/HyperBotFiles';
import { HyperBotSecretAnswer } from '@shared/HyperBotSecrets';
import { HyperBotTemplateAnswer, HyperBotTemplateChoice, HyperBotTemplateTarget, hyperBotTemplateFileName } from '@shared/HyperBotTemplates';
import { hyperBotTemplateItems } from './HyperBotTemplateChat';
import { HyperBotBrainPath, HyperBotNotesEdit, HyperBotNotesRemove, HyperBotNotesUndo } from '@shared/HyperBotNotes';
import { hyperBotDiskRealPath, hyperBotDiskWrite } from './HyperBotDisk';
import { hyperBotHoldWindowsDirectory } from './HyperBotWindowsFiles';
import type { HyperBotWorkspace } from './HyperBotWorkspace';
import { hyperBotValidateDocument } from './HyperBotDocuments';
import { HyperBotOpenUiInteractionSchema } from '@shared/HyperOpenUiSpec';
import { HyperBotAssetUpdate } from '@shared/HyperBotSkills';
import { HyperBotPersonalizationTarget, HyperBotPersonalizationUpdate } from '@shared/HyperBotPersonalization';
import { HYPER_BOT_AVATAR_SHAPES, HYPER_BOT_AVATAR_COLORS, HYPER_BOTS_TOOLS, HYPER_BOTS_PERMISSION_LEVELS, HYPER_BOTS_READ_POLICIES, HyperBotsChannel as B, hyperBotsAskPolicies, hyperBotsPermissions, hyperBotSetPermissionLevel, type HyperBotsConnections, type HyperBotsEvent, type HyperBotsSnapshot, type HyperBotsToolName } from '@shared/HyperBots';
import { HyperBotPermissionFields, HyperBotStepLimitField, HyperBotsRuntimeError, type HyperBotsRuntime } from './HyperBotsRuntime';
import type { HyperBotsActive, HyperBotsHub, HyperBotsUser } from './HyperBotsHub';
import { SettingsError, toIpcResult } from './settings-error';
import { hyperTrustedWindowAdapter, type HyperWindowSource } from './HyperTrustedWindows';
import { HyperNewsletterConnectionInputSchema, type HyperNewsletterConnection } from './HyperNewsletterConnection';

const uuid = z.uuid();
const slug = z.string().regex(/^[a-z0-9-]{1,32}$/, 'Use 1..32 lowercase letters, digits or dashes.');
const roomId = slug;
const limit = z.int().min(1).max(100_000).optional();
const toolNames = Object.keys(HYPER_BOTS_TOOLS) as [HyperBotsToolName, ...HyperBotsToolName[]];
const readTools = HYPER_BOTS_READ_POLICIES.flatMap(group => group.tools);
/** Text a default app shows rather than runs (a .csv opens in Excel). Other text, scripts and code, is shown in its folder. */
export const HyperBotsArgs = {
  // Who the caller is comes from the core in main (hub.current()), never from the renderer.
  open: z.strictObject({ roomId: roomId.optional(), limit }),
  snapshot: z.strictObject({ roomId, limit, fromMessageId: uuid.optional() }),
  post: z.strictObject({ roomId, clientMessageId: uuid, text: z.string().max(20000), model: z.string().min(1).refine(hyperValidChoice).nullable().optional(), uploads: HyperBotUploads.optional() })
    .refine(({ text, uploads }) => Boolean(text.trim() || uploads?.length), 'Write a message or attach a file.'),
  act: HyperBotOpenUiInteractionSchema.extend({ roomId, clientMessageId: uuid }),
  edit: z.strictObject({ roomId, messageId: uuid, clientMessageId: uuid, seenMessageId: uuid, text: z.string().max(20000) })
    .refine(({ text }) => Boolean(text.trim()), 'Write a message.'),
  decide: z.strictObject({ approvalId: uuid, approved: z.boolean(), delivery: z.enum(['send', 'draft']).optional() }),
  settings: z.strictObject({
    version: z.literal(1),
    permissionLevel: z.enum(HYPER_BOTS_PERMISSION_LEVELS).optional(),
    projectToolsVersion: z.literal(1).optional(),
    projectDistributionVersion: z.literal(1).optional(),
    projectSharingVersion: z.literal(1).optional(),
    outlookRemovalVersion: z.literal(1).optional(),
    fileToolsVersion: z.literal(1).optional(),
    artifactToolsVersion: z.literal(1).optional(),
    artifactTemplateToolsVersion: z.literal(1).optional(),
    projectDocumentsVersion: z.literal(1).optional(),
    liveExcelVersion: z.literal(1).optional(),
    projectCreationVersion: z.literal(1).optional(),
    mailOrganizeVersion: z.literal(1).optional(),
    stepLimit: HyperBotStepLimitField,
    bots: z.array(z.strictObject({ id: slug, name: z.string().trim().min(1).max(40), instructions: z.string().max(4000), model: z.string().refine(hyperValidChoice), tools: z.array(z.enum(toolNames)).max(toolNames.length), avatar: z.strictObject({ shape: z.enum(HYPER_BOT_AVATAR_SHAPES), color: z.enum(HYPER_BOT_AVATAR_COLORS) }).optional(), mode: z.enum(['personal', 'teammate']).optional(), liveExcel: z.boolean().optional(), ...HyperBotPermissionFields })).min(1).max(8),
    rooms: z.array(z.strictObject({ id: slug, name: z.string().trim().min(1).max(40), botIds: z.array(slug).max(8), kind: z.enum(['direct', 'group']).optional() })).min(1).max(24),
    // Only read tools take a policy; one left out is 'ask'.
    policy: z.strictObject(Object.fromEntries(readTools.map(name => [name, z.enum(['ask', 'allow']).optional()]))),
  }).superRefine((settings, ctx) => {
    const direct = new Set<string>();
    settings.rooms.forEach((room, i) => {
      if (room.kind !== 'direct') return;
      if (room.botIds.length !== 1) ctx.addIssue({ code: 'custom', path: ['rooms', i, 'botIds'], message: 'A direct room needs exactly one bot.' });
      const id = room.botIds[0];
      if (id && direct.has(id)) ctx.addIssue({ code: 'custom', path: ['rooms', i], message: 'A bot can have only one direct room.' });
      if (id) direct.add(id);
    });
  }),
};
const MESSAGES: Record<string, string> = {
  not_found: 'That room, bot or approval no longer exists.',
  not_pending: 'That approval was already decided.',
  conflict: 'That message ID was already used for different text.',
  invalid: 'The request is invalid.',
};
/** Runtime refusals become SettingsErrors the renderer can show as-is. */
export function hyperBotsFailure(error: unknown): SettingsError {
  if (error instanceof SettingsError) return error;
  if (error instanceof HyperBotsRuntimeError) {
    const detail = error.message && error.message !== error.code ? error.message : MESSAGES[error.code] ?? 'HyperBots refused the request.';
    return new SettingsError(error.code === 'invalid' ? 'format' : 'state', detail);
  }
  return new SettingsError('other', `HyperBots failed. ${error instanceof Error ? error.message : String(error)}`);
}

const CONNECTIONS_TTL_MS = 15_000;
const CHANNELS = [B.StopRun, B.Open, B.Snapshot, B.Post, B.Act, B.Edit, B.Decide, B.SaveSettings, B.Permissions, B.Skills, B.SaveSkill,
  B.Personalization, B.SavePersonalization, B.ListVault, B.AddVault, B.RemoveVault, B.CopyVault, B.SetVaultBotAccess, B.AnswerSecretRequest, B.OpenSecretSite,
  B.ListFiles, B.OpenFolder, B.ListProjectFolders, B.DeleteFile, B.SaveFile, B.OpenFile, B.ReadFile, B.LaunchFile, B.RevealFile,
  B.ListTemplates, B.OpenTemplate, B.ExportTemplate, B.AnswerTemplate, B.ChooseTemplate,
  B.ListProjectFiles, B.OpenProjectFolder, B.OpenProjectFile, B.SaveProjectFile, B.DeleteProjectFile, B.Notes, B.SaveNotes, B.RemoveNote, B.UndoNotes, B.ResetRoom, B.Models, B.NewsletterConnection, B.SaveNewsletterConnection];

/** When HyperBots could not start (e.g. its state file is unreadable), every call answers with why; the app keeps running. */
export function registerHyperBotsUnavailable(problem: string): () => void {
  for (const channel of CHANNELS) ipcMain.handle(channel, () => toIpcResult(async () => { throw new SettingsError('state', `HyperBots could not start. ${problem}`); }));
  return () => { for (const channel of CHANNELS) ipcMain.removeHandler(channel); };
}

/**
 * Every call first asks the hub who is signed in (verified with the core in main) and acts only on that account's
 * runtime; events are forwarded only from the active runtime.
 */
export function registerHyperBotsIpc(window: HyperWindowSource, deps: { hub: Pick<HyperBotsHub, 'current' | 'onSwitch'>; connections: (user: HyperBotsUser) => Promise<HyperBotsConnections>; models: () => Promise<string[]>; newsletter: Pick<HyperNewsletterConnection, 'status' | 'save'>; onOutlookPresenceChange?: (listener: () => void) => () => void; prepareLiveExcel?: () => Promise<unknown>; onLiveExcelChange?: (listener: () => void) => () => void }): () => void {
  const registry = hyperTrustedWindowAdapter(window);
  let copyPending = false;
  const trusted = (event: IpcMainInvokeEvent) => registry.isTrustedSender(event);
  const handle = <T extends z.ZodType | null, R>(channel: string, schema: T, run: (args: T extends z.ZodType ? z.output<T> : undefined, active: HyperBotsActive, event: IpcMainInvokeEvent) => Promise<R> | R) =>
    ipcMain.handle(channel, (event, args: unknown) => toIpcResult(async () => {
      if (!trusted(event)) throw new SettingsError('state', 'Untrusted HyperBots caller refused.');
      let value: unknown;
      if (schema) {
        const valid = schema.safeParse(args);
        if (!valid.success) throw new SettingsError('format', channel === B.AnswerSecretRequest ? 'Invalid secret request answer.' : valid.error.issues[0]?.message ?? 'Invalid HyperBots request.');
        value = valid.data;
      }
      try {
        const active = await deps.hub.current();
        follow(active.runtime);
        return await run(value as never, active, event);
      } catch (error) { throw hyperBotsFailure(error); }
    }));
  // A windowed read can paint the conversation before Outlook or Jira answers. The event contains no account data.
  // Unwindowed callers still receive a completed connection check.
  const checking = { ready: false as const, problem: 'Checking connection…', checking: true };
  let probe: { key: string; at: number; value: Promise<HyperBotsConnections>; notify: boolean; result?: HyperBotsConnections } | null = null;
  const connections = (user: HyperBotsUser, fresh: boolean, notify: boolean) => {
    if (!fresh && probe?.key === user.key && (!probe.result || Date.now() - probe.at < CONNECTIONS_TTL_MS)) {
      probe.notify ||= notify;
      return probe;
    }
    const entry: NonNullable<typeof probe> = { key: user.key, at: Date.now(), value: deps.connections(user), notify };
    probe = entry;
    void entry.value.then(result => {
      entry.result = result;
    }, () => {
      const failed = { ready: false as const, problem: 'Connection check failed.' };
      entry.result = { model: failed, jira: failed, outlook: failed, newsletter: failed };
    }).then(() => { if (entry.notify && probe === entry && followed) forward({ type: 'connections' }); });
    return entry;
  };
  const snapshot = async ({ runtime, user }: HyperBotsActive, room: string, fresh = false, windowSize?: number, fromMessageId?: string): Promise<HyperBotsSnapshot> => {
    const state = runtime.snapshot(room, windowSize, fromMessageId);
    const entry = connections(user, fresh && windowSize === undefined, windowSize !== undefined);
    if (windowSize !== undefined && !entry.result) return { ...state, connections: { model: checking, jira: checking, outlook: checking, newsletter: checking } };
    return { ...state, connections: entry.result ?? await entry.value };
  };
  handle(B.Open, HyperBotsArgs.open, (args, active) => {
    if (args.roomId) return snapshot(active, args.roomId, true, args.limit);
    const settings = active.runtime.settings();
    const first = args.limit === undefined ? undefined : settings.rooms.find(room => room.kind === 'direct' && room.botIds[0] === settings.bots[0]?.id);
    return snapshot(active, (first ?? settings.rooms[0]!).id, true, args.limit);
  });
  handle(B.Snapshot, HyperBotsArgs.snapshot, (args, active) => snapshot(active, args.roomId, false, args.limit, args.fromMessageId));
  handle(B.Post, HyperBotsArgs.post, (args, { runtime }) => runtime.post({ ...args, templateChat: true }));
  handle(B.AnswerTemplate, HyperBotTemplateAnswer, (args, { runtime }) => runtime.answerTemplate(args));
  handle(B.ChooseTemplate, HyperBotTemplateChoice, (args, { runtime }) => runtime.chooseTemplate(args));
  handle(B.Act, HyperBotsArgs.act, (args, { runtime }) => runtime.act(args));
  handle(B.Edit, HyperBotsArgs.edit, (args, { runtime }) => runtime.edit(args));
  handle(B.Decide, HyperBotsArgs.decide, (args, { runtime }) => runtime.decide(args.approvalId, args.approved, args.delivery));
  handle(B.StopRun, z.strictObject({ runId: uuid }), (args, { runtime }) => runtime.stopRun(args.runId));
  handle(B.SaveSettings, HyperBotsArgs.settings, (args, { runtime }) => {
    const saved = runtime.saveSettings(args);
    // A bot saved with the live Excel switch on gets the Artifact Runtime installed now, not at its first Excel request,
    // and an install that failed is tried again at once. Nothing runs while the switch already shows Excel as ready; the
    // switch's status is checked again when an install starts and ends (onLiveExcelChange).
    if (deps.prepareLiveExcel && saved.bots.some(bot => bot.liveExcel === true) && probe?.result?.excel?.ready !== true) {
      void deps.prepareLiveExcel().catch(() => undefined);
    }
    return saved;
  });
  const levelSchema = z.enum(HYPER_BOTS_PERMISSION_LEVELS);
  handle(B.Permissions, z.union([levelSchema, z.strictObject({ botId: slug, level: levelSchema.optional() })]).optional(), (input, { runtime }) => {
    const current = runtime.settings();
    if (typeof input === 'object') {
      const bot = current.bots.find(row => row.id === input.botId);
      if (!bot) throw new HyperBotsRuntimeError('not_found', 'That bot no longer exists.');
      if (input.level === undefined) return hyperBotsPermissions(current, bot);
      const next = hyperBotSetPermissionLevel(bot, input.level);
      return hyperBotsPermissions(runtime.saveSettings({ ...current, bots: current.bots.map(row => row.id === bot.id ? next : row) }), next);
    }
    if (input === undefined) return hyperBotsPermissions(current);
    return hyperBotsPermissions(runtime.saveSettings({
      ...current,
      permissionLevel: input,
      // As for one bot (hyperBotSetPermissionLevel): Allow choices are cleared, explicit Ask choices stay.
      bots: current.bots.map(bot => bot.permissionLevel === undefined ? { ...bot, toolPolicies: hyperBotsAskPolicies(bot.toolPolicies) } : bot),
    }));
  });
  handle(B.Models, null, () => deps.models());
  handle(B.Skills, null, (_, { runtime }) => runtime.skills());
  handle(B.SaveSkill, HyperBotAssetUpdate, (input, { runtime }) => runtime.saveSkill(input));
  handle(B.Personalization, HyperBotPersonalizationTarget, ({ botId }, { runtime }) => runtime.personalization(botId));
  handle(B.SavePersonalization, HyperBotPersonalizationUpdate, (input, { runtime }) => runtime.savePersonalization(input));
  const entry = z.strictObject({ id: uuid });
  handle(B.ListVault, null, (_, { runtime }) => runtime.vault().list());
  handle(B.AddVault, HyperBotVaultInput, (input, { runtime }) => {
    const vault = runtime.vault();
    vault.add(input);
    return vault.list();
  });
  handle(B.RemoveVault, entry, ({ id }, { runtime }) => {
    const vault = runtime.vault();
    vault.remove(id);
    return vault.list();
  });
  handle(B.CopyVault, entry, async ({ id }, { runtime }, event) => {
    const parent = BrowserWindow.fromWebContents(event.sender);
    const frame = event.senderFrame;
    const vault = runtime.vault();
    const label = vault.list().find(row => row.id === id)?.label;
    if (copyPending || !parent?.isFocused() || !label) throw new SettingsError('state', 'Open the vault in the active window to copy this entry.');
    copyPending = true;
    try {
      const { response } = await dialog.showMessageBox(parent, { type: 'question', title: 'Copy vault credential',
        message: 'Copy this credential to the system clipboard?', detail: label, buttons: ['Cancel', 'Copy'], cancelId: 0, defaultId: 0 });
      if (response !== 1) return false;
      if ((await deps.hub.current()).runtime !== runtime || frame?.detached || frame !== event.sender.mainFrame || !trusted(event)) {
        throw new SettingsError('state', 'This vault session changed.');
      }
      await vault.copy(id);
      return true;
    } finally { copyPending = false; }
  });
  handle(B.SetVaultBotAccess, entry.extend({ botsMayUse: z.boolean() }), ({ id, botsMayUse }, { runtime }) => {
    const vault = runtime.vault();
    vault.setBotAccess(id, botsMayUse);
    return vault.list();
  });
  handle(B.AnswerSecretRequest, HyperBotSecretAnswer, (input, { runtime }) => runtime.answerSecretRequest(input));
  handle(B.OpenSecretSite, z.strictObject({ requestId: uuid }), ({ requestId }, { runtime }) => {
    const site = runtime.secretSite(requestId);
    if (!site) throw new SettingsError('state', 'This credential site is unavailable.');
    return shell.openExternal(site);
  });
  // A projectId addresses that project's files folder (shared by the account's bots), never the bot folder, and only
  // while the signed-in owner can access the project in the current workspace (the check the bots' file tools use).
  const FolderTarget = HyperBotPersonalizationTarget.extend({ projectId: HyperBotProjectId.optional() });
  const folderScope = ({ botId, projectId }: { botId: string; projectId?: string }, runtime: HyperBotsRuntime): Promise<HyperBotFileScope> =>
    runtime.fileScope(botId, projectId);
  // With botInstance, only while it is the bot's current instance (a reply names files of the bot that wrote it).
  handle(B.ListFiles, FolderTarget.extend({ botInstance: z.uuid().optional() }), async (input, { runtime }) => {
    const scope = await folderScope(input, runtime);
    return runtime.workspace(input.botId, input.botInstance).listScope(scope);
  });
  handle(B.ListProjectFolders, null, (_, { runtime }) => runtime.projectFolders());
  /** A brain area file addressed by the Files view (folder memory or soul): its path and current text. */
  const brainFile = (input: HyperBotFileTarget, runtime: HyperBotsRuntime) => {
    if (!input.folder) return undefined;
    if (input.projectId) throw new SettingsError('format', 'Memory and soul files belong to a bot, not a project.');
    const brainPath = HyperBotBrainPath.safeParse(input.folder + '/' + input.name);
    if (!brainPath.success) throw new SettingsError('format', 'This is not a memory or soul file.');
    const view = runtime.notes(input.botId);
    const file = view.files.find(entry => entry.path === brainPath.data);
    if (!file) throw new SettingsError('state', 'This file was removed or changed.');
    return { path: brainPath.data, content: file.content, revision: view.revision };
  };
  handle(B.DeleteFile, HyperBotFileTarget, async (input, { runtime }) => {
    const scope = await folderScope(input, runtime);
    const workspace = runtime.workspace(input.botId, input.botInstance);
    const brain = brainFile(input, runtime);
    if (brain) {
      runtime.removeNote(input.botId, brain.path, brain.revision);
      return workspace.listScope(scope);
    }
    if (input.digest) workspace.readFile(input);
    // The brain's indexes go through the brain: a deleted index is rebuilt from its areas, and the change is recorded.
    const index = !input.projectId && ['MEMORY.md', 'SOUL.md'].find(name => name.toLowerCase() === input.name.toLowerCase());
    if (index) runtime.removeNote(input.botId, index, runtime.notes(input.botId).revision);
    else workspace.deleteFile(input);
    return workspace.listScope(scope);
  });
  const open = async (target: string) => {
    const error = await shell.openPath(target);
    if (error) throw new SettingsError('state', 'The operating system could not open this item.');
  };
  handle(B.OpenFolder, FolderTarget, async (input, { runtime }) => {
    const scope = await folderScope(input, runtime);
    const workspace = runtime.workspace(input.botId);
    // A project opens straight at its files; a bot opens at its folder (files, MEMORY.md, SOUL.md).
    const folder = scope.kind === 'project' ? workspace.ensureScopeFilesDir(scope) : workspace.ensureFolder(input.botId);
    const release = hyperBotHoldWindowsDirectory(folder);
    try { await open(hyperBotDiskRealPath(folder)); } finally { release(); }
  });
  /**
   * Opens a stored file: text comes back for the in-app preview, a supported document opens from a temporary copy in its
   * app, anything else is shown in its folder. `recheck` confirms the target is still addressable after validation.
   * `external` opens plain text in its app too (the preview panel's "Open in default app"); scripts and code show in their folder.
   */
  const openStored = async (runtime: HyperBotsRuntime, name: string, data: Buffer, file: () => string, recheck: () => unknown, external = false) => {
    // Opened in its default app, a script or code file may run (.js runs in Windows Script Host), so it is shown in its folder.
    const script = external && hyperBotIsTextFile(name) && !HYPER_BOT_LAUNCHABLE_TEXT.has(hyperBotFileExtension(name));
    if (!hyperBotSupportsUpload(name) || script) {
      const target = file();
      const release = hyperBotHoldWindowsDirectory(path.dirname(target));
      try { shell.showItemInFolder(hyperBotDiskRealPath(target)); } finally { release(); }
      return null;
    }
    const type = await hyperBotValidateDocument(name, data);
    if ((await deps.hub.current()).runtime !== runtime) throw new SettingsError('state', 'The signed-in account changed.');
    await recheck();
    if (type === 'text' && !external) {
      const text = data.toString('utf8');
      return text.length > 64_000 ? text.slice(0, 64_000) + '\n\n[Preview limited to 64,000 characters]' : text;
    }
    const folder = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hypertask-bot-open-'));
    const copy = path.join(folder, name);
    const cleanup = () => { try { fs.unlinkSync(copy); fs.rmdirSync(folder); } catch { /* the associated app may still hold the file */ } };
    try { hyperBotDiskWrite(copy, data, false); await open(hyperBotDiskRealPath(copy)); }
    catch (error) { cleanup(); throw error; }
    setTimeout(cleanup, 30 * 60_000).unref();
    return null;
  };
  /** Saves a copy of a stored file where the owner chooses, outside the managed folders. `reread` addresses it again after the dialog. */
  const saveStored = async (runtime: HyperBotsRuntime, event: IpcMainInvokeEvent, name: string, reread: () => Promise<{ workspace: HyperBotWorkspace; data: Buffer }>) => {
    const parent = BrowserWindow.fromWebContents(event.sender);
    const options = { title: 'Save bot file', defaultPath: name };
    const result = await (parent ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options));
    if (result.canceled || !result.filePath) return false;
    if ((await deps.hub.current()).runtime !== runtime) throw new SettingsError('state', 'The signed-in account changed.');
    const { workspace, data } = await reread();
    if (workspace.contains(result.filePath)) throw new SettingsError('state', 'Choose a destination outside the managed bot folders.');
    hyperBotDiskWrite(result.filePath, data, true);
    return true;
  };
  handle(B.ListTemplates, HyperBotPersonalizationTarget, ({ botId }, { runtime }) => hyperBotTemplateItems(runtime.templates(botId)));
  handle(B.OpenTemplate, HyperBotTemplateTarget, async ({ botId, templateId }, { runtime }) => {
    const { info, bytes } = runtime.templates(botId).reference(templateId);
    // The package is immutable. Only a validated temporary copy can be opened.
    return openStored(runtime, hyperBotTemplateFileName(info), bytes, () => { throw new SettingsError('format', 'Unsupported template.'); },
      () => runtime.templates(botId).get(templateId));
  });
  handle(B.ExportTemplate, HyperBotTemplateTarget, ({ botId, templateId }, { runtime }, event) => {
    const store = runtime.templates(botId);
    return saveStored(runtime, event, hyperBotTemplateFileName(store.get(templateId)), async () => ({
      workspace: runtime.workspace(botId), data: store.reference(templateId).bytes,
    }));
  });
  handle(B.OpenFile, HyperBotFileTarget, async (input, { runtime }) => {
    await folderScope(input, runtime);
    const brain = brainFile(input, runtime);
    if (brain) return brain.content;
    const workspace = runtime.workspace(input.botId, input.botInstance);
    const data = workspace.readFile(input);
    return openStored(runtime, input.name, data, () => workspace.targetFilePath(input), () => runtime.workspace(input.botId, input.botInstance));
  });
  // The preview panel reads a stored file's bytes through the same target, project scope and digest checks as OpenFile.
  handle(B.ReadFile, HyperBotFileTarget, async (input, { runtime }): Promise<HyperBotFileBytes> => {
    await folderScope(input, runtime);
    const brain = brainFile(input, runtime);
    const data = brain ? Buffer.from(brain.content, 'utf8') : runtime.workspace(input.botId, input.botInstance).readFile(input);
    if (data.byteLength > HYPER_BOT_PREVIEW_BYTES) throw new SettingsError('state', 'This file is too large to preview.');
    if ((await deps.hub.current()).runtime !== runtime) throw new SettingsError('state', 'The signed-in account changed.');
    return { name: input.name, size: data.byteLength, data: new Uint8Array(data) };
  });
  handle(B.LaunchFile, HyperBotFileTarget, async (input, { runtime }) => {
    await folderScope(input, runtime);
    const brain = brainFile(input, runtime);
    if (brain) {
      await openStored(runtime, input.name, Buffer.from(brain.content, 'utf8'), () => { throw new SettingsError('format', 'This is not a memory or soul file.'); },
        () => brainFile(input, runtime), true);
      return;
    }
    const workspace = runtime.workspace(input.botId, input.botInstance);
    await openStored(runtime, input.name, workspace.readFile(input), () => workspace.targetFilePath(input), () => runtime.workspace(input.botId, input.botInstance), true);
  });
  handle(B.RevealFile, HyperBotFileTarget, async (input, { runtime }) => {
    await folderScope(input, runtime);
    const workspace = runtime.workspace(input.botId, input.botInstance);
    // Memory and soul files are kept by the bot's brain: their bot folder is shown.
    if (brainFile(input, runtime)) {
      const folder = workspace.ensureFolder(input.botId);
      const release = hyperBotHoldWindowsDirectory(folder);
      try { await open(hyperBotDiskRealPath(folder)); } finally { release(); }
      return;
    }
    workspace.readFile(input);
    const target = workspace.targetFilePath(input);
    if ((await deps.hub.current()).runtime !== runtime) throw new SettingsError('state', 'The signed-in account changed.');
    const release = hyperBotHoldWindowsDirectory(path.dirname(target));
    try { shell.showItemInFolder(hyperBotDiskRealPath(target)); } finally { release(); }
  });
  handle(B.SaveFile, HyperBotFileTarget, async (input, { runtime }, event) => {
    await folderScope(input, runtime);
    if (brainFile(input, runtime)) {
      return saveStored(runtime, event, input.name, async () => ({
        workspace: runtime.workspace(input.botId, input.botInstance), data: Buffer.from(brainFile(input, runtime)!.content, 'utf8'),
      }));
    }
    runtime.workspace(input.botId, input.botInstance).readFile(input);
    return saveStored(runtime, event, input.name, async () => {
      const workspace = runtime.workspace(input.botId, input.botInstance);
      return { workspace, data: workspace.readFile(input) };
    });
  });
  // The project page's Files section: a project's files folder addressed by the project alone, never through a bot.
  const ProjectTarget = z.strictObject({ projectId: HyperBotProjectId });
  handle(B.ListProjectFiles, ProjectTarget, async ({ projectId }, { runtime }) => {
    const { workspace, scope } = await runtime.projectFileScope(projectId);
    return workspace.listScope(scope);
  });
  handle(B.OpenProjectFolder, ProjectTarget, async ({ projectId }, { runtime }) => {
    const { workspace, scope } = await runtime.projectFileScope(projectId);
    const folder = workspace.ensureScopeFilesDir(scope);
    const release = hyperBotHoldWindowsDirectory(folder);
    try { await open(hyperBotDiskRealPath(folder)); } finally { release(); }
  });
  handle(B.OpenProjectFile, HyperBotProjectFileTarget, async (input, { runtime }) => {
    const { workspace, scope } = await runtime.projectFileScope(input.projectId);
    const data = workspace.readInScope(scope, input.name, input.digest);
    return openStored(runtime, input.name, data, () => workspace.scopeFilePath(scope, input.name), () => runtime.projectFileScope(input.projectId));
  });
  handle(B.SaveProjectFile, HyperBotProjectFileTarget, async (input, { runtime }, event) => {
    const first = await runtime.projectFileScope(input.projectId);
    first.workspace.readInScope(first.scope, input.name, input.digest);
    return saveStored(runtime, event, input.name, async () => {
      const { workspace, scope } = await runtime.projectFileScope(input.projectId);
      return { workspace, data: workspace.readInScope(scope, input.name, input.digest) };
    });
  });
  handle(B.DeleteProjectFile, HyperBotProjectFileTarget, async (input, { runtime }) => {
    const { workspace, scope } = await runtime.projectFileScope(input.projectId);
    if (input.digest) workspace.readInScope(scope, input.name, input.digest);
    workspace.deleteInScope(scope, input.name);
    return workspace.listScope(scope);
  });
  handle(B.Notes, HyperBotPersonalizationTarget, ({ botId }, { runtime }) => runtime.notes(botId));
  handle(B.SaveNotes, HyperBotNotesEdit, ({ botId, path, content, revision }, { runtime }) => runtime.saveNotes(botId, path, content, revision));
  handle(B.RemoveNote, HyperBotNotesRemove, ({ botId, path, revision }, { runtime }) => runtime.removeNote(botId, path, revision));
  handle(B.UndoNotes, HyperBotNotesUndo, ({ botId, revision }, { runtime }) => runtime.undoNotes(botId, revision));
  handle(B.ResetRoom, z.strictObject({ roomId, force: z.boolean().optional() }), ({ roomId, force }, { runtime }) => runtime.resetRoom(roomId, { force }));
  handle(B.NewsletterConnection, null, (_, { user }) => deps.newsletter.status(user.key));
  handle(B.SaveNewsletterConnection, HyperNewsletterConnectionInputSchema, async (input, { user, runtime }) => {
    const state = await deps.newsletter.save(user.key, input);
    if (followed === runtime) {
      probe = null;
      forward({ type: 'connections' });
    }
    return state;
  });
  const forward = (event: HyperBotsEvent) => {
    registry.broadcast(B.Event, event);
  };
  let followed: HyperBotsRuntime | null = null;
  const follow = (runtime: HyperBotsRuntime | null) => {
    if (followed === runtime) return;
    probe = null;
    followed?.events.off('event', forward);
    followed = runtime;
    followed?.events.on('event', forward);
  };
  const unsubscribe = deps.hub.onSwitch(follow);
  const unsubscribePresence = deps.onOutlookPresenceChange?.(() => { probe = null; forward({ type: 'settings' }); });
  const unsubscribeLiveExcel = deps.onLiveExcelChange?.(() => { probe = null; forward({ type: 'connections' }); });
  return () => {
    unsubscribe();
    unsubscribePresence?.();
    unsubscribeLiveExcel?.();
    follow(null);
    for (const channel of CHANNELS) ipcMain.removeHandler(channel);
  };
}
