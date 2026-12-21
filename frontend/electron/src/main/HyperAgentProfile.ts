import type { HyperAgentEventSink } from '@shared/HyperAgent';
import type { HyperBotsToolCall, HyperBotsToolSpec } from './HyperBotsStore';
import type { HyperAgentModel, HyperAgentSampleInput } from './HyperAgentModel';
import type { HyperAgentBudgets, HyperAgentInjection, HyperAgentMessage, HyperAgentOutcome, HyperAgentRunState } from './HyperAgentTypes';

export interface HyperAgentProfile<C> {
  readonly id: 'hyper-bot' | 'hyper-apps';
  budgets(ctx: C): HyperAgentBudgets;
  /** Optional phase limits are independent of the overall task budget. */
  phase?(ctx: C): { id: string; budgets: Partial<HyperAgentBudgets> & { calls?: number } };
  system(ctx: C, state: HyperAgentRunState): Promise<string>;
  /** Keep schema order stable within a phase. Eligibility is also checked at dispatch. */
  tools(ctx: C, state: HyperAgentRunState): Promise<HyperBotsToolSpec[]>;
  /** Ephemeral attachments/preferences enter model requests and token estimates, never durable history. */
  projectView?(ctx: C, view: readonly HyperAgentMessage[]): HyperAgentMessage[];
  toolChoice(kind: 'normal' | 'wrapUp', ctx: C): HyperAgentSampleInput['toolChoice'];
  endsTurnTool?: string;
  dispatch(calls: HyperBotsToolCall[], ctx: C, step: { wrapUp: boolean; signal: AbortSignal; events: HyperAgentEventSink; state: HyperAgentRunState }):
    Promise<{ outputs: HyperAgentMessage[] } | { waiting: 'approval' | 'secret' | 'template' }>;
  stateToken(ctx: C): string;
  beforePass?(ctx: C, state: HyperAgentRunState): Promise<HyperAgentOutcome | void>;
  onStop(ctx: C, state: HyperAgentRunState, final: string): Promise<{ accept: true } | { accept: false; update: HyperAgentInjection }>;
  finished?(ctx: C): boolean;
  finalText?(ctx: C): string;
  report(ctx: C, state: HyperAgentRunState): string;
  /** Runs only after every tool call has an output. Return model-only image/prose changes or a screenshot hand-back. */
  afterTools?(ctx: C, input: { calls: HyperBotsToolCall[]; outputs: HyperAgentMessage[]; view: HyperAgentMessage[]; model: HyperAgentModel; signal: AbortSignal }):
    Promise<{ view?: HyperAgentMessage[]; append?: HyperAgentMessage[]; wrapUp?: 'guard'; note?: string } | void>;
  compaction?: { addendum: string; pinned(ctx: C, state: HyperAgentRunState): string[]; ownerItems(items: readonly HyperAgentMessage[]): HyperAgentMessage[] };
  maxArgs?: number;
  outputTokens?: number;
  timeoutMs?: number;
}
