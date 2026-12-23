import { useTr } from '@/i18n';
import type { HyperBotUpload } from '@shared/HyperBotFiles';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { LoaderCircle, RefreshCw } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useHyperChromePanel } from '../home/HyperChromePanel';
import type { HyperBotsApi, HyperBotsDelivery, HyperBotsSettings } from '@shared/HyperBots';
import { Button } from '@/components/ui/button';
import { HyperBotsController, hyperBotsOutbox, type HyperBotsEditOutcome, type HyperBotsOutbox, type HyperBotsViewState } from './HyperBotsController';
import { HyperBotSidebar } from './HyperBotSidebar';
import { HyperBotChat } from './HyperBotChat';
import { HyperBotDetails } from './HyperBotDetails';
import { HyperBotCreateDialog } from './HyperBotCreateDialog';
import { HyperBotGroupDialog } from './HyperBotGroupDialog';
import { HyperBotVaultDialog } from './HyperBotVaultDialog';
import { HyperBotSettingsDialog } from './HyperBotSettingsDialog';
import { hyperBotStoredRoom, hyperBotRememberRoom } from './HyperBotSettings';
import './HyperBot.css';
export interface HyperBotActions {
  reload(): void;
  /** Starts a new conversation: the bots save what matters to memory, then the room's history is cleared. */
  newConversation?(force?: boolean): Promise<boolean>;
  loadEarlier?(): void;
  select(roomId: string): void;
  send(text: string, model: string | null, uploads?: HyperBotUpload[]): Promise<boolean>;
  /** Replaces a sent owner message and re-runs the bots from it; `seenMessageId` is the newest message shown when the editor opened. */
  edit?(messageId: string, text: string, seenMessageId: string): Promise<HyperBotsEditOutcome>;
  act?: HyperBotsApi['act'];
  decide(approvalId: string, approved: boolean, delivery?: HyperBotsDelivery): void;
  saveSettings(settings: HyperBotsSettings): Promise<boolean>;
}
let sessionDetailsOpen: boolean | undefined;
export function HyperBotScreen({ userId }: { userId: string }) {
  const [controller] = useState(() => new HyperBotsController(window.hypertask.hyperBots, hyperBotsOutbox(userId)));
  const [restoring, setRestoring] = useState(true);
  useEffect(() => {
    let alive = true;
    setRestoring(true);
    const open = async () => {
      const preferred = hyperBotStoredRoom(userId);
      await controller.start(preferred);
      if (alive && preferred && !controller.getState().snapshot) await controller.start();
    };
    void open().finally(() => { if (alive) setRestoring(false); }); return () => { alive = false; controller.dispose(); };
  }, [controller, userId]);
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  useEffect(() => { if (!restoring && state.snapshot && state.phase === 'ready') hyperBotRememberRoom(userId, state.snapshot.roomId); }, [userId, state.snapshot?.roomId, state.phase, restoring]);
  useEffect(() => {
    const onSelectRoom = (event: Event) => {
      const roomId = (event as CustomEvent<{ roomId?: unknown }>).detail?.roomId;
      if (typeof roomId !== 'string' || !roomId) return;
      hyperBotRememberRoom(userId, roomId);
      const rooms = controller.getState().snapshot?.settings.rooms;
      if (rooms?.some(room => room.id === roomId)) void controller.select(roomId);
      else void controller.start(roomId);
    };
    window.addEventListener('hyper-bots:select-room', onSelectRoom);
    return () => window.removeEventListener('hyper-bots:select-room', onSelectRoom);
  }, [controller, userId]);
  return <HyperBotsView userId={userId} state={state} outbox={controller.outbox} actions={{ reload: () => void controller.reload(), newConversation: force => controller.newConversation(force), loadEarlier: () => void controller.loadEarlier(), select: id => void controller.select(id), send: (text, model, uploads) => controller.send(text, model, uploads), edit: (messageId, text, seenMessageId) => controller.edit(messageId, text, seenMessageId), act: controller.act, decide: (id, approved, delivery) => void controller.decide(id, approved, delivery), saveSettings: settings => controller.saveSettings(settings) }} />;
}
export function HyperBotsView({ state, outbox, actions, userId }: { state: HyperBotsViewState; outbox: HyperBotsOutbox; actions: HyperBotActions; userId?: string }) {
  const { tr } = useTr();
  const root = useRef<HTMLDivElement>(null);
  const [detailsOpen, setDetailsOpen] = useState(() => sessionDetailsOpen ?? (typeof window === 'undefined' || window.innerWidth >= 1100));
  const chromePanel = useHyperChromePanel(330, !!state.snapshot);
  const [modal, setModal] = useState<'create' | 'group' | 'settings' | 'personalization' | 'files' | 'vault' | null>(null);
  useEffect(() => {
    if (!root.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => { if (sessionDetailsOpen === undefined) setDetailsOpen((entries[0]?.contentRect.width ?? 0) >= 1100); });
    observer.observe(root.current); return () => observer.disconnect();
  }, []);
  const toggleDetails = (open: boolean) => { sessionDetailsOpen = open; setDetailsOpen(open); };
  const snapshot = state.snapshot;
  if (!snapshot) return <div data-hyper-bot className="hyper-bot-screen" ref={root}><div className="screen-status"><h1>Hyper-Bot</h1>{state.syncError ? <p role="alert">{tr('hyperBots.screen.openError', { namedArgs: { error: state.syncError } })}</p> : <p role="status"><LoaderCircle size={16} className="animate-spin" />{tr('hyperBots.screen.opening')}</p>}<Button variant="ghost" size="sm" disabled={state.phase === 'opening'} onClick={actions.reload}><RefreshCw className={state.phase === 'opening' ? 'animate-spin' : undefined} />{tr('hyperBots.common.refresh')}</Button></div></div>;
  const settings = snapshot.settings, room = settings.rooms.find(row => row.id === snapshot.roomId);
  const members = settings.bots.filter(bot => room?.botIds.includes(bot.id));
  const bot = room?.kind === 'direct' ? members[0] : undefined, name = bot?.name ?? room?.name ?? 'Hyper-Bot';
  const readyState = { ...state, snapshot };
  const sidebar = <HyperBotSidebar settings={settings} roomId={snapshot.roomId} summaries={state.summaries} connections={snapshot.connections} busy={state.saving} onSelect={id => { setModal(null); actions.select(id); }} onCreate={() => setModal('create')} onGroup={() => setModal('group')} onVault={() => setModal('vault')} />;
  return <div data-hyper-bot data-hyper-drop-zone className="hyper-bot-screen app" ref={root}>
    {chromePanel ? createPortal(<div data-hyper-bot className="hb-chrome-panel">{sidebar}</div>, chromePanel) : sidebar}
    <HyperBotChat key={snapshot.roomId} state={readyState} outbox={outbox} actions={actions} bot={bot} name={name} members={members} detailsOpen={detailsOpen} onDetails={() => toggleDetails(!detailsOpen)} onSettings={() => setModal('settings')} onGroup={() => setModal('group')} />
    {detailsOpen && <>
      <button type="button" className="details-scrim" aria-label={tr('hyperBots.screen.dismissDetails')} onClick={() => toggleDetails(false)} />
      <HyperBotDetails key={snapshot.roomId} state={readyState} actions={actions} bot={bot} name={name} members={members}
        onClose={() => toggleDetails(false)} onSettings={() => setModal('settings')} onPersonalization={() => setModal('personalization')} onFiles={bot ? () => setModal('files') : undefined} />
    </>}
    {modal === 'vault' && <HyperBotVaultDialog onClose={() => setModal(null)} />}
    {modal === 'create' && <HyperBotCreateDialog settings={settings} connections={snapshot.connections} models={state.models} onSave={actions.saveSettings} onSelect={actions.select} onClose={() => setModal(null)} onGroup={() => setModal('group')} error={state.settingsError} />}
    {modal === 'group' && <HyperBotGroupDialog settings={settings} usedRoomIds={snapshot.usedRoomIds} onSave={actions.saveSettings} onSelect={actions.select} onClose={() => setModal(null)} error={state.settingsError} />}
    {(modal === 'settings' || modal === 'personalization' || modal === 'files') && room && <HyperBotSettingsDialog
      key={room.id + ':' + modal} settings={settings} bot={bot} room={room} connections={snapshot.connections}
      initialSection={modal} userId={userId} onSave={actions.saveSettings} onClose={() => setModal(null)} error={state.settingsError} />}
  </div>;
}
