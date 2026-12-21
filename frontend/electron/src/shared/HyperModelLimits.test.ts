import { expect, it } from 'vitest';
import { hyperKnownModelLimits } from './HyperModelLimits';
import { hyperRegistry, hyperResolveModel } from './HyperModels';

it('uses exact known IDs and conservative limits for custom aliases', () => {
  expect(hyperKnownModelLimits('gpt-6.1-sol')).toEqual({ contextWindow: 500000, maxOutputTokens: 128000 });
  expect(hyperKnownModelLimits('openai/gpt-6.1-terra').contextWindow).toBe(500000);
  expect(hyperKnownModelLimits('anthropic/claude-opus-5.5').contextWindow).toBe(1000000);
  expect(hyperKnownModelLimits('claude-opus-5.5-custom')).toEqual({ contextWindow: 200000, maxOutputTokens: 32000 });
  expect(hyperKnownModelLimits('mai-code-2-flash')).toEqual({ contextWindow: 200000, maxOutputTokens: 32000 });
});
it('preserves explicit main-side limit overrides without inventing reasoning levels', () => {
  const registry = hyperRegistry({ primary: { name: '', discovered: [], overrides: [{ id: 'local', contextWindow: 64000, maxOutputTokens: 8000 }] }, endpoints: [] });
  expect(hyperResolveModel('local', registry.primary.overrides[0])).toEqual({ id: 'local', contextWindow: 64000, maxOutputTokens: 8000 });
});
