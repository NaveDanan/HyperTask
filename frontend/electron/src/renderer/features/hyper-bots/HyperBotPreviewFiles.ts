import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HyperBotFileInfo, HyperBotFileTarget } from '@shared/HyperBotFiles';
import { HyperBotProjectName } from '@shared/HyperBotFiles';
import type { HyperBotBrainFile } from '@shared/HyperBotNotes';
import type { HyperBotsApi } from '@shared/HyperBots';
import type { HyperFilePreviewEntry, HyperFilePreviewFiles } from '../hyper-file-preview/HyperFilePreviewFiles';
import type { HyperFilePreviewApi } from '../hyper-file-preview/HyperFilePreviewView';
import { HYPER_BOT_BRAIN_FOLDERS, hyperBotLoadProjectFolders, hyperBotProjectFolderNames, type HyperBotProjectFolderListing } from './HyperBotProjectFiles';

type HyperBotPreviewFilesApi = Partial<Pick<HyperBotsApi, 'listFiles' | 'listProjectFolders' | 'notes' | 'onEvent'>>;

/** A bot of the conversation with what was read from its folder. */
export interface HyperBotPreviewFilesBot {
  readonly id: string;
  readonly name: string;
  readonly files: readonly HyperBotFileInfo[];
  /** Its brain's area files (memory/<name>, soul/<name>); the indexes are among its own files. */
  readonly brain: readonly HyperBotBrainFile[];
}

const encoder = new TextEncoder();
const brainFolder = (path: string) => HYPER_BOT_BRAIN_FOLDERS.find(folder => path.startsWith(folder + '/'));

/**
 * Gives every folder of one level a name of its own: a repeated name, or one taken by a fixed folder, gets its id (a
 * bot's whole id, which is unique; a project's first 8 characters, as the Files dialog shows them).
 */
function uniqueNames(rows: ReadonlyArray<{ id: string; name: string }>, taken: readonly string[], short = (id: string) => id): Map<string, string> {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.name.toLowerCase(), (counts.get(row.name.toLowerCase()) ?? 0) + 1);
  const reserved = new Set(taken.map(name => name.toLowerCase()));
  return new Map(rows.map(row => [row.id,
    (counts.get(row.name.toLowerCase()) ?? 0) > 1 || reserved.has(row.name.toLowerCase()) ? `${row.name} (${short(row.id)})` : row.name]));
}

/**
 * The files a conversation lists in its preview panel, as the bot Files dialog shows them: a direct chat lists the
 * bot's files at the top, its memory and soul folders, and a folder per project the account's bots made files for. A
 * group chat lists a folder per member bot (each with its memory and soul) and the project folders once. Only the
 * conversation's bots are listed; project folders are shared by every bot of the account.
 */
export function hyperBotPreviewEntries(input: {
  bots: readonly HyperBotPreviewFilesBot[];
  projects: readonly HyperBotProjectFolderListing[];
  group: boolean;
  labels: { memory: string; soul: string };
}): HyperFilePreviewEntry[] {
  const { bots, projects, group, labels } = input;
  const botFolders = uniqueNames(bots.map(bot => ({ id: bot.id, name: bot.name.replace(/[\\/]+/g, '-').trim() || bot.id })), []);
  const projectNames = hyperBotProjectFolderNames(projects);
  const projectFolders = uniqueNames(projects.map(project => ({ id: project.projectId, name: projectNames.get(project.projectId)! })),
    group ? [...botFolders.values()] : [labels.memory, labels.soul], id => id.slice(0, 8));
  const entries: HyperFilePreviewEntry[] = [];
  const info = (file: { size: number; modifiedAt?: string | undefined }) => ({ size: file.size, ...(file.modifiedAt && { modifiedAt: file.modifiedAt }) });
  for (const bot of bots) {
    const root = group ? [botFolders.get(bot.id)!] : [];
    for (const file of bot.files) entries.push({ folder: root, target: { botId: bot.id, name: file.name }, ...info(file) });
    for (const file of bot.brain) {
      const folder = brainFolder(file.path);
      const name = folder && file.path.slice(folder.length + 1);
      if (!folder || !name || name.includes('/')) continue;
      entries.push({ folder: [...root, labels[folder]], target: { botId: bot.id, name, folder }, ...info({ size: encoder.encode(file.content).length, ...(file.modifiedAt && { modifiedAt: file.modifiedAt }) }) });
    }
  }
  // Project files are read through one of the conversation's bots; every bot of the account reads the same folder.
  const reader = bots[0]?.id;
  if (reader) {
    for (const project of projects) {
      const projectName = project.name && HyperBotProjectName.safeParse(project.name).success ? project.name : undefined;
      for (const file of project.files) {
        const target: HyperBotFileTarget = { botId: reader, name: file.name, projectId: project.projectId, ...(projectName && { projectName }) };
        entries.push({ folder: [projectFolders.get(project.projectId)!], target, ...info(file) });
      }
    }
  }
  return entries;
}

interface Listing { readonly scope: string; readonly entries: HyperFilePreviewEntry[] | null; readonly errorKey: string | null; readonly loading: boolean }

/**
 * Lists the conversation's files while its preview panel is open: on opening, when `refreshKey` changes (a bot may
 * have changed files), when a member bot's memory changes, and on Refresh. A listing for another conversation never
 * shows here.
 */
export function useHyperBotPreviewFiles(options: {
  api: HyperBotPreviewFilesApi | undefined;
  /** The account and the conversation, so a listing of another one is dropped. */
  scope: string;
  roomId: string;
  bots: ReadonlyArray<{ id: string; name: string }>;
  group: boolean;
  label: string;
  labels: { memory: string; soul: string };
  enabled: boolean;
  refreshKey?: string;
}): HyperFilePreviewFiles | undefined {
  const { api, bots, group, label, labels, enabled, refreshKey } = options;
  const botKey = JSON.stringify(bots.map(bot => [bot.id, bot.name]));
  const scope = options.scope + ':' + botKey + ':' + labels.memory + ':' + labels.soul;
  const usable = !!api?.listFiles && !!api.listProjectFolders && bots.length > 0;
  const [listing, setListing] = useState<Listing>({ scope, entries: null, errorKey: null, loading: false });
  const request = useRef(0);
  const latest = useRef({ api, bots, group, labels, scope });
  latest.current = { api, bots, group, labels, scope };

  const load = useCallback(async () => {
    const { api: source, bots: members, group: isGroup, labels: names, scope: at } = latest.current;
    if (!source?.listFiles || !source.listProjectFolders || !members.length) return;
    const id = ++request.current;
    setListing(current => current.scope === at ? { ...current, loading: true } : { scope: at, entries: null, errorKey: null, loading: true });
    const [own, projects] = await Promise.all([
      Promise.all(members.map(async bot => {
        const [files, notes] = await Promise.allSettled([source.listFiles!({ botId: bot.id }), source.notes?.({ botId: bot.id })]);
        const listed = files.status === 'fulfilled' && files.value.ok ? files.value.value : null;
        const brain = notes.status === 'fulfilled' && notes.value?.ok ? notes.value.value.files.filter(file => file.path.includes('/')) : [];
        return { bot: { id: bot.id, name: bot.name, files: listed ?? [], brain }, failed: listed === null };
      })),
      hyperBotLoadProjectFolders({ listFiles: source.listFiles, listProjectFolders: source.listProjectFolders }, members[0]!.id).then(value => value, () => null),
    ]);
    if (id !== request.current) return;
    const errorKey = own.some(row => row.failed) ? 'hyperBots.files.listError' : projects === null ? 'hyperBots.files.projectsError' : null;
    const entries = hyperBotPreviewEntries({ bots: own.map(row => row.bot), projects: projects ?? [], group: isGroup, labels: names });
    setListing({ scope: at, entries, errorKey, loading: false });
  }, []);

  useEffect(() => {
    if (!enabled || !usable) return;
    void load();
  }, [enabled, usable, scope, refreshKey, load]);
  // The bot and the reflection after a chat change a bot's brain files. Main tells each room of the bot, so only this
  // room's event counts, and a burst is listed once, 250 ms after it starts. botKey stands for the bots.
  const { roomId } = options;
  useEffect(() => {
    if (!enabled || !usable || typeof api?.onEvent !== 'function') return;
    const members = new Set(bots.map(bot => bot.id));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = api.onEvent(event => {
      if (event.type !== 'memory' || event.roomId !== roomId || !members.has(event.botId)) return;
      timer ??= setTimeout(() => { timer = undefined; void load(); }, 250);
    });
    return () => { clearTimeout(timer); off(); };
  }, [enabled, usable, api, botKey, roomId, load]);
  // A listing still on its way when the conversation changes is dropped.
  useEffect(() => () => { request.current++; }, [scope]);

  const current = listing.scope === scope ? listing : null;
  const memberIds = useMemo(() => new Set(bots.map(bot => bot.id)), [botKey]);
  return useMemo(() => usable ? {
    label,
    entries: current?.entries ?? null,
    loading: current?.loading ?? false,
    errorKey: current?.errorKey ?? null,
    covers: (target: HyperBotFileTarget) => !!target.projectId || memberIds.has(target.botId),
    refresh: () => void load(),
  } : undefined, [usable, label, current, memberIds, load]);
}

/**
 * The preview's file actions for one conversation. A bot file addressed without its bot's instance (opened from the
 * file list or the Files dialog) is used only while that bot is in the conversation, so a tab kept from before never
 * shows the files of another bot that later took the same id. Files from replies carry their instance, and project
 * files belong to the account, so those go through as they are.
 */
export function hyperBotScopedPreviewApi(api: HyperFilePreviewApi, members: ReadonlySet<string>): HyperFilePreviewApi {
  const allowed = (target: HyperBotFileTarget) => !!target.projectId || !!target.botInstance || members.has(target.botId);
  const refuse = async () => ({ ok: false as const, kind: 'state' as const, message: 'This bot folder is unavailable.' });
  return {
    readFile: target => allowed(target) ? api.readFile(target) : refuse(),
    saveFile: target => allowed(target) ? api.saveFile(target) : refuse(),
    launchFile: target => allowed(target) ? api.launchFile(target) : refuse(),
    revealFile: target => allowed(target) ? api.revealFile(target) : refuse(),
  };
}
