import { createContext, memo, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { HyperBotFileTarget } from '@shared/HyperBotFiles';
import { HyperBotProjectId, HyperBotProjectName, hyperBotWorkspaceFileName } from '@shared/HyperBotFiles';
import { hyperBotIsFileTool, type HyperBotsApi, type HyperBotsMessage, type HyperBotsSnapshot } from '@shared/HyperBots';
import { HyperFileTypeIcon } from '@/components/HyperFileTypeIcon';
import { useTr } from '@/i18n';
import { HyperMarkdown, hyperMarkdownText, type HyperMarkdownFileLinks } from '@/features/hyper-openbot/transcript/HyperMarkdown';
import { HyperBotFileNameText } from './HyperBotFileCard';
import { hyperBotFilesMayHaveChanged, hyperBotOnFilesChanged, useHyperBotPreview, type HyperBotOpenPreview } from './HyperBotPreview';
import { hyperBotProjectName } from './HyperBotProjectFiles';

/**
 * File names in bot replies open in the preview panel, as file paths in T3 Code replies do. Inline code and relative
 * links count only when they name a file that is really in the replying bot's folder or in a project folder this chat
 * used; the file opened is always the listed one, never a path built from the reply's text.
 */

/** One listed folder: a bot's folder (no projectId; botInstance when listed for that instance only) or a project's files folder. */
export interface HyperBotReplyFolder { botId: string; botInstance?: string; projectId?: string; projectName?: string; names: readonly string[] }
export interface HyperBotReplyFileIndex { folders: readonly HyperBotReplyFolder[] }
/** A file a reply hands over (its attachments and artifacts): where that name is to be found, and which version. */
export type HyperBotReplyOwnFile = Pick<HyperBotFileTarget, 'botId' | 'name' | 'projectId' | 'botInstance' | 'digest'>;
/** The reply a name is looked up for: its bot (and the instance that wrote it), its files, and the projects its run used. */
export interface HyperBotReplySource { botId: string; botInstance?: string; own?: readonly HyperBotReplyOwnFile[]; runProjects?: readonly string[] }

/** At most this many of the chat's projects are listed, the most recently used first. */
export const HYPER_BOT_REPLY_PROJECTS = 8;

/**
 * The stored file names an inline code span or a link may name, the text as written first, or null. Only a bare name,
 * "./name" or "files/name" counts, with an optional line suffix (":12", "#L12-20") tried after the full name; folders,
 * absolute paths, ".." and links with a scheme never do.
 */
export function hyperBotReplyFileReference(text: string, kind: 'code' | 'link'): string[] | null {
  let value = text.trim();
  if (!value || value.length > 4000 || /[\r\n]/.test(value)) return null;
  if (kind === 'link') {
    if (/^[a-z][a-z0-9+.-]*:/i.test(value) || /^[/\\]/.test(value)) return null;
    value = value.replace(/[?#].*$/s, '');
    try { value = decodeURIComponent(value); } catch { return null; }
  }
  const names = [value, value.replace(/(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/, '')]
    .flatMap(entry => entry.length <= 400 ? hyperBotWorkspaceFileName(entry) ?? [] : []);
  return names.length ? [...new Set(names)] : null;
}

/**
 * Whether a reply may hold a Markdown link that is not a web address: inline links, reference links and definitions
 * (more than Markdown finds). Only those are drawn again when a listing changes; inline code follows by itself.
 */
export const hyperBotReplyMayLink = (content: string) => /\]\s*[([]|^ {0,3}\[[^\]\n]+\]:/m.test(content);

/**
 * The listed file a reply names, or null. A file the reply handed over decides where that name is (and is linked only
 * while it is listed there); otherwise a project the reply's own run used, then the bot's folder (of the instance that
 * wrote the reply, so never for a reply whose writer is unknown), then the one other project of the chat that has it.
 * Two projects with the name, or a project of the run that is not listed: no guess. A name differing only in letter
 * case matches when the folder has just one such file (Windows). A project file opens through the bot that listed it.
 */
export function hyperBotResolveReplyFile(index: HyperBotReplyFileIndex, reply: HyperBotReplySource, names: readonly string[]): HyperBotFileTarget | null {
  for (const name of names) {
    const found = resolveName(index, reply, name);
    if (found !== undefined) return found;
  }
  return null;
}

/** undefined: not found, so a shorter form of the name may still be; null: found nowhere it may be opened from. */
function resolveName(index: HyperBotReplyFileIndex, reply: HyperBotReplySource, name: string): HyperBotFileTarget | null | undefined {
  const lower = name.toLowerCase();
  const listed = (folder: HyperBotReplyFolder | undefined) => {
    if (!folder) return undefined;
    if (folder.names.includes(name)) return name;
    const same = folder.names.filter(entry => entry.toLowerCase() === lower);
    return same.length === 1 ? same[0] : undefined;
  };
  const target = (folder: HyperBotReplyFolder, found: string, digest?: string): HyperBotFileTarget => ({
    botId: folder.botId, name: found, ...(digest && { digest }), ...(!folder.projectId && folder.botInstance && { botInstance: folder.botInstance }),
    ...(folder.projectId && { projectId: folder.projectId }), ...(folder.projectName && { projectName: folder.projectName }),
  });
  const botFolder = reply.botInstance ? index.folders.find(folder => !folder.projectId && folder.botId === reply.botId && folder.botInstance === reply.botInstance) : undefined;
  const project = (projectId: string) => index.folders.find(folder => folder.projectId === projectId);
  const own = (reply.own ?? []).filter(file => file.botId === reply.botId && file.name.toLowerCase() === lower);
  if (own.length) {
    for (const file of own) {
      const folder = file.projectId ? project(file.projectId) : !file.botInstance || file.botInstance === reply.botInstance ? botFolder : undefined;
      if (folder?.names.includes(file.name)) return target(folder, file.name, file.digest);
    }
    return null;
  }
  const single = (folders: (HyperBotReplyFolder | undefined)[]) => {
    const hits = folders.flatMap(folder => { const found = listed(folder); return folder && found ? [target(folder, found)] : []; });
    return hits.length > 1 ? null : hits[0];
  };
  const runProjects = [...new Set(reply.runProjects ?? [])];
  const fromRun = single(runProjects.map(project));
  if (fromRun !== undefined) return fromRun;
  const fromBot = listed(botFolder);
  if (botFolder && fromBot) return target(botFolder, fromBot);
  if (runProjects.some(id => !project(id))) return undefined;
  return single(index.folders.filter(folder => folder.projectId && !runProjects.includes(folder.projectId)));
}

const ownFiles = (message: Pick<HyperBotsMessage, 'attachments' | 'artifacts'>): HyperBotReplyOwnFile[] =>
  [...message.attachments ?? [], ...message.artifacts ?? []].map(file => ({
    botId: file.botId, name: file.name, digest: file.digest,
    ...(file.botInstance && { botInstance: file.botInstance }), ...(file.projectId && { projectId: file.projectId }),
  }));
/** The bot instance a reply was written by: its own, else that of a bot-folder file it handed over. */
const replyInstance = (message: Pick<HyperBotsMessage, 'botInstance' | 'attachments' | 'artifacts'>) =>
  message.botInstance ?? [...message.attachments ?? [], ...message.artifacts ?? []].find(file => !file.projectId && file.botInstance)?.botInstance;

/**
 * What the chat's replies may name: the folders of the configured bots that wrote them (per writing instance, when
 * known), the projects the chat's finished file steps and files used (most recent first), known project names, the projects each run's file
 * steps used, and a configured bot to list project folders with.
 */
export function hyperBotReplyScopes(snapshot: Pick<HyperBotsSnapshot, 'messages' | 'runs' | 'approvals' | 'settings' | 'roomId'>) {
  const configured = new Set(snapshot.settings.bots.map(bot => bot.id));
  const bots = new Map<string, { botId: string; botInstance: string }>();
  for (const message of snapshot.messages) {
    if (message.author.kind !== 'bot' || !configured.has(message.author.botId)) continue;
    const botInstance = replyInstance(message);
    if (botInstance) bots.set(message.author.botId + '|' + botInstance, { botId: message.author.botId, botInstance });
  }
  const used: { id: string; at: number }[] = [];
  const names = new Map<string, string>();
  const runProjects = new Map<string, string[]>();
  const note = (projectId: unknown, at: number, projectName?: unknown, runId?: string) => {
    const id = HyperBotProjectId.safeParse(projectId).data;
    if (!id) return;
    used.push({ id, at: Number.isFinite(at) ? at : 0 });
    const name = HyperBotProjectName.safeParse(projectName).data;
    if (name) names.set(id, name);
    if (runId) runProjects.set(runId, [...new Set([...runProjects.get(runId) ?? [], id])]);
  };
  const projectOf = (args: unknown) => args && typeof args === 'object' ? (args as Record<string, unknown>).projectId : undefined;
  for (const run of snapshot.runs) {
    for (const entry of run.trace ?? []) if (entry.kind === 'tool' && entry.status === 'done' && hyperBotIsFileTool(entry.tool)) note(projectOf(entry.args), entry.startedAt, undefined, run.id);
  }
  for (const approval of snapshot.approvals) if (approval.status === 'done' && hyperBotIsFileTool(approval.tool)) note(projectOf(approval.args), Date.parse(approval.createdAt), undefined, approval.runId);
  for (const message of snapshot.messages) {
    for (const file of [...message.attachments ?? [], ...message.artifacts ?? []]) note(file.projectId, Date.parse(message.createdAt), file.projectName);
  }
  const projectIds = [...new Set(used.sort((a, b) => b.at - a.at).map(entry => entry.id))].slice(0, HYPER_BOT_REPLY_PROJECTS);
  // Project folders belong to the account; any configured bot lists them, a writer of the chat first.
  const members = snapshot.settings.rooms.find(room => room.id === snapshot.roomId)?.botIds ?? [];
  const lister = [...bots.values()].map(bot => bot.botId).find(id => configured.has(id))
    ?? members.find(id => configured.has(id)) ?? snapshot.settings.bots[0]?.id;
  return { bots: [...bots.values()], projectIds, names, runProjects, lister };
}

type HyperBotReplyFilesApi = Pick<HyperBotsApi, 'listFiles'> & Partial<Pick<HyperBotsApi, 'onEvent'>>;
/** The listed folders, and the projects each run's file steps used. */
export interface HyperBotReplyFiles { index: HyperBotReplyFileIndex; runProjects: ReadonlyMap<string, readonly string[]> }

/**
 * Lists the folders replies may name, and again after anything that may have changed a file (one listing at a time,
 * the changes meanwhile folded into one more). null while off or before the room's first listing.
 */
export function useHyperBotReplyFiles(api: HyperBotReplyFilesApi | undefined, snapshot: HyperBotsSnapshot, enabled: boolean): HyperBotReplyFiles | null {
  const scopes = hyperBotReplyScopes(snapshot);
  const scopesRef = useRef(scopes);
  useEffect(() => { scopesRef.current = scopes; });
  const knownNames = [...scopes.names].filter(([id]) => scopes.projectIds.includes(id)).map(entry => entry.join('='));
  const key = JSON.stringify([scopes.lister, scopes.bots, scopes.projectIds, knownNames]);
  const roomId = snapshot.roomId;
  const [index, setIndex] = useState<{ roomId: string; text: string; value: HyperBotReplyFileIndex } | null>(null);
  useEffect(() => {
    if (!enabled || !api) return;
    let alive = true, running = false, again = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const list = async (input: { botId: string; botInstance?: string; projectId?: string }) => {
      try {
        const result = await api.listFiles(input);
        return result.ok ? result.value.map(file => file.name) : [];
      } catch { return []; }
    };
    const listAll = (): Promise<HyperBotReplyFolder[]> => {
      const { bots, projectIds, names, lister } = scopesRef.current;
      return Promise.all([
        ...bots.map(async bot => ({ ...bot, names: await list(bot) })),
        ...(lister ? projectIds : []).map(async projectId => {
          const [files, projectName] = await Promise.all([list({ botId: lister!, projectId }), names.get(projectId) ?? hyperBotProjectName(projectId)]);
          const shown = HyperBotProjectName.safeParse(projectName).data;
          return { botId: lister!, projectId, ...(shown && { projectName: shown }), names: files };
        }),
      ]);
    };
    const load = async () => {
      if (running) { again = true; return; }
      running = true;
      try {
        do {
          again = false;
          const folders = await listAll();
          if (!alive) return;
          // The same lists keep the same index, so replies are drawn again only when a file came or went.
          const text = JSON.stringify(folders);
          setIndex(current => current?.roomId === roomId && current.text === text ? current : { roomId, text, value: { folders } });
        } while (again && alive);
      } finally { running = false; }
    };
    const refresh = () => { timer ??= setTimeout(() => { timer = undefined; void load(); }, 250); };
    void load();
    const offEvents = api.onEvent?.(event => { if (hyperBotFilesMayHaveChanged(event)) refresh(); });
    const offFiles = hyperBotOnFilesChanged(refresh);
    return () => { alive = false; clearTimeout(timer); offEvents?.(); offFiles(); };
  }, [api, enabled, key, roomId]);
  const runProjectsKey = JSON.stringify([...scopes.runProjects]);
  // runProjects is summed up by runProjectsKey.
  const runProjects = useMemo(() => scopes.runProjects, [runProjectsKey]);
  const value = enabled && index?.roomId === roomId ? index.value : null;
  // A newer listing of the same room replaces the shown one when it arrives; until then the last one stays.
  return useMemo(() => value && { index: value, runProjects }, [value, runProjects]);
}

export const HyperBotReplyFilesContext = createContext<HyperBotReplyFiles | null>(null);

/** A number per listing, so lookups with the same listing and reply share a name. */
const listings = new WeakMap<HyperBotReplyFileIndex, number>();
let listingCount = 0;
const listingId = (index: HyperBotReplyFileIndex) => {
  if (!listings.has(index)) listings.set(index, ++listingCount);
  return listings.get(index)!;
};

function HyperBotReplyFileLink({ target, label, onOpen }: { target: HyperBotFileTarget; label?: ReactNode; onOpen: HyperBotOpenPreview }) {
  const { tr } = useTr();
  // A link labelled with the file name shows it as a name, the extension kept at its end in right-to-left text.
  const named = label === undefined || hyperMarkdownText(label) === target.name;
  return <button type="button" className="hb-reply-file-link" dir="ltr" data-file-name={target.name}
    title={tr('hyperBots.preview.openNamed', { namedArgs: { name: target.name } })} onClick={() => onOpen(target)}>
    <HyperFileTypeIcon name={target.name} size={13} variant="inline" className="hb-reply-file-link__icon" />
    {named ? <HyperBotFileNameText name={target.name} /> : <bdi dir="auto">{label}</bdi>}
  </button>;
}

type HyperBotReplyMessage = Pick<HyperBotsMessage, 'author' | 'runId' | 'botInstance' | 'attachments' | 'artifacts'>;
/** What of a reply decides its file links: snapshots bring new copies of the same reply, which change nothing. */
const replyKey = (message: HyperBotReplyMessage) =>
  JSON.stringify([message.author.kind === 'bot' ? message.author.botId : null, message.runId, replyInstance(message), ownFiles(message)]);

/** A bot's reply as Markdown, with the files it names opening in the preview panel. */
export const HyperBotReplyMarkdown = memo(function HyperBotReplyMarkdown({ content, message }: { content: string; message: HyperBotReplyMessage }) {
  const files = useContext(HyperBotReplyFilesContext);
  const open = useHyperBotPreview();
  const botId = message.author.kind === 'bot' ? message.author.botId : undefined;
  const runProjects = (message.runId && files?.runProjects.get(message.runId)) || undefined;
  const sourceKey = replyKey(message) + JSON.stringify(runProjects ?? null);
  // The source is summed up by sourceKey.
  const source = useMemo<HyperBotReplySource | undefined>(() => {
    const botInstance = replyInstance(message);
    return botId ? { botId, ...(botInstance && { botInstance }), own: ownFiles(message), ...(runProjects && { runProjects }) } : undefined;
  }, [sourceKey]);
  const index = files?.index;
  const match = useMemo(() => (reference: string, kind: 'code' | 'link') => {
    const names = index && source ? hyperBotReplyFileReference(reference, kind) : null;
    return names ? hyperBotResolveReplyFile(index!, source!, names) : null;
  }, [index, source]);
  // Links are found while Markdown is read, so a reply with links is read again (its own lookup, its own processor)
  // when the listing or the reply changes; inline code, and replies without links, follow the lookup as they are.
  const mayLink = hyperBotReplyMayLink(content);
  const id = mayLink ? (index ? listingId(index) : 0) + ' ' + sourceKey : 'code';
  const fileLinks = useMemo<HyperMarkdownFileLinks | undefined>(() => !open || !source ? undefined : {
    id, match, render: (target, label) => <HyperBotReplyFileLink target={target as HyperBotFileTarget} label={label} onOpen={open} />,
  }, [open, source, id, match]);
  return <HyperMarkdown content={content} className="md" directional fileLinks={fileLinks} />;
}, (before, after) => before.content === after.content && (before.message === after.message || replyKey(before.message) === replyKey(after.message)));
