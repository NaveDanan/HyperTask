export interface HyperModelLimits { contextWindow: number; maxOutputTokens: number }
/** Conservative working windows from the local Codex catalog; provider output limits from OpenCode's catalog.
 * Exact IDs only: unknown aliases must not silently inherit a larger context. Live refusals/probes refine these. */
const known: Record<string, HyperModelLimits> = Object.fromEntries([
  ...['gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6.2-sol'].map(id => [id, { contextWindow: 500000, maxOutputTokens: 128000 }]),
  ...['gpt-6-sol', 'gpt-6-luna', 'gpt-6-astra', 'gpt-6.2-astra', 'gpt-6.3-astra', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna',
    'gpt-5', 'gpt-5-mini', 'gpt-5-nano', 'gpt-5.1', 'gpt-5.1-codex', 'gpt-5.1-codex-max', 'gpt-5.2', 'gpt-5.2-pro', 'gpt-5.2-codex', 'gpt-5.3-codex',
    'gpt-5.4', 'gpt-5.4-mini', 'gpt-5.4-nano', 'gpt-5.4-pro', 'gpt-5.5', 'gpt-5.5-pro', 'gpt-5.6'].map(id => [id, { contextWindow: 272000, maxOutputTokens: 128000 }]),
  ...['claude-opus-5', 'claude-opus-5.5', 'claude-opus-5-5', 'claude-sonnet-5', 'claude-sonnet-5.5', 'claude-sonnet-5-5', 'claude-haiku-5.5', 'claude-haiku-5-5']
    .map(id => [id, { contextWindow: 1000000, maxOutputTokens: 128000 }]),
  ...['claude-opus-4.5', 'claude-opus-4-5', 'claude-sonnet-4.5', 'claude-sonnet-4-5', 'claude-haiku-4.5', 'claude-haiku-4-5']
    .map(id => [id, { contextWindow: 200000, maxOutputTokens: 64000 }]),
  // MAI proxy does not publish a reliable limit: intentionally conservative until measured.
  ...['mai-code-2', 'mai-code-2-flash'].map(id => [id, { contextWindow: 200000, maxOutputTokens: 32000 }]),
]);
export function hyperKnownModelLimits(id: string): HyperModelLimits {
  const name = id.replace(/^(openai|anthropic|microsoft)\//, '');
  return { ...known[name] ?? { contextWindow: 200000, maxOutputTokens: 32000 } };
}
