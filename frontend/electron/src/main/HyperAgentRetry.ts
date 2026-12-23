export type HyperAgentErrorClass = { kind: 'never' } | { kind: 'overflow'; window?: number }
  | { kind: 'serverDirected'; delayMs: number } | { kind: 'backoff' } | { kind: 'timeout' } | { kind: 'connection' }
  | { kind: 'downgrade'; capability: 'toolChoice' | 'maxTokens' | 'stream' | 'reasoningSummary' | 'reasoning' | 'mergeUserMessages' | 'noVision' };

export function hyperAgentRetryAfter(headers: Headers, now = Date.now()): number | null {
  const ms = headers.get('retry-after-ms');
  if (ms !== null && /^\d+(?:\.\d+)?$/.test(ms)) return Math.min(900_000, Number(ms));
  const value = headers.get('retry-after');
  if (value === null) return null;
  const delay = /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(delay) ? Math.min(900_000, Math.max(0, delay)) : null;
}

export function classifyHyperAgentError(error: unknown): HyperAgentErrorClass {
  const e = error as { kind?: string; status?: number; code?: string; body?: string; message?: string; retryAfterMs?: number };
  const text = e?.body ?? e?.message ?? '';
  const code = e?.code ?? '';
  if (e?.kind === 'redirect' || e?.kind === 'key' || /CERT_|UNABLE_TO_VERIFY|SELF_SIGNED|ERR_TLS/.test(code)) return { kind: 'never' };
  if (/quota_exceeded|insufficient_quota|monthly quota|billing (?:limit|quota)|credit balance.*(?:low|exhausted)/i.test(text)) return { kind: 'never' };
  // Overflow may be reported as HTTP 400; recognize it before generic capability failures.
  if (e?.status === 413 || /context_length_exceeded|model_context_window_exceeded|maximum context length|context window.*exceed|input.*too (?:large|long)|too many (?:input )?tokens/i.test(text)) {
    const window = /maximum context length is\s*([\d,]+)\s*tokens/i.exec(text);
    return { kind: 'overflow', ...(window && { window: Number(window[1]!.replaceAll(',', '')) }) };
  }
  if (e?.status === 400) {
    if (/image|vision/i.test(text) && /unsupported|not support|not allowed|does not|cannot/i.test(text)) return { kind: 'downgrade', capability: 'noVision' };
    if (/tool_choice|tool choice/i.test(text)) return { kind: 'downgrade', capability: 'toolChoice' };
    if (/max_completion_tokens|max_tokens|max_output_tokens/i.test(text)) return { kind: 'downgrade', capability: 'maxTokens' };
    // A refused reasoning summary drops only the summary; effort and encrypted reasoning state stay.
    if (/reasoning\.summary|reasoning[^\n]*summar(?:y|ies)|\bsummary\b/i.test(text) && !/encrypted_content/i.test(text)) {
      return { kind: 'downgrade', capability: 'reasoningSummary' };
    }
    if (/\bstream(?:ing)?\b/i.test(text)) return { kind: 'downgrade', capability: 'stream' };
    if (/encrypted_content|reasoning|include/i.test(text)) return { kind: 'downgrade', capability: 'reasoning' };
    if (/alternat|consecutive.*user|user.*consecutive/i.test(text)) return { kind: 'downgrade', capability: 'mergeUserMessages' };
    return { kind: 'never' };
  }
  if ([401, 403, 404, 422].includes(e?.status ?? 0) || /content.policy|content.filter/i.test(text)) return { kind: 'never' };
  if ([429, 503].includes(e?.status ?? 0) && typeof e.retryAfterMs === 'number') return { kind: 'serverDirected', delayMs: Math.min(900_000, e.retryAfterMs) };
  if (/^(ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ENETDOWN)$/.test(code)) return { kind: 'connection' };
  if (e?.kind === 'timeout' || e?.kind === 'idle') return { kind: 'timeout' };
  if ([429, 500, 502, 503, 504, 529].includes(e?.status ?? 0) || e?.kind === 'shape' || e?.kind === 'stream-cut') return { kind: 'backoff' };
  return { kind: 'never' };
}

export function waitHyperAgentRetry(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); resolve(); };
    const abort = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(signal.reason ?? new DOMException('Aborted', 'AbortError')); };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}
