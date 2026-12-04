import { useSyncExternalStore } from 'react';

/**
 * Settings → Desktop → Developer mode, for any renderer view. Loaded once from main, then kept current by main's
 * settings-changed broadcast (and by the Desktop page right after it saves), so open UI such as Bot settings updates
 * as soon as the switch changes. Off until main answers.
 */
let developerMode = false;
let started = false;
const listeners = new Set<() => void>();

function set(next: boolean): void {
  if (next === developerMode) return;
  developerMode = next;
  for (const listener of listeners) listener();
}

function start(): void {
  if (started) return;
  started = true;
  const desktop = typeof window === 'undefined' ? undefined : window.hypertask?.desktop;
  desktop?.onSettingsChanged?.(snapshot => set(snapshot?.developerMode === true));
  void desktop?.getSettings?.().then(snapshot => set(snapshot?.developerMode === true), () => { /* stays off */ });
}

export const hyperDeveloperMode = {
  get: () => developerMode,
  set,
  subscribe(listener: () => void): () => void {
    start();
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};

export function useHyperDeveloperMode(): boolean {
  return useSyncExternalStore(hyperDeveloperMode.subscribe, hyperDeveloperMode.get, () => false);
}
