import { create } from 'zustand';
import type { HyperBotFileTarget } from '@shared/HyperBotFiles';
import { hyperFilePreviewFileKey } from './HyperFilePreviewFiles';

/** One file open in the preview panel; `revision` changes when the same file is opened again, so it reloads. */
export interface HyperFilePreviewTab {
  readonly id: string;
  readonly target: HyperBotFileTarget;
  readonly size?: number;
  readonly label?: string;
  readonly revision: number;
  /** Rendered (Markdown, table) or source view; undefined is the kind's default. */
  readonly rendered?: boolean;
  readonly wrap?: boolean;
  /**
   * Restored from storage when the app started, not opened by the owner since. An HTML page then waits in source view
   * until the owner shows it, so a page that misbehaves does not start again on its own. Never saved.
   */
  readonly restored?: boolean;
}

/** The panel of one conversation: hiding it keeps its tabs. Open with no tab, it shows the conversation's files. */
export interface HyperFilePreviewPanelState {
  readonly open: boolean;
  readonly activeId: string | null;
  readonly tabs: readonly HyperFilePreviewTab[];
  readonly maximized: boolean;
  /** Tabs closed in this session, most recent last, for Ctrl+Shift+T; not saved. */
  readonly closed?: readonly HyperFilePreviewTab[];
}

export const HYPER_FILE_PREVIEW_EMPTY: HyperFilePreviewPanelState = { open: false, activeId: null, tabs: [], maximized: false };
const STORAGE_KEY = 'hypertask.hyperFilePreview.v1';
const MAX_TABS = 30;
const MAX_SCOPES = 50;
const MAX_CLOSED = 20;

/** Tabs of the same file reuse one id; a project file and a bot file of the same name stay apart. */
export function hyperFilePreviewTabId(target: HyperBotFileTarget) {
  return ['file', target.botId, target.projectId ?? '', target.folder ?? '', target.name].join(':');
}

type Panels = Record<string, HyperFilePreviewPanelState>;

function load(): Panels {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object') return {};
    const panels: Panels = {};
    for (const [scope, value] of Object.entries(parsed as Record<string, unknown>)) {
      const panel = value as Partial<HyperFilePreviewPanelState> | null;
      if (!panel || !Array.isArray(panel.tabs)) continue;
      const tabs = panel.tabs.filter((tab): tab is HyperFilePreviewTab => !!tab && typeof tab.id === 'string' && !!tab.target && typeof tab.target.name === 'string' && typeof tab.target.botId === 'string')
        .map(tab => ({ ...tab, revision: 0, restored: true }));
      panels[scope] = {
        open: panel.open === true,
        activeId: tabs.some(tab => tab.id === panel.activeId) ? panel.activeId! : tabs[0]?.id ?? null,
        tabs,
        maximized: panel.maximized === true,
      };
    }
    return panels;
  } catch { return {}; }
}

function save(panels: Panels) {
  try {
    const kept = Object.entries(panels).filter(([, panel]) => panel.tabs.length > 0 || panel.open).slice(-MAX_SCOPES)
      .map(([scope, { closed: _closed, ...panel }]) => [scope, { ...panel, tabs: panel.tabs.map(({ restored: _restored, ...tab }) => tab) }] as const);
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch { /* the panel still works for this session when storage is unavailable */ }
}

interface HyperFilePreviewStore {
  panels: Panels;
  update(scope: string, change: (panel: HyperFilePreviewPanelState) => HyperFilePreviewPanelState): void;
}

export const useHyperFilePreviewStore = create<HyperFilePreviewStore>((set, get) => ({
  panels: load(),
  update(scope, change) {
    const current = get().panels[scope] ?? HYPER_FILE_PREVIEW_EMPTY;
    const next = change(current);
    if (next === current) return;
    // The most recently changed conversation is kept last, so the oldest are dropped first.
    const { [scope]: _previous, ...others } = get().panels;
    const panels = { ...others, [scope]: next };
    set({ panels });
    save(panels);
  },
}));

/**
 * The next tab at the same index activates, else the last. Closing the last tab closes the panel and restores it from
 * maximised. Closed tabs are remembered for reopening.
 */
function withoutTabs(panel: HyperFilePreviewPanelState, remove: (tab: HyperFilePreviewTab, index: number) => boolean): HyperFilePreviewPanelState {
  const tabs = panel.tabs.filter((tab, index) => !remove(tab, index));
  if (tabs.length === panel.tabs.length) return panel;
  const removed = panel.tabs.filter(tab => !tabs.includes(tab));
  const closed = [...(panel.closed ?? []).filter(tab => !removed.some(row => row.id === tab.id)), ...removed].slice(-MAX_CLOSED);
  if (!tabs.length) return { ...HYPER_FILE_PREVIEW_EMPTY, closed };
  let activeId = panel.activeId;
  if (!tabs.some(tab => tab.id === activeId)) {
    const index = panel.tabs.findIndex(tab => tab.id === activeId);
    const after = panel.tabs.slice(index + 1).find(tab => tabs.includes(tab));
    activeId = (after ?? tabs.at(-1)!).id;
  }
  return { ...panel, tabs, activeId, closed };
}

export const hyperFilePreviewActions = {
  /**
   * Opens a file: reuses its tab (reloading it, with this target) or adds one after the others, activates it and shows
   * the panel. A project file has one tab whichever bot opened it, as every bot of the account shares project files.
   */
  open(panel: HyperFilePreviewPanelState, target: HyperBotFileTarget, meta: { size?: number; label?: string } = {}): HyperFilePreviewPanelState {
    const key = hyperFilePreviewFileKey(target);
    const existing = panel.tabs.find(tab => hyperFilePreviewFileKey(tab.target) === key);
    const id = existing?.id ?? hyperFilePreviewTabId(target);
    // Opening a file is the owner's choice to see it, so it is no longer only restored.
    const { restored: _restored, ...kept } = existing ?? {};
    const tab: HyperFilePreviewTab = existing
      ? { ...kept as HyperFilePreviewTab, target, ...(meta.size !== undefined && { size: meta.size }), ...(meta.label !== undefined && { label: meta.label }), revision: existing.revision + 1 }
      : { id, target, ...(meta.size !== undefined && { size: meta.size }), ...(meta.label !== undefined && { label: meta.label }), revision: 0 };
    let tabs = existing ? panel.tabs.map(row => row.id === id ? tab : row) : [...panel.tabs, tab];
    // Past the limit the first tab that is not this one closes; Ctrl+Shift+T can bring it back.
    let closed = panel.closed;
    if (tabs.length > MAX_TABS) {
      const drop = tabs.findIndex(row => row.id !== id);
      closed = [...(closed ?? []).filter(row => row.id !== tabs[drop]!.id), tabs[drop]!].slice(-MAX_CLOSED);
      tabs = tabs.filter((_row, index) => index !== drop);
    }
    return { ...panel, open: true, activeId: id, tabs, ...(closed && { closed }) };
  },
  /**
   * Opens a file from the file list: the current file, in the tab that already shows it if there is one. A tab that
   * already reads the current file the same way only activates; one opened from a reply (a version of the file) or
   * through another bot reads the file as the list addresses it.
   */
  browse(panel: HyperFilePreviewPanelState, target: HyperBotFileTarget, meta: { size?: number } = {}): HyperFilePreviewPanelState {
    const key = hyperFilePreviewFileKey(target);
    const existing = panel.tabs.find(tab => hyperFilePreviewFileKey(tab.target) === key);
    if (existing && !existing.target.digest && existing.target.botId === target.botId && !existing.restored) {
      return panel.open && panel.activeId === existing.id ? panel : { ...panel, open: true, activeId: existing.id };
    }
    return hyperFilePreviewActions.open(panel, target, meta);
  },
  activate: (panel: HyperFilePreviewPanelState, id: string): HyperFilePreviewPanelState =>
    panel.activeId === id || !panel.tabs.some(tab => tab.id === id) ? panel : { ...panel, activeId: id },
  close: (panel: HyperFilePreviewPanelState, id: string) => withoutTabs(panel, tab => tab.id === id),
  closeOthers: (panel: HyperFilePreviewPanelState, id: string) => ({ ...withoutTabs(panel, tab => tab.id !== id), activeId: id }),
  /** Closes the tabs after this one (to its right in English, its left in Hebrew). */
  closeAfter(panel: HyperFilePreviewPanelState, id: string) {
    const at = panel.tabs.findIndex(tab => tab.id === id);
    if (at < 0) return panel;
    const next = withoutTabs(panel, (_tab, index) => index > at);
    return next.tabs.some(tab => tab.id === next.activeId) ? next : { ...next, activeId: id };
  },
  closeAll: (panel: HyperFilePreviewPanelState) => withoutTabs(panel, () => true),
  move(panel: HyperFilePreviewPanelState, id: string, toIndex: number): HyperFilePreviewPanelState {
    const from = panel.tabs.findIndex(tab => tab.id === id);
    if (from < 0 || from === toIndex || toIndex < 0 || toIndex >= panel.tabs.length) return panel;
    const tabs = [...panel.tabs];
    const [moved] = tabs.splice(from, 1);
    tabs.splice(toIndex, 0, moved!);
    return { ...panel, tabs };
  },
  /** Hiding the panel also restores it from maximised, so the next file opens beside the chat. */
  setOpen: (panel: HyperFilePreviewPanelState, open: boolean): HyperFilePreviewPanelState =>
    panel.open === open ? panel : { ...panel, open, ...(!open && { maximized: false }) },
  /** Reopens the most recently closed tab that is not open now, with its view choices. Null when there is none. */
  reopen(panel: HyperFilePreviewPanelState): HyperFilePreviewPanelState | null {
    const closed = (panel.closed ?? []).filter(tab => !panel.tabs.some(row => row.id === tab.id));
    const tab = closed.at(-1);
    if (!tab) return null;
    const next = hyperFilePreviewActions.open({ ...panel, closed: closed.slice(0, -1) }, tab.target, { ...(tab.size !== undefined && { size: tab.size }), ...(tab.label !== undefined && { label: tab.label }) });
    const { rendered, wrap } = tab;
    return { ...next, tabs: next.tabs.map(row => row.id === tab.id ? { ...row, ...(rendered !== undefined && { rendered }), ...(wrap !== undefined && { wrap }) } : row) };
  },
  setMaximized: (panel: HyperFilePreviewPanelState, maximized: boolean): HyperFilePreviewPanelState =>
    panel.maximized === maximized ? panel : { ...panel, maximized },
  /** Choosing the rendered or source view by hand also ends a restored tab's wait. */
  patchTab: (panel: HyperFilePreviewPanelState, id: string, patch: Pick<HyperFilePreviewTab, 'rendered' | 'wrap'>): HyperFilePreviewPanelState =>
    ({ ...panel, tabs: panel.tabs.map(tab => tab.id === id ? { ...tab, ...patch, ...(patch.rendered !== undefined && { restored: false }) } : tab) }),
};
