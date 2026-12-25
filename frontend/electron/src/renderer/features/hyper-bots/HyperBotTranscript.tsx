// Ported from bot-hq (web/src/components/Transcript.tsx), Copyright (c) 2026 Nick Vasilescu, MIT License. See features/hyper-bots/NOTICE.md.
import { hyperDecode, hyperEndpointUnavailable } from '@shared/HyperModels';
import { useI18nStore, useTr } from '@/i18n';
import { HyperBotFileCard } from './HyperBotFileCard';
import { HyperBotSecretRequestCard } from './HyperBotSecretRequestCard';
import { HyperBotTemplateSaveCard } from './HyperBotTemplateCards';
import { HyperBotFileChecks, hyperBotHasFileFaults } from './HyperBotFileChecks';
import { Fragment, memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { HyperBotConfig, HyperBotsApi, HyperBotsDelivery, HyperBotsMessage, HyperBotsRunEndCause, HyperBotsRunSummary, HyperBotsSnapshot } from '@shared/HyperBots';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { HyperBotAvatarFor, HyperBotMembersAvatar } from './HyperBotAvatar';
import { HyperBotTurnTools } from './HyperBotApproval';
import { HyperBotTurnActivity } from './HyperBotTurnActivity';
import { HyperBotRichText } from './HyperBotMentionPopover';
import { hyperBotDescription } from './HyperBotSettings';
import { textDirection } from '@/lib/HyperTextDirection';
import { HyperDirectionalLines } from '@/lib/HyperDirectionalLines';
import { HyperBotOpenUi } from './HyperBotOpenUi';
import { HyperBotMessageActions, HyperBotMessageEditor, hyperBotWriteClipboard } from './HyperBotMessageActions';
import { HyperBotsOutbox, hyperBotsEditable, type HyperBotsEditOutcome, type HyperBotsEditSession } from './HyperBotsController';
import { hyperModelName } from '@/components/HyperModelCatalog';
import { useHyperBotPreview } from './HyperBotPreview';
import { HyperBotReplyFilesContext, HyperBotReplyMarkdown, useHyperBotReplyFileIndex } from './HyperBotReplyFiles';
import './HyperBotCoT.css';

const clock = (iso: string, timeFormat: Intl.DateTimeFormat) => { const date = new Date(iso); return isNaN(date.getTime()) ? '' : timeFormat.format(date); };
const HyperBotMessageFiles = memo(function HyperBotMessageFiles({ message, bots }: { message: HyperBotsMessage; bots: HyperBotConfig[] }) {
  const { tr } = useTr();
  const files = message.attachments ?? [];
  const botId = message.author.kind === 'bot' ? message.author.botId : files.find(file => bots.some(bot => bot.id === file.botId))?.botId ?? files[0]?.botId;
  const cards = [...files, ...(message.artifacts ?? [])].filter(file => file.botId === botId);
  if (!cards.length) return null;
  return <ul className="hb-files-list hb-transcript-files" aria-label={tr('hyperBots.message.attachments')}>
    {cards.map(file => <li key={file.name}><HyperBotFileCard file={file} /></li>)}
  </ul>;
});
const author = (message: HyperBotsMessage) => message.author.kind === 'user' ? 'user' : message.author.botId;
/** One edit at a time per room: while a draft is open (or left over), Edit on another message never replaces it. */
type HyperBotMessageGroup = { key: string; date: string; divider: boolean; messages: HyperBotsMessage[] };
export function hyperBotMessageGroups(messages: HyperBotsMessage[], locale?: string): HyperBotMessageGroup[] {
  const dateFormat = new Intl.DateTimeFormat(locale);
  const groups: HyperBotMessageGroup[] = [];
  for (const message of messages) {
    const last = groups.at(-1), previous = last?.messages.at(-1);
    const gap = previous ? Date.parse(message.createdAt) - Date.parse(previous.createdAt) : Infinity;
    const day = dateFormat.format(new Date(message.createdAt));
    const divider = !previous || gap > 3600000 || day !== last?.date;
    if (last && previous && !divider && author(previous) === author(message) && gap < 300000) last.messages.push(message);
    else groups.push({ key: message.id, date: day, divider, messages: [message] });
  }
  return groups;
}
/** Each failure stays after the message group begun before it failed, so an old one never reads as the latest news. '' = after everything. */
export function hyperBotFailuresByGroup(groups: HyperBotMessageGroup[], runs: HyperBotsRunSummary[]) {
  const placed = new Map<string, HyperBotsRunSummary[]>();
  for (const run of runs) {
    if (run.status !== 'failed') continue;
    let key = '';
    for (const group of groups) if (Date.parse(group.messages[0]!.createdAt) <= Date.parse(run.updatedAt)) key = group.key;
    if (key === groups.at(-1)?.key) key = '';
    placed.set(key, [...placed.get(key) ?? [], run]);
  }
  return placed;
}
const RUN_END_KEYS: Record<HyperBotsRunEndCause, string> = {
  stopped: 'hyperBots.runEnd.stopped', failedSteps: 'hyperBots.runEnd.failedSteps', limit: 'hyperBots.runEnd.limit',
  rewriteCheck: 'hyperBots.runEnd.rewriteCheck', noModelAnswer: 'hyperBots.runEnd.noModelAnswer', other: 'hyperBots.runEnd.other',
};
/**
 * HyperTask's own message for a run that failed or was stopped, in the owner's language: the plain cause, whether files
 * were saved, and what to do next. The run's internal error stays behind Details; an unnamed cause shows it in the line.
 */
type HyperBotRunEndMessage = HyperBotsMessage & { runEnd: NonNullable<HyperBotsMessage['runEnd']> };
const runEndError = (message: HyperBotRunEndMessage, run?: HyperBotsRunSummary) =>
  message.runEnd.cause === 'stopped' || run?.error === hyperEndpointUnavailable ? null : run?.error;
function HyperBotRunEndText({ message, run }: { message: HyperBotRunEndMessage; run?: HyperBotsRunSummary }) {
  const { tr } = useTr();
  const { cause } = message.runEnd, saved = !!message.attachments?.length || !!message.artifacts?.length, error = runEndError(message, run);
  return <p className="hb-run-end" dir="auto">{tr(RUN_END_KEYS[cause])}{cause === 'other' && error ? <> <bdi>{error}</bdi></> : null} {tr(saved ? 'hyperBots.runEnd.saved' : 'hyperBots.runEnd.nothingSaved')} {tr('hyperBots.runEnd.next')}</p>;
}
/** Below the saved files, so "these files" sits right above the file cards. */
function HyperBotRunEndDetails({ message, run }: { message: HyperBotRunEndMessage; run?: HyperBotsRunSummary }) {
  const { tr } = useTr();
  const error = runEndError(message, run);
  return message.runEnd.cause !== 'other' && error ? <details className="hb-run-end__details"><summary>{tr('hyperBots.runEnd.details')}</summary><p dir="auto"><bdi>{error}</bdi></p></details> : null;
}
export function HyperBotTranscript({ snapshot, bot, name, members, deciding, onDecide, onAction, loadEarlier, loadingEarlier, onEdit, editBlocked, editStore }: { snapshot: HyperBotsSnapshot; bot?: HyperBotConfig; name: string; members: HyperBotConfig[]; deciding: string[]; onDecide: (id: string, approved: boolean, delivery?: HyperBotsDelivery) => void; onAction?: HyperBotsApi['act']; loadEarlier?: () => void; loadingEarlier?: boolean;
  /** Replaces a sent owner message and re-runs the bots from it; resolves ok once main accepted it. `seenMessageId` is
   * the newest message shown when the editor opened (or when a save was refused because the chat changed), so main
   * refuses the edit if anything was posted since. */
  onEdit?: (messageId: string, text: string, seenMessageId: string) => Promise<HyperBotsEditOutcome>;
  /** Why an owner message cannot be edited now (a bot is still answering). */
  editBlocked?: string;
  /** Where the open editor and its draft are kept (the user's outbox), so remounting a message never loses the draft. */
  editStore?: Pick<HyperBotsOutbox, 'subscribe' | 'editing' | 'setEditing'> }) {
  const { tr } = useTr();
  // The open editor (the message, the newest message it saves against, the draft and why its last save was refused),
  // kept outside this component; without a store given, the transcript keeps its own.
  const [ownStore] = useState(() => new HyperBotsOutbox());
  const store = editStore ?? ownStore, roomId = snapshot.roomId;
  const editing = useSyncExternalStore(store.subscribe, () => store.editing(roomId), () => store.editing(roomId));
  const updateEditing = (change: (current: HyperBotsEditSession | undefined) => HyperBotsEditSession | undefined) => store.setEditing(roomId, change(store.editing(roomId)));
  /** Changes the session only while it is still the one for this message. */
  const updateEditingOf = (messageId: string, change: (current: HyperBotsEditSession) => HyperBotsEditSession | undefined) =>
    updateEditing(current => current?.messageId === messageId ? change(current) : current);
  const end = useRef<HTMLDivElement>(null), scroll = useRef<HTMLDivElement>(null), nearBottom = useRef(true);
  const column = useRef<HTMLDivElement>(null);
  const pending = snapshot.approvals.filter(row => row.status === 'pending');
  const anchor = useRef<{ id: string; top: number } | null>(null);
  const earlier = () => {
    const element = scroll.current?.querySelector<HTMLElement>('article');
    if (element?.dataset.messageId) anchor.current = { id: element.dataset.messageId, top: element.getBoundingClientRect().top };
    loadEarlier?.();
  };
  useLayoutEffect(() => {
    if (!loadingEarlier && anchor.current) {
      const { id, top } = anchor.current;
      const element = scroll.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`);
      if (scroll.current && element) scroll.current.scrollTop += element.getBoundingClientRect().top - top;
      anchor.current = null;
    }
  }, [loadingEarlier, snapshot.messages]);
  const last = snapshot.messages.at(-1)?.id, waiting = [...pending.map(row => row.id), ...snapshot.runs.flatMap(run => run.templatePicker?.id ?? [])].join();
  const hasActiveRun = snapshot.runs.some(run => run.status === 'queued' || run.status === 'running' || run.status === 'waiting_approval');
  const activeRunRef = useRef(hasActiveRun);
  activeRunRef.current = hasActiveRun;
  useEffect(() => { nearBottom.current = true; end.current?.scrollIntoView?.({ block: 'end' }); }, [snapshot.roomId]);
  useEffect(() => { if (nearBottom.current) end.current?.scrollIntoView?.({ block: 'end' }); }, [last, waiting]);
  useEffect(() => {
    if (!column.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (activeRunRef.current && nearBottom.current) end.current?.scrollIntoView({ block: 'end' });
    });
    observer.observe(column.current);
    return () => observer.disconnect();
  }, []);
  const botName = (id: string) => snapshot.settings.bots.find(row => row.id === id)?.name ?? id;
  const locale = useI18nStore(state => state.locale);
  const timeFormat = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' });
  // A run HyperTask answered for (runEnd) says why it ended in that message, so it gets no separate failure notice.
  const answeredEnds = new Set(snapshot.messages.flatMap(message => message.runEnd && message.runId ? [message.runId] : []));
  const groups = hyperBotMessageGroups(snapshot.messages, locale), failures = hyperBotFailuresByGroup(groups, snapshot.runs.filter(run => !answeredEnds.has(run.id)));
  const visible = new Set(snapshot.messages.map(message => message.id));
  const runIds = new Set(snapshot.runs.map(run => run.id));
  // File names in replies open in the preview panel when they name a file the bot or a project of this chat has.
  const replyFiles = useHyperBotReplyFileIndex(typeof window === 'undefined' ? undefined : window.hypertask?.hyperBots, snapshot, !!useHyperBotPreview());

  // Anchor each run right after its triggering message. When a long chat has not loaded that message, the run goes just
  // before its first loaded reply, so an old run never shows under the newest message; undefined = neither is loaded.
  const firstReply = new Map<string, string>();
  for (const message of snapshot.messages) if (message.runId && !firstReply.has(message.runId)) firstReply.set(message.runId, message.id);
  const runsByAnchor = new Map<string | undefined, HyperBotsRunSummary[]>(), runsBeforeReply = new Map<string, HyperBotsRunSummary[]>();
  const place = <K,>(map: Map<K, HyperBotsRunSummary[]>, key: K, run: HyperBotsRunSummary) => { const list = map.get(key); if (list) list.push(run); else map.set(key, [run]); };
  for (const run of snapshot.runs) {
    const reply = firstReply.get(run.id);
    if (visible.has(run.triggerMessageId)) place(runsByAnchor, run.triggerMessageId, run);
    else if (reply) place(runsBeforeReply, reply, run);
    else place(runsByAnchor, undefined, run);
  }

  // Group approvals by owning run; orphan approvals (without a matching run in snapshot.runs) fall back to message anchoring.
  const approvalsByRun = new Map<string, typeof snapshot.approvals>();
  const orphanApprovalsByMessage = new Map<string | undefined, typeof snapshot.approvals>();
  for (const approval of snapshot.approvals) {
    if (runIds.has(approval.runId)) {
      const list = approvalsByRun.get(approval.runId);
      if (list) list.push(approval); else approvalsByRun.set(approval.runId, [approval]);
    } else {
      const key = approval.turnId && visible.has(approval.turnId) ? approval.turnId : undefined;
      const list = orphanApprovalsByMessage.get(key);
      if (list) list.push(approval); else orphanApprovalsByMessage.set(key, [approval]);
    }
  }

  const reviewPending = (approvalId: string) => {
    const card = scroll.current?.querySelector<HTMLElement>(`#hyper-bot-request-${CSS.escape(approvalId)}`);
    card?.focus({ preventScroll: true });
    card?.scrollIntoView({ block: 'center' });
  };

  const runActivity = (runs: HyperBotsRunSummary[] | undefined) => runs?.map(run => {
    const runApprovals = approvalsByRun.get(run.id) ?? [];
    const hasPending = runApprovals.some(row => row.status === 'pending');
    const asking = !hasPending && snapshot.messages.some(row => row.runId === run.id && row.secretRequest?.status === 'pending');
    return <HyperBotTurnActivity
      key={'turn:' + run.id}
      run={run}
      botName={botName(run.botId)}
      showBotName={!bot}
      approvals={runApprovals}
      settings={snapshot.settings}
      deciding={deciding}
      onDecide={onDecide}
      askingSecret={asking}
      onReviewPending={reviewPending}
    />;
  });
  const turnActivityAt = (id?: string) => {
    const anchoredRuns = runsByAnchor.get(id);
    const orphans = orphanApprovalsByMessage.get(id);
    if (!anchoredRuns?.length && !orphans?.length) return null;
    return <>
      {runActivity(anchoredRuns)}
      {orphans && <HyperBotTurnTools approvals={orphans} settings={snapshot.settings} deciding={deciding} onDecide={onDecide} />}
    </>;
  };

  // Only the latest failures announce themselves; earlier ones are history.
  const failure = (run: HyperBotsRunSummary, latest: boolean) => run.stopReason === 'owner' || /^Stopped by the owner\.?$/.test(run.error ?? '')
    ? <p key={run.id} role="status" className="notice hb-run-stopped"><bdi>{botName(run.botId)}</bdi> · {tr('hyperBots.chat.stopped')}</p>
    : <p key={run.id} role={latest ? 'alert' : undefined} className="notice is-error"><bdi>{botName(run.botId)}</bdi> {tr('hyperBots.chat.runFailed')}{run.error ? <>: <bdi>{run.error === hyperEndpointUnavailable ? tr('hyperSettings.models.chooseEndpoint') : run.error}</bdi></> : '.'}</p>;
  return <HyperBotReplyFilesContext.Provider value={replyFiles}><div className="transcript-wrap"><div className="transcript" ref={scroll} role="log" aria-label={tr('hyperBots.chat.conversation', { namedArgs: { name } })} onScroll={() => { const element = scroll.current; if (element) nearBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 100; }}><div className="transcript__col" ref={column}>
    {snapshot.hasEarlier && <button className="hb-history-link" type="button" onClick={earlier} disabled={loadingEarlier}>{loadingEarlier ? tr('hyperBots.common.loading') : tr('hyperBots.message.loadEarlier')}</button>}
    {!snapshot.messages.length && <div className="empty-chat">{bot ? <HyperBotAvatarFor bot={bot} size={64} /> : <HyperBotMembersAvatar bots={members} size={64} />}<h2 className="empty-chat__title" dir="auto">{name}</h2><p className="empty-chat__sub" dir="auto">{bot ? hyperBotDescription(bot) : tr('hyperBots.chat.sharedConversation', { namedArgs: { members: members.map(member => member.name).join(', ') } })}</p></div>}
    {groups.map(group => { const first = group.messages[0]!, user = first.author.kind === 'user', sender = first.author.kind === 'bot' ? snapshot.settings.bots.find(row => row.id === author(first)) : undefined;
      return <div className="transcript-group" key={group.key}>{group.divider && <div className="divider"><bdi dir="ltr">{group.date}</bdi></div>}<div className={cn('group', user ? 'is-right' : 'is-left')}>
        {!bot && !user && sender && <div className="sender-label"><HyperBotAvatarFor bot={sender} size={16} /><bdi>{sender.name}</bdi></div>}
        {group.messages.map((message, index) => { const edit = hyperBotsEditable(message) ? onEdit : undefined;
          if (edit && editing?.messageId === message.id) { const seen = editing.seen; return <Fragment key={message.id}>{runActivity(runsBeforeReply.get(message.id))}<article data-message-id={message.id} className="bubble-wrap is-right is-editing" aria-label={tr('hyperBots.message.editYour')}>
            <HyperBotMessageEditor initial={message.text} draft={editing.draft} onDraft={draft => updateEditingOf(message.id, current => ({ ...current, draft }))}
              blocked={editBlocked} notice={editing.notice} onCancel={() => updateEditingOf(message.id, () => undefined)} onSave={async text => {
              const outcome = await edit(message.id, text, seen);
              if (outcome.ok) { updateEditingOf(message.id, () => undefined); return true; }
              // The chat changed: the draft stays, the reason shows, and the newest message now shown becomes the one
              // the next Save is checked against. Nothing is retried on its own.
              const next = outcome.seenMessageId;
              if (next) updateEditingOf(message.id, current => ({ ...current, seen: next, notice: outcome.message }));
              return false;
            }} />
          </article>{turnActivityAt(message.id)}</Fragment>; }
          const direction = textDirection(message.text);
          const modelId = !user && message.model && !message.interaction ? hyperDecode(message.model).id : '';
          return <Fragment key={message.id}>{runActivity(runsBeforeReply.get(message.id))}<article data-message-id={message.id} className={cn('bubble-wrap', user ? 'is-right' : 'is-left', !user && message.openui && 'has-openui')} aria-label={user ? tr('hyperBots.message.you') : botName(message.author.kind === 'bot' ? message.author.botId : '')} tabIndex={0}>
          <div className={cn('bubble', user ? 'is-user' : 'is-agent', group.messages.length > 1 && (index === 0 ? 'is-first' : index === group.messages.length - 1 ? 'is-last' : 'is-mid'))}>
            {message.secretRequest && message.runId && message.author.kind === 'bot' && <HyperBotSecretRequestCard
              request={message.secretRequest} requestId={message.id} runId={message.runId} botId={message.author.botId} />}
            {!user && message.runEnd ? <HyperBotRunEndText message={{ ...message, runEnd: message.runEnd }} run={snapshot.runs.find(run => run.id === message.runId)} />
              // A handed-over Word file with faults: HyperTask's own words, in the owner's language, instead of the model's.
              : !user && hyperBotHasFileFaults(message.fileChecks) ? <HyperBotFileChecks checks={message.fileChecks!} />
              : !!message.text && (user ? <p className="bubble__plain" dir={direction ?? 'auto'}><HyperDirectionalLines text={message.text} render={message.interaction ? undefined : line => <HyperBotRichText text={line} bots={snapshot.settings.bots} />} /></p> : <HyperBotReplyMarkdown content={message.text} botId={message.author.kind === 'bot' ? message.author.botId : undefined} attachments={message.attachments} artifacts={message.artifacts} />)}
            {(!!message.attachments?.length || !!message.artifacts?.length) && <HyperBotMessageFiles message={message} bots={snapshot.settings.bots} />}
            {/* Under the files: what was checked, and for a run that ended early (its own text above) what is wrong too. */}
            {!user && !!message.fileChecks?.length && (!!message.runEnd || !hyperBotHasFileFaults(message.fileChecks)) && <HyperBotFileChecks checks={message.fileChecks} />}
            {!user && message.botDraft && hyperBotHasFileFaults(message.fileChecks) && <details className="hb-run-end__details"><summary>{tr('hyperBots.fileCheck.draft')}</summary><HyperBotReplyMarkdown content={message.botDraft} botId={message.author.kind === 'bot' ? message.author.botId : undefined} attachments={message.attachments} artifacts={message.artifacts} /></details>}
            {!user && message.runEnd && <HyperBotRunEndDetails message={{ ...message, runEnd: message.runEnd }} run={snapshot.runs.find(run => run.id === message.runId)} />}
            {user && <div className="hb-request-footer">
              <time dateTime={message.createdAt} className="bubble__time"><bdi dir="ltr">{clock(message.createdAt, timeFormat)}</bdi></time>
              {!!message.text && <HyperBotMessageActions message={message} direction={direction === 'rtl' ? direction : undefined} editBlocked={editing ? tr('hyperBots.message.otherEdit') : editBlocked} onEdit={edit ? () => updateEditing(current => current ?? { messageId: message.id, seen: snapshot.messages.at(-1)?.id ?? message.id, draft: message.text }) : undefined} />}
            </div>}
          </div>
          {!user && <div className="hb-turn-footer">
            {!!message.text && <HyperBotMessageActions message={message} direction={direction === 'rtl' ? direction : undefined} />}
            <time dateTime={message.createdAt} className="hb-turn-footer__time"><bdi dir="ltr">{clock(message.createdAt, timeFormat)}</bdi></time>
            {modelId && <span className="hb-turn-footer__model" title={modelId}><bdi dir="ltr">{hyperModelName(modelId)}</bdi></span>}
          </div>}
          {!user && message.openui && <HyperBotOpenUi roomId={message.roomId} messageId={message.id} code={message.openui} onAction={onAction} />}
        </article>
        {!user && message.templateOffers?.map(offer => <HyperBotTemplateSaveCard key={offer.id} messageId={message.id} offer={offer}
          status={offer.saveRunId ? snapshot.approvals.find(row => row.runId === offer.saveRunId)?.status : undefined} />)}
        {turnActivityAt(message.id)}</Fragment>; })}
      </div>{failures.get(group.key)?.map(run => failure(run, false))}</div>;
    })}
    {failures.get('')?.map(run => failure(run, true))}
    {onEdit && editing && !visible.has(editing.messageId) && <div className="notice hb-edit-orphan" role="alert" aria-label={tr('hyperBots.message.unsaved')}>
      <p>{tr('hyperBots.message.unsavedExplanation')}</p>
      <textarea readOnly dir="auto" className="hb-msg-editor__input" aria-label={tr('hyperBots.message.yourUnsaved')} value={editing.draft} rows={3} />
      <div className="hb-msg-editor__actions">
        <Button variant="ghost" size="sm" onClick={() => updateEditingOf(editing.messageId, () => undefined)}>{tr('hyperBots.message.discard')}</Button>
        <Button size="sm" onClick={() => void hyperBotWriteClipboard(editing.draft)}>{tr('hyperBots.message.copyDraft')}</Button>
      </div>
    </div>}
    {turnActivityAt()}<div ref={end} />
  </div></div></div></HyperBotReplyFilesContext.Provider>;
}
