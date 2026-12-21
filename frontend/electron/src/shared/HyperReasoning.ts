export const hyperEfforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type HyperEffort = typeof hyperEfforts[number];
export type HyperReasoning = { efforts: HyperEffort[]; defaultEffort?: HyperEffort };

// ID-only catalogues. Match documented families and dated snapshots exactly
// so chat aliases, embeddings and unrelated custom models don't inherit options.
// https://developers.openai.com/api/docs/models/
export function hyperKnownEfforts(id: string): HyperEffort[] | undefined {
  const proxyName = id.replace(/^(anthropic|microsoft)\//i, '').toLowerCase();
  const extended: HyperEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
  // These proxy families were validated with /v1/responses. Haiku 4.5 ignores
  // effort entirely; Opus/Sonnet 5.x and MAI Flash reject disabled thinking.
  if (/^claude-(opus|sonnet)-(5|5[.-]5)$/.test(proxyName) || proxyName === 'mai-code-2-flash') return extended;
  if (/^claude-haiku-5[.-]5$/.test(proxyName) || proxyName === 'mai-code-2') return ['none', ...extended];
  const name = id.replace(/^openai\//, '').replace(/-\d{4}-\d{2}-\d{2}$/, '');
  const standard: HyperEffort[] = ['low', 'medium', 'high'];
  if (/^(o1|o3|o3-mini|o4-mini|gpt-oss-(20b|120b)|gpt-5(\.1)?-codex)$/.test(name)) return standard;
  if (/^gpt-5(-mini|-nano)?$/.test(name)) return ['minimal', ...standard];
  if (name === 'gpt-5.1') return ['none', ...standard];
  if (/^gpt-5\.(2|4|5)-pro$/.test(name)) return ['medium', 'high', 'xhigh'];
  if (/^gpt-5\.(1-codex-max|[23]-codex)$/.test(name)) return [...standard, 'xhigh'];
  if (/^gpt-5\.(2|4(-mini|-nano)?|5)$/.test(name)) return ['none', ...standard, 'xhigh'];
  if (/^gpt-(5\.6(-(sol|terra|luna))?|6-(sol|luna)|6\.1-terra)$/.test(name)) return ['none', ...standard, 'xhigh', 'max'];
  if (/^gpt-6(-astra|\.1-sol|\.2-(astra|sol)|\.3-astra)$/.test(name)) return [...standard, 'xhigh', 'max'];
}

export function hyperKnownDefaultEffort(id: string): HyperEffort | undefined {
  if (!hyperKnownEfforts(id)) return;
  const name = id.replace(/^(anthropic|microsoft)\//i, '').toLowerCase();
  if (name.startsWith('claude-')) return 'high';
  if (name.startsWith('mai-')) return 'medium';
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

/** Project only explicit effort lists. A generic reasoning flag doesn't identify valid levels. */
export function hyperReportedReasoning(entry: Record<string, unknown>): HyperReasoning | undefined {
  const capabilities = record(entry.capabilities);
  const reasoning = record(entry.reasoning ?? capabilities.reasoning);
  if (entry.reasoning === false || capabilities.reasoning === false || entry.supports_reasoning === false || reasoning.supported === false) return { efforts: [] };
  const levels = [
    entry.supported_reasoning_levels, entry.supported_reasoning_efforts, entry.reasoning_efforts,
    entry.reasoning_effort_levels, entry.reasoning_levels, entry.thinking_levels, entry.supportedReasoningEfforts,
    entry.supportedReasoningLevels, entry.reasoningEfforts, capabilities.reasoning_efforts, capabilities.reasoning_effort,
    capabilities.thinking_levels, reasoning.efforts, reasoning.levels, reasoning.supported_efforts,
    record(entry.reasoning_effort).enum, entry.reasoning_effort,
  ].find(Array.isArray);
  if (!levels) return;
  const available = new Set(levels.map(level => typeof level === 'string' ? level : record(level).effort ?? record(level).value ?? record(level).id));
  const efforts = hyperEfforts.filter(level => available.has(level));
  const preferred = entry.default_reasoning_effort ?? entry.default_reasoning_level ?? entry.defaultReasoningEffort
    ?? reasoning.default_effort ?? reasoning.default ?? record(entry.reasoning_effort).default;
  const defaultEffort = efforts.find(level => level === preferred);
  return defaultEffort ? { efforts, defaultEffort } : { efforts };
}
