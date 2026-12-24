import { Check, ChevronRight, Circle, Minus } from 'lucide-react';
import type { HyperAgentPlan, HyperAgentScope } from '@shared/HyperAgent';
import { useTr } from '@/i18n';
import { cn } from '@/lib/utils';
import { HyperBotSpinner } from '@/features/hyper-bots/HyperBotSpinner';
import { useHyperAgentPlan } from './useHyperAgentRun';
import './HyperAgent.css';

/** Shared checklist for the Apps build and bot run. The owner-facing spec card remains separate. */
export function HyperAgentPlanCard({
  plan: initial,
  scope,
  variant = 'card',
  open: controlledOpen,
  onToggle,
  outcome,
}: {
  plan?: HyperAgentPlan;
  scope?: HyperAgentScope;
  variant?: 'card' | 'inline';
  open?: boolean;
  onToggle?: (open: boolean) => void;
  /** How the run ended when it did not finish: steps the model marked done are its own claims, not checked results. */
  outcome?: 'failed' | 'stopped';
}) {
  const { tr } = useTr();
  const plan = useHyperAgentPlan(scope, initial);
  if (!plan) return null;
  const hasOpenSteps = plan.plan.some(item => item.status === 'pending' || item.status === 'in_progress');
  const open = controlledOpen !== undefined ? controlledOpen : hasOpenSteps || outcome === 'failed';
  const done = plan.plan.filter(item => item.status === 'completed' || item.status === 'cancelled').length;
  return (
    <details
      className={cn('hyper-agent-plan', variant === 'inline' && 'hyper-agent-plan--inline')}
      data-outcome={outcome}
      open={open}
      onToggle={onToggle ? event => onToggle(event.currentTarget.open) : undefined}
    >
      <summary>
        <span className="hyper-agent-plan__heading">
          <ChevronRight size={13} aria-hidden="true" className="hyper-agent-plan__chevron hyper-mirror-icon" />
          <span>{tr('hyperAgent.plan.title')}</span>
        </span>
        <span className="hyper-agent-plan__count">
          {outcome === 'failed' && <span className="hyper-agent-plan__failed">{tr('hyperAgent.plan.failed')}</span>}
          <bdi>{done} / {plan.plan.length}</bdi>
        </span>
      </summary>
      {outcome === 'failed' && <p className="hyper-agent-plan__outcome">{tr('hyperAgent.plan.failedNote')}</p>}
      {plan.explanation && <p dir="auto">{plan.explanation}</p>}
      <ol aria-label={tr('hyperAgent.plan.title')}>
        {plan.plan.map((item, index) => (
          <li key={index} data-status={item.status}>
            <span className="hyper-agent-plan__icon" aria-hidden="true">
              {item.status === 'in_progress' && !outcome ? (
                <HyperBotSpinner size={14} tone="accent" />
              ) : item.status === 'completed' ? (
                <Check size={14} strokeWidth={2} />
              ) : item.status === 'cancelled' ? (
                <Minus size={14} />
              ) : (
                <Circle size={13} strokeWidth={1.6} />
              )}
            </span>
            <span className="hyper-agent-plan__step" dir="auto">{item.step}</span>
            <span className="hyper-agent-sr-only">{tr('hyperAgent.plan.' + item.status)}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}
