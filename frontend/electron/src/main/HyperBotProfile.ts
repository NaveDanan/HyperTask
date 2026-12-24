import { hyperAgentInitialState, type HyperAgentCheckpoint } from './HyperAgentCheckpoint';
import type { HyperAgentMessage, HyperAgentModelView, HyperAgentRunState } from './HyperAgentTypes';
import type { HyperBotsRun, HyperBotsStore } from './HyperBotsStore';
import type { HyperAgentProfile } from './HyperAgentProfile';

/** Bot policies are supplied by the runtime; the agent runner alone owns turn scheduling. */
export function createHyperBotProfile(input: Omit<HyperAgentProfile<void>, 'id' | 'budgets' | 'toolChoice' | 'onStop' | 'report'> & { stepLimit: number }): HyperAgentProfile<void> {
  const { stepLimit, ...hooks } = input;
  return { id: 'hyper-bot', budgets: () => ({ steps: stepLimit, callsPerStep: 16, activeMs: 60 * 60 * 1000, inputTokens: 6000000, maxCompactions: 4, stopBlocks: 2 }),
    toolChoice: kind => kind === 'wrapUp' ? 'none' : 'auto', onStop: async () => ({ accept: true }),
    report: (_ctx, state) => hyperBotLimitText(state.wrapUp), ...hooks };
}

/** Why a bot run ended early, in plain words. Hyper-Bot chat has no Continue control, so it never asks to continue. */
export function hyperBotLimitText(limit: HyperAgentRunState['wrapUp']): string {
  if (limit === 'guard') return 'The run stopped because its recent steps kept failing or repeating the same call.';
  if (limit === 'time') return 'The run stopped because it reached its time limit.';
  if (limit === 'steps') return 'The run stopped because it reached its step limit.';
  return 'The run stopped because it reached the limit on how much text it may send to the model.';
}

/** The bot's full transcript stays in its existing atomic store and remains the only
 * approval/provenance source. Reasoning and compacted projections are process-local. */
export class HyperBotCheckpoint implements HyperAgentCheckpoint {
  private projection?: { throughIndex: number; replacement: HyperAgentMessage[] };
  private reasoning = new Map<number, HyperAgentMessage['reasoning']>();
  constructor(private readonly current: () => HyperBotsRun, private readonly save: (patch: Parameters<HyperBotsStore['updateRun']>[1]) => void) {}
  items() { return this.current().transcript.map((message, index) => ({ ...message, ...(this.reasoning.has(index) && { reasoning: this.reasoning.get(index) }) })); }
  view() { const items = this.items(); return structuredClone(this.projection ? [...this.projection.replacement, ...items.slice(this.projection.throughIndex)] : items) as HyperAgentModelView; }
  state() {
    const run = this.current();
    return { ...hyperAgentInitialState(), ...structuredClone(run.agentState), steps: run.steps,
      workPlan: run.workPlan, planReminder: run.planReminder, openPlanNoticed: run.openPlanNoticed, toolSteps: run.planToolSteps };
  }
  async append(items: HyperAgentMessage[], state?: Partial<HyperAgentRunState>) {
    const run = this.current(), offset = run.transcript.length;
    const durable = items.map((message, index) => {
      if (message.reasoning) this.reasoning.set(offset + index, message.reasoning);
      // Never persist encrypted reasoning, retrieved preferences or attachment image copies in state.json.
      const { reasoning: _reasoning, ref: _ref, ...entry } = message;
      if (entry.role === 'assistant' && entry.tool_calls) entry.tool_calls = entry.tool_calls.map(call => call.function.arguments.length > 65536 ? { ...call, function: { ...call.function, arguments: JSON.stringify('arguments too large') } } : call);
      return entry;
    });
    this.save({ transcript: [...run.transcript, ...durable], ...(state && this.patch(state)) });
  }
  private patch(state: Partial<HyperAgentRunState>) {
    const merged = { ...this.state(), ...structuredClone(state) };
    return { agentState: merged, steps: merged.steps, workPlan: merged.workPlan, planReminder: merged.planReminder,
      openPlanNoticed: merged.openPlanNoticed, planToolSteps: merged.toolSteps };
  }
  async setState(state: Partial<HyperAgentRunState>) { this.save(this.patch(state)); }
  async compacted(entry: { throughIndex: number; replacement: HyperAgentMessage[]; summary: string }) {
    if (entry.throughIndex < 0 || entry.throughIndex > this.current().transcript.length) throw new Error('Invalid checkpoint boundary.');
    this.projection = { throughIndex: entry.throughIndex, replacement: structuredClone(entry.replacement) };
  }
}
