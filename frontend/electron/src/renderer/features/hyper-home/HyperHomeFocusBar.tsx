// HyperHomeFocusBar (spec D9.4): a collapsible bar above HyperHome's Kanban/Event split with the next
// action and a link to Task Hub. Links appear only once their destination works: the next action and Focus
// in M2, Triage in M3, the next meeting with prep readiness in M4.
import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, ChevronDown, ChevronUp, Circle, CircleCheck, CircleDot, Crosshair, Inbox, Play } from 'lucide-react';
import { toast } from 'sonner';
import type { HyperHubSnapshot, HyperHubSourceRef } from '@shared/HyperTaskHub';
import { Button } from '@/components/ui/button';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { localToolPlugin } from '@/features/tabs/plugin';
import { tabsActions } from '@/features/tabs/tabs-store';
import { useHyperHubBriefRequest } from '@/features/hyper-task-hub/brief/useHyperHubBriefRequest';
import { HyperHubSourceIcon } from '@/features/hyper-task-hub/HyperHubSource';
import { hyperHubRelative } from '@/features/hyper-task-hub/HyperTaskHubFormat';
import { hyperOpenTaskHub } from '@/features/hyper-task-hub/HyperTaskHubNavigation';
import { HyperTriageOriginPopover } from '@/features/hyper-task-hub/HyperTriageOriginPopover';
import { hyperSelectMeetings, hyperSelectToday } from '@/features/hyper-task-hub/state/HyperTaskHubSelectors';
import { useHyperTaskHub } from '@/features/hyper-task-hub/state/useHyperTaskHub';
import { cn } from '@/lib/utils';
import { KeyValueStorage } from '@/startup/kv';
import { useTr, useI18nStore } from '@/i18n';

const hyperHomeFocusBarKey = 'hyperHomeFocusBar';
const openTaskHub = () => tabsActions.openPlugin(localToolPlugin('taskhub'));

export function HyperHomeFocusBar({ snapshot: snapshotOverride }: { snapshot?: HyperHubSnapshot | null } = {}) {
  const { tr } = useTr();
  const storeSnapshot = useHyperTaskHub(s => s.snapshot);
  const snapshot = snapshotOverride !== undefined ? snapshotOverride : storeSnapshot;
  const [collapsed, setCollapsed] = useState(() => KeyValueStorage.get(hyperHomeFocusBarKey) === 'collapsed');
  useEffect(() => { if (snapshotOverride === undefined && !useHyperTaskHub.getState().snapshot) void useHyperTaskHub.getState().load(); }, [snapshotOverride]);
  const today = useMemo(() => snapshot ? hyperSelectToday(snapshot) : null, [snapshot]);
  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    void KeyValueStorage.set(hyperHomeFocusBarKey, next ? 'collapsed' : 'open').catch(() => {});
  };
  const recommendation = today?.recommendation;
  const zone = snapshot?.settings.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const nowMs = useMemo(() => snapshot ? Date.parse(snapshot.asOf.iso) || Date.now() : Date.now(), [snapshot]);
  const start = recommendation ? new Intl.DateTimeFormat(useI18nStore.getState().locale, { hour: '2-digit', minute: '2-digit', timeZone: zone }).format(Date.parse(recommendation.start.iso)) : null;
  const ready = !!snapshot?.settings.setupComplete;
  const triageTasks = useMemo(() => snapshot?.tasks.filter(task => task.state === 'review') ?? [], [snapshot]);
  const triageCount = triageTasks.length;
  // The next verified meeting that has not started yet (spec D9.4, M4).
  const nextMeeting = useMemo(() => {
    if (!snapshot) return null;
    const now = Date.now();
    return hyperSelectMeetings(snapshot, { now: { kind: 'instant', iso: new Date(now).toISOString() } })
      .find(item => Date.parse(item.agendaItem.interval.start.iso) > now) ?? null;
  }, [snapshot]);
  const openBrief = (meetingId: string) => { useHyperHubBriefRequest.getState().open(meetingId); openTaskHub(); };
  const openSource = async (source: HyperHubSourceRef) => {
    if (!source.openable || !source.handle) {
      toast.error(tr('hyperWorkspace.home.noSourceLink'));
      return;
    }
    const result = await useHyperTaskHub.getState().openSource(source.handle);
    if (!result.ok) toast.error(tr('hyperWorkspace.home.sourceUnavailable'));
  };
  const startTask = async () => {
    if (!snapshot || !recommendation) return;
    const result = await useHyperTaskHub.getState().sendFeedback({ type: 'set-state', state: 'doing', targetId: recommendation.task.id, scopeGeneration: snapshot.scopeGeneration, expectedRevision: snapshot.revision });
    if (result.ok) toast(tr('hyperWorkspace.home.taskStarted')); else toast.error(tr('hyperWorkspace.home.startTaskFailed'));
  };

  const doFirstTitleButton = recommendation && (
    <button type="button" dir="auto" className="min-w-0 truncate font-medium hover:underline underline-offset-2" onClick={() => hyperOpenTaskHub('focus')} title={recommendation.task.title}>
      {recommendation.task.title}
    </button>
  );

  return <div data-hyper-home-focus-bar className={cn('flex shrink-0 items-center gap-2 border-b px-4 text-sm', collapsed ? 'h-8' : 'h-11')}>
    <Crosshair aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
    {collapsed ? <button type="button" className="text-xs text-muted-foreground hover:text-foreground" onClick={openTaskHub}>Task Hub</button>
      : !ready ? <span className="min-w-0 truncate text-muted-foreground">{tr('hyperWorkspace.home.setup') + ' '}<button type="button" className="font-medium text-foreground underline-offset-2 hover:underline" onClick={openTaskHub}>Task Hub</button>{' ' + tr('hyperWorkspace.home.toSeeWhatToDoFirst')}</span>
      : recommendation ? <>
        <span className="shrink-0 text-xs font-medium text-muted-foreground">{tr('hyperWorkspace.home.doFirst')}</span>
        {recommendation.task.reviewSpan ? (
          <HyperTriageOriginPopover
            task={recommendation.task}
            nowMs={nowMs}
            zone={zone}
            side="bottom"
            align="start"
            inline
            triggerClassName="flex min-w-0 items-center"
            onOpenSource={source => void openSource(source)}
          >
            {doFirstTitleButton}
          </HyperTriageOriginPopover>
        ) : doFirstTitleButton}
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{recommendation.kind === 'start-now' ? tr('hyperWorkspace.home.now') : tr('hyperWorkspace.home.fromTime', { namedArgs: { time: start ?? '' } })}</span>
        {recommendation.task.state !== 'doing' && <Button size="xs" variant="outline" onClick={() => void startTask()}><Play className="size-3.5" />{tr('hyperWorkspace.home.start')}</Button>}
      </>
      : <span className="min-w-0 truncate text-muted-foreground">{today?.recommendationReason === 'no-coverage' ? tr('hyperWorkspace.home.addFreeWindow') : today?.recommendationReason === 'nothing-fits' ? tr('hyperWorkspace.home.nothingFits') : tr('hyperWorkspace.home.nothingReady')}</span>}
    <div className="ms-auto flex shrink-0 items-center gap-1">
      {!collapsed && nextMeeting && <Button variant="ghost" size="sm" className="max-w-72 text-muted-foreground" onClick={() => openBrief(nextMeeting.agendaItem.id)}
        title={tr('hyperWorkspace.home.prepForMeeting', { namedArgs: { meeting: nextMeeting.agendaItem.title ?? tr('hyperWorkspace.home.meetingFallback') } })}>
        {nextMeeting.readiness === 'prepared' ? <CircleCheck className="size-3.5 text-success" /> : nextMeeting.readiness === 'planned' ? <CircleDot className="size-3.5 text-info" /> : <Circle className="size-3.5" />}
        <bdi dir="auto" className="min-w-0 truncate">{nextMeeting.agendaItem.title ?? tr('hyperWorkspace.home.meeting')}</bdi>
        <span className="shrink-0 tabular-nums">{hyperHubRelative(nextMeeting.agendaItem.interval.start.iso, Date.now())}</span>
      </Button>}
      {!collapsed && triageCount > 0 && (
        <HoverCard>
          <HoverCardTrigger delay={250} closeDelay={250} render={<Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => hyperOpenTaskHub('board')} />}>
            <Inbox className="size-3.5" />{tr('hyperWorkspace.home.toTriage', { namedArgs: { count: triageCount } })}
          </HoverCardTrigger>
          <HoverCardContent side="bottom" align="end" sideOffset={6} className="w-80 max-w-[calc(100vw-2rem)] p-0 shadow-lg">
            <div className="border-b px-3 py-2">
              <p className="text-xs font-semibold">{tr('hyperWorkspace.home.pendingTriage', { namedArgs: { count: triageCount } })}</p>
            </div>
            <ul className="max-h-64 divide-y overflow-y-auto">
              {triageTasks.slice(0, 5).map(item => {
                const origin = item.reviewSpan?.originalText?.trim() || item.reviewSpan?.excerpt?.trim();
                const primary = item.sources[0];
                return (
                  <li key={item.id} className="px-3 py-2 text-start">
                    <div className="flex items-center gap-1.5">
                      {primary && <HyperHubSourceIcon kind={primary.kind} className="size-3 text-muted-foreground" />}
                      <p dir="auto" className="min-w-0 flex-1 truncate text-xs font-medium">{item.title}</p>
                    </div>
                    {origin && (
                      <p dir="auto" className="mt-1 line-clamp-2 text-2xs text-muted-foreground">{origin}</p>
                    )}
                  </li>
                );
              })}
            </ul>
            <div className="border-t px-3 py-1.5 text-end">
              <Button type="button" size="xs" variant="ghost" onClick={() => hyperOpenTaskHub('board')}>{tr('hyperWorkspace.home.openTriage')}</Button>
            </div>
          </HoverCardContent>
        </HoverCard>
      )}
      {!collapsed && <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={openTaskHub}>Task Hub<ArrowUpRight className="size-3.5" /></Button>}
      <Tooltip>
        <TooltipTrigger render={<Button variant="ghost" size="icon-xs" aria-label={collapsed ? tr('hyperWorkspace.home.expandFocus') : tr('hyperWorkspace.home.collapseFocus')} aria-expanded={!collapsed} onClick={toggle} />}>
          {collapsed ? <ChevronDown className="size-3.5" /> : <ChevronUp className="size-3.5" />}
        </TooltipTrigger>
        <TooltipContent>{collapsed ? tr('hyperWorkspace.home.expand') : tr('hyperWorkspace.home.collapse')}</TooltipContent>
      </Tooltip>
    </div>
  </div>;
}
