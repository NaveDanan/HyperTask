import { create } from '@bufbuild/protobuf';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { ViewLayoutPB, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { blankPlugin, localToolPlugin, trashPlugin, viewPlugin, type Plugin } from './plugin';
import type { Tab } from './tabs-store';

vi.stubGlobal('window', { addEventListener: vi.fn() });
vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn() }));
afterAll(() => vi.unstubAllGlobals());

const mockBuilder = (plugin: Plugin) => ({
  viewName: plugin.kind === 'localTool' ? plugin.title : plugin.id,
  tabBarItem: () => <span>{plugin.kind === 'localTool' ? plugin.title : plugin.id}</span>,
  leftBarItem: <span data-mock-left-bar>{plugin.kind === 'localTool' ? plugin.title : plugin.id}</span>,
  rightBarItem: null,
  hideTopBar: plugin.kind === 'localTool' && (plugin.toolId === 'home' || plugin.toolId === 'taskhub'),
  contentPadding: 0,
  buildWidget: () => <div data-mock-page={plugin.id} />,
});

const mockTabsState: { tabs: Tab[]; currentIndex: number } = { tabs: [], currentIndex: 0 };

vi.mock('./tabs-store', () => ({
  useTabsStore: <T,>(selector: (state: typeof mockTabsState) => T) => selector(mockTabsState),
  tabsActions: { selectTab: vi.fn() },
}));
vi.mock('@/components/app/window-controls', () => ({
  TitleBar: ({ children }: { children?: React.ReactNode }) => <div data-mock-titlebar>{children}</div>,
}));
vi.mock('./TabsManager', () => ({
  TabsManager: () => <div data-mock-tabs />,
}));
vi.mock('./SecondaryView', () => ({
  SecondaryView: () => null,
}));
vi.mock('../plugins/PageStack', () => ({
  usePluginScope: () => null,
  PageStack: ({ plugin }: { plugin: Plugin }) => <div data-mock-pagestack={plugin.id} />,
}));
vi.mock('../plugins/registry', () => ({
  pluginWidgets: (plugin: Plugin) => mockBuilder(plugin),
}));
let mockMenuSpacing = 0;
vi.mock('../view-header/HomeTopBar', () => ({
  useMenuSpacing: () => mockMenuSpacing,
  HomeTopBar: ({ leftBarItem }: { leftBarItem: React.ReactNode }) => <div data-mock-home-top-bar>{leftBarItem}</div>,
}));
vi.mock('../view-header/view-scope', () => ({
  ProvideViewScope: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('@/backend/events', () => ({
  FolderEventSetLatestView: vi.fn(async () => ({ ok: true, value: undefined })),
  FolderEventGetViewAncestors: vi.fn(async () => ({ ok: true, value: { items: [] } })),
}));
vi.mock('@/startup/kv', () => ({
  KVKeys: { expandedViews: 'expandedViews' },
  KeyValueStorage: { getJson: () => null, set: async () => {} },
}));

const { HomeStack, hyperShouldShowTabTopBar } = await import('./HomeStack');

describe('hyperShouldShowTabTopBar', () => {
  it('hides HomeTopBar whenever the plugin descriptor sets hideTopBar', () => {
    expect(hyperShouldShowTabTopBar(localToolPlugin('home'), { hideTopBar: true }, false)).toBe(false);
    expect(hyperShouldShowTabTopBar(localToolPlugin('home'), { hideTopBar: true }, true)).toBe(false);
    expect(hyperShouldShowTabTopBar(localToolPlugin('taskhub'), { hideTopBar: true }, false)).toBe(false);
    expect(hyperShouldShowTabTopBar(localToolPlugin('taskhub'), { hideTopBar: true }, true)).toBe(false);
  });

  it('preserves prefersCollapsedMenu behavior for Hyper-Bot and keeps HomeTopBar on standard pages', () => {
    expect(hyperShouldShowTabTopBar(localToolPlugin('bots'), { hideTopBar: false }, false)).toBe(false);
    expect(hyperShouldShowTabTopBar(localToolPlugin('bots'), { hideTopBar: false }, true)).toBe(true);

    const doc = viewPlugin(create(ViewPBSchema, { id: 'doc-1', name: 'Doc', layout: ViewLayoutPB.Document }));
    for (const plugin of [doc, blankPlugin(), trashPlugin(), localToolPlugin('jira'), localToolPlugin('templates'), localToolPlugin('nod')]) {
      expect(hyperShouldShowTabTopBar(plugin, { hideTopBar: false }, false)).toBe(true);
      expect(hyperShouldShowTabTopBar(plugin, {}, false)).toBe(true);
    }
  });
});

describe('HomeStack', () => {
  it('omits HomeTopBar on Home and Task Hub tabs while rendering it on other tabs', () => {
    const baseTab = (key: number, plugin: Plugin): Tab => ({
      key,
      plugin,
      isPinned: false,
      secondary: blankPlugin(),
      showSecondary: false,
    });

    mockMenuSpacing = 80;
    mockTabsState.tabs = [baseTab(1, localToolPlugin('home'))];
    mockTabsState.currentIndex = 0;
    const homeHtml = renderToStaticMarkup(<HomeStack />);
    expect(homeHtml).toContain('data-mock-titlebar');
    expect(homeHtml).toContain('padding-left:80px');
    expect(homeHtml).toContain('data-mock-pagestack="local-tool:home"');
    expect(homeHtml).not.toContain('data-mock-home-top-bar');

    mockTabsState.tabs = [baseTab(2, localToolPlugin('taskhub'))];
    mockTabsState.currentIndex = 0;
    const hubHtml = renderToStaticMarkup(<HomeStack />);
    expect(hubHtml).toContain('data-mock-titlebar');
    expect(hubHtml).toContain('padding-left:80px');
    expect(hubHtml).toContain('data-mock-pagestack="local-tool:taskhub"');
    expect(hubHtml).not.toContain('data-mock-home-top-bar');

    mockMenuSpacing = 0;
    mockTabsState.tabs = [baseTab(3, localToolPlugin('jira'))];
    mockTabsState.currentIndex = 0;
    const jiraHtml = renderToStaticMarkup(<HomeStack />);
    expect(jiraHtml).toContain('data-mock-home-top-bar');
    expect(jiraHtml).toContain('data-mock-pagestack="local-tool:jira"');
  });
});
