// Wires the window bridge handler (HyperWindowBridgeHandler.ts) to the live tabs store and colour theme. Started by
// the signed-in home screen (DesktopHomeScreen) for its account and workspace; it stops when the home screen unmounts.
import { useEffect } from 'react';
import { FolderEventGetView } from '@/backend/events';
import { useWorkspaceStore } from '../sidebar/stores/workspace-store';
import { appearanceModeOf, readThemeHalvesRaw, themeActions, useAppearanceStore } from '@/theme/appearance-store';
import { BUILT_IN_THEMES, getThemeModes } from '@/theme/HyperThemeLibrary';
import { tabsActions, useTabsStore } from '../tabs/tabs-store';
import { hyperTabHasUnsavedEdits } from '../tabs/HyperTabGuards';
import { HyperWindowCancelSchema, hyperWindowAccountKey, type HyperWindowMessage } from '@shared/HyperWindowBridge';
import { hyperWindowAnswer, hyperWindowPageIds, type HyperWindowBridgeDeps } from '@shared/HyperWindowBridgeHandler';

/** The session the handler answers in: the account key (empty until known) and a random ID per start. */
export interface HyperWindowSession { accountId(): string; sessionId: string }

export function hyperWindowBridgeDeps(workspaceId: string, session: HyperWindowSession): HyperWindowBridgeDeps {
  return {
    workspaceId: () => workspaceId,
    accountId: () => session.accountId(),
    sessionId: () => session.sessionId,
    now: () => Date.now(),
    tabs: () => useTabsStore.getState(),
    getView: async (viewId) => {
      const result = await FolderEventGetView({ value: viewId });
      return result.ok ? result.value : null;
    },
    openView: (view, newTab) => (newTab ? tabsActions.openViewInNewTab(view) : tabsActions.openView(view)),
    selectTab: (index) => tabsActions.selectTab(index),
    closeTab: (pluginId) => tabsActions.closeTab(pluginId),
    togglePin: (pluginId) => tabsActions.togglePin(pluginId),
    // Every editor in the tab: its page, a row page, the side view (mounted while hidden) and editors inside the tab.
    unsaved: (tab) => hyperTabHasUnsavedEdits(tab.key, ...hyperWindowPageIds(tab.plugin), ...hyperWindowPageIds(tab.secondary)),
    theme: () => {
      const state = useAppearanceStore.getState();
      const halves = readThemeHalvesRaw();
      return {
        preference: state.themePreference,
        halves: halves.light === undefined && halves.dark === undefined ? null : halves,
        mode: appearanceModeOf(state),
        themes: [
          ...BUILT_IN_THEMES.map((theme) => ({ id: theme.id, label: theme.label, modes: getThemeModes(theme), builtIn: true })),
          ...state.libraryThemes.map((theme) => ({ id: theme.id, label: theme.label, modes: getThemeModes(theme), builtIn: false })),
        ],
      };
    },
    // As the Appearance page's theme picker: a whole theme replaces a light/dark mix; Default is the standard palette
    // for the current light/dark mode.
    setTheme: async (themeId) => {
      if (themeId !== 'default') return themeActions.setTheme(themeId);
      const mode = appearanceModeOf();
      return themeActions.setTheme(mode === 'system' ? 'system' : mode);
    },
  };
}

/** Answers main's window requests for this account and workspace until the returned stop is called. */
export function startHyperWindowBridge(workspaceId: string, user: { userAuthType: number; id: bigint; email: string }): () => void {
  const desktop = window.hypertask.desktop;
  if (!desktop?.onWindowRequest || !desktop.replyWindowRequest) return () => {};
  let stopped = false, accountId = '';
  // Requests are refused ('stale') until the account key is known.
  void hyperWindowAccountKey(user).then((key) => { if (!stopped) accountId = key; }).catch(() => {});
  const deps = hyperWindowBridgeDeps(workspaceId, { accountId: () => accountId, sessionId: crypto.randomUUID() });
  const reply = desktop.replyWindowRequest;
  // Requests main stopped waiting for; bounded, oldest dropped first (their guards expire anyway).
  const cancelled = new Set<string>();
  const off = desktop.onWindowRequest((message: HyperWindowMessage) => {
    const cancel = HyperWindowCancelSchema.safeParse(message);
    if (cancel.success) {
      cancelled.add(cancel.data.requestId);
      if (cancelled.size > 200) cancelled.delete(cancelled.values().next().value!);
      return;
    }
    const envelope = message as { requestId?: unknown; request?: unknown; guard?: unknown };
    if (typeof envelope?.requestId !== 'string') return;
    const requestId = envelope.requestId;
    void hyperWindowAnswer(envelope.request, deps, { guard: envelope.guard, cancelled: () => stopped || cancelled.has(requestId) })
      .then((answer) => reply({ requestId, reply: answer })).catch(() => {});
  });
  return () => { stopped = true; off(); };
}

/**
 * Runs the bridge for the active workspace. A sidebar workspace switch keeps the window, so the bridge restarts for the
 * newly active workspace instead of answering for the one the window started with.
 */
export function useHyperWindowBridge(initialWorkspaceId: string, user: { userAuthType: number; id: bigint; email: string }): void {
  const workspaceId = useWorkspaceStore((state) => state.currentWorkspace?.workspaceId) || initialWorkspaceId;
  useEffect(() => startHyperWindowBridge(workspaceId, user), [workspaceId, user]);
}
