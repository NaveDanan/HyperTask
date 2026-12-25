import { createContext, memo, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { HyperBotFileTarget } from '@shared/HyperBotFiles';
import { HyperBotProjectName, hyperBotWorkspaceFileName } from '@shared/HyperBotFiles';
import type { HyperBotsApi, HyperBotsMessage, HyperBotsSnapshot } from '@shared/HyperBots';
import { HyperFileTypeIcon } from '@/components/HyperFileTypeIcon';
import { useTr } from '@/i18n';
import { HyperMarkdown, hyperMarkdownPlainText, type HyperMarkdownFileLinks } from '@/features/hyper-openbot/transcript/HyperMarkdown';
import { HyperBotFileNameText } from './HyperBotFileCard';
import { hyperBotFilesMayHaveChanged, hyperBotOnFilesChanged, useHyperBotPreview, type HyperBotOpenPreview } from './HyperBotPreview';
import { hyperBotProjectName } from './HyperBotProjectFiles';

/**
 * File names in bot replies open in the preview panel, as file paths in T3 Code replies do. A name counts only where a
 * message carried that file: the reply itself, else the nearest message before it that carried a file of that name the
 * reply's bot can reach. The record says which folder it is in and which version, and the file must still be listed
 * there. The file opened is always the listed one, never a path built from the reply's text, and nothing is inferred
 * from a run's steps, from later messages or from other folders.
 */

/**
 * One folder as listed: a bot's folder (for one bot instance) or a project's files folder. `failed`: the listing did
 * not succeed, so what is in it is unknown.
 */
export interface HyperBotReplyFolder { botId: string; botInstance?: string; projectId?: string; projectName?: string; names: readonly string[]; failed?: true }
export interface HyperBotReplyFileIndex { folders: readonly HyperBotReplyFolder[] }
/** A file a message of the chat carried: its folder (a project, or a bot instance's folder) and its version. */
export type HyperBotReplyFileRecord = Pick<HyperBotFileTarget, 'botId' | 'name' | 'projectId' | 'botInstance' | 'digest'>;
/**
 * The reply a name is looked up for: its bot and the instance that wrote it, its own files, and the files of each message
 * before it, the nearest message first.
 */
export interface HyperBotReplySource { botId: string; botInstance?: string; own?: readonly HyperBotReplyFileRecord[]; earlier?: readonly (readonly HyperBotReplyFileRecord[])[] }

/** At most this many of the chat's projects are listed, the most recently used first. */
export const HYPER_BOT_REPLY_PROJECTS = 32;

/**
 * The stored file names an inline code span or a link may name, the text as written first, or null. Only a bare name,
 * "./name" or "files/name" counts. Code may end in a line suffix (":12", "#L12-20"), tried after the full name; a link's
 * suffix is its fragment, dropped before its name is decoded, so an encoded "#" stays part of the name. Folders,
 * absolute paths, ".." and links with a scheme never count.
 */
export function hyperBotReplyFileReference(text: string, kind: 'code' | 'link'): string[] | null {
  let value = text.trim();
  if (!value || value.length > 4000 || /[\r\n]/.test(value)) return null;
  if (kind === 'link') {
    if (/^[a-z][a-z0-9+.-]*:/i.test(value) || /^[/\\]/.test(value)) return null;
    value = value.replace(/[?#].*$/s, '');
    try { value = decodeURIComponent(value); } catch { return null; }
  }
  const names = [value, ...kind === 'code' ? [value.replace(/(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/, '')] : []]
    .flatMap(entry => entry.length <= 400 ? hyperBotWorkspaceFileName(entry) ?? [] : []);
  return names.length ? [...new Set(names)] : null;
}

/**
 * The listed file a reply names, or null. The reply's own files of that name decide, else those of the nearest earlier
 * message that carried one the reply's bot can reach (a project's, or its own instance's folder; other bots' folders
 * are not its). The deciding files must all be in one folder (two: which one is meant is unknown), and the file must
 * still be listed there; it opens as the version that message carried. Letter case is forgiven in the name written. A
 * project file opens through the bot that listed it. Later messages never change what an earlier reply links.
 */
export function hyperBotResolveReplyFile(index: HyperBotReplyFileIndex, reply: HyperBotReplySource, names: readonly string[]): HyperBotFileTarget | null {
  for (const name of names) {
    const found = resolveName(index, reply, name);
    if (found !== undefined) return found;
  }
  return null;
}

const folderKey = (file: HyperBotReplyFileRecord) => file.projectId ? 'project:' + file.projectId : 'bot:' + file.botId + ':' + (file.botInstance ?? '');

/** undefined: no message carried the name, so a shorter form of it may still be found; null: none may be opened. */
function resolveName(index: HyperBotReplyFileIndex, reply: HyperBotReplySource, name: string): HyperBotFileTarget | null | undefined {
  const lower = name.toLowerCase();
  // A bot folder only of the reply's own bot, as the instance that wrote it (a bot made again under its id has another).
  const reachable = (file: HyperBotReplyFileRecord) => !!file.projectId || (file.botId === reply.botId && !!file.botInstance && file.botInstance === reply.botInstance);
  const named = (files: readonly HyperBotReplyFileRecord[] | undefined) => (files ?? []).filter(file => file.name.toLowerCase() === lower);
  const own = named(reply.own);
  // The reply's own files of the name decide even when none is reachable: what it handed over is what it means.
  const records = own.length ? own.filter(reachable) : (reply.earlier ?? []).map(files => named(files).filter(reachable)).find(files => files.length);
  if (!records) return undefined;
  if (!records.length || new Set(records.map(folderKey)).size > 1 || new Set(records.map(file => file.name)).size > 1) return null;
  const file = records[0]!;
  const folder = index.folders.find(entry => !entry.failed && (file.projectId ? entry.projectId === file.projectId
    : !entry.projectId && entry.botId === file.botId && entry.botInstance === file.botInstance));
  if (!folder?.names.includes(file.name)) return null;
  return {
    botId: folder.botId, name: file.name, ...(file.digest && { digest: file.digest }),
    ...(!folder.projectId && folder.botInstance && { botInstance: folder.botInstance }),
    ...(folder.projectId && { projectId: folder.projectId }), ...(folder.projectName && { projectName: folder.projectName }),
  };
}

/** The bot instance a reply was written by: its own, else that of a bot-folder file it handed over. */
const replyInstance = (message: Pick<HyperBotsMessage, 'botInstance' | 'attachments' | 'artifacts'>) =>
  message.botInstance ?? [...message.attachments ?? [], ...message.artifacts ?? []].find(file => !file.projectId && file.botInstance)?.botInstance;
/** The files a message carried, a bot reply's own bot-folder files as of the instance that wrote it. */
export function hyperBotMessageFileRecords(message: Pick<HyperBotsMessage, 'author' | 'botInstance' | 'attachments' | 'artifacts'>): HyperBotReplyFileRecord[] {
  const writer = message.author.kind === 'bot' ? replyInstance(message) : undefined;
  return [...message.attachments ?? [], ...message.artifacts ?? []].map(file => {
    const botInstance = file.projectId ? undefined : file.botInstance ?? (message.author.kind === 'bot' && file.botId === message.author.botId ? writer : undefined);
    return { botId: file.botId, name: file.name, digest: file.digest, ...(botInstance && { botInstance }), ...(file.projectId && { projectId: file.projectId }) };
  });
}

/**
 * What the chat's replies may name: the files its messages carried, the bot folders (per instance) and projects (most
 * recent first) to list, known project names, and a configured bot to list project folders with.
 */
export function hyperBotReplyScopes(snapshot: Pick<HyperBotsSnapshot, 'messages' | 'settings' | 'roomId'>) {
  const configured = new Set(snapshot.settings.bots.map(bot => bot.id));
  const messages = snapshot.messages.map(message => ({ id: message.id, files: hyperBotMessageFileRecords(message) }));
  const records = messages.flatMap(message => message.files);
  const bots = new Map<string, { botId: string; botInstance: string }>();
  for (const file of records) {
    if (!file.projectId && file.botInstance && configured.has(file.botId)) bots.set(folderKey(file), { botId: file.botId, botInstance: file.botInstance });
  }
  const names = new Map<string, string>();
  for (const message of snapshot.messages) for (const file of [...message.attachments ?? [], ...message.artifacts ?? []]) {
    const name = file.projectId && HyperBotProjectName.safeParse(file.projectName).data;
    if (name) names.set(file.projectId!, name);
  }
  const projectIds = [...new Set(records.flatMap(file => file.projectId ? [file.projectId] : []).reverse())].slice(0, HYPER_BOT_REPLY_PROJECTS);
  // Project folders belong to the account; any configured bot lists them, a member of the chat first.
  const members = snapshot.settings.rooms.find(room => room.id === snapshot.roomId)?.botIds ?? [];
  const lister = members.find(id => configured.has(id)) ?? snapshot.settings.bots[0]?.id;
  return { messages, records, bots: [...bots.values()], projectIds, names, lister };
}

type HyperBotReplyFilesApi = Pick<HyperBotsApi, 'listFiles'> & Partial<Pick<HyperBotsApi, 'onEvent'>>;
/** The listed folders, and the files each message carried, by message id, in the chat's order. */
export interface HyperBotReplyFiles { index: HyperBotReplyFileIndex; messages: readonly { id: string; files: readonly HyperBotReplyFileRecord[] }[] }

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
    const list = async (input: { botId: string; botInstance?: string; projectId?: string }): Promise<Pick<HyperBotReplyFolder, 'names' | 'failed'>> => {
      try {
        const result = await api.listFiles(input);
        if (result.ok) return { names: result.value.map(file => file.name) };
      } catch { /* unknown, as a failed listing */ }
      return { names: [], failed: true };
    };
    const listAll = (): Promise<HyperBotReplyFolder[]> => {
      const { bots, projectIds, names, lister } = scopesRef.current;
      return Promise.all([
        ...bots.map(async bot => ({ ...bot, ...await list(bot) })),
        ...(lister ? projectIds : []).map(async projectId => {
          const [files, projectName] = await Promise.all([list({ botId: lister!, projectId }), names.get(projectId) ?? hyperBotProjectName(projectId)]);
          const shown = HyperBotProjectName.safeParse(projectName).data;
          return { botId: lister!, projectId, ...(shown && { projectName: shown }), ...files };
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
  const messagesKey = JSON.stringify(scopes.messages);
  // messages is summed up by messagesKey.
  const messages = useMemo(() => scopes.messages, [messagesKey]);
  const value = enabled && index?.roomId === roomId ? index.value : null;
  // A newer listing of the same room replaces the shown one when it arrives; until then the last one stays.
  return useMemo(() => value && { index: value, messages }, [value, messages]);
}

export const HyperBotReplyFilesContext = createContext<HyperBotReplyFiles | null>(null);

function HyperBotReplyFileLink({ target, label, onOpen }: { target: HyperBotFileTarget; label?: ReactNode; onOpen: HyperBotOpenPreview }) {
  const { tr } = useTr();
  // A link labelled with just the file name shows it as a name, the extension kept at its end in right-to-left text.
  const named = label === undefined || hyperMarkdownPlainText(label) === target.name;
  return <button type="button" className="hb-reply-file-link" dir="ltr" data-file-name={target.name}
    title={tr('hyperBots.preview.openNamed', { namedArgs: { name: target.name } })} onClick={() => onOpen(target)}>
    <HyperFileTypeIcon name={target.name} size={13} variant="inline" className="hb-reply-file-link__icon" />
    {named ? <HyperBotFileNameText name={target.name} /> : <bdi dir="auto">{label}</bdi>}
  </button>;
}

type HyperBotReplyMessage = Pick<HyperBotsMessage, 'id' | 'author' | 'botInstance' | 'attachments' | 'artifacts'>;
/** What of a reply decides its file links: snapshots bring new copies of the same reply, which change nothing. */
const replyKey = (message: HyperBotReplyMessage) =>
  JSON.stringify([message.id, message.author.kind === 'bot' ? message.author.botId : null, replyInstance(message), hyperBotMessageFileRecords(message)]);

/**
 * A bot's reply as Markdown, with the files it names opening in the preview panel. The lookup reaches the drawn code
 * and links through context, so a listing that arrives or changes redraws only what it changes.
 */
export const HyperBotReplyMarkdown = memo(function HyperBotReplyMarkdown({ content, message }: { content: string; message: HyperBotReplyMessage }) {
  const files = useContext(HyperBotReplyFilesContext);
  const open = useHyperBotPreview();
  const botId = message.author.kind === 'bot' ? message.author.botId : undefined;
  const sourceKey = replyKey(message);
  // The files of the messages before this reply, the nearest first; a message after it changes nothing here.
  const earlierKey = useMemo(() => {
    const chat = files?.messages ?? [];
    const at = chat.findIndex(entry => entry.id === message.id);
    return JSON.stringify(chat.slice(0, Math.max(at, 0)).flatMap(entry => entry.files.length ? [entry.files] : []).reverse());
  }, [files?.messages, message.id]);
  // The source is summed up by sourceKey and earlierKey.
  const source = useMemo<HyperBotReplySource | undefined>(() => {
    const botInstance = replyInstance(message);
    const earlier = JSON.parse(earlierKey) as HyperBotReplyFileRecord[][];
    return botId ? { botId, ...(botInstance && { botInstance }), own: hyperBotMessageFileRecords(message), earlier } : undefined;
  }, [sourceKey, earlierKey]);
  const index = files?.index;
  const fileLinks = useMemo<HyperMarkdownFileLinks | undefined>(() => !open || !source ? undefined : {
    match: (reference, kind) => {
      const names = index ? hyperBotReplyFileReference(reference, kind) : null;
      return names ? hyperBotResolveReplyFile(index!, source, names) : null;
    },
    render: (target, label) => <HyperBotReplyFileLink target={target as HyperBotFileTarget} label={label} onOpen={open} />,
  }, [open, source, index]);
  return <HyperMarkdown content={content} className="md" directional fileLinks={fileLinks} />;
}, (before, after) => before.content === after.content && (before.message === after.message || replyKey(before.message) === replyKey(after.message)));
