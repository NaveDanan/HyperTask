import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { endpointApiUrl, hyperUsesResponses, shouldUseResponses, validateEndpointUrl } from '@shared/openai-endpoint';
import type { HyperBotsChatMessage, HyperBotsToolCall, HyperBotsToolSpec } from './HyperBotsStore';
import type { HyperAgentSample, HyperAgentSampleInput } from './HyperAgentModel';
import { classifyHyperAgentError, hyperAgentRetryAfter } from './HyperAgentRetry';
import { normalizeForPrompt } from './HyperAgentContext';
import { hyperKnownModelLimits } from '@shared/HyperModelLimits';
import { hyperAgentEstimate, hyperAgentOutputCap } from './HyperAgentModel';
import type { HyperAgentMessage } from './HyperAgentTypes';

export type { HyperBotsChatMessage, HyperBotsToolCall, HyperBotsToolSpec } from './HyperBotsStore';
export type HyperBotsEndpoint = { selection?: { id: string; effort?: string; fast: boolean; contextWindow?: number; maxOutputTokens?: number }; baseUrl: string; apiKey: string; defaultModel: string };
export type HyperBotsAssistantMessage = Extract<HyperBotsChatMessage, { role: 'assistant' }>;

export const HYPER_BOTS_MAX_BODY = 2 * 1024 * 1024;
const SETUP = 'Set up the model endpoint in Settings → Connections → AI endpoint.';
/** Windows still could not decrypt the saved key after a retry. */
export const HYPER_BOTS_KEY_UNREADABLE = 'HyperTask could not unlock the saved AI endpoint key. Try again in a moment. If it keeps failing, enter the key again in Settings → Connections → AI endpoint and save it.';

export class HyperBotsEngineError extends Error {
  readonly status: number | null;
  readonly kind: 'http' | 'network' | 'timeout' | 'idle' | 'body-cap' | 'redirect' | 'key' | 'shape' | 'stream-cut';
  readonly code?: string; readonly retryAfterMs?: number; readonly body?: string;
  constructor(message: string, status: number | null = null, details: {
    kind?: HyperBotsEngineError['kind']; code?: string; retryAfterMs?: number; body?: string; cause?: unknown;
  } = {}) {
    super(message, { cause: details.cause }); this.name = 'HyperBotsEngineError'; this.status = status;
    this.kind = details.kind ?? (status ? 'http' : 'network'); this.code = details.code;
    this.retryAfterMs = details.retryAfterMs; this.body = details.body;
  }
}

export interface HyperBotsEngine {
  modelLimits?(model: string): Promise<{ contextWindow: number; maxOutputTokens: number; vision: boolean }>;
  /** Agent sampling retains incomplete turns for safe recovery. Strict complete() consumers keep their contract. */
  sample?(input: HyperAgentSampleInput, signal: AbortSignal): Promise<HyperAgentSample>;
  /** One non-streaming chat completion. Throws HyperBotsEngineError on endpoint, transport, HTTP or shape failures. */
  complete(input: { model: string; messages: HyperBotsChatMessage[]; tools: HyperBotsToolSpec[] }, signal: AbortSignal):
    Promise<{ message: HyperBotsAssistantMessage; finishReason: string | null }>;
}

/** Reads a response body up to `max` bytes; throws if larger. */
export async function hyperBotsReadCapped(res: Response, max = HYPER_BOTS_MAX_BODY): Promise<string> {
  const len = Number(res.headers.get('content-length') ?? '0');
  if (len > max) { await res.body?.cancel().catch(() => {}); throw new Error(`response body exceeds ${max} bytes`); }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { await reader.cancel().catch(() => {}); throw new Error(`response body exceeds ${max} bytes`); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function hyperBotsTrim(text: string, n = 500): string {
  const t = text.trim();
  return t.length > n ? `${t.slice(0, n)}...` : t;
}

/** Every form a credential can take in error text: as given, an Authorization value's token, a Basic credential decoded, and escaped copies. */
function hyperBotsSecretForms(secrets: Array<string | null | undefined>): string[] {
  const forms = new Set<string>();
  const add = (s: string) => { forms.add(s); forms.add(JSON.stringify(s).slice(1, -1)); try { forms.add(encodeURIComponent(s)); } catch { /* lone surrogate */ } };
  for (const secret of secrets) {
    if (!secret) continue;
    add(secret);
    const auth = /^(basic|bearer)\s+(\S+)\s*$/i.exec(secret);
    if (!auth) continue;
    add(auth[2]);
    if (auth[1].toLowerCase() !== 'basic') continue;
    const plain = Buffer.from(auth[2], 'base64').toString('utf8'), colon = plain.indexOf(':');
    if (colon >= 0) { add(plain); add(plain.slice(colon + 1)); }
  }
  // Longest first, so a full Authorization value is replaced before its token.
  return [...forms].filter(f => f.length >= 4).sort((a, b) => b.length - a.length);
}

/** The one way external error text reaches a message: every secret form is removed BEFORE clipping, so a cut never leaves a prefix. */
export function hyperBotsRedactSecrets(text: string, secrets: Array<string | null | undefined>): string {
  let t = text;
  for (const form of hyperBotsSecretForms(secrets)) t = t.split(form).join('[redacted]');
  return t;
}

export function hyperBotsSafeError(text: string, secrets: Array<string | null | undefined>, max = 500): string {
  // fetch echoes an invalid header value (e.g. a key with a newline) verbatim.
  if (/invalid header value|header value/i.test(text)) return 'the request headers were rejected (check the saved credentials)';
  return hyperBotsTrim(hyperBotsRedactSecrets(text, secrets), max);
}

const shapeError = (msg: string, status: number) => new HyperBotsEngineError(`The model endpoint returned an invalid completion: ${msg}`, status, { kind: 'shape' });

export class HyperBotsOpenAIEngine implements HyperBotsEngine {
  private readonly endpoint: (value: string) => Promise<HyperBotsEndpoint>;
  private readonly fetch: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opts: { endpoint: (value: string) => Promise<HyperBotsEndpoint>; fetch?: typeof fetch; timeoutMs?: number }) {
    this.endpoint = opts.endpoint;
    this.fetch = opts.fetch ?? globalThis.fetch;
    this.timeoutMs = opts.timeoutMs ?? 120_000;
  }

  async complete(input: { model: string; messages: HyperBotsChatMessage[]; tools: HyperBotsToolSpec[] }, signal: AbortSignal):
    Promise<{ message: HyperBotsAssistantMessage; finishReason: string | null }> {
    const { res, text, responses } = await this.request(input, signal);
    const parsed = responses ? parseResponses(text, res.status) : parseCompletion(text, res.status);
    // Inline <think> reasoning (DeepSeek, Qwen, Ollama) is never part of a visible answer.
    const think = hyperSplitThink(parsed.message.content);
    parsed.message.content = think.content;
    return parsed;
  }

  async stream(model: string, prompt: string, emit: (delta: string) => void, signal: AbortSignal) {
    await this.request({ model, messages: [{ role: 'user', content: prompt }], tools: [] }, signal, emit);
  }

  async sample(input: HyperAgentSampleInput, signal: AbortSignal): Promise<HyperAgentSample> {
    const started = Date.now();
    const wantsStream = Boolean(input.stream && (input.onDelta || input.onThoughtDelta));
    const result = await this.request(
      input,
      signal,
      undefined,
      input,
      wantsStream ? { onDelta: input.onDelta, onThoughtDelta: input.onThoughtDelta } : undefined,
    );
    const sample = hyperParseAgentSample(result.text, result.res.status, result.responses);
    sample.vision = result.vision;
    if (result.responses && input.reasoning) {
      const body = JSON.parse(result.text);
      const items = Array.isArray(body.output) ? body.output.filter((item: { type?: string; encrypted_content?: string }) => item.type === 'reasoning' && typeof item.encrypted_content === 'string') : [];
      if (items.length) sample.reasoning = { kind: 'responses', model: result.model, items };
    }
    const caps = this.caps.get(result.route);
    if (caps && sample.finish === 'length' && sample.usage?.output && sample.usage.output >= 1024) caps.output = Math.min(caps.output, sample.usage.output);
    if (process.env.HYPER_AGENT_TRACE === '1') console.info('[HyperAgent sample]', JSON.stringify({
      model: result.model, transport: result.responses ? 'responses' : 'chat', milliseconds: Date.now() - started,
      requestBytes: result.bytes, usage: sample.usage, finish: sample.finish, vision: sample.vision,
    }));
    return sample;
  }

  /** Resolved endpoint metadata plus limits/capabilities learned during this process. */
  async modelLimits(model: string) {
    const endpoint = await this.endpoint(model), selected = endpoint.selection;
    const id = selected?.id ?? model, caps = this.caps.get(`${endpoint.baseUrl}\n${id}`), known = hyperKnownModelLimits(id);
    return { contextWindow: caps?.window ?? selected?.contextWindow ?? known.contextWindow,
      maxOutputTokens: caps?.output ?? selected?.maxOutputTokens ?? known.maxOutputTokens, vision: !caps?.noVision };
  }

  /** QA can measure a route's output cap once without changing a run's history or tool set. */
  private readonly probes = new Map<string, Promise<{ requested: number; output?: number; finish: string }>>();
  probeOutputCap(model: string, signal: AbortSignal) {
    let probe = this.probes.get(model);
    if (!probe) {
      probe = this.sample({ model, messages: [{ role: 'user', content: 'For a transport capacity check, output the word hyper separated by spaces repeatedly until the response limit. No explanation.' }],
        tools: [], toolChoice: 'none', maxOutputTokens: 32000, reasoning: false, stream: false, timeoutMs: 900000 }, signal)
        .then(s => ({ requested: 32000, output: s.usage?.output, finish: s.finish }));
      this.probes.set(model, probe);
    }
    return probe;
  }

  private async request(
    input: Parameters<HyperBotsEngine['complete']>[0],
    signal: AbortSignal,
    emit?: (delta: string) => void,
    sample?: HyperAgentSampleInput,
    sampleStream?: HyperSampleStreamCallbacks,
  ): Promise<{
    res: Response; text: string; responses: boolean; vision: boolean; model: string; bytes: number; route: string;
  }> {
    if (emit) signal.throwIfAborted();
    const ep = await this.endpoint(input.model);
    if (emit) signal.throwIfAborted();
    const selection = ep.selection;
    if (selection) input = { ...input, model: selection.id };
    const secretsBase = ep.apiKey ? [ep.apiKey, `Bearer ${ep.apiKey}`] : [];
    const route = `${ep.baseUrl}\n${input.model}`;
    const caps = this.caps.get(route) ?? { maxTokens: 'max_completion_tokens' as 'max_completion_tokens' | 'max_tokens' | 'omit', choice: new Set<string>(), noVision: false, noReasoning: false, noReasoningSummary: false, noReasoningOff: false, noStream: false, merge: false,
      window: selection?.contextWindow ?? hyperKnownModelLimits(input.model).contextWindow, output: selection?.maxOutputTokens ?? hyperKnownModelLimits(input.model).maxOutputTokens };
    if (sample) this.caps.set(route, caps);
    const downgraded = new Set<string>();
    // OpenRouter models reason unless told not to, which can spend a whole answer budget. Turning it off also changes how a
    // model plans, so it is sent only when the call asks for it (reasoningOff).
    const openRouter = /^https:\/\/(?:[^/]+\.)?openrouter\.ai(?:[:/]|$)/i.test(ep.baseUrl);
    for (;;) {
    const reasoningOff = Boolean(sample?.reasoningOff && !sample.reasoning && openRouter && !caps.noReasoningOff);
    const activeStream = Boolean(emit || (sampleStream && !caps.noStream));
    const headers: Record<string, string> = { 'content-type': 'application/json', accept: activeStream ? 'text/event-stream' : 'application/json' };
    if (ep.apiKey) headers.authorization = `Bearer ${ep.apiKey}`;
    const secrets = secretsBase;
    const projected = sample ? normalizeForPrompt(input.messages.map(m => caps.noVision && m.role === 'user' ? { ...m, images: undefined } : m), input.model, { mergeUserMessages: caps.merge }) : input.messages;
    const extras = (responses: boolean) => {
      if (!sample) return {};
      const choice = typeof sample.toolChoice === 'object' ? (responses ? { type: 'function', name: sample.toolChoice.name } : { type: 'function', function: { name: sample.toolChoice.name } }) : sample.toolChoice;
      return { ...(input.tools.length && { tool_choice: caps.choice.has(JSON.stringify(sample.toolChoice)) ? 'auto' : choice }),
        ...(caps.maxTokens !== 'omit' && { [responses ? 'max_output_tokens' : caps.maxTokens]: Math.min(sample.maxOutputTokens, hyperAgentOutputCap(hyperAgentEstimate({ ...input, messages: projected }), caps.window, caps.output)) }) };
    };
    const retry = (res: Response, text: string, responses = false) => {
      if (!sample || res.ok) return false;
      const e = httpError(res, text, secrets), c = classifyHyperAgentError(e);
      if (c.kind === 'overflow' && c.window) caps.window = c.window;
      if (c.kind !== 'downgrade') return false;
      const key = c.capability + (c.capability === 'maxTokens' ? caps.maxTokens : '');
      if (downgraded.has(key)) return false;
      downgraded.add(key);
      switch (c.capability) {
        case 'maxTokens': if (caps.maxTokens === 'omit') return false; caps.maxTokens = caps.maxTokens === 'max_completion_tokens' ? 'max_tokens' : 'omit'; break;
        case 'toolChoice': if (sample.toolChoice === 'auto') return false; caps.choice.add(JSON.stringify(sample.toolChoice)); break;
        case 'noVision': if (caps.noVision) return false; caps.noVision = true; break;
        case 'reasoningSummary':
          // Only the summary request is dropped first while effort and encrypted reasoning state stay intact.
          if (!responses || !sample.reasoning || caps.noReasoning || caps.noReasoningSummary) return false;
          caps.noReasoningSummary = true;
          break;
        case 'reasoning':
          // A model whose reasoning is mandatory refuses it turned off: ask once more without the field, for this route from now on.
          if (reasoningOff && !responses) { caps.noReasoningOff = true; break; }
          if (!sample.reasoning || caps.noReasoning) return false; caps.noReasoning = true; break;
        case 'stream': if (!activeStream || caps.noStream) return false; caps.noStream = true; break;
        case 'mergeUserMessages': if (caps.merge) return false; caps.merge = true; break;
        default: return false;
      }
      return true;
    };
    const opts = (responses: boolean) => {
      const value: Record<string, unknown> = { stream: activeStream, ...(selection?.fast && { service_tier: 'priority' }) };
      if (reasoningOff && !responses) value.reasoning = { enabled: false };
      if (sample && (!sample.reasoning || caps.noReasoning)) return value;
      const effort = sample?.effort ?? selection?.effort;
      const summary = sample?.reasoning && !caps.noReasoningSummary;
      if (responses && (effort || summary)) value.reasoning = { ...(effort && { effort }), ...(summary && { summary: 'auto' }) };
      if (!responses && effort) value.reasoning_effort = effort;
      return value;
    };
    const streamHandler = !emit && sampleStream && !caps.noStream ? sampleStream : undefined;
    if (!this.responsesOnly.has(route) && !hyperUsesResponses(ep.baseUrl, input.model)) {
      const messages = projected.map(message => message.role === 'user' && message.images?.length
        ? { role: 'user', content: [
          { type: 'text', text: message.content },
          ...message.images.map(url => ({ type: 'image_url', image_url: { url } })),
        ] } : message.role === 'assistant' ? { role: message.role, content: message.content, ...(message.tool_calls && { tool_calls: message.tool_calls }) }
          : message.role === 'user' ? { role: message.role, content: message.content } : message);
      const body: Record<string, unknown> = { model: input.model, messages, ...opts(false) };
      if (input.tools.length) { body.tools = input.tools; body.tool_choice = 'auto'; }
      Object.assign(body, extras(false));
      const { res, text } = await this.post(ep.baseUrl, 'chat/completions', headers, body, secrets, signal, emit, sample?.timeoutMs, sample ? 4 * 1024 * 1024 : undefined, streamHandler, false);
      if (res.ok) return { res, text, responses: false, vision: !caps.noVision, model: input.model, bytes: Buffer.byteLength(JSON.stringify(body)), route };
      if (retry(res, text)) continue;
      // Same rule as Settings → Connections → AI endpoint's test: some endpoints serve a model only through the Responses API.
      // Nothing ran yet (a refused request), so asking again through /responses cannot repeat any work.
      if (!shouldUseResponses(res.status, text)) throw httpError(res, text, secrets);
      this.responsesOnly.add(route);
    }
    const body = { ...hyperBotsResponsesBody({ ...input, messages: projected.map(message => {
      if (!sample?.reasoning || caps.noReasoning) { const { reasoning: _, ...plain } = message as HyperAgentMessage; return plain; } return message;
    }) }), ...opts(true), ...extras(true), ...(sample?.reasoning && !caps.noReasoning && { include: ['reasoning.encrypted_content'] }) };
    const { res, text } = await this.post(ep.baseUrl, 'responses', headers, body, secrets, signal, emit, sample?.timeoutMs, sample ? 4 * 1024 * 1024 : undefined, streamHandler, true);
    if (retry(res, text, true)) continue;
    if (!res.ok) throw httpError(res, text, secrets);
    return { res, text, responses: true, vision: !caps.noVision, model: input.model, bytes: Buffer.byteLength(JSON.stringify(body)), route };
    }
  }

  private readonly caps = new Map<string, { maxTokens: 'max_completion_tokens' | 'max_tokens' | 'omit'; choice: Set<string>; noVision: boolean; noReasoning: boolean; noReasoningSummary: boolean; noReasoningOff: boolean; noStream: boolean; merge: boolean; window: number; output: number }>();

  /** Models (per base URL) that the endpoint serves only through /responses, learned from its own refusal. */
  private readonly responsesOnly = new Set<string>();

  private async post(
    baseUrl: string,
    api: string,
    headers: Record<string, string>,
    body: unknown,
    secrets: string[],
    signal: AbortSignal,
    emit?: (delta: string) => void,
    timeoutMs = this.timeoutMs,
    maxBody = HYPER_BOTS_MAX_BODY,
    sampleStream?: HyperSampleStreamCallbacks,
    responses = false,
  ): Promise<{ res: Response; text: string }> {
    const deadline = AbortSignal.timeout(timeoutMs);
    try {
      // A credential must never follow a redirect: 'manual' surfaces it and it is refused below.
      const requestSignal = AbortSignal.any([signal, deadline]);
      if (process.env.HYPER_AGENT_TRACE === '1' && maxBody > HYPER_BOTS_MAX_BODY) console.info('[HyperAgent request]', JSON.stringify({
        model: (body as { model?: string }).model, transport: api, requestBytes: Buffer.byteLength(JSON.stringify(body)), maxOutputTokens: (body as Record<string, unknown>).max_output_tokens ?? (body as Record<string, unknown>).max_completion_tokens ?? (body as Record<string, unknown>).max_tokens,
      }));
      const res = await this.fetch(endpointApiUrl(baseUrl, api), {
        method: 'POST', headers, body: JSON.stringify(body), redirect: 'manual', signal: requestSignal,
      });
      if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
        await res.body?.cancel().catch(() => {});
        throw new HyperBotsEngineError(`The model endpoint answered with a redirect (HTTP ${res.status || 'redirect'}); redirects are refused. Check the base URL in Settings → Connections → AI endpoint.`, res.status || null, { kind: 'redirect' });
      }
      if (emit && res.ok) {
        await hyperReadStream(res, emit, requestSignal);
        return { res, text: '' };
      }
      // A gateway (or test double) may answer a streaming request with plain JSON: read it as one body instead of failing SSE.
      if (sampleStream && res.ok && /text\/event-stream/i.test(res.headers.get('content-type') ?? '')) {
        const text = await hyperReadAgentStream(res, sampleStream, responses, requestSignal, maxBody);
        return { res, text };
      }
      return { res, text: await hyperBotsReadCapped(res, maxBody) };
    } catch (err) {
      if (emit) signal.throwIfAborted();
      if (err instanceof HyperBotsEngineError) throw err;
      // Electron reports this deadline as a plain AbortError once the reply has started, so the timer itself is checked.
      if (deadline.aborted && !signal.aborted) {
        throw new HyperBotsEngineError(`The model endpoint did not finish its answer within ${Math.ceil(timeoutMs / 1000)} seconds.`, null, { kind: 'timeout', cause: err });
      }
      const cause = err as Error & { code?: string; cause?: { code?: string } };
      const message = hyperBotsSafeError(cause?.message ?? String(err), secrets);
      throw new HyperBotsEngineError(`The model endpoint request failed: ${message}`, null, {
        kind: /response body exceeds/.test(message) ? 'body-cap' : cause?.name === 'TimeoutError' ? 'timeout' : 'network',
        code: cause?.cause?.code ?? cause?.code, cause: err,
      });
    }
  }
}

const httpError = (res: Response, text: string, secrets: string[]) =>
  new HyperBotsEngineError(`The model endpoint returned HTTP ${res.status}: ${hyperBotsSafeError(text.trim() || res.statusText, secrets)}`, res.status,
    { kind: 'http', body: hyperBotsSafeError(text.trim() || res.statusText, secrets, 2000), retryAfterMs: hyperAgentRetryAfter(res.headers) ?? undefined });

type HyperSampleStreamCallbacks = {
  onDelta?(text: string): void;
  onThoughtDelta?(text: string): void;
};

const HYPER_THOUGHT_MAX_CHARS = 16_000;

function collectReasoningTexts(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed) out.push(trimmed);
    return;
  }
  if (Array.isArray(value)) {
    for (const part of value) collectReasoningTexts(part, out);
    return;
  }
  if (!value || typeof value !== 'object') return;
  const record = value as Record<string, unknown>;
  if (record.type === 'reasoning.encrypted') return;
  if (typeof record.text === 'string' && record.text.trim()) out.push(record.text.trim());
  else if (typeof record.thinking === 'string' && record.thinking.trim()) out.push(record.thinking.trim());
  else if (record.summary !== undefined) collectReasoningTexts(record.summary, out);
  else if (record.content !== undefined) collectReasoningTexts(record.content, out);
}

/** Extracts visible provider reasoning summary text (never encrypted_content). */
export function hyperExtractReasoningSummary(body: unknown, responses: boolean): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const parts: string[] = [];
  if (responses) {
    const output = (body as { output?: unknown }).output;
    if (Array.isArray(output)) {
      for (const item of output) {
        if (!item || typeof item !== 'object' || (item as { type?: unknown }).type !== 'reasoning') continue;
        const reasoningItem = item as { summary?: unknown; content?: unknown; text?: unknown };
        // Prefer the readable summary; raw reasoning_text content is the fallback for providers that send only that.
        const summary: string[] = [];
        if (reasoningItem.summary !== undefined) collectReasoningTexts(reasoningItem.summary, summary);
        if (!summary.length && reasoningItem.content !== undefined) collectReasoningTexts(reasoningItem.content, summary);
        if (!summary.length && typeof reasoningItem.text === 'string' && reasoningItem.text.trim()) summary.push(reasoningItem.text.trim());
        parts.push(...summary);
      }
    }
  } else {
    const message = (body as { choices?: Array<{ message?: Record<string, unknown> }> }).choices?.[0]?.message;
    if (message && typeof message === 'object') collectReasoningTexts(hyperChatReasoningField(message), parts);
  }
  const joined = parts.join('\n\n').trim();
  if (!joined) return undefined;
  return joined.length > HYPER_THOUGHT_MAX_CHARS ? joined.slice(0, HYPER_THOUGHT_MAX_CHARS) : joined;
}

/** The first reasoning field a Chat Completions message (or stream delta) carries: DeepSeek, vLLM, Anthropic-compatible and OpenRouter shapes. */
function hyperChatReasoningField(message: Record<string, unknown>): unknown {
  for (const key of ['reasoning_content', 'reasoning', 'thinking', 'reasoning_details']) {
    const value = message[key];
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value) && !value.length) continue;
    return value;
  }
  return undefined;
}

/** Text of a streamed Chat reasoning delta, with whitespace kept so chunks join exactly. */
function hyperChatReasoningDelta(delta: Record<string, unknown>): string {
  const value = hyperChatReasoningField(delta);
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  let text = '';
  for (const part of value) {
    if (typeof part === 'string') text += part;
    else if (part && typeof part === 'object') {
      const record = part as Record<string, unknown>;
      if (record.type === 'reasoning.encrypted') continue;
      if (typeof record.text === 'string' && record.text) text += record.text;
      else if (typeof record.summary === 'string' && record.summary) text += record.summary;
    }
  }
  return text;
}

/** A provider can split even the opening and closing delimiters between SSE events.
 * Only interpret leading blocks so examples of these tags in a normal reply remain intact. */
class HyperThinkStreamSplitter {
  private phase: 'prefix' | 'thinking' | 'answer' = 'prefix';
  private pending = '';
  private sawThink = false;

  push(chunk: string): { content: string; thought: string } {
    if (this.phase === 'answer') return { content: chunk, thought: '' };
    let text = this.pending + chunk, thought = '';
    this.pending = '';
    while (text) {
      if (this.phase === 'prefix') {
        const prefix = text.trimStart();
        if (prefix.length < '<think>'.length && '<think>'.startsWith(prefix.toLowerCase())) break;
        if (!/^<think>/i.test(prefix)) {
          this.phase = 'answer';
          return { content: this.sawThink ? prefix : text, thought };
        }
        if (this.sawThink) thought += '\n\n';
        this.sawThink = true;
        this.phase = 'thinking';
        text = prefix.slice('<think>'.length);
      } else {
        const end = text.search(/<\/think>/i);
        if (end < 0) {
          const start = text.lastIndexOf('<');
          const keep = start >= 0 && '</think>'.startsWith(text.slice(start).toLowerCase()) ? start : text.length;
          thought += text.slice(0, keep);
          text = text.slice(keep);
          break;
        }
        thought += text.slice(0, end);
        text = text.slice(end + '</think>'.length);
        this.phase = 'prefix';
      }
    }
    this.pending = text;
    return { content: '', thought };
  }

  flush(): { content: string; thought: string } {
    const rest = this.pending;
    this.pending = '';
    return this.phase === 'thinking' ? { content: '', thought: rest } : { content: this.sawThink ? rest.trimStart() : rest, thought: '' };
  }
}

export function hyperSplitThink(content: string | null): { content: string | null; thought: string } {
  if (!content || !/^\s*<think>/i.test(content)) return { content, thought: '' };
  const splitter = new HyperThinkStreamSplitter();
  const body = splitter.push(content), tail = splitter.flush();
  return { content: (body.content + tail.content) || null, thought: (body.thought + tail.thought).trim() };
}

/** Agent parser keeps the partial turn, but quarantines every call from a length-limited response. */
export function hyperParseAgentSample(text: string, status: number, responses: boolean): HyperAgentSample {
  let body: any;
  try { body = JSON.parse(text); } catch { throw shapeError('the body is not JSON', status); }
  let thought = hyperExtractReasoningSummary(body, responses);
  const reason = responses ? body?.incomplete_details?.reason ?? (body?.status === 'incomplete' ? 'length' : '') : body?.choices?.[0]?.finish_reason;
  const filter = reason === 'content_filter';
  const length = /^(length|max_tokens|max_output_tokens)$/.test(reason ?? '');
  if (filter) return { message: { role: 'assistant', content: null }, finish: 'content_filter', incomplete: [], ...(thought && { thought }) };
  const parsedBody = structuredClone(body);
  if (length) {
    if (responses) {
      delete parsedBody.incomplete_details; parsedBody.status = 'completed';
      if (Array.isArray(parsedBody.output)) parsedBody.output = parsedBody.output.filter((item: any) => item?.type !== 'function_call' || typeof item?.name === 'string' && item.name)
        .map((item: any) => ({ ...item, status: 'completed' }));
    } else if (parsedBody?.choices?.[0]) {
      parsedBody.choices[0].finish_reason = 'stop';
      if (Array.isArray(parsedBody.choices[0].message?.tool_calls)) parsedBody.choices[0].message.tool_calls = parsedBody.choices[0].message.tool_calls.filter((c: any) => c?.function?.name);
    }
  }
  const parsed = responses ? parseResponses(JSON.stringify(parsedBody), status) : parseCompletion(JSON.stringify(parsedBody), status);
  const think = hyperSplitThink(parsed.message.content);
  parsed.message.content = think.content;
  if (think.thought) {
    const joined = [thought, think.thought].filter(Boolean).join('\n\n');
    thought = joined.length > HYPER_THOUGHT_MAX_CHARS ? joined.slice(0, HYPER_THOUGHT_MAX_CHARS) : joined;
  }
  const calls = parsed.message.tool_calls ?? [];
  const incomplete = calls.filter(c => {
    if (length) return true;
    try { JSON.parse(c.function.arguments); return false; } catch { return true; }
  }).map(c => c.id);
  const usage = body?.usage;
  const input = responses ? usage?.input_tokens : usage?.prompt_tokens;
  const output = responses ? usage?.output_tokens : usage?.completion_tokens;
  const cachedInput = responses ? usage?.input_tokens_details?.cached_tokens : usage?.prompt_tokens_details?.cached_tokens;
  return { message: parsed.message, finish: length ? 'length' : calls.length ? 'tool_calls' : parsed.message.content?.trim() ? 'stop' : 'empty', incomplete,
    ...(thought && { thought }),
    ...(Number.isFinite(input) && input >= 0 && Number.isFinite(output) && output >= 0 && { usage: { input, output, ...(Number.isFinite(cachedInput) && cachedInput >= 0 && { cachedInput }) } }) };
}

/** The same conversation as a Responses API request: system text becomes instructions, tool calls and results become items. */
export function hyperBotsResponsesBody(input: { model: string; messages: HyperBotsChatMessage[]; tools: HyperBotsToolSpec[] }): Record<string, unknown> {
  const instructions: string[] = [];
  const items: unknown[] = [];
  for (const m of input.messages) {
    if (m.role === 'system') instructions.push(m.content);
    else if (m.role === 'user') items.push({ role: 'user', content: m.images?.length ? [
      { type: 'input_text', text: m.content },
      ...m.images.map(image_url => ({ type: 'input_image', image_url, detail: 'auto' })),
    ] : m.content });
    else if (m.role === 'tool') items.push({ type: 'function_call_output', call_id: m.tool_call_id, output: m.content });
    else if (m.role === 'assistant') {
      const reasoning = (m as HyperAgentMessage).reasoning;
      if (reasoning?.kind === 'responses' && reasoning.model === input.model) items.push(...reasoning.items);
      if (m.content) items.push({ role: 'assistant', content: m.content });
      for (const c of m.tool_calls ?? []) items.push({ type: 'function_call', call_id: c.id, name: c.function.name, arguments: c.function.arguments });
    }
  }
  const body: Record<string, unknown> = { model: input.model, input: items, store: false, stream: false };
  if (instructions.length) body.instructions = instructions.join('\n\n');
  if (input.tools.length) {
    // /responses makes function tools strict by default, and a strict model fills every optional field (an "unchanged"
    // description, a 1970 "since"); the tools validate their own arguments, so optional stays optional.
    body.tools = input.tools.map(t => ({ type: 'function', name: t.function.name, description: t.function.description, parameters: t.function.parameters, strict: false }));
    body.tool_choice = 'auto';
  }
  return body;
}

// A syntactically complete tool call can still be part of an interrupted answer.
// Enforce the provider's terminal status before exposing any calls to consumers.
function requireCompletedResponse(response: {
  error?: unknown; status?: unknown; incomplete_details?: unknown; output?: Array<{ status?: unknown }>;
} | undefined, status: number) {
  if (response?.error || response?.incomplete_details != null ||
      (response?.status != null && response.status !== 'completed') ||
      (Array.isArray(response?.output) && response.output.some(item => item?.status != null && item.status !== 'completed'))) {
    throw new HyperBotsEngineError('The model response was incomplete.', status);
  }
}

function checkFinishReason(reason: unknown, status: number) {
  if (typeof reason === 'string' && /^(length|content_filter|max_tokens|max_output_tokens|context_length_exceeded|incomplete|cancelled|canceled|failed|error)$/i.test(reason)) {
    throw new HyperBotsEngineError('The model response was incomplete.', status);
  }
}

function parseResponses(text: string, status: number): { message: HyperBotsAssistantMessage; finishReason: string | null } {
  let json: any;
  try { json = JSON.parse(text); } catch { throw shapeError('the body is not JSON', status); }
  if (json?.error || json?.status === 'failed') throw new HyperBotsEngineError('The model endpoint could not complete the response.', status);
  requireCompletedResponse(json, status);
  if (!Array.isArray(json?.output)) throw shapeError('missing output', status);
  const parts: string[] = [];
  const calls: HyperBotsToolCall[] = [];
  json.output.forEach((item: any, i: number) => {
    if (item?.type === 'message') {
      if (!Array.isArray(item.content)) throw shapeError(`output[${i}].content must be an array`, status);
      for (const part of item.content) if (part?.type === 'output_text' && typeof part.text === 'string') parts.push(part.text);
    } else if (item?.type === 'function_call') {
      if (typeof item.name !== 'string' || !item.name) throw shapeError(`output[${i}].name missing`, status);
      const args = item.arguments === undefined || item.arguments === null ? '{}' : typeof item.arguments === 'object' ? JSON.stringify(item.arguments) : item.arguments;
      if (typeof args !== 'string') throw shapeError(`output[${i}].arguments invalid`, status);
      const id = typeof item.call_id === 'string' && item.call_id ? item.call_id : `call_${randomUUID()}`;
      calls.push({ id, type: 'function', function: { name: item.name, arguments: args } });
    }
  });
  const message: HyperBotsAssistantMessage = { role: 'assistant', content: parts.length ? parts.join('') : null };
  if (calls.length) message.tool_calls = calls;
  return { message, finishReason: calls.length ? 'tool_calls' : 'stop' };
}

function parseCompletion(text: string, status: number): { message: HyperBotsAssistantMessage; finishReason: string | null } {
  // Shape errors name the field only: response values are never echoed (an endpoint can reflect the key into any field).
  let json: any;
  try { json = JSON.parse(text); } catch { throw shapeError('the body is not JSON', status); }
  const choice = Array.isArray(json?.choices) ? json.choices[0] : undefined;
  checkFinishReason(choice?.finish_reason, status);
  const m = choice?.message;
  if (!m || typeof m !== 'object') throw shapeError('missing choices[0].message', status);
  if (m.role !== 'assistant') throw shapeError('choices[0].message.role must be "assistant"', status);
  if (m.content !== null && m.content !== undefined && typeof m.content !== 'string') throw shapeError('content must be a string or null', status);
  const message: HyperBotsAssistantMessage = { role: 'assistant', content: typeof m.content === 'string' ? m.content : null };
  if (m.tool_calls !== undefined && m.tool_calls !== null) {
    if (!Array.isArray(m.tool_calls)) throw shapeError('tool_calls must be an array', status);
    const calls: HyperBotsToolCall[] = m.tool_calls.map((c: any, i: number) => {
      const fn = c?.function;
      if (!fn || typeof fn.name !== 'string' || !fn.name) throw shapeError(`tool_calls[${i}].function.name missing`, status);
      let args = fn.arguments;
      if (args === undefined || args === null) args = '{}';
      else if (typeof args === 'object') args = JSON.stringify(args);
      else if (typeof args !== 'string') throw shapeError(`tool_calls[${i}].function.arguments invalid`, status);
      // Missing ids get a unique id: a positional call_0 would collide across steps of one run.
      const id = typeof c.id === 'string' && c.id ? c.id : `call_${randomUUID()}`;
      return { id, type: 'function', function: { name: fn.name, arguments: args } };
    });
    if (calls.length) message.tool_calls = calls;
  }
  const fr = choice.finish_reason;
  return { message, finishReason: typeof fr === 'string' ? fr : null };
}

/** The endpoint from Settings → Connections → AI endpoint (`<support>/local_ai/openai-endpoint.json`), key decrypted per call. */
export async function hyperBotsReadEndpoint(supportDirectory: string, unprotect: (protectedKey: string) => Promise<string>): Promise<HyperBotsEndpoint> {
  let json: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(path.join(supportDirectory, 'local_ai', 'openai-endpoint.json'), 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    json = parsed as Record<string, unknown>;
  } catch { throw new HyperBotsEngineError(SETUP); }
  const str = (key: string) => (typeof json[key] === 'string' ? (json[key] as string).trim() : '');
  const baseUrl = str('base_url'), model = str('model');
  if (json.enabled !== true || !baseUrl || !model) throw new HyperBotsEngineError(SETUP);
  try { validateEndpointUrl(baseUrl); } catch (e) { throw new HyperBotsEngineError(`${(e as Error).message} (Settings → Connections → AI endpoint)`); }
  return hyperUnlockEndpoint(baseUrl, model, str('protected_key'), unprotect);
}

export async function hyperUnlockEndpoint(baseUrl: string, model: string, protectedKey: string, unprotect: (key: string) => Promise<string>): Promise<HyperBotsEndpoint> {
  let apiKey = '';
  if (protectedKey) {
    try {
      apiKey = await unprotect(protectedKey);
    } catch {
      // The Windows credential store can temporarily fail while the session becomes available.
      await delay(250);
      try {
        apiKey = await unprotect(protectedKey);
      } catch {
        throw new HyperBotsEngineError(HYPER_BOTS_KEY_UNREADABLE, null, { kind: 'key' });
      }
    }
  }
  return { baseUrl, apiKey, defaultModel: model };
}
/** Both OpenAI transports send one JSON event per SSE data line. Bound the wire data
 * independently of the program limit (usage and reasoning events can be large). */
async function hyperReadStream(res: Response, emit: (delta: string) => void, signal: AbortSignal) {
  if (!res.body) throw new HyperBotsEngineError('Empty model stream.');
  const reader = res.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  const decoder = new TextDecoder();
  let pending = '', bytes = 0;
  let sawEvent = false, stopped = false;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      bytes += value?.byteLength ?? 0;
      if (bytes > HYPER_BOTS_MAX_BODY) throw new HyperBotsEngineError('Model stream too large.');
      const lines = (pending + decoder.decode(value, { stream: !done })).split('\n');
      pending = done ? '' : lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data) continue;
        if (data === '[DONE]') return;
        sawEvent = true;
        let event;
        try { event = JSON.parse(data); } catch { throw new HyperBotsEngineError('Invalid model stream.'); }
        if (event.error || ['error', 'response.failed', 'response.incomplete', 'response.cancelled'].includes(event.type)) {
          throw new HyperBotsEngineError('The model stream was incomplete.', res.status);
        }
        if (event.type === 'response.output_item.done') requireCompletedResponse(event.item, res.status);
        if (event.type === 'response.completed') {
          requireCompletedResponse(event.response, res.status);
          return;
        }
        checkFinishReason(event.choices?.[0]?.finish_reason, res.status);
        if (event.choices?.[0]?.finish_reason === 'stop') stopped = true;
        const delta = event.type === 'response.output_text.delta' ? event.delta : event.choices?.[0]?.delta?.content;
        if (typeof delta === 'string') emit(delta);
        signal.throwIfAborted();
      }
      if (done) {
        // A JSON-only endpoint can legitimately emit no SSE events. Once streaming starts,
        // a disconnected reader must never turn a partial but parseable app into a final result.
        if (sawEvent && !stopped) throw new HyperBotsEngineError('The model stream was incomplete.', res.status);
        return;
      }
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
  }
}

/** Reads an SSE agent stream (Responses or Chat Completions), emitting reasoning & text deltas while reconstructing the final response JSON. */
async function hyperReadAgentStream(
  res: Response,
  callbacks: HyperSampleStreamCallbacks,
  responses: boolean,
  signal: AbortSignal,
  maxBytes = 4 * 1024 * 1024,
): Promise<string> {
  if (!res.body) throw new HyperBotsEngineError('Empty model stream.', res.status, { kind: 'stream-cut' });
  const reader = res.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  const decoder = new TextDecoder();
  let pending = '', bytes = 0, rawBody = '';
  let completedResponse: unknown = null;
  let content = '', providerReasoning = '';
  let finishReason: string | null = null;
  let usage: unknown;
  const toolCalls = new Map<number, { id: string; type: 'function'; function: { name: string; arguments: string } }>();
  const responseItems: unknown[] = [];
  let sawEvent = false, sawDone = false;
  let thoughtChars = 0;
  const thoughtDelta = (chunk: string) => {
    const text = chunk.slice(0, HYPER_THOUGHT_MAX_CHARS - thoughtChars);
    thoughtChars += text.length;
    if (text) callbacks.onThoughtDelta?.(text);
  };
  const splitter = new HyperThinkStreamSplitter();
  const outputDelta = (chunk: string, final = false) => {
    // Keep the original for the same final parsing as plain JSON, including whitespace and paragraph breaks.
    content += chunk;
    const part = final ? splitter.flush() : splitter.push(chunk);
    if (part.thought) thoughtDelta(part.thought);
    if (part.content) callbacks.onDelta?.(part.content);
  };
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      bytes += value?.byteLength ?? 0;
      if (bytes > maxBytes) throw new HyperBotsEngineError(`response body exceeds ${maxBytes} bytes`, res.status, { kind: 'body-cap' });
      const decoded = decoder.decode(value, { stream: !done });
      if (!sawEvent) rawBody += decoded;
      const lines = (pending + decoded).split('\n');
      pending = done ? '' : lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data) continue;
        if (data === '[DONE]') { sawDone = true; continue; }
        sawEvent = true;
        rawBody = '';
        let event: any;
        try { event = JSON.parse(data); } catch { throw new HyperBotsEngineError('Invalid model stream.', res.status, { kind: 'stream-cut' }); }
        if (event.error || event.type === 'error' || event.type === 'response.failed' || event.type === 'response.cancelled') {
          throw new HyperBotsEngineError('The model stream was incomplete.', res.status, { kind: 'stream-cut' });
        }
        if (responses) {
          if (event.type === 'response.reasoning_summary_part.added') {
            if (providerReasoning.trim() && !providerReasoning.endsWith('\n\n')) {
              providerReasoning += '\n\n';
              thoughtDelta('\n\n');
            }
          } else if ((event.type === 'response.reasoning_summary_text.delta' || event.type === 'response.reasoning_text.delta') && typeof event.delta === 'string') {
            providerReasoning += event.delta;
            thoughtDelta(event.delta);
          } else if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') {
            outputDelta(event.delta);
          } else if (event.type === 'response.output_item.done' && event.item) {
            responseItems.push(event.item);
          } else if ((event.type === 'response.completed' || event.type === 'response.incomplete') && event.response) {
            completedResponse = event.response;
          }
          continue;
        }
        if (event.usage) usage = event.usage;
        const choice = Array.isArray(event.choices) ? event.choices[0] : undefined;
        if (!choice) continue;
        if (typeof choice.finish_reason === 'string') finishReason = choice.finish_reason;
        const delta = choice.delta;
        if (delta && typeof delta === 'object') {
          const thoughtChunk = hyperChatReasoningDelta(delta as Record<string, unknown>);
          if (thoughtChunk) {
            providerReasoning += thoughtChunk;
            thoughtDelta(thoughtChunk);
          }
          if (typeof delta.content === 'string' && delta.content) outputDelta(delta.content);
          if (Array.isArray(delta.tool_calls)) {
            for (const part of delta.tool_calls) {
              const index = typeof part?.index === 'number' ? part.index : toolCalls.size;
              const entry = toolCalls.get(index) ?? { id: '', type: 'function' as const, function: { name: '', arguments: '' } };
              if (typeof part?.id === 'string' && part.id) entry.id = part.id;
              if (typeof part?.function?.name === 'string') entry.function.name += part.function.name;
              if (typeof part?.function?.arguments === 'string') entry.function.arguments += part.function.arguments;
              toolCalls.set(index, entry);
            }
          }
        }
      }
      if (done) break;
    }
    outputDelta('', true);
    if (!sawEvent) {
      if (rawBody.trim().startsWith('{')) return rawBody;
      throw new HyperBotsEngineError('Empty model stream.', res.status, { kind: 'stream-cut' });
    }
    // A disconnected stream can contain valid-looking tool arguments. Never dispatch an unfinished turn.
    if (!sawDone && !(responses ? completedResponse : finishReason)) {
      throw new HyperBotsEngineError('The model stream was incomplete.', res.status, { kind: 'stream-cut' });
    }
    if (responses) {
      const result = (completedResponse ?? { status: 'completed', output: responseItems }) as Record<string, unknown>;
      const output = Array.isArray(result.output) ? result.output : responseItems;
      if (providerReasoning && !hyperExtractReasoningSummary({ output }, true)) {
        output.unshift({ type: 'reasoning', summary: [{ type: 'summary_text', text: providerReasoning }] });
      }
      if (!completedResponse && content && !output.some(item => item?.type === 'message')) {
        output.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: content }] });
      }
      return JSON.stringify({ ...result, output });
    }
    const calls = [...toolCalls.entries()].sort((a, b) => a[0] - b[0]).map(([, call]) => call);
    const message: Record<string, unknown> = {
      role: 'assistant',
      content: content || null,
      ...(providerReasoning && { reasoning_content: providerReasoning }),
      ...(calls.length && { tool_calls: calls }),
    };
    return JSON.stringify({
      choices: [{ finish_reason: finishReason ?? (calls.length ? 'tool_calls' : 'stop'), message }],
      ...(usage !== undefined && { usage }),
    });
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
  }
}
