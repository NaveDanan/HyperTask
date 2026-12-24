import { parse } from 'parse5';
import { describe, expect, it } from 'vitest';
import { hyperAppBridgeMessage, hyperAppStorageMutation, hyperParseAppCode, HYPER_APP_STORAGE_QUOTA } from './HyperAppCode';
import { hyperAppCsp, hyperAppNonce, hyperAppSandboxDocument, hyperAppSandboxHeaders, HYPER_APP_SANDBOX } from './HyperAppSandbox';
import { parseHyperApp } from './HyperAppProgram';
import { hyperAppKitProbe } from './HyperAppKitProbe';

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
  // Chromium does not know navigate-to and logs an error per frame; main stops frame navigation (HyperAppSandboxHost).
  expect(html).not.toContain('navigate-to');
  expect(html).not.toContain('src="app.js"'); expect(html).toContain('document.title = "Budget"');
  expect(html).toContain('Content-Security-Policy'); expect(html).toContain('hyper-container');
  expect(parseHyperApp(JSON.stringify(app)).widgets).toEqual([]);
  expect(parseHyperApp('root = HyperApp("Legacy","clock","mint","",[timer])\ntimer = HyperTimer("Focus",25)').widgets[0].name).toBe('HyperTimer');
});

describe('host setup insertion into the parsed head', () => {
  type Node = { nodeName: string; tagName?: string; attrs?: { name: string; value: string }[]; childNodes?: Node[] };
  const order = (node: Node, out: Node[] = []) => { out.push(node); for (const child of node.childNodes ?? []) order(child, out); return out; };
  const attr = (node: Node, name: string) => node.attrs?.find(a => a.name === name)?.value;
  const documentFor = (index: string, version: 1 | 2 = 1, probe = false) => {
    const files: Record<string, string> = { 'index.html': index, 'app.js': 'document.title = "Budget";' };
    if (version === 2) files['app.json'] = JSON.stringify({ kit: 2, storage: { version: 1, keys: { rows: { kind: 'collection', fields: { title: { type: 'text', label: 'Title' } } } } } });
    const app = hyperParseAppCode(JSON.stringify({ format: 'hyper-app-code', version, name: 'Budget', subtitle: '', files }));
    return hyperAppSandboxDocument(app, { channel, hostOrigin: 'file://', locale: 'he', theme: 'dark', probe });
  };
  /** The CSP meta must be the first element of head and precede every script and every model element. */
  function expectHostFirst(html: string, probe = false) {
    const nodes = order(parse(html) as unknown as Node);
    const csp = nodes.filter(node => node.tagName === 'meta' && attr(node, 'http-equiv'));
    expect(csp).toHaveLength(1);
    expect(attr(csp[0], 'content')).toBe(hyperAppCsp(hyperAppNonce(channel)));
    const head = nodes.find(node => node.tagName === 'head')!;
    const elements = head.childNodes!.filter(node => node.tagName);
    expect(elements.slice(0, 3).map(node => node.tagName)).toEqual(['meta', 'meta', 'style']);
    expect(elements[0]).toBe(csp[0]);
    const firstScript = nodes.findIndex(node => node.tagName === 'script');
    expect(firstScript).toBeGreaterThan(nodes.indexOf(csp[0]));
    const bridge = nodes[firstScript];
    expect(attr(bridge, 'nonce')).toBe(hyperAppNonce(channel));
    expect((bridge.childNodes?.[0] as unknown as { value: string }).value).toContain('hyperAppClient');
    const text = (node: Node) => (node.childNodes?.[0] as unknown as { value: string }).value;
    if (probe) expect(text(nodes.filter(node => node.tagName === 'script')[1])).toContain(hyperAppKitProbe.toString());
    // Every script runs with the host nonce; the model's own script follows the bridge.
    const scripts = nodes.filter(node => node.tagName === 'script');
    expect(scripts).toHaveLength(probe ? 3 : 2);
    for (const script of scripts) expect(attr(script, 'nonce')).toBe(hyperAppNonce(channel));
  }

  it.each([
    ['head with attributes', '<!doctype html><html lang="en"><head lang="en"><title>B</title></head><body><main>B</main><script src="app.js"></script></body></html>'],
    ['head with a data attribute', '<html><head data-x="1"><script src="app.js"></script></head><body>B</body></html>'],
    ['a commented head before the real one', '<!-- <head> --><html><head><script src="app.js"></script></head><body>B</body></html>'],
    ['a commented head and no real head', '<!-- <head> --><main>B</main><script src="app.js"></script>'],
    ['a commented head inside head', '<html><head data-y><!-- <head> --><script src="app.js"></script></head><body>B</body></html>'],
    ['an uppercase head', '<HTML><HEAD><SCRIPT src="app.js"></SCRIPT></HEAD><BODY>B</BODY></HTML>'],
    ['no head at all', '<main>Budget</main><script src="app.js"></script>'],
    ['a script before html', '<script src="app.js"></script><html><head></head><body>B</body></html>'],
    ['head text in a script string', '<html><head><script>var s = "<head>";</script></head><body>B</body></html>'],
  ])('puts the CSP and bridge first with %s', (_name, index) => {
    for (const version of [1, 2] as const) for (const probe of [false, true]) expectHostFirst(documentFor(index, version, probe), probe);
  });

  it('keeps every host node out of the model body', () => {
    const html = documentFor('<html><head lang="en"></head><body><p>hi</p></body></html>');
    expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.indexOf('<p>hi</p>'));
    expect(html.match(/Content-Security-Policy/g)).toHaveLength(1);
    expect(html).toContain('<head lang="en"><meta http-equiv="Content-Security-Policy"');
  });

  it('builds headers that repeat the CSP and block WebRTC', () => {
    expect(hyperAppSandboxHeaders('abc')).toEqual({ 'content-security-policy': hyperAppCsp('abc'), 'connection-allowlist': '()' });
    expect(hyperAppNonce('1a2b-3c-4d')).toBe('1a2b3c4d');
  });
});
