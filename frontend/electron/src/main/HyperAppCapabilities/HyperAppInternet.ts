import dns from 'node:dns';
import fsp from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import path from 'node:path';
import type { Readable } from 'node:stream';
import tls from 'node:tls';
import zlib from 'node:zlib';
import { z } from 'zod';
import { HyperAppError, type HyperAppCard, type HyperAppText } from '@shared/HyperAppCapabilities/HyperAppCapability';
import {
  HYPER_APP_NET_ANSWER_BYTES, HYPER_APP_NET_BUDGET, HYPER_APP_NET_GESTURE_MS, HYPER_APP_NET_HEADERS, hyperAppInternet,
} from '@shared/HyperAppCapabilities/HyperAppInternetContract';
import { VENDOR_DOMAINS, isVendorHost } from '@shared/self-hosted-policy';
import { hyperAppWriteJson } from './HyperAppGrants';
import { hyperAppMain } from './HyperAppMain';

/** Where an address is: the public internet, or the organisation's own network. */
export type HyperNetwork = 'public' | 'internal';
export type HyperNetAddressClass = HyperNetwork | 'never';

const never = new BlockList(), internal = new BlockList();
// This computer, link-local (cloud metadata), multicast, broadcast and the reserved ranges an app has no use for.
for (const [ip, bits] of [['0.0.0.0', 8], ['127.0.0.0', 8], ['169.254.0.0', 16], ['224.0.0.0', 3]] as const) never.addSubnet(ip, bits, 'ipv4');
// IPv4-compatible and unspecified/loopback, link- and site-local, multicast, and the translation prefixes that can point anywhere.
for (const [ip, bits] of [['::', 96], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['2002::', 16]] as const) never.addSubnet(ip, bits, 'ipv6');
never.addAddress('fd00:ec2::254', 'ipv6');
for (const [ip, bits] of [['10.0.0.0', 8], ['100.64.0.0', 10], ['172.16.0.0', 12], ['192.168.0.0', 16], ['198.18.0.0', 15]] as const) internal.addSubnet(ip, bits, 'ipv4');
internal.addSubnet('fc00::', 7, 'ipv6');

/** One spelling per address: no brackets, lower case, IPv4-mapped IPv6 as IPv4, IPv6 compressed. */
export function hyperNetCanonical(address: string): string {
  const bare = address.replace(/^\[|\]$/g, '').toLowerCase();
  if (isIP(bare) !== 6 || bare.includes('%')) return bare;
  const compressed = new URL(`http://[${bare}]/`).hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(compressed);
  if (!mapped) return compressed;
  const high = parseInt(mapped[1]!, 16), low = parseInt(mapped[2]!, 16);
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}

/** Which network an address is on; `never` for anything an app may not reach at all (and for non-addresses). */
export function hyperNetAddressClass(address: string): HyperNetAddressClass {
  const canonical = hyperNetCanonical(address), family = isIP(canonical);
  if (!family || canonical.includes('%')) return 'never';
  const type = family === 6 ? 'ipv6' : 'ipv4';
  if (never.check(canonical, type)) return 'never';
  return internal.check(canonical, type) ? 'internal' : 'public';
}

/** A request target that passed the checks made before anything is sent. */
export interface HyperNetTarget {
  url: URL;
  origin: string;
  /** Host name without brackets or a final dot, in lower case. */
  host: string;
  /** The address when the URL names one directly. */
  literal?: string;
  /** Known before connecting only for an address; a name is placed when it first connects. */
  network?: HyperNetwork;
}

const blocked = () => new HyperAppError('blocked');
const bareHost = (host: string) => host.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();

/**
 * Checks a URL without any network traffic (not even a name lookup, which could carry app data before the person
 * agreed): http(s) only, no credentials, never a vendor or reserved host, never this computer, and plain http only
 * for an address on the organisation's network.
 */
export function hyperNetTarget(raw: string, reservedHosts: Iterable<string>): HyperNetTarget {
  let url: URL;
  try { url = new URL(raw); } catch { throw new HyperAppError('badRequest'); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw blocked();
  // An explicit port 0 would be shown as approved but connect to the default port.
  if (url.username || url.password || url.port === '0') throw blocked();
  const host = bareHost(url.hostname);
  if (!host || url.origin.length > 290) throw new HyperAppError('badRequest');
  if (host === 'localhost' || host.endsWith('.localhost') || isVendorHost(host)) throw blocked();
  for (const reserved of reservedHosts) if (bareHost(reserved) === host) throw blocked();
  url.hash = '';
  if (!isIP(host)) return { url, origin: url.origin, host };
  const literal = hyperNetCanonical(host), kind = hyperNetAddressClass(literal);
  if (kind === 'never' || (url.protocol === 'http:' && kind !== 'internal')) throw blocked();
  return { url, origin: url.origin, host, literal, network: kind };
}

/** The question shown before the first request to an origin. */
export function hyperNetCard(target: HyperNetTarget): HyperAppCard {
  const key = (name: string): HyperAppText => ({ key: 'hyperApps.cap.internet.' + name });
  const body = [key(target.network ?? 'unplaced')];
  if (target.url.protocol === 'http:') body.push(key('plain'));
  return { title: key('ask'), rows: [{ label: key('address'), value: target.origin }], body, warning: key('warning'), allow: key('allow') };
}

let certificates: string[] | undefined;
/** Node's bundled authorities plus the ones this computer trusts (an organisation's own included). */
const authorities = () => certificates ??= [...new Set([...tls.getCACertificates('default'), ...tls.getCACertificates('system')])];

type Lookup = (host: string, options: dns.LookupAllOptions, done: (error: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void) => void;
export interface HyperNetSendOptions {
  signal: AbortSignal;
  /** Addresses of hosts an app may never reach, in `hyperNetCanonical` form. */
  reserved: Set<string>;
  /** Returns the network recorded for this origin, recording `network` when there is none yet. */
  settle(network: HyperNetwork): Promise<HyperNetwork>;
  /** Tests only: a stand-in address classifier and name lookup. */
  classify?: (address: string) => HyperNetAddressClass;
  lookup?: Lookup;
  ca?: string[];
}
export interface HyperNetAnswer { ok: boolean; status: number; type: string; text: string }

function decode(bytes: Buffer, type: string) {
  const charset = /;\s*charset="?([\w.:-]+)"?/i.exec(type)?.[1];
  try { return new TextDecoder(charset ?? 'utf-8').decode(bytes); } catch { return new TextDecoder().decode(bytes); }
}

/**
 * Makes one request for an app. Every address the connection would use is checked as it connects (so a name cannot
 * be pointed elsewhere between the check and the connection): never this computer, link-local or multicast, never a
 * reserved host, all on one network, and that network the one recorded for the origin. Nothing follows redirects or
 * keeps cookies, only allowed headers pass, and the answer is cut off past its size limit.
 */
export function hyperNetSend(target: HyperNetTarget, args: { method: 'GET' | 'POST'; headers?: Record<string, string>; body?: string }, options: HyperNetSendOptions): Promise<HyperNetAnswer> {
  const classify = options.classify ?? hyperNetAddressClass;
  let refusal: HyperAppError | undefined;
  const check = async (addresses: string[]) => {
    const kinds = new Set<HyperNetAddressClass>();
    for (const address of addresses) {
      const canonical = hyperNetCanonical(address);
      kinds.add(options.reserved.has(canonical) ? 'never' : classify(canonical));
    }
    const [kind] = kinds;
    if (kinds.size !== 1 || !kind || kind === 'never' || (target.url.protocol === 'http:' && kind !== 'internal')) throw refusal = blocked();
    if (await options.settle(kind) !== kind) throw refusal = blocked();
    options.signal.throwIfAborted();
  };
  const headers: Record<string, string> = { 'user-agent': 'HyperTask', accept: '*/*', 'accept-encoding': 'gzip, deflate, br', connection: 'close' };
  for (const [name, value] of Object.entries(args.headers ?? {})) {
    const lower = name.toLowerCase();
    if ((HYPER_APP_NET_HEADERS as readonly string[]).includes(lower)) headers[lower] = value;
  }
  if (args.body !== undefined) {
    headers['content-type'] ??= 'text/plain;charset=UTF-8';
    headers['content-length'] = String(Buffer.byteLength(args.body));
  }
  const lookup = options.lookup ?? (dns.lookup as unknown as Lookup);
  return (async () => {
    // Node never calls `lookup` for an address in the URL, so an address is checked here.
    if (target.literal) await check([target.literal]);
    return new Promise<HyperNetAnswer>((resolve, reject) => {
      let settled = false, stream: Readable | undefined;
      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        request.destroy();
        // A decompressor would otherwise go on with input it already holds.
        stream?.destroy();
        reject(refusal ?? (options.signal.aborted ? options.signal.reason : error instanceof HyperAppError ? error : new HyperAppError('unreachable')));
      };
      const secure = target.url.protocol === 'https:';
      const request = (secure ? https : http).request(target.url, {
        method: args.method, headers, agent: false, signal: options.signal, maxHeaderSize: 32 * 1024,
        ...(secure ? { ca: options.ca ?? authorities() } : {}),
        lookup: ((host: string, lookupOptions: dns.LookupOptions, done: (error: Error | null, address: string | dns.LookupAddress[], family?: number) => void) => {
          lookup(host, { all: true, family: lookupOptions.family as 0 | 4 | 6 | undefined, hints: lookupOptions.hints }, (error, list) => {
            if (error || !list.length) return done(error ?? new Error('no address'), '', 4);
            check(list.map(entry => entry.address)).then(
              () => lookupOptions.all ? done(null, list) : done(null, list[0]!.address, list[0]!.family),
              problem => done(problem as Error, '', 4));
          });
        }) as never,
      }, answer => {
        const status = answer.statusCode ?? 0, type = String(answer.headers['content-type'] ?? '').slice(0, 200);
        if (Number(answer.headers['content-length']) > HYPER_APP_NET_ANSWER_BYTES) return fail(new HyperAppError('tooLarge'));
        const encoding = String(answer.headers['content-encoding'] ?? '').trim().toLowerCase();
        stream = answer;
        if (encoding === 'gzip' || encoding === 'x-gzip') stream = answer.pipe(zlib.createGunzip());
        else if (encoding === 'deflate') stream = answer.pipe(zlib.createInflate());
        else if (encoding === 'br') stream = answer.pipe(zlib.createBrotliDecompress());
        else if (encoding && encoding !== 'identity') return fail(new HyperAppError('failed'));
        const chunks: Buffer[] = [];
        let size = 0;
        // Counted after decompression, so a small compressed answer cannot grow past the limit.
        stream.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > HYPER_APP_NET_ANSWER_BYTES) fail(new HyperAppError('tooLarge'));
          else chunks.push(chunk);
        });
        stream.on('error', fail);
        answer.on('error', fail);
        stream.on('end', () => {
          if (settled) return;
          settled = true;
          resolve({ ok: status >= 200 && status < 300, status, type, text: decode(Buffer.concat(chunks), type) });
        });
      });
      request.on('error', fail);
      request.end(args.body);
    });
  })();
}

const recordFile = z.strictObject({ version: z.literal(1), origins: z.record(z.string().max(300), z.enum(['public', 'internal'])) });
/**
 * `<app.dir>/internet.json`: the network each allowed origin was first reached on. A later request that finds the
 * origin on the other network is refused. A file that cannot be read refuses every request and is never overwritten.
 */
export class HyperNetRecords {
  private readonly queues = new Map<string, Promise<unknown>>();

  async read(dir: string): Promise<Record<string, HyperNetwork>> {
    let raw: string;
    try { raw = await fsp.readFile(path.join(dir, 'internet.json'), 'utf8'); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return Object.create(null);
      throw error;
    }
    return Object.assign(Object.create(null), recordFile.parse(JSON.parse(raw)).origins);
  }

  private queue<T>(dir: string, work: () => Promise<T>): Promise<T> {
    const next = (this.queues.get(dir) ?? Promise.resolve()).then(work, work);
    const settled = next.catch(() => {});
    this.queues.set(dir, settled);
    void settled.then(() => { if (this.queues.get(dir) === settled) this.queues.delete(dir); });
    return next;
  }

  /** The recorded network of `origin`; records `network` when there is none, unless `signal` ended (access removed). */
  claim(dir: string, origin: string, network: HyperNetwork, signal?: AbortSignal): Promise<HyperNetwork> {
    return this.queue(dir, async () => {
      signal?.throwIfAborted();
      const origins = await this.read(dir);
      if (origins[origin]) return origins[origin]!;
      origins[origin] = network;
      await hyperAppWriteJson(path.join(dir, 'internet.json'), { version: 1, origins });
      return network;
    });
  }

  remove(dir: string, origin: string): Promise<void> {
    return this.queue(dir, async () => {
      const origins = await this.read(dir);
      if (!Object.hasOwn(origins, origin)) return;
      delete origins[origin];
      await hyperAppWriteJson(path.join(dir, 'internet.json'), { version: 1, origins });
    });
  }
}

/**
 * Resolves names to canonical addresses (an address stays itself) into `found`. A name that does not exist adds
 * nothing. With `complete`, any other failure or a slow answer refuses the request, so a reserved host whose
 * addresses are unknown cannot be reached through another name.
 */
async function addressesOf(hosts: string[], lookup: Lookup, found: Set<string>, complete: boolean): Promise<void> {
  await Promise.all(hosts.map(raw => new Promise<void>((resolve, reject) => {
    const host = bareHost(raw);
    if (!host) return resolve();
    if (isIP(host)) { found.add(hyperNetCanonical(host)); return resolve(); }
    const missing = () => complete ? reject(new HyperAppError('unreachable')) : resolve();
    const timer = setTimeout(missing, 5000);
    lookup(host, { all: true }, (error, list) => {
      clearTimeout(timer);
      if (error && error.code !== 'ENOTFOUND' && error.code !== 'ENODATA') return missing();
      for (const entry of error ? [] : list) found.add(hyperNetCanonical(entry.address));
      resolve();
    });
  })));
}

/** The internet capability in main; tests pass a stand-in address classifier and name lookup. */
export const hyperAppInternetModule = (seams: Pick<HyperNetSendOptions, 'classify' | 'lookup' | 'ca'> = {}) => hyperAppMain(hyperAppInternet, services => {
  const lookup = seams.lookup ?? (dns.lookup as unknown as Lookup);
  const records = new HyperNetRecords();
  const recent = new Map<string, number[]>();
  const reservedHosts = async () => (await services.reservedHosts().catch(() => [] as string[])).filter(host => typeof host === 'string');
  /**
   * Addresses of the reserved hosts (all must be known) and the vendor domains (which an isolated network may not
   * resolve at all), looked up for every request so a changed model endpoint or HyperCloud applies at once.
   */
  const reservedAddresses = async () => {
    const found = new Set<string>();
    await Promise.all([addressesOf(await reservedHosts(), lookup, found, true), addressesOf(VENDOR_DOMAINS, lookup, found, false)]);
    return found;
  };
  /** Counts a request against the app's budget; refuses past it. */
  const spend = (key: string) => {
    const now = Date.now(), times = (recent.get(key) ?? []).filter(at => now - at < HYPER_APP_NET_BUDGET.windowMs);
    if (times.length >= HYPER_APP_NET_BUDGET.calls) { recent.set(key, times); throw new HyperAppError('budget'); }
    times.push(now);
    recent.set(key, times);
  };
  return {
    handlers: {
      'net.fetch': {
        // Decides only from the URL: no lookup before the person agreed, so a name cannot carry data out unasked.
        async permission(args) {
          const target = hyperNetTarget(args.url, await reservedHosts());
          return {
            ask: 'once', grant: 'net:' + target.origin, label: { key: 'hyperApps.cap.internet.grant', values: { origin: target.origin } },
            card: hyperNetCard(target), gesture: { ms: HYPER_APP_NET_GESTURE_MS, on: 'prompt' }, prepared: target,
          };
        },
        draft: 'refuse',
        preview: 'refuse',
        async run(args, call, target: HyperNetTarget) {
          spend(call.key);
          const addresses = await reservedAddresses();
          call.signal.throwIfAborted();
          return hyperNetSend(target, args, {
            ...seams, signal: call.signal, reserved: addresses,
            settle: network => records.claim(call.dir, target.origin, network, call.signal).catch(error => {
              if (error instanceof HyperAppError || call.signal.aborted) throw error;
              console.error('[hyper-apps] internet records unreadable', error);
              throw new HyperAppError('failed');
            }),
          });
        },
      },
    },
    // Removing access forgets where the origin was, so allowing it again places it afresh.
    revoked: async (app, grant) => { if (grant.startsWith('net:')) await records.remove(app.dir, grant.slice(4)); },
    panel: async app => Object.entries(await records.read(app.dir).catch(() => ({} as Record<string, HyperNetwork>)))
      .map(([origin, network]) => ({ id: origin, label: { key: network === 'internal' ? 'hyperApps.cap.internet.placedInternal' : 'hyperApps.cap.internet.placedPublic', values: { origin } } })),
  };
});
/** The internet capability in main: `net.fetch`, asked once per exact origin and made by main for the app. */
export const hyperAppInternetMain = hyperAppInternetModule();
