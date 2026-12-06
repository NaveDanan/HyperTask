import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronRight, FolderOpen } from 'lucide-react';
import type { HyperBotFileInfo } from '@shared/HyperBotFiles';
import { HyperFolderBrowser, hyperFormatFileSize, type HyperFolderFileItem, type HyperFolderOpenResult } from '@/components/HyperFolderBrowser';
import { tr as translate, useTr } from '@/i18n';

/**
 * Files Hyper-Bot created for this project (<account>/projects/<projectId>/files), shown on the
 * project page. The folder is addressed by the project alone (main checks the owner can still access
 * it), so adding or removing bots never affects it. Renders nothing until the project has such files.
 */
export function HyperProjectFilesSection({ projectId, projectName }: { projectId: string; projectName?: string }) {
  const api = typeof window === 'undefined' ? undefined : window.hypertask?.hyperBots;
  const { tr, plural } = useTr();
  const [files, setFiles] = useState<HyperBotFileInfo[] | null>(null);
  const [error, setError] = useState('');
  const request = useRef(0);

  const refresh = useCallback(async () => {
    if (!api) return;
    const id = ++request.current;
    try {
      // The folder list is cheap; only list this project's files when it has any.
      const folders = await api.listProjectFolders();
      if (id !== request.current) return;
      if (!folders.ok || !folders.value.some(folder => folder.projectId === projectId && folder.files > 0)) {
        setFiles(null);
        return;
      }
      const listed = await api.listProjectFiles({ projectId });
      if (id !== request.current) return;
      if (listed.ok) {
        setFiles(listed.value);
        setError('');
      } else {
        setError(listed.message);
      }
    } catch {
      if (id === request.current) setError(translate('hyperProjectFiles.loadFailed'));
    }
  }, [api, projectId]);

  useEffect(() => {
    void refresh();
    // A finished bot run may have written files for this project.
    const stop = api?.onEvent(event => { if (event.type === 'run' && (event.status === 'done' || event.status === 'failed')) void refresh(); });
    return () => {
      request.current++;
      stop?.();
    };
  }, [api, refresh]);

  const openFolder = useCallback(async () => {
    if (!api) return;
    const result = await api.openProjectFolder({ projectId });
    if (!result.ok) throw new Error(result.message);
  }, [api, projectId]);

  const openFile = useCallback(async (file: HyperFolderFileItem): Promise<HyperFolderOpenResult> => {
    if (!api) return { ok: false, error: tr('hyperProjectFiles.unavailable') };
    const result = await api.openProjectFile({ name: file.name, projectId });
    if (!result.ok) return { ok: false, error: result.message };
    return result.value !== null ? { ok: true, kind: 'text', text: result.value } : { ok: true, kind: 'os' };
  }, [api, projectId, tr]);

  const saveFile = useCallback(async (file: HyperFolderFileItem) => {
    if (!api) throw new Error(tr('hyperProjectFiles.unavailable'));
    const result = await api.saveProjectFile({ name: file.name, projectId });
    if (!result.ok) throw new Error(result.message);
    return result.value; // false: the save dialog was cancelled
  }, [api, projectId, tr]);

  const deleteFile = useCallback(async (file: HyperFolderFileItem) => {
    if (!api) throw new Error(tr('hyperProjectFiles.unavailable'));
    const result = await api.deleteProjectFile({ name: file.name, projectId });
    if (!result.ok) throw new Error(result.message);
    setFiles(result.value);
  }, [api, projectId, tr]);

  if (!files && !error) return null;
  const shown = files ?? [];
  const bytes = shown.reduce((total, file) => total + file.size, 0);
  const items: HyperFolderFileItem[] = shown.map(file => ({ name: file.name, size: file.size, ...(file.modifiedAt && { modifiedAt: file.modifiedAt }), projectId }));
  return (
    <details data-slot="hyper-project-files" className="group border-b border-border px-4 py-2">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-sm text-sm font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform hyper-mirror-icon group-open:rotate-[calc(90deg*var(--hyper-inline-sign))] motion-reduce:transition-none" aria-hidden="true" />
        <FolderOpen className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        {tr('hyperProjectFiles.title')}
        <span className="text-xs font-normal text-muted-foreground tabular-nums">
          {plural('hyperProjectFiles.fileCount', shown.length)} · {hyperFormatFileSize(bytes)}
        </span>
      </summary>
      <HyperFolderBrowser
        className="pt-2"
        folderTitle={projectName ? tr('hyperProjectFiles.folderTitle', { namedArgs: { project: projectName } }) : tr('hyperProjectFiles.title')}
        folderPathLabel={projectName ? tr('hyperProjectFiles.folderPath', { namedArgs: { project: projectName } }) : tr('hyperProjectFiles.folderPathFallback')}
        files={items}
        error={error || null}
        storageKey="hyperProjectFilesView"
        defaultViewMode="list"
        openFolderLabel={tr('hyperProjectFiles.openFolder')}
        onOpenFolder={api ? openFolder : undefined}
        onRefresh={refresh}
        onOpenFile={openFile}
        onSaveFile={saveFile}
        onDeleteFile={api ? deleteFile : undefined}
        emptyTitle={tr('hyperProjectFiles.emptyTitle')}
        emptyDescription={tr('hyperProjectFiles.emptyDescription')}
      />
    </details>
  );
}
