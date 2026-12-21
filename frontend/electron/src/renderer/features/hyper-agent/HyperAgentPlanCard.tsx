import { Check, Circle, LoaderCircle, Minus } from 'lucide-react';
import type { HyperAgentPlan, HyperAgentScope } from '@shared/HyperAgent';
import { useTr } from '@/i18n';
import { useHyperAgentPlan } from './useHyperAgentRun';
import './HyperAgent.css';

/** Shared checklist for the Apps build and bot run. The owner-facing spec card remains separate. */
export function HyperAgentPlanCard({ plan: initial, scope }: { plan?: HyperAgentPlan; scope?: HyperAgentScope }) {
  const { tr } = useTr(), plan = useHyperAgentPlan(scope, initial);
  if (!plan) return null;
  const open = plan.plan.some(item => item.status === 'pending' || item.status === 'in_progress');
  const done = plan.plan.filter(item => item.status === 'completed' || item.status === 'cancelled').length;
  return <details className="hyper-agent-plan" open={open}>
    <summary><span>{tr('hyperAgent.plan.title')}</span><bdi>{done} / {plan.plan.length}</bdi></summary>
    {plan.explanation && <p dir="auto">{plan.explanation}</p>}
    <ol aria-label={tr('hyperAgent.plan.title')}>
      {plan.plan.map((item, index) => {
        const Icon = item.status === 'completed' ? Check : item.status === 'cancelled' ? Minus : item.status === 'in_progress' ? LoaderCircle : Circle;
        return <li key={index} data-status={item.status}><Icon size={15} aria-hidden="true" /><span dir="auto">{item.step}</span><span className="hyper-agent-sr-only">{tr('hyperAgent.plan.' + item.status)}</span></li>;
      })}
    </ol>
  </details>;
}
