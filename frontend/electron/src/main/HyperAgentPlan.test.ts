import { expect, it } from 'vitest';
import { applyHyperAgentPlan, hyperAgentPlanSummary } from './HyperAgentPlan';
import { HyperAgentToolError } from './HyperAgentTypes';
import type { HyperAgentPlan } from '@shared/HyperAgent';
const plan = (steps: Array<{ step: string; status: 'pending' | 'in_progress' | 'completed' | 'cancelled' }>) => ({ plan: steps });
it('validates plan size, text lengths and one active step', () => {
  for (const value of [plan([]), plan(Array(13).fill({ step: 'Read', status: 'pending' })), plan([{ step: 'x'.repeat(201), status: 'pending' }]), plan([{ step: 'Read', status: 'in_progress' }, { step: 'Build', status: 'in_progress' }])])
    expect(applyHyperAgentPlan(undefined, value)).toBeInstanceOf(HyperAgentToolError);
});
it('rejects an unchanged resend and accepts an honest cancellation', () => {
  const first = applyHyperAgentPlan(undefined, plan([{ step: 'Read', status: 'in_progress' }, { step: 'Build', status: 'pending' }]));
  if (first instanceof HyperAgentToolError) throw first;
  expect(applyHyperAgentPlan(first.plan, plan(first.plan.plan))).toBeInstanceOf(HyperAgentToolError);
  const result = applyHyperAgentPlan(first.plan, { explanation: 'The owner changed scope', ...plan([{ step: 'Read', status: 'completed' }, { step: 'Build', status: 'cancelled' }]) });
  expect(result).not.toBeInstanceOf(HyperAgentToolError);
});
it('accepts pending-to-completed with a corrective note and emits only a concise summary', () => {
  const previous: HyperAgentPlan = { ...plan([{ step: 'בדיקת היישום', status: 'pending' }]), updatedAt: new Date().toISOString() };
  const result = applyHyperAgentPlan(previous, plan([{ step: 'בדיקת היישום', status: 'completed' }]));
  if (result instanceof HyperAgentToolError) throw result;
  expect(result.note).toContain('pending to completed');
  expect(hyperAgentPlanSummary(result.plan, result.note)).toContain('1/1 completed');
});
