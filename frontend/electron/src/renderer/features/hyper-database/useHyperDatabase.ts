import { useEffect, useMemo } from 'react';
import { useStore } from 'zustand';
import { HYPER_HUB_SOURCE_LINK_FIELD_NAME, hyperHubInternalFieldIds, hyperMatchesHubSyncField } from '@shared/HyperHubSyncFields';
import { HyperDatabaseController } from './HyperDatabaseController';
import type { HyperDatabaseState } from './HyperDatabaseTypes';
import type { HyperDatabaseBackend } from './HyperDatabaseBackend';
/** Stable controller identity for a view; React StrictMode mount replay is supported. */
export function useHyperDatabase(viewId: string, backend?: HyperDatabaseBackend) {
  const controller = useMemo(() => new HyperDatabaseController(viewId, backend), [viewId, backend]);
  useEffect(() => { void controller.open(); return () => controller.dispose(); }, [controller]);
  const state = useStore(controller.store);
  return { controller, state };
}

/** Subscribe a cell/row child to only the slice it renders. Selector results must be stable. */
export function useHyperDatabaseSelector<T>(controller: HyperDatabaseController, selector: (state: HyperDatabaseState) => T): T {
  return useStore(controller.store, selector);
}

/** Project the schema for UI consumers while leaving controller and sync state intact. */
export function useHyperDatabaseDisplayState(state: HyperDatabaseState): HyperDatabaseState {
  const fields = useMemo(() => {
    const internal = hyperHubInternalFieldIds(state.fields.map(field => field.proto));
    return internal.size ? state.fields.filter(field => !internal.has(field.id)) : state.fields;
  }, [state.fields]);
  return fields === state.fields ? state : { ...state, fields };
}

/** A Hub mirror's hidden Source link when people can use it, such as a Jira key or a document URL, never a hypertask: or outlook: reference. */
export function hyperHubDisplaySourceLink(state: HyperDatabaseState, rowId: string | null): string | undefined {
  if (!rowId) return undefined;
  const internal = hyperHubInternalFieldIds(state.fields.map(field => field.proto));
  const field = state.fields.find(field => internal.has(field.id) && hyperMatchesHubSyncField(field.proto, HYPER_HUB_SOURCE_LINK_FIELD_NAME));
  const cell = field ? state.cells[rowId]?.[field.id] : undefined;
  const link = cell?.kind === 'text' ? cell.text.trim() : '';
  return link && !/^(hypertask|outlook):/i.test(link) ? link : undefined;
}
