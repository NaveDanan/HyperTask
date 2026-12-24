import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HyperAppCallReply, HyperAppCapabilityEvent, HyperAppPanel } from '@shared/HyperAppCapabilities/HyperAppCapability';
import { hyperAppInternet } from '@shared/HyperAppCapabilities/HyperAppInternetContract';
import { createHyperAppHost, type HyperAppSender } from './HyperAppHost';
import {
  HyperNetRecords, hyperAppInternetModule, hyperNetAddressClass, hyperNetCanonical, hyperNetCard, hyperNetSend, hyperNetTarget,
  type HyperNetSendOptions, type HyperNetTarget,
} from './HyperAppInternet';
import type { HyperAppServices } from './HyperAppMain';

// Every request in this file goes to a server on this computer; names resolve through the stand-in lookup below.
interface Seen { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }
let seen: Seen[] = [];
let server: http.Server, port: number, dir: string;
const big = Buffer.alloc(3 * 1024 * 1024, 97);
function route(request: http.IncomingMessage, response: http.ServerResponse, body: string) {
  seen.push({ method: request.method ?? '', url: request.url ?? '', headers: request.headers, body });
  switch (request.url) {
    case '/redirect': response.writeHead(302, { location: '/secret', 'content-type': 'text/plain' }); return response.end('moved');
    case '/big': response.writeHead(200, { 'content-type': 'text/plain' }); return response.end(big);
    case '/big-declared': response.writeHead(200, { 'content-type': 'text/plain', 'content-length': String(big.length) }); return response.end(big);
    case '/bomb': response.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' }); return response.end(zlib.gzipSync(big));
    case '/gzip': response.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' }); return response.end(zlib.gzipSync('{"zipped":true}'));
    case '/hebrew': response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }); return response.end('שלום');
    case '/slow': return; // never answers
    default:
      response.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'sid=1; Path=/' });
      return response.end(JSON.stringify({ path: request.url, method: request.method }));
  }
}
beforeAll(async () => {
  server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => route(request, response, Buffer.concat(chunks).toString('utf8')));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
beforeEach(async () => { seen = []; dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'hyper-app-net-')); });
afterEach(() => fsp.rm(dir, { recursive: true, force: true }));

/**
 * Test names: everything under `.test` is this computer, `mixed.test` also names a public address, `flaky.test` and
 * one vendor domain fail for now, `slow.test` answers late. Nothing else resolves.
 */
const lookup: NonNullable<HyperNetSendOptions['lookup']> = (host, _options, done) => {
  if (host === 'flaky.test' || host === 'hypertask.cloud') return done(Object.assign(new Error('try again'), { code: 'EAI_AGAIN' }), []);
  if (host === 'slow.test') return void setTimeout(() => done(null, [{ address: '127.0.0.1', family: 4 }]), 300);
  if (host === 'mixed.test') return done(null, [{ address: '127.0.0.1', family: 4 }, { address: '8.8.8.8', family: 4 }]);
  if (host === 'mapped.test') return done(null, [{ address: '::ffff:127.0.0.1', family: 6 }]);
  if (host.endsWith('.test')) return done(null, [{ address: '127.0.0.1', family: 4 }]);
  done(Object.assign(new Error('not found'), { code: 'ENOTFOUND' }), []);
};
/** Treats this computer as the organisation's network (or the public internet), so the local server can stand in for one. */
const as = (network: 'internal' | 'public') => (address: string) => hyperNetCanonical(address) === '127.0.0.1' ? network : hyperNetAddressClass(address);
const target = (url: string) => hyperNetTarget(url, []);
function send(url: string, extra: Partial<HyperNetSendOptions> = {}, args: Parameters<typeof hyperNetSend>[1] = { method: 'GET' }, place?: HyperNetTarget) {
  return hyperNetSend(place ?? target(url), args, { signal: new AbortController().signal, reserved: new Set(), settle: async network => network, classify: as('internal'), lookup, ...extra });
}

describe('addresses', () => {
  it('never reaches this computer, link-local, multicast or the translation prefixes', () => {
    for (const address of ['127.0.0.1', '127.8.9.1', '0.0.0.0', '169.254.169.254', '224.0.0.1', '255.255.255.255', '::1', '::', '[::1]', '::ffff:127.0.0.1', '::ffff:7f00:1',
      'fe80::1', 'fe80::1%1', 'fec0::1', 'ff02::1', '64:ff9b::7f00:1', '2002:7f00:1::1', 'fd00:ec2::254', '::127.0.0.1', 'localhost', 'not an address', '']) {
      expect(hyperNetAddressClass(address), address).toBe('never');
    }
  });
  it('places the private ranges on the organisation network and the rest on the public internet', () => {
    for (const address of ['10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '198.18.0.1', 'fd12::1', '::ffff:10.0.0.1']) expect(hyperNetAddressClass(address), address).toBe('internal');
    for (const address of ['8.8.8.8', '172.32.0.1', '1.1.1.1', '2606:4700:4700::1111']) expect(hyperNetAddressClass(address), address).toBe('public');
  });
});

describe('before anything is sent', () => {
  it('refuses other schemes, credentials, this computer, vendor and reserved hosts, and plain http on the public internet', () => {
    const reserved = ['Model.Example.org', 'cloud.example.net.'];
    for (const url of ['file:///C:/Windows/win.ini', 'ftp://example.org/', 'data:text/plain,hi', 'ws://example.org/', 'https://user:pass@example.org/',
      'http://localhost:1/', 'https://api.localhost/', 'https://hypertask.com/', 'https://api.hypertask.io./', 'https://model.example.org/x', 'https://CLOUD.example.net/',
      'http://8.8.8.8/', 'http://127.0.0.1:1/', 'https://[::1]/', 'http://2130706433/', 'http://0x7f.1/', 'http://[::ffff:127.0.0.1]/', 'http://169.254.169.254/latest', 'http://0.0.0.0/', 'https://example.org:0/']) {
      expect(() => hyperNetTarget(url, reserved), url).toThrow(expect.objectContaining({ code: 'blocked' }));
    }
    expect(() => hyperNetTarget('not a url', reserved)).toThrow(expect.objectContaining({ code: 'badRequest' }));
  });
  it('places an address at once and leaves a name to its first connection', () => {
    expect(target('http://10.1.2.3:8080/a#frag')).toMatchObject({ origin: 'http://10.1.2.3:8080', network: 'internal', literal: '10.1.2.3' });
    expect(target('https://8.8.8.8/')).toMatchObject({ network: 'public' });
    const named = target('https://Api.Example.org/v1?q=1');
    expect(named).toMatchObject({ origin: 'https://api.example.org', host: 'api.example.org' });
    expect(named.network).toBeUndefined();
    expect(target('https://a.example.org/#x').url.href).toBe('https://a.example.org/');
    // A name over http is allowed to ask; the connection must then find it on the organisation network.
    expect(target('http://wiki.corp/').network).toBeUndefined();
  });
  it('shows the origin, where it is, and always the warning', () => {
    const card = hyperNetCard(target('http://wiki.corp/page'));
    expect(card.rows).toEqual([{ label: { key: 'hyperApps.cap.internet.address' }, value: 'http://wiki.corp' }]);
    expect(card.body).toEqual([{ key: 'hyperApps.cap.internet.unplaced' }, { key: 'hyperApps.cap.internet.plain' }]);
    expect(card.warning).toEqual({ key: 'hyperApps.cap.internet.warning' });
    expect(hyperNetCard(target('https://8.8.8.8/')).body).toEqual([{ key: 'hyperApps.cap.internet.public' }]);
    expect(hyperNetCard(target('http://10.0.0.1/')).body).toEqual([{ key: 'hyperApps.cap.internet.internal' }, { key: 'hyperApps.cap.internet.plain' }]);
  });
});

describe('the request', () => {
  it('answers status, type and text, passes only allowed headers and keeps no cookies', async () => {
    const headers = { Authorization: 'Bearer t', 'X-Api-Key': 'k', Cookie: 'sid=9', 'X-Custom': '1', Host: 'other.example', Accept: 'application/json' };
    expect(await send(`http://api.test:${port}/one`, {}, { method: 'GET', headers })).toEqual({ ok: true, status: 200, type: 'application/json', text: '{"path":"/one","method":"GET"}' });
    await send(`http://api.test:${port}/two`);
    expect(seen.map(item => item.url)).toEqual(['/one', '/two']);
    expect(seen[0]!.headers).toMatchObject({ authorization: 'Bearer t', 'x-api-key': 'k', accept: 'application/json', host: `api.test:${port}` });
    for (const item of seen) { expect(item.headers.cookie).toBeUndefined(); expect(item.headers['x-custom']).toBeUndefined(); }
  });
  it('sends a POST body', async () => {
    await send(`http://api.test:${port}/post`, {}, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":"ש"}' });
    expect(seen[0]).toMatchObject({ method: 'POST', body: '{"a":"ש"}', headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength('{"a":"ש"}')) } });
  });
  it('does not follow a redirect', async () => {
    expect(await send(`http://api.test:${port}/redirect`)).toEqual({ ok: false, status: 302, type: 'text/plain', text: 'moved' });
    expect(seen.map(item => item.url)).toEqual(['/redirect']);
  });
  it('decodes compressed and non-ASCII answers', async () => {
    expect((await send(`http://api.test:${port}/gzip`)).text).toBe('{"zipped":true}');
    expect((await send(`http://api.test:${port}/hebrew`)).text).toBe('שלום');
  });
  it('cuts off an answer over 2 MB, also when it is compressed small', async () => {
    for (const where of ['/big', '/big-declared', '/bomb']) await expect(send(`http://api.test:${port}${where}`), where).rejects.toMatchObject({ code: 'tooLarge' });
  });
  it('refuses this computer by address and by name, and sends nothing', async () => {
    const real = { classify: hyperNetAddressClass };
    await expect(send('', real, undefined, { ...target('http://10.0.0.1/'), url: new URL(`http://127.0.0.1:${port}/`), literal: '127.0.0.1' })).rejects.toMatchObject({ code: 'blocked' });
    await expect(send(`http://api.test:${port}/`, real)).rejects.toMatchObject({ code: 'blocked' });
    await expect(send(`http://mapped.test:${port}/`, real)).rejects.toMatchObject({ code: 'blocked' });
    expect(seen).toEqual([]);
  });
  it('refuses a name that leads to a reserved host, a name on two networks, and plain http on the public internet', async () => {
    await expect(send(`http://alias.test:${port}/`, { reserved: new Set(['127.0.0.1']) })).rejects.toMatchObject({ code: 'blocked' });
    await expect(send(`http://mixed.test:${port}/`)).rejects.toMatchObject({ code: 'blocked' });
    await expect(send(`http://api.test:${port}/`, { classify: as('public') })).rejects.toMatchObject({ code: 'blocked' });
    expect(seen).toEqual([]);
  });
  it('refuses an origin that moved to the other network since it was first reached', async () => {
    await expect(send(`http://api.test:${port}/`, { settle: async () => 'public' })).rejects.toMatchObject({ code: 'blocked' });
    expect(seen).toEqual([]);
  });
  it('says unreachable for a name that does not resolve or a closed port', async () => {
    await expect(send('http://nowhere.invalid/')).rejects.toMatchObject({ code: 'unreachable' });
    const closed = http.createServer();
    await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve));
    const free = (closed.address() as AddressInfo).port;
    await new Promise(resolve => closed.close(resolve));
    await expect(send(`http://api.test:${free}/`)).rejects.toMatchObject({ code: 'unreachable' });
  });
  it('stops when the call is cancelled', async () => {
    const controller = new AbortController();
    const pending = send(`http://api.test:${port}/slow`, { signal: controller.signal });
    await vi.waitFor(() => expect(seen.map(item => item.url)).toContain('/slow'));
    controller.abort(new Error('stop'));
    await expect(pending).rejects.toThrow('stop');
  });
});

const certificate = (() => {
  const where = path.join(os.tmpdir(), 'hyper-app-net-cert-' + randomUUID());
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=secure.test', '-addext', 'subjectAltName=DNS:secure.test',
    '-keyout', where + '.key', '-out', where + '.crt'], { stdio: 'ignore' });
  if (made.status !== 0 || !existsSync(where + '.crt')) return undefined;
  const value = { key: readFileSync(where + '.key', 'utf8'), cert: readFileSync(where + '.crt', 'utf8') };
  void fsp.rm(where + '.key', { force: true }); void fsp.rm(where + '.crt', { force: true });
  return value;
})();
describe.runIf(certificate)('https', () => {
  it('trusts the authorities it is given and refuses a certificate it cannot trust', async () => {
    const secure = https.createServer(certificate!, (_request, response) => { response.writeHead(200, { 'content-type': 'text/plain' }); response.end('secure'); });
    await new Promise<void>(resolve => secure.listen(0, '127.0.0.1', resolve));
    const at = `https://secure.test:${(secure.address() as AddressInfo).port}/`;
    try {
      expect(await send(at, { ca: [certificate!.cert] })).toMatchObject({ ok: true, text: 'secure' });
      await expect(send(at)).rejects.toMatchObject({ code: 'unreachable' });
    } finally { secure.closeAllConnections(); await new Promise(resolve => secure.close(resolve)); }
  });
});

describe('records', () => {
  it('keeps the first network of an origin and forgets it on removal', async () => {
    const records = new HyperNetRecords();
    expect(await Promise.all([records.claim(dir, 'https://a.example', 'internal'), records.claim(dir, 'https://a.example', 'public')])).toEqual(['internal', 'internal']);
    expect(await records.read(dir)).toEqual({ 'https://a.example': 'internal' });
    await records.remove(dir, 'https://a.example');
    expect(await records.claim(dir, 'https://a.example', 'public')).toBe('public');
  });
  it('refuses rather than overwrites a file it cannot read', async () => {
    await fsp.writeFile(path.join(dir, 'internet.json'), 'not json');
    await expect(new HyperNetRecords().claim(dir, 'https://a.example', 'public')).rejects.toBeDefined();
    expect(await fsp.readFile(path.join(dir, 'internet.json'), 'utf8')).toBe('not json');
  });
});

describe('net.fetch through the host', () => {
  const asks: Extract<HyperAppCapabilityEvent, { type: 'ask' }>[] = [];
  const sender: HyperAppSender = { id: 1, isDestroyed: () => false, send: (_channel, event) => { if ((event as HyperAppCapabilityEvent).type === 'ask') asks.push(event as never); } };
  function setup(reservedHosts: string[] = []) {
    asks.length = 0;
    const looked: string[] = [];
    const watched: typeof lookup = (host, options, done) => { looked.push(host); lookup(host, options, done); };
    const host = createHyperAppHost({
      modules: [hyperAppInternetModule({ classify: as('internal'), lookup: watched })],
      services: { supportDirectory: dir, reservedHosts: async () => reservedHosts } as unknown as HyperAppServices,
      trusted: { isTrustedSender: () => true }, identity: async () => ({ authType: 1, userId: '1', workspaceId: 'w' }), log: () => {},
    });
    const op = (raw: object) => host.handle({ sender }, raw) as Promise<{ ok: boolean; value: unknown }>;
    const appId = randomUUID();
    let session: string | undefined;
    const call = async (url: string, extra: object = {}) => {
      session ??= ((await op({ op: 'open', appId, name: 'Test', workspaceId: 'w', locale: 'en-US' })).value as { session: string }).session;
      return op({ op: 'call', session, id: randomUUID(), mode: 'saved', method: 'net.fetch', args: { url, method: 'GET' }, blobs: [], gestureAgeMs: 10, ...extra }) as unknown as Promise<HyperAppCallReply>;
    };
    const answer = async (value: 'allow' | 'deny') => {
      await vi.waitFor(() => expect(asks.length).toBeGreaterThan(0));
      const ask = asks.shift()!;
      await op({ op: 'answer', session: ask.session, ask: ask.ask, answer: value });
      return ask;
    };
    return { op, call, answer, appId, looked };
  }

  it('asks once per origin after a click, looks nothing up before the answer, then remembers it', async () => {
    const { call, answer, looked, op, appId } = setup();
    const url = `http://api.test:${port}/data`;
    expect(await call(url, { gestureAgeMs: undefined })).toEqual({ ok: false, error: 'needsClick' });
    const first = call(url);
    const ask = await answer('allow');
    expect(ask.card.rows).toEqual([{ label: { key: 'hyperApps.cap.internet.address' }, value: `http://api.test:${port}` }]);
    expect(ask.card.warning).toEqual({ key: 'hyperApps.cap.internet.warning' });
    expect(await first).toMatchObject({ ok: true, value: { ok: true, status: 200, text: '{"path":"/data","method":"GET"}' } });
    expect(looked.filter(name => name === 'api.test')).toHaveLength(1);
    // Stored: no card and no click needed now; another port is another origin.
    expect(await call(url, { gestureAgeMs: undefined })).toMatchObject({ ok: true });
    const other = call(`http://api.test:${port + 1}/`);
    await answer('deny');
    expect(await other).toEqual({ ok: false, error: 'denied' });
    const panel = (await op({ op: 'panel', appId, workspaceId: 'w' })).value as HyperAppPanel;
    expect(panel.grants.map(grant => [grant.grant, grant.state])).toEqual([[`net:http://api.test:${port}`, 'allow'], [`net:http://api.test:${port + 1}`, 'deny']]);
    expect(panel.sections).toEqual([{ capability: 'internet', rows: [{ id: `http://api.test:${port}`, label: { key: 'hyperApps.cap.internet.placedInternal', values: { origin: `http://api.test:${port}` } } }] }]);
  });

  it('sends nothing when the person says no, and nothing before they answer', async () => {
    const { call, answer, looked } = setup();
    const pending = call(`http://secret-data.test:${port}/`);
    await vi.waitFor(() => expect(asks.length).toBe(1));
    expect(looked).not.toContain('secret-data.test');
    await answer('deny');
    expect(await pending).toEqual({ ok: false, error: 'denied' });
    expect(looked).not.toContain('secret-data.test');
    expect(seen).toEqual([]);
  });

  it('is refused while the app is built or edited, and for blocked hosts without asking', async () => {
    const { call } = setup(['model.test']);
    expect(await call(`http://api.test:${port}/`, { mode: 'draft' })).toEqual({ ok: false, error: 'notInPreview' });
    expect(await call(`http://api.test:${port}/`, { mode: 'preview' })).toEqual({ ok: false, error: 'notInPreview' });
    for (const url of [`http://model.test:${port}/`, 'https://www.hypertask.cloud/', 'http://127.0.0.1/', 'file:///etc/hosts']) expect(await call(url), url).toEqual({ ok: false, error: 'blocked' });
    expect(asks).toEqual([]);
    expect(seen).toEqual([]);
  });

  it('refuses every request while a reserved host cannot be looked up, and follows a changed reserved host at once', async () => {
    const reserved: string[] = ['flaky.test'];
    const { call, answer } = setup(reserved);
    const first = call(`http://alias.test:${port}/`);
    await answer('allow');
    expect(await first).toEqual({ ok: false, error: 'unreachable' });
    reserved.length = 0;
    expect(await call(`http://alias.test:${port}/`)).toMatchObject({ ok: true });
    reserved.push('model.test');
    expect(await call(`http://alias.test:${port}/`)).toEqual({ ok: false, error: 'blocked' });
    expect(seen).toHaveLength(1);
  });

  it('does not record a network for a request whose access was removed while it was looking up the name', async () => {
    const { call, answer, op, appId, looked } = setup();
    const pending = call(`http://slow.test:${port}/`);
    await answer('allow');
    await vi.waitFor(() => expect(looked).toContain('slow.test'));
    await op({ op: 'revoke', appId, workspaceId: 'w', grant: `net:http://slow.test:${port}` });
    expect(await pending).toEqual({ ok: false, error: 'denied' });
    await new Promise(resolve => setTimeout(resolve, 400));
    const files = (await fsp.readdir(dir, { recursive: true })).filter(name => String(name).endsWith('internet.json'));
    for (const file of files) expect(await fsp.readFile(path.join(dir, String(file)), 'utf8')).not.toContain('slow.test');
    expect(seen).toEqual([]);
  });

  it('refuses a name that leads to a reserved host once allowed', async () => {
    const { call, answer } = setup(['model.test']);
    const pending = call(`http://alias.test:${port}/`);
    await answer('allow');
    expect(await pending).toEqual({ ok: false, error: 'blocked' });
    expect(seen).toEqual([]);
  });

  it('stops working when access is removed, and asks again after that', async () => {
    const { call, answer, op, appId } = setup();
    const url = `http://api.test:${port}/`;
    const first = call(url);
    await answer('allow');
    expect(await first).toMatchObject({ ok: true });
    expect(existsSync(path.join(dir, 'hyper_apps'))).toBe(true);
    await op({ op: 'revoke', appId, workspaceId: 'w', grant: `net:http://api.test:${port}` });
    const panel = (await op({ op: 'panel', appId, workspaceId: 'w' })).value as HyperAppPanel;
    expect(panel.grants).toEqual([]);
    expect(panel.sections).toEqual([]);
    const again = call(url);
    await answer('deny');
    expect(await again).toEqual({ ok: false, error: 'denied' });
  });

  it('ends a running request when access is removed', async () => {
    const { call, answer, op, appId } = setup();
    const allow = call(`http://api.test:${port}/`);
    await answer('allow');
    await allow;
    const slow = call(`http://api.test:${port}/slow`);
    await vi.waitFor(() => expect(seen.map(item => item.url)).toContain('/slow'));
    await op({ op: 'revoke', appId, workspaceId: 'w', grant: `net:http://api.test:${port}` });
    expect(await slow).toEqual({ ok: false, error: 'denied' });
  });

  it('allows 60 requests per 10 minutes per app', async () => {
    const { call, answer } = setup();
    const url = `http://api.test:${port}/`;
    const first = call(url);
    await answer('allow');
    expect(await first).toMatchObject({ ok: true });
    for (let index = 1; index < 60; index++) expect(await call(url)).toMatchObject({ ok: true });
    expect(await call(url)).toEqual({ ok: false, error: 'budget' });
    expect(seen).toHaveLength(60);
  });

  it('checks the arguments: method, body size and headers', async () => {
    const { op } = setup();
    const parse = (args: object) => hyperAppInternet.methods['net.fetch'].args.safeParse(args).success;
    expect(parse({ url: 'https://a.example', method: 'GET' })).toBe(true);
    expect(parse({ url: 'https://a.example', method: 'PUT' })).toBe(false);
    expect(parse({ url: 'https://a.example', method: 'GET', body: 'x' })).toBe(false);
    expect(parse({ url: 'https://a.example', method: 'POST', body: 'x'.repeat(256 * 1024) })).toBe(true);
    expect(parse({ url: 'https://a.example', method: 'POST', body: 'ש'.repeat(128 * 1024 + 1) })).toBe(false);
    expect(parse({ url: 'https://a.example', method: 'GET', headers: { a: 'x\r\nb: y' } })).toBe(false);
    expect(parse({ url: 'https://a.example', method: 'GET', headers: Object.fromEntries(Array.from({ length: 33 }, (_, index) => ['h' + index, 'v'])) })).toBe(false);
    void op;
  });
});
