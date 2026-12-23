import type { Session, WebContents } from 'electron';

/** Web permissions HyperTask's own windows may use. */
export const HYPER_TRUSTED_WEB_PERMISSIONS: ReadonlySet<string> = new Set(['media', 'audioCapture', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'notifications']);

export interface HyperWebPermissionOptions {
  /** True for the main frame's webContents of a HyperTask window. */
  isTrusted(contents: WebContents | null): boolean;
  /** True while the Hyper-Bot vault owns the clipboard, which blocks clipboard reads. */
  clipboardOwned(): boolean;
}

interface HyperWebPermissionDetails { isMainFrame?: boolean; requestingUrl?: string; securityOrigin?: string }

/** App frames (`hyper-app:` documents, or their opaque `null` origin) live inside a
 * trusted window, so trusting by webContents alone would grant them the window's permissions. */
function hyperAppFrame(origin: string | undefined, details: HyperWebPermissionDetails | undefined) {
  if (details?.isMainFrame) return false;
  return [origin, details?.requestingUrl, details?.securityOrigin].some(value => value === 'null' || value?.startsWith('hyper-app:'));
}

export function hyperWebPermissionAllowed(options: HyperWebPermissionOptions, contents: WebContents | null, permission: string,
  origin: string | undefined, details: HyperWebPermissionDetails | undefined) {
  return HYPER_TRUSTED_WEB_PERMISSIONS.has(permission) && options.isTrusted(contents) && !hyperAppFrame(origin, details)
    && (permission !== 'clipboard-read' || !options.clipboardOwned());
}

/** Grants the trusted web permissions to HyperTask windows only, never to an app frame inside one. */
export function registerHyperWebPermissions(session: Session, options: HyperWebPermissionOptions) {
  session.setPermissionCheckHandler((contents, permission, origin, details) => hyperWebPermissionAllowed(options, contents, permission, origin, details));
  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(hyperWebPermissionAllowed(options, contents, permission, undefined, details));
  });
}
