import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { HyperBotsApproval, HyperBotsDelivery, HyperBotsRunSummary, HyperBotsSettings } from '@shared/HyperBots';
import { HyperAgentPlanCard } from '@/features/hyper-agent/HyperAgentPlanCard';
import {
  hyperAgentFormatDuration,
  useHyperAgentRun,
  type HyperAgentLiveThought,
  type HyperAgentLiveTool,
  type HyperAgentTimelineItem,
} from '@/features/hyper-agent/useHyperAgentRun';
import { useTr } from '@/i18n';
import { cn } from '@/lib/utils';
import { HyperBotSpinner } from './HyperBotSpinner';
import { HyperBotThoughtBlock } from './HyperBotThoughtBlock';
import { HyperBotToolGroup } from './HyperBotToolGroup';
import { hyperBotApprovalGroups, HyperBotTurnApproval } from './HyperBotApproval';
import { HyperBotTemplatePickerCard } from './HyperBotTemplateCards';

export interface HyperBotTurnActivityProps {
  run: HyperBotsRunSummary;
  botName: string;
  showBotName?: boolean;
  approvals: readonly HyperBotsApproval[];
  settings: HyperBotsSettings;
  deciding: readonly string[];
  onDecide: (id: string, approved: boolean, delivery?: HyperBotsDelivery) => void;
  /** True when the run is waiting on a secret request card in the transcript. */
  askingSecret?: boolean;
  onReviewPending?: (approvalId: string) => void;
}

type TimelineSegment =
  | { kind: 'thought'; id: string; thought: HyperAgentLiveThought }
  | { kind: 'tools'; id: string; tools: HyperAgentLiveTool[] }
  | { kind: 'status'; id: string; message: string };

/** Groups contiguous tool entries into Antigravity action clusters while preserving chronological interleaving with thoughts. */
function segmentTimeline(items: readonly HyperAgentTimelineItem[]): TimelineSegment[] {
  const segments: TimelineSegment[] = [];
  for (const item of items) {
    if (item.kind === 'thought') {
      if (item.thought.text.trim()) {
        segments.push({ kind: 'thought', id: item.id, thought: item.thought });
      }
    } else if (item.kind === 'tool') {
      const prev = segments.at(-1);
      if (prev?.kind === 'tools') prev.tools.push(item.tool);
      else segments.push({ kind: 'tools', id: 'group:' + item.id, tools: [item.tool] });
    } else if (item.kind === 'status') {
      segments.push({ kind: 'status', id: item.id, message: item.message });
    }
  }
  return segments;
}

/** Antigravity 12px inline circular progress ring (e.g. "◔ 3/4 steps"). */
function HyperStepProgressRing({ done, total, active, failed }: { done: number; total: number; active: boolean; failed: boolean }) {
  const radius = 4.6;
  const circumference = 2 * Math.PI * radius;
  const ratio = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
  const dash = ratio * circumference;
  return (
    <svg
      width={12}
      height={12}
      viewBox="0 0 12 12"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className={cn('hb-cot-ring', active && 'is-active', failed ? 'is-failed' : ratio >= 1 && 'is-done')}
    >
      <circle cx="6" cy="6" r={radius} stroke="var(--hb-cot-ring-track)" strokeWidth="1.75" />
      {ratio > 0 && (
        <circle
          cx="6"
          cy="6"
          r={radius}
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeDasharray={`${dash.toFixed(2)} ${circumference.toFixed(2)}`}
          transform="rotate(-90 6 6)"
        />
      )}
    </svg>
  );
}

/**
 * Antigravity Level 0 turn activity header & chronological disclosure body.
 * - Active run: expanded by default ("Thinking 12s ›" shimmer or rotating blue spinner "Working 12s ›" + inline steps ring + live plan & tools)
 * - Finished run: auto-collapses into one quiet line ("Worked for 21s ›   ◔ 4/4 steps") expandable on click
 * - Pending human-in-the-loop approvals always remain visible and actionable inline
 */
export function HyperBotTurnActivity({
  run,
  botName,
  showBotName = false,
  approvals,
  settings,
  deciding,
  onDecide,
  askingSecret = false,
  onReviewPending,
}: HyperBotTurnActivityProps) {
  const { tr } = useTr();
  const scope = useMemo(
    () => ({ kind: 'bot-run' as const, id: run.id, roomId: run.roomId, botId: run.botId }),
    [run.id, run.roomId, run.botId],
  );
  const live = useHyperAgentRun(scope, run, approvals);

  const pendingApprovals = useMemo(() => approvals.filter(a => a.status === 'pending'), [approvals]);
  const approvalsById = useMemo(() => new Map(approvals.map(a => [a.id, a])), [approvals]);
  const segments = useMemo(() => segmentTimeline(live.items), [live.items]);

  const hasTools = useMemo(() => segments.some(s => s.kind === 'tools'), [segments]);
  const hasThoughts = useMemo(() => segments.some(s => s.kind === 'thought'), [segments]);
  const hasDetails = segments.length > 0;
  const hasPlan = Boolean(live.plan && live.plan.plan.length > 0);
  const planDone = live.plan ? live.plan.plan.filter(s => s.status === 'completed' || s.status === 'cancelled').length : 0;
  const planTotal = live.plan ? live.plan.plan.length : 0;
  const planHasOpen = live.plan ? live.plan.plan.some(s => s.status === 'pending' || s.status === 'in_progress') : false;
  // A failed run must not read as "all steps done": the model marks steps itself, also for work that did not happen.
  const planOutcome = live.active || live.waiting || run.status !== 'failed' ? undefined : run.stopReason === 'owner' ? 'stopped' as const : 'failed' as const;

  // Live ticking clock ONLY while the run is actively executing.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live.active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live.active]);

  // Expanded while active; smoothly collapses once the run finishes (unless user manually toggles).
  const [open, setOpen] = useState(() => live.active);
  const [planOpen, setPlanOpen] = useState(() => live.active && planHasOpen);
  const wasActive = useRef(live.active);
  useEffect(() => {
    if (live.active && !wasActive.current) {
      setOpen(true);
    } else if (!live.active && wasActive.current) {
      setOpen(false);
      setPlanOpen(false);
    }
    wasActive.current = live.active;
  }, [live.active]);

  useEffect(() => {
    if (live.active && planHasOpen) setPlanOpen(true);
  }, [live.active, planHasOpen]);

  const elapsedMs = live.active
    ? live.startedAt !== undefined
      ? Math.max(0, now - live.startedAt)
      : undefined
    : live.durationMs ?? (live.startedAt !== undefined && live.finishedAt !== undefined ? Math.max(0, live.finishedAt - live.startedAt) : undefined);

  const canStop =
    (live.active || live.waiting) &&
    typeof window !== 'undefined' &&
    Boolean(window.hypertask?.hyperBots?.stopRun);

  // If the run is finished with zero thoughts, tools, plan, or pending approvals, render nothing.
  const waitingTemplate = run.templatePicker && run.status === 'waiting_approval';
  if (!live.active && !live.waiting && !hasDetails && !hasPlan && !pendingApprovals.length && !waitingTemplate) {
    return null;
  }

  const liveStatusText = live.active ? live.liveStatus?.trim() || undefined : undefined;
  // What the bot waits for: an answer, a template choice or an approval. The header always names the bot.
  const waitingText = askingSecret
    ? tr('hyperBots.chat.awaitsAnswer')
    : waitingTemplate
      ? tr('hyperBots.chat.awaitsTemplate')
      : tr('hyperBots.chat.awaitsApproval');
  const headerLabel = (() => {
    if (live.active) {
      if (liveStatusText) return liveStatusText;
      if (live.thinking && !hasTools) return tr('hyperBots.cot.thinking');
      return tr('hyperBots.cot.working');
    }
    if (live.waiting) return waitingText;
    const dur = hyperAgentFormatDuration(elapsedMs);
    if (!hasTools && hasThoughts) return tr('hyperBots.cot.thoughtFor', { namedArgs: { duration: dur } });
    return tr('hyperBots.cot.workedFor', { namedArgs: { duration: dur } });
  })();

  const isBareStatus = (live.active || live.waiting) && !hasDetails && !hasPlan;
  const firstPending = pendingApprovals[0];

  return (
    <section
      className={cn('hb-cot-turn', live.active && 'is-active', live.waiting && 'is-waiting')}
      aria-label={tr('hyperBots.cot.activityRegion')}
      data-run-id={run.id}
      data-run-status={run.status}
    >
      <div className="hb-cot-l0">
        {(live.active || live.waiting) && <span className="hb-cot-l0__cover" aria-hidden="true" />}
        {isBareStatus ? (
          <span role="status" className="hb-cot-status">
            {live.active && <HyperBotSpinner size={14} tone="accent" />}
            {liveStatusText ? (
              <>
                {showBotName && <bdi className="hb-cot-actor">{botName}</bdi>}
                <span
                  className={cn('hb-cot-status-text', live.thinking && 'hb-cot-shimmer')}
                  dir="auto"
                  title={liveStatusText}
                >
                  {liveStatusText}
                </span>
                <span className="hb-cot-dur">{hyperAgentFormatDuration(elapsedMs, true)}</span>
              </>
            ) : (
              <span className={cn('hb-cot-status-text', live.active && live.thinking && 'hb-cot-shimmer')}>
                <bdi>{botName}</bdi>{' '}
                {askingSecret || live.waiting ? waitingText : tr('hyperBots.chat.working')}
              </span>
            )}
          </span>
        ) : (
          <button
            type="button"
            className="hb-cot-toggle hb-cot-toggle--l0"
            aria-expanded={open}
            data-open={open || undefined}
            onClick={() => setOpen(v => !v)}
          >
            {live.active && <HyperBotSpinner size={14} tone="accent" />}
            {(showBotName || (live.waiting && !live.active)) && <bdi className="hb-cot-actor">{botName}</bdi>}
            <span
              className={cn('hb-cot-label', live.active && live.thinking && 'hb-cot-shimmer')}
              dir={liveStatusText ? 'auto' : undefined}
              title={liveStatusText}
            >
              {headerLabel}
            </span>
            {live.active && (
              <span className="hb-cot-dur">{hyperAgentFormatDuration(elapsedMs, true)}</span>
            )}
            <ChevronRight size={12} aria-hidden="true" className="hb-cot-chevron hyper-mirror-icon" />
          </button>
        )}

        {hasPlan && (
          <button
            type="button"
            className="hb-cot-steps-pill"
            aria-expanded={planOpen}
            aria-label={tr('hyperBots.cot.togglePlan')}
            onClick={() => setPlanOpen(v => !v)}
          >
            <HyperStepProgressRing done={planDone} total={planTotal} active={live.active && planHasOpen} failed={planOutcome === 'failed'} />
            <span>{tr(planOutcome === 'failed' ? 'hyperAgent.plan.failedProgress' : 'hyperAgent.plan.stepsProgress', { namedArgs: { done: String(planDone), total: String(planTotal) } })}</span>
          </button>
        )}

        {live.retry && live.retry.retryAt > now && (
          <span role="status" className="hb-cot-retry">
            {tr('hyperBots.cot.retrying', { namedArgs: { attempt: String(live.retry.attempt), max: String(live.retry.max) } })}
          </span>
        )}

        {canStop && (
          <button
            type="button"
            className="hb-cot-stop"
            onClick={() => void window.hypertask.hyperBots.stopRun!({ runId: run.id })}
          >
            {tr('hyperBots.chat.stop')}
          </button>
        )}

        {firstPending && onReviewPending && (
          <button
            type="button"
            className="hb-cot-stop"
            onClick={() => onReviewPending(firstPending.id)}
          >
            {tr('hyperBots.message.review')}
          </button>
        )}
      </div>

      {hasPlan && planOpen && (
        <HyperAgentPlanCard
          plan={live.plan}
          variant="inline"
          open={planOpen}
          onToggle={setPlanOpen}
          outcome={planOutcome}
        />
      )}

      {open && hasDetails && (
        <div className="hb-cot-body">
          {segments.map(segment => {
            if (segment.kind === 'thought') {
              return <HyperBotThoughtBlock key={segment.id} thought={segment.thought} now={now} />;
            }
            if (segment.kind === 'tools') {
              return (
                <HyperBotToolGroup
                  key={segment.id}
                  tools={segment.tools}
                  approvalsById={approvalsById}
                  settings={settings}
                  botId={run.botId}
                  defaultOpen
                />
              );
            }
            return (
              <p key={segment.id} className="hb-cot-status-note">
                {segment.message}
              </p>
            );
          })}
        </div>
      )}

      {waitingTemplate && run.templatePicker && (
        <HyperBotTemplatePickerCard
          picker={run.templatePicker}
          botId={run.botId}
          botName={botName}
          runId={run.id}
        />
      )}

      {pendingApprovals.length > 0 && (
        <ol className="hb-cot-approvals" aria-label={tr('hyperBots.approval.toolsUsed')}>
          {hyperBotApprovalGroups(pendingApprovals).map(group => (
            <li
              key={group[0]!.id}
              className="hb-turn-tools__approval"
              id={group[0]!.turnId ? undefined : 'hyper-bot-request-' + group[0]!.id}
              tabIndex={-1}
            >
              <p className="hb-tool-waiting">{tr('hyperBots.approval.waitingForYou')}</p>
              <HyperBotTurnApproval
                approvals={group}
                settings={settings}
                deciding={deciding}
                onDecide={onDecide}
              />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
