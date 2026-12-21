import { hyperDecode, type HyperModel } from '@shared/HyperModels';
import { hyperKnownModelLimits } from '@shared/HyperModelLimits';
import type { HyperBotsToolSpec } from './HyperBotsStore';
import type { HyperAgentMessage, HyperAgentRunState } from './HyperAgentTypes';
import { hyperAgentEstimate } from './HyperAgentModel';

export interface HyperAgentWindow { contextWindow: number; maxOutputTokens: number; profileCap: number }
export function resolveHyperAgentWindow(modelId: string, model?: Pick<HyperModel, 'contextWindow' | 'maxOutputTokens'>, profileCap = 240000): HyperAgentWindow {
  const known = hyperKnownModelLimits(hyperDecode(modelId).id);
  return { contextWindow: model?.contextWindow ?? known.contextWindow, maxOutputTokens: model?.maxOutputTokens ?? known.maxOutputTokens, profileCap };
}

/** Meter the whole request, with calibration learned from consecutive measured deltas rather than schema size. */
export class HyperAgentTokenMeter {
  private calibration: number;
  private lastTotal?: number;
  private lastEstimate?: number;
  private samples: number[];
  constructor(state: HyperAgentRunState['usage'], private window: HyperAgentWindow) {
    this.calibration = state?.calibration ?? 1.2;
    this.lastTotal = state?.lastTotal; this.lastEstimate = state?.lastEstimate; this.samples = state?.samples ?? [];
  }
  estimateRequest(system: string, tools: HyperBotsToolSpec[], messages: readonly HyperAgentMessage[]) {
    return hyperAgentEstimate({ messages: [{ role: 'system', content: system }, ...messages.filter(m => m.role !== 'system')], tools });
  }
  record(serverInput: number | undefined, estimate: number) {
    if (serverInput === undefined || !Number.isFinite(serverInput) || serverInput < 0) return;
    if (this.lastTotal !== undefined && this.lastEstimate !== undefined && Math.abs(estimate - this.lastEstimate) >= 2000) {
      const ratio = (serverInput - this.lastTotal) / (estimate - this.lastEstimate);
      if (Number.isFinite(ratio) && ratio > 0) {
        this.samples.push(Math.max(0.8, Math.min(2.5, ratio))); this.samples = this.samples.slice(-9);
        const sorted = [...this.samples].sort((a, b) => a - b); this.calibration = sorted[Math.floor(sorted.length / 2)]!;
      }
    }
    this.lastTotal = serverInput; this.lastEstimate = estimate;
  }
  current(estimate: number) {
    return Math.max(0, Math.ceil(this.lastTotal !== undefined && this.lastEstimate !== undefined
      ? this.lastTotal + (estimate - this.lastEstimate) * this.calibration : estimate * this.calibration));
  }
  status(estimate: number) {
    const tokens = this.current(estimate), compactAt = Math.max(1024, Math.min(this.window.profileCap, this.window.contextWindow * 0.9 - 16000));
    const hardCap = this.window.contextWindow * 0.95;
    return { tokens, compactAt, hardCap, due: tokens >= compactAt, over: tokens >= hardCap };
  }
  reset() { this.lastTotal = undefined; this.lastEstimate = undefined; }
  setWindow(window: HyperAgentWindow) { this.window = window; }
  limits() { return this.window; }
  snapshot(): NonNullable<HyperAgentRunState['usage']> {
    return { calibration: this.calibration, ...(this.lastTotal !== undefined && { lastTotal: this.lastTotal }), ...(this.lastEstimate !== undefined && { lastEstimate: this.lastEstimate }), samples: this.samples };
  }
}
