import { hyperToast } from '../HyperTheatreOverlayStore';
import { hyperHebrew } from '../HyperTheatreState';
import { hyperErrorCode, hyperInvoke, hyperInvokeToast, hyperQuietCode } from './HyperAppInvoke';

/** SDK of the internet capability (docs/HYPER_CAPABILITIES.md). */

export interface HyperRequestOptions {
  method?: 'GET' | 'POST';
  headers?: Record<string, string> | Headers | [string, string][];
  /** A string is sent as it is; anything else as JSON. */
  body?: unknown;
  signal?: AbortSignal;
}
export interface HyperResponse { ok: boolean; status: number; type: string; text: string; json: unknown }

const STRINGS = {
  en: {
    badAddress: 'This is not a web address.', blocked: 'HyperTask does not let apps reach this address.',
    unreachable: 'Could not reach the server. Check the address and your connection.', budget: 'This app made too many requests. Wait a few minutes and try again.',
    tooLarge: 'The request or the answer from the server is too large.', failed: 'The request did not work.',
  },
  he: {
    badAddress: 'זו לא כתובת אינטרנט.', blocked: 'HyperTask לא מאפשר לאפליקציות להגיע לכתובת הזו.',
    unreachable: 'לא ניתן להגיע לשרת. כדאי לבדוק את הכתובת ואת החיבור.', budget: 'האפליקציה שלחה יותר מדי בקשות. כדאי לחכות כמה דקות ולנסות שוב.',
    tooLarge: 'הבקשה או התשובה מהשרת גדולות מדי.', failed: 'הבקשה לא הצליחה.',
  },
} as const;
const text = (key: keyof typeof STRINGS.en) => STRINGS[hyperHebrew() ? 'he' : 'en'][key];

function headerRecord(headers: HyperRequestOptions['headers']): Record<string, string> {
  const record: Record<string, string> = {};
  if (!headers) return record;
  const entries = typeof (headers as Headers).forEach === 'function' && !Array.isArray(headers)
    ? [...(headers as Headers).entries()] : Array.isArray(headers) ? headers : Object.entries(headers);
  for (const [name, value] of entries) if (typeof name === 'string' && value !== undefined && value !== null) record[name] = String(value);
  return record;
}

/**
 * Reaches a web address through HyperTask. The first request to an address asks the person. Resolves null (after a
 * message) when it is not allowed or fails, and null without a message when it was stopped.
 */
export async function hyperRequest(url: unknown, options: HyperRequestOptions = {}): Promise<HyperResponse | null> {
  let address: string;
  try { address = new URL(String(url instanceof URL ? url.href : url)).href; } catch { hyperToast(text('badAddress'), { tone: 'danger' }); return null; }
  try {
    const headers = headerRecord(options.headers);
    let body = options.body;
    if (body !== undefined && body !== null && typeof body !== 'string') {
      body = JSON.stringify(body);
      if (!Object.keys(headers).some(name => name.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json';
    }
    const method = options.method ?? (typeof body === 'string' ? 'POST' : 'GET');
    const result = await hyperInvoke<{ ok?: unknown; status?: unknown; type?: unknown; text?: unknown } | null>('net.fetch',
      { url: address, method, ...(Object.keys(headers).length ? { headers } : {}), ...(typeof body === 'string' ? { body } : {}) },
      options.signal ? { signal: options.signal } : undefined);
    if (!result || typeof result !== 'object') return null;
    const answer = typeof result.text === 'string' ? result.text : '';
    let json: unknown = null;
    try { json = answer ? JSON.parse(answer) : null; } catch { json = null; }
    return { ok: result.ok === true, status: typeof result.status === 'number' ? result.status : 0, type: typeof result.type === 'string' ? result.type : '', text: answer, json };
  } catch (error) {
    const code = hyperErrorCode(error);
    if (hyperQuietCode(code)) return null;
    if (code === 'blocked' || code === 'unreachable' || code === 'budget' || code === 'tooLarge') hyperToast(text(code), { tone: code === 'blocked' ? 'danger' : undefined });
    else if (!hyperInvokeToast(error)) hyperToast(text('failed'), { tone: 'danger' });
    return null;
  }
}

export const sdk: Record<string, unknown> = {
  request: (url: unknown, options?: HyperRequestOptions) => hyperRequest(url, options),
};
