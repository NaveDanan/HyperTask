export type HyperAgentScope = { kind: 'bot-run'; id: string; roomId: string; botId: string } | { kind: 'app-build'; id: string };
export type HyperAgentPlanStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled';
export interface HyperAgentPlan { explanation?: string; plan: Array<{ step: string; status: HyperAgentPlanStatus }>; updatedAt: string }
export type HyperAgentTraceToolStatus = 'running' | 'done' | 'failed' | 'denied';
export type HyperAgentTraceEntry =
  | { kind: 'thought'; id: string; step: number; text: string; startedAt: number; finishedAt?: number; durationMs?: number }
  | {
      kind: 'tool';
      id: string;
      step: number;
      callId?: string;
      approvalId?: string;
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
  | { kind: 'plan'; id: string; step: number; plan: HyperAgentPlan; at: number }
  | { kind: 'status'; id: string; step?: number; message: string; at: number };
export type HyperAgentEventPayload =
  | { kind: 'run.started'; maxSteps: number; resumed: boolean; continues?: string }
  | { kind: 'step.started'; step: number; maxSteps: number; inputTokens: number; tokenBudget: number }
  | { kind: 'note'; text: string }
  | { kind: 'thought.started'; step: number; thoughtId: string; label?: string }
  | { kind: 'thought.delta'; step: number; thoughtId: string; text: string }
  | { kind: 'thought.completed'; step: number; thoughtId: string; text: string; durationMs: number }
  | { kind: 'plan.updated'; plan: HyperAgentPlan }
  /** A live one-line description of the current activity, written by the run's own model (or a local fallback). */
  | { kind: 'status.updated'; text: string; step?: number; source?: 'model' | 'fallback' }
  | {
      kind: 'tool.started';
      callId: string;
      tool: string;
      title: string;
      step?: number;
      approvalId?: string;
      target?: string;
      args?: Record<string, unknown>;
    }
  | {
      kind: 'tool.completed';
      callId: string;
      ok: boolean;
      truncated?: boolean;
      verified?: boolean | 'n/a';
      step?: number;
      approvalId?: string;
      target?: string;
      durationMs?: number;
      error?: string;
    }
  | { kind: 'retry.scheduled'; attempt: number; max: number; retryAt: number; reason: 'rate' | 'server' | 'connection' | 'timeout' }
  | { kind: 'guard'; guard: 'repeat' | 'failing' | 'steps' | 'tokens' | 'time' | 'length' | 'empty' | 'filter' }
  | { kind: 'context.compacted'; beforeTokens: number; afterTokens: number; reason: 'auto' | 'overflow' }
  | { kind: 'check'; mode: 'load' | 'interact'; clean: boolean; errors: number; warnings: number }
  | { kind: 'run.waiting'; reason: 'approval' | 'secret' | 'template' }
  | { kind: 'run.resumed'; attempt: number }
  | { kind: 'run.finished'; outcome: 'final' | 'waiting' | 'budget' | 'stopped' | 'failed'; error?: string };
export type HyperAgentEvent = { seq: number; at: number; scope: HyperAgentScope } & HyperAgentEventPayload;
export type HyperAgentEventSink = (event: HyperAgentEventPayload) => void;
export const HyperAgentChannel = { stop: 'hyper-agent:stop', continue: 'hyper-agent:continue' } as const;
