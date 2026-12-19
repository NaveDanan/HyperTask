import { create } from 'zustand';
import type { ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { FolderEventGetViewAncestors, FolderEventSetLatestView } from '@/backend/events';
import { KVKeys, KeyValueStorage } from '@/startup/kv';
import { isSpace } from '../view/view-ext';
import { hyperTabHasUnsavedEdits } from './HyperTabGuards';
import { PluginType, blankPlugin, pluginView, viewPlugin, type Plugin, type PluginArguments } from './plugin';

export interface Tab {
  /** Stable React key for the tab's mounted page. */
  key: number;
  plugin: Plugin;
  isPinned: boolean;
  /** Secondary (side) view, used by AI chat "open page from message". */
  secondary: Plugin;
  showSecondary: boolean;
}

export interface TabsState {
  currentIndex: number;
  tabs: Tab[];
}

let nextKey = 1;
const newTab = (plugin: Plugin): Tab => ({ key: nextKey++, plugin, isPinned: false, secondary: blankPlugin(), showSecondary: false });

export const useTabsStore = create<TabsState>(() => ({
  currentIndex: 0,
  tabs: [newTab(blankPlugin())],
}));

const get = useTabsStore.getState;
const set = useTabsStore.setState;

/** PageNotifier.setPlugin: SetLatestView only for view plugins (not blank-type, non-empty id). */
function announceLatest(plugin: Plugin, setLatest: boolean) {
  if (setLatest && plugin.id !== '' && plugin.type !== PluginType.blank) {
    void FolderEventSetLatestView({ value: plugin.id });
  }
}

/** closeView: the last tab never closes; the index number is kept unless it falls off the end. */
function closeView(pluginId: string) {
  const { tabs, currentIndex } = get();
  if (tabs.length <= 1) return;
  const index = tabs.findIndex((t) => t.plugin.id === pluginId);
  if (index < 0) return;
  const next = tabs.filter((_, i) => i !== index);
  const newIndex = currentIndex > next.length - 1 && currentIndex > 0 ? currentIndex - 1 : currentIndex;
  set({ tabs: next, currentIndex: newIndex });
}

function resetCurrentSecondary() {
  const { tabs, currentIndex } = get();
  set({
    tabs: tabs.map((t, i) => (i === currentIndex ? { ...t, showSecondary: false, secondary: blankPlugin() } : t)),
  });
}

// ViewExpanderRegistry: sidebar rows register here so opening a page can reveal it.
export interface ViewExpander {
  isExpanded(): boolean;
  expand(): void;
}
const expanders = new Map<string, Set<ViewExpander>>();
export function registerViewExpander(viewId: string, expander: ViewExpander): () => void {
  const set = expanders.get(viewId) ?? new Set();
  set.add(expander);
  expanders.set(viewId, set);
  return () => {
    set.delete(expander);
    if (set.size === 0) expanders.delete(viewId);
  };
}
const isViewExpanded = (viewId: string) => [...(expanders.get(viewId) ?? [])].some((e) => e.isExpanded());

/** _expandAncestors: persist every ancestor as expanded and expand the first registered one. */
async function expandAncestors(view: ViewPB) {
  if (isViewExpanded(view.parentViewId)) return;
  const ancestors = await FolderEventGetViewAncestors({ value: view.id });
  if (!ancestors.ok) return;
  // Merge into the latest map so a collapse during the lookup stays collapsed.
  const expanded = KeyValueStorage.getJson<Record<string, boolean>>(KVKeys.expandedViews) ?? {};
  for (const ancestor of ancestors.value.items) expanded[ancestor.id] = true;
  await KeyValueStorage.set(KVKeys.expandedViews, JSON.stringify(expanded));
  for (const ancestor of ancestors.value.items) {
    const candidates = [...(expanders.get(ancestor.id) ?? [])];
    const target = candidates.find((e) => !e.isExpanded());
    if (target) {
      target.expand();
      break;
    }
  }
}

let lastOpen: { pluginId: string; viewId?: string; at: number } | null = null;

/** TabsBloc (workspace/application/tabs/tabs_bloc.dart) with its exact reducer rules. */
export const tabsActions = {
  selectTab(index: number) {
    const { currentIndex, tabs } = get();
    if (index === currentIndex || index < 0 || index >= tabs.length) return;
    set({ currentIndex: index });
  },

  closeTab(pluginId: string) {
    const tab = get().tabs.find((t) => t.plugin.id === pluginId);
    if (!tab || tab.isPinned) return;
    closeView(pluginId);
  },

  closeCurrentTab() {
    const { tabs, currentIndex } = get();
    const current = tabs[currentIndex];
    if (!current || current.isPinned) return;
    closeView(current.plugin.id);
  },

  closeOtherTabs(pluginId: string) {
    const { tabs, currentIndex } = get();
    const currentPinned = tabs[currentIndex]?.isPinned;
    const next = tabs.filter((t) => t.plugin.id === pluginId || t.isPinned);
    const index = next.findIndex((t) => t.plugin.id === pluginId);
    set({ tabs: next, currentIndex: currentPinned ? Math.min(currentIndex, next.length - 1) : Math.max(0, index) });
  },

  togglePin(pluginId: string) {
    const { tabs, currentIndex } = get();
    const index = tabs.findIndex((t) => t.plugin.id === pluginId);
    if (index < 0) return;
    const current = tabs[currentIndex];
    const tab = { ...tabs[index], isPinned: !tabs[index].isPinned };
    const rest = tabs.filter((_, i) => i !== index);
    let target: number;
    if (tab.isPinned) {
      const lastPinned = rest.reduce((last, t, i) => (t.isPinned ? i : last), -1);
      target = lastPinned + 1;
    } else {
      const firstUnpinned = rest.findIndex((t) => !t.isPinned);
      target = firstUnpinned < 0 ? rest.length : firstUnpinned;
    }
    rest.splice(target, 0, tab);
    set({ tabs: rest, currentIndex: rest.findIndex((t) => t.key === current.key) });
  },

  /** openTab: select the tab showing this plugin, or append a new one. */
  openTab(plugin: Plugin) {
    resetCurrentSecondary();
    const { tabs } = get();
    const existing = tabs.findIndex((t) => t.plugin.id === plugin.id);
    if (existing >= 0) {
      set({ currentIndex: existing });
    } else {
      announceLatest(plugin, true);
      set({ tabs: [...tabs, newTab(plugin)], currentIndex: tabs.length });
    }
  },

  /** openPlugin: select an existing tab, else replace the current tab's page (even when pinned). */
  openPlugin(plugin: Plugin, view?: ViewPB, setLatest = true) {
    const now = Date.now();
    const opensRow = plugin.kind === 'view' && Boolean(plugin.args?.rowId);
    if (plugin.kind !== 'localTool' && !opensRow && lastOpen && lastOpen.pluginId === plugin.id && lastOpen.viewId === view?.id && now - lastOpen.at < 500) return;
    lastOpen = { pluginId: plugin.id, viewId: view?.id, at: now };

    resetCurrentSecondary();
    const { tabs, currentIndex } = get();
    const existing = tabs.findIndex((t) => t.plugin.id === plugin.id);
    if (existing >= 0) {
      set(opensRow ? { currentIndex: existing, tabs: tabs.map((tab, index) => index === existing ? { ...tab, plugin } : tab) } : { currentIndex: existing });
    } else {
      announceLatest(plugin, setLatest);
      const current = tabs[currentIndex];
      // Keep the active builder mounted until the user saves or explicitly discards it.
      if (current?.plugin.kind === 'localTool' && current.plugin.toolId === 'apps' && hyperTabHasUnsavedEdits(current.key)) {
        set({ tabs: [...tabs, newTab(plugin)], currentIndex: tabs.length });
      } else {
        set({ tabs: tabs.map((t, i) => (i === currentIndex ? { ...t, plugin } : t)) });
      }
    }
    if (setLatest && view && !isSpace(view)) void expandAncestors(view);
  },

  openSecondaryPlugin(plugin: Plugin) {
    const { tabs, currentIndex } = get();
    set({ tabs: tabs.map((t, i) => (i === currentIndex ? { ...t, secondary: plugin, showSecondary: true } : t)) });
  },

  closeSecondaryPlugin() {
    const { tabs, currentIndex } = get();
    set({ tabs: tabs.map((t, i) => (i === currentIndex ? { ...t, showSecondary: false } : t)) });
  },

  showSecondaryPlugin() {
    const { tabs, currentIndex } = get();
    set({ tabs: tabs.map((t, i) => (i === currentIndex ? { ...t, showSecondary: true } : t)) });
  },

  expandSecondaryPlugin() {
    const { tabs, currentIndex } = get();
    const current = tabs[currentIndex];
    announceLatest(current.secondary, true);
    set({
      tabs: tabs.map((t, i) =>
        i === currentIndex ? { ...t, plugin: t.secondary, secondary: blankPlugin(), showSecondary: false } : t,
      ),
    });
  },

  /** switchWorkspace: keep pinned tabs and the current one; select index 0 if anything closed. */
  switchWorkspace() {
    const { tabs, currentIndex } = get();
    const next = tabs.filter((t, i) => t.isPinned || i === currentIndex);
    if (next.length !== tabs.length) set({ tabs: next, currentIndex: 0 });
  },

  /** Helpers mirroring TabsBloc.openTab(view) / openPlugin(view, arguments). */
  openViewInNewTab(view: ViewPB) {
    tabsActions.openTab(viewPlugin(view));
  },
  openView(view: ViewPB, args?: PluginArguments) {
    tabsActions.openPlugin(viewPlugin(view, args), view);
  },

  /** Keeps tab titles/icons fresh when a view changes (ViewPluginNotifier.onViewUpdated). */
  updateView(view: ViewPB) {
    const { tabs } = get();
    let changed = false;
    const next = tabs.map((t) => {
      if ((t.plugin.kind === 'view' || t.plugin.kind === 'databaseDocument') && t.plugin.view.id === view.id) {
        changed = true;
        return { ...t, plugin: { ...t.plugin, view } };
      }
      return t;
    });
    if (changed) set({ tabs: next });
  },

  /** For tests and sign-out: back to one blank tab. */
  reset() {
    lastOpen = null;
    set({ currentIndex: 0, tabs: [newTab(blankPlugin())] });
  },
};

export function hyperActiveTabViewId({ tabs, currentIndex }: TabsState): string | undefined {
  const plugin = tabs[currentIndex]?.plugin;
  return plugin && pluginView(plugin)?.id;
}

export const useCurrentTab = () => useTabsStore((s) => s.tabs[s.currentIndex]);
