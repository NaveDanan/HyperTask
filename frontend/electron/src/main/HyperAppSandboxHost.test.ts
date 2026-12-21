import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { HyperAppsChannel } from '@shared/HyperApps';
import { registerHyperAppSandboxHost, registerHyperAppScheme } from './HyperAppSandboxHost';
const calls = vi.hoisted(() => ({ handlers: new Map<string, (event: any, raw: unknown) => Promise<any>>(),
  protocol: undefined as undefined | ((request: Request) => Response), schemes: vi.fn() }));
vi.mock('electron', () => ({
  protocol: { registerSchemesAsPrivileged: calls.schemes, handle: (_name: string, fn: (request: Request) => Response) => { calls.protocol = fn; } },
  ipcMain: { handle: (name: string, fn: (event: any, raw: unknown) => Promise<any>) => calls.handlers.set(name, fn) },
}));
it('serves a bounded memory-only app response without weakening the desktop CSP and blocks navigation', async () => {
  registerHyperAppScheme();
  expect(calls.schemes).toHaveBeenCalledWith([{ scheme: 'hyper-app', privileges: { standard: true, secure: true } }]);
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
