import type { HyperAgentMessage, HyperAgentModelView, HyperAgentRunState } from './HyperAgentTypes';

export interface HyperAgentCheckpoint {
  /** Full durable history; authorization always reads this, never view(). */
  items(): readonly HyperAgentMessage[];
  view(): HyperAgentModelView;
  append(items: HyperAgentMessage[], state?: Partial<HyperAgentRunState>): Promise<void>;
  state(): HyperAgentRunState;
  setState(patch: Partial<HyperAgentRunState>): Promise<void>;
  compacted(entry: { throughIndex: number; replacement: HyperAgentMessage[]; summary: string }): Promise<void>;
}
export function hyperAgentInitialState(): HyperAgentRunState {
  return { steps: 0, activeMs: 0, inputTokens: 0, warned: {}, compactions: 0, resumeAttempts: 0, stopBlocks: 0,
    guards: { length: 0, empty: 0, fail: 0, repeats: {} }, injections: [] };
}

/** Same checkpoint contract as the journal-backed implementation; useful before disk ownership is attached. */
export class HyperAgentMemoryCheckpoint implements HyperAgentCheckpoint {
  private history: HyperAgentMessage[];
  private current: HyperAgentRunState;
  private projection?: { throughIndex: number; replacement: HyperAgentMessage[] };
  constructor(items: HyperAgentMessage[], state = hyperAgentInitialState()) { this.history = structuredClone(items); this.current = structuredClone(state); }
  items() { return this.history; }
  view() {
    return structuredClone(this.projection ? [...this.projection.replacement, ...this.history.slice(this.projection.throughIndex)] : this.history) as HyperAgentModelView;
  }
  state() { return structuredClone(this.current); }
  async append(items: HyperAgentMessage[], state?: Partial<HyperAgentRunState>) {
    this.history.push(...structuredClone(items)); if (state) await this.setState(state);
  }
  async setState(patch: Partial<HyperAgentRunState>) { Object.assign(this.current, structuredClone(patch)); }
  async compacted(entry: { throughIndex: number; replacement: HyperAgentMessage[]; summary: string }) {
    if (entry.throughIndex < 0 || entry.throughIndex > this.history.length) throw new Error('Invalid checkpoint boundary.');
    this.projection = { throughIndex: entry.throughIndex, replacement: structuredClone(entry.replacement) };
  }
}
