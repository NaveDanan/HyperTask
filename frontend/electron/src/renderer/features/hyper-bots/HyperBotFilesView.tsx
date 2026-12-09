import { tr as trNow, useTr } from '@/i18n';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HyperBotFileInfo } from '@shared/HyperBotFiles';
import type { HyperBotBrainFile } from '@shared/HyperBotNotes';
import { HyperFolderBrowser, type HyperFolderFileItem, type HyperFolderOpenResult } from '@/components/HyperFolderBrowser';
import { HYPER_BOT_BRAIN_FOLDERS, hyperBotFileTarget, hyperBotLoadProjectFolders, hyperBotProjectFolderNames, type HyperBotProjectFolderListing } from './HyperBotProjectFiles';

/** The chosen layout and sort are a per-user preference shared by every bot folder. */
export const hyperBotFilesViewKey = (userId?: string) => userId ? `hyperBotFilesView:${userId}` : 'hyperBotFilesView';

const encoder = new TextEncoder();

/**
 * The bot's own files at the root, its brain's area files in the memory and soul folders (MEMORY.md and SOUL.md, their
 * indexes, are at the root), and one folder per project the account's bots created files for
 * (stored in that project's folder, not the bot folder). Actions on a project file use its project scope.
 */
export function HyperBotFilesView({ botId, botName, userId }: { botId: string; botName?: string; userId?: string }) {
  const { tr } = useTr();
  const [files, setFiles] = useState<HyperBotFileInfo[] | null>(null);
  const [projects, setProjects] = useState<HyperBotProjectFolderListing[]>([]);
  const [brain, setBrain] = useState<HyperBotBrainFile[]>([]);
  const [loadError, setLoadError] = useState('');
  const [projectError, setProjectError] = useState('');
  const request = useRef(0);
  const api = typeof window === 'undefined' ? undefined : window.hypertask?.hyperBots;

  const refresh = useCallback(async () => {
    const id = ++request.current;
    const [own, shared, notes] = await Promise.allSettled([api?.listFiles({ botId }), api ? hyperBotLoadProjectFolders(api, botId) : Promise.resolve([]), api?.notes?.({ botId })]);
    if (id !== request.current) return;
    // Area files only: the indexes are listed with the bot's own files.
    if (notes.status === 'fulfilled' && notes.value?.ok) setBrain(notes.value.value.files.filter(file => file.path.includes('/')));
    const result = own.status === 'fulfilled' ? own.value : undefined;
    if (result?.ok) {
      setFiles(result.value);
      setLoadError('');
    } else {
      setLoadError(own.status === 'rejected' ? 'hyperBots.files.listError' : result?.message ?? 'hyperBots.files.folderUnavailable');
    }
    if (shared.status === 'fulfilled') {
      setProjects(shared.value);
      setProjectError('');
    } else {
      setProjectError('hyperBots.files.projectsError');
    }
  }, [api, botId]);

  useEffect(() => {
    void refresh();
    // The bot and the reflection after a chat change its brain files while this view is open.
    const off = api?.onEvent?.(event => { if (event.type === 'memory' && event.botId === botId) void refresh(); });
    return () => {
      request.current++;
      off?.();
    };
  }, [refresh, api, botId]);

  // A project folder never shows under a brain folder's name.
  const folderNames = useMemo(() => new Map([...hyperBotProjectFolderNames(projects)].map(([projectId, name]) =>
    [projectId, (HYPER_BOT_BRAIN_FOLDERS as readonly string[]).includes(name.toLowerCase()) ? name + ' (' + projectId.slice(0, 8) + ')' : name])), [projects]);
  const folderProjects = useMemo(() => new Map([...folderNames].map(([projectId, folder]) => [folder, projectId])), [folderNames]);
  const projectOf = useCallback((path: readonly string[]) => path.length ? folderProjects.get(path[0]!) : undefined, [folderProjects]);

  const openFolder = useCallback(async (path: readonly string[]) => {
    if (!api) return;
    const projectId = projectOf(path);
    const result = await api.openFolder(projectId ? { botId, projectId } : { botId });
    if (!result.ok) throw new Error(result.message);
  }, [api, botId, projectOf]);

  const openFile = useCallback(async (file: HyperFolderFileItem): Promise<HyperFolderOpenResult> => {
    if (!api) return { ok: false, error: trNow('hyperBots.files.unavailable') };
    const result = await api.openFile(hyperBotFileTarget(botId, file));
    if (!result.ok) return { ok: false, error: result.message };
    if (result.value !== null) return { ok: true, kind: 'text', text: result.value };
    return { ok: true, kind: 'os' };
  }, [api, botId]);

  const saveFile = useCallback(async (file: HyperFolderFileItem) => {
    if (!api) throw new Error(trNow('hyperBots.files.unavailable'));
    const result = await api.saveFile(hyperBotFileTarget(botId, file));
    if (!result.ok) throw new Error(result.message);
    return result.value; // false: the save dialog was cancelled
  }, [api, botId]);

  const deleteFile = useCallback(async (file: HyperFolderFileItem) => {
    if (!api) throw new Error(trNow('hyperBots.files.unavailable'));
    const result = await api.deleteFile(hyperBotFileTarget(botId, file));
    if (!result.ok) throw new Error(result.message);
    const { projectId } = file;
    if (projectId) setProjects(current => current.map(project => project.projectId === projectId ? { ...project, files: result.value } : project));
    else setFiles(result.value);
    // Deleting a brain file (or an index) also changes the brain's other files.
    if (!projectId) void refresh();
  }, [api, botId, refresh]);

  const items = useMemo<HyperFolderFileItem[]>(() => [
    ...(files ?? []).map(file => ({
      name: file.name,
      size: file.size,
      ...(file.modifiedAt && { modifiedAt: file.modifiedAt }),
    })),
    ...brain.map(file => ({
      name: file.path.slice(file.path.indexOf('/') + 1),
      size: encoder.encode(file.content).length,
      ...(file.modifiedAt && { modifiedAt: file.modifiedAt }),
      folder: file.path.slice(0, file.path.indexOf('/')),
    })),
    ...projects.flatMap(project => project.files.map(file => ({
      name: file.name,
      size: file.size,
      ...(file.modifiedAt && { modifiedAt: file.modifiedAt }),
      folder: folderNames.get(project.projectId)!,
      projectId: project.projectId,
      ...(project.name && { projectName: project.name }),
    }))),
  ], [files, brain, projects, folderNames]);

  const error = [loadError, projectError].filter(Boolean).map(message => tr(message)).join(' ');
  return (
    <div className="hb-files-view">
      <HyperFolderBrowser
        folderTitle={botName ? tr('hyperBots.settings.filesFor', { namedArgs: { name: botName } }) : tr('hyperBots.files.title')}
        folderPathLabel={botName ? tr('hyperBots.files.breadcrumbNamed', { namedArgs: { name: botName } }) : tr('hyperBots.files.breadcrumb')}
        files={items}
        loading={files === null && !loadError}
        error={error || null}
        storageKey={hyperBotFilesViewKey(userId)}
        openFolderLabel={path => projectOf(path) ? tr('hyperBots.files.openProjectFolder') : tr('hyperBots.files.openBotFolder')}
        onOpenFolder={api ? openFolder : undefined}
        onRefresh={refresh}
        onOpenFile={openFile}
        onSaveFile={saveFile}
        onDeleteFile={api ? deleteFile : undefined}
        emptyTitle={tr('hyperBots.files.empty')}
        emptyDescription={tr('hyperBots.files.emptyHelp')}
      />
    </div>
  );
}
