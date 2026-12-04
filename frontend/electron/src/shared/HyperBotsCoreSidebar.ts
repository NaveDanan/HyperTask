import { hyperBotsCoreDomain } from './HyperBotsCoreDomain';

/**
 * Core domain "sidebar": the workspace's spaces (create, rename, change icon), the order of pinned favorites, and the
 * notification inbox's read and archive state. Never: deleting or duplicating a space, or changing who can see an
 * existing space. Main side: src/main/HyperBotsCoreSidebar.ts.
 */
export const HYPER_BOTS_CORE_SIDEBAR = hyperBotsCoreDomain('core-sidebar', 'Sidebar spaces & inbox',
  'sidebar spaces (create, rename, change icon and colour; never delete), the order of pinned favorites, and marking notification inbox items read, unread, archived or unarchived',
  {
    hypertask_list_spaces: { access: 'read', label: 'List spaces' },
    hypertask_create_space: { access: 'write', label: 'Create spaces' },
    hypertask_update_space: { access: 'write', label: 'Rename spaces and change their icons' },
    hypertask_reorder_favorites: { access: 'write', label: 'Reorder pinned favorites' },
    hypertask_update_inbox: { access: 'write', label: 'Mark inbox items read or archived' },
  });

/** Space colours of the sidebar's icon picker (builtInSpaceColors in the renderer; a test keeps them equal). */
export const HYPER_BOTS_CORE_SPACE_COLORS = {
  purple: '0xFFA34AFD', pink: '0xFFFB006D', cyan: '0xFF00C8FF', amber: '0xFFFFBA00', magenta: '0xFFF254BC', green: '0xFF2AC985',
  lime: '0xFFAAD93D', indigo: '0xFF535CE4', gray: '0xFF808080', red: '0xFFD2515F', blue: '0xFF409BF8', orange: '0xFFFF8933',
} as const;
export type HyperBotsCoreSpaceColor = keyof typeof HYPER_BOTS_CORE_SPACE_COLORS;

/**
 * Space icons a bot may choose: `<group>/<icon>` ids of the sidebar icon picker (resources/assets/icons/icons.json; a
 * test checks each one exists). The picker itself offers every icon; this short list keeps the tool spec small.
 */
export const HYPER_BOTS_CORE_SPACE_ICONS = [
  'interface_essential/home-3', 'interface_essential/star-1', 'interface_essential/heart', 'interface_essential/bookmark',
  'interface_essential/lightbulb', 'map_travel/triangle-flag', 'money_shopping/target', 'interface_essential/trophy',
  'interface_essential/cog', 'interface_essential/search-visual', 'interface_essential/user-multiple-group', 'interface_essential/blank-calendar',
  'interface_essential/folder-check', 'interface_essential/manual-book', 'interface_essential/pen-3', 'interface_essential/tag',
  'interface_essential/check-square', 'mail/chat-bubble-text-square', 'money_shopping/graph-bar-increase', 'money_shopping/bag',
  'programing/code-analysis', 'map_travel/airplane', 'images_photography/camera-1', 'entertainment/music-note-1',
] as const;
