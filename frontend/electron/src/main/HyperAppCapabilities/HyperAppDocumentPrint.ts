import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { BrowserWindow, session, type Session } from 'electron';
import { HyperAppError } from '@shared/HyperAppCapabilities/HyperAppCapability';

/**
 * Prints an app's layout to PDF (documents capability, docs/HYPER_CAPABILITIES.md). The HTML comes from the app, so
 * the print page can load, run and reach nothing: the HTML is rebuilt without anything that loads, runs or navigates,
 * the window has JavaScript off, its own in-memory session answers only this page and `data:` (CSP and a request
 * filter both), and it denies permissions, new windows, navigation and downloads. One print runs at a time.
 */

/** Elements that load, run, embed or navigate. `meta` goes when it has `http-equiv` (a refresh navigates even with JavaScript off). */
const DROP = new Set(['script', 'noscript', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'base', 'link', 'portal', 'fencedframe',
  'template', 'audio', 'video', 'source', 'track', 'input', 'button', 'select', 'textarea', 'dialog']);
/** Elements that go while their content stays. */
const UNWRAP = new Set(['form']);
/** Attributes that name something to load; kept only as `data:` or a `#part` of the page (a link also keeps an http, https or mailto address). */
const URL_ATTRIBUTES = new Set(['src', 'srcset', 'href', 'xlink:href', 'poster', 'background', 'action', 'formaction', 'data', 'ping', 'cite', 'longdesc', 'manifest', 'lowsrc', 'dynsrc']);
const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'";

interface Html { nodeName: string; tagName?: string; attrs?: { name: string; value: string }[]; childNodes?: Html[]; content?: Html }

/** The page as printed: the app's HTML without anything that can load, run or navigate. */
export async function hyperAppPrintSanitize(source: string): Promise<string> {
  const { parse, serialize } = await import('parse5');
  const document = parse(source, { scriptingEnabled: false }) as unknown as Html;
  const walk = (node: Html) => {
    const keep = (children: Html[]): Html[] => children.flatMap(child => {
      const tag = child.tagName?.toLowerCase();
      if (!tag) return child.nodeName !== '#documentType' || node.nodeName === '#document' ? [child] : [];
      if (UNWRAP.has(tag)) return keep(child.childNodes ?? []);
      return DROP.has(tag) || (tag === 'meta' && child.attrs?.some(attr => attr.name.toLowerCase() === 'http-equiv')) ? [] : [child];
    });
    if (node.childNodes) node.childNodes = keep(node.childNodes);
    if (node.attrs) {
      const tag = node.tagName?.toLowerCase();
      node.attrs = node.attrs.filter(({ name, value }) => {
        const key = name.toLowerCase();
        if (key.startsWith('on')) return false;
        if (!URL_ATTRIBUTES.has(key)) return true;
        const trimmed = value.trim();
        if (tag === 'a' && key === 'href' && /^(?:https?:|mailto:)/i.test(trimmed)) return true;
        return key !== 'srcset' && (/^data:/i.test(trimmed) || /^#[\w-]*$/.test(trimmed));
      });
    }
    for (const child of node.childNodes ?? []) walk(child);
    if (node.content) walk(node.content);
  };
  walk(document);
  return serialize(document as never);
}

let printSession: Session | undefined;
const pages = new Map<string, string>();
/** The print session, made once: in memory only, and it answers nothing but the page being printed. */
function printer(): Session {
  if (printSession) return printSession;
  const ses = session.fromPartition('hyper-print', { cache: false });
  ses.protocol.handle('hyper-print', request => {
    const html = pages.get(request.url);
    if (html === undefined) return new Response('', { status: 404 });
    return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP, 'connection-allowlist': '()', 'x-content-type-options': 'nosniff' } });
  });
  ses.webRequest.onBeforeRequest((details, done) => done({ cancel: !pages.has(details.url) && !details.url.startsWith('data:') }));
  ses.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', event => event.preventDefault());
  printSession = ses;
  return ses;
}

let queue: Promise<unknown> = Promise.resolve();
/** Prints the HTML file at `input` to PDF bytes. Answers `printFailed` when the page does not load as given. */
export function hyperAppPrintPdf(input: string, options: { pageSize: 'A4' | 'Letter'; landscape: boolean }, signal: AbortSignal): Promise<Buffer> {
  const run = queue.then(() => print(input, options, signal));
  queue = run.catch(() => {});
  return run;
}

async function print(input: string, { pageSize, landscape }: { pageSize: 'A4' | 'Letter'; landscape: boolean }, signal: AbortSignal): Promise<Buffer> {
  signal.throwIfAborted();
  const html = await hyperAppPrintSanitize(await readFile(input, 'utf8'));
  signal.throwIfAborted();
  const url = `hyper-print://page/${randomUUID()}`;
  pages.set(url, html);
  const win = new BrowserWindow({
    show: false, width: 1024, height: 1400,
    webPreferences: { session: printer(), javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, webgl: false, plugins: false, spellcheck: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('will-redirect', event => event.preventDefault());
  const stop = () => { if (!win.isDestroyed()) win.destroy(); };
  signal.addEventListener('abort', stop, { once: true });
  try {
    try { await win.loadURL(url); } catch { throw new HyperAppError('printFailed'); }
    signal.throwIfAborted();
    if (win.isDestroyed() || win.webContents.getURL() !== url) throw new HyperAppError('printFailed');
    return await win.webContents.printToPDF({ pageSize, landscape, printBackground: true, preferCSSPageSize: false, generateTaggedPDF: true });
  } catch (error) {
    signal.throwIfAborted();
    throw error instanceof HyperAppError ? error : new HyperAppError('printFailed');
  } finally {
    signal.removeEventListener('abort', stop);
    pages.delete(url);
    stop();
    await printSession?.clearCache().catch(() => {});
  }
}
