/**
 * Rendered HTML files in the Hyper-Bot file preview. A model writes these files, or the owner uploads them
 * from anywhere, so each page runs isolated: main serves it from `hyper-app://preview/<key>` (memory only,
 * bound to the window that asked), and the panel shows it in a frame with an opaque origin.
 *
 * What holds the page in:
 * - The frame sandbox allows scripts only: no same origin (so no app storage, cookies or `window.hypertask`),
 *   no popups, no top navigation, no forms, no downloads, no modals.
 * - The response CSP blocks every load from outside the document (only inline code, styles and data:/blob:
 *   media), and its `sandbox` directive keeps the page opaque even if it were ever loaded outside the frame.
 * - `Connection-Allowlist: ()` stops WebRTC, which `connect-src` does not cover.
 * - Main cancels any frame navigation that is not to a preview page the same window is serving, and the
 *   desktop renderer's `frame-src` stops it too, so links and redirects inside the page go nowhere.
 * - The desktop renderer's CSP is unchanged: it already allows `hyper-app:` frames for Hyper Apps.
 */
export const HYPER_HTML_PREVIEW_SANDBOX = 'allow-scripts';

/**
 * A stopped navigation leaves an empty error page in the frame, so a click on a link would blank the preview.
 * This first script cancels clicks on links that leave the document; links within the page still scroll.
 * It is a convenience, not a limit: a page that removes it only blanks itself.
 */
export const HYPER_HTML_PREVIEW_LINK_GUARD = '<script>addEventListener("click",function(e){var t=e.target,a=t&&t.closest&&t.closest("a,area");if(!a)return;'
  // SVG links may still use xlink:href; a link with neither is not a link.
  + 'var h=a.getAttribute("href");if(h===null)h=a.getAttributeNS("http://www.w3.org/1999/xlink","href");if(h===null)return;'
  // "#" and "#name" stay in the page, as does a full address that differs only in its fragment.
  + 'if(h.trim().charAt(0)==="#")return;'
  + 'try{var u=new URL(h,location.href)}catch(x){e.preventDefault();return}'
  + 'if(!(u.hash&&u.href.split("#")[0]===location.href.split("#")[0]))e.preventDefault()},true)</script>';

const SKIP = '(?:\\s|<!--[\\s\\S]*?-->)*';
/**
 * Where the guard goes: past a leading byte-order mark, white space, comments, XML declaration and doctype (a script
 * before the doctype switches the page to quirks mode), then past an explicit `<html>` and `<head>` start tag (a script
 * before `<head>` makes the parser open its own head and drop that tag's attributes).
 */
const PROLOGUE = new RegExp(`^\\uFEFF?(?:\\s|<!--[\\s\\S]*?-->|<\\?[^>]*>)*(?:<!doctype[^>]*>)?${SKIP}(?:<html(?:\\s[^>]*)?>${SKIP})?(?:<head(?:\\s[^>]*)?>)?`, 'i');

/** The page as served: the file's own markup with the link guard placed first, inside its head when it has one. */
export function hyperHtmlPreviewDocument(html: string) {
  const prologue = PROLOGUE.exec(html)?.[0] ?? '';
  return prologue + HYPER_HTML_PREVIEW_LINK_GUARD + html.slice(prologue.length);
}

/** The same limit as a file read for preview (HYPER_BOT_PREVIEW_BYTES); a decoded page is never longer. */
export const HYPER_HTML_PREVIEW_LIMIT = 16 * 1024 * 1024;

export const HYPER_HTML_PREVIEW_ORIGIN = 'hyper-app://preview/';

export const HYPER_HTML_PREVIEW_PAGE_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' blob:",
  "style-src 'unsafe-inline' blob:",
  'img-src data: blob:',
  'media-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "worker-src 'none'",
  "object-src 'none'",
  "manifest-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  `sandbox ${HYPER_HTML_PREVIEW_SANDBOX}`,
].join('; ');

/** Headers for every `hyper-app://preview/*` response, found or not. */
export function hyperHtmlPreviewHeaders(): Record<string, string> {
  return {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': HYPER_HTML_PREVIEW_PAGE_CSP,
    'connection-allowlist': '()',
  };
}

/** Permissions the frame never gets, whatever the page asks for. */
export const HYPER_HTML_PREVIEW_ALLOW = "camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; display-capture 'none'; fullscreen 'none'; payment 'none'; usb 'none'; serial 'none'; hid 'none'; bluetooth 'none'";
