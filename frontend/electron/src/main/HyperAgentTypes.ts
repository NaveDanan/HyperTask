import type { HyperBotsChatMessage } from './HyperBotsStore';
import type { HyperAgentPlan } from '@shared/HyperAgent';

export type HyperAgentMessage = HyperBotsChatMessage & { ref?: string; incomplete?: string[]; reasoning?: HyperAgentReasoning };
declare const HyperAgentModelViewBrand: unique symbol;
/** Model projections can be compacted; authorization helpers accept only full durable history. */
export type HyperAgentModelView = HyperAgentMessage[] & { readonly [HyperAgentModelViewBrand]: true };
export type HyperAgentFullHistory = readonly HyperBotsChatMessage[] & { readonly [HyperAgentModelViewBrand]?: never };
export type HyperAgentReasoning =
  | { model: string; kind: 'responses'; items: unknown[] }
  | { model: string; kind: 'chat'; fields: Record<string, unknown> };
export type HyperAgentScope = { kind: 'bot-run'; id: string; roomId: string; botId: string } | { kind: 'app-build'; id: string };
export interface HyperAgentBudgets {
  steps: number; callsPerStep: number; activeMs: number; inputTokens: number; maxCompactions: number; stopBlocks: number;
}
export type HyperAgentInjection = { kind: 'notice'; key: string; text: string } | { kind: 'owner-note'; title: string; text: string };
export interface HyperAgentRunState {
  steps: number; activeMs: number; inputTokens: number; wrapUp?: 'steps' | 'time' | 'tokens' | 'guard' | 'context';
  warned: { steps?: boolean; tokens?: boolean; context?: boolean };
  compactions: number; resumeAttempts: number; stopBlocks: number; judged?: boolean;
  guards: { length: number; empty: number; fail: number; repeats: Record<string, { n: number; out: string; token: string }> };
  injections: HyperAgentInjection[];
  usage?: { lastTotal?: number; lastEstimate?: number; calibration: number; samples?: number[] };
  phases?: Record<string, { steps: number; calls: number; activeMs: number; inputTokens: number }>;
  workPlan?: HyperAgentPlan; planReminder?: true; openPlanNoticed?: true; toolSteps?: number;
}
export type HyperAgentOutcome =
  | { kind: 'final'; text: string }
  | { kind: 'waiting'; reason: 'approval' | 'secret' | 'template' }
  | { kind: 'budget'; text: string; limit: NonNullable<HyperAgentRunState['wrapUp']> }
  | { kind: 'stopped' }
  | { kind: 'failed'; error: string };
export class HyperAgentToolError extends Error {
  constructor(readonly kind: 'respond' | 'blocked' | 'declined' | 'aborted' | 'unknown' | 'fatal', message: string, readonly hint?: string) {
    super(message); this.name = 'HyperAgentToolError';
  }
}
