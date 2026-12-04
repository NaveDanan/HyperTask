// HyperTabGuards: editors report edits that are not saved yet, so tab changes that the owner did not start (Hyper-Bot's
// hypertask_close_tab, or opening a page over the current tab) refuse instead of discarding them. The tab strip's own
// close button keeps its behaviour: closing a document page there saves its pending edit and keeps the draft on this
// device.
//
// Two kinds of guard:
// - page guards answer for a page ID (view or row document), e.g. the document service for its live sessions;
// - editor guards are registered by a mounted editor (useHyperUnsavedGuard): a database dialog with a draft, a cell
//   being edited, a save in flight. They belong to the tab they render in (HyperTabKeyContext, set by the tab page for
//   its main and side view; portaled dialogs inherit it), so every editor in a tab counts, whatever page it edits.
import { createContext, useContext, useEffect, useRef } from 'react';

type HyperUnsavedGuard = (pageId: string) => boolean;
interface HyperEditorGuard {
  /** The tab the editor renders in; undefined outside a tab (it then counts for its page, or for every tab). */
  tabKey?: number;
  pageId?: string;
  dirty(): boolean;
}

const guards = new Set<HyperUnsavedGuard>();
const editors = new Set<HyperEditorGuard>();

/** The key of the tab (tabs-store Tab.key) whose page or side view renders below. */
export const HyperTabKeyContext = createContext<number | undefined>(undefined);

/** Registers a check that answers whether a page (view or row document ID) has unsaved edits. Returns the unregister. */
export function hyperRegisterUnsavedGuard(guard: HyperUnsavedGuard): () => void {
  guards.add(guard);
  return () => { guards.delete(guard); };
}

/** Registers a mounted editor's unsaved state. Returns the unregister. */
export function hyperRegisterEditorGuard(guard: HyperEditorGuard): () => void {
  const entry = { ...guard };
  editors.add(entry);
  return () => { editors.delete(entry); };
}

const isDirty = (check: () => boolean) => {
  try { return check(); } catch { return true; }
};

/** True when any editor reports unsaved edits for one of these page IDs. A failing check counts as unsaved. */
export function hyperHasUnsavedEdits(...pageIds: (string | undefined)[]): boolean {
  const ids = pageIds.filter((id): id is string => !!id);
  for (const guard of guards) for (const id of ids) {
    if (isDirty(() => guard(id))) return true;
  }
  for (const editor of editors) {
    if (editor.pageId !== undefined && ids.includes(editor.pageId) && isDirty(() => editor.dirty())) return true;
  }
  return false;
}

/**
 * True when anything shown in tab `tabKey` has unsaved edits: its pages (`pageIds`: the page, a row document, the side
 * view's page) by their page guards, and every editor registered from inside the tab. An editor outside any tab counts
 * for its page, or for every tab when it names none. A failing check counts as unsaved.
 */
export function hyperTabHasUnsavedEdits(tabKey: number, ...pageIds: (string | undefined)[]): boolean {
  if (hyperHasUnsavedEdits(...pageIds)) return true;
  for (const editor of editors) {
    const inTab = editor.tabKey !== undefined ? editor.tabKey === tabKey : editor.pageId === undefined;
    if (inTab && isDirty(() => editor.dirty())) return true;
  }
  return false;
}

/**
 * Reports this editor's unsaved state while it is mounted: `dirty` is true while it holds a draft that is not saved, or
 * a save is still running. `pageId` is the page it edits (a database view ID), when there is one.
 */
export function useHyperUnsavedGuard(dirty: boolean, pageId?: string): void {
  const tabKey = useContext(HyperTabKeyContext);
  const latest = useRef(dirty);
  latest.current = dirty;
  useEffect(() => hyperRegisterEditorGuard({ tabKey, pageId, dirty: () => latest.current }), [tabKey, pageId]);
}
