import { ipcMain, protocol, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { HyperAppsChannel } from '@shared/HyperApps';
import { HYPER_APP_CODE_LIMIT, hyperParseAppCode } from '@shared/HyperAppCode';
import { hyperAppNonce, hyperAppSandboxDocument, hyperAppSandboxHeaders } from '@shared/HyperAppSandbox';
import { HYPER_HTML_PREVIEW_LIMIT, HYPER_HTML_PREVIEW_ORIGIN, hyperHtmlPreviewDocument, hyperHtmlPreviewHeaders } from '@shared/HyperHtmlPreview';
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
 * `hyper-app://preview/<key>` serves the Hyper-Bot preview's HTML files the same way (see shared/HyperHtmlPreview). */
export function registerHyperAppSandboxHost(trusted: HyperTrustedWindowRegistry) {
  const pages = new Map<string, { html: string; owner: number; nonce: string }>();
  const previews = new Map<string, { html: string; owner: number }>();
  const guarded = new WeakSet<object>();
  // A frame may only load a page this host is serving to its own window; links, redirects and refreshes to anywhere else stop.
  const served = (raw: string, owner: number) => {
    let url: URL;
    try { url = new URL(raw); } catch { return false; }
    if (url.protocol !== 'hyper-app:') return false;
    const key = url.pathname.slice(1);
    const page = url.hostname === 'sandbox' ? pages.get(key) : url.hostname === 'preview' ? previews.get(key) : undefined;
    return page?.owner === owner;
  };
  const guard = (sender: WebContents) => {
    if (guarded.has(sender)) return;
    guarded.add(sender);
    const owner = sender.id;
    const clean = () => {
      for (const [id, page] of pages) if (page.owner === owner) pages.delete(id);
      for (const [id, page] of previews) if (page.owner === owner) previews.delete(id);
    };
    sender.once('destroyed', clean); sender.on('did-navigate', clean);
    sender.on('will-frame-navigate', navigation => {
      if (!navigation.isMainFrame && !served(navigation.url, owner)) navigation.preventDefault();
    });
  };
  protocol.handle('hyper-app', request => {
    const url = new URL(request.url);
    if (url.hostname === 'preview') {
      const page = previews.get(url.pathname.slice(1));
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
    return { url: HYPER_HTML_PREVIEW_ORIGIN + key };
  }));
}
