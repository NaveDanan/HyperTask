// HyperTaskHub page: connects HyperTaskHubView to the renderer store (Astra's useHyperTaskHub) and adds
// setup, the saved view choice, undo toasts and readable rejections. Actions change local Hub state only
// (spec D10).
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import type { HyperHubFeedbackEvent, HyperHubRejectCode, HyperHubSetupScope, HyperHubSourceRef } from '@shared/HyperTaskHub';
import type { UserProfilePB } from '@shared/protobuf/hyper-user/user_profile_pb';
import { getHyperJiraStore } from '@/features/jira/logic/HyperJiraRegistry';
import { openSettings } from '@/features/home/notifiers';
import { KeyValueStorage } from '@/startup/kv';
import { useTabsStore } from '@/features/tabs/tabs-store';
import { hyperHubStateLabels } from './board/HyperHubCard';
import { HyperMeetingBriefController } from './brief/HyperMeetingBriefController';
import { HyperTaskHubView, hyperIsTaskHubViewId, type HyperTaskHubViewId } from './HyperTaskHubView';
import { HyperTaskHubSetupSheet } from './setup/HyperTaskHubSetupSheet';
import { useHyperTaskHubNavigation } from './HyperTaskHubNavigation';
import { HyperMirrorController } from './mirror/HyperMirrorFlow';
import { hyperMatrixTitle } from './matrix/HyperMatrixView';
import { hyperWriteSourceName } from './writeback/HyperWriteBackDialog';
import { HyperWriteBackController, hyperLatestWrite, hyperWritableSources, useHyperWriteBackRequest } from './writeback/useHyperWriteBackFlow';
import { HyperTaskHubClient } from './state/HyperTaskHubClient';
import { useHyperTaskHub } from './state/useHyperTaskHub';
import { useTr, tr } from '@/i18n';

const hyperHubRejections: Record<HyperHubRejectCode, string> = {
  'scope-changed': 'hyperTaskHub.page.scopeChanged',
  'revision-conflict': 'hyperTaskHub.page.revisionConflict',
  unavailable: 'hyperTaskHub.page.unavailable',
  'access-denied': 'hyperTaskHub.page.accessDenied',
  invalid: 'hyperTaskHub.page.invalid',
};

/** What a toast says after a local action; undo has no toast of its own. */
function hyperHubFeedbackDone(event: HyperHubFeedbackEvent): string | null {
  switch (event.type) {
    case 'accept': return tr('hyperTaskHub.page.acceptedIntoNext');
    case 'dismiss': return tr('hyperTaskHub.board.dismissed');
    case 'pin': return tr('hyperTaskHub.page.pinnedToTheTop');
    case 'unpin': return tr('hyperTaskHub.page.unpinned');
    case 'snooze': return tr('hyperTaskHub.board.snoozed');
    case 'not-today': return tr('hyperTaskHub.page.movedOutOfToday');
    case 'set-state': return event.state === 'done' ? tr('hyperTaskHub.page.doneForYou') : event.state === 'doing' ? tr('hyperTaskHub.page.started') : tr('hyperTaskHub.page.stateMoved', { namedArgs: { state: tr(hyperHubStateLabels[event.state]) } });
    case 'reorder': return tr('hyperTaskHub.page.orderUpdated');
    case 'reschedule': return tr('hyperTaskHub.page.blockFixedAtTheNewTime');
    case 'link': return tr('hyperTaskHub.page.linked');
    case 'unlink': return tr('hyperTaskHub.page.unlinked');
    case 'merge': return tr('hyperTaskHub.page.merged');
    case 'split': return tr('hyperTaskHub.page.split');
    case 'declare-availability': return tr('hyperTaskHub.page.freeWindowAdded');
    case 'clear-availability': return tr('hyperTaskHub.page.freeWindowsCleared');
    case 'undo': return null;
    default: return event.type === 'edit' ? tr('hyperTaskHub.page.updated')
      : event.type === 'reject-match' ? tr('hyperTaskHub.page.keptSeparate')
      : event.type === 'mark-prepared' ? tr('hyperTaskHub.page.markedAsPrepared')
      : event.type === 'add-prep-task' ? tr('hyperTaskHub.page.prepTaskAdded')
      : event.type === 'block-before' ? tr('hyperTaskHub.page.blocked15MinutesBeforeTheMeeting')
      : event.type === 'set-matrix-quadrant' ? tr('hyperTaskHub.page.quadrantMoved', { namedArgs: { quadrant: hyperMatrixTitle(event.quadrant) } })
      : tr('hyperTaskHub.page.saved');
  }
}

/**
 * After a local Start, Done or move (M5 E1.9), the toast may offer to review the same change in the source.
 * Nothing is fetched until the owner clicks; dismissing the toast changes nothing.
 */
function hyperHubSourceOffer(event: HyperHubFeedbackEvent): { label: string; onClick: () => void } | undefined {
  if (event.type !== 'set-state' || (event.state !== 'ready' && event.state !== 'doing' && event.state !== 'done')) return undefined;
  const snapshot = useHyperTaskHub.getState().snapshot;
  const task = snapshot?.tasks.find(item => item.id === event.targetId);
  if (!snapshot || !task) return undefined;
  const write = hyperLatestWrite(snapshot.writes, task.id);
  if (write?.held && !write.ownerReleasedAt) return undefined;
  const target = hyperWritableSources(task).find(({ source, write: writeSource }) => source.statusWrite?.available && snapshot.settings.writeBack?.[writeSource]?.enabled);
  if (!target) return undefined;
  const state = event.state;
  return { label: tr('hyperTaskHub.page.alsoUpdate', { namedArgs: { source: hyperWriteSourceName[target.write] } }), onClick: () => useHyperWriteBackRequest.getState().open({ title: task.title, writeSource: target.write, source: target.source, intent: { kind: 'state', state } }) };
}

/** Re-renders each minute so relative times, "today" and the now line stay current. */
function useHyperHubNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(timer); }, []);
  return now;
}

const hyperHubViewKey = (userId: string) => `hyperTaskHubView:${userId}`;

export function HyperTaskHubPage({ userProfile }: { userProfile?: UserProfilePB | null }) {
  const { tr } = useTr();
  const snapshot = useHyperTaskHub(s => s.snapshot);
  const loading = useHyperTaskHub(s => s.loading);
  const error = useHyperTaskHub(s => s.error);
  const nowMs = useHyperHubNow();
  const userId = userProfile ? String(userProfile.id) : 'local';
  const [view, setView] = useState<HyperTaskHubViewId>(() => { const saved = KeyValueStorage.get(hyperHubViewKey(userId)); return hyperIsTaskHubViewId(saved) ? saved : 'focus'; });
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupScope, setSetupScope] = useState<HyperHubSetupScope | null>(null);
  useEffect(() => { void useHyperTaskHub.getState().load(); }, []);
  // Focus visibility drives main's once-a-minute availability refresh (spec D3.5): Focus must be the view,
  // the Task Hub tab active, and the window visible.
  const tabActive = useTabsStore(s => s.tabs[s.currentIndex]?.plugin.id === 'local-tool:taskhub');
  const [windowVisible, setWindowVisible] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const update = () => setWindowVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  const focusVisible = view === 'focus' && tabActive && windowVisible;
  useEffect(() => {
    void useHyperTaskHub.getState().setFocusVisible(focusVisible);
    return () => { void useHyperTaskHub.getState().setFocusVisible(false); };
  }, [focusVisible]);

  const changeView = useCallback((next: HyperTaskHubViewId) => {
    setView(next);
    void KeyValueStorage.set(hyperHubViewKey(userId), next).catch(() => {});
  }, [userId]);
  // HyperHome and the command palette can open the Hub on a chosen view.
  const requestedView = useHyperTaskHubNavigation(s => s.view);
  useEffect(() => {
    if (!requestedView) return;
    changeView(requestedView);
    useHyperTaskHubNavigation.getState().clear();
  }, [requestedView, changeView]);
  const onFeedback = useCallback(async (event: HyperHubFeedbackEvent) => {
    const send = (next: HyperHubFeedbackEvent) => useHyperTaskHub.getState().sendFeedback(next);
    const result = await send(event);
    if (!result.ok) { toast.error(tr(hyperHubRejections[result.code])); return; }
    const done = hyperHubFeedbackDone(event);
    if (!done) return;
    const ledgerEntryId = result.ledgerEntryId;
    const undo: HyperHubFeedbackEvent | null = event.type === 'set-matrix-quadrant'
      ? { type: 'undo', targetId: event.taskId, ledgerEntryId, scopeGeneration: result.scopeGeneration, expectedRevision: result.revision }
      : 'targetId' in event
      ? { type: 'undo', targetId: event.targetId, ledgerEntryId, scopeGeneration: result.scopeGeneration, expectedRevision: result.revision }
      : 'day' in event ? { type: 'undo', day: event.day, ledgerEntryId, scopeGeneration: result.scopeGeneration, expectedRevision: result.revision }
      : 'meetingId' in event ? { type: 'undo', meetingId: event.meetingId, ledgerEntryId, scopeGeneration: result.scopeGeneration, expectedRevision: result.revision }
      : null;
    const offer = hyperHubSourceOffer(event);
    toast(done, undo ? { cancel: offer, action: { label: tr('hyperTaskHub.page.undo'), onClick: () => {
      const latest = useHyperTaskHub.getState().snapshot;
      const current = latest ? { ...undo, scopeGeneration: latest.scopeGeneration, expectedRevision: latest.revision } as HyperHubFeedbackEvent : undo;
      void send(current).then(outcome => { if (!outcome.ok) toast.error(tr(hyperHubRejections[outcome.code])); });
    } } } : offer ? { cancel: offer } : undefined);
  }, []);
  const onOpenSource = useCallback(async (source: HyperHubSourceRef) => {
    if (!source.openable || !source.handle) {
      toast.error(tr('hyperTaskHub.page.noSourceLink'));
      return;
    }
    const result = await useHyperTaskHub.getState().openSource(source.handle);
    if (!result.ok) toast.error(tr(hyperHubRejections[result.code]));
  }, []);
  // The gear runs first-run setup until setup is complete, then opens Settings → Task Hub (M5 E5).
  const openSetup = useCallback(() => {
    if (useHyperTaskHub.getState().snapshot?.settings.setupComplete) { openSettings.emit('taskhub'); return; }
    void HyperTaskHubClient.getSetupScope().then(setup => setSetupScope(setup.scope), () => setSetupScope(null)).finally(() => setSetupOpen(true));
  }, []);
  const saveSetup = useCallback(async (scope: HyperHubSetupScope) => {
    await useHyperTaskHub.getState().setSetupScope(scope);
    const failure = useHyperTaskHub.getState().error;
    if (failure) throw new Error(failure in hyperHubRejections ? tr(hyperHubRejections[failure as HyperHubRejectCode]) : failure);
    toast(tr('hyperTaskHub.page.taskHubIsImportingYourTasks'));
  }, []);
  const onOpenHandle = useCallback(async (handle: string) => {
    const result = await useHyperTaskHub.getState().openSource(handle);
    if (!result.ok) toast.error(tr(hyperHubRejections[result.code]));
  }, []);
  const loadSetupOptions = useCallback(() => useHyperTaskHub.getState().getSetupOptions(), []);
  const defaultJiraProject = userProfile ? getHyperJiraStore(userId).getState().config?.projectKey : undefined;
  const errorText = error && error in hyperHubRejections ? tr(hyperHubRejections[error as HyperHubRejectCode]) : error;

  return <>
    <HyperTaskHubView snapshot={snapshot} loading={loading && !snapshot} refreshing={loading && !!snapshot} error={errorText} nowMs={nowMs}
      view={view} onViewChange={changeView}
      onRefresh={() => void useHyperTaskHub.getState().refresh()} onRetry={() => void useHyperTaskHub.getState().load()}
      onFeedback={event => void onFeedback(event)} onOpenSource={source => void onOpenSource(source)} onOpenHandle={handle => void onOpenHandle(handle)} onSetup={openSetup} />
    <HyperTaskHubSetupSheet open={setupOpen} onOpenChange={setSetupOpen} initial={setupScope} defaultJiraProject={defaultJiraProject} loadOptions={loadSetupOptions} onSave={saveSetup} />
    <HyperWriteBackController onOpenSource={source => void onOpenSource(source)} />
    <HyperMirrorController onOpenHandle={handle => void onOpenHandle(handle)} />
    <HyperMeetingBriefController zone={snapshot?.settings.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone} nowMs={nowMs} onFeedback={event => void onFeedback(event)} />
  </>;
}
