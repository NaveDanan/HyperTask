import type { DownloadItem, Event, OnBeforeRequestListenerDetails, Session, WebContents } from 'electron';

/**
 * Main-process limits for `hyper-app:` frames (Hyper Apps and the Hyper-Bot HTML preview, shared/HyperHtmlPreview.ts).
 * Their pages are untrusted. The response CSP and the frame sandbox hold most things in, but Chromium still sends a
 * request and starts a download for a real Alt+click or Alt+Enter on a link, whatever those say. These checks run in
 * main, on the request itself.
 */

/** The parts of a WebFrameMain these checks read; a frame being torn down may throw on access. */
interface HyperFrameLike {
  readonly url: string;
  readonly origin?: string;
  readonly parent: HyperFrameLike | null;
}

/**
 * Whether the frame, or any frame around it, shows a `hyper-app:` document (srcdoc and blob children included);
 * undefined when there is no frame or it can no longer be read (torn down).
 */
function hyperFramePlacement(frame: HyperFrameLike | null | undefined): boolean | undefined {
  if (!frame) return undefined;
  try {
    // Up to the window's own frame, however deep: a file of nested srcdoc frames needs no script to go past any
    // fixed depth. A chain too long to be real is refused.
    for (let current: HyperFrameLike | null = frame, depth = 0; current; current = current.parent, depth++) {
      if (depth > 10_000 || current.url.startsWith('hyper-app:') || current.origin?.startsWith('hyper-app:')) return true;
    }
  } catch { return undefined; }
  return false;
}

/** True when the frame, or any frame around it, shows a `hyper-app:` document; false for no frame or one gone. */
export function hyperFrameInSandbox(frame: HyperFrameLike | null | undefined): boolean {
  return hyperFramePlacement(frame) === true;
}

const NETWORK = /^(?:https?|wss?):/i;

/**
 * A web request from a `hyper-app:` frame or its descendants; app pages fetch through main, never directly. A page can
 * remove the frame a link was in before the request reaches main, leaving no frame to read; then whoever started the
 * request decides: a sandboxed page (opaque origin, 'null') or a `hyper-app:` page is refused. The app page's own
 * requests start from its own origin, and main's net.fetch from none, so both still pass.
 */
export function hyperBlockedFrameRequest(details: Pick<OnBeforeRequestListenerDetails, 'url' | 'frame' | 'initiatorOrigin'>) {
  if (!NETWORK.test(details.url)) return false;
  const placed = hyperFramePlacement(details.frame as unknown as HyperFrameLike | null | undefined);
  if (placed !== undefined) return placed;
  const initiator = details.initiatorOrigin;
  return initiator === 'null' || !!initiator?.startsWith('hyper-app:');
}

/**
 * Downloads the app starts itself (theme files, app resources) are blob: URLs of the app page; anything else, such as
 * a frame's Alt+click on a link or a blob:null URL a sandboxed page made, is refused before Electron asks where to save.
 */
export function hyperDownloadAllowed(url: string, rendererOrigin: string) {
  return url.startsWith(`blob:${rendererOrigin}/`);
}

/** The origin of the app page: file:// when built, the dev server in development. */
export function hyperRendererOrigin(rendererUrl: string | undefined, packaged: boolean) {
  if (!packaged && rendererUrl) {
    try { return new URL(rendererUrl).origin; } catch { /* fall through to the built page */ }
  }
  return 'file://';
}

export function registerHyperDownloadGuard(session: Session, rendererOrigin: string) {
  session.on('will-download', (event: Event, item: DownloadItem, _contents: WebContents) => {
    if (!hyperDownloadAllowed(item.getURL(), rendererOrigin)) event.preventDefault();
  });
}
