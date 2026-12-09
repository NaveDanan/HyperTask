import type { HyperBotFileInfo, HyperBotFileTarget } from '@shared/HyperBotFiles';
import type { HyperBotsApi } from '@shared/HyperBots';
import type { HyperFolderFileItem } from '@/components/HyperFolderBrowser';
import { ViewBackendService } from '@/features/view/view-service';

/**
 * Project files folders (<account>/projects/<projectId>/files): files a bot created for a project.
 * They are shared by every bot of the account, so the bot Files view and the project page both show them.
 */
export interface HyperBotProjectFolderListing {
  projectId: string;
  /** The project's name in the open workspace; null when it was deleted or lives in another workspace. */
  name: string | null;
  files: HyperBotFileInfo[];
}

type HyperBotFilesApi = Pick<HyperBotsApi, 'listFiles' | 'listProjectFolders'>;

/** A project's display name, or null when the open workspace has no such view. */
export async function hyperBotProjectName(projectId: string): Promise<string | null> {
  try {
    const result = await ViewBackendService.getView(projectId);
    return result.ok ? result.value.name.trim() || 'Untitled project' : null;
  } catch {
    return null;
  }
}

/**
 * Folder names for project folders in a folder browser: the project name with path separators
 * replaced (the browser splits folder paths on them), a short id for an unknown project, and a
 * short id suffix when two projects share a name, so their files never merge into one folder.
 */
export function hyperBotProjectFolderNames(projects: ReadonlyArray<Pick<HyperBotProjectFolderListing, 'projectId' | 'name'>>): Map<string, string> {
  const base = (project: Pick<HyperBotProjectFolderListing, 'projectId' | 'name'>) =>
    project.name?.replace(/[\\/]+/g, '-').trim() || `Project ${project.projectId.slice(0, 8)}`;
  const counts = new Map<string, number>();
  for (const project of projects) counts.set(base(project).toLowerCase(), (counts.get(base(project).toLowerCase()) ?? 0) + 1);
  return new Map(projects.map(project => {
    const name = base(project);
    return [project.projectId, (counts.get(name.toLowerCase()) ?? 0) > 1 ? `${name} (${project.projectId.slice(0, 8)})` : name];
  }));
}

/** Every project folder that has files, with its files and name. Folders that fail to load are skipped. */
export async function hyperBotLoadProjectFolders(api: HyperBotFilesApi, botId: string): Promise<HyperBotProjectFolderListing[]> {
  const folders = await api.listProjectFolders();
  if (!folders.ok) throw new Error(folders.message);
  const listings = await Promise.all(folders.value.filter(folder => folder.files > 0).map(async folder => {
    const [files, name] = await Promise.all([api.listFiles({ botId, projectId: folder.projectId }), hyperBotProjectName(folder.projectId)]);
    return files.ok && files.value.length ? { projectId: folder.projectId, name, files: files.value } : null;
  }));
  return listings.filter((listing): listing is HyperBotProjectFolderListing => listing !== null);
}

/** The brain folders of a bot's files (HyperBotBrain); a project folder never takes one of these names. */
export const HYPER_BOT_BRAIN_FOLDERS = ['memory', 'soul'] as const;
const brainFolder = (folder?: string) => HYPER_BOT_BRAIN_FOLDERS.find(name => name === folder);

/**
 * The IPC target of a browser item: a project item addresses its project folder, an item in the memory or soul folder
 * the bot's brain, anything else the bot folder.
 */
export function hyperBotFileTarget(botId: string, file: Pick<HyperFolderFileItem, 'name' | 'projectId' | 'folder'>): HyperBotFileTarget {
  const folder = file.projectId ? undefined : brainFolder(file.folder);
  return { botId, name: file.name, ...(file.projectId && { projectId: file.projectId }), ...(folder && { folder }) };
}
