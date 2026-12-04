import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { AtSign, MessageSquare, Send } from 'lucide-react';
import type { HyperBotConfig } from '@shared/HyperBots';
import { hyperBotIsFileTool, HYPER_BOTS_TOOLS } from '@shared/HyperBots';
import type { HyperCloudMessage, HyperCloudResponses, HyperCloudRun } from '@shared/HyperCloud';
import { Button } from '@/components/ui/button';
import { cloudInputClass, cloudStatusLabel, HyperCloudBotSelect, HyperCloudNotice, hyperCloudError } from './HyperCloudControls';

type Member = HyperCloudResponses['members'][number];
type Detail = HyperCloudResponses['room'];
type Contribution = Detail['bots'][number];
type Pending = { clientRequestId: string; text: string; mentionContributionId?: string; failed: boolean };

function mergeMessages(previous: HyperCloudMessage[], incoming: HyperCloudMessage[]) {
  const bySeq = new Map(previous.map(message => [message.seq, message]));
  for (const message of incoming) bySeq.set(message.seq, message);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

function mergeRuns(previous: HyperCloudRun[], incoming: HyperCloudRun[]) {
  const byId = new Map(previous.map(run => [run.id, run]));
  for (const run of incoming) if ((byId.get(run.id)?.updatedAt ?? '') <= run.updatedAt) byId.set(run.id, run);
  return [...byId.values()];
}

export function HyperCloudRooms({ workspaceId, userId, bots }: { workspaceId: string; userId: string; bots: HyperBotConfig[] }) {
  const api = window.hypertask.hyperCloud;
  const [rooms, setRooms] = useState<HyperCloudResponses['rooms']>([]);
  const [roomId, setRoomId] = useState('');
  const [roomName, setRoomName] = useState('');
  const [creating, setCreating] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const rows = await api.act({ type: 'rooms', workspaceId });
      setRooms(rows);
      setRoomId(previous => rows.some(room => room.id === previous) ? previous : rows[0]?.id ?? '');
      setError(null);
    } catch (reason) { setError(hyperCloudError(reason)); }
    finally { setLoading(false); }
  }, [api, workspaceId]);
  useEffect(() => {
    void load();
    return api.onEvent(event => {
      if (event.type === 'connection' || (event.type === 'rooms_changed' && event.workspaceId === workspaceId)) void load();
    });
  }, [api, load, workspaceId]);

  async function create(event: FormEvent) {
    event.preventDefault();
    setCreating(true);
    setError(null);
    try {
      const room = await api.act({ type: 'createRoom', workspaceId, input: { name: roomName } });
      setRooms(current => current.some(row => row.id === room.id) ? current : [...current, room]);
      setRoomName('');
      setRoomId(room.id);
    } catch (reason) { setError(hyperCloudError(reason)); }
    finally { setCreating(false); }
  }

  return <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] overflow-hidden lg:grid-cols-[15rem_minmax(0,1fr)] lg:grid-rows-1">
    <aside aria-label="Shared rooms" className="max-h-60 space-y-3 overflow-auto border-b bg-muted/25 p-3 lg:max-h-none lg:border-e lg:border-b-0">
      <h2 className="text-sm font-semibold">Shared rooms</h2>
      <form className="flex items-end gap-2 lg:flex-wrap" onSubmit={create}>
        <label className="grid min-w-32 flex-1 gap-1 text-xs">Room name
          <input className={cloudInputClass} value={roomName} onChange={event => setRoomName(event.target.value)} maxLength={120} required dir="auto" />
        </label>
        <Button type="submit" size="sm" disabled={creating || !roomName.trim()}>Create room</Button>
      </form>
      <HyperCloudNotice loading={loading} error={error} retry={() => void load()} />
      <ul className="space-y-1">
        {rooms.map(room => <li key={room.id}>
          <Button type="button" variant={roomId === room.id ? 'secondary' : 'ghost'} size="sm"
            aria-pressed={roomId === room.id} className="w-full justify-start" onClick={() => setRoomId(room.id)}>
            <MessageSquare className="size-4" /><span className="truncate" dir="auto">{room.name}</span>
          </Button>
        </li>)}
      </ul>
    </aside>
    {roomId ? <HyperCloudRoom key={roomId} workspaceId={workspaceId} roomId={roomId} userId={userId} localBots={bots} onRevoked={load} />
      : <p className="self-center p-4 text-center text-sm text-muted-foreground">{loading ? 'Loading rooms…' : 'Create a room to start sharing with workspace members.'}</p>}
  </div>;
}

function HyperCloudRoom({ workspaceId, roomId, userId, localBots, onRevoked }: {
  workspaceId: string; roomId: string; userId: string; localBots: HyperBotConfig[]; onRevoked(): Promise<void>;
}) {
  const api = window.hypertask.hyperCloud;
  const [detail, setDetail] = useState<Detail>();
  // The server resends presence only on change, so a snapshot requested before a presence event must not replace it.
  const presence = useRef<{ version: number; bots: Detail['bots'] }>({ version: 0, bots: [] });
  const applySnapshot = useCallback((room: Detail, presenceVersion: number) => {
    setDetail(presence.current.version === presenceVersion ? room : { ...room, bots: presence.current.bots });
  }, []);
  const [reloadVersion, retryRoom] = useState(0);
  const [members, setMembers] = useState<Member[]>([]);
  const [messages, setMessages] = useState<HyperCloudMessage[]>([]);
  const [runs, setRuns] = useState<HyperCloudRun[]>([]);
  const [outbox, setOutbox] = useState<Pending[]>([]);
  const [earlier, setEarlier] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [body, setBody] = useState('');
  const [mentionId, setMentionId] = useState('');
  const [mentionOpen, setMentionOpen] = useState(false);
  const transcript = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const prepend = useRef<number | null>(null);
  const followTail = useRef(true);
  const loadingRef = useRef(false);

  const accept = useCallback((message: HyperCloudMessage) => {
    setMessages(current => mergeMessages(current, [message]));
    if (message.author.kind === 'user' && message.author.userId === userId && message.clientRequestId) {
      setOutbox(current => current.filter(row => row.clientRequestId !== message.clientRequestId));
    }
  }, [userId]);

  useEffect(() => {
    let current = true;
    let initialized = false;
    let version = 0;
    const key = { workspaceId, roomId };
    async function refresh(initial = false) {
      const request = ++version;
      const presenceVersion = presence.current.version;
      try {
        const [room, recent, workspaceMembers] = await Promise.all([
          api.act({ type: 'room', ...key }), api.act({ type: 'runs', ...key }), api.act({ type: 'members', workspaceId }),
        ]);
        if (!current || request !== version) return;
        applySnapshot(room, presenceVersion);
        setRuns(prior => mergeRuns(prior, recent));
        setMembers(workspaceMembers);
        setError(null);
        if (!initial) return;
        const page = await api.act({ type: 'history', ...key, beforeSeq: room.currentSeq + 1 });
        if (!current) return;
        setMessages(prior => mergeMessages(prior, page.messages));
        setEarlier(page.hasMore);
        initialized = true;
        await api.act({ type: 'subscribe', ...key, afterSeq: room.currentSeq });
        // Changes between the snapshot and the subscription are not replayed as events.
        if (current) void refresh();
      } catch (reason) {
        if (current && request === version) setError(hyperCloudError(reason));
      }
    }
    const unsubscribe = api.onEvent(event => {
      if (event.type === 'connection') { void refresh(!initialized); return; }
      if (event.type === 'message' && event.workspaceId === workspaceId && event.message.roomId === roomId) accept(event.message);
      if (event.type === 'run_status' && event.run.workspaceId === workspaceId && event.run.roomId === roomId) {
        setRuns(prior => mergeRuns(prior, [event.run]));
      }
      if ('roomId' in event && event.roomId === roomId && event.workspaceId === workspaceId) {
        if (event.type === 'presence') {
          presence.current = { version: presence.current.version + 1, bots: event.bots };
          setDetail(previous => previous && { ...previous, bots: event.bots });
        }
        if (event.type === 'participants_changed') void refresh();
        if (event.type === 'access_revoked') {
          setDetail(undefined); setMessages([]); setOutbox([]); setError('You no longer have access to this room.');
          void onRevoked();
        }
      }
    });
    void refresh(true);
    return () => { current = false; unsubscribe(); void api.act({ type: 'unsubscribe', ...key }).catch(() => {}); };
  }, [accept, api, applySnapshot, onRevoked, reloadVersion, roomId, workspaceId]);

  useLayoutEffect(() => {
    const area = transcript.current;
    if (!area) return;
    if (prepend.current !== null) {
      area.scrollTop += area.scrollHeight - prepend.current;
      prepend.current = null;
    } else if (followTail.current) {
      area.scrollTop = area.scrollHeight;
    }
  }, [messages, outbox, runs]);

  async function loadEarlier() {
    const beforeSeq = messages[0]?.seq;
    if (!earlier || !beforeSeq || loadingRef.current) return;
    loadingRef.current = true;
    setLoadingEarlier(true);
    try {
      const page = await api.act({ type: 'history', workspaceId, roomId, beforeSeq });
      prepend.current = transcript.current?.scrollHeight ?? null;
      setMessages(previous => mergeMessages(previous, page.messages));
      setEarlier(page.hasMore);
      setError(null);
    } catch (reason) { setError(hyperCloudError(reason)); }
    finally { loadingRef.current = false; setLoadingEarlier(false); }
  }

  async function post(pending: Pending) {
    const { failed: _failed, ...input } = pending;
    setOutbox(rows => rows.map(row => row.clientRequestId === pending.clientRequestId ? { ...row, failed: false } : row));
    try {
      const result = await api.act({ type: 'post', workspaceId, roomId, input });
      accept(result.message);
      if (result.run) setRuns(previous => mergeRuns(previous, [result.run!]));
    } catch {
      setOutbox(rows => rows.map(row => row.clientRequestId === pending.clientRequestId ? { ...row, failed: true } : row));
    }
  }

  function send(event: FormEvent) {
    event.preventDefault();
    const text = body.trim();
    if (!text || !detail) return;
    const matches = hyperCloudMentions(text, detail.bots);
    const target = matches.find(bot => bot.id === mentionId) ?? (matches.length === 1 ? matches[0] : undefined);
    const pending = { clientRequestId: crypto.randomUUID(), text, mentionContributionId: target?.id, failed: false };
    setBody('');
    setMentionId('');
    setMentionOpen(false);
    followTail.current = true;
    setOutbox(previous => [...previous, pending]);
    void post(pending);
  }

  function pick(bot: Contribution) {
    const caret = composer.current?.selectionStart ?? body.length;
    const start = body.lastIndexOf('@', caret - 1);
    const useTyped = mentionOpen && start >= 0;
    const text = '@' + bot.displayName + ' ';
    const prefix = useTyped ? body.slice(0, start) : body.slice(0, caret) + (caret > 0 && !/\s/.test(body[caret - 1]!) ? ' ' : '');
    setBody(prefix + text + body.slice(caret));
    setMentionId(bot.id);
    setMentionOpen(false);
    requestAnimationFrame(() => { composer.current?.focus(); composer.current?.setSelectionRange(prefix.length + text.length, prefix.length + text.length); });
  }

  if (!detail) return <div className="p-4"><HyperCloudNotice loading={!error} error={error} retry={() => retryRoom(value => value + 1)} /></div>;
  const actor = (id: string) => id === userId ? 'You' : members.find(member => member.userId === id)?.name || members.find(member => member.userId === id)?.email || 'Room member';
  const query = body.slice(0, composer.current?.selectionStart ?? body.length).match(/(?:^|\s)@([^\n@]*)$/u)?.[1]?.toLocaleLowerCase() ?? '';
  const suggestions = detail.bots.filter(bot => bot.displayName.toLocaleLowerCase().includes(query));
  const owner = detail.participants.some(person => person.userId === userId && person.role === 'owner');

  return <section aria-label={detail.name} className="flex min-h-0 min-w-0 flex-col">
    <header className="border-b px-4 py-3">
      <h2 className="text-base font-semibold" dir="auto">{detail.name}</h2>
      <p className="text-xs text-muted-foreground">{detail.participants.length} {detail.participants.length === 1 ? 'participant' : 'participants'}</p>
      <HyperCloudRoomSettings detail={detail} workspaceId={workspaceId} roomId={roomId} userId={userId} owner={owner}
        members={members} localBots={localBots} update={applySnapshot} presenceVersion={() => presence.current.version} />
      {!!detail.bots.length && <ul aria-label="Contributed bots" className="mt-2 flex flex-wrap gap-2">
        {detail.bots.map(bot => <li key={bot.id} className="flex items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-1 text-xs">
          <bdi className="font-medium">{bot.displayName}</bdi><span className="text-muted-foreground">{bot.available ? 'Online' : 'Offline'}</span>
        </li>)}
      </ul>}
    </header>
    <div ref={transcript} className="min-h-0 flex-1 space-y-3 overflow-auto px-4 py-3 [overflow-anchor:none]" onScroll={event => {
      const area = event.currentTarget;
      followTail.current = area.scrollHeight - area.clientHeight - area.scrollTop < 50;
      if (area.scrollTop < 80) void loadEarlier();
    }}>
      {earlier && <Button variant="ghost" type="button" size="sm" disabled={loadingEarlier} onClick={() => void loadEarlier()}>{loadingEarlier ? 'Loading…' : 'Load earlier messages'}</Button>}
      <HyperCloudNotice error={error} retry={() => retryRoom(value => value + 1)} />
      {!messages.length && !outbox.length && <p className="text-sm text-muted-foreground">Start the conversation. Mention a contributed bot to request a run.</p>}
      <ol aria-label="Room messages" className="space-y-3">
        {messages.map(message => {
          const linked = runs.find(run => run.triggerSeq === message.seq);
          return <li key={message.seq} className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <bdi className="font-semibold">{message.author.kind === 'bot' ? message.author.displayName : actor(message.author.userId)}</bdi>
              <time className="text-muted-foreground" dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
            </div>
            <p dir="auto" className="max-w-prose break-words whitespace-pre-wrap text-sm">{message.text}</p>
            {linked && <p role="status" className="text-xs text-muted-foreground"><bdi>{linked.displayName}</bdi> · {cloudStatusLabel[linked.status]}{linked.status === 'running' && linked.progress != null ? ' ' + linked.progress + '%' : ''}</p>}
          </li>;
        })}
        {outbox.map(row => <li key={row.clientRequestId} className="space-y-1">
          <p className="text-xs font-semibold">You</p><p className="break-words whitespace-pre-wrap text-sm" dir="auto">{row.text}</p>
          <div className="flex items-center gap-2 text-xs">
            {row.failed ? <><span role="alert" className="text-destructive">Send failed</span><Button type="button" variant="outline" size="sm" onClick={() => void post(row)}>Retry</Button></>
              : <span role="status" className="text-muted-foreground">Sending…</span>}
          </div>
        </li>)}
      </ol>
    </div>
    <form className="relative flex items-end gap-2 border-t p-3 pr-16" onSubmit={send}>
      {mentionOpen && !!suggestions.length && <ul aria-label="Bots to mention" className="absolute right-16 bottom-full left-3 z-10 max-h-44 overflow-auto rounded-md border bg-popover p-1 shadow-md">
        {suggestions.map(bot => <li key={bot.id}><Button type="button" variant="ghost" size="sm" className="w-full justify-start" onClick={() => pick(bot)}>
          <bdi>{bot.displayName}</bdi><span className="text-muted-foreground">{bot.available ? 'Online' : 'Offline'}</span>
        </Button></li>)}
      </ul>}
      <Button type="button" variant="ghost" size="icon" aria-label="Mention a bot" aria-expanded={mentionOpen} disabled={!detail.bots.length}
        onClick={() => setMentionOpen(previous => !previous)}><AtSign /></Button>
      <textarea ref={composer} value={body} rows={2} maxLength={16_384} dir="auto" className={cloudInputClass} aria-label="Shared message" placeholder="Write a shared message"
        onChange={event => {
          const value = event.target.value;
          setBody(value);
          setMentionOpen(/(?:^|\s)@[^\n@]*$/u.test(value.slice(0, event.target.selectionStart)) && !detail.bots.some(bot => bot.id === mentionId && value.includes('@' + bot.displayName)));
        }}
        onKeyDown={event => { if (event.key === 'Escape') setMentionOpen(false); }} />
      <Button type="submit" size="sm" disabled={!body.trim()}><Send /> Send</Button>
    </form>
  </section>;
}

/** Bots mentioned by their complete name. A name inside a longer mentioned name ("Ann" in "@Anna") does not count. */
export function hyperCloudMentions<T extends { displayName: string }>(text: string, bots: T[]): T[] {
  const lower = text.toLocaleLowerCase();
  const complete = bots.filter(bot => {
    const token = '@' + bot.displayName.toLocaleLowerCase();
    for (let at = lower.indexOf(token); at >= 0; at = lower.indexOf(token, at + 1)) {
      if (!/[\p{L}\p{N}_]/u.test(lower[at + token.length] ?? '')) return true;
    }
    return false;
  });
  return complete.filter(bot => !complete.some(other => other.displayName.length > bot.displayName.length
    && other.displayName.toLocaleLowerCase().startsWith(bot.displayName.toLocaleLowerCase())));
}

function HyperCloudRoomSettings({ detail, workspaceId, roomId, userId, owner, members, localBots, update, presenceVersion }: {
  detail: Detail; workspaceId: string; roomId: string; userId: string; owner: boolean; members: Member[];
  localBots: HyperBotConfig[]; update(detail: Detail, presenceVersion: number): void; presenceVersion(): number;
}) {
  const api = window.hypertask.hyperCloud;
  const [selected, setSelected] = useState('');
  const [botId, setBotId] = useState('');
  const [name, setName] = useState('');
  const [tools, setTools] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = { workspaceId, roomId };
  const bot = localBots.find(row => row.id === botId);
  const sharedTools = bot?.tools.filter(tool => !hyperBotIsFileTool(tool)) ?? [];
  const availableMembers = members.filter(member => !detail.participants.some(person => person.userId === member.userId));
  const availableBots = localBots.filter(row => !detail.bots.some(shared => shared.ownerId === userId && shared.botId === row.id));
  const memberName = (id: string) => {
    const member = members.find(row => row.userId === id);
    return id === userId ? 'You' : member?.name || member?.email || 'Room member';
  };

  async function mutate(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      const before = presenceVersion();
      await action();
      update(await api.act({ type: 'room', ...key }), before);
      return true;
    } catch (reason) { setError(hyperCloudError(reason)); return false; }
    finally { setBusy(false); }
  }

  return <details className="mt-2 max-h-52 overflow-auto text-sm">
    <summary className="w-fit cursor-pointer font-medium">People and bots</summary>
    <div className="mt-2 grid gap-3 lg:grid-cols-2">
      <div className="space-y-2">
        <h3 className="text-xs font-semibold">Participants</h3>
        <ul className="space-y-1">
          {detail.participants.map(person => <li key={person.userId} className="flex flex-wrap items-center gap-2 text-xs">
            <bdi>{memberName(person.userId)}</bdi>
            {person.role === 'owner' && <span className="text-muted-foreground">Owner</span>}
            {owner && person.role !== 'owner' && <Button type="button" variant="ghost" size="sm" disabled={busy}
              aria-label={'Remove ' + memberName(person.userId)} onClick={() => void mutate(() => api.act({ type: 'removeParticipant', ...key, userId: person.userId }))}>Remove</Button>}
          </li>)}
        </ul>
        {owner && <form className="flex flex-wrap items-end gap-2" onSubmit={async event => {
          event.preventDefault();
          if (await mutate(() => api.act({ type: 'addParticipant', ...key, input: { userId: selected } }))) setSelected('');
        }}>
          <label className="grid min-w-32 flex-1 gap-1 text-xs">Workspace member
            <select className={cloudInputClass} value={selected} onChange={event => setSelected(event.target.value)} required>
              <option value="">Choose a member</option>
              {availableMembers.map(member => <option key={member.userId} value={member.userId}>{member.name || member.email} {member.name && member.email ? '(' + member.email + ')' : ''}</option>)}
            </select>
          </label>
          <Button type="submit" size="sm" disabled={!selected || busy}>Add participant</Button>
        </form>}
      </div>
      <div className="space-y-2">
        <h3 className="text-xs font-semibold">Your contributed bots</h3>
        <ul className="space-y-1">
          {detail.bots.filter(row => row.ownerId === userId).map(row => <li key={row.id} className="flex flex-wrap items-center gap-2 text-xs">
            <bdi>{row.displayName}</bdi><Button type="button" variant="ghost" size="sm" disabled={busy}
              aria-label={'Revoke ' + row.displayName} onClick={() => void mutate(() => api.act({ type: 'revoke', ...key, contributionId: row.id }))}>Revoke</Button>
          </li>)}
        </ul>
        {!!availableBots.length && <form className="space-y-2" onSubmit={async event => {
          event.preventDefault();
          if (await mutate(() => api.act({ type: 'contribute', ...key, input: { botId, displayName: name, capabilities: tools } }))) {
            setBotId(''); setName(''); setTools([]);
          }
        }}>
          <label className="grid gap-1 text-xs">Bot
            <HyperCloudBotSelect bots={availableBots} value={botId} onChange={id => {
              setBotId(id); setName(localBots.find(row => row.id === id)?.name ?? ''); setTools([]);
            }} />
          </label>
          {bot && <>
            <label className="grid gap-1 text-xs">Display name
              <input className={cloudInputClass} value={name} onChange={event => setName(event.target.value)} required maxLength={120} dir="auto" />
            </label>
            {!!sharedTools.length && <fieldset className="space-y-1 text-xs">
              <legend className="font-medium">Allowed capabilities</legend>
              {sharedTools.map(tool => <label key={tool} className="flex items-center gap-2">
                <input type="checkbox" checked={tools.includes(tool)} onChange={event => setTools(current => event.target.checked ? [...current, tool] : current.filter(name => name !== tool))} />
                {HYPER_BOTS_TOOLS[tool].label}
              </label>)}
            </fieldset>}
            <Button type="submit" size="sm" disabled={busy || !name.trim()}>Contribute bot</Button>
          </>}
        </form>}
      </div>
    </div>
    <HyperCloudNotice error={error} />
  </details>;
}
