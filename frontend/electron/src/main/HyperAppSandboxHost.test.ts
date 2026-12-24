import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { hyperAppServedMethods } from '@shared/HyperAppCapabilities/HyperAppCapabilityIndex';
import { HyperAppsChannel } from '@shared/HyperApps';
import { hyperAppCsp, hyperAppNonce } from '@shared/HyperAppSandbox';
import { HYPER_THEATRE_PLACEHOLDER } from '@shared/HyperTheatre/HyperTheatreContract';
import { registerHyperAppSandboxHost, registerHyperAppScheme } from './HyperAppSandboxHost';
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
