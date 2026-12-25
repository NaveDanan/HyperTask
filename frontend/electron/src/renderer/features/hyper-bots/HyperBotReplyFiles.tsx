import { createContext, memo, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { HyperBotFileTarget } from '@shared/HyperBotFiles';
import { HyperBotProjectId, HyperBotProjectName, hyperBotWorkspaceFileName } from '@shared/HyperBotFiles';
import type { HyperBotsApi, HyperBotsMessage, HyperBotsSnapshot } from '@shared/HyperBots';
import { HyperFileTypeIcon } from '@/components/HyperFileTypeIcon';
import { useTr } from '@/i18n';
import { HyperMarkdown, type HyperMarkdownFileLinks } from '@/features/hyper-openbot/transcript/HyperMarkdown';
import { HyperBotFileNameText } from './HyperBotFileCard';
import { hyperBotFilesMayHaveChanged, useHyperBotPreview, type HyperBotOpenPreview } from './HyperBotPreview';
import { hyperBotProjectName } from './HyperBotProjectFiles';

/**
 * File names in bot replies open in the preview panel, as file paths in T3 Code replies do. Inline code and relative
 * links count only when they name a file that is really in the replying bot's folder or in a project folder this chat
 * used; the file opened is always the listed one, never a path built from the reply's text.
 */

/** One listed folder: a bot's folder (no projectId) or a project's files folder. */
export interface HyperBotReplyFolder { botId: string; projectId?: string; projectName?: string; names: readonly string[] }
export interface HyperBotReplyFileIndex { folders: readonly HyperBotReplyFolder[] }

/** At most this many of the chat's projects are listed, the most recently used first. */
export const HYPER_BOT_REPLY_PROJECTS = 8;

/**
 * The stored file name an inline code span or a link names, or null. Only a bare name, "./name" or "files/name" counts,
 * with an optional line suffix (":12", "#L12-20"); folders, absolute paths, ".." and links with a scheme never do.
 */
export function hyperBotReplyFileReference(text: string, kind: 'code' | 'link'): string | null {
  let value = text.trim();
  if (!value || value.length > 400 || /[\r\n]/.test(value)) return null;
  if (kind === 'link') {
    if (/^[a-z][a-z0-9+.-]*:/i.test(value) || /^[/\\]/.test(value)) return null;
    value = value.replace(/[?#].*$/s, '');
    try { value = decodeURIComponent(value); } catch { return null; }
  }
  value = value.replace(/(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/, '');
  return hyperBotWorkspaceFileName(value) ?? null;
}

/**
 * The file a reply of `botId` names: the folder of the reply's own file of that name first, then the bot's folder, then
 * the chat's projects. A name differing only in letter case matches when the folder has just one such file (Windows).
 */
export function hyperBotResolveReplyFile(index: HyperBotReplyFileIndex, botId: string, name: string, own: readonly Pick<HyperBotFileTarget, 'botId' | 'name' | 'projectId'>[] = []): HyperBotFileTarget | null {
  const lower = name.toLowerCase();
  const listed = (names: readonly string[]) => {
    if (names.includes(name)) return name;
    const same = names.filter(entry => entry.toLowerCase() === lower);
    return same.length === 1 ? same[0] : undefined;
  };
  const botFolder = index.folders.find(folder => !folder.projectId && folder.botId === botId);
  const projects = index.folders.filter(folder => folder.projectId);
  const ownFolders = own.filter(file => file.botId === botId && file.name.toLowerCase() === lower)
    .map(file => file.projectId ? projects.find(folder => folder.projectId === file.projectId) : botFolder);
  for (const folder of [...ownFolders, botFolder, ...projects]) {
    const found = folder && listed(folder.names);
    if (folder && found) return { botId, name: found, ...(folder.projectId && { projectId: folder.projectId }), ...(folder.projectName && { projectName: folder.projectName }) };
  }
  return null;
}

/** The bots whose replies are shown, and the projects the chat's files and steps used (most recent first), with known names. */
export function hyperBotReplyScopes(snapshot: Pick<HyperBotsSnapshot, 'messages' | 'runs' | 'approvals'>) {
  const botIds = [...new Set(snapshot.messages.flatMap(message => message.author.kind === 'bot' ? [message.author.botId] : []))];
  const used: string[] = [];
  const names = new Map<string, string>();
  const note = (projectId: unknown, projectName?: unknown) => {
    const id = HyperBotProjectId.safeParse(projectId).data;
    if (!id) return;
    used.push(id);
    const name = HyperBotProjectName.safeParse(projectName).data;
    if (name) names.set(id, name);
  };
  const argsOf = (value: unknown) => value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
  for (const run of snapshot.runs) for (const entry of run.trace ?? []) if (entry.kind === 'tool') note(entry.args?.projectId);
  for (const approval of snapshot.approvals) note(argsOf(approval.args)?.projectId);
  for (const message of snapshot.messages) for (const file of [...message.attachments ?? [], ...message.artifacts ?? []]) note(file.projectId, file.projectName);
  const projectIds = [...new Set(used.reverse())].slice(0, HYPER_BOT_REPLY_PROJECTS);
  return { botIds, projectIds, names };
}

type HyperBotReplyFilesApi = Pick<HyperBotsApi, 'listFiles'> & Partial<Pick<HyperBotsApi, 'onEvent'>>;

/** Lists the folders replies may name, again after anything that may have changed a file; null while off or loading. */
export function useHyperBotReplyFileIndex(api: HyperBotReplyFilesApi | undefined, snapshot: HyperBotsSnapshot, enabled: boolean): HyperBotReplyFileIndex | null {
  const { botIds, projectIds, names } = hyperBotReplyScopes(snapshot);
  const key = snapshot.roomId + '|' + botIds.join() + '|' + projectIds.join();
  const [index, setIndex] = useState<{ key: string; text: string; value: HyperBotReplyFileIndex } | null>(null);
  const [changes, setChanges] = useState(0);
  const knownNames = [...names].filter(([id]) => projectIds.includes(id)).map(entry => entry.join('=')).join();
  useEffect(() => {
    if (!enabled || !api?.onEvent) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = api.onEvent(event => {
      if (!hyperBotFilesMayHaveChanged(event)) return;
      timer ??= setTimeout(() => { timer = undefined; setChanges(value => value + 1); }, 250);
    });
    return () => { clearTimeout(timer); off(); };
  }, [api, enabled]);
  useEffect(() => {
    if (!enabled || !api || !botIds.length) return;
    let alive = true;
    const lister = botIds[0]!;
    const list = async (botId: string, projectId?: string) => {
      try {
        const result = await api.listFiles({ botId, ...(projectId && { projectId }) });
        return result.ok ? result.value.map(file => file.name) : [];
      } catch { return []; }
    };
    void Promise.all([
      ...botIds.map(async botId => ({ botId, names: await list(botId) })),
      ...projectIds.map(async projectId => {
        const [files, projectName] = await Promise.all([list(lister, projectId), names.get(projectId) ?? hyperBotProjectName(projectId)]);
        const shown = HyperBotProjectName.safeParse(projectName).data;
        return { botId: lister, projectId, ...(shown && { projectName: shown }), names: files };
      }),
    ]).then(folders => {
      // The same lists keep the same index, so replies are drawn again only when a file came or went.
      const text = JSON.stringify(folders);
      if (alive) setIndex(current => current?.key === key && current.text === text ? current : { key, text, value: { folders } });
    });
    return () => { alive = false; };
    // botIds, projectIds and names are summed up by key and knownNames.
  }, [api, enabled, key, knownNames, changes]);
  // A list loaded for another room or other bots is never used.
  return enabled && index?.key === key ? index.value : null;
}

export const HyperBotReplyFilesContext = createContext<HyperBotReplyFileIndex | null>(null);

function HyperBotReplyFileLink({ target, label, onOpen }: { target: HyperBotFileTarget; label?: ReactNode; onOpen: HyperBotOpenPreview }) {
  const { tr } = useTr();
  return <button type="button" className="hb-reply-file-link" dir="ltr" data-file-name={target.name}
    title={tr('hyperBots.preview.openNamed', { namedArgs: { name: target.name } })} onClick={() => onOpen(target)}>
    <HyperFileTypeIcon name={target.name} size={13} variant="inline" className="hb-reply-file-link__icon" />
    {label === undefined ? <HyperBotFileNameText name={target.name} /> : <bdi dir="auto">{label}</bdi>}
  </button>;
}

/** A bot's reply as Markdown, with the files it names opening in the preview panel. */
export const HyperBotReplyMarkdown = memo(function HyperBotReplyMarkdown({ content, botId, attachments, artifacts }: {
  content: string; botId?: string; attachments?: HyperBotsMessage['attachments']; artifacts?: HyperBotsMessage['artifacts'];
}) {
  const index = useContext(HyperBotReplyFilesContext);
  const open = useHyperBotPreview();
  const fileLinks = useMemo<HyperMarkdownFileLinks | undefined>(() => {
    if (!index || !open || !botId) return undefined;
    const own = [...attachments ?? [], ...artifacts ?? []];
    return {
      match: (reference, kind) => {
        const name = hyperBotReplyFileReference(reference, kind);
        return name ? hyperBotResolveReplyFile(index, botId, name, own) : null;
      },
      render: (target, label) => <HyperBotReplyFileLink target={target as HyperBotFileTarget} label={label} onOpen={open} />,
    };
  }, [index, open, botId, attachments, artifacts]);
  return <HyperMarkdown content={content} className="md" directional fileLinks={fileLinks} />;
});
