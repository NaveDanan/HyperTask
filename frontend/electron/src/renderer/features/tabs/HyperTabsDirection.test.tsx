// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { missingHyperTranslationKeys, withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { localToolPlugin, type Plugin } from './plugin';
import { TabsManager } from './TabsManager';

const tabs = vi.hoisted(() => ({ value: [] as unknown[], close: vi.fn() }));
vi.mock('./tabs-store', () => ({
  useTabsStore: (select: (state: { tabs: unknown[]; currentIndex: number }) => unknown) =>
    select({ tabs: tabs.value, currentIndex: 0 }),
  tabsActions: { closeTab: tabs.close },
}));
vi.mock('../plugins/registry', () => ({
  pluginWidgets: (plugin: Extract<Plugin, { kind: 'localTool' }>) => ({
    viewName: plugin.title,
    tabBarItem: () => <bdi>{plugin.title}</bdi>,
  }),
}));
vi.mock('@/ui', () => ({
  HypertaskPopover: ({ children }: { children: React.ReactNode }) => children,
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
}));

it('keeps tab order logical in Hebrew and does not reorder tabs on drag', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const node = document.createElement('div');
  document.body.append(node);
  const root = createRoot(node);
  tabs.value = [
    { key: 1, plugin: localToolPlugin('home'), isPinned: false },
    { key: 2, plugin: localToolPlugin('taskhub'), isPinned: false },
    { key: 3, plugin: localToolPlugin('apps'), isPinned: false },
  ];
  try {
    await withHyperTestLocale('he', () => {
      act(() => root.render(<TabsManager onIndexChanged={vi.fn()} />));
      const strip = node.querySelector('[role="group"]');
      expect(strip?.getAttribute('dir')).toBe('rtl');
      expect(strip?.getAttribute('aria-label')).toBe('לשוניות פתוחות');
      expect(missingHyperTranslationKeys(['hyperWorkspace.tabs.list', 'hyperWorkspace.sidebar.home'])).toEqual([]);
      const [home, hub, apps] = [...strip!.children] as HTMLElement[];
      // Order in the DOM stays logical (home first); the strip's direction places it at the right.
      expect(home.textContent).toContain('בית');
      expect(apps.textContent).toContain('אפליקציות');
      const close = home.querySelector<HTMLButtonElement>('button[aria-label="סגירת בית"]');
      close?.click();
      expect(tabs.close).toHaveBeenCalledWith('local-tool:home');

      // As at the last commit: tabs are not draggable and a drop changes nothing.
      expect(node.querySelector('[draggable]')).toBeNull();
      home.dispatchEvent(new Event('dragstart', { bubbles: true, cancelable: true }));
      hub.dispatchEvent(new MouseEvent('drop', { bubbles: true, clientX: 120 }));
      expect([...strip!.children].map((child) => child.textContent)).toEqual([home.textContent, hub.textContent, apps.textContent]);
    });
  } finally {
    act(() => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});

