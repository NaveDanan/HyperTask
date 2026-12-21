import type { HyperBotsToolCall, HyperBotsToolSpec } from './HyperBotsStore';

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
