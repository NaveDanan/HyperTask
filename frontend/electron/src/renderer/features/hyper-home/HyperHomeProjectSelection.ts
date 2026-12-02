import { useCallback } from 'react';
import { create } from 'zustand';
import { hyperProjectKey } from '@shared/HyperGeneralAggregation';
export const HYPER_GENERAL_UNASSIGNED_PROJECT = '__hyper_home_unassigned_project__';
const empty: ReadonlySet<string> = new Set();
const useSelection = create<{ scopes: Record<string, ReadonlySet<string>> }>(() => ({ scopes: {} }));
export function useHyperHomeProjectSelection(scope: string) {
  const selectedProjects = useSelection(state => state.scopes[scope] ?? empty);
  const toggleProject = useCallback((key: string) => useSelection.setState(state => {
    const next = new Set(state.scopes[scope]); if (next.has(key)) next.delete(key); else next.add(key);
    return { scopes: { ...state.scopes, [scope]: next } };
  }), [scope]);
  const selectAllProjects = useCallback(() => useSelection.setState(state => ({ scopes: { ...state.scopes, [scope]: empty } })), [scope]);
  return { selectedProjects, toggleProject, selectAllProjects };
}
export function hyperMatchesProjectName(name: string | undefined, selected: ReadonlySet<string>) {
  return !selected.size || selected.has(name ? hyperProjectKey(name) : HYPER_GENERAL_UNASSIGNED_PROJECT);
}
