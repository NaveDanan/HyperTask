// The window's side of the window bridge (protocol: HyperWindowBridge.ts): answers main's requests about tabs and the
// colour theme. Pure: the live tabs store, theme store and core lookups come in as `deps` (the renderer's
// features/hyper-window/HyperWindowBridge.ts wires the real ones), so main and renderer tests run it without a window.
import {
  HYPER_WINDOW_CHANGES, HyperWindowGuardSchema, HyperWindowRequestSchema, type HyperWindowGuard, type HyperWindowReply, type HyperWindowTab,
  type HyperWindowThemes,
} from './HyperWindowBridge';
import type { ViewPB } from './protobuf/hyper-folder/view_pb';

/** What the bridge reads of a tab's page (the renderer's tabs/plugin.ts Plugin fits it). */
export type HyperWindowPlugin =
  | { kind: 'view'; id: string; view: Pick<ViewPB, 'id' | 'name'> }
  | { kind: 'databaseDocument'; id: string; view: Pick<ViewPB, 'id' | 'name'>; rowId: string; documentId?: string }
  | { kind: 'localTool'; id: string; title: string }
  | { kind: 'trash' | 'blank'; id: string };
/** A tab (the renderer's tabs-store Tab fits it): its page and its side view, which stays mounted while hidden. */
export interface HyperWindowTabState { key: number; plugin: HyperWindowPlugin; isPinned: boolean; secondary?: HyperWindowPlugin }
export interface HyperWindowTheme { id: string; label: string; modes: readonly ('light' | 'dark')[]; builtIn: boolean }

export interface HyperWindowBridgeDeps {
  workspaceId(): string;
  /** The account key of the signed-in account (hyperWindowAccountKey); empty while it is not known yet. */
  accountId(): string;
  /** This handler's session: a new one each time the window starts answering. */
  sessionId(): string;
  now(): number;
  tabs(): { tabs: readonly HyperWindowTabState[]; currentIndex: number };
  /** The page exists and can be opened (FolderEventGetView); null when it does not. */
  getView(viewId: string): Promise<ViewPB | null>;
  openView(view: ViewPB, newTab: boolean): void;
  selectTab(index: number): void;
  closeTab(pluginId: string): void;
  togglePin(pluginId: string): void;
  /** Anything in the tab (its page, a row page, its side view, an editor or dialog inside it) has unsaved edits. */
  unsaved(tab: HyperWindowTabState): boolean;
  theme(): { preference: string; halves: { light?: string; dark?: string } | null; mode: 'light' | 'dark' | 'system'; themes: readonly HyperWindowTheme[] };
  /** Applies and saves a whole theme ('default' is the standard palette), as the Appearance page's theme picker does. */
  setTheme(themeId: string): Promise<void>;
}

/** One request as it arrived: its guard, and whether main has cancelled it since (or the handler stopped). */
export interface HyperWindowCall { guard: unknown; cancelled?(): boolean }

const STANDARD = new Set(['system', 'light', 'dark']);
const clip = (text: string, max = 300) => text.length > max ? text.slice(0, max - 1) + '…' : text;

/** The page IDs a plugin shows (a row page also has its document), for page guards. */
export function hyperWindowPageIds(plugin: HyperWindowPlugin | undefined): string[] {
  if (!plugin) return [];
  if (plugin.kind === 'view') return [plugin.view.id];
  if (plugin.kind === 'databaseDocument') return [plugin.view.id, plugin.rowId, ...(plugin.documentId ? [plugin.documentId] : [])];
  return [];
}

function tabOf(tab: HyperWindowTabState, index: number, currentIndex: number, deps: HyperWindowBridgeDeps): HyperWindowTab {
  const plugin = tab.plugin;
  const unsaved = deps.unsaved(tab);
  const base = { tabId: String(tab.key), pluginId: plugin.id, pinned: tab.isPinned, current: index === currentIndex, ...(unsaved && { unsaved }) };
  switch (plugin.kind) {
    case 'view': return { ...base, kind: 'page', title: clip(plugin.view.name || 'Untitled'), viewId: plugin.view.id };
    case 'databaseDocument': return { ...base, kind: 'row', title: clip(plugin.view.name || 'Untitled'), viewId: plugin.view.id };
    case 'localTool': return { ...base, kind: 'tool', title: clip(plugin.title) };
    case 'trash': return { ...base, kind: 'trash', title: 'Trash' };
    default: return { ...base, kind: 'blank', title: 'New tab' };
  }
}

export function hyperWindowTabs(deps: HyperWindowBridgeDeps) {
  const { tabs, currentIndex } = deps.tabs();
  return { tabs: tabs.slice(0, 200).map((tab, index) => tabOf(tab, index, currentIndex, deps)) };
}

export function hyperWindowThemes(deps: HyperWindowBridgeDeps): HyperWindowThemes {
  const { preference, halves, mode, themes } = deps.theme();
  const known = themes.slice(0, 299);
  const current = STANDARD.has(preference) ? 'default' : preference;
  return {
    current: clip(current, 128), halves: halves && { ...(halves.light && { light: clip(halves.light, 128) }), ...(halves.dark && { dark: clip(halves.dark, 128) }) },
    mode, themes: [{ id: 'default', label: 'Default', modes: ['light', 'dark'], builtIn: true },
      ...known.filter(theme => /^[\w.-]{1,128}$/.test(theme.id) && theme.id !== 'default').map(theme => ({ id: theme.id, label: clip(theme.label, 200), modes: [...theme.modes], builtIn: theme.builtIn }))],
    // What an approval of set-theme saw: the stored preference and halves (not the system brightness).
    state: JSON.stringify([preference, halves ?? null]).slice(0, 1024),
  };
}

/** The guard still holds: same account, workspace and handler session, main still waiting, and not cancelled. */
function holds(guard: HyperWindowGuard, deps: HyperWindowBridgeDeps, call: HyperWindowCall): boolean {
  const accountId = deps.accountId();
  return !!accountId && accountId === guard.accountId && deps.workspaceId() === guard.workspaceId &&
    (guard.sessionId === undefined || guard.sessionId === deps.sessionId()) && deps.now() < guard.expiresAt && !call.cancelled?.();
}

/**
 * Answers one request. Never throws: a malformed request or a failure is a refusal main turns into a message. The
 * guard is checked when the request arrives and again right before each change (after every wait), so nothing changes
 * once main stopped waiting, or in another account, workspace or session.
 */
export async function hyperWindowAnswer(raw: unknown, deps: HyperWindowBridgeDeps, call: HyperWindowCall): Promise<HyperWindowReply> {
  const workspaceId = deps.workspaceId();
  const sessionId = deps.sessionId();
  const refuse = (code: Extract<HyperWindowReply, { ok: false }>['code']): HyperWindowReply => ({ ok: false, workspaceId, sessionId, code });
  const ok = (value: unknown): HyperWindowReply => ({ ok: true, workspaceId, sessionId, value });
  const parsed = HyperWindowRequestSchema.safeParse(raw);
  const guarded = HyperWindowGuardSchema.safeParse(call.guard);
  if (!parsed.success || !guarded.success) return refuse('invalid');
  const request = parsed.data, guard = guarded.data;
  if (!workspaceId) return refuse('unavailable');
  // A change is based on an earlier answer of this window session; without one it cannot be checked.
  if (HYPER_WINDOW_CHANGES.has(request.type) && guard.sessionId === undefined) return refuse('stale');
  const live = () => holds(guard, deps, call);
  if (!live()) return refuse('stale');
  try {
    // A tab request names the tab by its key and the page it showed; a different page there is a changed tab.
    const find = (tabId: string, pluginId: string) => {
      const { tabs, currentIndex } = deps.tabs();
      const index = tabs.findIndex(tab => String(tab.key) === tabId);
      if (index < 0) return { refusal: 'missing' as const };
      if (tabs[index].plugin.id !== pluginId) return { refusal: 'changed' as const };
      return { index, tab: tabs[index], shown: tabOf(tabs[index], index, currentIndex, deps) };
    };
    switch (request.type) {
      case 'tabs': return ok(hyperWindowTabs(deps));
      case 'open-tab': {
        const view = await deps.getView(request.viewId);
        if (!view || view.id !== request.viewId) return refuse('missing');
        if (!live()) return refuse('stale');
        // Opening over the current tab would unmount its editors: with unsaved edits there, open a new tab instead.
        const { tabs, currentIndex } = deps.tabs();
        const current = tabs[currentIndex];
        const showsIt = tabs.some(tab => tab.plugin.id === view.id);
        const keptCurrent = !request.newTab && !showsIt && !!current && deps.unsaved(current);
        deps.openView(view, request.newTab || keptCurrent);
        return ok({ ...hyperWindowTabs(deps), ...(keptCurrent && { keptCurrent }) });
      }
      case 'select-tab': {
        const found = find(request.tabId, request.pluginId);
        if (found.refusal) return refuse(found.refusal);
        if (!live()) return refuse('stale');
        deps.selectTab(found.index);
        return ok(hyperWindowTabs(deps));
      }
      case 'close-tab': {
        const found = find(request.tabId, request.pluginId);
        if (found.refusal) return refuse(found.refusal);
        if (found.shown.title !== request.title || found.shown.kind !== request.kind) return refuse('changed');
        if (found.tab.isPinned) return refuse('pinned');
        if (deps.tabs().tabs.length <= 1) return refuse('last-tab');
        if (found.shown.unsaved) return refuse('unsaved');
        if (!live()) return refuse('stale');
        deps.closeTab(found.tab.plugin.id);
        return ok(hyperWindowTabs(deps));
      }
      case 'pin-tab': {
        const found = find(request.tabId, request.pluginId);
        if (found.refusal) return refuse(found.refusal);
        if (found.shown.title !== request.title || found.shown.kind !== request.kind) return refuse('changed');
        if (!live()) return refuse('stale');
        if (found.tab.isPinned !== request.pinned) deps.togglePin(found.tab.plugin.id);
        return ok(hyperWindowTabs(deps));
      }
      case 'themes': return ok(hyperWindowThemes(deps));
      case 'set-theme': {
        const before = hyperWindowThemes(deps);
        if (before.state !== request.expect) return refuse('changed');
        const theme = before.themes.find(item => item.id === request.themeId);
        if (!theme) return refuse('missing');
        // The same ID can name another theme now (a re-imported one): the approval covered the definition it showed.
        if (theme.label !== request.theme.label || theme.builtIn !== request.theme.builtIn ||
          JSON.stringify(theme.modes) !== JSON.stringify(request.theme.modes)) return refuse('changed');
        if (!live()) return refuse('stale');
        await deps.setTheme(request.themeId);
        return ok(hyperWindowThemes(deps));
      }
    }
  } catch {
    return refuse('unavailable');
  }
}
