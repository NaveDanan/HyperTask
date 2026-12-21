import { expect, it } from 'vitest';
import { hyperAppBridgeMessage, hyperAppStorageMutation, hyperParseAppCode, HYPER_APP_STORAGE_QUOTA } from './HyperAppCode';
import { hyperAppSandboxDocument, HYPER_APP_SANDBOX } from './HyperAppSandbox';
import { parseHyperApp } from './HyperAppProgram';

const channel = crypto.randomUUID();
const source = {} as MessageEventSource;
const request = { version: 1, channel, id: crypto.randomUUID(), method: 'storage.set', args: { key: 'captions', value: { first: 'Family' } } };
const event = { source, origin: 'null', data: request };
it('accepts only validated messages from this opaque frame and channel', () => {
  expect(hyperAppBridgeMessage(event, source, channel)).toEqual(request);
  for (const change of [{ origin: 'file://' }, { source: {} as MessageEventSource }, { data: { ...request, channel: crypto.randomUUID() } },
    { data: { ...request, version: 2 } }, { data: { ...request, method: 'shell.exec' } }, { data: { ...request, args: { ...request.args, projectId: 'foreign' } } },
    { data: { ...request, args: { key: '__proto__', value: {} } } }]) {
    expect(hyperAppBridgeMessage({ ...event, ...change }, source, channel)).toBeUndefined();
  }
});
it('preserves other app data and enforces the per-app JSON quota', () => {
  const parsed = hyperAppBridgeMessage(event, source, channel)!;
  expect(hyperAppStorageMutation({ legacy: 42 }, parsed)).toEqual({ captions: { first: 'Family' } });
  const large = { ...request, args: { key: 'big', value: 'x'.repeat(HYPER_APP_STORAGE_QUOTA) } };
  expect(() => hyperAppStorageMutation({}, large as typeof parsed)).toThrow('quota');
});
it('builds the same offline nonce-restricted opaque sandbox document and preserves legacy programs', () => {
  const app = hyperParseAppCode(JSON.stringify({ format: 'hyper-app-code', version: 1, name: 'Budget', subtitle: '', files: {
    'index.html': '<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head><body><main>Budget</main><script src="app.js"></script></body></html>',
    'styles.css': 'main {color:var(--foreground)}', 'app.js': 'document.title = "Budget";',
  } }));
  const html = hyperAppSandboxDocument(app, { channel, hostOrigin: 'file://', locale: 'he', theme: 'dark' });
  expect(HYPER_APP_SANDBOX).toBe('allow-scripts');
  expect(html).toContain("connect-src 'none'"); expect(html).toContain("default-src 'none'");
  expect(html).toContain("form-action 'none'"); expect(html).toContain("frame-src 'none'");
  expect(html).not.toContain('src="app.js"'); expect(html).toContain('document.title = "Budget"');
  expect(html).toContain('Content-Security-Policy'); expect(html).toContain('hyper-container');
  expect(parseHyperApp(JSON.stringify(app)).widgets).toEqual([]);
  expect(parseHyperApp('root = HyperApp("Legacy","clock","mint","",[timer])\ntimer = HyperTimer("Focus",25)').widgets[0].name).toBe('HyperTimer');
});
