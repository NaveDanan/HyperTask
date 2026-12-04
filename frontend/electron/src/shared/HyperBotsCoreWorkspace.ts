import { hyperBotsCoreDomain } from './HyperBotsCoreDomain';

/**
 * Core domain "workspace & pages": the sidebar page tree, trash, favorites, recent pages, page locks, and opening a
 * page in the main window. Never: sign-out, account or workspace deletion, billing, or switching workspaces.
 * Main side: src/main/HyperBotsCoreWorkspace.ts.
 */
export const HYPER_BOTS_CORE_WORKSPACE = hyperBotsCoreDomain('core-workspace', 'Workspace & pages',
  'pages and views of the current workspace: list the page tree, read, create (document, grid, board, calendar, gantt), rename, set icons, move, duplicate, favorites, recent pages, lock, trash and restore, permanently delete, and open a page for the owner',
  {
    hypertask_list_pages: { access: 'read', label: 'List workspace pages' },
    hypertask_get_page: { access: 'read', label: 'Read page details' },
    hypertask_list_recent_pages: { access: 'read', label: 'List recent pages' },
    hypertask_list_favorites: { access: 'read', label: 'List favorite pages' },
    hypertask_list_trash: { access: 'read', label: 'List pages in the trash' },
    // Opening a page changes only what the owner sees in the window, never workspace data.
    hypertask_open_page: { access: 'read', label: 'Open a page in the app window' },
    hypertask_create_page: { access: 'write', label: 'Create pages' },
    hypertask_update_page: { access: 'write', label: 'Rename pages and change icons' },
    hypertask_move_page: { access: 'write', label: 'Move pages' },
    hypertask_duplicate_page: { access: 'write', label: 'Duplicate pages' },
    hypertask_set_favorite: { access: 'write', label: 'Add or remove favorites' },
    hypertask_set_page_lock: { access: 'write', label: 'Lock and unlock pages' },
    hypertask_restore_page: { access: 'write', label: 'Restore pages from the trash' },
    hypertask_trash_page: { access: 'write', label: 'Move pages to the trash', destructive: true },
    hypertask_delete_page_permanently: { access: 'write', label: 'Permanently delete pages from the trash', destructive: true },
  });
