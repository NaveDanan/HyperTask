import { useHyperDirection, useTr } from '@/i18n';
import type { HyperBotUpload } from '@shared/HyperBotFiles';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { LoaderCircle, RefreshCw } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useHyperChromePanel } from '../home/HyperChromePanel';
import type { HyperBotsApi, HyperBotsDelivery, HyperBotsEvent, HyperBotsSettings } from '@shared/HyperBots';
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
import { HyperBotPreviewContext, type HyperBotOpenPreview } from './HyperBotPreview';
import { hyperBotScopedPreviewApi, useHyperBotPreviewFiles } from './HyperBotPreviewFiles';
import { HYPER_FILE_PREVIEW_SHEET_WIDTH, HyperFilePreviewPanel } from '../hyper-file-preview/HyperFilePreviewPanel';
import { HYPER_FILE_PREVIEW_EMPTY, hyperFilePreviewActions as preview, useHyperFilePreviewStore, type HyperFilePreviewPanelState } from '../hyper-file-preview/HyperFilePreviewStore';
import { cn } from '@/lib/utils';
import type { HyperBotFileTarget } from '@shared/HyperBotFiles';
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
/** The bot list's width when it is shown inside the screen (not in the app's menu). */
const inlineSidebarWidth = (row: HTMLElement) =>
  [...row.children].filter(child => child.classList.contains('sidebar')).reduce((total, child) => total + (child as HTMLElement).offsetWidth, 0);
/** Events after which a bot may have changed a stored file: a finished tool step, a run that ended or paused, an approved action that ran. */
export function hyperBotFilesMayHaveChanged(event: HyperBotsEvent) {
  if (event.type === 'agent') return event.event.kind === 'tool.completed';
  if (event.type === 'run') return event.status === 'done' || event.status === 'failed' || event.status === 'waiting_approval';
  if (event.type === 'approval') return event.status === 'done' || event.status === 'failed';
  return false;
}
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
  // Reads a file change that waited while the preview was hidden; the screen's size observer calls it when the screen is
  // shown again (a background app tab is not laid out).
  const flushHiddenChange = useRef(() => {});
  const [detailsOpen, setDetailsOpen] = useState(() => sessionDetailsOpen ?? (typeof window === 'undefined' || window.innerWidth >= 1100));
  const chromePanel = useHyperChromePanel(330, !!state.snapshot);
  const [modal, setModal] = useState<'create' | 'group' | 'settings' | 'personalization' | 'files' | 'vault' | null>(null);
  // The width the chat and the preview share: the screen less a bot list shown inside it (not in the app's menu).
  const [rowWidth, setRowWidth] = useState(() => typeof window === 'undefined' ? 1280 : window.innerWidth);
  // The loading screen and the chat are different elements, so the chat's element is observed once it is shown.
  const ready = !!state.snapshot;
  useEffect(() => {
    if (!root.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => {
      const width = entries[0]?.contentRect.width ?? 0;
      // A removed element reports a width of 0.
      if (!width) return;
      setRowWidth(width - (root.current ? inlineSidebarWidth(root.current) : 0));
      flushHiddenChange.current();
      if (sessionDetailsOpen === undefined) setDetailsOpen(width >= 1100);
    });
    observer.observe(root.current); return () => observer.disconnect();
  }, [ready]);
  // The file preview panel of this conversation (per account and room); hiding it keeps its tabs.
  const direction = useHyperDirection();
  const previewScope = (userId ?? '') + ':' + (state.snapshot?.roomId ?? '');
  const panel = useHyperFilePreviewStore(store => store.panels[previewScope]) ?? HYPER_FILE_PREVIEW_EMPTY;
  const updatePanel = useCallback((change: (panel: HyperFilePreviewPanelState) => HyperFilePreviewPanelState) => useHyperFilePreviewStore.getState().update(previewScope, change), [previewScope]);
  // Opening a file from the Files dialog closes the dialog, so the file shows beside the chat.
  const openPreview = useCallback<HyperBotOpenPreview>((target, meta) => { setModal(null); updatePanel(current => preview.open(current, target, meta)); }, [updatePanel]);
  const previewApi = typeof window === 'undefined' ? undefined : window.hypertask?.hyperBots;
  // The panel opens with or without a file: with none, it lists the conversation's files.
  const previewAvailable = !!previewApi;
  useEffect(() => {
    if (!previewAvailable) return;
    // Ctrl+Alt+B (Cmd+Option+B) shows or hides the panel. The key's position is used, so it works in a Hebrew layout too.
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || !(event.ctrlKey || event.metaKey) || !event.altKey || event.shiftKey || event.code !== 'KeyB') return;
      // A Hyper-Bot app tab in the background leaves the key to the page on show.
      if (root.current && typeof root.current.checkVisibility === 'function' && !root.current.checkVisibility()) return;
      event.preventDefault();
      updatePanel(current => preview.setOpen(current, !current.open));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewAvailable, updatePanel]);
  // A bot that finishes a tool step, a run or an approved action may have changed a file on show: it is read again, as
  // T3 Code reads an open file again after each workspace change. Any room counts (bots share project files). A burst
  // is read once, at most 250 ms after it starts; while the panel is hidden the read waits until it is shown.
  const [filesChanged, setFilesChanged] = useState(0);
  const previewOpenNow = useRef(panel.open);
  previewOpenNow.current = panel.open;
  const changedWhileHidden = useRef(false);
  /** The preview is open and its app tab is the one on show. */
  const previewShown = () => previewOpenNow.current && !(root.current && typeof root.current.checkVisibility === 'function' && !root.current.checkVisibility());
  const readChange = () => {
    if (previewShown()) setFilesChanged(value => value + 1);
    else changedWhileHidden.current = true;
  };
  const flushChange = () => {
    if (!changedWhileHidden.current || !previewShown()) return;
    changedWhileHidden.current = false;
    setFilesChanged(value => value + 1);
  };
  flushHiddenChange.current = flushChange;
  const readChangeRef = useRef(readChange);
  readChangeRef.current = readChange;
  useEffect(() => {
    if (!previewAvailable || typeof previewApi?.onEvent !== 'function') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = previewApi.onEvent(event => {
      if (!hyperBotFilesMayHaveChanged(event)) return;
      // Hidden by the time the delay ends, the read waits too.
      timer ??= setTimeout(() => { timer = undefined; readChangeRef.current(); }, 250);
    });
    return () => { clearTimeout(timer); off(); };
  }, [previewAvailable, previewApi]);
  useEffect(() => { if (panel.open) flushHiddenChange.current(); }, [panel.open]);
  // The files the panel lists: the conversation's bots only, and the account's project folders.
  const roomNow = state.snapshot?.settings.rooms.find(row => row.id === state.snapshot?.roomId);
  const roomBots = state.snapshot?.settings.bots.filter(row => roomNow?.botIds.includes(row.id)) ?? [];
  const directBot = roomNow?.kind === 'direct' ? roomBots[0] : undefined;
  const previewFiles = useHyperBotPreviewFiles({
    api: previewApi, scope: previewScope, roomId: state.snapshot?.roomId ?? '', bots: roomBots, group: !directBot,
    label: directBot?.name ?? roomNow?.name ?? 'Hyper-Bot',
    labels: { memory: tr('hyperBots.preview.memory'), soul: tr('hyperBots.preview.soul') },
    enabled: panel.open, refreshKey: String(filesChanged),
  });
  const memberKey = roomBots.map(row => row.id).join('\n');
  const panelApi = useMemo(() => previewApi && hyperBotScopedPreviewApi(previewApi, new Set(memberKey.split('\n'))), [previewApi, memberKey]);
  const toggleDetails = (open: boolean) => { sessionDetailsOpen = open; setDetailsOpen(open); };
  const snapshot = state.snapshot;
  if (!snapshot) return <div data-hyper-bot className="hyper-bot-screen" ref={root}><div className="screen-status"><h1>Hyper-Bot</h1>{state.syncError ? <p role="alert">{tr('hyperBots.screen.openError', { namedArgs: { error: state.syncError } })}</p> : <p role="status"><LoaderCircle size={16} className="animate-spin" />{tr('hyperBots.screen.opening')}</p>}<Button variant="ghost" size="sm" disabled={state.phase === 'opening'} onClick={actions.reload}><RefreshCw className={state.phase === 'opening' ? 'animate-spin' : undefined} />{tr('hyperBots.common.refresh')}</Button></div></div>;
  const settings = snapshot.settings, room = settings.rooms.find(row => row.id === snapshot.roomId);
  const members = settings.bots.filter(bot => room?.botIds.includes(bot.id));
  const bot = room?.kind === 'direct' ? members[0] : undefined, name = bot?.name ?? room?.name ?? 'Hyper-Bot';
  const readyState = { ...state, snapshot };
  const previewOpen = previewAvailable && panel.open;
  const previewMode = rowWidth < HYPER_FILE_PREVIEW_SHEET_WIDTH && !panel.maximized ? 'sheet' : 'inline';
  const coveredByPreview = previewOpen && panel.maximized;
  // The sheet is modal: the chat behind it takes no focus or clicks.
  const chatInert = coveredByPreview || (previewOpen && previewMode === 'sheet');
  const previewOrigin = (target: HyperBotFileTarget) => target.projectName ?? (target.folder === 'memory' ? tr('hyperBots.preview.memory') : target.folder === 'soul' ? tr('hyperBots.preview.soul') : tr('hyperBots.files.title'));
  // The chat and the panel share the row less the inline sidebar, when the sidebar is not in the app chrome.
  const previewRow = (host: HTMLElement) => {
    const row = host.parentElement;
    if (!row) return undefined;
    return row.clientWidth - inlineSidebarWidth(row);
  };
  const sidebar = <HyperBotSidebar settings={settings} roomId={snapshot.roomId} summaries={state.summaries} connections={snapshot.connections} busy={state.saving} onSelect={id => { setModal(null); actions.select(id); }} onCreate={() => setModal('create')} onGroup={() => setModal('group')} onVault={() => setModal('vault')} />;
  return <HyperBotPreviewContext.Provider value={openPreview}><div data-hyper-bot data-hyper-drop-zone className={cn('hyper-bot-screen app', coveredByPreview && 'is-preview-maximized')} ref={root}>
    {chromePanel ? createPortal(<div data-hyper-bot className="hb-chrome-panel">{sidebar}</div>, chromePanel) : sidebar}
    <HyperBotChat key={snapshot.roomId} state={readyState} outbox={outbox} actions={actions} bot={bot} name={name} members={members} detailsOpen={detailsOpen && !previewOpen}
      // While the preview has the right side, Details hides it and comes back; the preview's tabs stay.
      onDetails={() => { if (previewOpen) { updatePanel(current => preview.setOpen(current, false)); toggleDetails(true); } else toggleDetails(!detailsOpen); }}
      preview={previewAvailable ? { open: panel.open, onToggle: () => updatePanel(current => preview.setOpen(current, !current.open)) } : undefined}
      hidden={chatInert} onSettings={() => setModal('settings')} onGroup={() => setModal('group')} />
    {/* Mounted while closed too, so a later open or close animates and a panel restored open at start does not. */}
    {panelApi && <>
      {previewOpen && previewMode === 'sheet' && <button type="button" className="hfp-scrim" aria-label={tr('hyperBots.preview.hide')} onClick={() => updatePanel(current => preview.setOpen(current, false))} />}
      <HyperFilePreviewPanel key={previewScope} panel={panel} mode={previewMode} direction={direction} api={panelApi} originOf={previewOrigin} measureRow={previewRow} update={updatePanel} refreshKey={String(filesChanged)} {...(previewFiles && { files: previewFiles })} />
    </>}
    {detailsOpen && !previewOpen && <>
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
  </div></HyperBotPreviewContext.Provider>;
}
