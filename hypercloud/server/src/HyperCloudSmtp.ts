import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { z } from 'zod';
import { hyperReminderLink, type HyperReminderInput } from './HyperCloudReminderProtocol.js';

const flag = z.enum(['true', 'false']).transform(value => value === 'true');
const envSchema = z.object({
  HYPERCLOUD_SMTP_HOST: z.string().regex(/^[^\s\u0000-\u001f/]+$/).optional(),
  HYPERCLOUD_SMTP_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  HYPERCLOUD_SMTP_SECURE: flag.optional(),
  HYPERCLOUD_SMTP_STARTTLS: flag.optional(),
  HYPERCLOUD_SMTP_USER: z.string().min(1).optional(),
  HYPERCLOUD_SMTP_PASSWORD: z.string().min(1).optional(),
  HYPERCLOUD_SMTP_FROM_ADDRESS: z.email().optional(),
  HYPERCLOUD_SMTP_FROM_NAME: z.string().max(100).regex(/^[^\u0000-\u001f\u007f]+$/).optional(),
});

export interface HyperCloudSmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  requireTLS: boolean;
  auth?: { user: string; pass: string };
  from: { name: string; address: string };
}

export function readHyperCloudSmtp(env: NodeJS.ProcessEnv): HyperCloudSmtpConfig | null {
  const values = Object.fromEntries(Object.entries(env).filter(([key, value]) => key.startsWith('HYPERCLOUD_SMTP_') && value !== ''));
  const parsed = envSchema.safeParse(values);
  if (!parsed.success) return null;
  const {
    HYPERCLOUD_SMTP_HOST: host, HYPERCLOUD_SMTP_FROM_ADDRESS: address, HYPERCLOUD_SMTP_FROM_NAME: name = 'HyperTask',
    HYPERCLOUD_SMTP_PORT: port, HYPERCLOUD_SMTP_SECURE: secure = false, HYPERCLOUD_SMTP_STARTTLS: startTls,
    HYPERCLOUD_SMTP_USER: user, HYPERCLOUD_SMTP_PASSWORD: pass,
  } = parsed.data;
  if (!host || !address || Boolean(user) !== Boolean(pass) || (secure && startTls)) return null;
  return { host, port: port ?? (secure ? 465 : 587), secure, requireTLS: startTls ?? !secure,
    auth: user && pass ? { user, pass } : undefined, from: { name, address } };
}

export type HyperCloudEmail = {
  id: string;
  workspaceId: string;
  ownerId: string;
  recipient: string;
  input: HyperReminderInput;
};
export type HyperCloudEmailSender = (email: HyperCloudEmail) => Promise<void>;
type Mail = {
  from: HyperCloudSmtpConfig['from'];
  to: string;
  messageId: string;
  subject: string;
  text: string;
  html: string;
};
type Transport = { sendMail(mail: Mail): Promise<unknown> };
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]!);

export function hyperCloudReminderMail(from: HyperCloudSmtpConfig['from'], email: HyperCloudEmail): Mail {
  const { input } = email;
  const due = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: input.timeZone })
    .format(new Date(input.dueAt)) + ' (' + input.timeZone + ')';
  const link = input.target ? hyperReminderLink(email.workspaceId, input.target) : null;
  const hash = createHash('sha256').update([email.workspaceId, email.ownerId, email.id, input.dueAt].join('/')).digest('hex');
  return {
    from, to: email.recipient, messageId: '<' + hash + '@' + from.address.split('@')[1] + '>',
    subject: 'HyperTask reminder — ' + input.title.replace(/[\u0000-\u001f\u007f]+/g, ' '),
    text: [input.title, 'Kind: ' + input.kind, 'Due: ' + due, ...(link ? ['Open in HyperTask: ' + link] : [])].join('\n\n'),
    html: '<h1 dir="auto">' + escapeHtml(input.title) + '</h1><p>Kind: ' + input.kind +
      '<br>Due: ' + escapeHtml(due) + '</p>' +
      (link ? '<p><a href="' + escapeHtml(link) + '">Open in HyperTask</a></p>' : ''),
  };
}

export function openHyperCloudSmtp(config: HyperCloudSmtpConfig): HyperCloudEmailSender {
  const { from, ...connection } = config;
  const mailer: { createTransport(settings: typeof connection & { connectionTimeout: number; greetingTimeout: number; socketTimeout: number }): Transport } =
    createRequire(import.meta.url)('nodemailer');
  const transport = mailer.createTransport({ ...connection, connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 12_000 });
  return async email => { await transport.sendMail(hyperCloudReminderMail(from, email)); };
}

/** A dropped connection during or after DATA can hide a relay's successful acceptance. */
export function hyperCloudCanRetryMail(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { command, responseCode } = error as { command?: unknown; responseCode?: unknown };
  return (typeof responseCode === 'number' && responseCode >= 400 && responseCode < 600) ||
    (typeof command === 'string' && /^(CONN|EHLO|HELO|STARTTLS|AUTH(?: .+)?|MAIL FROM|RCPT TO)$/.test(command));
}
