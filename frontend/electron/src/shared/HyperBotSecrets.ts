import { z } from 'zod';
import { HYPER_BOT_PROMPT_LIMIT } from './HyperBotPromptContext';

export const HyperBotSecretKind = z.enum(['login', 'token']);
const fieldName = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,31}$/);
const title = z.string().trim().min(1).max(100);
const site = z.string().max(512);

export function hyperBotCredentialUrl(value: string, originOnly = false) {
  let url: URL;
  try { url = new URL(value); } catch { return; }
  const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.username || url.password || url.hash ||
      (originOnly && (url.pathname !== '/' || url.search))) return;
  return url;
}

export const HyperBotSecretSite = site.refine(value => !!hyperBotCredentialUrl(value, true), 'Use an HTTPS origin, or an HTTP loopback origin.')
  .transform(value => hyperBotCredentialUrl(value, true)!.origin);

const field = z.strictObject({ name: fieldName, label: title, masked: z.boolean() });
export const HyperBotSecretRequestArgs = z.strictObject({
  label: title, reason: z.string().trim().min(1).max(500), kind: HyperBotSecretKind.optional(), site: site.optional(),
  fields: z.array(field).min(1).max(8).optional(), timeoutSeconds: z.int().min(1).max(3600).optional(),
});
const status = z.enum(['pending', 'saved', 'declined', 'cancelled', 'timed_out']);
export const HyperBotSecretRequest = z.strictObject({
  label: title, reason: HyperBotSecretRequestArgs.shape.reason, kind: HyperBotSecretKind, site: HyperBotSecretSite.optional(),
  fields: z.array(field).min(1).max(8), status, expiresAt: z.iso.datetime(),
});
export type HyperBotSecretRequest = z.infer<typeof HyperBotSecretRequest>;
export type HyperBotSecretStatus = Exclude<HyperBotSecretRequest['status'], 'pending'>;

export function hyperBotSecretRequestArgs(value: unknown) {
  const { kind = 'login', site, fields, timeoutSeconds = 600, ...copy } = HyperBotSecretRequestArgs.parse(value);
  const primary = kind === 'login' ? 'password' : 'token';
  const chosen = fields ?? (kind === 'login' ? [{ name: 'username', label: 'Username', masked: false }, { name: 'password', label: 'Password', masked: true }]
    : [{ name: 'token', label: 'Token', masked: true }]);
  const safeNames = new Set(chosen.map(item => item.name.toLowerCase()));
  if (safeNames.size !== chosen.length || [...safeNames].some(name => ['constructor', 'prototype'].includes(name)) ||
      !chosen.some(item => item.name === primary) || chosen.some(item => item.name === 'username' && item.masked)) {
    throw new Error('Use unique fields and include the matching password or token field.');
  }
  return { ...copy, kind, ...(site && { site: HyperBotSecretSite.parse(site) }), timeoutSeconds,
    fields: chosen.map(item => ({ ...item, masked: item.name === primary || item.masked })) };
}

const secretValues = z.record(fieldName, z.string().max(4096)).refine(values => Object.keys(values).length <= 8, 'Invalid secret fields.');
export const HyperBotSecretAnswer = z.strictObject({
  botId: z.string().regex(/^[a-z0-9-]{1,32}$/), runId: z.uuid(), requestId: z.uuid(),
  decision: z.enum(['save', 'decline']), values: secretValues,
});
export type HyperBotSecretAnswer = z.infer<typeof HyperBotSecretAnswer>;

// Obvious pasted credentials are removed before a chat message goes to the outbox or model.
const pastedCredential = /(?:\b(?:password|passphrase|access token|api[ _-]?(?:key|token)|pin|otp)\b|סיסמ[הא]|קוד אימות)\s*(?:is\s+|[=:]\s*|היא\s+|הוא\s+)[^\s]+|\b(?:sk[-_]|gh[pousr]_|xox[baprs]-)[A-Za-z0-9_-]{8,}\b/giu;
export function hyperBotSafeChatCredential(text: string) {
  const clean = text.replace(pastedCredential, '[credential removed]');
  if (clean === text) return text;
  const hint = '\n\n(Please use a secure vault card if you need the removed credential.)';
  // Text that already carries the reminder (an edited message that had a credential removed) never gets a second one.
  if (clean.includes(hint.trim()) && clean.length <= HYPER_BOT_PROMPT_LIMIT) return clean;
  if (clean.length + hint.length <= HYPER_BOT_PROMPT_LIMIT) return clean + hint;
  return clean.length <= HYPER_BOT_PROMPT_LIMIT ? clean : text.replace(pastedCredential, '…');
}
