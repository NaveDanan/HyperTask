import { create } from '@bufbuild/protobuf';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ViewPBSchema, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { hyperRegisterEditorGuard } from './HyperTabGuards';

vi.mock('@/backend/events', () => ({
  FolderEventSetLatestView: vi.fn(async () => ({ ok: true, value: undefined })),
  FolderEventGetViewAncestors: vi.fn(async () => ({ ok: true, value: { items: [] } })),
}));
vi.mock('@/startup/kv', () => ({
  KVKeys: { expandedViews: 'expandedViews' },
  KeyValueStorage: { getJson: () => null, set: async () => {} },
}));

const { hyperActiveTabViewId, tabsActions, useTabsStore } = await import('./tabs-store');
const { localToolPlugin, viewPlugin } = await import('./plugin');
const events = await import('@/backend/events');

const view = (id: string): ViewPB => create(ViewPBSchema, { id, name: id, parentViewId: 'root' });
const ids = () => useTabsStore.getState().tabs.map((t) => t.plugin.id);
const current = () => useTabsStore.getState().currentIndex;

// Rules from docs/parity/02-home-shell.md §3.2.2.
describe('tabs store', () => {
  beforeEach(() => {
    tabsActions.reset();
    vi.mocked(events.FolderEventSetLatestView).mockClear();
  });

  it('openPlugin replaces the current tab and announces the latest view', () => {
    tabsActions.openView(view('a'));
    expect(ids()).toEqual(['a']);
    expect(events.FolderEventSetLatestView).toHaveBeenCalledWith({ value: 'a' });
    tabsActions.openView(view('b'));
    expect(ids()).toEqual(['b']);
  });

  it('keeps a Hyper-App draft mounted during sidebar navigation', () => {
    const apps = localToolPlugin('apps');
    tabsActions.openPlugin(apps);
    const key = useTabsStore.getState().tabs[0]!.key;
    const release = hyperRegisterEditorGuard({ tabKey: key, dirty: () => true });
    try {
      tabsActions.openView(view('project'));
      expect(ids()).toEqual([apps.id, 'project']);
      expect(current()).toBe(1);
      tabsActions.openPlugin(apps);
      expect(useTabsStore.getState().tabs[current()]!.key).toBe(key);
    } finally { release(); }
    tabsActions.openPlugin(localToolPlugin('home'));
    expect(ids()).toEqual(['local-tool:home', 'project']);
  });

  it('openTab appends a tab or selects the existing one', () => {
    tabsActions.openView(view('a'));
    tabsActions.openViewInNewTab(view('b'));
    expect(ids()).toEqual(['a', 'b']);
    expect(current()).toBe(1);
    tabsActions.openViewInNewTab(view('a'));
    expect(ids()).toEqual(['a', 'b']);
    expect(current()).toBe(0);
  });

  it('follows the active view and clears selection whenever Home becomes active', () => {
    const activeView = () => hyperActiveTabViewId(useTabsStore.getState());
    const home = localToolPlugin('home');
    tabsActions.openPlugin(home, undefined, false);
    tabsActions.openViewInNewTab(view('board'));
    expect(activeView()).toBe('board');

    tabsActions.selectTab(0);
    expect(activeView()).toBeUndefined();
    tabsActions.selectTab(1);
    expect(activeView()).toBe('board');

    tabsActions.openPlugin(home);
    expect(activeView()).toBeUndefined();
    tabsActions.selectTab(1);
    tabsActions.closeCurrentTab();
    expect(activeView()).toBeUndefined();
    expect(events.FolderEventSetLatestView).toHaveBeenCalledExactlyOnceWith({ value: 'board' });
  });

  it('never closes the last tab', () => {
    tabsActions.openView(view('a'));
    tabsActions.closeCurrentTab();
    expect(ids()).toEqual(['a']);
  });

  it('keeps the index number when a tab left of the selection closes', () => {
    tabsActions.openView(view('a'));
    tabsActions.openViewInNewTab(view('b'));
    tabsActions.openViewInNewTab(view('c'));
    tabsActions.selectTab(1);
    tabsActions.closeTab('a');
    expect(ids()).toEqual(['b', 'c']);
    expect(current()).toBe(1);
  });

  it('pinned tabs ignore close and move into the pinned group', () => {
    tabsActions.openView(view('a'));
    tabsActions.openViewInNewTab(view('b'));
    tabsActions.togglePin('b');
    expect(ids()).toEqual(['b', 'a']);
    expect(current()).toBe(0);
    tabsActions.closeTab('b');
    expect(ids()).toEqual(['b', 'a']);
    tabsActions.closeOtherTabs('a');
    expect(ids()).toEqual(['b', 'a']);
  });

  it('dedups the same openPlugin within 500 ms', () => {
    tabsActions.openView(view('a'));
    tabsActions.openViewInNewTab(view('b'));
    tabsActions.openPlugin(viewPlugin(view('c')), view('c'));
    tabsActions.selectTab(0);
    tabsActions.openPlugin(viewPlugin(view('c')), view('c'));
    expect(current()).toBe(0);
  });

  it('switchWorkspace keeps pinned and current tabs', () => {
    tabsActions.openView(view('a'));
    tabsActions.openViewInNewTab(view('b'));
    tabsActions.openViewInNewTab(view('c'));
    tabsActions.togglePin('a');
    tabsActions.switchWorkspace();
    expect(ids()).toEqual(['a', 'c']);
    expect(current()).toBe(0);
  });
});
