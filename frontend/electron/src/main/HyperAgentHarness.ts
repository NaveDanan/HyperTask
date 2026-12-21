import type { HyperBotsEngine } from './HyperBotsEngine';
import type { HyperBotsChatMessage, HyperBotsToolCall, HyperBotsToolSpec } from './HyperBotsStore';
import { createHyperAgentModel, hyperAgentEstimate, hyperAgentOutputCap } from './HyperAgentModel';

/** Infrastructure faults require host recovery, not more model-generated edits. */
export class HyperAgentInfrastructureError extends Error {
  constructor(message: string) { super(message); this.name = 'HyperAgentInfrastructureError'; }
}

/** A profile owns its checkpoint and policies. Returning true advances; approval waits,
 * final answers and failures stop. Both chat and app goals use this scheduler. */
export async function hyperAgentLoop(advance: () => Promise<boolean | void>, signal: AbortSignal) {
  while (!signal.aborted && await advance()) signal.throwIfAborted();
}

export interface HyperAgentToolRegistry {
  specs(): HyperBotsToolSpec[];
  run(call: HyperBotsToolCall, signal: AbortSignal): Promise<unknown>;
}

/** Stateless model turn shared by checkpointed goals; transport handles routing,
 * images, endpoint errors and model effort identically for every profile. */
export async function hyperAgentTurn(engine: HyperBotsEngine, input: {
  model: string; messages: HyperBotsChatMessage[]; tools: HyperBotsToolSpec[];
}, signal: AbortSignal) {
  signal.throwIfAborted();
  const model = createHyperAgentModel(engine);
  const sampled = await model.sample({ ...input, toolChoice: 'auto', maxOutputTokens: hyperAgentOutputCap(hyperAgentEstimate(input)), reasoning: true, stream: false, timeoutMs: 300000 }, signal);
  if (sampled.finish === 'length' || sampled.finish === 'content_filter' || sampled.incomplete.length) throw new Error('The model response was incomplete.');
  const result = { message: sampled.message, finishReason: sampled.finish };
  signal.throwIfAborted();
  return result;
}
