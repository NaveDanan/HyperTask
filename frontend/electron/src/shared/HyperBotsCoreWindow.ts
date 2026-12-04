import { hyperBotsCoreDomain } from './HyperBotsCoreDomain';

/**
 * Core domain "window": the main window's open tabs (list, open a page in a tab, switch, close, pin) and its colour
 * theme. Both live only in the window, so main asks it through the window bridge (src/shared/HyperWindowBridge.ts) and
 * the window applies and saves the change itself. A tab whose page has unsaved edits is never closed by a bot.
 * Main side: src/main/HyperBotsCoreWindow.ts; window side: src/renderer/features/hyper-window/HyperWindowBridge.ts.
 */
export const HYPER_BOTS_CORE_WINDOW = hyperBotsCoreDomain('core-window', 'Window tabs & colour theme',
  'the app window’s tabs (list, open a page in a new or current tab, switch, close, pin or unpin) and its colour theme (list installed themes, choose one)',
  {
    hypertask_list_tabs: { access: 'read', label: 'List open tabs' },
    // Opening and switching tabs change only what the owner sees in the window, like hypertask_open_page.
    hypertask_open_in_tab: { access: 'read', label: 'Open a page in a tab' },
    hypertask_select_tab: { access: 'read', label: 'Switch to a tab' },
    hypertask_close_tab: { access: 'write', label: 'Close tabs' },
    hypertask_pin_tab: { access: 'write', label: 'Pin and unpin tabs' },
    hypertask_list_color_themes: { access: 'read', label: 'List colour themes' },
    // The colour theme is the app's on this computer, in every workspace.
    hypertask_set_color_theme: { access: 'write', label: 'Change the colour theme', scope: 'computer' },
  });
