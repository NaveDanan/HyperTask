import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { HyperBotsCardRow, HyperBotsDelivery, HyperBotsToolName } from '@shared/HyperBots';
import { HyperPeopleResolver } from './HyperPeopleResolver';
import type { HyperSignature } from '@shared/HyperOutlookSignatures';
import { hyperSignaturePayload, hyperSignaturePreview } from './HyperOutlookSignatures';
import { HyperBotsToolError, HYPER_BOTS_MAX_RESULT, type HyperBotsBinding, type HyperBotsTool } from './HyperBotsRuntime';
import { HyperOutlookLost, type HyperOutlookBridge } from './HyperOutlookBridge';
import { HyperOutlookMailCursor, type HyperOutlookArgs, type HyperOutlookOp, type HyperOutlookValues } from './HyperOutlookSchema';

// HyperBots' Outlook tools: the owner's classic Outlook through HyperOutlookBridge (calendar, mail, invitations).
// The runtime applies the selected permission level. A write's card shows the sending
// account, the recipients (those outside the owner's domain flagged) and the exact text, and its fingerprint pins the
// account and the item it acts on, so an intervening change stops the call.

export type HyperBotsOutlook = Pick<HyperOutlookBridge, 'request'> & Partial<Pick<HyperOutlookBridge, 'cachedPerson'>>;
/** These tools always bind: `destination` is shown to the owner, `fingerprint` must still match right before the call. */
export type HyperBotsBoundTool = HyperBotsTool & Required<Pick<HyperBotsTool, 'bind'>>;
const DAY = 86_400_000;
const CALENDAR: HyperBotsBinding = { destination: 'Outlook calendar on this PC', fingerprint: 'outlook:local-classic', destinationText: { key: 'outlookCalendar' } };
const MAIL: HyperBotsBinding = { destination: 'Outlook mail on this PC', fingerprint: 'outlook:local-mail', destinationText: { key: 'outlookMail' } };
const DIRECTORY: HyperBotsBinding = { destination: 'Employee & Outlook directory on this PC', fingerprint: 'outlook:local-directory', destinationText: { key: 'outlookDirectory' } };
/** A write's destination with the account it acts as, in English and as a template for the owner's language. */
function acting(key: 'outlookMailAs' | 'outlookCalendarAs' | 'outlookAs' | 'outlookDeletedAs' | 'outlookFolderAs' | 'outlookCalendarInvites', account: string, values: Record<string, string | number> = {}): Pick<HyperBotsBinding, 'destination' | 'destinationText'> {
  const destination = {
    outlookMailAs: `Outlook mail as ${account} on this PC`,
    outlookCalendarAs: `Outlook calendar as ${account} on this PC`,
    outlookAs: `Outlook as ${account} on this PC`,
    outlookDeletedAs: `Deleted Items in Outlook as ${account} on this PC`,
    outlookFolderAs: `${values.folder} in Outlook as ${account} on this PC`,
    outlookCalendarInvites: `Outlook calendar as ${account} on this PC; Outlook sends ${values.count === 1 ? '1 invitation' : `${values.count} invitations`}`,
  }[key];
  return { destination, destinationText: { key, values: { account, ...values } } };
}
// The content hash binds a reply or forward to what was approved; without it the message cannot be checked.
const UNREADABLE = 'Outlook could not read all of this message (its text or attachment details), so a bot cannot reply to or forward it; do it in Outlook.';
// Outlook can finish a move or save and still report an error for it: such messages are reported apart from the failures.
const LIST_DESTINATION = 'List the destination folder (outlook_list_messages with folder set to the folder id here) to get their new ids before changing them again. '
  + 'A message whose new id is longer than these tools accept (2,048 characters) cannot be changed by them: the listing leaves it out and says how many it left out.';
const UNCERTAIN_MOVE = 'Outlook reported an error while moving these, but they may have moved anyway. List the source and destination folders again (outlook_list_messages) before retrying any of them; a moved message has a new id.';
const UNCERTAIN_UPDATE = 'Outlook reported an error while saving these, but the change may have been saved anyway. List their folder again (outlook_list_messages) to see how they are now before retrying any of them.';
const clip = (text: string, max: number) => text.length > max ? text.slice(0, max) + '…' : text;
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export function hyperBotsParseArgs<T extends z.ZodType>(schema: T, args: unknown): z.output<T> {
  const valid = schema.safeParse(args);
  if (valid.success) return valid.data;
  const issue = valid.error.issues[0];
  throw new HyperBotsToolError('args', `${issue?.path.length ? issue.path.join('.') + ': ' : ''}${issue?.message ?? 'Invalid arguments.'}`);
}
/** A refusal from Outlook is final; a lost or timed-out request may have been done, so its outcome is unknown. */
async function outlook<K extends HyperOutlookOp>(bridge: HyperBotsOutlook, op: K, args: z.input<(typeof HyperOutlookArgs)[K]>): Promise<z.output<(typeof HyperOutlookValues)[K]>> {
  try { return await bridge.request(op, args); }
  catch (error) { throw new HyperBotsToolError(error instanceof HyperOutlookLost ? 'transport' : 'refused', message(error)); }
}

// Model-supplied datetimes may omit the offset (local time); Outlook receives UTC instants.
const instant = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/, 'Use an ISO datetime such as 2026-11-17T09:00:00.')
  .refine(value => !Number.isNaN(Date.parse(value)), 'Use an ISO datetime such as 2026-11-17T09:00:00.')
  .transform(value => new Date(Date.parse(value)).toISOString());
const day = z.iso.date('Use a date such as 2026-11-17.');
const eventId = z.string().regex(/^[A-Fa-f0-9]+(?:\|\d{4}-\d{2}-\d{2}T[\d:.]+Z)?$/, 'Use an id returned by outlook_list_events or outlook_list_messages.').max(2048);
const messageId = z.string().regex(/^[A-Fa-f0-9]{2,2048}$/, 'Use an id returned by outlook_list_messages.');
const folderId = z.string().regex(/^[A-Fa-f0-9]{2,2048}$/, 'Use a folder id returned by outlook_list_mail_folders.');
const email = z.email('Use email addresses only, such as name@example.com.').max(320);
const recipients = z.array(email).max(20);
const line = (max: number) => z.string().trim().min(1).max(max).refine(value => !/[\r\n]/.test(value), 'Use one line.');

// Shown on approval cards in the owner's local time.
const local = (iso: string, allDay = false) => allDay
  ? new Date(iso + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
  : new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
function span(start: string, end: string, allDay: boolean): string {
  if (allDay) {
    const last = new Date(Date.parse(end + 'T00:00:00Z') - DAY).toISOString().slice(0, 10);
    return last === start ? `${local(start, true)} (all day)` : `${local(start, true)} – ${local(last, true)} (all day)`;
  }
  const sameDay = new Date(start).toDateString() === new Date(end).toDateString();
  return `${local(start)} – ${sameDay ? new Date(end).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : local(end)}`;
}
const RESPONSES = ['none', 'organizer', 'tentative', 'accepted', 'declined', 'not responded'];
/** An instant as the exact UTC cutoff it is (to the minute, with seconds when it has them): 2026-11-06T12:02 UTC. */
const utcText = (iso: string) => `${iso.slice(0, iso.slice(17, 19) && iso.slice(17, 19) !== '00' ? 19 : 16)} UTC`;
const response = (code: number) => RESPONSES[code] ?? 'unknown';
const ATTENDEE = ['', 'required', 'optional', 'resource'];
const IMPORTANCE = ['low', 'normal', 'high'];
const person = (p: { name: string; email: string }) => p.name && p.email && p.name !== p.email ? `${p.name} <${p.email}>` : p.email || p.name;

const domain = (address: string) => address.slice(address.lastIndexOf('@') + 1).toLowerCase();
/** Addresses outside the sending account's domain (subdomains count as inside). */
export function hyperBotsOutside(addresses: string[], own: string): string[] {
  const home = domain(own);
  return addresses.filter(address => { if (!address.includes('@')) return false; const d = domain(address); return d !== home && !d.endsWith('.' + home); });
}
const row = (label: string, value: string, extra: Omit<HyperBotsCardRow, 'label' | 'value'> = {}): HyperBotsCardRow => ({ label, value, ...extra });
/** A card line mixing English with a title or name in any language stays left to right (LRM), and the inserted text is
 * isolated (FSI/PDI) so a Hebrew title keeps its own direction without flipping the line or moving its punctuation. */
const isolate = (text: string) => `\u2068${text}\u2069`;
const meetingRow = (subject: string, when: string) => row('Meeting', `\u200E"${isolate(subject)}", ${when}`);
function recipientRows(to: string[], cc: string[], own: string, label = 'To', ccLabel = 'Cc', display?: Map<string, string>): HyperBotsCardRow[] {
  const show = (addr: string) => display?.get(addr.toLowerCase()) ?? addr;
  const rows = [row(label, to.map(show).join(', '))];
  if (cc.length) rows.push(row(ccLabel, cc.map(show).join(', ')));
  const away = hyperBotsOutside([...to, ...cc], own);
  if (away.length) rows.push(row(`Outside ${domain(own)}`, away.map(show).join(', '), { tone: 'warning' }));
  return rows;
}
/** Best-effort directory enrichment for approval cards so recipients show Display Name <email> (Title · Department). */
function enrichRecipients(bridge: HyperBotsOutlook, addresses: string[]): Map<string, string> {
  const unique = [...new Set(addresses.map((a) => a.trim().toLowerCase()).filter((a) => a.includes('@')))].slice(0, 20);
  const out = new Map<string, string>();
  for (const addr of unique) {
    const info = bridge.cachedPerson?.(addr);
    if (!info || !info.name || info.name.toLowerCase() === addr) continue;
    const meta = [info.title, info.department].filter(Boolean).join(' · ');
    const display = `\u200E${isolate(info.name)} <${info.email}>${meta ? ` (${isolate(meta)})` : ''}`;
    out.set(addr, display);
  }
  return out;
}
const fingerprint = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

type Account = { address: string; name: string };
async function account(bridge: HyperBotsOutlook): Promise<Account> {
  const found = await outlook(bridge, 'mail.account', undefined);
  if (!found.address.includes('@')) throw new HyperBotsToolError('refused', 'Outlook\'s default account has no email address, so nothing can be sent from it.');
  return found;
}
const fromRow = (a: Account) => row('From', a.name && a.name !== a.address ? `${a.name} <${a.address}>` : a.address);

/** Re-read right before the call: it runs only if the account and item still match what the owner approved. */
type Prepared<X> = HyperBotsBinding & { card: HyperBotsCardRow[]; account: Account; extra: X };
// Check parsed arguments again on resume. Keep natural RTL text and emoji, but reject
// hidden tags, direction overrides and control characters that can misrepresent the card.
function checkOutlookText(value: unknown): void {
  if (typeof value === 'string' && /(?![\t\n\r\u200c\u200d])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u034f\u{e0100}-\u{e01ef}]/u.test(value)) {
    throw new HyperBotsToolError('refused', 'Outlook changes cannot contain hidden control characters. Review the text and try again.');
  }
  if (value && typeof value === 'object') Object.values(value).forEach(checkOutlookText);
}

function writeTool<A, X>(spec: {
  name: HyperBotsToolName; description: string; parameters: Record<string, unknown>; schema: z.ZodType<A>; delivery?: true;
  /** The items the call acts on: each must be one the bot was shown by an approved read (HyperBotsRuntime checks). */
  targets?(a: A): string[];
  summarize(a: A): string; prepare(a: A): Promise<Prepared<X>>; perform(a: A, p: Prepared<X>, delivery: HyperBotsDelivery): Promise<unknown>;
}): HyperBotsBoundTool {
  return {
    name: spec.name, access: 'write', description: spec.description,
    parameters: spec.delivery ? { ...spec.parameters, properties: { ...spec.parameters.properties as object,
      draftOnly: { type: 'boolean', description: 'Set true when the owner requests a draft without sending.' },
    } } : spec.parameters,
    parse: args => hyperBotsParseArgs(spec.schema, args),
    summarize: args => spec.summarize(args as A),
    ...(spec.targets ? { targets: (args: unknown) => spec.targets!(args as A) } : {}),
    async bind(args, signal) {
      signal.throwIfAborted();
      checkOutlookText(args);
      const p = await spec.prepare(args as A);
      const draft = spec.delivery && (args as { draftOnly?: boolean }).draftOnly;
      return { destination: p.destination, fingerprint: p.fingerprint, card: draft ? [...p.card, row('Delivery', 'Save to Drafts')] : p.card,
        ...(p.destinationText && { destinationText: p.destinationText }) };
    },
    async run(args, signal, approved, options) {
      signal.throwIfAborted();
      checkOutlookText(args);
      // Only reads happen here, so whatever fails, nothing was written.
      let p: Prepared<X>;
      try { p = await spec.prepare(args as A); }
      catch (error) { throw new HyperBotsToolError('refused', `Could not check the call before sending it; nothing was sent. ${message(error)}`); }
      if (approved && p.fingerprint !== approved) throw new HyperBotsToolError('refused', 'What this call acts on changed after it was approved; nothing was sent.');
      const delivery = options?.delivery ?? null;
      if (spec.delivery && !delivery) throw new HyperBotsToolError('refused', 'Choose Send or Save to Drafts first; nothing was sent.');
      // The card said Save to Drafts: whatever decision arrives, a draft-only call is never sent.
      if (spec.delivery && (args as { draftOnly?: boolean }).draftOnly === true && delivery !== 'draft') {
        throw new HyperBotsToolError('refused', 'This request was to save a draft only; nothing was sent.');
      }
      if (signal.aborted) throw new HyperBotsToolError('refused', 'Stopped before Outlook was asked; nothing was sent.');
      return spec.perform(args as A, p, delivery ?? 'send');
    },
  };
}
/**
 * `bind` names what a read acts on when the call itself only gives an id (one message, a folder): it is looked up the
 * way the read itself looks it up, so an item in a left-out folder is refused here as it would be there.
 */
function readTool<A>(spec: { name: HyperBotsToolName; description: string; parameters: Record<string, unknown>; schema: z.ZodType<A>; binding: HyperBotsBinding; summarize(a: A): string; read(a: A): Promise<unknown>;
  bind?(a: A): Promise<HyperBotsBinding | null> }): HyperBotsBoundTool {
  return {
    name: spec.name, access: 'read', description: spec.description, parameters: spec.parameters,
    parse: args => hyperBotsParseArgs(spec.schema, args),
    summarize: args => spec.summarize(args as A),
    // The owner's own Outlook on this PC: nothing about it can change between approval and the call.
    bind: async (args, signal) => { signal.throwIfAborted(); return (await spec.bind?.(args as A)) ?? { ...spec.binding }; },
    async run(args, signal) { signal.throwIfAborted(); return spec.read(args as A); },
  };
}

type OutlookEvent = z.output<(typeof HyperOutlookValues)['event.get']>;
/** Attendees other than the owner: Outlook lists the organizer as a recipient of their own meeting. */
const attendeesOf = (e: OutlookEvent, own: string) => e.attendeeCount - e.attendees.filter(p => p.email.toLowerCase() === own.toLowerCase()).length;
/**
 * Everyone who receives an event's update, other than the owner. An approval card must show them all, so a private
 * meeting (its attendees are hidden) or a list Outlook shortened is refused.
 */
function recipientsOf(e: OutlookEvent, own: string): string[] {
  const others = attendeesOf(e, own);
  if (others && e.isPrivate) throw new HyperBotsToolError('refused', 'This private meeting\'s attendees cannot be shown for approval; change it in Outlook.');
  if (e.attendeeCount > e.attendees.length) throw new HyperBotsToolError('refused', 'This meeting has too many attendees to show for approval; change it in Outlook.');
  return e.attendees.filter(p => p.email.toLowerCase() !== own.toLowerCase()).map(p => p.email || p.name);
}
/** "1 attendee", "3 attendees", or with `all` "all 3 attendees". */
const plural = (n: number, noun: string, all = false) => n === 1 ? `1 ${noun}` : `${all ? 'all ' : ''}${n} ${noun}s`;
/** A description that carries an online meeting's join details (Teams, Skype for Business). */
const ONLINE = /https:\/\/(?:teams\.microsoft\.com|teams\.live\.com|meet\.lync\.com|meet\.[^\s/]+\/)/i;
function eventOut(e: OutlookEvent, full: boolean) {
  return {
    id: e.id, subject: e.subject, start: e.start, end: e.end, allDay: e.allDay, location: e.location || null, organizer: e.organizer || null,
    isOrganizer: e.isOrganizer, myResponse: response(e.responseStatus), isRecurring: e.isRecurring, joinUrl: e.joinUrl, ...(e.isPrivate ? { private: true } : {}),
    ...(full
      ? { description: e.body, attendeeCount: e.attendeeCount, attendees: e.attendees.map(p => ({ name: p.name, email: p.email, type: ATTENDEE[p.type] || 'required', response: response(p.response) })) }
      : { attendees: e.attendees.slice(0, 20).map(person), ...(e.body.trim() ? { preview: clip(e.body.trim(), 300) } : {}) }),
  };
}

const ListArgs = z.strictObject({ start: instant, end: instant, max: z.number().int().min(1).max(50).default(20) })
  .refine(a => Date.parse(a.end) > Date.parse(a.start), '"end" must be after "start".')
  .refine(a => Date.parse(a.end) - Date.parse(a.start) <= 31 * DAY, 'The range must be at most 31 days.');
export function hyperBotsOutlookTool(bridge: HyperBotsOutlook): HyperBotsBoundTool {
  return readTool({
    name: 'outlook_list_events', binding: CALENDAR, schema: ListArgs,
    description: 'List events in the owner\'s classic Outlook calendar between two ISO datetimes (span up to 31 days), sorted by start. Each event has an id for the other Outlook tools.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['start', 'end'],
      properties: {
        start: { type: 'string', description: 'ISO 8601 start datetime, e.g. 2026-11-17T00:00:00 (local time unless an offset is given)' },
        end: { type: 'string', description: 'ISO 8601 end datetime, after start and at most 31 days later' },
        max: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum events (default 20)' },
      },
    },
    summarize: a => `Read Outlook calendar ${utcText(a.start).slice(0, -4)} to ${utcText(a.end)} (up to ${a.max})`,
    async read(a) {
      const events = await outlook(bridge, 'list', { start: a.start, end: a.end });
      return [...events].sort((x, y) => Date.parse(x.start) - Date.parse(y.start)).slice(0, a.max).map(e => eventOut(e, false));
    },
  });
}

const GetArgs = z.strictObject({ id: eventId });
const PeopleSearchArgs = z.strictObject({
  query: z.string().trim().min(2, 'Give at least two characters to search.').max(128),
  limit: z.number().int().min(1).max(20).default(10),
});
type MailCursor = z.output<typeof HyperOutlookMailCursor>;
/** The cursor as the model sees it: one opaque string, given back unchanged for the next page. */
export const hyperBotsMailCursorText = (cursor: MailCursor) => Buffer.from(JSON.stringify([MAIL_CURSOR_VERSION, cursor.at, cursor.key]), 'utf8').toString('base64url');
/**
 * Bumped when the order pages follow changes, so an older cursor never resumes in the wrong place (2: drafts by creation
 * time; 3: within a second by message key, the cursor naming the last message's place instead of every message handled
 * in its second).
 */
const MAIL_CURSOR_VERSION = 3;
const BAD_CURSOR = 'Use the nextCursor of the previous page exactly as it was given.';
const OLD_CURSOR = 'This cursor is from an earlier version of this tool and cannot continue safely. List again from the first page: call outlook_list_messages without cursor.';
const STALE_OFFSET = 'This call asked for a later page by offset, which outlook_list_messages no longer takes, so it was not run (it would have returned the first page again). '
  + 'Call outlook_list_messages again without offset, then pass each page\'s nextCursor as cursor to go on.';
const cursorArg = z.string().max(4096, BAD_CURSOR).transform((text, ctx): MailCursor => {
  try {
    const parts = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as unknown;
    // Version 1 had no version number ([at, keys]); version 2 was [2, at, keys].
    if (Array.isArray(parts) && ((parts.length === 2 && typeof parts[0] === 'string') || (parts.length === 3 && typeof parts[0] === 'number' && parts[0] < MAIL_CURSOR_VERSION))) {
      ctx.addIssue({ code: 'custom', message: OLD_CURSOR });
      return z.NEVER;
    }
    if (Array.isArray(parts) && parts.length === 3 && parts[0] === MAIL_CURSOR_VERSION) {
      const cursor = HyperOutlookMailCursor.safeParse({ at: parts[1], key: parts[2] });
      if (cursor.success) return cursor.data;
    }
  } catch { /* reported below */ }
  ctx.addIssue({ code: 'custom', message: BAD_CURSOR });
  return z.NEVER;
});
// Message times are compared to the second, so a bound with a fraction of a second would put a message on the wrong side.
const wholeSecond = z.string().refine(value => !/\.\d*[1-9]/.test(value), 'Give since/before in whole seconds, such as 2026-11-17T09:00:00Z.').pipe(instant);
const MailListArgs = z.strictObject({
  folder: z.union([z.enum(['inbox', 'sent', 'drafts']), folderId]).default('inbox'), unreadOnly: z.boolean().default(false), since: wholeSecond.optional(), before: wholeSecond.optional(),
  from: z.string().trim().max(100).default(''), subject: z.string().trim().max(100).default(''), cursor: cursorArg.optional(),
  max: z.number().int().min(1).max(50).default(10), preview: z.boolean().default(true),
}).refine(a => !a.since || !a.before || Date.parse(a.before) > Date.parse(a.since), '"before" must be after "since".');
const FolderListArgs = z.strictObject({ offset: z.number().int().min(0).max(300).default(0) });
// What a page that stopped at one of the script's limits says (HyperOutlookScript HyperMailCheckLimit, HyperMailLookLimit).
const MAIL_CHECKED = 'Outlook stopped after checking 3,000 messages in this listing (it stops at the end of a second once it has checked that many); call again with nextCursor to continue, or narrow since/before.';
const MAIL_LOOKED = 'Outlook stopped after looking through 8,000 items (messages earlier pages already covered and ones outside since/before count too); '
  + 'call again with nextCursor to continue, or narrow since/before.';
/**
 * What a listing that used up its look limit before it got past the cursor says, as an error: it has no cursor to give and
 * must never read as an empty page. The script starts a page above the stretch it needs when a second holds more mail
 * than one call can look through, when Outlook gives no time for the items around where the binary search looks, and in
 * the hour repeated when clocks go back (up to that clock change above). Finding its place again each time the folder
 * changes while a page is read counts toward that limit too.
 */
const MAIL_STUCK = 'This listing could not make progress, so no messages and no nextCursor were returned. Outlook looked through 8,000 items without reaching a message it could list or continue after. '
  + 'That happens when one second holds more mail than one call can look through (mail earlier pages covered or outside since/before counts too), '
  + 'when Outlook gave no time for a stretch of items where the page looked for its start (it then starts further up), '
  + 'or in the hour repeated when clocks go back (a page there starts up to the size of that clock change further up), '
  + 'or when the folder kept changing during the call (mail arriving, leaving or moving), so the page had to find its place again and again. '
  + 'This does not mean there is no more mail. If mail was arriving or moving, try the same call again once the folder settles; '
  + 'otherwise narrow since/before to a shorter period and list again from the first page (without cursor). '
  + 'If one second holds more than 8,000 messages, narrowing cannot help: read that second in Outlook (with unreadOnly, only unread mail counts toward the limit).';
const MAIL_BUSY = 'Outlook was busy and could not open the next message, so this page stopped right before it; call again with nextCursor to go on from there (nothing was skipped).';
/** What a listed message too long for a page on its own carries: its id stays whole, its other text is shortened. */
const MAIL_TRIMMED = 'Subject, sender, categories or preview shortened to keep this result short; outlook_read_message shows the message in full.';
/** A page of mail stays this short, so storing the result never cuts messages a continuation would then skip. */
const MAIL_PAGE_BUDGET = HYPER_BOTS_MAX_RESULT - 1_000;
/** Organizing acts on at most this many messages per call. */
export const HYPER_BOTS_MAIL_BATCH = 50;
/**
 * Most characters the message ids of one organizing call hold together (Outlook's are usually 140 each, so a full batch
 * fits), so the ids a result reports back always fit what the runtime stores whole. Checked when the call is made and
 * again right before Outlook is asked to change anything, since a stored approval runs with its saved arguments.
 */
export const HYPER_BOTS_MAIL_BATCH_ID_CHARS = 8_000;
const messageIds = z.array(messageId).min(1).max(HYPER_BOTS_MAIL_BATCH, `At most ${HYPER_BOTS_MAIL_BATCH} messages per call; split the rest into more calls.`)
  .refine(ids => new Set(ids.map(id => id.toUpperCase())).size === ids.length, 'A message is listed twice.')
  .refine(ids => ids.reduce((total, id) => total + id.length, 0) <= HYPER_BOTS_MAIL_BATCH_ID_CHARS, 'These message ids are too long to report back in one call; send fewer messages per call and split the rest into more calls.');
/** The ids of an organizing call checked again right before the change: an approval stored by an earlier version may hold more. */
function batchIds(ids: unknown): string[] {
  const valid = messageIds.safeParse(ids);
  if (!valid.success) throw new HyperBotsToolError('refused', `Nothing was changed: ${valid.error.issues[0]?.message ?? 'these message ids cannot be used.'}`);
  return valid.data;
}
type MailFailure = { id: string; error: string };
const ERRORS_LEFT_OUT = 'Outlook reported an error (its text was left out to keep this result short).';
/** Outlook's errors for a batch: each text once, with the ids it applies to, shortened to max characters (0 leaves the texts out). */
function byError(failures: MailFailure[], max: number): { error: string; ids: string[] }[] {
  const groups = new Map<string, string[]>();
  for (const f of failures) {
    const text = max ? clip(f.error.trim() || 'Unknown error.', max) : ERRORS_LEFT_OUT;
    const ids = groups.get(text);
    if (ids) ids.push(f.id); else groups.set(text, [f.id]);
  }
  return [...groups].map(([error, ids]) => ({ error, ids }));
}
/**
 * An organizing result that fits what the runtime stores whole (HYPER_BOTS_MAX_RESULT), so no id the call was given is
 * ever cut from it. `build` gets how long Outlook's error texts may be (0 leaves them out) and whether to add what Outlook
 * gave back beyond those ids (a move's new ids, which can be longer than the old ones): error texts are shortened first,
 * then that is left out. With HYPER_BOTS_MAIL_BATCH_ID_CHARS the call's own ids always fit.
 */
function fitErrors<T>(build: (max: number, full: boolean) => T): T {
  for (const full of [true, false]) {
    for (const max of [200, 80, 0]) {
      const result = build(max, full);
      if (JSON.stringify(result).length <= MAIL_PAGE_BUDGET) return result;
    }
  }
  return build(0, false);
}
// Outlook keeps an item's categories as one list-separated string; the script also refuses the Windows list separator.
const categoryName = z.string().trim().min(1).max(100).refine(value => !/[,;\u060C\u061B\r\n]/.test(value), 'A category name cannot hold a comma, semicolon or line break.');
const categoryNames = z.array(categoryName).max(10).default([]).refine(names => new Set(names.map(n => n.toLowerCase())).size === names.length, 'A category is listed twice.');
const MoveArgs = z.strictObject({ ids: messageIds, folder: folderId });
const UpdateMailArgs = z.strictObject({
  ids: messageIds, read: z.boolean().optional(), flag: z.enum(['flag', 'complete', 'clear']).optional(),
  addCategories: categoryNames, removeCategories: categoryNames, importance: z.enum(['low', 'normal', 'high']).optional(),
}).refine(a => a.read !== undefined || a.flag !== undefined || a.importance !== undefined || a.addCategories.length > 0 || a.removeCategories.length > 0,
  'Change at least one thing: read, flag, addCategories, removeCategories or importance.')
  .refine(a => !a.addCategories.some(name => a.removeCategories.some(other => other.toLowerCase() === name.toLowerCase())), 'A category cannot be both added and removed.');
const CreateFolderArgs = z.strictObject({
  name: z.string().trim().min(1).max(120).refine(value => !/[\\/\r\n\t]/.test(value), 'A folder name cannot hold a slash, backslash or line break.'),
  parent: folderId.optional(),
});
const ReadArgs = z.strictObject({ id: messageId, maxChars: z.number().int().min(500).max(20000).default(8000) });
const draftOnly = z.boolean().optional();
const SendArgs = z.strictObject({ to: recipients.min(1), cc: recipients.default([]), subject: line(255), body: z.string().trim().min(1).max(20000), draftOnly })
  .refine(a => a.to.length + a.cc.length <= 20, 'At most 20 recipients.');
const ReplyArgs = z.strictObject({ id: messageId, body: z.string().trim().min(1).max(20000), replyAll: z.boolean().default(false), draftOnly });
const ForwardArgs = z.strictObject({ id: messageId, to: recipients.min(1), cc: recipients.default([]), body: z.string().max(20000).default(''), draftOnly })
  .refine(a => a.to.length + a.cc.length <= 20, 'At most 20 recipients.');
const RespondArgs = z.strictObject({ id: eventId, response: z.enum(['accept', 'tentative', 'decline']), comment: z.string().max(8192).default(''), proposedStart: instant.optional(), proposedEnd: instant.optional(), draftOnly })
  .refine(a => !a.proposedStart === !a.proposedEnd, 'Give both proposedStart and proposedEnd, or neither.')
  .refine(a => !a.proposedStart || a.response !== 'accept', 'A new time can be proposed only with "tentative" or "decline", as in Outlook.')
  .refine(a => !a.proposedStart || Date.parse(a.proposedEnd!) > Date.parse(a.proposedStart), '"proposedEnd" must be after "proposedStart".');
const when = z.union([day, instant]);
const CreateArgs = z.strictObject({
  subject: line(255), start: when, end: when, allDay: z.boolean().default(false), location: z.string().max(2048).default(''), description: z.string().max(8192).default(''),
  attendees: z.array(email).max(50).default([]), onlineMeeting: z.enum(['teams', 'skype']).optional(),
}).refine(a => a.allDay ? a.start.length === 10 && a.end.length === 10 : a.start.length > 10 && a.end.length > 10, 'All-day events take dates (2026-11-17); other events take datetimes.')
  .refine(a => Date.parse(a.end) > Date.parse(a.start), '"end" must be after "start" (for all-day events, the day after the last day).');
const UpdateArgs = z.strictObject({ id: eventId, subject: line(255).optional(), start: when.optional(), end: when.optional(), location: z.string().max(2048).optional(), description: z.string().max(8192).optional() })
  .refine(a => a.subject !== undefined || a.start !== undefined || a.end !== undefined || a.location !== undefined || a.description !== undefined, 'Change at least one field.')
  .refine(a => !a.start || !a.end || Date.parse(a.end) > Date.parse(a.start), '"end" must be after "start".');
const ForwardEventArgs = z.strictObject({ id: eventId, to: recipients.min(1), comment: z.string().max(8192).default('') });

type MailSummary = Omit<z.output<(typeof HyperOutlookValues)['mail.list']>['items'][number], 'at' | 'key'>;
/**
 * A listed message shortened so that one always fits a page on its own: subject, sender, categories and preview are cut
 * (their longest forms, escaped, stay well under the page budget); the id and everything else stay whole.
 */
function trimSummary<M extends MailSummary>(m: M): M {
  return { ...m, subject: clip(m.subject, 200), from: { name: clip(m.from.name, 100), email: clipMiddle(m.from.email, 254) }, preview: '',
    categories: (m.categories ?? []).slice(0, 10).map(name => clip(name, 40)) };
}
const mailOut = (m: MailSummary) => ({
  id: m.id, kind: m.kind, subject: m.subject, from: person(m.from), received: m.received, unread: m.unread, importance: IMPORTANCE[m.importance] ?? 'normal',
  hasAttachments: m.hasAttachments, ...(m.flag && m.flag !== 'none' ? { flag: m.flag } : {}), ...(m.categories?.length ? { categories: m.categories } : {}),
  ...(m.protected ? { protected: 'Private, confidential or encrypted: its text is not shared with bots.' } : m.preview ? { preview: m.preview } : {}),
});
const target = (m: MailSummary) => `\u200E"${isolate(m.subject || '(no subject)')}" from ${isolate(person(m.from))}, ${local(m.received)}`;
const identity = (a: Account) => a.address.toLowerCase();
type Mail = z.output<(typeof HyperOutlookValues)['mail.read']>;
type MailTarget = z.output<(typeof HyperOutlookValues)['mail.targets']>[number];
/**
 * Every message an organizing call acts on, one line each, so the owner sees exactly which mail changes. The sender's
 * address is always shown (in full up to 254 characters, the longest a valid address can be; a longer one keeps its
 * start and its domain); the sender's name, the subject and the folder are shortened, and shortened further when the
 * address is long, so each line stays within `line` characters and a full batch stays one card row the approval store
 * keeps (20,000 characters).
 */
export const HYPER_BOTS_MAIL_CARD_TEXT = { subject: 120, name: 60, folder: 80, address: 254, line: 390 } as const;
/** Text longer than max keeps its start and end around an ellipsis (an address keeps its domain). */
const clipMiddle = (text: string, max: number) => text.length > max ? `${text.slice(0, max - 61)}…${text.slice(-60)}` : text;
function messageLine(t: MailTarget): string {
  const caps = HYPER_BOTS_MAIL_CARD_TEXT;
  const address = clipMiddle(t.from.email, caps.address);
  const when = local(t.received);
  // What is left for the name, subject and folder once the address, the time and the fixed text (marks, quotes,
  // isolates, " from ", " <>", ", in ", up to three ellipses: under 40 characters) are counted.
  const room = caps.line - 40 - address.length - when.length;
  const share = Math.min(1, room / (caps.subject + caps.name + caps.folder));
  const fit = (cap: number) => Math.max(8, Math.floor(cap * share));
  const name = t.from.name.trim() && t.from.name !== t.from.email ? clip(t.from.name.trim(), fit(caps.name)) : '';
  const sender = address ? (name ? `${isolate(name)} <${address}>` : address) : isolate(name || clip(t.from.name, fit(caps.name)));
  return `‎"${isolate(clip(t.subject || '(no subject)', fit(caps.subject)))}" from ${sender}, ${when}, in ${isolate(clip(t.folderPath, fit(caps.folder)))}`;
}
const messagesRow = (targets: MailTarget[]) => targets.length === 1
  ? row('Message', messageLine(targets[0]!), { long: true, id: 'message' })
  : row(`Messages (${targets.length})`, targets.map(messageLine).join('\n'), { long: true, id: 'messages', count: targets.length });
/** What binds an organizing call to the messages its card listed: each one's id, folder and folder path as shown. */
const shownTargets = (targets: MailTarget[]) => targets.map(t => [t.id, t.folder, t.folderPath]);
/** What binds a call to a folder its card named: the folder and the name and path the owner saw. */
const shownFolder = (f: { id: string; name: string; path: string }) => [f.id, f.name, f.path];

/** Every Outlook tool HyperBots offers. Bots get only the ones ticked for them in Bot settings. */
export function hyperBotsOutlookTools(bridge: HyperBotsOutlook, selectedSignature?: (address: string) => Promise<HyperSignature | undefined>): HyperBotsBoundTool[] {
  async function signMail(from: Account, card: HyperBotsCardRow[], binding: unknown[]) {
    const selected = await selectedSignature?.(from.address);
    if (!selected) return { fingerprint: fingerprint(binding), signature: undefined };
    checkOutlookText(selected);
    const signature = hyperSignaturePayload(selected);
    const preview = hyperSignaturePreview(selected);
    card.push(row('Signature', preview, { long: true }));
    return { fingerprint: fingerprint([...binding, preview, signature]), signature };
  }
  const peopleResolver = new HyperPeopleResolver(bridge);
  const header = (id: string) => outlook(bridge, 'mail.read', { id, maxChars: 0 });
  const event = (id: string) => outlook(bridge, 'event.get', { id });
  /** The messages of an organizing call as Outlook has them now, in the order asked; any one missing stops the call. */
  async function mailTargets(ids: string[]): Promise<MailTarget[]> {
    const found = await outlook(bridge, 'mail.targets', { ids });
    if (found.length !== ids.length || found.some((t, i) => t.id.toUpperCase() !== ids[i]!.toUpperCase())) {
      throw new HyperBotsToolError('refused', 'Outlook did not find every one of these messages; nothing was changed. List the messages again.');
    }
    return found;
  }
  const removeEvent = (cancel: boolean) => writeTool({
    name: cancel ? 'outlook_cancel_event' : 'outlook_delete_event', schema: GetArgs,
    targets: a => [a.id],
    description: cancel
      ? 'Cancel one Outlook meeting organized by the owner and notify its attendees. Use an id from outlook_list_events. For appointments without attendees, use outlook_delete_event.'
      : 'Delete one appointment without attendees from the owner’s Outlook calendar. Use an id from outlook_list_events. To cancel a meeting with attendees, use outlook_cancel_event.',
    parameters: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string', description: 'Event id from outlook_list_events' } } },
    summarize: () => cancel ? 'Cancel an Outlook meeting and notify attendees' : 'Delete an Outlook appointment',
    async prepare(a) {
      const [from, e] = await Promise.all([account(bridge), event(a.id)]);
      if (!e.isOrganizer || e.isCancelled || e.recurrenceState === 1) {
        throw new HyperBotsToolError('refused', 'Choose an active appointment or meeting occurrence the owner organizes.');
      }
      if (cancel !== (e.attendeeCount > 0)) {
        throw new HyperBotsToolError('refused', cancel ? 'Delete an appointment without attendees with outlook_delete_event.' : 'Use outlook_cancel_event to notify the attendees.');
      }
      const card = [meetingRow(e.subject, span(e.start, e.end, e.allDay))];
      if (cancel) card.push(...recipientRows(recipientsOf(e, from.address), [], from.address, 'Cancellation goes to'));
      return { ...acting('outlookCalendarAs', from.address), fingerprint: fingerprint(['event-delete', identity(from), e.id, e.lastModified, cancel]), card, account: from, extra: e.lastModified };
    },
    async perform(a, p) {
      await outlook(bridge, 'event.delete', { id: a.id, send: cancel, account: p.account.address, expect: p.extra });
      return { id: a.id, deleted: true, cancellationSent: cancel };
    },
  });
  /** An answerable invitation, from a calendar event id or an invitation message id. */
  async function invitation(id: string): Promise<{ subject: string; when: string; organizer: string; key: unknown[]; expect: string }> {
    if (!id.includes('|')) {
      let mail: Mail | null = null;
      try { mail = await header(id); } catch (error) { if (error instanceof HyperBotsToolError && error.kind === 'transport') throw error; }
      if (mail) {
        if (mail.kind !== 'meeting_request') throw new HyperBotsToolError('refused', 'That message is not a meeting invitation.');
        if (!mail.meeting) throw new HyperBotsToolError('refused', 'This invitation is no longer in your calendar.');
        const meeting = mail.meeting, organizer = meeting.organizer || person(mail.from);
        return { subject: mail.subject, when: span(meeting.start, meeting.end, meeting.allDay), organizer, expect: meeting.lastModified,
          key: [mail.id, meeting.lastModified, meeting.start, meeting.end, organizer, meeting.responseStatus] };
      }
    }
    const e = await event(id);
    if (e.isOrganizer) throw new HyperBotsToolError('refused', 'The owner organizes this meeting, so there is no invitation to answer.');
    return { subject: e.subject, when: span(e.start, e.end, e.allDay), organizer: e.organizer, expect: e.lastModified, key: [e.id, e.lastModified] };
  }

  return [
    hyperBotsOutlookTool(bridge),
    readTool({
      name: 'outlook_get_event', binding: CALENDAR, schema: GetArgs,
      description: 'Read one event from the owner\'s Outlook calendar in full: description, every attendee with their response, join link. Use an id from outlook_list_events.',
      parameters: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string', description: 'Event id from outlook_list_events' } } },
      summarize: () => 'Read one Outlook event in full',
      read: async a => eventOut(await event(a.id), true),
    }),
    removeEvent(false), removeEvent(true),
    writeTool({
      name: 'outlook_create_event', schema: CreateArgs,
      description: 'Create an event in the owner\'s Outlook calendar. With attendees it is a meeting and Outlook sends the invitations. onlineMeeting adds a Teams or Skype for Business meeting link through the Outlook add-in (Skype only where Outlook has the Skype Meeting button).',
      parameters: {
        type: 'object', additionalProperties: false, required: ['subject', 'start', 'end'],
        properties: {
          subject: { type: 'string', maxLength: 255, description: 'Title (one line)' },
          start: { type: 'string', description: 'ISO datetime, e.g. 2026-11-18T10:00:00 (local time unless an offset is given); a date for all-day events' },
          end: { type: 'string', description: 'ISO datetime after start; for all-day events the day after the last day' },
          allDay: { type: 'boolean', description: 'All-day event (default false)' },
          location: { type: 'string', maxLength: 2048 },
          description: { type: 'string', maxLength: 8192, description: 'Plain-text description or agenda' },
          attendees: { type: 'array', maxItems: 50, items: { type: 'string', format: 'email' }, description: 'Email addresses to invite' },
          onlineMeeting: { type: 'string', enum: ['teams', 'skype'], description: 'Add a Microsoft Teams or Skype for Business meeting' },
        },
      },
      summarize: a => `Create ${a.attendees.length ? 'meeting' : 'event'} "${a.subject}", ${span(a.start, a.end, a.allDay)}${a.onlineMeeting === 'teams' ? ' with Teams' : a.onlineMeeting === 'skype' ? ' with Skype' : ''}${a.attendees.length ? `, inviting ${a.attendees.length}` : ''}`,
      async prepare(a) {
        const from = await account(bridge);
        const display = enrichRecipients(bridge, a.attendees);
        const card = [row('Organizer', fromRow(from).value), row('Title', a.subject), row('When', span(a.start, a.end, a.allDay))];
        if (a.location) card.push(row('Location', a.location));
        if (a.onlineMeeting) card.push(row('Online meeting', a.onlineMeeting === 'teams' ? 'Microsoft Teams' : 'Skype for Business'));
        if (a.attendees.length) card.push(...recipientRows(a.attendees, [], from.address, 'Invites', 'Cc', display));
        if (a.description) card.push(row('Description', a.description, { long: true }));
        const where = a.attendees.length ? acting('outlookCalendarInvites', from.address, { count: a.attendees.length }) : acting('outlookCalendarAs', from.address);
        return { ...where, fingerprint: fingerprint(['create', identity(from)]), card, account: from, extra: null };
      },
      async perform(a, p) {
        const created = await outlook(bridge, 'create', {
          subject: a.subject, start: a.start, end: a.end, allDay: a.allDay, location: a.location, body: a.description,
          attendees: a.attendees, send: a.attendees.length > 0, onlineMeeting: a.onlineMeeting ?? null, account: p.account.address,
        });
        return { id: created.id, subject: created.subject, start: created.start, end: created.end, joinUrl: created.joinUrl, invited: a.attendees };
      },
    }),
    writeTool({
      name: 'outlook_update_event', schema: UpdateArgs,
      targets: a => [a.id],
      description: 'Edit a meeting or appointment the owner organizes: title, time, location or description. Give only the fields that change (the description replaces the whole text and loses its formatting, so leave it out unless it must change). Outlook sends the update to its attendees.',
      parameters: {
        type: 'object', additionalProperties: false, required: ['id'],
        properties: {
          id: { type: 'string', description: 'Event id from outlook_list_events' },
          subject: { type: 'string', maxLength: 255 }, start: { type: 'string', description: 'New ISO start (a date for all-day events)' }, end: { type: 'string', description: 'New ISO end' },
          location: { type: 'string', maxLength: 2048 }, description: { type: 'string', maxLength: 8192, description: 'Replaces the whole description' },
        },
      },
      summarize: a => `Edit an Outlook meeting: ${['subject', 'start', 'end', 'location', 'description'].filter(k => a[k as keyof typeof a] !== undefined).join(', ')}`,
      async prepare(a) {
        const [from, e] = await Promise.all([account(bridge), event(a.id)]);
        if (!e.isOrganizer) throw new HyperBotsToolError('refused', 'Only the organizer can edit this meeting; answer the invitation instead.');
        for (const value of [a.start, a.end]) if (value && (value.length === 10) !== e.allDay) throw new HyperBotsToolError('args', e.allDay ? 'This is an all-day event: give dates such as 2026-11-17.' : 'Give datetimes such as 2026-11-17T09:00:00.');
        // Only real changes are written and shown: rewriting an unchanged description would flatten its formatting (a Teams block).
        // Models often resend the description they saw: the whole text, or exactly the preview outlook_list_events gave.
        // Anything else, a shortened text included, is a change.
        const flat = (value: string) => value.replace(/\s+/g, ' ').trim();
        const kept = a.description !== undefined && [flat(e.body), flat(clip(e.body.trim(), 300))].includes(flat(a.description));
        const same = (x: string, y: string) => x.length === 10 ? x === y : Date.parse(x) === Date.parse(y);
        const patch: { subject?: string; start?: string; end?: string; location?: string; body?: string } = {};
        if (a.subject !== undefined && a.subject !== e.subject) patch.subject = a.subject;
        if (a.start !== undefined && !same(a.start, e.start)) patch.start = a.start;
        if (a.end !== undefined && !same(a.end, e.end)) patch.end = a.end;
        if (a.location !== undefined && a.location !== e.location) patch.location = a.location;
        if (a.description !== undefined && !kept) patch.body = a.description;
        if (!Object.keys(patch).length) throw new HyperBotsToolError('args', 'Nothing would change: every given field already has that value.');
        if (patch.body !== undefined && (e.joinUrl || ONLINE.test(e.body))) throw new HyperBotsToolError('args', 'This event\'s description holds its online meeting join details, which a new description would remove. Call outlook_update_event again without the description field (the owner can edit the description in Outlook).');
        const card = [meetingRow(e.subject, span(e.start, e.end, e.allDay))];
        if (patch.subject !== undefined) card.push(row('New title', patch.subject));
        if (patch.start !== undefined || patch.end !== undefined) card.push(row('New time', span(patch.start ?? e.start, patch.end ?? e.end, e.allDay)));
        if (patch.location !== undefined) card.push(row('New location', patch.location || '(none)'));
        if (patch.body !== undefined) card.push(row('New description', patch.body || '(empty)', { long: true }));
        const invited = recipientsOf(e, from.address);
        if (invited.length) {
          const display = enrichRecipients(bridge, invited);
          card.push(...recipientRows(invited, [], from.address, 'Update goes to', 'Cc', display));
        }
        return { ...acting('outlookCalendarAs', from.address), fingerprint: fingerprint(['update', identity(from), e.id, e.lastModified, patch]), card, account: from, extra: { lastModified: e.lastModified, patch } };
      },
      async perform(a, p) {
        const updated = await outlook(bridge, 'update', { id: a.id, expectedLastModified: p.extra.lastModified, patch: p.extra.patch, send: true, account: p.account.address });
        return { id: updated.id, subject: updated.subject, start: updated.start, end: updated.end, updateSentTo: attendeesOf(updated, p.account.address) };
      },
    }),
    writeTool({
      name: 'outlook_forward_event', schema: ForwardEventArgs,
      targets: a => [a.id],
      description: 'Forward a meeting to more people. If the owner organizes it, they are added as attendees and the update goes to everyone; otherwise the original invitation is forwarded (comment is used only then).',
      parameters: {
        type: 'object', additionalProperties: false, required: ['id', 'to'],
        properties: {
          id: { type: 'string', description: 'Event id from outlook_list_events' },
          to: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string', format: 'email' } },
          comment: { type: 'string', maxLength: 8192, description: 'A note above the forwarded invitation' },
        },
      },
      summarize: a => `Forward an Outlook meeting to ${a.to.join(', ')}`,
      async prepare(a) {
        const [from, e] = await Promise.all([account(bridge), event(a.id)]);
        const existing = e.isOrganizer ? recipientsOf(e, from.address) : [];
        const display = enrichRecipients(bridge, [...a.to, ...existing]);
        const card = [fromRow(from), meetingRow(e.subject, span(e.start, e.end, e.allDay)),
          row('How', e.isOrganizer ? `You organize it: adds them as attendees and sends the updated meeting to ${plural(existing.length + a.to.length, 'attendee', true)}.`
            : `Forwards the invitation you received${e.isRecurring ? ' (the whole series)' : ''}; Exchange tells the organizer.`),
          ...(e.isOrganizer ? recipientRows(a.to, existing, from.address, 'Adds', 'Update also goes to', display) : recipientRows(a.to, [], from.address, 'To', 'Cc', display))];
        if (a.comment && !e.isOrganizer) card.push(row('Comment', a.comment, { long: true }));
        return { ...acting('outlookAs', from.address), fingerprint: fingerprint(['forward-event', identity(from), e.id, e.lastModified]), card, account: from, extra: e.lastModified };
      },
      async perform(a, p) {
        const sent = await outlook(bridge, 'event.forward', { id: a.id, to: a.to, comment: a.comment, account: p.account.address, expect: p.extra });
        return { forwarded: sent.mode === 'organizer' ? 'added as attendees; update sent' : 'invitation forwarded', to: sent.to };
      },
    }),
    readTool({
      name: 'outlook_list_messages', binding: MAIL, schema: MailListArgs,
      description: 'List messages in one of the owner\'s Outlook mail folders, newest first: sender, subject, time, flag, categories, a short preview and an id for the other tools. '
        + 'folder is inbox, sent, drafts or a folder id from outlook_list_mail_folders. since/before limit the received time (e.g. the past month; for drafts, the time created, shown as created); '
        + 'when there are more, the result has nextCursor: call again with cursor set to it (same folder and filters) for the next page of the same listing. Each call reads the folder as it is then: '
        + 'while the mail does not change, a continuation goes on without skipping or repeating a message; mail that arrives, moves or changes between calls (including mail just marked read when unreadOnly is set) may or may not appear, '
        + 'so list again from the first page (without cursor) for an up-to-date view. A page can stop early with a note saying why; its nextCursor goes on from there. '
        + 'A listing that cannot make progress fails with an error (one second holding more mail than one call can look through, a stretch Outlook gives no time for where a page looks for its start, '
        + 'or the hour repeated when clocks go back can cause it); that does not mean there is no more mail: narrow since/before and list again from the first page. '
        + 'Outlook sorts the folder by time and each page finds where to start in that order, so since/before and the cursor never depend on how Outlook reads dates; they are compared exactly in UTC. '
        + 'Moving a message gives it a new id. To sort through many messages, set preview false. Reading never marks mail as read.',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          folder: { type: 'string', description: 'inbox (default), sent, drafts, or a folder id from outlook_list_mail_folders' },
          unreadOnly: { type: 'boolean', description: 'Only unread messages (default false)' },
          since: { type: 'string', description: 'Only messages received (drafts: created) at or after this ISO datetime, in whole seconds' },
          before: { type: 'string', description: 'Only messages received (drafts: created) before this ISO datetime, in whole seconds' },
          from: { type: 'string', maxLength: 100, description: 'Filter in Outlook by exact SMTP address or sender name. Multiple name words match in either order. In Hebrew remove the attached from prefix מ, keeping the full name.' },
          subject: { type: 'string', maxLength: 100, description: 'Subject contains this text' },
          cursor: { type: 'string', maxLength: 4096, description: 'The nextCursor of the previous page, unchanged; leave out for the newest messages' },
          max: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum messages (default 10)' },
          preview: { type: 'boolean', description: 'Include a short preview of each message\'s text (default true)' },
        },
      },
      summarize: a => `List Outlook ${['inbox', 'sent', 'drafts'].includes(a.folder) ? a.folder : 'mail folder'}${a.unreadOnly ? ' (unread)' : ''}${a.from ? ` from "${a.from}"` : ''}${a.subject ? ` about "${a.subject}"` : ''}${a.since ? ` since ${utcText(a.since)}` : ''}${a.before ? ` before ${utcText(a.before)}` : ''} (up to ${a.max}${a.cursor ? ', next page' : ''})`,
      // A folder given by id is named on the card by its path, looked up as the listing looks it up (left-out folders are refused).
      async bind(a) {
        if (['inbox', 'sent', 'drafts'].includes(a.folder ?? 'inbox')) return null;
        const folder = await outlook(bridge, 'mail.folder', { id: a.folder });
        return { ...MAIL, fingerprint: fingerprint(['mail-list', shownFolder(folder)]), card: [row('Folder', `‎${isolate(folder.path)}`, { id: 'folder' })] };
      },
      async read(a) {
        // An approval stored before mail was paged by cursor runs with its stored arguments: a later page asked for by
        // offset would otherwise quietly come back as the first page.
        const offset = (a as { offset?: unknown }).offset;
        if (offset !== undefined && offset !== 0) throw new HyperBotsToolError('refused', STALE_OFFSET);
        // Its cursor was parsed when it was stored: one from an earlier version (version 2 held { at, keys }) never went
        // through today's parser, so it is refused the way that parser refuses an old cursor.
        if (a.cursor != null && !HyperOutlookMailCursor.safeParse(a.cursor).success) throw new HyperBotsToolError('refused', OLD_CURSOR);
        // Stored arguments of an approval from an earlier version can lack fields added since: they get the defaults here.
        const page = await outlook(bridge, 'mail.list', { folder: a.folder ?? 'inbox', unreadOnly: a.unreadOnly ?? false, since: a.since ?? null, before: a.before ?? null,
          from: a.from ?? '', subject: a.subject ?? '', after: a.cursor ?? null, max: a.max ?? 10, preview: a.preview ?? true });
        // A page capped before it got past the cursor has nothing to continue from: an error, never an empty result.
        if (page.capped && !page.scan) throw new HyperBotsToolError('refused', page.cappedBy === 'time'
          ? 'Outlook could not finish a first result within this page’s time limit. Narrow the sender, subject or date range and retry. No result was established.' : MAIL_STUCK);
        // A page continues right after the last message it returns: pages follow newest second first and, within a
        // second, the message key, so the cursor is that message's second and the key the script sorted it by. A page too
        // long to store is shortened here, never by dropping mail the cursor would then pass over; a single message too
        // long on its own keeps its id and the cursor whole and has its other text shortened.
        const build = (kept: number, trim = false) => {
          const items = page.items.slice(0, kept), cut = kept < page.items.length;
          let next: MailCursor | null = null;
          const notes: string[] = [];
          if ((page.more || cut) && items.length) {
            const last = items.at(-1)!;
            next = { at: last.at, key: last.key };
            if (cut) notes.push('Fewer messages than asked were returned to keep the result short; nextCursor continues right after the last one.');
            else if (page.busy) notes.push(MAIL_BUSY);
          } else if (page.capped) {
            next = page.scan;
            notes.push(page.cappedBy === 'time' ? 'Outlook stopped this page before timing out. Continue with nextCursor and the same filters, even if this page is empty.' : page.cappedBy === 'check' ? MAIL_CHECKED : MAIL_LOOKED);
          }
          if (!items.length && !next && !a.cursor && a.from && !a.from.includes('@')) {
            notes.push('No sender name matched these filters. A directory may list this person in another language. If available, use outlook_search_people and retry with the verified email address. Ask the owner to choose if several people match.');
          }
          if (page.unreadable) {
            notes.push(`Outlook gave no ${page.byCreation ? 'creation' : 'received'} time for ${plural(page.unreadable, 'message')} in this stretch of the folder, so ${page.unreadable === 1 ? 'it was' : 'they were'} left out; the owner can find ${page.unreadable === 1 ? 'it' : 'them'} in Outlook.`);
          }
          if (page.unusable) {
            notes.push(`${plural(page.unusable, 'matching message')} in this stretch of the folder ${page.unusable === 1 ? 'has' : 'have'} an id these tools cannot use (Outlook gave none, or one that is not hex or is longer than 2,048 characters), so ${page.unusable === 1 ? 'it was' : 'they were'} left out; the owner can find ${page.unusable === 1 ? 'it' : 'them'} in Outlook.`);
          }
          const shown = (m: (typeof items)[number]) => {
            const out = mailOut(trim ? trimSummary(m) : m);
            return { ...(page.byCreation ? { ...out, created: m.at } : out), ...(trim ? { trimmed: MAIL_TRIMMED } : {}) };
          };
          return { messages: items.map(shown), ...(next ? { nextCursor: hyperBotsMailCursorText(next) } : {}), ...(notes.length ? { note: notes.join(' ') } : {}) };
        };
        const fits = (value: unknown) => JSON.stringify(value).length <= MAIL_PAGE_BUDGET;
        let kept = page.items.length, result = build(kept);
        while (kept > 1 && !fits(result)) result = build(--kept);
        if (!fits(result)) result = build(kept, true);
        return result;
      },
    }),
    readTool({
      name: 'outlook_list_mail_folders', binding: MAIL, schema: FolderListArgs,
      description: 'List the owner\'s Outlook mail folders (Inbox and its subfolders, Archive and other folders of the mailbox) with each folder\'s id, path, message count and unread count. '
        + 'Use the ids with outlook_list_messages, outlook_move_messages and outlook_create_mail_folder. Mail cannot be moved into folders marked moveInto false. '
        + 'When the result has nextOffset, call again with offset set to it for the rest. Organizing mail: list folders, read a page of messages, tell the owner your plan, then move, flag or categorize in batches.',
      parameters: { type: 'object', additionalProperties: false, properties: { offset: { type: 'integer', minimum: 0, maximum: 300, description: 'The nextOffset of the previous call; leave out for the first folders' } } },
      summarize: a => (a.offset ?? 0) ? 'List more Outlook mail folders' : 'List Outlook mail folders',
      async read(a) {
        const found = await outlook(bridge, 'mail.folders', undefined);
        const all = found.folders.map(f => ({ id: f.id, path: f.path, ...(f.kind !== 'folder' ? { kind: f.kind } : {}), messages: f.items, unread: f.unread, ...(f.moveInto ? {} : { moveInto: false }) }));
        // A list too long to store is cut here into pages, never shortened by dropping folders the bot could not reach again.
        const offset = Math.min(a.offset ?? 0, all.length);
        const build = (kept: number) => {
          const more = offset + kept < all.length;
          const note = [more ? 'More folders follow: call again with offset set to nextOffset.' : '', found.truncated && !more ? 'Not every folder is listed: the list stops at 300 folders and at 8 levels deep.' : ''].filter(Boolean).join(' ');
          return { folders: all.slice(offset, offset + kept), ...(more ? { nextOffset: offset + kept } : {}), ...(note ? { note } : {}) };
        };
        let kept = all.length - offset, result = build(kept);
        while (kept > 1 && JSON.stringify(result).length > MAIL_PAGE_BUDGET) result = build(--kept);
        return result;
      },
    }),
    readTool({
      name: 'outlook_list_categories', binding: MAIL, schema: z.strictObject({}),
      description: 'List the owner\'s Outlook category names, to reuse them with outlook_update_messages instead of creating near-duplicates.',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      summarize: () => 'List Outlook categories',
      async read() { return { categories: (await outlook(bridge, 'mail.categories', undefined)).map(c => c.name) }; },
    }),
    writeTool({
      name: 'outlook_move_messages', schema: MoveArgs, targets: a => [...a.ids, a.folder],
      description: `Move up to ${HYPER_BOTS_MAIL_BATCH} Outlook messages into one mail folder (a folder id from outlook_list_mail_folders or outlook_create_mail_folder, Archive included). `
        + `Group the messages by destination folder and send each group in calls of up to ${HYPER_BOTS_MAIL_BATCH} messages. Moved messages get new ids: use the ids this returns for any later change. `
        + 'When the new ids do not fit in the result, or Outlook cannot return one, those messages are given by previousId alone: list the destination folder (outlook_list_messages) to get their new ids. '
        + 'A new id longer than 2,048 characters cannot be used by these tools at all, so such a message is left out of that listing too (its note says how many). Never deletes mail.',
      parameters: {
        type: 'object', additionalProperties: false, required: ['ids', 'folder'],
        properties: {
          ids: { type: 'array', minItems: 1, maxItems: HYPER_BOTS_MAIL_BATCH, items: { type: 'string' }, description: 'Message ids from outlook_list_messages' },
          folder: { type: 'string', description: 'Destination folder id from outlook_list_mail_folders' },
        },
      },
      summarize: a => `Move ${plural(a.ids.length, 'Outlook message')} to another mail folder`,
      async prepare(a) {
        const [from, folder, targets] = await Promise.all([account(bridge), outlook(bridge, 'mail.folder', { id: a.folder }), mailTargets(a.ids)]);
        if (!folder.moveInto) throw new HyperBotsToolError('refused', 'Mail cannot be moved into Sent Items or Drafts.');
        const already = targets.filter(t => t.folder === folder.id);
        if (already.length) throw new HyperBotsToolError('args', `${plural(already.length, 'message')} ${already.length === 1 ? 'is' : 'are'} already in ${folder.path}; leave ${already.length === 1 ? 'it' : 'them'} out.`);
        return { ...acting('outlookFolderAs', from.address, { folder: folder.path }),
          fingerprint: fingerprint(['mail-move', identity(from), shownFolder(folder), shownTargets(targets)]),
          card: [row('Move to', `‎${isolate(folder.path)}`, { id: 'move-to' }), messagesRow(targets)], account: from, extra: { folder, expect: targets.map(t => t.folder), expectPaths: targets.map(t => t.folderPath) } };
      },
      async perform(a, p) {
        const ids = batchIds(a.ids);
        const done = await outlook(bridge, 'mail.move', { ids, folder: p.extra.folder.id, folderPath: p.extra.folder.path, expect: p.extra.expect, expectPaths: p.extra.expectPaths, account: p.account.address });
        // Each error text appears once, with the ids it applies to, so a full batch of the longest ids always fits. Every
        // confirmed move is always reported: with its new id when Outlook gave one and the result has room, otherwise by its
        // old id alone, with a note to list the destination folder for the new ids.
        const missing = done.moved.some(m => m.newId === null);
        return fitErrors((max, full) => ({ movedTo: clipMiddle(p.extra.folder.path, 300),
          moved: done.moved.map(m => full && m.newId !== null ? { id: m.newId, previousId: m.id } : { previousId: m.id }),
          ...(done.failed.length ? { notMoved: byError(done.failed, max) } : {}),
          ...(done.uncertain.length ? { mayHaveMoved: { byError: byError(done.uncertain, max), note: UNCERTAIN_MOVE } } : {}),
          ...(!done.moved.length || (full && !missing) ? { note: 'Moved messages have new ids; use these ids for further changes.' }
            : { folder: p.extra.folder.id, note: (full ? 'Moved messages have new ids; use the ids given here for further changes. Outlook could not return the new id of those given by previousId alone. '
              : 'These messages were moved and have new ids, left out to keep this result short. ') + LIST_DESTINATION }) }));
      },
    }),
    writeTool({
      name: 'outlook_create_mail_folder', schema: CreateFolderArgs, targets: a => a.parent ? [a.parent] : [],
      description: 'Create a mail folder under Inbox (default) or under another folder id from outlook_list_mail_folders. Refused when that folder already has a subfolder with the name; then use the existing folder.',
      parameters: {
        type: 'object', additionalProperties: false, required: ['name'],
        properties: {
          name: { type: 'string', maxLength: 120, description: 'Folder name (one line, no slashes)' },
          parent: { type: 'string', description: 'Folder id from outlook_list_mail_folders to create it in (default Inbox)' },
        },
      },
      summarize: a => `Create Outlook mail folder "${a.name}"`,
      async prepare(a) {
        const [from, parent, all] = await Promise.all([account(bridge), outlook(bridge, 'mail.folder', { id: a.parent ?? 'inbox' }), outlook(bridge, 'mail.folders', undefined)]);
        if (!parent.moveInto) throw new HyperBotsToolError('refused', 'Folders cannot be created in Sent Items or Drafts.');
        const path = `${parent.path}/${a.name}`;
        if (all.folders.some(f => f.path.toLowerCase() === path.toLowerCase())) {
          throw new HyperBotsToolError('args', `A folder named "${a.name}" already exists in ${parent.path}; use that folder (its id is in outlook_list_mail_folders) instead of creating another.`);
        }
        return { ...acting('outlookMailAs', from.address), fingerprint: fingerprint(['mail-folder-create', identity(from), shownFolder(parent), a.name.toLowerCase()]),
          card: [row('In folder', `‎${isolate(parent.path)}`), row('New folder', a.name)], account: from, extra: parent };
      },
      async perform(a, p) {
        const created = await outlook(bridge, 'mail.createFolder', { parent: p.extra.id, parentPath: p.extra.path, name: a.name, account: p.account.address });
        return { id: created.id, path: created.path, created: true };
      },
    }),
    writeTool({
      name: 'outlook_update_messages', schema: UpdateMailArgs, targets: a => a.ids,
      description: `Mark up to ${HYPER_BOTS_MAIL_BATCH} Outlook messages: read or unread, follow-up flag (flag, complete, clear), categories (add or remove the owner's category names; `
        + 'a new name is added to the owner\'s categories) and importance. Give only what changes; one call applies the same change to every message, so group the messages by change and send each group in calls of up to ' + HYPER_BOTS_MAIL_BATCH + ' messages. Only mail messages take a flag, '
        + 'not meeting invitations or responses; complete marks an existing flag complete and is refused for a message without a flag (flag it first); a message whose flag already is as asked keeps its flag and due date. Never deletes or moves mail.',
      parameters: {
        type: 'object', additionalProperties: false, required: ['ids'],
        properties: {
          ids: { type: 'array', minItems: 1, maxItems: HYPER_BOTS_MAIL_BATCH, items: { type: 'string' }, description: 'Message ids from outlook_list_messages' },
          read: { type: 'boolean', description: 'true marks as read, false as unread' },
          flag: { type: 'string', enum: ['flag', 'complete', 'clear'], description: 'Flag for follow-up, mark the flag complete, or clear it' },
          addCategories: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 100 }, description: 'Category names to add (see outlook_list_categories)' },
          removeCategories: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 100 }, description: 'Category names to remove' },
          importance: { type: 'string', enum: ['low', 'normal', 'high'] },
        },
      },
      summarize: a => `Mark ${plural(a.ids.length, 'Outlook message')}: ${[a.read !== undefined ? (a.read ? 'read' : 'unread') : '', a.flag ? `flag ${a.flag}` : '',
        a.addCategories.length ? `add ${a.addCategories.join(', ')}` : '', a.removeCategories.length ? `remove ${a.removeCategories.join(', ')}` : '', a.importance ? `${a.importance} importance` : ''].filter(Boolean).join('; ')}`,
      async prepare(a) {
        const [from, targets, known] = await Promise.all([account(bridge), mailTargets(a.ids), a.addCategories.length ? outlook(bridge, 'mail.categories', undefined) : Promise.resolve([])]);
        const has = (names: readonly string[], name: string) => names.some(other => other.toLowerCase() === name.toLowerCase());
        const flagged = { flag: 'flagged', complete: 'complete', clear: 'none' } as const;
        const changes = (t: MailTarget) => (a.read !== undefined && t.unread === a.read) || (a.importance !== undefined && t.importance !== IMPORTANCE.indexOf(a.importance))
          || (a.flag !== undefined && t.flag !== flagged[a.flag]) || a.addCategories.some(name => !has(t.categories, name)) || a.removeCategories.some(name => has(t.categories, name));
        if (!targets.some(changes)) throw new HyperBotsToolError('args', 'Nothing would change: these messages already look like that.');
        // Outlook flags mail messages only: a meeting invitation or response in the batch would stop the call halfway.
        const unflaggable = a.flag ? targets.filter(t => t.kind !== 'mail' && t.flag !== flagged[a.flag!]) : [];
        if (unflaggable.length) {
          throw new HyperBotsToolError('args', `Only mail messages take a follow-up flag; leave out ${unflaggable.map(t => `"${clip(t.subject || '(no subject)', 60)}" (${t.kind.replace('_', ' ')})`).join(', ')}, or flag the rest without them.`);
        }
        // Outlook completes only a flag that is set; the script refuses the rest before anything changes.
        const unflagged = a.flag === 'complete' ? targets.filter(t => t.kind === 'mail' && t.flag === 'none') : [];
        if (unflagged.length) {
          throw new HyperBotsToolError('args', `Only a flagged message can be marked complete; ${unflagged.map(t => `"${clip(t.subject || '(no subject)', 60)}"`).join(', ')} ${unflagged.length === 1 ? 'has' : 'have'} no flag. Flag ${unflagged.length === 1 ? 'it' : 'them'} first, or leave ${unflagged.length === 1 ? 'it' : 'them'} out.`);
        }
        const card: HyperBotsCardRow[] = [];
        if (a.read !== undefined) card.push(row('Mark as', a.read ? 'Read' : 'Unread'));
        if (a.flag) {
          // A message whose flag already is as asked is left alone: flagging again would clear its due date.
          const kept = targets.filter(t => t.flag === flagged[a.flag!]).length;
          const keep = { flag: 'already flagged keep their flag and due date', complete: 'already complete stay as they are', clear: 'without a flag stay as they are' }[a.flag];
          card.push(row('Flag', { flag: 'Flag for follow-up', complete: 'Mark the flag complete', clear: 'Clear the flag' }[a.flag] + (kept ? ` (${kept} ${keep})` : '')));
        }
        const names = known.map(c => c.name);
        // Names not in the owner's category list are created; the approval binds which ones, so a category deleted while
        // the card waits is never created without the card having said so.
        const created = a.addCategories.filter(name => !has(names, name));
        if (a.addCategories.length) card.push(row('Add categories', a.addCategories.map(name => has(names, name) ? name : `${name} (new: added to your Outlook categories)`).join(', ')));
        if (a.removeCategories.length) card.push(row('Remove categories', a.removeCategories.join(', ')));
        if (a.importance) card.push(row('Importance', a.importance[0]!.toUpperCase() + a.importance.slice(1)));
        card.push(messagesRow(targets));
        const sorted = (list: string[]) => list.map(name => name.toLowerCase()).sort();
        return { ...acting('outlookMailAs', from.address),
          fingerprint: fingerprint(['mail-update', identity(from), shownTargets(targets), a.flag ? targets.map(t => t.flag) : null, a.read ?? null, a.flag ?? null,
            sorted(a.addCategories), sorted(created), sorted(a.removeCategories), a.importance ?? null]),
          card, account: from, extra: { expect: targets.map(t => t.folder), expectPaths: targets.map(t => t.folderPath), create: created } };
      },
      async perform(a, p) {
        const ids = batchIds(a.ids);
        const done = await outlook(bridge, 'mail.update', { ids, expect: p.extra.expect, expectPaths: p.extra.expectPaths, account: p.account.address, read: a.read ?? null, flag: a.flag ?? null,
          addCategories: a.addCategories, removeCategories: a.removeCategories, createCategories: p.extra.create, importance: a.importance ? IMPORTANCE.indexOf(a.importance) : null });
        const kept = { flag: 'Already flagged: their flags and due dates were left as they were.', complete: 'Their flags were already complete.', clear: 'They had no flag.' };
        // Every id here is one the call was given, so with errors shortened or left out the result always fits whole.
        return fitErrors(max => ({ updated: done.updated.length, ...(done.failed.length ? { notUpdated: byError(done.failed, max) } : {}),
          ...(done.uncertain.length ? { mayHaveUpdated: { byError: byError(done.uncertain, max), note: UNCERTAIN_UPDATE } } : {}),
          ...(done.flagKept.length && a.flag ? { flagLeftAsIs: { ids: done.flagKept, note: kept[a.flag] } } : {}) }));
      },
    }),
    readTool({
      name: 'outlook_read_message', binding: MAIL, schema: ReadArgs,
      description: 'Read one Outlook message in full: plain-text body, recipients, attachment names, and the meeting details when it is an invitation. Does not mark it as read. Use an id from outlook_list_messages.',
      parameters: {
        type: 'object', additionalProperties: false, required: ['id'],
        properties: { id: { type: 'string', description: 'Message id from outlook_list_messages' }, maxChars: { type: 'integer', minimum: 500, maximum: 20000, description: 'Body length limit (default 8000)' } },
      },
      summarize: () => 'Read one Outlook message',
      // The card names the message (subject, sender, folder), found the way the read finds it: one in a left-out folder
      // (Deleted Items, Junk Email, Outbox, Conflicts, Sync Issues, RSS Feeds, hidden folders or below them) is refused.
      async bind(a) {
        const [t] = await mailTargets([a.id]);
        return { ...MAIL, fingerprint: fingerprint(['mail-read', shownTargets([t!])]), card: [
          row('Subject', t!.subject || '(no subject)', { id: 'subject' }), row('From', person(t!.from), { id: 'from' }),
          row('Received', local(t!.received), { id: 'received' }), row('Folder', `‎${isolate(t!.folderPath)}`, { id: 'folder' }),
        ] };
      },
      async read(a) {
        const m = await outlook(bridge, 'mail.read', { id: a.id, maxChars: a.maxChars });
        const replyTo = m.replyTo.map(person).filter(x => x !== person(m.from));
        return {
          ...mailOut(m), preview: undefined, to: m.to.map(person), cc: m.cc.map(person), ...(m.toCount + m.ccCount > m.to.length + m.cc.length ? { recipientCount: m.toCount + m.ccCount } : {}),
          ...(replyTo.length ? { replyTo } : {}), ...(m.protected ? {} : { body: m.body, ...(m.bodyTruncated ? { bodyTruncated: true } : {}) }),
          attachments: m.attachments,
          ...(m.meeting ? { meeting: { start: m.meeting.start, end: m.meeting.end, allDay: m.meeting.allDay, location: m.meeting.location || null, organizer: m.meeting.organizer, myResponse: response(m.meeting.responseStatus), isRecurring: m.meeting.isRecurring, eventId: m.meeting.eventId } } : {}),
        };
      },
    }),
    writeTool({
      name: 'outlook_delete_message', schema: z.strictObject({ id: messageId }), targets: a => [a.id],
      description: 'Move one Outlook message from the owner’s Inbox, Sent Items or Drafts to Deleted Items. Use an id returned by outlook_list_messages.',
      parameters: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string', description: 'Message id from outlook_list_messages' } } },
      summarize: () => 'Move an Outlook message to Deleted Items',
      async prepare(a) {
        const [from, m] = await Promise.all([account(bridge), outlook(bridge, 'mail.deleteTarget', { id: a.id })]);
        return { ...acting('outlookDeletedAs', from.address),
          fingerprint: fingerprint(['mail-delete', identity(from), a.id, m.folder, m.lastModified]),
          card: [row('Subject', m.subject || '(no subject)'), row('Sender', person(m.from))], account: from, extra: m };
      },
      async perform(a, p) {
        await outlook(bridge, 'mail.delete', { id: a.id, folder: p.extra.folder, account: p.account.address, expect: p.extra.lastModified });
        return { id: a.id, movedTo: 'Deleted Items' };
      },
    }),
    readTool({
      name: 'outlook_search_people', binding: DIRECTORY, schema: PeopleSearchArgs,
      description: 'Search the company employee directory (Active Directory) and classic Outlook contacts/GAL by name or email (supports English and Hebrew) to find verified email addresses before scheduling meetings or sending emails.',
      parameters: {
        type: 'object', additionalProperties: false, required: ['query'],
        properties: {
          query: { type: 'string', minLength: 2, maxLength: 128, description: 'Person name (English or Hebrew) or email address to look up' },
          limit: { type: 'integer', minimum: 1, maximum: 20, description: 'Maximum matches to return (default 10)' },
        },
      },
      summarize: a => `Search directory & Outlook people for "${a.query}"`,
      async read(a) {
        const { ranked, error } = await peopleResolver.search(a.query, a.limit);
        if (!ranked.length && error) throw new HyperBotsToolError('refused', error);
        return ranked.map(({ person: p }) => ({
          name: p.name, email: p.email,
          ...(p.title ? { title: p.title } : {}),
          ...(p.department ? { department: p.department } : {}),
          ...(p.office ? { office: p.office } : {}),
          ...(p.company ? { company: p.company } : {}),
          source: p.source,
        }));
      },
    }),
    writeTool({
      name: 'outlook_send_message', schema: SendArgs, delivery: true,
      description: 'Write a new plain-text email from the owner\'s Outlook account. Omit signatures, which HyperTask handles. Use draftOnly for drafts. Email addresses only; no attachments.',
      parameters: {
        type: 'object', additionalProperties: false, required: ['to', 'subject', 'body'],
        properties: {
          to: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string', format: 'email' } },
          cc: { type: 'array', maxItems: 20, items: { type: 'string', format: 'email' } },
          subject: { type: 'string', maxLength: 255, description: 'One line' },
          body: { type: 'string', maxLength: 20000, description: 'Plain text' },
        },
      },
      summarize: a => `Email ${a.to.join(', ')}: "${a.subject}"`,
      async prepare(a) {
        const from = await account(bridge);
        const display = enrichRecipients(bridge, [...a.to, ...a.cc]);
        const card = [fromRow(from), ...recipientRows(a.to, a.cc, from.address, 'To', 'Cc', display), row('Subject', a.subject), row('Message', a.body, { long: true })];
        const { fingerprint, signature } = await signMail(from, card, ['send', identity(from)]);
        return { ...acting('outlookMailAs', from.address), fingerprint, card, account: from, extra: { signature } };
      },
      async perform(a, p, delivery) {
        const done = await outlook(bridge, 'mail.send', { to: a.to, cc: a.cc, subject: a.subject, body: a.body, delivery, account: p.account.address, ...p.extra });
        return { result: delivery === 'draft' ? 'Saved in Outlook Drafts; the owner will send it from Outlook.' : 'Sent.', ...done };
      },
    }),
    writeTool({
      name: 'outlook_reply_message', schema: ReplyArgs, delivery: true,
      targets: a => [a.id],
      description: 'Reply (or reply all) to an Outlook message. Your plain text goes above the quoted original. Omit signatures, which HyperTask handles.',
      parameters: {
        type: 'object', additionalProperties: false, required: ['id', 'body'],
        properties: { id: { type: 'string', description: 'Message id from outlook_list_messages' }, body: { type: 'string', maxLength: 20000, description: 'Plain-text reply' }, replyAll: { type: 'boolean', description: 'Reply to everyone (default false)' } },
      },
      summarize: a => a.replyAll ? 'Reply all to an Outlook message' : 'Reply to an Outlook message',
      async prepare(a) {
        // The recipients are the ones Outlook's own Reply / Reply All gives (Reply-To included), and the reply is sent only to them.
        const [from, m, to] = await Promise.all([account(bridge), header(a.id), outlook(bridge, 'mail.recipients', { id: a.id, replyAll: a.replyAll })]);
        if (!m.version) throw new HyperBotsToolError('refused', UNREADABLE);
        const display = enrichRecipients(bridge, [...to.to, ...to.cc]);
        const card = [fromRow(from), row(a.replyAll ? 'Reply all to' : 'Reply to', target(m)), ...recipientRows(to.to, to.cc, from.address, 'To', 'Cc', display), row('Message', a.body, { long: true })];
        const recipients = [...to.to, ...to.cc].map(x => x.toLowerCase()).sort();
        const { fingerprint, signature } = await signMail(from, card, ['reply', identity(from), m.id, m.version, a.replyAll, recipients]);
        return { ...acting('outlookMailAs', from.address), fingerprint, card, account: from, extra: { expect: [...to.to, ...to.cc], version: m.version, signature } };
      },
      async perform(a, p, delivery) {
        const done = await outlook(bridge, 'mail.reply', { id: a.id, replyAll: a.replyAll, body: a.body, delivery, account: p.account.address, ...p.extra });
        return { result: delivery === 'draft' ? 'Saved in Outlook Drafts; the owner will send it from Outlook.' : 'Sent.', ...done };
      },
    }),
    writeTool({
      name: 'outlook_forward_message', schema: ForwardArgs, delivery: true,
      targets: a => [a.id],
      description: 'Forward an Outlook message (with its attachments) to new recipients, with an optional note above it. Omit signatures, which HyperTask handles. Forwarding an invitation forwards the meeting.',
      parameters: {
        type: 'object', additionalProperties: false, required: ['id', 'to'],
        properties: {
          id: { type: 'string', description: 'Message id from outlook_list_messages' },
          to: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string', format: 'email' } },
          cc: { type: 'array', maxItems: 20, items: { type: 'string', format: 'email' } },
          body: { type: 'string', maxLength: 20000, description: 'Plain-text note above the forwarded message' },
        },
      },
      summarize: a => `Forward an Outlook message to ${a.to.join(', ')}`,
      async prepare(a) {
        const [from, m] = await Promise.all([account(bridge), header(a.id)]);
        const display = enrichRecipients(bridge, [...a.to, ...a.cc]);
        if (!m.version) throw new HyperBotsToolError('refused', UNREADABLE);
        const card = [fromRow(from), row(m.kind === 'meeting_request' ? 'Forwarding invitation' : 'Forwarding', target(m)), ...recipientRows(a.to, a.cc, from.address, 'To', 'Cc', display)];
        if (m.hasAttachments) card.push(row('Attachments', 'Its attachments are forwarded too', { tone: 'warning' }));
        if (a.body) card.push(row('Note', a.body, { long: true }));
        const { fingerprint, signature } = await signMail(from, card, ['forward', identity(from), m.id, m.version]);
        return { ...acting('outlookMailAs', from.address), fingerprint, card, account: from, extra: { version: m.version, signature } };
      },
      async perform(a, p, delivery) {
        const done = await outlook(bridge, 'mail.forward', { id: a.id, to: a.to, cc: a.cc, body: a.body, delivery, account: p.account.address, ...p.extra });
        return { result: delivery === 'draft' ? 'Saved in Outlook Drafts; the owner will send it from Outlook.' : 'Sent.', ...done };
      },
    }),
    writeTool({
      name: 'outlook_respond_meeting', schema: RespondArgs, delivery: true,
      targets: a => [a.id],
      description: 'Answer a meeting invitation: accept, tentative or decline, with an optional comment. With tentative or decline you may propose a new time (proposedStart and proposedEnd). Takes an invitation message id (outlook_list_messages) or a calendar event id (outlook_list_events).',
      parameters: {
        type: 'object', additionalProperties: false, required: ['id', 'response'],
        properties: {
          id: { type: 'string', description: 'Invitation message id or calendar event id' },
          response: { type: 'string', enum: ['accept', 'tentative', 'decline'] },
          comment: { type: 'string', maxLength: 8192, description: 'Plain-text note to the organizer' },
          proposedStart: { type: 'string', description: 'Proposed new start, ISO datetime (tentative or decline only)' },
          proposedEnd: { type: 'string', description: 'Proposed new end, ISO datetime' },
        },
      },
      summarize: a => `${a.response === 'accept' ? 'Accept' : a.response === 'tentative' ? 'Tentatively accept' : 'Decline'} a meeting invitation${a.proposedStart ? ' and propose a new time' : ''}`,
      async prepare(a) {
        const [from, m] = await Promise.all([account(bridge), invitation(a.id)]);
        const answer = a.response === 'accept' ? 'Accept' : a.response === 'tentative' ? 'Tentative' : 'Decline';
        const card = [fromRow(from), meetingRow(m.subject, m.when), row('Organizer', m.organizer), row('Answer', answer)];
        if (a.proposedStart && a.proposedEnd) card.push(row('Proposed new time', span(a.proposedStart, a.proposedEnd, false)));
        if (a.comment) card.push(row('Comment', a.comment, { long: true }));
        return { ...acting('outlookAs', from.address), fingerprint: fingerprint(['respond', identity(from), ...m.key]), card, account: from, extra: m.expect };
      },
      async perform(a, p, delivery) {
        const done = await outlook(bridge, 'meeting.respond', {
          id: a.id, response: a.response, comment: a.comment, delivery, account: p.account.address, expect: p.extra,
          proposed: a.proposedStart && a.proposedEnd ? { start: a.proposedStart, end: a.proposedEnd } : null,
        });
        return { result: delivery === 'draft' ? 'The answer is saved in Outlook Drafts; the owner will send it.' : 'Answer sent to the organizer.', ...done };
      },
    }),
  ];
}
