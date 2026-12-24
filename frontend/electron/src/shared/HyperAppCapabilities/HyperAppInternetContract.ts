import { z } from 'zod';
import { hyperAppContract } from './HyperAppCapability';

/** Largest request body, in UTF-8 bytes. */
export const HYPER_APP_NET_BODY_BYTES = 256 * 1024;
/** Largest answer, in bytes after decompression. */
export const HYPER_APP_NET_ANSWER_BYTES = 2 * 1024 * 1024;
/** Time limit of one request, connecting included. */
export const HYPER_APP_NET_TIMEOUT_MS = 20_000;
/** Requests per app in a rolling window. */
export const HYPER_APP_NET_BUDGET = { calls: 60, windowMs: 10 * 60_000 } as const;
/** How recent the person's click must be when the first request to an address asks. */
export const HYPER_APP_NET_GESTURE_MS = 300_000;
/** The only request headers that are passed on; any other header is dropped. */
export const HYPER_APP_NET_HEADERS = ['accept', 'accept-language', 'content-type', 'authorization', 'x-api-key'] as const;

const headerValue = z.string().max(8192).regex(/^[^\r\n\0]*$/);

/**
 * The internet capability (docs/HYPER_CAPABILITIES.md): `net.fetch` asks main to make one request on the app's
 * behalf, to an exact origin the person allowed for this app.
 */
export const hyperAppInternet = hyperAppContract({
  id: 'internet',
  methods: {
    /** `{url, method, headers?, body?}` -> `{ok, status, type, text}`. */
    'net.fetch': {
      args: z.strictObject({
        url: z.string().min(1).max(8192),
        method: z.enum(['GET', 'POST']),
        headers: z.record(z.string().min(1).max(100), headerValue).refine(headers => Object.keys(headers).length <= 32, 'tooManyHeaders').optional(),
        body: z.string().refine(body => new TextEncoder().encode(body).byteLength <= HYPER_APP_NET_BODY_BYTES, 'fileTooLarge').optional(),
      }).refine(args => args.method === 'POST' || args.body === undefined, 'bodyNeedsPost'),
      timeoutMs: HYPER_APP_NET_TIMEOUT_MS,
    },
  },
  concurrency: 4,
  manifest: [
    {
      name: 'request',
      signature: 'request(url, {method?: "GET"|"POST", headers?, body?: string|object}?): Promise<{ok, status, type, text, json}|null> (through HyperTask; null when not allowed, failed, or while the app is being built or edited)',
    },
  ],
  prompt: [
    "Internet: `request(url, options)` from 'hyper' reaches a web address through HyperTask. It resolves `{ok, status, type, text, json}` (`json` is the parsed body or null) or null when the person did not allow it, it failed, or the app is being built or edited.",
    'Always handle null: show a short message or an empty state, and keep the rest of the app working without the answer.',
    'The first request to each address asks the person, so make it from a button click (for example "Load" or "Refresh"), never on load or in a loop. At most 60 requests per 10 minutes.',
    'Use https addresses; plain http reaches only addresses on the organization\'s own network (such as 10.x, 172.16-31.x or 192.168.x, or a name that leads there). Only GET and POST; `body` is a string or an object (sent as JSON), up to 256 KB. Only the Accept, Accept-Language, Content-Type, Authorization and X-Api-Key headers are sent. Redirects are not followed, cookies are not kept, and answers over 2 MB fail.',
    'Never use fetch, XMLHttpRequest, WebSocket or EventSource: they are blocked. Send only what the person asked to send.',
  ].join('\n'),
  aliases: { fetchJson: 'request', fetchData: 'request', useFetch: 'request', httpRequest: 'request', apiRequest: 'request', http: 'request', fetch: 'request' },
  packageHints: [[/^axios$|^ky$|^ofetch$|^node-fetch$|^cross-fetch$|^isomorphic-fetch$|^got$|^superagent$|^swr$|^@tanstack\/react-query$/, "Use request(url, options) from 'hyper' to reach a web address; it resolves null when that is not allowed."]],
  // The rehearsal never reaches the network: request() resolves null there, as it does while the app is built or edited.
  mock: { 'net.fetch': () => null },
});
