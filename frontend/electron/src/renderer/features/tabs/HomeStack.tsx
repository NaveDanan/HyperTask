import { useEffect, useRef, useState } from 'react';
import type { ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { TitleBar } from '@/components/app/window-controls';
import { cn } from '@/lib/utils';
import { MenuStatus, useHomeSettingStore } from '../home/home-setting-store';
import { HyperChromePanelScope, useHyperChromePanelStore } from '../home/HyperChromePanel';
import { useHomeStore } from '../home/home-store';
import { PageStack, usePluginScope } from '../plugins/PageStack';
import { pluginWidgets, type PluginWidgets } from '../plugins/registry';
import { HomeTopBar, useMenuSpacing } from '../view-header/HomeTopBar';
import { ProvideViewScope } from '../view-header/view-scope';
import { didDeleteStackWidget } from './did-delete';
import { hyperLocalizedTabPlugin, type Plugin } from './plugin';
import { useTr } from '@/i18n';
import { SecondaryView } from './SecondaryView';
import { TabsManager } from './TabsManager';
import { tabsActions, useTabsStore, type Tab } from './tabs-store';
import { HyperTabKeyContext } from './HyperTabGuards';
import { QuestionBubble } from '@/features/home/QuestionBubble';

const onDeleted = (view: ViewPB, index?: number) => void didDeleteStackWidget(view, index);

/** Whether TabPage renders HomeTopBar: skipped when the plugin hides it or owns an in-card sidebar title. */
export function hyperShouldShowTabTopBar(
  plugin: Plugin,
  builder: Pick<PluginWidgets, 'hideTopBar'>,
  inChrome: boolean,
): boolean {
  return !builder.hideTopBar && (!plugin.prefersCollapsedMenu || inChrome);
}

/** One tab: [HomeTopBar + PageStack] + SecondaryView, kept mounted while inactive. */
function TabPage({ tab, active }: { tab: Tab; active: boolean }) {
  const user = useHomeStore((s) => s.user);
  const scope = usePluginScope(tab.plugin, true);
  const { tr } = useTr();
  const builder = pluginWidgets(hyperLocalizedTabPlugin(tab.plugin, tr));
  // A page that prefers the collapsed menu titles its own panel; the top bar would repeat it while that panel sits in the card.
  const inChrome = useHyperChromePanelStore((s) => s.claim?.owner === tab.key);
  const topBar = hyperShouldShowTabTopBar(tab.plugin, builder, inChrome);
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Editors below report unsaved drafts for this tab (HyperTabGuards), so a bot never closes or replaces it over them.
  return (
    <HyperTabKeyContext.Provider value={tab.key}>
    <div ref={ref} className={cn("absolute inset-0", active ? "flex" : "hidden")}>
      <div className="flex min-w-0 flex-1 flex-col">
        {topBar && <ProvideViewScope scope={scope}>
          <HomeTopBar key={`${tab.plugin.kind}:${tab.plugin.id}`} leftBarItem={builder.leftBarItem} rightBarItem={builder.rightBarItem} />
        </ProvideViewScope>}
        <div className="min-h-0 flex-1">
          <HyperChromePanelScope owner={active ? tab.key : null}>
            <PageStack plugin={tab.plugin} scope={scope} context={{ onDeleted, userProfile: user }} />
          </HyperChromePanelScope>
        </div>
      </div>
      <SecondaryView tab={tab} adaptedPercentageWidth={(width * 3) / 7} />
    </div>
    </HyperTabKeyContext.Provider>
  );
}

/** HomeStack (workspace/presentation/home/home_stack.dart): title bar, tab strip and the tabs' pages. */
export function HomeStack() {
  const tabs = useTabsStore((s) => s.tabs);
  const currentIndex = useTabsStore((s) => s.currentIndex);
  const menuSpacing = useMenuSpacing();
  const hidden = useHomeSettingStore((s) => s.menuStatus === MenuStatus.hidden);

  // onIndexChanged → FocusScope.unfocus(): hides the editor's selection toolbar.
  const activeTabKey = tabs[currentIndex]?.key;
  const previousTab = useRef(activeTabKey);
  useEffect(() => {
    if (previousTab.current === activeTabKey) return;
    previousTab.current = activeTabKey;
    (document.activeElement as HTMLElement | null)?.blur?.();
  }, [activeTabKey]);

  return (
    <div className="flex h-full flex-col">
      <TitleBar help={<QuestionBubble />}>
        <div className="flex min-w-0 ms-2" style={{ paddingInlineStart: menuSpacing }}>
          <TabsManager onIndexChanged={(index) => tabsActions.selectTab(index)} />
        </div>
      </TitleBar>
      <div className={cn('relative me-2 mb-2 flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border/80 bg-background shadow-xs', hidden && 'ms-2')}>
        {tabs.map((tab, index) => (
          <TabPage key={tab.key} tab={tab} active={index === currentIndex} />
        ))}
      </div>
    </div>
  );
}
