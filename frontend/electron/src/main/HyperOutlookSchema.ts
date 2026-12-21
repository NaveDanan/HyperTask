import { z } from 'zod';
import { HyperOutlookColorIds } from '@shared/HyperOutlookColor';
const instant = z.iso.datetime({ offset: true });
const date = z.iso.date();
const dateTime = z.union([instant, date]);
const id = z.string().regex(/^[A-Fa-f0-9]+(?:\|\d{4}-\d{2}-\d{2}T[\d:.]+Z)?$/).max(2048);
// A mail or meeting message: an Outlook EntryID in the default store.
const entry = z.string().regex(/^[A-Fa-f0-9]{2,2048}$/);
const email = z.email().max(320);
const recipients = z.array(email).max(20);
const delivery = z.enum(['send', 'draft']);
// Constructed from a local, account-bound signature in main. Never a renderer or model argument.
const signature = z.strictObject({
  text: z.string().max(5000), html: z.string().max(1024 * 1024),
  images: z.array(z.strictObject({ cid: z.string().regex(/^hyper-[0-9a-f-]+-\d@signature$/), mime: z.enum(['image/png', 'image/jpeg']), data: z.base64().max(350000) })).max(4),
}).optional();
// A message's content hash (HyperOutlookScript Hyper-MailVersion): a reply or forward is approved for this content only.
const version = z.string().regex(/^[0-9A-F]{64}$/);
const content = z.strictObject({ subject: z.string().trim().min(1).max(255), start: dateTime, end: dateTime, allDay: z.boolean(), location: z.string().max(2048), body: z.string().max(8192) });
// Colour is an id from HyperOutlookColors; null clears it. The bridge turns it into the Outlook category write.
const fields = content.extend({ color: z.enum(HyperOutlookColorIds).nullable().optional() });
function dates(value: { start: string; end: string; allDay?: boolean }) {
  return Date.parse(value.end) > Date.parse(value.start) && (value.allDay === undefined || (value.allDay ? value.start.length === 10 && value.end.length === 10 : value.start.length > 10 && value.end.length > 10));
}
const fewRecipients = (value: { to: string[]; cc: string[] }) => value.to.length + value.cc.length <= 20;
export const HyperPersonSchema = z.strictObject({ name: z.string().max(512), email: z.email().max(320), title: z.string().max(1024), department: z.string().max(1024), phone: z.string().max(256), office: z.string().max(1024), company: z.string().max(1024), website: z.string().max(512).optional(), photo: z.string().regex(/^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/=]+$/).max(90000).optional(), source: z.enum(['ad', 'outlook']) });
const hubFolder = z.enum(['inbox', 'sent']);
const mailTarget = z.strictObject({ storeId: entry, entryId: entry, folder: hubFolder });
const mailCursor = z.strictObject({ modified: instant, entryId: entry });
const mailDate = instant.nullish().catch(null).transform(v => v && +v.slice(0, 4) > 1601 && +v.slice(0, 4) < 4000 ? v : null);
const visibility = z.enum(['public', 'unknown']).catch('unknown');
const headerText = z.string().min(1).max(4096).nullish().catch(null);
// A HyperBots mail folder: a well-known one by name, or a folder EntryID in the default store.
const mailFolder = z.union([z.enum(['inbox', 'sent', 'drafts']), entry]);
// HyperBots organizing acts on a capped batch of distinct messages.
const mailBatch = z.array(entry).min(1).max(50).refine(ids => new Set(ids).size === ids.length, 'A message is listed twice.');
// Outlook keeps an item's categories as one list-separated string, so a name never holds a separator (the script also
// refuses the Windows list separator in effect).
const categoryName = z.string().trim().min(1).max(100).refine(value => !/[,;\u060C\u061B\r\n]/.test(value), 'A category name cannot hold a comma, semicolon or line break.');
const folderName = z.string().trim().min(1).max(120).refine(value => !/[\\/\r\n\t]/.test(value), 'A folder name cannot hold a slash, backslash or line break.');
/**
 * Where a mail page stops, as the place of the last message handled in the order pages follow (newest second first, then
 * by key ascending within a second): its sort time to the second (UTC, as the script formats it) and its key
 * (HyperOutlookScript Hyper-MailKey: the first 16 hex digits of the SHA-256 of the upper-case EntryID). The next page
 * starts right after that place, however many messages share the second.
 */
export const HyperOutlookMailCursor = z.strictObject({ at: instant, key: z.string().regex(/^[0-9A-F]{16}$/) });
export const HyperOutlookArgs = {
  'people.search': z.strictObject({ query: z.string().trim().min(2, 'Type at least two characters.').max(128), limit: z.number().int().min(1).max(20).default(20) }),
  'people.lookup': z.strictObject({ email: z.email().max(320) }),
  'people.searchBatch': z.strictObject({
    queries: z.array(z.string().trim().min(2).max(128)).min(1).max(80),
    supplementaryQueries: z.array(z.string().trim().min(2).max(128)).max(80).optional(),
    fallbackQueries: z.array(z.string().trim().min(2).max(128)).max(12),
    surnamePrefixes: z.array(z.strictObject({
      surname: z.string().min(3).max(24),
      given: z.array(z.string().min(2).max(24)).min(1).max(8),
    })).max(16),
    budgetMs: z.number().int().min(1).max(4000),
  }),
  status: z.undefined(),
  'hub.mailHeaders': z.strictObject({ storeId: entry, folder: hubFolder, since: instant, activeFlags: z.boolean(),
    after: mailCursor.nullable(), limit: z.number().int().min(1).max(200) }),
  'hub.mailDetail': mailTarget.extend({ headerOnly: z.boolean() }),
  'mail.open': mailTarget,
  'hub.occurrence': z.strictObject({ storeId: entry, entryId: entry, originalStart: instant, start: instant, modified: instant, open: z.boolean() }),
  'calendar.resolve': z.strictObject({ storeId: entry, entryId: entry, originalStart: instant, start: instant }),
  'hub.store': z.strictObject({ storeId: entry }).optional(),
  'hub.calendarToken': z.strictObject({ storeId: entry }).optional(),
  // details: false leaves out each meeting's attendees, excerpt and organizer (the calendar view does not show them).
  'hub.calendar': z.strictObject({ storeId: entry, start: instant, end: instant, markers: z.boolean().optional(), details: z.boolean().optional(), seriesIds: z.array(z.string().min(1).max(4096)).max(2000).optional() }).refine(dates),
  list: z.strictObject({ start: instant, end: instant }).refine(value => dates(value) && Date.parse(value.end) - Date.parse(value.start) <= 740 * 86400000, 'Choose a calendar range of at most two years.'),
  // onlineMeeting presses the add-in's ribbon button on the new item; account sends invitations from that Outlook account only.
  create: fields.extend({ attendees: z.array(z.email().max(320)).max(200), send: z.boolean(), onlineMeeting: z.enum(['teams', 'skype']).nullable().optional(), account: email.optional() })
    .refine(dates, 'End must be after start.').refine(value => !value.attendees.length || value.send, 'Confirm sending to attendees first.'),
  // account: the approved sender (HyperBots); the meeting must already send from it.
  update: z.strictObject({ id, expectedLastModified: instant, account: email.optional(), patch: fields.partial().refine(value => Object.keys(value).length > 0).refine(value => !value.start || !value.end || dates(value as { start: string; end: string; allDay?: boolean }), 'End must be after start.'), send: z.boolean() }),
  delete: z.strictObject({ id, send: z.boolean() }),
  respond: z.strictObject({ id, response: z.enum(['accept', 'tentative', 'decline']), send: z.boolean() }),
  open: z.strictObject({ id }),
  // The ops below are for HyperBots in main only: HyperOutlookIpc gives them no renderer channel.
  'event.get': z.strictObject({ id }),
  'event.delete': z.strictObject({ id, send: z.boolean(), account: email, expect: instant }),
  'event.forward': z.strictObject({ id, to: recipients.min(1), comment: z.string().max(8192), account: email, expect: instant }),
  'mail.account': z.undefined(),
  'mail.signatureDefault': z.strictObject({ account: email }),
  // Filters are dates and booleans only; from/subject are matched in PowerShell, never put into an Outlook filter string.
  // after continues from a cursor (newest first); preview false skips reading each message's text.
  'mail.list': z.strictObject({ folder: mailFolder, unreadOnly: z.boolean(), since: instant.nullable(), before: instant.nullable(), from: z.string().max(200), subject: z.string().max(200),
    after: HyperOutlookMailCursor.nullable(), max: z.number().int().min(1).max(50), preview: z.boolean() }),
  // Mail folders of the default store (never Deleted Items, Junk Email, Outbox, Sync Issues, RSS or hidden folders).
  'mail.folders': z.undefined(),
  'mail.folder': z.strictObject({ id: mailFolder }),
  // parentPath: the parent's path the owner approved; a renamed or moved parent stops the call.
  'mail.createFolder': z.strictObject({ parent: entry, parentPath: z.string().max(4096), name: folderName, account: email }),
  'mail.categories': z.undefined(),
  // What an organizing card shows for each message: subject, sender, its folder and its marks; never its text.
  'mail.targets': z.strictObject({ ids: mailBatch }),
  // expect, expectPaths: each message's folder and that folder's path when approved (same order as ids); a message
  // elsewhere, or under a renamed or moved folder, stops the whole call.
  // folderPath: the destination's path the owner approved; a renamed or moved folder stops the call.
  'mail.move': z.strictObject({ ids: mailBatch, folder: entry, folderPath: z.string().max(4096), expect: z.array(entry).max(50), expectPaths: z.array(z.string().max(4096)).max(50), account: email })
    .refine(value => value.expect.length === value.ids.length && value.expectPaths.length === value.ids.length),
  // createCategories: the added names the card said are new; any other added name missing from the owner's list stops the call.
  'mail.update': z.strictObject({ ids: mailBatch, expect: z.array(entry).max(50), expectPaths: z.array(z.string().max(4096)).max(50), account: email, read: z.boolean().nullable(), flag: z.enum(['flag', 'complete', 'clear']).nullable(),
    addCategories: z.array(categoryName).max(10), removeCategories: z.array(categoryName).max(10), createCategories: z.array(categoryName).max(10), importance: z.number().int().min(0).max(2).nullable() })
    .refine(value => value.expect.length === value.ids.length && value.expectPaths.length === value.ids.length),
  // maxChars 0 reads the header only (sender, recipients, reply-to): what an approval card shows.
  'mail.read': z.strictObject({ id: entry, maxChars: z.number().int().min(0).max(20000) }),
  'mail.deleteTarget': z.strictObject({ id: entry }),
  'mail.delete': z.strictObject({ id: entry, folder: entry, account: email, expect: instant }),
  'mail.send': z.strictObject({ to: recipients.min(1), cc: recipients, subject: z.string().trim().min(1).max(255).refine(value => !/[\r\n]/.test(value), 'The subject must be one line.'), body: z.string().max(20000), signature, delivery, account: email }).refine(fewRecipients, 'At most 20 recipients.'),
  // The exact recipients Outlook's Reply / Reply All gives (Reply-To included): an unsaved reply, discarded at once.
  'mail.recipients': z.strictObject({ id: entry, replyAll: z.boolean() }),
  // expect: the recipients the owner approved; any other reply is discarded unsent.
  'mail.reply': z.strictObject({ id: entry, replyAll: z.boolean(), body: z.string().trim().min(1).max(20000), signature, delivery, account: email, expect: z.array(z.string().max(1024)).max(50), version }),
  'mail.forward': z.strictObject({ id: entry, to: recipients.min(1), cc: recipients, body: z.string().max(20000), signature, delivery, account: email, version }).refine(fewRecipients, 'At most 20 recipients.'),
  // id: a calendar event (from list/event.get) or an invitation message (from mail.list/mail.read).
  'meeting.respond': z.strictObject({ id, response: z.enum(['accept', 'tentative', 'decline']), comment: z.string().max(8192), proposed: z.strictObject({ start: instant, end: instant }).nullable(), delivery, account: email, expect: instant })
    .refine(value => !value.proposed || value.response !== 'accept', 'A new time can be proposed only with tentative or decline.')
    .refine(value => !value.proposed || Date.parse(value.proposed.end) > Date.parse(value.proposed.start), 'The proposed end must be after its start.'),
};
export const HyperOutlookEventSchema = content.extend({
  id, organizer: z.string(), isOrganizer: z.boolean(), responseStatus: z.number().int(),
  attendees: z.array(z.strictObject({ name: z.string(), email: z.string(), type: z.number().int(), response: z.number().int() })).max(200), attendeeCount: z.number().int().nonnegative(),
  busyStatus: z.number().int(), isRecurring: z.boolean(), recurrenceState: z.number().int(), isCancelled: z.boolean(), isPrivate: z.boolean(), joinUrl: z.string().url().nullable(), lastModified: instant,
  categories: z.array(z.string().max(255)).max(100),
});
const Address = z.strictObject({ name: z.string().max(1024), email: z.string().max(1024) });
/** `protected`: private, confidential, encrypted or rights-protected; the script then returns no text from it. */
export const HyperOutlookMailSummarySchema = z.strictObject({
  id: entry, kind: z.enum(['mail', 'meeting_request', 'meeting_cancellation', 'meeting_response', 'meeting_forward']), subject: z.string().max(4096), from: Address, received: instant,
  unread: z.boolean(), importance: z.number().int(), hasAttachments: z.boolean(), protected: z.boolean(), preview: z.string().max(400),
  flag: z.enum(['none', 'flagged', 'complete']).catch('none').default('none'), categories: z.array(z.string().max(255)).max(100).default([]),
});
/** A mail folder HyperBots may read; `moveInto` false for Sent Items and Drafts. */
export const HyperOutlookMailFolderSchema = z.strictObject({
  id: entry, name: z.string().max(1024), path: z.string().max(4096), kind: z.enum(['inbox', 'sent', 'drafts', 'archive', 'folder']),
  items: z.number().int().nonnegative(), unread: z.number().int().nonnegative(), moveInto: z.boolean(),
});
const MailFailure = z.strictObject({ id: entry, error: z.string().max(1000) });
export const HyperOutlookMailSchema = HyperOutlookMailSummarySchema.extend({
  to: z.array(Address).max(50), toCount: z.number().int().nonnegative(), cc: z.array(Address).max(50), ccCount: z.number().int().nonnegative(), replyTo: z.array(Address).max(50),
  body: z.string().max(20000), bodyTruncated: z.boolean(), attachments: z.array(z.strictObject({ name: z.string().max(1024), size: z.number().int() })).max(50),
  meeting: z.strictObject({ start: dateTime, end: dateTime, allDay: z.boolean(), location: z.string().max(2048), organizer: z.string().max(1024), responseStatus: z.number().int(), isRecurring: z.boolean(), eventId: id.nullable(), lastModified: instant }).nullable(),
  // '' when Outlook could not read all of the message: a bot then cannot reply to or forward it.
  version: z.union([version, z.literal('')]),
});
const Delivered = z.strictObject({ delivery, subject: z.string().max(4096), to: z.array(z.string().max(1024)).max(200), cc: z.array(z.string().max(1024)).max(200) });
const hubInterval = { start: instant, end: instant };
const hubOccurrence = z.discriminatedUnion('private', [
  z.strictObject({ ...hubInterval, private: z.literal(true) }),
  z.strictObject({ ...hubInterval, private: z.literal(false), entryId: entry, originalStart: instant,
    marker: z.object({ attendeeCount: z.int().nonnegative(), categories: z.array(z.string()), responseStatus: z.number(), recurrenceState: z.number(), isOrganizer: z.boolean(), start: dateTime, end: dateTime, modified: instant }).optional(),
    title: z.string(), allDay: z.boolean(), availability: z.enum(['busy', 'tentative', 'oof', 'free', 'working-elsewhere']),
    isMeeting: z.boolean(), organizerIsOwner: z.boolean(),
    details: z.strictObject({ sensitivity: z.enum(['normal', 'personal']), modified: instant, excerpt: z.string().max(1024),
      organizer: z.string(), organizerEmail: z.string().nullish(), joinUrl: z.url().nullable(), attendees: z.array(z.strictObject({ name: z.string(), email: z.string() })).max(200),
      seriesId: z.string().optional() }).optional() }),
]);
export const HyperOutlookValues = {
  'people.search': z.array(HyperPersonSchema).max(20),
  'people.lookup': HyperPersonSchema.nullable(),
  'people.searchBatch': z.strictObject({ people: z.array(HyperPersonSchema).max(80), cutShort: z.boolean() }),
  status: z.strictObject({ available: z.boolean(), userName: z.string(), email: z.string(), reason: z.string().optional() }),
  'hub.mailHeaders': z.strictObject({ storeId: entry, exhausted: z.boolean(), complete: z.boolean(), replyCoverage: z.boolean(), excludedIds: z.array(entry), next: mailCursor.nullable(),
    headers: z.array(z.object({ visibility, entryId: entry, modified: instant, authoredAt: mailDate,
      authoredZone: z.string().regex(/^[+-](?:[01]\d|2[0-3]):[0-5]\d$/).nullish().catch(null), flag: z.enum(['active', 'complete', 'none', 'unknown']).catch('unknown'),
      flagStart: mailDate, flagDue: mailDate, flagCompleted: mailDate, conversationId: headerText, messageId: headerText, inReplyTo: headerText,
    })).max(200) }).refine(p => p.exhausted === (p.next === null)),
  'hub.mailDetail': z.object({ visibility, storeId: entry, entryId: entry, subject: z.string().max(4096), body: z.string().max(20000),
    bodyTruncated: z.boolean().default(false), ownerSender: z.boolean().nullish().catch(null), attachmentNames: z.array(z.string().max(1024)).max(50).default([]), to: z.array(z.string()).max(100), sender: z.string(), distributionList: z.boolean().nullable(), modified: instant,
  }).nullable().transform(detail => detail?.visibility === 'public' ? detail : null),
  'mail.open': z.null(),
  'hub.occurrence': z.null(),
  'calendar.resolve': HyperOutlookEventSchema,
  'hub.store': entry,
  // Changes whenever a calendar item is added, changed or deleted (the item count and the newest modification time).
  'hub.calendarToken': z.strictObject({ storeId: entry, token: z.string().max(200) }),
  'hub.calendar': z.strictObject({ storeId: entry, ...hubInterval, exhausted: z.boolean(), completeness: z.enum(['complete', 'partial']), events: z.array(hubOccurrence).max(2000) })
    .refine(read => read.exhausted || read.completeness === 'partial'),
  list: z.array(HyperOutlookEventSchema).max(2000), create: HyperOutlookEventSchema, update: HyperOutlookEventSchema,
  delete: z.null(), respond: z.null(), open: z.null(),
  'event.get': HyperOutlookEventSchema,
  'event.delete': z.null(),
  'event.forward': z.strictObject({ mode: z.enum(['organizer', 'invitation']), to: z.array(z.string().max(1024)).max(200) }),
  'mail.account': z.strictObject({ address: z.string().max(320), name: z.string().max(1024) }),
  'mail.signatureDefault': z.strictObject({
    name: z.string().max(255), text: z.string().max(10000), html: z.string().max(524288),
    images: z.array(z.strictObject({ cid: z.string().max(512), data: z.base64().max(350000) })).max(4),
  }),
  // Each item's at and key are its place in the order pages follow (its sort time in UTC, to the second, and the key made
  // from the id the scan read), which is what a cursor after it holds; scan is where a capped scan stopped (null when it
  // got no further than the cursor); cappedBy says which limit stopped it (look: items looked at, check: messages
  // checked); unreadable counts mail and meeting messages passed over because Outlook gave no time for them; unusable
  // counts matching messages left out because Outlook gave no id for them the tools can use (none, or one that is not hex or
  // is longer than the 2,048 characters an id may hold, as read or when opened again for the page); busy says the page stopped right before a message Outlook could not open, or an
  // item it could not read (more is then true).
  'mail.list': z.strictObject({ items: z.array(HyperOutlookMailSummarySchema.extend({ at: instant, key: HyperOutlookMailCursor.shape.key })).max(50), more: z.boolean(), capped: z.boolean(),
    cappedBy: z.enum(['look', 'check', 'time']).nullable().default(null), scan: HyperOutlookMailCursor.nullable(),
    unreadable: z.number().int().nonnegative().default(0), unusable: z.number().int().nonnegative().default(0), byCreation: z.boolean().default(false), busy: z.boolean().default(false) })
    .refine(page => !page.busy || (page.more && page.items.length > 0), 'A busy page holds the messages before the one Outlook could not open.'),
  'mail.folders': z.strictObject({ folders: z.array(HyperOutlookMailFolderSchema).max(300), truncated: z.boolean() }),
  'mail.folder': HyperOutlookMailFolderSchema,
  'mail.createFolder': HyperOutlookMailFolderSchema,
  'mail.categories': z.array(z.strictObject({ name: z.string().max(255), color: z.number().int() })).max(500),
  'mail.targets': z.array(z.strictObject({
    id: entry, kind: HyperOutlookMailSummarySchema.shape.kind, subject: z.string().max(4096), from: Address, received: instant, folder: entry, folderPath: z.string().max(4096),
    unread: z.boolean(), importance: z.number().int(), flag: z.enum(['none', 'flagged', 'complete']).catch('none'), categories: z.array(z.string().max(255)).max(100),
  })).max(50),
  // uncertain: Outlook reported an error from the write itself (Move or Save), so the change may have happened anyway. A
  // moved row with newId null (newIdMissing) is a confirmed move whose new id Outlook did not give in a form the reply can carry.
  'mail.move': z.strictObject({ moved: z.array(z.union([z.strictObject({ id: entry, newId: entry }), z.strictObject({ id: entry, newId: z.null(), newIdMissing: z.literal(true) })])).max(50), failed: z.array(MailFailure).max(50), uncertain: z.array(MailFailure).max(50).default([]) }),
  // flagKept: messages whose follow-up flag already was as asked; their flag and dates were left as they were.
  'mail.update': z.strictObject({ updated: z.array(entry).max(50), failed: z.array(MailFailure).max(50), uncertain: z.array(MailFailure).max(50).default([]), flagKept: z.array(entry).max(50) }),
  'mail.read': HyperOutlookMailSchema,
  'mail.deleteTarget': z.strictObject({ subject: z.string().max(4096), from: Address, folder: entry, lastModified: instant }),
  'mail.delete': z.null(),
  'mail.recipients': z.strictObject({ to: z.array(z.string().max(1024)).max(50), cc: z.array(z.string().max(1024)).max(50) }),
  'mail.send': Delivered, 'mail.reply': Delivered, 'mail.forward': Delivered,
  'meeting.respond': z.strictObject({ delivery, response: z.enum(['accept', 'tentative', 'decline']), subject: z.string().max(4096) }),
};
export type HyperOutlookOp = keyof typeof HyperOutlookArgs;
export const HyperOutlookPeopleProgress = z.strictObject({ id: z.string(), people: z.array(HyperPersonSchema).max(80) });
export const HyperOutlookReply = z.discriminatedUnion('ok', [
  z.strictObject({ id: z.string(), ok: z.literal(true), value: z.unknown() }),
  z.strictObject({ id: z.string(), ok: z.literal(false), kind: z.enum(['format', 'state', 'unsupported', 'other', 'conflict', 'unknown']), message: z.string() }),
]);
