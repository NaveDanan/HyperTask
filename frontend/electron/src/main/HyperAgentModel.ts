import { performance } from 'node:perf_hooks';
import type { HyperBotsAssistantMessage, HyperBotsEngine } from './HyperBotsEngine';
import type { HyperBotsChatMessage, HyperBotsToolSpec } from './HyperBotsStore';
import type { HyperAgentReasoning } from './HyperAgentTypes';
import { classifyHyperAgentError, waitHyperAgentRetry } from './HyperAgentRetry';
import { HYPER_AGENT_MAX_OUTPUT, HYPER_AGENT_MIN_OUTPUT } from './HyperAgentLimits';
import { hyperKnownModelLimits } from '@shared/HyperModelLimits';
import { hyperDecode } from '@shared/HyperModels';

export interface HyperAgentSampleInput {
  model: string; messages: HyperBotsChatMessage[]; tools: HyperBotsToolSpec[];
  toolChoice: 'auto' | 'required' | 'none' | { name: string }; maxOutputTokens: number;
  reasoning: boolean; stream: boolean; effort?: string; timeoutMs?: number;
  /** With reasoning false: also turn off the provider's own default reasoning where the host takes that (OpenRouter). */
  reasoningOff?: boolean;
  onDelta?(text: string): void;
  onThoughtDelta?(text: string): void;
}
export interface HyperAgentSample {
  message: HyperBotsAssistantMessage;
  finish: 'stop' | 'tool_calls' | 'length' | 'content_filter' | 'empty'; incomplete: string[];
  usage?: { input: number; cachedInput?: number; output: number; images?: number };
  reasoning?: HyperAgentReasoning;
  /** Visible provider reasoning summary (Responses reasoning.summary / Chat reasoning_content), never encrypted state. */
  thought?: string;
  vision?: boolean;
  activeMs?: number;
}
export interface HyperAgentModel {
  limits?(modelId: string): Promise<{ contextWindow: number; maxOutputTokens: number; vision?: boolean }>;
  sample(input: HyperAgentSampleInput, signal: AbortSignal): Promise<HyperAgentSample>;
  /** A fresh request for a spec or visual reviewer. It never enters the builder's checkpoint. */
  sideTurn(input: HyperAgentSampleInput, signal: AbortSignal): Promise<HyperAgentSample>;
}
export function hyperAgentOutputCap(inputTokens: number, window = 200_000, modelCap = HYPER_AGENT_MAX_OUTPUT) {
  return Math.floor(Math.max(HYPER_AGENT_MIN_OUTPUT, Math.min(modelCap, window - inputTokens * 1.15 - window * 0.01)));
}
export function hyperAgentEstimate(input: { messages: HyperBotsChatMessage[]; tools: HyperBotsToolSpec[] }) {
  return Math.ceil(Buffer.byteLength(JSON.stringify({ tools: input.tools, messages: input.messages.map(m => m.role === 'user' ? { ...m, images: undefined } : m) })) / 4)
    + input.messages.reduce((n, m) => n + (m.role === 'user' ? (m.images?.length ?? 0) * 1844 : 0), 0);
}

/** Retries surround sampling only; completed tool calls can never be repeated here. */
export function createHyperAgentModel(engine: HyperBotsEngine, options: {
  retry?(event: { attempt: number; max: number; retryAt: number; reason: 'rate' | 'server' | 'connection' | 'timeout' }): void;
  sampled?(event: { milliseconds: number; sample: HyperAgentSample; estimate: number }): void;
  active?(milliseconds: number): void;
  wait?: typeof waitHyperAgentRetry; now?: () => number; random?: () => number;
} = {}): HyperAgentModel {
  const sample = async (input: HyperAgentSampleInput, signal: AbortSignal): Promise<HyperAgentSample> => {
    let retries = 0, timeouts = 0, connections = 0, activeMs = 0;
    const now = options.now ?? Date.now, connectionStart = now();
    for (;;) {
      signal.throwIfAborted();
      const started = performance.now();
      try {
        let result: HyperAgentSample;
        if (engine.sample) result = await engine.sample(input, signal);
        else {
          const r = await engine.complete({ model: input.model, messages: input.messages, tools: input.tools }, signal);
          result = { message: r.message, finish: r.message.tool_calls?.length ? 'tool_calls' : r.message.content ? 'stop' : 'empty', incomplete: [] };
        }
        signal.throwIfAborted();
        const milliseconds = performance.now() - started;
        result.activeMs = activeMs + milliseconds;
        options.active?.(milliseconds); options.sampled?.({ milliseconds, sample: result, estimate: hyperAgentEstimate(input) });
        return result;
      } catch (error) {
        signal.throwIfAborted(); activeMs += performance.now() - started; options.active?.(performance.now() - started);
        if ((error as { kind?: string })?.kind === 'body-cap') return { message: { role: 'assistant', content: null }, finish: 'length', incomplete: [] };
        const category = classifyHyperAgentError(error);
        let delay: number, reason: 'rate' | 'server' | 'connection' | 'timeout', attempt: number, max: number;
        if (category.kind === 'connection') {
          delay = Math.min(60_000, 5000 * 2 ** Math.min(connections++, 5));
          if (now() - connectionStart + delay > 3_600_000) throw error;
          reason = 'connection'; attempt = connections; max = 0;
        } else if (category.kind === 'timeout') {
          if (++timeouts > (input.stream ? 2 : 1)) throw error;
          delay = 1000; reason = 'timeout'; attempt = timeouts; max = input.stream ? 2 : 1;
        } else if (category.kind === 'backoff' || category.kind === 'serverDirected') {
          if (++retries > 6) throw error;
          delay = category.kind === 'serverDirected' ? category.delayMs : Math.min(30_000, 1000 * 2 ** (retries - 1)) * (0.9 + (options.random ?? Math.random)() * 0.2);
          reason = (error as { status?: number })?.status === 429 ? 'rate' : 'server'; attempt = retries; max = 6;
        } else throw error;
        options.retry?.({ attempt, max, retryAt: now() + delay, reason });
        if (process.env.HYPER_AGENT_TRACE === '1') console.info('[HyperAgent retry]', JSON.stringify({ attempt, max, delayMs: delay, reason, status: (error as { status?: number })?.status }));
        await (options.wait ?? waitHyperAgentRetry)(delay, signal);
      }
    }
  };
  return { sample, sideTurn: sample, limits: modelId => engine.modelLimits?.(modelId) ?? Promise.resolve(hyperKnownModelLimits(hyperDecode(modelId).id)) };
}
