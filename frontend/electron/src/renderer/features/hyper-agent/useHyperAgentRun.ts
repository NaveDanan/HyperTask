import { useEffect, useMemo, useState } from 'react';
import type {
  HyperAgentEvent,
  HyperAgentPlan,
  HyperAgentScope,
  HyperAgentTraceEntry,
  HyperAgentTraceToolStatus,
} from '@shared/HyperAgent';
import type { HyperBotsApproval, HyperBotsRunSummary } from '@shared/HyperBots';

export interface HyperAgentLiveThought {
  id: string;
  step: number;
  text: string;
  streaming: boolean;
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
}

export interface HyperAgentLiveTool {
  id: string;
  callId?: string;
  approvalId?: string;
  step: number;
  tool: string;
  title?: string;
  target?: string;
  args?: Record<string, unknown>;
  status: HyperAgentTraceToolStatus;
  error?: string;
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
}

export type HyperAgentTimelineItem =
  | { kind: 'thought'; id: string; thought: HyperAgentLiveThought }
  | { kind: 'tool'; id: string; tool: HyperAgentLiveTool }
  | { kind: 'plan'; id: string; step: number; plan: HyperAgentPlan; at: number }
  | { kind: 'status'; id: string; step?: number; message: string; at: number };

export interface HyperAgentLiveRun {
  active: boolean;
  waiting: boolean;
  thinking: boolean;
  liveStatus?: string;
  livePhase?: 'active' | 'waiting' | 'finished';
  step: number;
  maxSteps?: number;
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
  plan?: HyperAgentPlan;
  items: HyperAgentTimelineItem[];
  retry?: { attempt: number; max: number; retryAt: number; reason: string };
}

/** Formats elapsed durations in Antigravity's concise tabular style: "14s", "1m", "6m". */
export function hyperAgentFormatDuration(ms: number | undefined, live = false): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return live ? '1s' : '<1s';
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 1) return live ? '1s' : '<1s';
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.round(totalSeconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

function approvalToToolStatus(status: HyperBotsApproval['status']): HyperAgentTraceToolStatus {
  if (status === 'done') return 'done';
  if (status === 'denied' || status === 'skipped') return 'denied';
  if (status === 'failed' || status === 'unknown') return 'failed';
  return 'running';
}

function asArgsRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function traceToItems(trace: readonly HyperAgentTraceEntry[] | undefined, runActive: boolean): HyperAgentTimelineItem[] {
  if (!trace?.length) return [];
  const items: HyperAgentTimelineItem[] = [];
  for (const entry of trace) {
    if (entry.kind === 'thought') {
      items.push({
        kind: 'thought',
        id: entry.id,
        thought: {
          id: entry.id,
          step: entry.step,
          text: entry.text,
          streaming: runActive && entry.finishedAt === undefined && entry.durationMs === undefined,
          startedAt: entry.startedAt,
          finishedAt: entry.finishedAt,
          durationMs: entry.durationMs,
        },
      });
    } else if (entry.kind === 'tool') {
      items.push({
        kind: 'tool',
        id: entry.id,
        tool: {
          id: entry.id,
          callId: entry.callId,
          approvalId: entry.approvalId,
          step: entry.step,
          tool: entry.tool,
          title: entry.title,
          target: entry.target,
          args: entry.args,
          status: entry.status,
          error: entry.error,
          startedAt: entry.startedAt,
          finishedAt: entry.finishedAt,
          durationMs: entry.durationMs,
        },
      });
    } else if (entry.kind === 'plan') {
      items.push({ kind: 'plan', id: entry.id, step: entry.step, plan: entry.plan, at: entry.at });
    } else if (entry.kind === 'status') {
      items.push({ kind: 'status', id: entry.id, step: entry.step, message: entry.message, at: entry.at });
    }
  }
  return items;
}

function parseTimestamp(iso: string | undefined): number | undefined {
  if (!iso) return undefined;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function initialRunState(run: HyperBotsRunSummary | undefined): HyperAgentLiveRun {
  const active = run ? run.status === 'queued' || run.status === 'running' : false;
  const waiting = run ? run.status === 'waiting_approval' : false;
  const startedAt = run?.startedAt ?? parseTimestamp(run?.createdAt);
  const finishedAt = run?.finishedAt ?? (!active && !waiting ? parseTimestamp(run?.updatedAt) : undefined);
  const durationMs =
    run?.durationMs ?? (startedAt !== undefined && finishedAt !== undefined ? Math.max(0, finishedAt - startedAt) : undefined);
  const items = traceToItems(run?.trace, active);
  const thinking = active && items.some(item => item.kind === 'thought' && item.thought.streaming);
  return {
    active,
    waiting,
    thinking,
    step: run?.steps ?? 0,
    startedAt,
    finishedAt,
    durationMs,
    plan: run?.workPlan,
    items,
  };
}

function applyAgentEvent(state: HyperAgentLiveRun, event: HyperAgentEvent): HyperAgentLiveRun {
  const at = event.at || Date.now();
  switch (event.kind) {
    case 'run.started':
      return {
        ...state,
        active: true,
        waiting: false,
        liveStatus: undefined,
        livePhase: 'active',
        maxSteps: event.maxSteps,
        startedAt: state.startedAt ?? at,
        retry: undefined,
      };
    case 'step.started':
      return {
        ...state,
        active: true,
        waiting: false,
        livePhase: 'active',
        step: event.step,
        maxSteps: event.maxSteps,
        startedAt: state.startedAt ?? at,
        retry: undefined,
      };
    case 'thought.started': {
      const existing = state.items.findIndex(item => item.kind === 'thought' && item.id === event.thoughtId);
      const items = [...state.items];
      if (existing >= 0) {
        const current = items[existing]!;
        if (current.kind === 'thought') {
          items[existing] = { ...current, thought: { ...current.thought, streaming: true } };
        }
      } else {
        items.push({
          kind: 'thought',
          id: event.thoughtId,
          thought: { id: event.thoughtId, step: event.step, text: '', streaming: true, startedAt: at },
        });
      }
      return { ...state, active: true, waiting: false, livePhase: 'active', thinking: true, step: Math.max(state.step, event.step), startedAt: state.startedAt ?? at, items };
    }
    case 'thought.delta': {
      const existing = state.items.findIndex(item => item.kind === 'thought' && item.id === event.thoughtId);
      const items = [...state.items];
      if (existing >= 0) {
        const current = items[existing]!;
        if (current.kind === 'thought') {
          items[existing] = {
            ...current,
            thought: { ...current.thought, text: current.thought.text + event.text, streaming: true },
          };
        }
      } else {
        items.push({
          kind: 'thought',
          id: event.thoughtId,
          thought: { id: event.thoughtId, step: event.step, text: event.text, streaming: true, startedAt: at },
        });
      }
      return { ...state, active: true, waiting: false, livePhase: 'active', thinking: true, step: Math.max(state.step, event.step), startedAt: state.startedAt ?? at, items };
    }
    case 'thought.completed': {
      const existing = state.items.findIndex(item => item.kind === 'thought' && item.id === event.thoughtId);
      const items = [...state.items];
      const nextThought: HyperAgentLiveThought = {
        id: event.thoughtId,
        step: event.step,
        text: event.text,
        streaming: false,
        startedAt: existing >= 0 && items[existing]!.kind === 'thought' ? items[existing]!.thought.startedAt : Math.max(0, at - event.durationMs),
        finishedAt: at,
        durationMs: event.durationMs,
      };
      if (existing >= 0) items[existing] = { kind: 'thought', id: event.thoughtId, thought: nextThought };
      else if (event.text.trim()) items.push({ kind: 'thought', id: event.thoughtId, thought: nextThought });
      const stillThinking = items.some(item => item.kind === 'thought' && item.thought.streaming);
      return { ...state, thinking: stillThinking, items };
    }
    case 'note': {
      const trimmed = event.text.trim();
      if (!trimmed) return state;
      const items = [...state.items];
      const last = items.at(-1);
      if (last?.kind === 'thought') {
        const existingText = last.thought.text.trim();
        if (existingText === trimmed || existingText.endsWith(trimmed)) return state;
      }
      if (last?.kind === 'thought' && last.thought.streaming) {
        items[items.length - 1] = {
          ...last,
          thought: { ...last.thought, text: last.thought.text ? `${last.thought.text}\n${trimmed}` : trimmed },
        };
      } else {
        const id = `note-${event.seq}`;
        items.push({
          kind: 'thought',
          id,
          thought: { id, step: Math.max(1, state.step), text: trimmed, streaming: state.active, startedAt: at },
        });
      }
      return { ...state, active: true, thinking: true, startedAt: state.startedAt ?? at, items };
    }
    case 'plan.updated': {
      const plan = !state.plan || event.plan.updatedAt >= state.plan.updatedAt ? event.plan : state.plan;
      const items = state.items.map(item =>
        item.kind === 'thought' && item.thought.streaming
          ? { ...item, thought: { ...item.thought, streaming: false, finishedAt: at, durationMs: Math.max(0, at - item.thought.startedAt) } }
          : item,
      );
      return { ...state, plan, thinking: false, items };
    }
    case 'status.updated': {
      const text = event.text.trim();
      if (!text || !state.active || state.waiting) return state;
      return { ...state, liveStatus: text };
    }
    case 'tool.started': {
      const items = state.items.map(item =>
        item.kind === 'thought' && item.thought.streaming
          ? { ...item, thought: { ...item.thought, streaming: false, finishedAt: at, durationMs: Math.max(0, at - item.thought.startedAt) } }
          : item,
      );
      const matchIndex = items.findIndex(
        item =>
          item.kind === 'tool' &&
          ((event.callId && item.tool.callId === event.callId) || (event.approvalId && item.tool.approvalId === event.approvalId)),
      );
      const entry: HyperAgentLiveTool = {
        id: event.approvalId ?? event.callId ?? `tool-${event.seq}`,
        callId: event.callId,
        approvalId: event.approvalId,
        step: event.step ?? Math.max(1, state.step),
        tool: event.tool,
        title: event.title,
        target: event.target,
        args: event.args,
        status: 'running',
        startedAt: at,
      };
      if (matchIndex >= 0) items[matchIndex] = { kind: 'tool', id: items[matchIndex]!.id, tool: { ...(items[matchIndex] as { tool: HyperAgentLiveTool }).tool, ...entry } };
      else items.push({ kind: 'tool', id: entry.id, tool: entry });
      return { ...state, active: true, waiting: false, livePhase: 'active', thinking: false, startedAt: state.startedAt ?? at, items };
    }
    case 'tool.completed': {
      const items = [...state.items];
      const matchIndex = items.findIndex(
        item =>
          item.kind === 'tool' &&
          ((event.callId && item.tool.callId === event.callId) || (event.approvalId && item.tool.approvalId === event.approvalId)),
      );
      if (matchIndex >= 0) {
        const current = items[matchIndex]!;
        if (current.kind === 'tool') {
          items[matchIndex] = {
            ...current,
            tool: {
              ...current.tool,
              status: event.ok ? 'done' : 'failed',
              target: event.target ?? current.tool.target,
              error: event.error ?? current.tool.error,
              finishedAt: at,
              durationMs: event.durationMs ?? Math.max(0, at - current.tool.startedAt),
            },
          };
        }
      }
      return { ...state, items };
    }
    case 'retry.scheduled':
      return {
        ...state,
        retry: { attempt: event.attempt, max: event.max, retryAt: event.retryAt, reason: event.reason },
      };
    case 'context.compacted':
      return {
        ...state,
        items: [
          ...state.items,
          { kind: 'status', id: `compact-${event.seq}`, step: state.step, message: 'Compacted context', at },
        ],
      };
    case 'run.waiting':
      return { ...state, active: false, waiting: true, liveStatus: undefined, livePhase: 'waiting', thinking: false };
    case 'run.resumed':
      return { ...state, active: true, waiting: false, livePhase: 'active' };
    case 'run.finished': {
      const finishedAt = at;
      const items = state.items.map(item => {
        if (item.kind === 'thought' && item.thought.streaming) {
          return {
            ...item,
            thought: { ...item.thought, streaming: false, finishedAt, durationMs: Math.max(0, finishedAt - item.thought.startedAt) },
          };
        }
        if (item.kind === 'tool' && item.tool.status === 'running') {
          return {
            ...item,
            tool: {
              ...item.tool,
              status: event.outcome === 'failed' ? ('failed' as const) : ('done' as const),
              finishedAt,
              durationMs: Math.max(0, finishedAt - item.tool.startedAt),
            },
          };
        }
        return item;
      });
      return {
        ...state,
        active: false,
        waiting: event.outcome === 'waiting',
        liveStatus: undefined,
        livePhase: event.outcome === 'waiting' ? 'waiting' : 'finished',
        thinking: false,
        finishedAt,
        durationMs: state.startedAt !== undefined ? Math.max(0, finishedAt - state.startedAt) : state.durationMs,
        retry: undefined,
        items,
      };
    }
    default:
      return state;
  }
}

/** Merges persisted snapshot data (trace, workPlan, approvals) with live streaming events without duplicating steps. */
function mergeWithSnapshot(
  live: HyperAgentLiveRun,
  run: HyperBotsRunSummary | undefined,
  approvals: readonly HyperBotsApproval[],
): HyperAgentLiveRun {
  const snapshotTerminal = run ? run.status === 'done' || run.status === 'failed' : false;
  const active = snapshotTerminal
    ? false
    : live.livePhase === 'finished' || live.livePhase === 'waiting'
      ? false
      : live.livePhase === 'active'
        ? true
        : run
          ? run.status === 'queued' || run.status === 'running'
          : live.active;
  const waiting = snapshotTerminal
    ? false
    : live.livePhase === 'waiting'
      ? true
      : live.livePhase === 'finished' || live.livePhase === 'active'
        ? false
        : run
          ? run.status === 'waiting_approval'
          : live.waiting;
  const startedAt = run?.startedAt ?? live.startedAt ?? parseTimestamp(run?.createdAt);
  const finishedAt = !active && !waiting ? (run?.finishedAt ?? live.finishedAt ?? parseTimestamp(run?.updatedAt)) : undefined;
  const durationMs =
    run?.durationMs ??
    (finishedAt !== undefined && startedAt !== undefined ? Math.max(0, finishedAt - startedAt) : live.durationMs);
  const plan =
    run?.workPlan && (!live.plan || run.workPlan.updatedAt >= live.plan.updatedAt) ? run.workPlan : live.plan;

  // Start from live items when present, or persisted trace when hydrated from snapshot.
  const baseItems: HyperAgentTimelineItem[] = live.items.length
    ? live.items.map(item => {
        if (!active && item.kind === 'thought' && item.thought.streaming) {
          const end = finishedAt ?? Date.now();
          return {
            ...item,
            thought: {
              ...item.thought,
              streaming: false,
              finishedAt: end,
              durationMs: item.thought.durationMs ?? Math.max(0, end - item.thought.startedAt),
            },
          };
        }
        return item;
      })
    : traceToItems(run?.trace, active);

  // Merge any persisted trace entries missing from live state (e.g. if opened mid-run or after reconnect).
  if (live.items.length && run?.trace?.length) {
    const persisted = traceToItems(run.trace, active);
    for (const entry of persisted) {
      const exists = baseItems.some(
        existing =>
          existing.kind === entry.kind &&
          (existing.id === entry.id ||
            (existing.kind === 'tool' &&
              entry.kind === 'tool' &&
              ((existing.tool.callId && existing.tool.callId === entry.tool.callId) ||
                (existing.tool.approvalId && existing.tool.approvalId === entry.tool.approvalId)))),
      );
      if (!exists) baseItems.push(entry);
    }
  }

  // Reconcile decided / executing approvals into timeline tool rows (so snapshot-driven tool updates & legacy runs work).
  const merged = [...baseItems];
  for (const approval of approvals) {
    if (approval.status === 'pending') continue;
    const status = approvalToToolStatus(approval.status);
    const approvalStart = parseTimestamp(approval.createdAt) ?? startedAt ?? Date.now();
    const approvalEnd = approval.status !== 'executing' && approval.status !== 'approved' ? parseTimestamp(approval.updatedAt) : undefined;
    const matchIndex = merged.findIndex(
      item =>
        item.kind === 'tool' &&
        (item.tool.approvalId === approval.id ||
          (approval.toolCallId && item.tool.callId === approval.toolCallId)),
    );
    if (matchIndex >= 0) {
      const current = merged[matchIndex]!;
      if (current.kind === 'tool') {
        merged[matchIndex] = {
          ...current,
          tool: {
            ...current.tool,
            approvalId: approval.id,
            callId: current.tool.callId ?? approval.toolCallId,
            title: approval.summary || current.tool.title,
            args: current.tool.args ?? asArgsRecord(approval.args),
            status,
            error: approval.error ?? current.tool.error,
            finishedAt: current.tool.finishedAt ?? approvalEnd,
            durationMs:
              current.tool.durationMs ??
              (approvalEnd !== undefined ? Math.max(0, approvalEnd - current.tool.startedAt) : undefined),
          },
        };
      }
    } else {
      merged.push({
        kind: 'tool',
        id: approval.id,
        tool: {
          id: approval.id,
          callId: approval.toolCallId,
          approvalId: approval.id,
          step: Math.max(1, run?.steps ?? live.step ?? 1),
          tool: approval.tool,
          title: approval.summary,
          args: asArgsRecord(approval.args),
          status,
          error: approval.error ?? undefined,
          startedAt: approvalStart,
          finishedAt: approvalEnd,
          durationMs: approvalEnd !== undefined ? Math.max(0, approvalEnd - approvalStart) : undefined,
        },
      });
    }
  }

  const thinking = active && live.thinking && !merged.some(item => item.kind === 'tool' && item.tool.status === 'running');
  return {
    ...live,
    active,
    waiting,
    thinking,
    liveStatus: active ? live.liveStatus : undefined,
    step: Math.max(live.step, run?.steps ?? 0),
    startedAt,
    finishedAt,
    durationMs,
    plan,
    items: merged,
  };
}

/** Subscribes to live HyperAgent events for one bot run and reconciles them with persisted run snapshot + approvals. */
export function useHyperAgentRun(
  scope: Extract<HyperAgentScope, { kind: 'bot-run' }> | undefined,
  run: HyperBotsRunSummary | undefined,
  approvals: readonly HyperBotsApproval[] = [],
): HyperAgentLiveRun {
  const [live, setLive] = useState<HyperAgentLiveRun>(() => initialRunState(run));

  useEffect(() => {
    setLive(initialRunState(run));
    if (!scope || typeof window === 'undefined') return;
    return window.hypertask?.hyperBots?.onEvent?.(event => {
      if (event.type === 'agent' && event.runId === scope.id && event.roomId === scope.roomId) {
        setLive(previous => applyAgentEvent(previous, event.event));
      }
    });
    // A scope is an identity, not a new subscription on every parent render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope?.kind, scope?.id, scope?.roomId]);

  return useMemo(() => mergeWithSnapshot(live, run, approvals), [live, run, approvals]);
}

/** Live plans update locally; high-frequency agent events do not reload a bot snapshot. */
export function useHyperAgentPlan(scope: HyperAgentScope | undefined, initial?: HyperAgentPlan) {
  const [plan, setPlan] = useState(initial);
  useEffect(() => {
    setPlan(previous => (!previous || (initial && initial.updatedAt >= previous.updatedAt) ? initial : previous));
  }, [initial]);
  useEffect(() => {
    setPlan(initial);
    if (!scope || typeof window === 'undefined') return;
    const receive = (next: HyperAgentPlan) =>
      setPlan(current => (!current || next.updatedAt >= current.updatedAt ? next : current));
    if (scope.kind === 'bot-run') {
      return window.hypertask?.hyperBots?.onEvent?.(event => {
        if (event.type === 'agent' && event.runId === scope.id && event.roomId === scope.roomId && event.event.kind === 'plan.updated') {
          receive(event.event.plan);
        }
      });
    }
    return window.hypertask?.hyperApps?.onProgress?.(update => {
      if (update.id === scope.id && update.event?.kind === 'plan.updated') receive(update.event.plan);
    });
    // A scope is an identity, not a new subscription on every parent render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope?.kind, scope?.id]);
  return plan;
}
