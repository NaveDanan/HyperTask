import { z } from 'zod';
import type { HyperBotsCardRow } from '@shared/HyperBots';
import type { HyperWindowRequest, HyperWindowTab, HyperWindowValue } from '@shared/HyperWindowBridge';
import { RepeatedViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import {
  hyperBotsCoreEvents, hyperBotsCoreFingerprint, hyperBotsCoreId, hyperBotsCoreIsolate, hyperBotsCorePage, hyperBotsCoreSlice, hyperBotsCoreTool,
  hyperBotsCoreVerify, hyperBotsCoreWorkspaceBinding, type HyperBotsCoreContext, type HyperBotsCoreFactory,
} from './HyperBotsCoreKit';
import { HyperBotsToolError } from './HyperBotsRuntime';

// Core domain "window tabs & colour theme" (catalog: src/shared/HyperBotsCoreWindow.ts). Tabs and the colour theme live
// only in the main window, so every call asks it through the window bridge (context.host.window, src/main/
// HyperWindowBridge.ts); the window answers for its workspace, and main refuses an answer from another workspace than
// the one the call runs in. Every change names the account, the workspace and the window session of the answer it is
// based on, and the window refuses it once any of them changed or main stopped waiting. Writes bind to the tab (its ID,
// the page it shows, its title and kind) or the theme state and the chosen theme's definition the owner saw; the window
// re-checks them before it changes anything, never closes a pinned tab or one with unsaved edits (in any editor of the
// tab), and opens a page in a new tab rather than over a current tab with unsaved edits.

const tabId = z.string().regex(/^\d{1,12}$/, 'Use a tab ID from hypertask_list_tabs.').describe('Tab ID returned by hypertask_list_tabs.');
const themeId = z.string().min(1).max(128).regex(/^[\w.-]+$/, 'Use a theme ID from hypertask_list_color_themes.')
  .describe('Theme ID returned by hypertask_list_color_themes; "default" is the standard palette.');
const openArgs = z.strictObject({
  viewId: hyperBotsCoreId('Page ID returned by hypertask_list_pages or another HyperTask tool.'),
  newTab: z.boolean().optional().describe('Open it in a new tab (default false: show it in the current tab, or switch to the tab that already shows it).'),
});
const tabArgs = z.strictObject({ tabId });
const listArgs = z.strictObject({ ...hyperBotsCorePage });
const pinArgs = z.strictObject({ tabId, pinned: z.boolean().describe('true pins the tab, false unpins it.') });
const themeArgs = z.strictObject({ themeId });
const KIND_LABEL: Record<HyperWindowTab['kind'], string> = { page: 'Page', row: 'Database row', tool: 'App tool', trash: 'Trash', blank: 'Empty tab' };
const row = (label: string, value: string, extra?: Partial<HyperBotsCardRow>): HyperBotsCardRow => ({ label, value, ...extra });
const tabOut = (tab: HyperWindowTab) => ({ tabId: tab.tabId, kind: tab.kind, title: tab.title, ...(tab.viewId && { viewId: tab.viewId }),
  ...(tab.pinned && { pinned: true }), ...(tab.current && { current: true }), ...(tab.unsaved && { unsaved: true }) });

export const hyperBotsCoreWindowTools: HyperBotsCoreFactory = (context: HyperBotsCoreContext) => {
  const readFingerprint = (workspaceId: string) => hyperBotsCoreFingerprint([context.userKey, workspaceId]);
  const bindRead = (_: unknown, signal: AbortSignal) => hyperBotsCoreWorkspaceBinding(context, signal);
  const pinned = async (signal: AbortSignal) => {
    const core = hyperBotsCoreEvents(context, signal);
    return { core, workspaceId: await core.pin() };
  };
  /**
   * One window request, answered for the account and workspace this call runs in. A change names the window session
   * (`sessionId`) of the answer it is based on; the answer carries the session for the next request.
   */
  const ask = async <T extends HyperWindowRequest>(request: T, workspaceId: string, signal: AbortSignal, sessionId?: string): Promise<{ sessionId: string; value: HyperWindowValue<T['type']> }> => {
    const window = context.host?.window;
    if (!window) throw new HyperBotsToolError('refused', 'The HyperTask window is not available.');
    const answer = await window.request(request, signal, { accountId: context.userKey, workspaceId, ...(sessionId && { sessionId }) });
    if (answer.workspaceId !== workspaceId) throw new HyperBotsToolError('refused', 'The HyperTask window shows another workspace. Start another request in the current workspace.');
    return { sessionId: answer.sessionId, value: answer.value };
  };
  const currentOf = (tabs: readonly HyperWindowTab[]) => tabs.find(tab => tab.current);
  const findTab = (tabs: readonly HyperWindowTab[], id: string) => {
    const tab = tabs.find(item => item.tabId === id);
    if (!tab) throw new HyperBotsToolError('refused', 'No open tab with that ID. Use an ID from hypertask_list_tabs.');
    return tab;
  };

  // Each write has one scope: what it acts on, its approval card and its fingerprint, for both bind and run.
  const closeScope = async (args: z.output<typeof tabArgs>, signal: AbortSignal) => {
    const { workspaceId } = await pinned(signal);
    const { sessionId, value: { tabs } } = await ask({ type: 'tabs' }, workspaceId, signal);
    const tab = findTab(tabs, args.tabId);
    if (tab.pinned) throw new HyperBotsToolError('refused', 'Pinned tabs are not closed by a bot. Unpin it first.');
    if (tab.unsaved) throw new HyperBotsToolError('refused', 'That tab has edits that are not saved yet. The owner must save or close it.');
    if (tabs.length <= 1) throw new HyperBotsToolError('refused', 'The last open tab cannot be closed.');
    const fingerprint = hyperBotsCoreFingerprint([context.userKey, workspaceId, 'close-tab', tab.tabId, tab.pluginId, tab.title, tab.kind]);
    const card = [row('Tab', hyperBotsCoreIsolate(tab.title)), row('Shows', KIND_LABEL[tab.kind])];
    return { workspaceId, sessionId, tab, openTabs: tabs.length, fingerprint, binding: { destination: 'HyperTask window', fingerprint, card } };
  };
  const pinScope = async (args: z.output<typeof pinArgs>, signal: AbortSignal) => {
    const { workspaceId } = await pinned(signal);
    const { sessionId, value: { tabs } } = await ask({ type: 'tabs' }, workspaceId, signal);
    const tab = findTab(tabs, args.tabId);
    const fingerprint = hyperBotsCoreFingerprint([context.userKey, workspaceId, 'pin-tab', tab.tabId, tab.pluginId, tab.title, tab.kind, args.pinned]);
    const card = [row('Tab', hyperBotsCoreIsolate(tab.title)), row('Change', args.pinned ? 'Pin the tab' : 'Unpin the tab')];
    return { workspaceId, sessionId, tab, fingerprint, binding: { destination: 'HyperTask window', fingerprint, card } };
  };
  const themeScope = async (args: z.output<typeof themeArgs>, signal: AbortSignal) => {
    const { workspaceId } = await pinned(signal);
    const { sessionId, value: themes } = await ask({ type: 'themes' }, workspaceId, signal);
    const next = themes.themes.find(theme => theme.id === args.themeId);
    if (!next) throw new HyperBotsToolError('refused', 'No installed colour theme with that ID. Use an ID from hypertask_list_color_themes.');
    const label = (id: string) => themes.themes.find(theme => theme.id === id)?.label ?? id;
    const now = themes.halves ? `${label(themes.halves.light ?? themes.current)} (light) and ${label(themes.halves.dark ?? themes.current)} (dark)` : label(themes.current);
    // The theme's definition, not only its ID: a re-imported theme can reuse the ID with other colours.
    const fingerprint = hyperBotsCoreFingerprint([context.userKey, workspaceId, 'color-theme', themes.state, next.id, next.label, next.modes, next.builtIn]);
    const card = [row('Colour theme', `${hyperBotsCoreIsolate(now)} → ${hyperBotsCoreIsolate(next.label)}`),
      ...(next.modes.length === 1 ? [row('Note', `This theme has only ${next.modes[0]} colours.`)] : [])];
    return { workspaceId, sessionId, state: themes.state, next, fingerprint, binding: { destination: 'HyperTask window on this computer', fingerprint, card } };
  };

  return [
    hyperBotsCoreTool('hypertask_list_tabs', listArgs,
      'List the HyperTask window’s open tabs in order: tab ID, what it shows (page title and ID), and whether it is current, pinned or has unsaved edits. Paged.',
      () => 'List open tabs',
      async (args, signal, approved) => {
        const { workspaceId } = await pinned(signal);
        hyperBotsCoreVerify(approved, readFingerprint(workspaceId));
        const { tabs } = (await ask({ type: 'tabs' }, workspaceId, signal)).value;
        const current = currentOf(tabs);
        return { ...(current && { currentTabId: current.tabId }), ...hyperBotsCoreSlice(tabs.map(tabOut), args.offset, args.limit ?? 50) };
      }, { bind: bindRead }),
    hyperBotsCoreTool('hypertask_open_in_tab', openArgs,
      'Open a workspace page in the HyperTask window: in a new tab, or (default) in the current tab or the tab that already shows it. When the current tab has unsaved edits the page opens in a new tab instead. It does not change the page.',
      args => args.newTab ? 'Open a page in a new tab' : 'Open a page in the current tab',
      async (args, signal, approved) => {
        const { core, workspaceId } = await pinned(signal);
        hyperBotsCoreVerify(approved, readFingerprint(workspaceId));
        const { items } = await core.read('GetAllViews', RepeatedViewPBSchema);
        const view = items.find(item => item.id === args.viewId && item.id !== workspaceId);
        if (!view) throw new HyperBotsToolError('refused', 'No page with that ID in the current workspace. Use an ID from hypertask_list_pages.');
        await core.pin();
        // The window session to act in: this account's and workspace's window as it answers now.
        const { sessionId } = await ask({ type: 'tabs' }, workspaceId, signal);
        const { value: { tabs, keptCurrent } } = await ask({ type: 'open-tab', viewId: view.id, newTab: args.newTab ?? false }, workspaceId, signal, sessionId);
        const shown = currentOf(tabs);
        return { opened: view.id, ...(shown && { tabId: shown.tabId }), openTabs: tabs.length,
          ...(keptCurrent && { note: 'The current tab has unsaved edits, so the page opened in a new tab.' }) };
      }, { bind: bindRead }),
    hyperBotsCoreTool('hypertask_select_tab', tabArgs,
      'Switch the HyperTask window to an open tab.',
      () => 'Switch to a tab',
      async (args, signal, approved) => {
        const { workspaceId } = await pinned(signal);
        hyperBotsCoreVerify(approved, readFingerprint(workspaceId));
        const listed = await ask({ type: 'tabs' }, workspaceId, signal);
        const tab = findTab(listed.value.tabs, args.tabId);
        await ask({ type: 'select-tab', tabId: tab.tabId, pluginId: tab.pluginId }, workspaceId, signal, listed.sessionId);
        return { selected: tab.tabId, title: tab.title };
      }, { bind: bindRead }),
    hyperBotsCoreTool('hypertask_close_tab', tabArgs,
      'Close an open tab in the HyperTask window. It does not delete the page. Pinned tabs, the last tab, and tabs with unsaved edits are not closed.',
      () => 'Close a tab',
      async (args, signal, approved) => {
        const { workspaceId, sessionId, tab, fingerprint } = await closeScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        // The window compares the title and kind the approval showed with the tab as it is when it closes it.
        const { value: { tabs } } = await ask({ type: 'close-tab', tabId: tab.tabId, pluginId: tab.pluginId, title: tab.title, kind: tab.kind }, workspaceId, signal, sessionId);
        return { closed: tab.tabId, title: tab.title, openTabs: tabs.length };
      }, { bind: async (args, signal) => (await closeScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_pin_tab', pinArgs,
      'Pin a tab (it moves to the front and is kept when switching workspaces) or unpin it.',
      args => args.pinned ? 'Pin a tab' : 'Unpin a tab',
      async (args, signal, approved) => {
        const { workspaceId, sessionId, tab, fingerprint } = await pinScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        if (tab.pinned === args.pinned) return { tabId: tab.tabId, pinned: args.pinned, unchanged: true };
        await ask({ type: 'pin-tab', tabId: tab.tabId, pluginId: tab.pluginId, title: tab.title, kind: tab.kind, pinned: args.pinned }, workspaceId, signal, sessionId);
        return { tabId: tab.tabId, pinned: args.pinned };
      }, { bind: async (args, signal) => (await pinScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_list_color_themes', z.strictObject({ ...hyperBotsCorePage }),
      'List the installed colour themes (built-in and the owner’s imported ones) with the one in use and the light/dark mode. Paged.',
      () => 'List colour themes',
      async (args, signal, approved) => {
        const { workspaceId } = await pinned(signal);
        hyperBotsCoreVerify(approved, readFingerprint(workspaceId));
        const { value: themes } = await ask({ type: 'themes' }, workspaceId, signal);
        return { current: themes.current, ...(themes.halves && { halves: themes.halves }), mode: themes.mode,
          ...hyperBotsCoreSlice(themes.themes, args.offset, args.limit ?? 100) };
      }, { bind: bindRead }),
    hyperBotsCoreTool('hypertask_set_color_theme', themeArgs,
      'Use an installed colour theme for the whole app (it replaces a separate light/dark theme mix). Light/dark mode is changed with hypertask_update_appearance.',
      args => `Change the colour theme to ${hyperBotsCoreIsolate(args.themeId)}`,
      async (args, signal, approved) => {
        const { workspaceId, sessionId, state, next, fingerprint } = await themeScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        const { value: themes } = await ask({ type: 'set-theme', themeId: next.id, expect: state,
          theme: { label: next.label, modes: next.modes, builtIn: next.builtIn } }, workspaceId, signal, sessionId);
        return { theme: next.id, label: next.label, current: themes.current, mode: themes.mode };
      }, { bind: async (args, signal) => (await themeScope(args, signal)).binding }),
  ];
};
