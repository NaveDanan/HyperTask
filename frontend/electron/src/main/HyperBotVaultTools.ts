import { createHash } from 'node:crypto';
import { z } from 'zod';
import { HyperBotSecretRequestArgs, hyperBotCredentialUrl, hyperBotSecretRequestArgs } from '@shared/HyperBotSecrets';
import { HyperBotVaultUsername } from '@shared/HyperBotFiles';
import type { HyperBotsToolName } from '@shared/HyperBots';
import { hyperBotsRedactSecrets } from './HyperBotsEngine';
import { hyperBotsReadResponse } from './HyperBotsHttpTools';
import { HyperBotsToolError, type HyperBotsTool } from './HyperBotsRuntime';
import type { HyperBotVault } from './HyperBotVault';

const headers = z.strictObject({
  accept: z.string().max(256).optional(), 'content-type': z.string().max(256).optional(), 'if-match': z.string().max(256).optional(),
});
const request = z.strictObject({
  entryId: z.string().min(1).max(36), url: z.string().min(8).max(2048), method: z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']),
  body: z.string().max(32_000).optional(), headers: headers.optional(),
});

function maskedBody(raw: string, secrets: string[]) {
  const redact = (value: unknown): unknown => {
    if (typeof value === 'string') return hyperBotsRedactSecrets(value, secrets);
    if (Array.isArray(value)) return value.map(redact);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
      .map(([key, child]) => [hyperBotsRedactSecrets(key, secrets), redact(child)]));
    if (typeof value === 'number') {
      const clean = hyperBotsRedactSecrets(String(value), secrets);
      return clean === String(value) ? value : clean;
    }
    return value;
  };
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return hyperBotsRedactSecrets(raw, secrets).slice(0, 8000); }
  return JSON.stringify(redact(parsed)).slice(0, 8000);
}

// Readable for the approval card. Reserved escapes stay encoded; control, bidi and separator characters keep the raw path.
function readablePath(url: URL) {
  const raw = url.pathname + url.search;
  try {
    const text = decodeURI(raw);
    return /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text) ? raw : text;
  } catch { return raw; }
}

function approvalPreview(text: string, length: number) {
  const preview = JSON.stringify(text.slice(0, length)).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, character =>
    '\\u{' + character.codePointAt(0)!.toString(16) + '}');
  return preview + (text.length > length ? '…' : '');
}

export function hyperBotVaultTools(vault: HyperBotVault, fetcher: typeof fetch = globalThis.fetch): HyperBotsTool[] {
  const base = (name: HyperBotsToolName, access: HyperBotsTool['access'], description: string, schema: z.ZodType) => ({
    name, access, description, parameters: z.toJSONSchema(schema, { target: 'draft-7', io: 'input' }),
    parse: (value: unknown) => schema.parse(value), summarize: () => description,
  });
  const withRequest = <T,>(value: unknown, action: (input: z.infer<typeof request>, url: URL, authorization: string, secret: string, fingerprint: string, label: string) => T) => {
    const input = request.parse(value);
    const url = hyperBotCredentialUrl(input.url);
    if (!url || ((input.method === 'GET' || input.method === 'HEAD') && input.body !== undefined) ||
        Object.values(input.headers ?? {}).some(value => value !== undefined && /[\x00-\x1f\x7f]/u.test(value))) {
      throw new HyperBotsToolError('refused', 'Use an eligible HTTPS or loopback URL and valid request headers.');
    }
    return vault.withCredential(input.entryId, (entry, secret) => {
      if (!entry.site || url.origin !== entry.site) throw new HyperBotsToolError('refused', 'This URL is outside the saved credential’s origin.');
      if (entry.kind === 'login' && !HyperBotVaultUsername.safeParse(entry.username).success) {
        throw new HyperBotsToolError('refused', 'This login has a username that Basic authentication cannot use.');
      }
      const authorization = entry.kind === 'login' ? 'Basic ' + Buffer.from(entry.username + ':' + secret).toString('base64') : 'Bearer ' + secret;
      const fingerprint = createHash('sha256').update(JSON.stringify([entry.id, entry.label, url.href, input.method, input.body, input.headers])).digest('hex');
      return action(input, url, authorization, secret, fingerprint, entry.label);
    });
  };
  return [
    { ...base('vault_request_secret', 'write', 'Ask the owner to save a credential through a private vault card. Provide a label, reason, kind and optionally the exact service origin. For custom fields send objects with name, label and masked.', HyperBotSecretRequestArgs),
      parse: hyperBotSecretRequestArgs, async run() { throw new HyperBotsToolError('refused', 'A credential can only be requested in desktop chat.'); } },
    { ...base('vault_list', 'read', 'List metadata for the credentials the owner has made available to bots.', z.strictObject({})),
      async run() { return vault.listForBots(); } },
    { ...base('vault_http_request', 'write', 'Send a credential-bound HTTP request after the owner approves this call.', request),
      async bind(value, signal) {
        signal.throwIfAborted();
        return withRequest(value, (input, url, _auth, _secret, fingerprint, label) => ({ destination: url.origin, fingerprint, card: [
          { label: 'Vault entry', value: label }, { label: 'Method', value: input.method }, { label: 'Path', value: readablePath(url) },
          ...(input.body !== undefined ? [{ label: `Body (${input.body.length} characters)`, value: approvalPreview(input.body, 500), long: true }] : []),
          ...(input.headers && Object.keys(input.headers).length ? [{ label: 'Headers', value: Object.entries(input.headers)
            .map(([key, value]) => `${key}: ${approvalPreview(value!, 150)}`).join('\n'), long: true }] : []),
        ] }));
      },
      async run(value, signal, approved) {
        return withRequest(value, async (input, url, authorization, secret, fingerprint) => {
          if (signal.aborted || approved !== fingerprint) throw new HyperBotsToolError('refused', 'The approved credential request changed.');
          const encoded = Buffer.from(secret);
          const secrets = [authorization, secret, encoded.toString('base64'), encoded.toString('base64url'), encoded.toString('hex')];
          try {
            const response = await fetcher(url.href, { method: input.method, headers: { ...input.headers, authorization }, body: input.body,
              redirect: 'manual', credentials: 'omit', cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) });
            if (response.type === 'opaqueredirect' || response.status >= 300 && response.status < 400) {
              await response.body?.cancel().catch(() => {});
              throw new HyperBotsToolError('refused', 'The credential request redirected. Use the exact approved origin and path.');
            }
            const raw = await hyperBotsReadResponse(response, 'credential request');
            const body = secret.length >= 4 ? maskedBody(raw, secrets) : '[Body omitted for a short credential.]';
            return { status: response.status, body };
          } catch (error) {
            if (error instanceof HyperBotsToolError) throw error;
            throw new HyperBotsToolError('transport', 'The credential request failed or its response exceeded the limit.');
          }
        });
      } },
  ];
}
