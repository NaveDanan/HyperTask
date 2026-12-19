// HyperSidebarRail: the 56px icon rail the sidebar collapses to (as in CPA-Desktop). Built on the
// shared ReUI/base-ui primitives: base-ui Tooltip, the app's sidebar tokens and nav icons.
import { Bell, BotMessageSquare, ContactRound, FolderPlus, House, LayoutGrid, ListFilter, PanelLeftOpen, Search, Settings, SquareCheckBig } from 'lucide-react';
import { HyperListTodoIcon } from '@/components/HyperDirectionalIcon';
import { useEffect, type ReactNode } from 'react';
import { AFRolePB } from '@shared/protobuf/hyper-user/workspace_pb';
import type { UserProfilePB } from '@shared/protobuf/hyper-user/user_profile_pb';
import { ShortcutKeys } from '@/components/app/shortcut';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { HyperLogo } from '@/ui/HyperLogo';
import { AFAvatar } from '@/ui';
import { useTr } from '@/i18n';
import { cn } from '@/lib/utils';
import { MenuStatus, homeSettingActions, useHomeSettingStore } from '@/features/home/home-setting-store';
import { loseFocus, openSettings, toggleCommandPalette } from '@/features/home/notifiers';
import { localToolPlugin } from '@/features/tabs/plugin';
import { tabsActions, useTabsStore } from '@/features/tabs/tabs-store';
import { isMac } from './components';
import { NumberedRedDot } from './header/SidebarHeader';
import { useNotificationSettingsStore } from './stores/notification-settings-store';
import { reminderActions } from './stores/reminder-store';
import { createNewPageInSidebar } from './SidebarButtons';
import { hyperProjectsFilterActions, isHyperProjectsFilterActive, useHyperProjectsFilterStore } from './stores/HyperProjectsFilter';
import { useWorkspaceStore, workspaceRole } from './stores/workspace-store';

/** Column flow of the rail: 32px rounded icon buttons, hover accent, data-[active] selection. */
const railButtonClass =
  'flex size-8 shrink-0 items-center justify-center rounded-lg text-sidebar-foreground outline-none transition-colors ' +
  'hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring ' +
  'data-[active=true]:bg-sidebar-accent data-[active=true]:font-medium data-[active=true]:text-sidebar-foreground ' +
  '[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*=size-])]:size-4';

const HyperRailSeparator = () => <div aria-hidden className="my-1 h-px w-6 bg-sidebar-border" />;

interface HyperRailButtonProps {
  icon: ReactNode;
  label: string;
  /** Tooltip content to the right of the button. */
  tooltip: ReactNode;
  active?: boolean;
  onClick?: () => void;
  className?: string;
}

/** A rail icon in a tooltip on the content side (base-ui), matching ReUI's collapsed SidebarMenuButton. */
export function HyperRailButton({ icon, label, tooltip, active, onClick, className }: HyperRailButtonProps) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={<button type="button" aria-label={label} data-active={active ? 'true' : undefined} className={cn(railButtonClass, className)} onClick={onClick} />}
      >
        {icon}
      </TooltipTrigger>
      <TooltipContent side="inline-end" align="center" className="[&_kbd]:bg-background/20 [&_kbd]:text-background">
        {tooltip}
      </TooltipContent>
    </Tooltip>
  );
}

/** Notifications on the rail: the same panel, unread count and "Show notifications icon" setting as the account row. */
function HyperRailNotifications() {
  const { tr } = useTr();
  const visible = useNotificationSettingsStore((s) => s.isShowNotificationsIconEnabled);
  const open = useHomeSettingStore((s) => !s.isNotificationPanelCollapsed);
  useEffect(() => reminderActions.started(), []);
  if (!visible) return null;
  return (
    <HyperRailButton label={tr('notificationHub.title')} icon={<><Bell /><NumberedRedDot /></>} active={open} className="relative"
      onClick={() => homeSettingActions.collapseNotificationPanel()} tooltip={tr('notificationHub.title')} />
  );
}

/**
 * The collapsed fall-back of the sidebar, rendered while the sidebar is hidden. Switching tabs
 * and opening the sidebar stay available; hover shows what each icon does.
 */
export function HyperSidebarRail({ user }: { user: UserProfilePB }) {
  const { tr } = useTr();
  const name = user.name || tr('defaultUsername');
  const role = useWorkspaceStore((s) => workspaceRole(s.currentWorkspace));
  const activeTab = useTabsStore((s) => s.tabs[s.currentIndex]?.plugin.id);
  const filterActive = useHyperProjectsFilterStore((s) => isHyperProjectsFilterActive(s));

  return (
    <div data-slot="sidebar-rail" className="absolute inset-y-0 start-0 z-2 flex w-14 flex-col bg-sidebar text-sidebar-foreground">
      {/* The drag region above the rail keeps window dragging where the title bar begins. */}
      <div className={cn(isMac && 'mt-10', "drag-region flex h-10 shrink-0 items-center justify-center")} >
        <HyperLogo size={18} className="no-drag" />
      </div>
      {/* The open-sidebar button stays the top control, as in the CPA-Desktop rail. */}
      <div className="flex min-h-0 flex-1 overflow-y-auto flex-col items-center gap-1 px-1 pb-2">
        <HyperRailButton
          label={tr('sideBar.openSidebar')} icon={<PanelLeftOpen className="hyper-mirror-icon" />}
          active
          onClick={() => homeSettingActions.changeMenuStatus(MenuStatus.expanded)}
          tooltip={<span className="flex items-center gap-2">{tr('sideBar.openSidebar')}<ShortcutKeys keys={isMac ? '⌘+.' : 'Ctrl+\\'} /></span>}
        />
        <HyperRailSeparator />
        <HyperRailButton
          label={name} icon={<AFAvatar url={user.iconUrl} name={user.name} size="s" />}
          onClick={() => {
            loseFocus.emit();
            openSettings.emit();
          }}
          tooltip={name}
        />
        <HyperRailButton
          label={tr('search.label')} icon={<Search />}
          onClick={() => toggleCommandPalette.emit()}
          tooltip={<span className="flex items-center gap-2">{tr('hyperWorkspace.sidebar.sidebarSearchIcon')}<ShortcutKeys keys={isMac ? '⌘+P' : 'Ctrl+P'} /></span>}
        />
        <HyperRailButton
          label={tr('sideBar.projects.filter')} icon={<ListFilter />}
          active={filterActive}
          onClick={() => {
            homeSettingActions.changeMenuStatus(MenuStatus.expanded);
            hyperProjectsFilterActions.open();
          }}
          tooltip={tr('sideBar.projects.filter')}
        />
        {role !== AFRolePB.Guest && (
          <HyperRailButton label={tr('newPageText')} icon={<FolderPlus />} onClick={createNewPageInSidebar} tooltip={
            <span className="flex items-center gap-2">{tr('newPageText')}<ShortcutKeys keys={isMac ? '⌘+N' : 'Ctrl+N'} /></span>
          } />
        )}
        <HyperRailButton label={tr('hyperWorkspace.sidebar.home')} icon={<House />} active={activeTab === 'local-tool:home'}
          onClick={() => tabsActions.openPlugin(localToolPlugin('home'))} tooltip={tr('hyperWorkspace.sidebar.home')} />
        <HyperRailButton label="Task Hub" icon={<HyperListTodoIcon />} active={activeTab === 'local-tool:taskhub'}
          onClick={() => tabsActions.openPlugin(localToolPlugin('taskhub'))} tooltip="Task Hub" />
        <HyperRailButton label={tr('hyperProjectChat.nav.contacts')} icon={<ContactRound />} active={activeTab === 'local-tool:contacts'}
          onClick={() => tabsActions.openPlugin(localToolPlugin('contacts'))} tooltip={tr('hyperProjectChat.nav.contacts')} />
        <HyperRailButton label="Hyper-Bot" icon={<BotMessageSquare />} active={activeTab === 'local-tool:bots'}
          onClick={() => tabsActions.openPlugin(localToolPlugin('bots'))} tooltip="Hyper-Bot" />
        <HyperRailButton label={tr('hyperWorkspace.sidebar.apps')} icon={<LayoutGrid />} active={activeTab === 'local-tool:apps'}
          onClick={() => tabsActions.openPlugin(localToolPlugin('apps'))} tooltip={tr('hyperWorkspace.sidebar.apps')} />
        <HyperRailButton label="Jira" icon={<SquareCheckBig />} active={activeTab === 'local-tool:jira'}
          onClick={() => tabsActions.openPlugin(localToolPlugin('jira'))} tooltip="Jira" />
      </div>
      {/* Settings and notifications, one above the other, at the bottom where the open sidebar has its account row. */}
      <div data-hyper-rail-footer className="flex shrink-0 flex-col items-center gap-1 border-t border-sidebar-border px-1 py-2">
        <HyperRailButton
          label={tr('settings.menu.open')} icon={<Settings />}
          onClick={() => {
            loseFocus.emit();
            openSettings.emit();
          }}
          tooltip={<span className="flex items-center gap-2">{tr('settings.menu.open')}<ShortcutKeys keys={isMac ? '⌘+,' : 'Ctrl+,'} /></span>}
        />
        <HyperRailNotifications key={String(user.id)} />
      </div>
    </div>
  );
}
