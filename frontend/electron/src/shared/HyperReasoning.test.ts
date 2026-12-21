import { expect, it } from 'vitest';
import { hyperKnownEfforts } from './HyperReasoning';
import { hyperOptions, hyperResolveModel } from './HyperModels';

const levels = ['low', 'medium', 'high', 'xhigh', 'max'];
it.each(['claude-opus-5.5', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5.5', 'claude-sonnet-5-5', 'claude-sonnet-5', 'anthropic/claude-opus-5.5', 'mai-code-2-flash', 'microsoft/mai-code-2-flash'])('limits %s to measured thinking levels', id => {
  expect(hyperKnownEfforts(id)).toEqual(levels);
  const model = hyperResolveModel(id);
  expect(hyperOptions(model, { endpoint: 'primary', id, effort: 'none' }).effort).toBe(id.includes('mai-') ? 'medium' : 'high');
  expect(hyperOptions(model, { endpoint: 'primary', id, effort: 'max' }).effort).toBe('max');
});
it.each(['claude-haiku-5.5', 'claude-haiku-5-5', 'mai-code-2'])('allows disabled thinking for %s', id => {
  expect(hyperKnownEfforts(id)).toEqual(['none', ...levels]);
});
it.each(['claude-haiku-4.5', 'claude-haiku-4-5', 'claude-opus-4.5', 'claude-opus-5.5-custom', 'claude-sonnet-5-6', 'mai-code-20', 'mai-code-2-preview', 'custom/claude-opus-5.5'])('does not invent capabilities for %s', id => {
  expect(hyperKnownEfforts(id)).toBeUndefined();
});
it('respects explicit provider opt-out and defaults', () => {
  expect(hyperResolveModel('claude-opus-5.5', undefined, { efforts: [] }).defaultEffort).toBeUndefined();
  expect(hyperResolveModel('claude-opus-5.5', undefined, { efforts: ['low', 'high'], defaultEffort: 'low' }).defaultEffort).toBe('low');
});
