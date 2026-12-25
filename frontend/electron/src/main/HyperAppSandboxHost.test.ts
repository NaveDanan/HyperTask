import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { hyperAppServedMethods } from '@shared/HyperAppCapabilities/HyperAppCapabilityIndex';
import { HyperAppsChannel } from '@shared/HyperApps';
import { hyperAppCsp, hyperAppNonce } from '@shared/HyperAppSandbox';
import { HYPER_HTML_PREVIEW_LIMIT, HYPER_HTML_PREVIEW_LINK_GUARD, HYPER_HTML_PREVIEW_PAGE_CSP, hyperHtmlPreviewHeaders } from '@shared/HyperHtmlPreview';
import { HYPER_THEATRE_PLACEHOLDER } from '@shared/HyperTheatre/HyperTheatreContract';
import { hyperEndStrayPreviewProcess, registerHyperAppSandboxHost, registerHyperAppScheme, type HyperPreviewProcesses } from './HyperAppSandboxHost';
const calls = vi.hoisted(() => ({ handlers: new Map<string, (event: any, raw: unknown) => Promise<any>>(),
  protocol: undefined as undefined | ((request: Request) => Response), schemes: vi.fn() }));
vi.mock('electron', () => ({
  protocol: { registerSchemesAsPrivileged: calls.schemes, handle: (_name: string, fn: (request: Request) => Response) => { calls.protocol = fn; } },
  ipcMain: { handle: (name: string, fn: (event: any, raw: unknown) => Promise<any>) => calls.handlers.set(name, fn) },
}));
it('serves a bounded memory-only app response without weakening the desktop CSP and blocks navigation', async () => {
  registerHyperAppScheme();
  expect(calls.schemes).toHaveBeenCalledOnce();
  expect(calls.schemes).toHaveBeenCalledWith([{ scheme: 'hyper-app', privileges: { standard: true, secure: true } }, { scheme: 'hyper-print', privileges: { standard: true, secure: true } }]);
  const sender = Object.assign(new EventEmitter(), { id: 8, mainFrame: { origin: 'file://' }, getURL: () => 'file:///test/index.html' });
  const event = { sender };
  registerHyperAppSandboxHost({ isTrustedSender: current => current === event, broadcast: vi.fn(), webContents: () => [] });
  const open = calls.handlers.get(HyperAppsChannel.openSandbox)!;
  const input = { source: JSON.stringify({ format: 'hyper-app-code', version: 1, name: 'Budget', subtitle: '', files: { 'index.html': '<main>Budget</main>' } }), locale: 'he', theme: 'dark' };
  expect(await open({}, input)).toMatchObject({ ok: false });
  const result = await open(event, input);
  expect(result).toMatchObject({ ok: true });
  const response = calls.protocol!(new Request(result.value.url));
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain("connect-src 'none'");
  expect(html).toContain('Content-Security-Policy');
  expect(html).toContain('hyperAppClient');
  expect(html).toContain(JSON.stringify(result.value.channel) + ',"null"');
  expect(calls.protocol!(new Request('hyper-app://sandbox/missing')).status).toBe(404);
  const preventDefault = vi.fn();
  sender.emit('will-frame-navigate', { isMainFrame: false, url: 'https://example.invalid', preventDefault });
  expect(preventDefault).toHaveBeenCalledOnce();
  preventDefault.mockClear();
  sender.emit('will-frame-navigate', { isMainFrame: false, url: result.value.url, preventDefault });
  expect(preventDefault).not.toHaveBeenCalled();
  sender.emit('destroyed');
  expect(calls.protocol!(new Request(result.value.url)).status).toBe(404);
});

it('sends the document CSP and Connection-Allowlist on every sandbox response, all versions', async () => {
  const sender = Object.assign(new EventEmitter(), { id: 9, getURL: () => 'file:///test/index.html' });
  const event = { sender };
  registerHyperAppSandboxHost({ isTrustedSender: current => current === event, broadcast: vi.fn(), webContents: () => [] });
  const open = calls.handlers.get(HyperAppsChannel.openSandbox)!;
  const source = (version: number, files: Record<string, string>) => JSON.stringify({ format: 'hyper-app-code', version, name: 'Budget', subtitle: '', files });
  const kit = JSON.stringify({ kit: 2, storage: { version: 1, keys: { rows: { kind: 'collection', fields: { title: { type: 'text', label: 'Title' } } } } } });
  const apps = {
    v1: source(1, { 'index.html': '<main>Budget</main>' }),
    // A text match on "<head>" used to drop the CSP and the bridge from this document.
    'v1 head attributes': source(1, { 'index.html': '<!-- <head> --><html><head lang="en"><script>document.title = "x"</script></head><body>B</body></html>' }),
    v2: source(2, { 'index.html': '<main id="app"></main>', 'app.json': kit }),
    v3: source(3, { 'App.tsx': HYPER_THEATRE_PLACEHOLDER }),
  };
  for (const [name, app] of Object.entries(apps)) {
    const result = await open(event, { source: app, locale: 'en-US', theme: 'light' });
    expect(result, name).toMatchObject({ ok: true });
    const nonce = hyperAppNonce(result.value.channel);
    const response = calls.protocol!(new Request(result.value.url));
    expect(response.status, name).toBe(200);
    expect(response.headers.get('content-security-policy'), name).toBe(hyperAppCsp(nonce));
    expect(response.headers.get('connection-allowlist'), name).toBe('()');
    const html = await response.text();
    // The meta CSP comes before any script and matches the header.
    expect(html.indexOf(`<meta http-equiv="Content-Security-Policy" content="${hyperAppCsp(nonce)}">`), name).toBeGreaterThan(-1);
    expect(html.indexOf('Content-Security-Policy'), name).toBeLessThan(html.indexOf('<script'));
    expect(html, name).toContain(`<script nonce="${nonce}">`);
  }
  const missing = calls.protocol!(new Request('hyper-app://sandbox/missing'));
  expect(missing.status).toBe(404);
  expect(missing.headers.get('connection-allowlist')).toBe('()');
  expect(missing.headers.get('content-security-policy')).toMatch(/^default-src 'none'; script-src 'nonce-[0-9a-f]{32}'/);
});

it('opens a version 3 app through the theatre document', async () => {
  const sender = Object.assign(new EventEmitter(), { id: 10, getURL: () => 'file:///test/index.html' });
  const event = { sender };
  registerHyperAppSandboxHost({ isTrustedSender: current => current === event, broadcast: vi.fn(), webContents: () => [] });
  const open = calls.handlers.get(HyperAppsChannel.openSandbox)!;
  const result = await open(event, { source: JSON.stringify({ format: 'hyper-app-code', version: 3, name: 'Habits', subtitle: '', world: 'garden', files: { 'App.tsx': HYPER_THEATRE_PLACEHOLDER } }), locale: 'he', theme: 'dark' });
  const html = await calls.protocol!(new Request(result.value.url)).text();
  expect(html).toMatch(/^<!doctype html><html lang="he" dir="rtl" data-theme="dark" data-world="garden">/);
  expect(html).toContain('__hyperDefine("App.tsx",function(require,module,exports){');
  expect(html).toContain('__hyperMount();');
  expect(html).toContain(JSON.stringify(result.value.channel) + ',"null",undefined,false,' + JSON.stringify(hyperAppServedMethods()) + ');__hyperBoot(');
});

it('keeps no page when the window closes while a version 3 app compiles', async () => {
  let destroyed = false;
  const sender = Object.assign(new EventEmitter(), { id: 11, getURL: () => 'file:///test/index.html', isDestroyed: () => destroyed });
  const event = { sender };
  registerHyperAppSandboxHost({ isTrustedSender: current => current === event, broadcast: vi.fn(), webContents: () => [] });
  const open = calls.handlers.get(HyperAppsChannel.openSandbox)!;
  const pending = open(event, { source: JSON.stringify({ format: 'hyper-app-code', version: 3, name: 'Late', subtitle: '', files: { 'App.tsx': 'export default function App() { return <main>late</main>; }\n' } }), locale: 'en-US', theme: 'light' });
  destroyed = true;
  expect(await pending).toMatchObject({ ok: false });
});

it('serves an HTML preview page as written plus the link guard, isolated by its headers, to the window that asked only', async () => {
  const sender = Object.assign(new EventEmitter(), { id: 12, getURL: () => 'file:///test/index.html' });
  const other = Object.assign(new EventEmitter(), { id: 13, getURL: () => 'file:///test/index.html' });
  const event = { sender }, otherEvent = { sender: other };
  registerHyperAppSandboxHost({ isTrustedSender: current => current === event || current === otherEvent, broadcast: vi.fn(), webContents: () => [] });
  const open = calls.handlers.get(HyperAppsChannel.openHtmlPreview)!;
  const html = '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src *"><base href="https://example.invalid/"><script>fetch("https://example.invalid")</script>';
  expect(await open({ sender: Object.assign(new EventEmitter(), { id: 99 }) }, { html })).toMatchObject({ ok: false });
  expect(await open(event, { html, extra: 1 })).toMatchObject({ ok: false });
  expect(await open(event, { html: 'x'.repeat(HYPER_HTML_PREVIEW_LIMIT + 1) })).toMatchObject({ ok: false });
  const result = await open(event, { html });
  expect(result).toMatchObject({ ok: true });
  // One host per page, so each page runs in a process of its own.
  expect(result.value.url).toMatch(/^hyper-app:\/\/preview-[0-9a-f-]{36}\/$/);
  const response = calls.protocol!(new Request(result.value.url));
  expect(response.status).toBe(200);
  expect(await response.text()).toBe('<!doctype html>' + HYPER_HTML_PREVIEW_LINK_GUARD + html.slice('<!doctype html>'.length));
  // The header policy wins over anything the page declares: a meta tag can only narrow it.
  expect(Object.fromEntries(response.headers)).toEqual(hyperHtmlPreviewHeaders());
  expect(response.headers.get('content-security-policy')).toBe(HYPER_HTML_PREVIEW_PAGE_CSP);
  for (const directive of ["default-src 'none'", "connect-src 'none'", "frame-src 'none'", "worker-src 'none'", "form-action 'none'", "base-uri 'none'", 'sandbox allow-scripts'])
    expect(HYPER_HTML_PREVIEW_PAGE_CSP.split('; ')).toContain(directive);
  expect(HYPER_HTML_PREVIEW_PAGE_CSP).not.toMatch(/https?:|\*|'self'|allow-same-origin|allow-popups|allow-top-navigation|allow-forms|allow-downloads/);
  expect(response.headers.get('connection-allowlist')).toBe('()');
  const missing = calls.protocol!(new Request('hyper-app://preview-missing/'));
  expect(missing.status).toBe(404);
  expect(Object.fromEntries(missing.headers)).toEqual(hyperHtmlPreviewHeaders());

  // Frames may load only pages being served; the page's links, redirects and refreshes go nowhere.
  const navigate = (target: EventEmitter, url: string, isMainFrame = false) => {
    const preventDefault = vi.fn();
    target.emit('will-frame-navigate', { isMainFrame, url, preventDefault });
    return preventDefault.mock.calls.length === 0;
  };
  expect(navigate(sender, result.value.url)).toBe(true);
  for (const url of ['https://example.invalid/', 'http://127.0.0.1:1/', 'file:///C:/Windows/win.ini', 'data:text/html,<p>x', 'hyper-app://preview-missing/', result.value.url + 'x', result.value.url.replace('preview-', 'preview/'), 'about:blank', 'not a url'])
    expect(navigate(sender, url), url).toBe(false);
  expect(navigate(sender, 'https://example.invalid/', true)).toBe(true);
  // Another window may not load this window's page, even knowing its address.
  await open(otherEvent, { html: '<p>guard</p>' });
  expect(navigate(other, result.value.url)).toBe(false);

  // Each window keeps its last four pages; others' pages are untouched.
  const theirs = await open(otherEvent, { html: '<p>theirs</p>' });
  const later = [];
  for (let index = 0; index < 4; index++) later.push(await open(event, { html: `<p>${index}</p>` }));
  expect(calls.protocol!(new Request(result.value.url)).status).toBe(404);
  for (const page of later) expect(calls.protocol!(new Request(page.value.url)).status).toBe(200);
  sender.emit('destroyed');
  for (const page of later) expect(calls.protocol!(new Request(page.value.url)).status).toBe(404);
  expect(await calls.protocol!(new Request(theirs.value.url)).text()).toBe(HYPER_HTML_PREVIEW_LINK_GUARD + '<p>theirs</p>');
  other.emit('did-navigate');
  expect(calls.protocol!(new Request(theirs.value.url)).status).toBe(404);
});

it('lets a window load its own app and preview pages, in either order, and never another window\'s', async () => {
  const appSource = JSON.stringify({ format: 'hyper-app-code', version: 1, name: 'Budget', subtitle: '', files: { 'index.html': '<main>Budget</main>' } });
  const make = (id: number) => { const sender = Object.assign(new EventEmitter(), { id, getURL: () => 'file:///test/index.html' }); return { sender }; };
  const a = make(20), b = make(21);
  registerHyperAppSandboxHost({ isTrustedSender: current => current === a || current === b, broadcast: vi.fn(), webContents: () => [] });
  const openApp = calls.handlers.get(HyperAppsChannel.openSandbox)!, openPreview = calls.handlers.get(HyperAppsChannel.openHtmlPreview)!;
  // Window a opens an app first, window b a preview first; each then opens the other kind.
  const aApp = (await openApp(a, { source: appSource, locale: 'en-US', theme: 'light' })).value.url;
  const bPreview = (await openPreview(b, { html: '<p>b</p>' })).value.url;
  const aPreview = (await openPreview(a, { html: '<p>a</p>' })).value.url;
  const bApp = (await openApp(b, { source: appSource, locale: 'en-US', theme: 'light' })).value.url;
  const loads = (event: { sender: EventEmitter }, url: string) => {
    const preventDefault = vi.fn();
    event.sender.emit('will-frame-navigate', { isMainFrame: false, url, preventDefault });
    return preventDefault.mock.calls.length === 0;
  };
  expect([aApp, aPreview].map(url => loads(a, url))).toEqual([true, true]);
  expect([bApp, bPreview].map(url => loads(b, url))).toEqual([true, true]);
  expect([bApp, bPreview].map(url => loads(a, url))).toEqual([false, false]);
  expect([aApp, aPreview].map(url => loads(b, url))).toEqual([false, false]);
});

it('ends a closed page\'s process only when it is still running, shows no frame and is not the app\'s', async () => {
  vi.useFakeTimers();
  try {
    const killed: number[] = [];
    // Renderers by OS id and start time; a frame's process is 100 * its process id + its routing id.
    const live = { frames: new Set<number>([100]) as Set<number> | undefined, renderers: new Map([[100, 1], [200, 1], [201, 1], [202, 1], [203, 1], [204, 1], [300, 1]]) };
    const processes: HyperPreviewProcesses = { graceMs: 1000,
      frameProcess: (processId, routingId) => { const pid = processId * 100 + routingId, created = live.renderers.get(pid); return created === undefined ? undefined : { pid, created }; },
      framePids: () => live.frames && new Set(live.frames), renderers: () => live.renderers, kill: pid => { killed.push(pid); } };
    const sender = Object.assign(new EventEmitter(), { id: 30, getURL: () => 'file:///test/index.html', getOSProcessId: () => 100, isDestroyed: () => false });
    const other = Object.assign(new EventEmitter(), { id: 31, getURL: () => 'file:///test/index.html', getOSProcessId: () => 101, isDestroyed: () => false });
    const event = { sender }, otherEvent = { sender: other };
    registerHyperAppSandboxHost({ isTrustedSender: current => current === event || current === otherEvent, broadcast: vi.fn(), webContents: () => [] }, processes);
    const open = calls.handlers.get(HyperAppsChannel.openHtmlPreview)!, close = calls.handlers.get(HyperAppsChannel.closeHtmlPreview)!;
    const shown = async (html: string, routing: number) => {
      const { value: { url } } = await open(event, { html });
      sender.emit('did-frame-navigate', {}, url, 200, 'OK', false, 2, routing);
      return url as string;
    };
    // A page that is still running with no frame left: ended after the grace period, not before.
    const looping = await shown('<script>for(;;){}</script>', 0);
    expect(await close(otherEvent, { url: looping })).toMatchObject({ ok: true, value: false });
    expect(await close({ sender: Object.assign(new EventEmitter(), { id: 99 }) }, { url: looping })).toMatchObject({ ok: false });
    expect(await close(event, { url: looping })).toMatchObject({ ok: true, value: true });
    expect(calls.protocol!(new Request(looping)).status).toBe(404);
    vi.advanceTimersByTime(999);
    expect(killed).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(killed).toEqual([200]);
    // A page whose process already exited, or still shows a frame, is left alone.
    const exited = await shown('<p>a</p>', 1);
    const framed = await shown('<p>b</p>', 0);
    live.renderers.delete(201);
    live.frames!.add(200);
    await close(event, { url: exited });
    await close(event, { url: framed });
    vi.advanceTimersByTime(1000);
    expect(killed).toEqual([200]);
    live.frames!.delete(200);
    // An id the OS gave to a newer process after the page's ended, or a frame list that could not be read in full: left alone.
    const reused = await shown('<p>c</p>', 2), unsure = await shown('<p>d</p>', 3);
    live.renderers.set(202, 2);
    await close(event, { url: reused });
    vi.advanceTimersByTime(1000);
    live.frames = undefined;
    await close(event, { url: unsure });
    vi.advanceTimersByTime(1000);
    expect(killed).toEqual([200]);
    live.frames = new Set([100]);
    // A reload of the app window drops its pages without closing them; a stuck one is still ended.
    await shown('<script>for(;;){}</script>', 4);
    sender.emit('did-navigate');
    vi.advanceTimersByTime(1000);
    expect(killed).toEqual([200, 204]);
    // Only frames of preview pages are recorded, never the app's own frame or another host.
    sender.emit('did-frame-navigate', {}, 'file:///test/index.html', 200, 'OK', true, 1, 0);
    sender.emit('did-frame-navigate', {}, 'hyper-app://sandbox/x', 200, 'OK', false, 3, 0);
    expect(await close(event, { url: 'hyper-app://sandbox/x' })).toMatchObject({ ok: true, value: false });
  } finally { vi.useRealTimers(); }
});

it('never ends the app window\'s process, main, a process that is not one of the app\'s renderers, a newer process with the same id, or anything when frames are unsure', () => {
  const kill = vi.fn();
  const processes = { framePids: () => new Set<number>(), renderers: () => new Map([[7, 1], [8, 1], [process.pid, 1]]), kill };
  const at = (pid: number, created = 1) => ({ pid, created });
  expect(hyperEndStrayPreviewProcess(at(7), 7, processes)).toBe(false);
  expect(hyperEndStrayPreviewProcess(at(process.pid), 7, processes)).toBe(false);
  expect(hyperEndStrayPreviewProcess(at(9), 7, processes)).toBe(false);
  expect(hyperEndStrayPreviewProcess(at(0), 7, processes)).toBe(false);
  expect(hyperEndStrayPreviewProcess(at(8, 2), 7, processes)).toBe(false);
  expect(hyperEndStrayPreviewProcess(at(8), 7, { ...processes, framePids: () => undefined })).toBe(false);
  expect(kill).not.toHaveBeenCalled();
  expect(hyperEndStrayPreviewProcess(at(8), 7, processes)).toBe(true);
  expect(kill).toHaveBeenCalledWith(8);
});
