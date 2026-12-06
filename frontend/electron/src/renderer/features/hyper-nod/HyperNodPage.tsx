import { useTr } from '@/i18n';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ArrowUp, Bot, LoaderCircle, RefreshCw, Square } from 'lucide-react';
import { HYPER_NOD_TEXT_LIMIT, type HyperNodMessage } from '@shared/HyperNod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { HyperComposerDictationControls, HyperComposerDictationPreview, useHyperComposerDictation } from '@/features/hyper-voice/chat/HyperComposerDictation';
import { localToolPlugin } from '@/features/tabs/plugin';
import { tabsActions } from '@/features/tabs/tabs-store';
import { HyperTranscript } from '../hyper-openbot/transcript';
import { HyperNodController, hyperNodApprovalLabels, hyperNodDraftAfterSend, type HyperNodViewState } from './HyperNodController';
import { hyperNodFailure, hyperNodPending, hyperNodTranscript, hyperNodWork } from './HyperNodStore';
// The unsent draft survives leaving and reopening the Nod tab.
let savedDraft = '';
const openLink = (url: string) => void window.hypertask.shell.openExternal(url);
export interface HyperNodActions {
  retry(): void;
  reload(): void;
  loadOlder(): void;
  send(text: string): Promise<boolean>;
  stop(): void;
  answerChoices(message: HyperNodMessage, choiceIds: readonly string[]): Promise<boolean>;
  answerWritten(message: HyperNodMessage, text: string): Promise<boolean>;
  answerApproval(message: HyperNodMessage, approved: boolean): Promise<boolean>;
}
export function HyperNodPage() {
  const [controller] = useState(() => new HyperNodController(window.hypertask.hyperNod));
  useEffect(() => { void controller.start(); return () => controller.dispose(); }, [controller]);
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  return <HyperNodView state={state} actions={{
    retry: () => void controller.retry(), reload: () => void controller.reload(), loadOlder: () => void controller.loadOlder(), send: text => controller.send(text), stop: () => void controller.stop(),
    answerChoices: (message, ids) => controller.answerChoices(message, ids), answerWritten: (message, text) => controller.answerWritten(message, text), answerApproval: (message, approved) => controller.answerApproval(message, approved),
  }} />;
}
export function HyperNodView({ state, actions }: { state: HyperNodViewState; actions: HyperNodActions }) {
  const { tr } = useTr();
  const snapshot = state.snapshot;
  const hasOlder = state.olderHasMore ?? snapshot?.hasEarlierMessages ?? false;
  const work = snapshot ? hyperNodWork(snapshot) : 'idle';
  const pending = snapshot ? hyperNodPending(snapshot, state.older, state.retired) : [];
  const step = state.activity.find(item => item.step || item.title);
  const connection = state.phase !== 'ready' ? null : state.connection === 'live' ? tr('hyperNod.page.live') : state.connection === 'connecting' ? tr('hyperNod.page.connecting') : tr('hyperNod.page.reconnecting');
  return <div className="flex h-full min-h-0 flex-col">
    <header className="flex items-center gap-2 border-b border-border px-4 py-2 text-sm">
      <Bot aria-hidden="true" className="size-4 text-muted-foreground" />
      <h1 className="font-medium">{tr('hyperNod.page.nodAssistant')}</h1>
      {state.status?.model && <span className="truncate text-muted-foreground">{state.status.model}</span>}
      {connection && <span role="status" title={state.connectionError} className={cn('ms-auto shrink-0 text-xs', state.connection === 'live' ? 'text-muted-foreground' : 'text-warning')}>{connection}</span>}
    </header>
    {state.phase !== 'ready' ? <HyperNodUnavailable state={state} onRetry={actions.retry} /> : <>
      <HyperTranscript
        messages={snapshot ? hyperNodTranscript(snapshot, state.older, state.streams) : []}
        restoring={!snapshot && !state.syncError}
        busy={work === 'running'}
        working={<><LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />{step?.step || step?.title || tr('hyperNod.page.working')}</>}
        stopped={snapshot ? hyperNodFailure(snapshot) : undefined}
        onOpenLink={openLink}
        intro={hasOlder && <Button variant="ghost" size="sm" className="self-center" disabled={state.loadingOlder} onClick={actions.loadOlder}>{state.loadingOlder ? tr('hyperNod.page.loadingEarlier') : tr('hyperNod.page.loadEarlier')}</Button>}
      />
      <div className="mx-auto w-full max-w-[var(--chat-content-max-width,46rem)] space-y-3 px-4 pb-4">
        {state.error && <p role="alert" className="text-sm text-destructive">{state.error}</p>}
        {state.syncError && <div role="alert" className="flex items-center gap-2 text-sm text-destructive"><p className="min-w-0 flex-1">{tr('hyperNod.page.theConversationCouldNotBeReloaded')}<bdi>{state.syncError}</bdi>{tr('hyperNod.page.retryingAutomatically')}</p><Button variant="outline" size="sm" onClick={actions.reload}><RefreshCw />{tr('hyperNod.page.reload')}</Button></div>}
        {pending.map(message => <HyperNodRequest key={message.id} message={message} disabled={state.sending} actions={actions} />)}
        {work === 'waiting' && !pending.length && <p role="status" className="text-sm text-muted-foreground">{tr('hyperNod.page.nodIsWaitingForYourReply')}</p>}
        <HyperNodComposer disabled={!snapshot} sending={state.sending} running={work !== 'idle'} stopping={state.stopping} onSend={actions.send} onStop={actions.stop} />
      </div>
    </>}
  </div>;
}
function HyperNodUnavailable({ state, onRetry }: { state: HyperNodViewState; onRetry: () => void }) {
  const { tr } = useTr();
  const status = state.status;
  return <div className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
    {state.phase === 'checking' ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />{tr('hyperNod.page.connectingToNod')}</p> : <>
      <p role="alert" className="text-sm">{tr(`hyperNod.problems.${status?.problem ?? 'operation_failed'}`)}</p>
      {status?.detail && <p className="text-xs break-words text-muted-foreground">{status.detail}</p>}
      {state.retrying && <p role="status" className="text-xs text-muted-foreground">{tr('hyperNod.page.retryingAutomatically2')}</p>}
      <Button variant="outline" size="sm" onClick={onRetry}><RefreshCw />{tr('hyperNod.page.retryNow')}</Button>
    </>}
  </div>;
}
function HyperNodRequest({ message, disabled, actions }: { message: HyperNodMessage; disabled: boolean; actions: HyperNodActions }) {
  const { tr } = useTr();
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [written, setWritten] = useState('');
  const frame = (label: string, body: ReactNode) => <section aria-label={label} className="space-y-3 rounded-lg border border-border bg-card p-3 text-sm">{body}</section>;
  if (message.approval) {
    const approval = message.approval;
    const labels = hyperNodApprovalLabels(approval.title);
    return frame(tr('hyperNod.page.needsApproval'), <>
      <p className="font-medium">{approval.app ? `${approval.app}: ${approval.title}` : approval.title}</p>
      {!!approval.fields.length && <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">{approval.fields.map((field, index) => <div key={index} className="contents"><dt className="text-muted-foreground">{field.label}</dt><dd dir="auto" className="min-w-0 break-words whitespace-pre-wrap">{field.value}</dd></div>)}</dl>}
      {approval.body && <div dir="auto" className="max-h-60 overflow-y-auto rounded-md bg-muted p-2 whitespace-pre-wrap break-words">{approval.body}</div>}
      {approval.bodyCut && <p className="text-xs text-muted-foreground">{tr('hyperNod.page.onlyTheStartIsShownThe')}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" disabled={disabled} onClick={() => void actions.answerApproval(message, false)}>{labels.decline}</Button>
        <Button variant={/^(delete|remove|trash)\b/i.test(labels.approve) ? 'destructive' : 'default'} size="sm" disabled={disabled} onClick={() => void actions.answerApproval(message, true)}>{labels.approve}</Button>
      </div>
    </>);
  }
  const choices = message.choices!;
  const sendWritten = () => { const text = written; if (text.trim()) void actions.answerWritten(message, text).then(sent => { if (sent) setWritten(current => current === text ? '' : current); }); };
  return frame(tr('hyperNod.page.asking'), <>
    <p className="text-muted-foreground">{choices.multiple ? tr('hyperNod.page.chooseAnyThatApplyOrAnswer') : tr('hyperNod.page.chooseOneOrAnswerInYour')}</p>
    <div className="flex flex-wrap gap-2">
      {choices.options.map(option => <Button key={option.id} variant={selected.includes(option.id) ? 'secondary' : 'outline'} size="sm" disabled={disabled} aria-pressed={choices.multiple ? selected.includes(option.id) : undefined} title={option.description}
        onClick={() => choices.multiple ? setSelected(current => current.includes(option.id) ? current.filter(id => id !== option.id) : [...current, option.id]) : void actions.answerChoices(message, [option.id])}><bdi>{option.label}</bdi></Button>)}
    </div>
    {choices.multiple && <div className="flex justify-end"><Button size="sm" disabled={disabled || !selected.length} onClick={() => void actions.answerChoices(message, selected).then(sent => { if (sent) setSelected([]); })}>{tr('hyperNod.page.sendChoices')}</Button></div>}
    <form className="flex gap-2" onSubmit={event => { event.preventDefault(); if (!disabled) sendWritten(); }}>
      <Input aria-label={tr('hyperNod.page.yourOwnAnswer')} placeholder={tr('hyperNod.page.yourOwnAnswer')} dir="auto" value={written} maxLength={HYPER_NOD_TEXT_LIMIT} onChange={event => setWritten(event.target.value)} />
      <Button type="submit" variant="outline" size="sm" disabled={disabled || !written.trim()}>{tr('hyperNod.page.answer')}</Button>
    </form>
  </>);
}
function HyperNodComposer({ disabled, sending, running, stopping, onSend, onStop }: { disabled: boolean; sending: boolean; running: boolean; stopping: boolean; onSend: (text: string) => Promise<boolean>; onStop: () => void }) {
  const { tr } = useTr();
  const [text, setText] = useState(savedDraft);
  const latest = useRef(text);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const update = (value: string) => { savedDraft = value; latest.current = value; setText(value); };
  const send = async (sent: string) => { if (await onSend(sent)) update(hyperNodDraftAfterSend(latest.current, sent)); };
  // Dictation (t3code's voice input): the draft outlives this composer, so a recording keeps going when the tab closes.
  const dictation = useHyperComposerDictation({
    ownerKey: 'nod', label: tr('hyperNod.page.nodAssistant'), text, textareaRef, formRef, disabled, onTextChange: update,
    onSubmit: value => { if (value.trim() && !disabled && !sending) void send(value); },
    persistentDraft: { readStoredText: () => savedDraft, commitStoredText: value => { savedDraft = value; }, open: () => tabsActions.openPlugin(localToolPlugin('nod')) },
  });
  const dictating = dictation.speech.blocksSubmission;
  const blocked = disabled || sending || dictation.speech.preparing || (!text.trim() && !dictating);
  const submit = () => { if (!blocked) dictation.submit(text); };
  return <form ref={formRef} className="rounded-xl border border-border bg-background p-2" onSubmit={event => { event.preventDefault(); submit(); }}>
    <Textarea ref={textareaRef} data-testid="composer-editor" aria-label={tr('hyperNod.page.messageNod')} placeholder={tr('hyperNod.page.askNod')} dir="auto" value={text} maxLength={HYPER_NOD_TEXT_LIMIT} disabled={disabled || dictation.speech.freezesEditor} rows={2}
      className="max-h-48 min-h-12 resize-none border-0 bg-transparent shadow-none focus-visible:ring-0"
      onChange={event => update(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); submit(); } }} />
    <HyperComposerDictationPreview dictation={dictation} />
    <div className="flex min-w-0 items-center justify-end gap-2">
      {running && <Button type="button" variant="outline" size="icon-sm" aria-label={tr('hyperNod.page.stopNodSWork')} title={tr('hyperNod.page.stopsEveryTaskNodIsRunning')} disabled={stopping} onClick={onStop}><Square /></Button>}
      <HyperComposerDictationControls dictation={dictation} disabled={disabled} />
      <Button type="submit" size="icon-sm" aria-label={tr('hyperNod.page.send')} disabled={blocked}>{sending ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <ArrowUp />}</Button>
    </div>
  </form>;
}
