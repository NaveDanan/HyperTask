import { create } from '@bufbuild/protobuf';
import { ViewLayoutPB, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { blankPlugin, localToolPlugin, PluginType, trashPlugin, viewPlugin } from '../tabs/plugin';

it('opens a saved Chat page as a retirement notice without accessing Electron IPC', async () => {
  const view = create(ViewPBSchema, { id: 'saved-chat', name: 'Saved Chat', layout: ViewLayoutPB.Chat });
  const ipcAccess = vi.fn(() => { throw new Error('A retired Chat page accessed Electron IPC'); });
  vi.stubGlobal('window', { addEventListener: vi.fn() });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn() }));
  try {
    const { pluginBuilders, pluginWidgets } = await import('./registry');
    Object.defineProperty(window, 'hypertask', { get: ipcAccess });
    const plugin = viewPlugin(view);
    expect(plugin.type).toBe(PluginType.chat);
    const html = renderToStaticMarkup(pluginWidgets(plugin).buildWidget({}));
    expect(html).toContain('Saved Chat');
    expect(html).toContain('OpenBot Chat has been retired.');
    expect(ipcAccess).not.toHaveBeenCalled();
    expect(pluginBuilders().map(builder => builder.layout)).not.toContain(ViewLayoutPB.Chat);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('hides the redundant HomeTopBar on pages with their own header while preserving their tab labels', async () => {
  vi.stubGlobal('window', { addEventListener: vi.fn() });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn() }));
  try {
    const { pluginWidgets } = await import('./registry');
    const home = pluginWidgets(localToolPlugin('home'));
    const taskHub = pluginWidgets(localToolPlugin('taskhub'));
    expect(home.hideTopBar).toBe(true);
    expect(home.viewName).toBe('Home');
    expect(renderToStaticMarkup(<>{home.tabBarItem(false)}</>)).toContain('Home');
    expect(taskHub.hideTopBar).toBe(true);
    expect(taskHub.viewName).toBe('Task Hub');
    expect(renderToStaticMarkup(<>{taskHub.tabBarItem(false)}</>)).toContain('Task Hub');

    const apps = localToolPlugin('apps');
    const { HyperAppsPage } = await import('../hyper-apps/HyperAppsPage');
    const userProfile = create(UserProfilePBSchema, { id: 24n });
    const widgets = pluginWidgets(apps);
    expect(apps.id).toBe('local-tool:apps');
    expect(widgets.hideTopBar).toBe(true);
    expect(widgets.viewName).toBe('Apps');
    expect(widgets.buildWidget({ userProfile })).toMatchObject({ type: HyperAppsPage, props: { userProfile } });
    expect(renderToStaticMarkup(<>{widgets.tabBarItem(true)}</>)).toContain('lucide-layout-grid');
    expect(renderToStaticMarkup(<>{widgets.tabBarItem(false)}</>)).toContain('Apps');

    const doc = create(ViewPBSchema, { id: 'doc-1', name: 'Notes', layout: ViewLayoutPB.Document });
    const board = create(ViewPBSchema, { id: 'board-1', name: 'Kanban', layout: ViewLayoutPB.Board });
    for (const plugin of [
      blankPlugin(),
      trashPlugin(),
      viewPlugin(doc),
      viewPlugin(board),
      localToolPlugin('jira'),
      localToolPlugin('nod'),
      localToolPlugin('bots'),
    ]) {
      expect(pluginWidgets(plugin).hideTopBar).toBeFalsy();
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
