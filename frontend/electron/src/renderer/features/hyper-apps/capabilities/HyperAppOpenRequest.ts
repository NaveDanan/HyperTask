import { useSyncExternalStore } from 'react';

/** An app to open in the Apps page, for example from one of its notifications. */
export interface HyperAppOpenRequest { appId: string; workspaceId: string }
let pending: HyperAppOpenRequest | null = null;
const listeners = new Set<() => void>();

/** Asks the Apps page to open an app; it takes the request when it is (or becomes) visible. */
export function hyperAppRequestOpen(request: HyperAppOpenRequest) {
  pending = request;
  for (const listener of listeners) listener();
}
export function hyperAppTakeOpen(): HyperAppOpenRequest | null {
  const request = pending;
  pending = null;
  return request;
}
export function useHyperAppOpenRequest(): HyperAppOpenRequest | null {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => pending);
}
