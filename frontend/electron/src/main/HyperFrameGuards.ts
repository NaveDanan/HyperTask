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

/** True when the frame, or any frame around it, shows a `hyper-app:` document (srcdoc and blob children included). */
export function hyperFrameInSandbox(frame: HyperFrameLike | null | undefined): boolean {
  try {
    for (let current = frame ?? null, depth = 0; current && depth < 64; current = current.parent, depth++) {
      if (current.url.startsWith('hyper-app:') || current.origin?.startsWith('hyper-app:')) return true;
    }
  } catch {
    // A disposed frame cannot be read. Refusing here could cut off the app page's own requests while it reloads, and
    // a frame already gone has no page left to act on a reply.
    return false;
  }
  return false;
}

const NETWORK = /^(?:https?|wss?):/i;

/** A web request from a `hyper-app:` frame or its descendants; app pages fetch through main, never directly. */
export function hyperBlockedFrameRequest(details: Pick<OnBeforeRequestListenerDetails, 'url' | 'frame'>) {
  return NETWORK.test(details.url) && !!details.frame && hyperFrameInSandbox(details.frame as unknown as HyperFrameLike);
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
