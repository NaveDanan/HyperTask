// Ported from bot-hq (web/src/components/ChatView.tsx), Copyright (c) 2026 Nick Vasilescu, MIT License. See features/hyper-bots/NOTICE.md.
import { useTr, tr } from '@/i18n';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { hyperDecode } from '@shared/HyperModels';
import { FileText, PanelRight, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { HyperBotConfig, HyperBotsSnapshot } from '@shared/HyperBots';
import { hyperBotsRoomBusy, type HyperBotsOutbox, type HyperBotsViewState } from './HyperBotsController';
import type { HyperBotActions } from './HyperBotScreen';
import { HyperBotAvatarFor, HyperBotMembersAvatar, hyperBotAvatarOf } from './HyperBotAvatar';
import { HyperBotTranscript } from './HyperBotTranscript';
import { HyperBotsComposerBox } from './HyperBotComposer';
import { HyperBotMenu } from './HyperBotMenu';
import { HyperBotSpinner } from './HyperBotSpinner';
import { botVars } from './HyperBotColors';

export function hyperBotsMentionHint(snapshot: HyperBotsSnapshot) {
  const room = snapshot.settings.rooms.find(row => row.id === snapshot.roomId);
  const ids = (room?.botIds ?? snapshot.settings.bots.map(bot => bot.id)).map(id =>
    tr('hyperBots.chat.mentionHandle', { namedArgs: { handle: '@' + id } }));
  if (!ids.length) return '';
  const list = ids.length === 1 ? ids[0] : ids.slice(0, -1).join(', ') + tr('hyperBots.chat.mentionOr') + ids[ids.length - 1];
  return tr('hyperBots.chat.mentionHint', { namedArgs: { list } });
}
/** Editing a sent message re-runs the bots from it, so it waits until the room is idle. */
export function hyperBotsEditBlocked(state: HyperBotsViewState & { snapshot: HyperBotsSnapshot }): string | undefined {
  if (state.phase !== 'ready') return tr('hyperBots.chat.editOpening');
  if (hyperBotsRoomBusy(state.snapshot)) return tr('hyperBots.chat.editBusy');
  if (state.sending) return tr('hyperBots.chat.editSending');
}
/**
 * The header's new-conversation button. A confirmation explains what happens: the bots first save what matters from the
 * thread to their memory, then the chat history is cleared for good.
 */
function HyperBotNewConversation({ blocked, resetting, onConfirm }: { blocked?: string; resetting: boolean; onConfirm: () => void }) {
  const { tr } = useTr();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const title = useId();
  useEffect(() => {
    if (!open) return;
    ref.current?.querySelector<HTMLElement>('[data-hb-autofocus]')?.focus();
    const down = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', down);
    return () => document.removeEventListener('pointerdown', down);
  }, [open]);
  useEffect(() => { if (blocked || resetting) setOpen(false); }, [blocked, resetting]);
  const close = () => { setOpen(false); ref.current?.querySelector<HTMLElement>('button')?.focus(); };
  return <div ref={ref} className="hb-reset">
    <button type="button" className="icon-btn icon-btn--bordered" aria-label={tr('hyperBots.chat.newConversation')} title={blocked ?? tr('hyperBots.chat.newConversation')}
      aria-haspopup="dialog" aria-expanded={open} disabled={resetting || Boolean(blocked)} onClick={() => setOpen(value => !value)}>
      {resetting ? <HyperBotSpinner size={14} tone="muted" /> : <RefreshCw size={15} />}
    </button>
    {open && <div role="dialog" aria-labelledby={title} className="hb-reset__panel" onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); close(); } }}>
      <p id={title} className="hb-reset__title">{tr('hyperBots.chat.newConversationTitle')}</p>
      <p className="hb-reset__body">{tr('hyperBots.chat.newConversationBody')}</p>
      <div className="hb-reset__actions">
        <Button type="button" size="sm" variant="ghost" onClick={close}>{tr('button.cancel')}</Button>
        <Button type="button" size="sm" data-hb-autofocus onClick={() => { setOpen(false); onConfirm(); }}>{tr('hyperBots.chat.newConversationConfirm')}</Button>
      </div>
    </div>}
  </div>;
}
export function HyperBotChat({ state, outbox, actions, bot, name, members, detailsOpen, onDetails, onSettings, onGroup, preview, hidden }: { state: HyperBotsViewState & { snapshot: HyperBotsSnapshot }; outbox: HyperBotsOutbox; actions: HyperBotActions; bot?: HyperBotConfig; name: string; members: HyperBotConfig[]; detailsOpen: boolean; onDetails: () => void; onSettings: () => void; onGroup: () => void;
  /** The file preview panel's toggle; the panel opens with or without a file. */
  preview?: { open: boolean; onToggle: () => void };
  /** The maximised preview covers the chat: it keeps its place but takes no focus. */
  hidden?: boolean }) {
  const { tr } = useTr();
  const [menu, setMenu] = useState(false), snapshot = state.snapshot;
  const requestedModel = useSyncExternalStore(outbox.subscribe, outbox.getModel, outbox.getModel);
  const usesPrimary = requestedModel ? hyperDecode(requestedModel).endpoint === 'primary'
    : members.some(member => hyperDecode(member.model).endpoint === 'primary');
  return <main className="chat" style={botVars(bot && hyperBotAvatarOf(bot).color)} aria-busy={state.phase === 'opening'} inert={hidden || undefined}>
    <header className="chat__header"><span className="chat__pill-anchor"><button type="button" className="chat__pill" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(value => !value)}>{bot ? <HyperBotAvatarFor bot={bot} size={20} /> : <HyperBotMembersAvatar bots={members} size={20} />}<span className="chat__pill-name" dir="auto">{name}</span></button>
      {menu && <HyperBotMenu center onClose={() => setMenu(false)} items={[{ id: 'details', label: detailsOpen ? tr('hyperBots.chat.hideDetails') : tr('hyperBots.chat.showDetails'), onSelect: onDetails }, { id: 'settings', label: bot ? tr('hyperBots.common.botSettings') : tr('hyperBots.common.groupSettings'), onSelect: onSettings }, { id: 'new-group', label: tr('hyperBots.common.newGroup'), onSelect: onGroup }]} />}
    </span><div className="chat__header-right">{actions.newConversation
      ? <HyperBotNewConversation resetting={Boolean(state.resetting)} onConfirm={() => void actions.newConversation?.()}
        blocked={state.phase !== 'ready' ? tr('hyperBots.chat.editOpening') : hyperBotsRoomBusy(snapshot) ? tr('hyperBots.chat.newConversationBusy') : state.sending ? tr('hyperBots.chat.editSending') : undefined} />
      : <button type="button" className="icon-btn icon-btn--bordered" aria-label={tr('hyperBots.common.refresh')} title={tr('hyperBots.chat.refreshRoom')} disabled={state.phase === 'opening'} onClick={actions.reload}><RefreshCw size={15} className={cn(state.phase === 'opening' && 'animate-spin')} /></button>}{preview && <button type="button" data-hfp-toggle className="icon-btn icon-btn--bordered" aria-label={preview.open ? tr('hyperBots.preview.hide') : tr('hyperBots.preview.show')} title={preview.open ? tr('hyperBots.preview.hideShortcut') : tr('hyperBots.preview.showShortcut')} aria-pressed={preview.open} onClick={preview.onToggle}><FileText size={15} aria-hidden="true" /></button>}<button type="button" className="icon-btn icon-btn--bordered" aria-label={detailsOpen ? tr('hyperBots.chat.hideDetails') : tr('hyperBots.chat.showDetails')} aria-expanded={detailsOpen} onClick={onDetails}><PanelRight size={16} className="chat__details-icon hyper-mirror-icon" /></button></div></header>
    <HyperBotTranscript snapshot={snapshot} bot={bot} name={name} members={members} deciding={state.deciding} onDecide={actions.decide} onAction={actions.act} loadEarlier={actions.loadEarlier} loadingEarlier={state.loadingEarlier} onEdit={actions.edit} editBlocked={hyperBotsEditBlocked(state)} editStore={outbox} />
    <div className="chat__notices">{usesPrimary && !snapshot.connections.model.ready && !snapshot.connections.model.checking && snapshot.connections.model.problem !== state.error && <p className="notice is-warn">{snapshot.connections.model.problem || tr('hyperBots.chat.setUpEndpoint')}</p>}{state.error && <p role="alert" className="notice is-error">{state.error}</p>}{state.notice && <p role="status" className="notice is-warn">{state.notice}</p>}{state.resetting && <p role="status" className="notice">{tr('hyperBots.chat.newConversationSaving')}</p>}{state.info && !state.resetting && <p role="status" className={state.resetKept ? 'notice is-warn hb-reset-kept' : 'notice'}>{state.info}{state.resetKept && actions.newConversation && <Button type="button" size="sm" variant="outline" className="hb-reset-kept__action" onClick={() => void actions.newConversation?.(true)}>{tr('hyperBots.chat.newConversationClearAnyway')}</Button>}</p>}{state.syncError && <p role="alert" className="notice is-error">{tr('hyperBots.chat.reloadError', { namedArgs: { error: state.syncError } })}</p>}</div>
    <HyperBotsComposerBox key={snapshot.roomId} outbox={outbox} roomId={snapshot.roomId} bots={members} fallback={bot ? bot.model || snapshot.connections.model.defaultModel : undefined} models={state.models} sending={state.sending || state.phase === 'opening' || Boolean(state.resetting)} name={name} hint={bot ? tr('hyperBots.chat.sendHint') : hyperBotsMentionHint(snapshot)} onSend={actions.send}
      onStop={typeof window !== 'undefined' && window.hypertask?.hyperBots?.stopRun && snapshot.runs.some(run => ['queued', 'running', 'waiting_approval'].includes(run.status))
        ? () => { for (const run of snapshot.runs.filter(run => ['queued', 'running', 'waiting_approval'].includes(run.status))) void window.hypertask.hyperBots.stopRun!({ runId: run.id }); } : undefined}
      onGroup={onGroup} onSettings={onSettings} group={!bot} permissionBotId={bot?.id} permissionsDisabled={state.saving} />
  </main>;
}
