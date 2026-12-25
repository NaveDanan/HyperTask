import { tr as trNow, useTr } from '@/i18n';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HyperBotFileInfo } from '@shared/HyperBotFiles';
import { hyperBotTemplateFileName, type HyperBotTemplateItem } from '@shared/HyperBotTemplates';
import type { HyperBotBrainFile } from '@shared/HyperBotNotes';
import { HyperFolderBrowser, type HyperFolderFileItem, type HyperFolderOpenResult } from '@/components/HyperFolderBrowser';
import { hyperBotFilesChanged, useHyperBotPreview } from './HyperBotPreview';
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
  const [templates, setTemplates] = useState<HyperBotTemplateItem[]>([]);
  const [templateError, setTemplateError] = useState(false);
  const templateFolder = tr('hyperBots.templates.folder');
  const [loadError, setLoadError] = useState('');
  const [projectError, setProjectError] = useState('');
  const request = useRef(0);
  const api = typeof window === 'undefined' ? undefined : window.hypertask?.hyperBots;
  // Inside a Hyper-Bot conversation a stored file opens in the preview panel beside the chat.
  const openPreview = useHyperBotPreview();

  const refresh = useCallback(async () => {
    const id = ++request.current;
    const [own, shared, notes, saved] = await Promise.allSettled([api?.listFiles({ botId }), api ? hyperBotLoadProjectFolders(api, botId) : Promise.resolve([]), api?.notes?.({ botId }), api?.listTemplates?.({ botId })]);
    if (id !== request.current) return;
    setTemplates(saved.status === 'fulfilled' && saved.value?.ok ? saved.value.value : []);
    setTemplateError(saved.status === 'rejected' || saved.value?.ok === false);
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
    const off = api?.onEvent?.(event => {
      if ((event.type === 'memory' && event.botId === botId) || event.type === 'templates') void refresh();
    });
    return () => {
      request.current++;
      off?.();
    };
  }, [refresh, api, botId]);

  // A project folder never shows under a brain folder's name.
  const folderNames = useMemo(() => new Map([...hyperBotProjectFolderNames(projects)].map(([projectId, name]) =>
    [projectId, [...HYPER_BOT_BRAIN_FOLDERS, templateFolder.toLowerCase()].includes(name.toLowerCase()) ? name + ' (' + projectId.slice(0, 8) + ')' : name])), [projects, templateFolder]);
  const folderProjects = useMemo(() => new Map([...folderNames].map(([projectId, folder]) => [folder, projectId])), [folderNames]);
  const projectOf = useCallback((path: readonly string[]) => path.length ? folderProjects.get(path[0]!) : undefined, [folderProjects]);

  const openFolder = useCallback(async (path: readonly string[]) => {
    if (!api) return;
    const projectId = projectOf(path);
    const result = await api.openFolder(projectId ? { botId, projectId } : { botId });
    if (!result.ok) throw new Error(result.message);
  }, [api, botId, projectOf]);

  const templateFiles = useMemo(() => {
    const entries = new Map<string, HyperBotTemplateItem>();
    for (const template of templates) {
      const name = hyperBotTemplateFileName(template);
      entries.set(entries.has(name) ? template.templateId + '.' + template.extension : name, template);
    }
    return entries;
  }, [templates]);
  const templateTarget = useCallback((file: HyperFolderFileItem) => {
    const item = file.readOnly && file.folder === templateFolder && templateFiles.get(file.name);
    if (!item) throw new Error(trNow('hyperBots.files.unavailable'));
    return { botId, templateId: item.templateId };
  }, [botId, templateFiles, templateFolder]);
  const openFile = useCallback(async (file: HyperFolderFileItem): Promise<HyperFolderOpenResult> => {
    if (!api) return { ok: false, error: trNow('hyperBots.files.unavailable') };
    if (openPreview && !file.readOnly) {
      openPreview({ ...hyperBotFileTarget(botId, file), ...(file.projectId && file.projectName && { projectName: file.projectName }) }, { size: file.size });
      return { ok: true };
    }
    const result = file.readOnly ? await api.openTemplate(templateTarget(file)) : await api.openFile(hyperBotFileTarget(botId, file));
    if (!result.ok) return { ok: false, error: result.message };
    if (result.value !== null) return { ok: true, kind: 'text', text: result.value };
    return { ok: true, kind: 'os' };
  }, [api, botId, templateTarget, openPreview]);

  const saveFile = useCallback(async (file: HyperFolderFileItem) => {
    if (!api) throw new Error(trNow('hyperBots.files.unavailable'));
    const result = file.readOnly ? await api.exportTemplate(templateTarget(file)) : await api.saveFile(hyperBotFileTarget(botId, file));
    if (!result.ok) throw new Error(result.message);
    return result.value; // false: the save dialog was cancelled
  }, [api, botId, templateTarget]);

  const deleteFile = useCallback(async (file: HyperFolderFileItem) => {
    if (!api) throw new Error(trNow('hyperBots.files.unavailable'));
    const result = await api.deleteFile(hyperBotFileTarget(botId, file));
    if (!result.ok) throw new Error(result.message);
    hyperBotFilesChanged();
    const { projectId } = file;
    if (projectId) setProjects(current => current.map(project => project.projectId === projectId ? { ...project, files: result.value } : project));
    else setFiles(result.value);
    // Deleting a brain file (or an index) also changes the brain's other files.
    if (!projectId) void refresh();
  }, [api, botId, refresh]);

  const items = useMemo<HyperFolderFileItem[]>(() => [
    ...[...templateFiles].map(([name, item]) => ({
      name, size: item.size, modifiedAt: item.created, folder: templateFolder, readOnly: true,
    })),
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
  ], [files, brain, projects, folderNames, templateFiles, templateFolder]);

  const error = [loadError, projectError, templateError ? 'hyperBots.templates.listError' : ''].filter(Boolean).map(message => tr(message)).join(' ');
  return (
    <div className="hb-files-view">
      <HyperFolderBrowser
        folderTitle={botName ? tr('hyperBots.settings.filesFor', { namedArgs: { name: botName } }) : tr('hyperBots.files.title')}
        folderPathLabel={botName ? tr('hyperBots.files.breadcrumbNamed', { namedArgs: { name: botName } }) : tr('hyperBots.files.breadcrumb')}
        files={items}
        loading={files === null && !loadError}
        error={error || null}
        storageKey={hyperBotFilesViewKey(userId)}
        openFolderLabel={path => path[0] === templateFolder ? null : projectOf(path) ? tr('hyperBots.files.openProjectFolder') : tr('hyperBots.files.openBotFolder')}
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
