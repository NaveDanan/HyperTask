import { app, ipcMain, protocol, webContents, webFrameMain, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { HyperAppsChannel } from '@shared/HyperApps';
import { HYPER_APP_CODE_LIMIT, hyperParseAppCode } from '@shared/HyperAppCode';
import { hyperAppNonce, hyperAppSandboxDocument, hyperAppSandboxHeaders } from '@shared/HyperAppSandbox';
import { HYPER_HTML_PREVIEW_LIMIT, hyperHtmlPreviewDocument, hyperHtmlPreviewHeaders, hyperHtmlPreviewKey, hyperHtmlPreviewUrl } from '@shared/HyperHtmlPreview';
import { hyperTheatreDocument } from './HyperTheatreDocument';
import type { HyperTrustedWindowRegistry } from './HyperTrustedWindows';
import { toIpcResult } from './settings-error';

/**
 * Electron accepts one registerSchemesAsPrivileged call, so every app scheme is listed here: `hyper-app` serves
 * sandboxed apps, `hyper-print` serves the documents capability's print pages (docs/HYPER_CAPABILITIES.md).
 */
export function registerHyperAppScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'hyper-app', privileges: { standard: true, secure: true } },
    { scheme: 'hyper-print', privileges: { standard: true, secure: true } },
  ]);
}
/** A separate response policy avoids weakening the desktop renderer's CSP to
 * execute app scripts. Source documents are memory-only and bound to their owner.
 * Every response repeats the document CSP as a header and sends `Connection-Allowlist: ()`,
 * which stops WebRTC (connect-src does not); no other page gets that header.
 * `hyper-app://preview-<key>/` serves the Hyper-Bot preview's HTML files the same way (see shared/HyperHtmlPreview). */
export function registerHyperAppSandboxHost(trusted: HyperTrustedWindowRegistry, processes: HyperPreviewProcesses = HYPER_PREVIEW_PROCESSES) {
  const pages = new Map<string, { html: string; owner: number; nonce: string }>();
  const previews = new Map<string, { html: string; owner: number }>();
  // The OS process each preview page was shown in, kept after the page is closed until that process is checked.
  const shownIn = new Map<string, { owner: number } & HyperPreviewProcess>();
  const guarded = new WeakSet<object>();
  // A closed page's process normally exits once its frame is gone; one still running a moment later is not answering
  // (a loop, say), and main ends it so it cannot hold anything up.
  const endLater = (sender: WebContents, shown: HyperPreviewProcess) => setTimeout(() => {
    hyperEndStrayPreviewProcess(shown, sender.isDestroyed?.() ? 0 : sender.getOSProcessId(), processes);
  }, processes.graceMs);
  // A frame may only load a page this host is serving to its own window; links, redirects and refreshes to anywhere else stop.
  const served = (raw: string, owner: number) => {
    let url: URL;
    try { url = new URL(raw); } catch { return false; }
    if (url.protocol !== 'hyper-app:') return false;
    const preview = hyperHtmlPreviewKey(raw);
    const page = preview ? previews.get(preview) : url.hostname === 'sandbox' ? pages.get(url.pathname.slice(1)) : undefined;
    return page?.owner === owner;
  };
  const guard = (sender: WebContents) => {
    if (guarded.has(sender)) return;
    guarded.add(sender);
    const owner = sender.id;
    const clean = () => {
      for (const [id, page] of pages) if (page.owner === owner) pages.delete(id);
      for (const [id, page] of previews) if (page.owner === owner) previews.delete(id);
      // A reload or a closed window drops its pages without closing them one by one, so each is checked the same way.
      for (const [id, page] of shownIn) if (page.owner === owner) { shownIn.delete(id); endLater(sender, page); }
    };
    sender.once('destroyed', clean); sender.on('did-navigate', clean);
    sender.on('will-frame-navigate', navigation => {
      if (!navigation.isMainFrame && !served(navigation.url, owner)) navigation.preventDefault();
    });
    // Fires when a frame commits, before its scripts run, so a page that loops at once is still recorded.
    sender.on('did-frame-navigate', (_event, url, _code, _status, isMainFrame, frameProcessId, frameRoutingId) => {
      const key = isMainFrame ? null : hyperHtmlPreviewKey(url);
      if (!key || previews.get(key)?.owner !== owner) return;
      const shown = processes.frameProcess(frameProcessId, frameRoutingId);
      if (shown) shownIn.set(key, { owner, ...shown });
    });
  };
  protocol.handle('hyper-app', request => {
    const url = new URL(request.url);
    if (url.hostname.startsWith('preview-')) {
      const key = hyperHtmlPreviewKey(request.url);
      const page = key ? previews.get(key) : undefined;
      return new Response(page?.html ?? '', { status: page ? 200 : 404, headers: hyperHtmlPreviewHeaders() });
    }
    const page = url.hostname === 'sandbox' ? pages.get(url.pathname.slice(1)) : undefined;
    return new Response(page?.html ?? '', { status: page ? 200 : 404, headers: {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
      // A missing page gets a nonce nothing carries, so it can run no script either.
      ...hyperAppSandboxHeaders(page?.nonce ?? hyperAppNonce(randomUUID())),
    } });
  });
  const schema = z.strictObject({ source: z.string().max(HYPER_APP_CODE_LIMIT), locale: z.enum(['he', 'en-US']), theme: z.enum(['light', 'dark']) });
  ipcMain.handle(HyperAppsChannel.openSandbox, (event, raw) => toIpcResult(async () => {
    if (!trusted.isTrustedSender(event)) throw new Error('Untrusted window.');
    const input = schema.parse(raw), channel = randomUUID(), key = randomUUID();
    const owner = event.sender.id;
    guard(event.sender);
    const own = [...pages.entries()].filter(([, page]) => page.owner === owner);
    for (const [id] of own.slice(0, Math.max(0, own.length - 7))) pages.delete(id);
    // file: message events serialize their origin as null, unlike WebFrameMain.origin.
    const hostOrigin = new URL(event.sender.getURL()).origin;
    const app = hyperParseAppCode(input.source), options = { channel, hostOrigin, locale: input.locale, theme: input.theme };
    const html = app.version === 3 ? await hyperTheatreDocument(app, options) : hyperAppSandboxDocument(app, options);
    // Compiling is asynchronous: a window closed meanwhile must not leave an orphan page behind.
    if (event.sender.isDestroyed?.()) throw new Error('The window was closed.');
    pages.set(key, { owner, html, nonce: hyperAppNonce(channel) });
    return { url: 'hyper-app://sandbox/' + key, channel };
  }));
  const previewSchema = z.strictObject({ html: z.string().max(HYPER_HTML_PREVIEW_LIMIT) });
  ipcMain.handle(HyperAppsChannel.openHtmlPreview, (event, raw) => toIpcResult(async () => {
    if (!trusted.isTrustedSender(event)) throw new Error('Untrusted window.');
    const { html } = previewSchema.parse(raw), owner = event.sender.id, key = randomUUID();
    guard(event.sender);
    // The panel shows one file at a time; a few recent pages cover tab switches without holding many large files.
    const own = [...previews.entries()].filter(([, page]) => page.owner === owner);
    for (const [id] of own.slice(0, Math.max(0, own.length - 3))) previews.delete(id);
    previews.set(key, { html: hyperHtmlPreviewDocument(html), owner });
    return { url: hyperHtmlPreviewUrl(key) };
  }));
  const closeSchema = z.strictObject({ url: z.string().max(200) });
  // The panel closed or replaced a page.
  ipcMain.handle(HyperAppsChannel.closeHtmlPreview, (event, raw) => toIpcResult(async () => {
    if (!trusted.isTrustedSender(event)) throw new Error('Untrusted window.');
    const key = hyperHtmlPreviewKey(closeSchema.parse(raw).url);
    const mine = (page?: { owner: number }) => page?.owner === event.sender.id;
    if (!key || !(mine(previews.get(key)) || mine(shownIn.get(key)))) return false;
    previews.delete(key);
    const shown = shownIn.get(key);
    if (!shown) return false;
    shownIn.delete(key);
    endLater(event.sender, shown);
    return true;
  }));
}

/** A process as main saw it: its OS id and when it started, so an id the OS has since given to a newer process is not taken for it. */
export interface HyperPreviewProcess { readonly pid: number; readonly created: number }

/** What main needs to find and end a preview page's process; replaced in tests. */
export interface HyperPreviewProcesses {
  readonly graceMs: number;
  /** The process a frame runs in, from the ids its navigation event carries. */
  frameProcess(frameProcessId: number, frameRoutingId: number): HyperPreviewProcess | undefined;
  /** OS process ids that still show a frame in any window; undefined when a window could not be read in full. */
  framePids(): Set<number> | undefined;
  /** This app's renderer processes: OS id to start time. */
  renderers(): Map<number, number>;
  kill(pid: number): void;
}

const hyperRenderers = () => new Map(app.getAppMetrics().filter(metric => metric.type === 'Tab').map(metric => [metric.pid, metric.creationTime] as const));
const HYPER_PREVIEW_PROCESSES: HyperPreviewProcesses = {
  graceMs: 2500,
  frameProcess(processId, routingId) {
    try {
      const pid = webFrameMain.fromId(processId, routingId)?.osProcessId;
      const created = pid ? hyperRenderers().get(pid) : undefined;
      return pid && created !== undefined ? { pid, created } : undefined;
    } catch { return undefined; }
  },
  framePids() {
    const pids = new Set<number>();
    for (const contents of webContents.getAllWebContents()) {
      try {
        if (contents.isDestroyed()) continue;
        pids.add(contents.getOSProcessId());
        for (const frame of contents.mainFrame.framesInSubtree) pids.add(frame.osProcessId);
      } catch { return undefined; } // A window or frame that cannot be read leaves the list unsure, so nothing is ended.
    }
    return pids;
  },
  renderers: hyperRenderers,
  kill: pid => { process.kill(pid); },
};

/**
 * Ends the process a closed preview page ran in, when it is the same process (same start time), still running and
 * shows no frame anywhere. Never the app window's own process, never main, never a process that is not one of this
 * app's renderers, and nothing when the frames could not all be read. True when it was ended.
 */
export function hyperEndStrayPreviewProcess(shown: HyperPreviewProcess, appPid: number, processes: Pick<HyperPreviewProcesses, 'framePids' | 'renderers' | 'kill'>) {
  const { pid } = shown;
  if (!(pid > 0) || pid === appPid || pid === process.pid) return false;
  if (processes.renderers().get(pid) !== shown.created) return false;
  const framed = processes.framePids();
  if (!framed || framed.has(pid)) return false;
  try { processes.kill(pid); return true; } catch { return false; }
}
