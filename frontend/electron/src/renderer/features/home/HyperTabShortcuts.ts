// HyperTabShortcuts: a page that keeps its own tabs (the Hyper-Bot file preview) takes Ctrl+W and Ctrl+Shift+T from the
// app's hotkeys while it is shown. A handler returns false to pass the key on, so Ctrl+W then closes the app tab.
export interface HyperTabShortcutHandler {
  /** Closes the page's active tab; false when it has none to close or is not shown. */
  close(): boolean;
  /** Reopens the page's most recently closed tab; false when there is none or the page is not shown. */
  reopen(): boolean;
}

const handlers = new Set<HyperTabShortcutHandler>();

/** Registers a page's tab shortcuts. Returns the unregister. */
export function hyperRegisterTabShortcuts(handler: HyperTabShortcutHandler): () => void {
  const entry = { close: () => handler.close(), reopen: () => handler.reopen() };
  handlers.add(entry);
  return () => { handlers.delete(entry); };
}

/** Offers the shortcut to the registered pages, newest first; true when one took it. */
export function hyperRunTabShortcut(which: 'close' | 'reopen'): boolean {
  for (const handler of [...handlers].reverse()) {
    try { if (handler[which]()) return true; } catch { /* a failing page passes the key on */ }
  }
  return false;
}
