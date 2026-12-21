import { useEffect, useState } from 'react';
import type { HyperAgentPlan, HyperAgentScope } from '@shared/HyperAgent';

/** Live plans update locally; high-frequency agent events do not reload a bot snapshot. */
export function useHyperAgentPlan(scope: HyperAgentScope | undefined, initial?: HyperAgentPlan) {
  const [plan, setPlan] = useState(initial);
  useEffect(() => { setPlan(previous => !previous || initial && initial.updatedAt >= previous.updatedAt ? initial : previous); }, [initial]);
  useEffect(() => {
    setPlan(initial);
    if (!scope || typeof window === 'undefined') return;
    const receive = (next: HyperAgentPlan) => setPlan(current => !current || next.updatedAt >= current.updatedAt ? next : current);
    if (scope.kind === 'bot-run') return window.hypertask?.hyperBots?.onEvent?.(event => {
      if (event.type === 'agent' && event.runId === scope.id && event.roomId === scope.roomId && event.event.kind === 'plan.updated') receive(event.event.plan);
    });
    return window.hypertask?.hyperApps?.onProgress?.(update => {
      if (update.id === scope.id && update.event?.kind === 'plan.updated') receive(update.event.plan);
    });
    // A scope is an identity, not a new subscription on every parent render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope?.kind, scope?.id]);
  return plan;
}
