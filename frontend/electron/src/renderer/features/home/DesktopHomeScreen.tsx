import { HyperOutlookPresenceNotice } from '@/features/hyper-outlook/HyperOutlookPresenceNotice';
import { sidebarSpace } from '@/features/sidebar/stores/space-store';
import { ensureHyperGeneralCalendar } from '@/features/hyper-outlook/HyperGeneralCalendar';
import { showToast } from '@/ui';
import { useEffect, useState } from 'react';
import type { WorkspaceLatestPB } from '@shared/protobuf/hyper-folder/workspace_pb';
import type { UserProfilePB } from '@shared/protobuf/hyper-user/user_profile_pb';
import { FolderEventGetCurrentWorkspaceSetting, FolderEventGetView, FolderEventGetViewAncestors, UserEventGetUserProfile } from '@/backend/events';
import { WorkspaceFailedScreen } from '@/features/auth/screens';
import { NotificationPanel } from '@/features/sidebar/notifications/NotificationPanel';
import { HomeSideBar } from '@/features/sidebar/Sidebar';
import { HyperSidebarRail } from '../sidebar/HyperSidebarRail';
import { HomeStack } from '@/features/tabs/HomeStack';
import { HyperChromePanel, useHyperChromePanelStore } from './HyperChromePanel';
import { CommandPaletteHost } from '@/features/search/CommandPalette';
import { SettingsDialogHost } from '@/features/settings/SettingsDialog';
import { HyperJiraBackgroundSync } from '@/features/jira/ui/HyperJiraBackgroundSync';
import { GlobalVoiceInputIndicator } from '@/features/hyper-voice/chat/GlobalVoiceInputIndicator';
import { Spinner } from '@/components/ui/spinner';
import { PluginType, localToolPlugin, viewPlugin } from '../tabs/plugin';
import { tabsActions, useTabsStore } from '../tabs/tabs-store';
import { homeSettingActions, useHomeLayout } from './home-setting-store';
import { startHome, useHomeStore } from './home-store';
import { useHomeHotKeys } from './hotkeys';
import { openSettings, useSwitchToSpace } from './notifiers';
import { hyperBotRememberRoom } from '@/features/hyper-bots/HyperBotSettings';
import { SidebarResizer } from './SidebarResizer';
import { isSpace } from '../view/view-ext';
import { HyperRemindersHost } from '@/features/hyper-reminders/HyperRemindersHost';
import { reloadAppearance } from '@/theme/appearance-store';
import { useHyperWindowBridge } from '@/features/hyper-window/HyperWindowBridge';
import { initNotificationSettings } from '@/features/settings/notifications/notification-settings-store';
import { useTr } from '@/i18n';
import { hyperAppRequestOpen } from '@/features/hyper-apps/capabilities/HyperAppOpenRequest';

/** DesktopHomeScreen: loads the workspace setting and user, then shows the home. */
export function DesktopHomeScreen() {
  const [state, setState] = useState<'loading' | 'failed' | { user: UserProfilePB; setting: WorkspaceLatestPB }>('loading');

  useEffect(() => {
    void Promise.all([FolderEventGetCurrentWorkspaceSetting(), UserEventGetUserProfile()]).then(([setting, user]) => {
      if (setting.ok && user.ok) setState({ user: user.value, setting: setting.value });
      else setState('failed');
    });
  }, []);

  if (state === 'loading') {
    return (
      <div className="flex h-full items-center justify-center bg-sidebar text-foreground">
        <Spinner className="size-5 text-muted-foreground" />
      </div>
    );
  }
  if (state === 'failed') return <WorkspaceFailedScreen />;
  return <HomeBody key={String(state.user.id)} user={state.user} setting={state.setting} />;
}

function useWindowWidth() {
  const [width, setWidth] = useState(window.innerWidth);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return width;
}

function HomeBody({ user, setting }: { user: UserProfilePB; setting: WorkspaceLatestPB }) {
  const { tr } = useTr();
  const width = useWindowWidth();
  const activeTabKey = useTabsStore((s) => s.tabs[s.currentIndex]?.key ?? null);
  const chromeClaim = useHyperChromePanelStore((s) => s.claim);
  const layout = useHomeLayout(width, chromeClaim?.owner === activeTabKey ? chromeClaim.width : 0);
  const latestView = useHomeStore((s) => s.latestView);
  useHomeHotKeys();

  useEffect(() => {
    tabsActions.reset();
    // HyperHome (Hyper-Kanban + Hyper-Event) is the startup page instead of the last opened page.
    tabsActions.openPlugin(localToolPlugin('home'), undefined, false);
    homeSettingActions.initialize();
    return startHome(user, setting);
  }, [user, setting]);

  // Hyper-Bot core tools ask this window about its tabs and colour theme (core-window); it answers for this workspace.
  useHyperWindowBridge(setting.workspaceId, user);

  useEffect(() => {
    return window.hypertask.desktop?.onMainEvent?.((event) => {
      if (event.type === 'reload-settings') {
        // A bot changed owner settings in the core (core-personal tools): re-read them; the event carries no values.
        if (event.scope === 'appearance') void reloadAppearance();
        else if (event.scope === 'notifications') void initNotificationSettings(true);
        return;
      }
      if (event.type !== 'navigate') return;
      if (event.route === 'settings') {
        openSettings.emit(event.settingsPage);
        return;
      }
      if (event.route === 'view') {
        // A bot opened a page for the owner (hypertask_open_page): open it like the sidebar does.
        const viewId = event.viewId;
        if (!viewId) return;
        void FolderEventGetView({ value: viewId }).then((result) => {
          if (result.ok) tabsActions.openPlugin(viewPlugin(result.value), result.value);
          else showToast({ type: 'error', message: tr('hyperWorkspace.home.pageUnavailable') });
        });
        return;
      }
      if (event.route === 'hyper-apps') {
        // An app's notification: the Apps page opens it if it belongs to the open workspace.
        if (!event.appId || !event.workspaceId) return;
        hyperAppRequestOpen({ appId: event.appId, workspaceId: event.workspaceId });
        tabsActions.openPlugin(localToolPlugin('apps'));
        return;
      }
      if (event.route === 'hyper-bots') {
        if (event.roomId) hyperBotRememberRoom(String(user.id), event.roomId);
        tabsActions.openPlugin(localToolPlugin('bots'));
        if (event.roomId) {
          window.dispatchEvent(new CustomEvent('hyper-bots:select-room', { detail: { roomId: event.roomId } }));
        }
      }
    });
  }, [user.id]);

  useEffect(() => {
    const update = () => {
      const { tabs, currentIndex } = useTabsStore.getState(), tab = tabs[currentIndex];
      homeSettingActions.preferCollapsedMenu(tab?.plugin.prefersCollapsedMenu ? tab.key : null);
    };
    const stop = useTabsStore.subscribe(update); update();
    return () => { stop(); homeSettingActions.preferCollapsedMenu(null); };
  }, [user, setting]);

  useEffect(() => homeSettingActions.checkScreenSize(width), [width]);
  useEffect(() => {
    const attempted = new Set<string>();
    const ensure = () => {
      const space = sidebarSpace.store.getState(), workspaceId = sidebarSpace.actions.workspaceId;
      if (!space.isInitialized || !workspaceId || attempted.has(workspaceId)) return;
      attempted.add(workspaceId);
      void ensureHyperGeneralCalendar(workspaceId).catch(error => { console.error('General calendar could not be initialized', error); showToast({ type: 'error', message: tr('hyperWorkspace.home.calendarInitializationFailed') }); });
    };
    const stop = sidebarSpace.store.subscribe(ensure); ensure(); return stop;
  }, [user]);

  // The workspace's last page opens in a blank tab (startup shows HyperHome instead), and the sidebar shows its space.
  useEffect(() => {
    if (!latestView) return;
    const { tabs, currentIndex } = useTabsStore.getState();
    if (tabs[currentIndex]?.plugin.type === PluginType.blank && tabs[currentIndex].plugin.kind === 'blank') {
      tabsActions.openPlugin(viewPlugin(latestView), latestView);
    }
    void FolderEventGetViewAncestors({ value: latestView.id }).then((result) => {
      if (!result.ok) return;
      const space = result.value.items.find((v) => isSpace(v));
      if (space && space.id !== useSwitchToSpace.getState().space?.id) useSwitchToSpace.setState({ space });
    });
  }, [latestView]);

  const ease = (ms: number) => `${ms}ms cubic-bezier(0.25, 0.46, 0.45, 0.94)`;
  return (
    <div className="relative h-full overflow-hidden bg-sidebar text-foreground">
      <HyperChromePanel available={layout.chromePanelAvailable} activeOwner={activeTabKey} width={layout.chromePanelWidth} left={layout.railWidth} transition={`width ${ease(layout.animDuration)}`}>
      <div
        className="absolute inset-y-0 end-0 min-w-0"
        style={{
          insetInlineStart: layout.homePageLOffset,
          transition: `inset-inline-start ${ease(layout.animDuration)}`,
        }}
      >
        <HomeStack />
      </div>
      <HyperRemindersHost initialWorkspaceId={setting.workspaceId} />
      <HyperOutlookPresenceNotice />
      {layout.showNotificationPanel && (
        <NotificationPanel left={layout.showMenu ? layout.menuWidth : layout.railWidth} top={layout.showMenu ? 0 : 52} />
      )}
      <div
        inert={!layout.showMenu}
        className="absolute inset-y-0 start-0 z-2"
        style={{
          width: layout.menuWidth,
          transform: layout.showMenu ? 'translateX(0)' : `translateX(calc(-${layout.menuWidth}px * var(--hyper-inline-sign)))`,
          transition: `transform ${ease(layout.animDuration)}, width ${ease(layout.animDuration)}`,
        }}
      >
        <HomeSideBar user={user} />
      </div>
      {!layout.showMenu && <HyperSidebarRail user={user} />}
      {layout.showMenu && <SidebarResizer left={layout.menuWidth} />}
      <CommandPaletteHost />
      <SettingsDialogHost user={user} />
      <HyperJiraBackgroundSync userId={String(user.id)} />
      {/* t3code's GlobalVoiceInputIndicator: keeps dictation alive across navigation and shows it while its composer is off screen. */}
      <GlobalVoiceInputIndicator />
      </HyperChromePanel>
    </div>
  );
}
