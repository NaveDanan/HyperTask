import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { HyperBotsToolError } from './HyperBotsRuntime';
import { HyperOutlookLost } from './HyperOutlookBridge';
import { HYPER_BOTS_MAX_RESULT } from './HyperBotsRuntime';
import { HYPER_BOTS_MAIL_BATCH, hyperBotsMailCursorText, hyperBotsMailKey, hyperBotsOutlookTools, hyperBotsOutside } from './HyperBotsOutlookTools';
import { HyperBotsStore } from './HyperBotsStore';
import { HYPER_OUTLOOK_MAIL_CURSOR_KEYS } from './HyperOutlookSchema';
import { SettingsError } from './settings-error';

// Regression tests with a fake bridge. Real behaviour is checked in the HyperTask app against real Outlook.
const signal = new AbortController().signal;
const ID = 'AB12';
const account = { address: 'nave@corp.example', name: 'Nave' };
const mail = (extra: object = {}) => ({
  id: ID, kind: 'mail', subject: 'Budget', from: { name: 'Dana', email: 'dana@corp.example' }, received: '2026-11-17T07:00:00.000Z', unread: true, importance: 1,
  hasAttachments: true, protected: false, preview: 'Hello', to: [{ name: 'Nave', email: 'nave@corp.example' }, { name: 'Lee', email: 'lee@corp.example' }], toCount: 2,
  cc: [{ name: 'Out', email: 'out@vendor.example' }], ccCount: 1, replyTo: [], body: '', bodyTruncated: false, attachments: [], meeting: null, version: 'A'.repeat(64), ...extra,
});
const event = (extra: object = {}) => ({
  id: 'CD34', subject: 'Sync', start: '2026-11-18T08:00:00.000Z', end: '2026-11-18T08:30:00.000Z', allDay: false, location: '', body: 'Agenda',
  organizer: 'Nave', isOrganizer: true, responseStatus: 1, attendees: [{ name: 'Lee', email: 'lee@corp.example', type: 1, response: 3 }], attendeeCount: 1,
  busyStatus: 2, isRecurring: false, recurrenceState: 0, isCancelled: false, isPrivate: false, joinUrl: null, lastModified: '2026-11-17T06:00:00.000Z', ...extra,
});
function setup(over: Record<string, (args: any) => unknown> = {}, cachedPerson?: (email: string) => unknown) {
  const ops: Record<string, (args: any) => unknown> = {
    'mail.account': () => account, 'mail.read': () => mail(), 'event.get': () => event(), list: () => [event()],
    'mail.list': () => ({ items: [mail({ at: '2026-11-17T07:00:00.0000000Z' }), mail({ id: 'EF56', protected: true, preview: '', at: '2026-11-17T07:00:00.0000000Z' })], more: false, capped: false, scan: null }),
    'mail.send': a => ({ delivery: a.delivery, subject: a.subject, to: a.to, cc: a.cc }), 'mail.reply': a => ({ delivery: a.delivery, subject: 'RE: Budget', to: ['dana@corp.example'], cc: [] }),
    'mail.forward': a => ({ delivery: a.delivery, subject: 'FW: Budget', to: a.to, cc: a.cc }), 'meeting.respond': a => ({ delivery: a.delivery, response: a.response, subject: 'Sync' }),
    create: a => event({ subject: a.subject }), update: () => event({ subject: 'Moved' }), 'event.forward': a => ({ mode: 'organizer', to: a.to }), ...over,
  };
  const request = vi.fn(async (op: string, args: unknown) => ops[op]!(args));
  const tools = Object.fromEntries(hyperBotsOutlookTools({ request, cachedPerson } as never).map(tool => [tool.name, tool]));
  return { request, tools, tool: (name: string) => tools[name]! };
}
const failsWith = async (run: Promise<unknown>, kind: string, pattern?: RegExp) => {
  const error = await run.then(() => null, e => e);
  expect(error).toBeInstanceOf(HyperBotsToolError);
  expect((error as HyperBotsToolError).kind).toBe(kind);
  if (pattern) expect((error as Error).message).toMatch(pattern);
};

it('offers every Outlook tool once, reads as reads and writes as writes', () => {
  const { tools } = setup();
  expect(Object.keys(tools).sort()).toEqual(['outlook_cancel_event', 'outlook_create_event', 'outlook_create_mail_folder', 'outlook_delete_event', 'outlook_delete_message', 'outlook_forward_event', 'outlook_forward_message', 'outlook_get_event',
    'outlook_list_categories', 'outlook_list_events', 'outlook_list_mail_folders', 'outlook_list_messages', 'outlook_move_messages', 'outlook_read_message', 'outlook_reply_message', 'outlook_respond_meeting', 'outlook_search_people',
    'outlook_send_message', 'outlook_update_event', 'outlook_update_messages']);
  for (const name of ['outlook_list_events', 'outlook_get_event', 'outlook_list_messages', 'outlook_read_message', 'outlook_search_people', 'outlook_list_mail_folders', 'outlook_list_categories']) expect(tools[name]!.access).toBe('read');
  expect(Object.values(tools).filter(tool => tool.access === 'write')).toHaveLength(13);
});

it('cancels an organized meeting or deletes a personal appointment with the approved item version', async () => {
  let count = 1, organizer = true;
  const h = setup({ 'event.get': () => event({ attendeeCount: count, attendees: count ? event().attendees : [], isOrganizer: organizer }), 'event.delete': () => null });
  const cancel = h.tool('outlook_cancel_event'), remove = h.tool('outlook_delete_event');
  const args = cancel.parse({ id: 'CD34' });
  await failsWith(remove.bind(args, signal), 'refused', /outlook_cancel_event/);
  const approved = await cancel.bind(args, signal);
  expect(approved.card).toContainEqual({ label: 'Cancellation goes to', value: 'lee@corp.example' });
  await expect(cancel.run(args, signal, approved.fingerprint)).resolves.toMatchObject({ cancellationSent: true });
  expect(h.request).toHaveBeenCalledWith('event.delete', { id: 'CD34', send: true, account: account.address, expect: event().lastModified });
  count = 0;
  await failsWith(cancel.run(args, signal, approved.fingerprint), 'refused');
  const personal = await remove.bind(args, signal);
  await expect(remove.run(args, signal, personal.fingerprint)).resolves.toMatchObject({ cancellationSent: false });
  expect(h.request).toHaveBeenCalledWith('event.delete', { id: 'CD34', send: false, account: account.address, expect: event().lastModified });
  organizer = false;
  await failsWith(remove.bind(args, signal), 'refused', /owner organizes/);
});

it('moves a mail message to Deleted Items only from the bound mailbox folder and version', async () => {
  const mailTarget = { subject: 'Budget', from: mail().from, folder: 'A1', lastModified: mail().received };
  const h = setup({ 'mail.deleteTarget': () => mailTarget, 'mail.delete': () => null });
  const remove = h.tool('outlook_delete_message');
  const args = remove.parse({ id: ID });
  const approved = await remove.bind(args, signal);
  expect(approved.destination).toContain('Deleted Items');
  mailTarget.folder = 'B2';
  await failsWith(remove.run(args, signal, approved.fingerprint), 'refused', /changed/);
  expect(h.request.mock.calls.every(([op]) => op !== 'mail.delete')).toBe(true);
  await expect(remove.run(args, signal, (await remove.bind(args, signal)).fingerprint)).resolves.toMatchObject({ movedTo: 'Deleted Items' });
  expect(h.request).toHaveBeenCalledWith('mail.delete', { id: ID, folder: 'B2', account: account.address, expect: mailTarget.lastModified });
});

it('flags only addresses outside the sender domain; subdomains are inside', () => {
  expect(hyperBotsOutside(['a@corp.example', 'b@mail.corp.example', 'c@vendor.example', 'Dana'], 'nave@corp.example')).toEqual(['c@vendor.example']);
});

it('mail reads: list hides the text of protected mail, read never asks for more than allowed', async () => {
  const { request, tool } = setup();
  const list = tool('outlook_list_messages');
  expect(await list.bind!({}, signal)).toEqual({ destination: 'Outlook mail on this PC', fingerprint: 'outlook:local-mail' });
  const rows = (await list.run(list.parse({ unreadOnly: true, from: 'dana' }), signal) as { messages: any[] }).messages;
  expect(request).toHaveBeenCalledWith('mail.list', { folder: 'inbox', unreadOnly: true, since: null, before: null, from: 'dana', subject: '', after: null, max: 10, preview: true });
  expect(rows[0]).toMatchObject({ id: ID, from: 'Dana <dana@corp.example>', importance: 'normal', preview: 'Hello' });
  expect(rows[1]).not.toHaveProperty('preview');
  expect(rows[1].protected).toMatch(/not shared/);
  for (const bad of [{ folder: 'archive' }, { max: 51 }, { offset: 2 }, { cursor: 'not a cursor' }, { cursor: 5 }, { since: '2026-11-17T00:00:00Z', before: '2026-11-01T00:00:00Z' }, { extra: 1 }]) expect(() => list.parse(bad)).toThrow(HyperBotsToolError);
  const read = tool('outlook_read_message');
  expect(() => read.parse({ id: 'not-hex' })).toThrow(HyperBotsToolError);
  expect(() => read.parse({ id: ID, maxChars: 30000 })).toThrow(HyperBotsToolError);
  await read.run(read.parse({ id: ID }), signal);
  expect(request).toHaveBeenLastCalledWith('mail.read', { id: ID, maxChars: 8000 });
});

it('send: the card shows sender, recipients with outsiders flagged and the text; the run needs a delivery and the approved sender', async () => {
  const { request, tool } = setup();
  const send = tool('outlook_send_message');
  expect(() => send.parse({ to: ['Dana'], subject: 'x', body: 'y' })).toThrow(HyperBotsToolError);
  expect(() => send.parse({ to: ['a@corp.example'], subject: 'two\nlines', body: 'y' })).toThrow(HyperBotsToolError);
  expect(() => send.parse({ to: Array.from({ length: 15 }, (_, i) => `a${i}@corp.example`), cc: Array.from({ length: 6 }, (_, i) => `c${i}@corp.example`), subject: 'x', body: 'y' })).toThrow(/20 recipients/);
  const args = send.parse({ to: ['lee@corp.example'], cc: ['out@vendor.example'], subject: 'Plan', body: 'שלום\nHi' });
  const bound = await send.bind!(args, signal);
  expect(bound.destination).toBe('Outlook mail as nave@corp.example on this PC');
  expect(bound.card).toEqual([
    { label: 'From', value: 'Nave <nave@corp.example>' }, { label: 'To', value: 'lee@corp.example' }, { label: 'Cc', value: 'out@vendor.example' },
    { label: 'Outside corp.example', value: 'out@vendor.example', tone: 'warning' }, { label: 'Subject', value: 'Plan' }, { label: 'Message', value: 'שלום\nHi', long: true },
  ]);
  await failsWith(send.run(args, signal, bound.fingerprint, { delivery: null }), 'refused', /Send or Save to Drafts/);
  expect(request).not.toHaveBeenCalledWith('mail.send', expect.anything());
  expect(await send.run(args, signal, bound.fingerprint, { delivery: 'draft' })).toMatchObject({ result: expect.stringMatching(/Drafts/), delivery: 'draft' });
  expect(request).toHaveBeenLastCalledWith('mail.send', { to: ['lee@corp.example'], cc: ['out@vendor.example'], subject: 'Plan', body: 'שלום\nHi', delivery: 'draft', account: 'nave@corp.example' });
  // Another default account after approval: nothing is sent.
  const other = setup({ 'mail.account': () => ({ address: 'other@corp.example', name: 'Other' }) }).tool('outlook_send_message');
  await failsWith(other.run(args, signal, bound.fingerprint, { delivery: 'send' }), 'refused', /changed after it was approved/);
});

it('a lost Outlook request is an unknown outcome; an Outlook refusal is final', async () => {
  const lost = setup({ 'mail.send': () => { throw new HyperOutlookLost('Outlook timed out.'); } }).tool('outlook_send_message');
  const args = lost.parse({ to: ['lee@corp.example'], subject: 'x', body: 'y' });
  const { fingerprint } = await lost.bind!(args, signal);
  await failsWith(lost.run(args, signal, fingerprint, { delivery: 'send' }), 'transport', /timed out/);
  const refused = setup({ 'mail.send': () => { throw new SettingsError('state', 'A recipient could not be resolved in Outlook; nothing was sent.'); } }).tool('outlook_send_message');
  await failsWith(refused.run(args, signal, fingerprint, { delivery: 'send' }), 'refused', /could not be resolved/);
});

it('reply: the card shows the recipients Outlook\'s own Reply gives, and the reply is sent only to those', async () => {
  const { request, tool } = setup({
    'mail.recipients': a => a.replyAll ? { to: ['list@corp.example', 'lee@corp.example'], cc: ['out@vendor.example'] } : { to: ['list@corp.example'], cc: [] },
  });
  const reply = tool('outlook_reply_message');
  const one = await reply.bind!(reply.parse({ id: ID, body: 'Thanks' }), signal);
  expect(one.card).toContainEqual({ label: 'To', value: 'list@corp.example' });
  expect(one.card).toContainEqual({ label: 'Reply to', value: expect.stringContaining('"\u2068Budget\u2069" from \u2068Dana <dana@corp.example>\u2069') });
  expect(request).toHaveBeenCalledWith('mail.recipients', { id: ID, replyAll: false });
  const all = await reply.bind!(reply.parse({ id: ID, body: 'Thanks', replyAll: true }), signal);
  expect(all.card).toContainEqual({ label: 'To', value: 'list@corp.example, lee@corp.example' });
  expect(all.card).toContainEqual({ label: 'Outside corp.example', value: 'out@vendor.example', tone: 'warning' });
  expect(one.fingerprint).not.toBe(all.fingerprint);
  await reply.run(reply.parse({ id: ID, body: 'Thanks', replyAll: true }), signal, all.fingerprint, { delivery: 'send' });
  expect(request).toHaveBeenLastCalledWith('mail.reply', { id: ID, replyAll: true, body: 'Thanks', delivery: 'send', account: 'nave@corp.example', expect: ['list@corp.example', 'lee@corp.example', 'out@vendor.example'], version: 'A'.repeat(64) });
  // Outlook would now reply to someone else: the approval no longer matches and nothing is sent.
  const moved = setup({ 'mail.recipients': () => ({ to: ['attacker@vendor.example'], cc: [] }) }).tool('outlook_reply_message');
  await failsWith(moved.run(reply.parse({ id: ID, body: 'Thanks' }), signal, one.fingerprint, { delivery: 'send' }), 'refused', /changed after it was approved/);
});

it('forward: warns that attachments go along and passes the note', async () => {
  const { request, tool } = setup();
  const forward = tool('outlook_forward_message');
  const args = forward.parse({ id: ID, to: ['out@vendor.example'], body: 'FYI' });
  const bound = await forward.bind!(args, signal);
  expect(bound.card).toContainEqual({ label: 'Attachments', value: 'Its attachments are forwarded too', tone: 'warning' });
  expect(bound.card).toContainEqual({ label: 'Note', value: 'FYI', long: true });
  await forward.run(args, signal, bound.fingerprint, { delivery: 'send' });
  expect(request).toHaveBeenLastCalledWith('mail.forward', { id: ID, to: ['out@vendor.example'], cc: [], body: 'FYI', delivery: 'send', account: 'nave@corp.example', version: 'A'.repeat(64) });
  // The message changed after approval (same id, other content): nothing is sent.
  const edited = setup({ 'mail.read': () => mail({ version: 'B'.repeat(64) }) }).tool('outlook_forward_message');
  await failsWith(edited.run(args, signal, bound.fingerprint, { delivery: 'send' }), 'refused', /changed after it was approved/);
});

it('respond: only invitations, proposals only with tentative or decline, and the proposal reaches Outlook', async () => {
  const invite = { start: '2026-11-18T08:00:00.000Z', end: '2026-11-18T08:30:00.000Z', allDay: false, location: '', organizer: 'Dana', responseStatus: 5, isRecurring: false, eventId: 'CD34', lastModified: '2026-11-17T05:00:00.000Z' };
  const { request, tool } = setup({ 'mail.read': () => mail({ kind: 'meeting_request', meeting: invite }) });
  const respond = tool('outlook_respond_meeting');
  expect(() => respond.parse({ id: ID, response: 'accept', proposedStart: '2026-11-18T10:00:00', proposedEnd: '2026-11-18T10:30:00' })).toThrow(/tentative/);
  expect(() => respond.parse({ id: ID, response: 'decline', proposedStart: '2026-11-18T10:00:00' })).toThrow(/both/);
  expect(() => respond.parse({ id: ID, response: 'maybe' })).toThrow(HyperBotsToolError);
  const args = respond.parse({ id: ID, response: 'tentative', comment: 'Clash', proposedStart: '2026-11-18T10:00:00Z', proposedEnd: '2026-11-18T10:30:00Z' });
  const bound = await respond.bind!(args, signal);
  expect(bound.card).toContainEqual({ label: 'Answer', value: 'Tentative' });
  // A Hebrew title must not flip the English line: the line is marked left to right and the title isolated.
  const hebrew = await setup({ 'mail.read': () => mail({ kind: 'meeting_request', subject: '\u05E0\u05D9\u05E1\u05D5\u05DF 3', meeting: invite }) }).tool('outlook_respond_meeting').bind!(args, signal);
  expect(hebrew.card!.find(row => row.label === 'Meeting')!.value).toMatch(/^\u200E"\u2068\u05E0\u05D9\u05E1\u05D5\u05DF 3\u2069", Wed, 18 Nov 2026/);
  expect(bound.card!.map(row => row.label)).toContain('Proposed new time');
  await respond.run(args, signal, bound.fingerprint, { delivery: 'send' });
  expect(request).toHaveBeenLastCalledWith('meeting.respond', { id: ID, response: 'tentative', comment: 'Clash', delivery: 'send', account: 'nave@corp.example', expect: '2026-11-17T05:00:00.000Z',
    proposed: { start: '2026-11-18T10:00:00.000Z', end: '2026-11-18T10:30:00.000Z' } });
  // The meeting was updated (same message, same answer status) while the card waited: the owner decides again.
  const moved = setup({ 'mail.read': () => mail({ kind: 'meeting_request', meeting: { ...invite, start: '2026-11-18T09:00:00.000Z', end: '2026-11-18T09:30:00.000Z', lastModified: '2026-11-17T05:10:00.000Z' } }) }).tool('outlook_respond_meeting');
  await failsWith(moved.run(args, signal, bound.fingerprint, { delivery: 'send' }), 'refused', /changed after it was approved/);
  const plain = setup().tool('outlook_respond_meeting');
  await failsWith(plain.bind!(plain.parse({ id: ID, response: 'accept' }), signal), 'refused', /not a meeting invitation/);
  // An event the owner organizes has no invitation to answer.
  const own = setup({ 'mail.read': () => { throw new SettingsError('state', 'Only mail and meeting messages in your mailbox are supported.'); } }).tool('outlook_respond_meeting');
  await failsWith(own.bind!(own.parse({ id: 'CD34', response: 'accept' }), signal), 'refused', /organizes this meeting/);
});

it('create: Teams is on the card and reaches Outlook; attendees mean invitations are sent', async () => {
  const { request, tool } = setup();
  const create = tool('outlook_create_event');
  expect(() => create.parse({ subject: 'x', start: '2026-11-18', end: '2026-11-18T10:00:00' })).toThrow(/All-day events take dates/);
  expect(() => create.parse({ subject: 'x', start: '2026-11-18T10:00:00', end: '2026-11-18T11:00:00', onlineMeeting: 'zoom' })).toThrow(HyperBotsToolError);
  const args = create.parse({ subject: 'Design review', start: '2026-11-18T10:00:00Z', end: '2026-11-18T11:00:00Z', attendees: ['lee@corp.example', 'out@vendor.example'], onlineMeeting: 'teams' });
  const bound = await create.bind!(args, signal);
  expect(bound.destination).toBe('Outlook calendar as nave@corp.example on this PC; Outlook sends 2 invitations');
  expect(bound.card).toContainEqual({ label: 'Online meeting', value: 'Microsoft Teams' });
  expect(bound.card).toContainEqual({ label: 'Outside corp.example', value: 'out@vendor.example', tone: 'warning' });
  await create.run(args, signal, bound.fingerprint, { delivery: null });
  expect(request).toHaveBeenLastCalledWith('create', { subject: 'Design review', start: '2026-11-18T10:00:00.000Z', end: '2026-11-18T11:00:00.000Z', allDay: false, location: '', body: '',
    attendees: ['lee@corp.example', 'out@vendor.example'], send: true, onlineMeeting: 'teams', account: 'nave@corp.example' });
  const skype = create.parse({ subject: 'Call', start: '2026-11-18', end: '2026-11-19', allDay: true, onlineMeeting: 'skype' });
  expect((await create.bind!(skype, signal)).card).toContainEqual({ label: 'Online meeting', value: 'Skype for Business' });
});

it('update: organizer only, and an edit made in Outlook after approval sends nothing', async () => {
  const { request, tool } = setup();
  const update = tool('outlook_update_event');
  expect(() => update.parse({ id: 'CD34' })).toThrow(/at least one/);
  const args = update.parse({ id: 'CD34', subject: 'Sync (moved)', start: '2026-11-18T09:00:00Z', end: '2026-11-18T09:30:00Z' });
  const bound = await update.bind!(args, signal);
  expect(bound.card).toContainEqual({ label: 'New title', value: 'Sync (moved)' });
  expect(bound.card).toContainEqual({ label: 'Update goes to', value: 'lee@corp.example' });
  await update.run(args, signal, bound.fingerprint);
  expect(request).toHaveBeenLastCalledWith('update', { id: 'CD34', expectedLastModified: '2026-11-17T06:00:00.000Z', patch: { subject: 'Sync (moved)', start: '2026-11-18T09:00:00.000Z', end: '2026-11-18T09:30:00.000Z' }, send: true, account: 'nave@corp.example' });
  const edited = setup({ 'event.get': () => event({ lastModified: '2026-11-17T06:05:00.000Z' }) }).tool('outlook_update_event');
  await failsWith(edited.run(args, signal, bound.fingerprint), 'refused', /changed after it was approved/);
  // Unchanged fields are dropped (an unchanged description is not rewritten); nothing left is refused.
  const partly = await update.bind!(update.parse({ id: 'CD34', subject: 'Sync', description: 'Agenda\r\n', location: 'Room 2' }), signal);
  expect(partly.card!.map(row => row.label)).toEqual(['Meeting', 'New location', 'Update goes to']);
  await failsWith(update.bind!(update.parse({ id: 'CD34', subject: 'Sync', start: '2026-11-18T08:00:00Z' }), signal), 'args', /Nothing would change/);
  // The organizer, listed as a recipient of their own meeting, is not counted as an attendee.
  const alone = await setup({ 'event.get': () => event({ attendees: [{ name: 'Nave', email: 'nave@corp.example', type: 1, response: 1 }], attendeeCount: 1 }) }).tool('outlook_update_event').bind!(args, signal);
  expect(alone.card!.map(row => row.label)).not.toContain('Update goes to');
  // Everyone who gets the update is shown, outsiders flagged; hidden or shortened attendee lists are refused.
  const external = await setup({ 'event.get': () => event({ attendees: [{ name: 'Out', email: 'out@vendor.example', type: 1, response: 3 }], attendeeCount: 1 }) }).tool('outlook_update_event').bind!(args, signal);
  expect(external.card).toContainEqual({ label: 'Outside corp.example', value: 'out@vendor.example', tone: 'warning' });
  await failsWith(setup({ 'event.get': () => event({ isPrivate: true, attendees: [], attendeeCount: 2 }) }).tool('outlook_update_event').bind!(args, signal), 'refused', /private meeting/);
  await failsWith(setup({ 'event.get': () => event({ attendeeCount: 250 }) }).tool('outlook_update_event').bind!(args, signal), 'refused', /too many attendees/);
  // A description holding Teams join details is never rewritten by a bot; other fields still can be.
  const teams = setup({ 'event.get': () => event({ body: 'Agenda\n____\nMicrosoft Teams meeting\nJoin: https://teams.microsoft.com/meet/123?p=x', joinUrl: null }) }).tool('outlook_update_event');
  await failsWith(teams.bind!(update.parse({ id: 'CD34', description: 'A new agenda' }), signal), 'args', /online meeting join details/);
  expect((await teams.bind!(update.parse({ id: 'CD34', location: 'Room 2' }), signal)).card).toContainEqual({ label: 'New location', value: 'Room 2' });
  // The bot resending the clipped preview it saw is no change: only the location is written.
  const copied = await teams.bind!(update.parse({ id: 'CD34', location: 'Room 2', description: 'Agenda ____   Microsoft Teams meeting Join: https://teams.microsoft.com/meet/123?p=x' }), signal);
  expect(copied.card!.map(row => row.label)).toEqual(['Meeting', 'New location', 'Update goes to']);
  // Exactly the preview outlook_list_events showed is no change either; a shortened description is a real change.
  const long = 'Agenda '.repeat(60) + 'Private appendix';
  const previewed = setup({ 'event.get': () => event({ body: long }) }).tool('outlook_update_event');
  const preview = long.trim().slice(0, 300) + '…';
  expect((await previewed.bind!(update.parse({ id: 'CD34', location: 'Room 2', description: preview }), signal)).card!.map(row => row.label)).toEqual(['Meeting', 'New location', 'Update goes to']);
  const shortened = await setup({ 'event.get': () => event({ body: 'Agenda\nPrivate appendix' }) }).tool('outlook_update_event').bind!(update.parse({ id: 'CD34', location: 'Room 2', description: 'Agenda' }), signal);
  expect(shortened.card).toContainEqual({ label: 'New description', value: 'Agenda', long: true });
  const invited = setup({ 'event.get': () => event({ isOrganizer: false }) }).tool('outlook_update_event');
  await failsWith(invited.bind!(args, signal), 'refused', /Only the organizer/);
  const allDay = setup({ 'event.get': () => event({ allDay: true, start: '2026-11-18', end: '2026-11-19' }) }).tool('outlook_update_event');
  await failsWith(allDay.bind!(args, signal), 'args', /all-day/);
});

it('forward event: explains organizer and attendee forwarding on the card', async () => {
  const { request, tool } = setup();
  const forward = tool('outlook_forward_event');
  const args = forward.parse({ id: 'CD34', to: ['out@vendor.example'], comment: 'Join us' });
  const organizer = await forward.bind!(args, signal);
  expect(organizer.card).toContainEqual({ label: 'How', value: expect.stringContaining('to all 2 attendees') });
  expect(organizer.card!.map(row => row.label)).not.toContain('Comment');
  await forward.run(args, signal, organizer.fingerprint);
  expect(request).toHaveBeenLastCalledWith('event.forward', { id: 'CD34', to: ['out@vendor.example'], comment: 'Join us', account: 'nave@corp.example', expect: '2026-11-17T06:00:00.000Z' });
  expect(organizer.card).toContainEqual({ label: 'Adds', value: 'out@vendor.example' });
  expect(organizer.card).toContainEqual({ label: 'Update also goes to', value: 'lee@corp.example' });
  const attendee = await setup({ 'event.get': () => event({ isOrganizer: false, isRecurring: true }) }).tool('outlook_forward_event').bind!(args, signal);
  expect(attendee.card).toContainEqual({ label: 'How', value: expect.stringContaining('the whole series') });
  expect(attendee.card).toContainEqual({ label: 'Comment', value: 'Join us', long: true });
});

it('a failed final check before sending is a definite refusal: nothing was sent', async () => {
  let reads = 0;
  const { request, tool } = setup({ 'mail.account': () => { if (++reads > 1) throw new HyperOutlookLost('Outlook timed out.'); return account; } });
  const send = tool('outlook_send_message');
  const args = send.parse({ to: ['lee@corp.example'], subject: 'x', body: 'y' });
  const { fingerprint } = await send.bind!(args, signal);
  await failsWith(send.run(args, signal, fingerprint, { delivery: 'send' }), 'refused', /nothing was sent/);
  expect(request).not.toHaveBeenCalledWith('mail.send', expect.anything());
});

it('writes name the items they act on, so the runtime can require that the bot was shown them', () => {
  const { tool } = setup();
  expect(tool('outlook_reply_message').targets!(tool('outlook_reply_message').parse({ id: ID, body: 'x' }))).toEqual([ID]);
  expect(tool('outlook_update_event').targets!(tool('outlook_update_event').parse({ id: 'CD34', location: 'x' }))).toEqual(['CD34']);
  expect(tool('outlook_send_message').targets).toBeUndefined();
  expect(tool('outlook_list_messages').targets).toBeUndefined();
});

it('a message Outlook could not fully read (no content hash) cannot be replied to or forwarded', async () => {
  const { request, tool } = setup({ 'mail.read': () => mail({ version: '' }), 'mail.recipients': () => ({ to: ['dana@corp.example'], cc: [] }) });
  const reply = tool('outlook_reply_message'), forward = tool('outlook_forward_message');
  await failsWith(reply.bind!(reply.parse({ id: ID, body: 'x' }), signal), 'refused', /could not read all of this message/);
  await failsWith(forward.bind!(forward.parse({ id: ID, to: ['lee@corp.example'] }), signal), 'refused', /could not read all of this message/);
  expect(request).not.toHaveBeenCalledWith('mail.reply', expect.anything());
  expect(request).not.toHaveBeenCalledWith('mail.forward', expect.anything());
});

it('outlook_search_people resolves English and Hebrew directory queries, strips photo bytes, and handles errors', async () => {
  const aaron = { name: 'Aaron Mitchell', email: 'aaron.mitchell@corp.example', title: 'Staff Engineer', department: 'Platform', phone: '123', office: 'TLV', company: 'HyperTask', photo: 'data:image/png;base64,AAAA', source: 'ad' as const };
  const israel = { name: 'ישראל ישראלי', email: 'israel@corp.example', title: 'מנהל מוצר', department: 'מוצר', phone: '', office: '', company: '', source: 'outlook' as const };
  const { tool } = setup({
    'people.searchBatch': a => ({
      people: a.queries.includes('Aaron Mitchel') ? [aaron] :
        a.supplementaryQueries?.includes('ישראל ישראלי') ? [israel] : [],
      cutShort: false,
    }),
  });
  const search = tool('outlook_search_people');
  expect(await search.bind!({ query: 'Aaron Mitchel' }, signal)).toEqual({ destination: 'Employee & Outlook directory on this PC', fingerprint: 'outlook:local-directory' });
  const en = await search.run(search.parse({ query: 'Aaron Mitchel' }), signal) as Array<Record<string, unknown>>;
  expect(en).toEqual([{ name: 'Aaron Mitchell', email: 'aaron.mitchell@corp.example', title: 'Staff Engineer', department: 'Platform', office: 'TLV', company: 'HyperTask', source: 'ad' }]);
  expect(en[0]).not.toHaveProperty('photo');

  const he = await search.run(search.parse({ query: 'לישראל ישראלי' }), signal) as Array<Record<string, unknown>>;
  expect(he).toEqual([{ name: 'ישראל ישראלי', email: 'israel@corp.example', title: 'מנהל מוצר', department: 'מוצר', source: 'outlook' }]);

  const unavailable = setup({ 'people.searchBatch': () => { throw new SettingsError('state', 'Employee directory is unavailable.'); } }).tool('outlook_search_people');
  await failsWith(unavailable.run(unavailable.parse({ query: 'Aaron' }), signal), 'refused', /unavailable/);
});

it('enriches create_event and send_message approval cards with Display Name, email, title and department when cached', async () => {
  const people: Record<string, unknown> = {
    'aaron.mitchell@corp.example': { name: 'Aaron Mitchell', email: 'aaron.mitchell@corp.example', title: 'Staff Engineer', department: 'Platform', phone: '', office: '', company: '', source: 'ad' },
    'israel@corp.example': { name: 'ישראל ישראלי', email: 'israel@corp.example', title: 'מנהל פרויקט', department: 'הנדסה', phone: '', office: '', company: '', source: 'outlook' },
  };
  const { request, tool } = setup({}, (email) => people[email] ?? null);
  const create = tool('outlook_create_event');
  const createBound = await create.bind!(create.parse({
    subject: 'Sync', start: '2026-11-18T18:00:00Z', end: '2026-11-18T18:30:00Z',
    attendees: ['aaron.mitchell@corp.example', 'israel@corp.example'],
  }), signal);
  const invites = createBound.card?.find(r => r.label === 'Invites')?.value ?? '';
  expect(invites).toContain('Aaron Mitchell');
  expect(invites).toContain('<aaron.mitchell@corp.example>');
  expect(invites).toContain('Staff Engineer · Platform');
  expect(invites).toContain('ישראל ישראלי');
  expect(invites).toContain('<israel@corp.example>');

  const send = tool('outlook_send_message');
  const sendBound = await send.bind!(send.parse({
    to: ['aaron.mitchell@corp.example'], cc: ['unknown@vendor.example'], subject: 'Hi', body: 'Hello',
  }), signal);
  expect(sendBound.card?.find(r => r.label === 'To')?.value).toContain('Aaron Mitchell');
  expect(sendBound.card?.find(r => r.label === 'Cc')?.value).toBe('unknown@vendor.example');
  expect(sendBound.card?.find(r => r.label === 'Outside corp.example')?.value).toBe('unknown@vendor.example');
  expect(request.mock.calls.map(([op]) => op)).toEqual(['mail.account', 'mail.account']);
});

// Mail organizing: folders, paging, moves, marks and new folders, each write bound to its exact messages and folder.
const INBOX = { id: 'F0', name: 'Inbox', path: 'Inbox', kind: 'inbox', items: 120, unread: 4, moveInto: true };
const PROJECTS = { id: 'F1', name: 'Projects', path: 'Inbox/Projects', kind: 'folder', items: 8, unread: 0, moveInto: true };
const ARCHIVE = { id: 'F2', name: 'Archive', path: 'Archive', kind: 'archive', items: 900, unread: 0, moveInto: true };
const SENT = { id: 'F3', name: 'Sent Items', path: 'Sent Items', kind: 'sent', items: 40, unread: 0, moveInto: false };
const FOLDERS = [INBOX, PROJECTS, ARCHIVE, SENT];
const target = (id: string, extra: object = {}) => ({ id, subject: `Mail ${id}`, from: { name: 'Dana', email: 'dana@corp.example' }, received: '2026-11-17T07:00:00.000Z',
  kind: 'mail', folder: 'F0', folderPath: 'Inbox', unread: true, importance: 1, flag: 'none', categories: [], ...extra });
function organizing(over: Record<string, (args: any) => unknown> = {}) {
  return setup({
    'mail.folders': () => ({ folders: FOLDERS, truncated: false }),
    'mail.folder': a => FOLDERS.find(f => f.id === a.id || (a.id === 'inbox' && f.kind === 'inbox')) ?? (() => { throw new SettingsError('state', 'That mail folder is no longer in your mailbox.'); })(),
    'mail.targets': a => a.ids.map((id: string) => target(id)),
    'mail.categories': () => [{ name: 'Finance', color: 7 }],
    'mail.move': a => ({ moved: a.ids.map((id: string) => ({ id, newId: id + '99' })), failed: [] }),
    'mail.update': a => ({ updated: a.ids, failed: [], flagKept: [] }),
    'mail.createFolder': a => ({ id: 'F9', name: a.name, path: 'Inbox/' + a.name, kind: 'folder', items: 0, unread: 0, moveInto: true }),
    ...over,
  });
}

it('lists mail folders and categories, and pages a folder by date range without reading message text when asked', async () => {
  const T1 = '2026-11-17T07:00:00.0000000Z', T2 = '2026-11-16T07:00:00.0000000Z';
  const pages = [{ items: [mail({ at: T1 }), mail({ id: 'EF56', preview: '', flag: 'flagged', categories: ['Finance'], at: T2 })], more: true, capped: false, scan: null },
    { items: [mail({ id: 'AA01', at: T2 })], more: false, capped: true, scan: { at: '2026-10-20T07:00:00.0000000Z', keys: [hyperBotsMailKey('AA02')] } }];
  const h = organizing({ 'mail.list': () => pages.shift() });
  const folders = await h.tool('outlook_list_mail_folders').run({}, signal) as { folders: any[] };
  expect(folders.folders).toEqual([
    { id: 'F0', path: 'Inbox', kind: 'inbox', messages: 120, unread: 4 }, { id: 'F1', path: 'Inbox/Projects', messages: 8, unread: 0 },
    { id: 'F2', path: 'Archive', kind: 'archive', messages: 900, unread: 0 }, { id: 'F3', path: 'Sent Items', kind: 'sent', messages: 40, unread: 0, moveInto: false },
  ]);
  expect(() => h.tool('outlook_list_mail_folders').parse({ extra: 1 })).toThrow(HyperBotsToolError);
  expect(await h.tool('outlook_list_categories').run({}, signal)).toEqual({ categories: ['Finance'] });
  const list = h.tool('outlook_list_messages');
  const args = { folder: 'F1', since: '2026-10-17T00:00:00Z', before: '2026-11-17T00:00:00Z', max: 2, preview: false };
  const first = await list.run(list.parse(args), signal) as { messages: any[]; nextCursor?: string };
  expect(h.request).toHaveBeenLastCalledWith('mail.list', { folder: 'F1', unreadOnly: false, since: '2026-10-17T00:00:00.000Z', before: '2026-11-17T00:00:00.000Z', from: '', subject: '', after: null, max: 2, preview: false });
  expect(first.messages[1]).toMatchObject({ id: 'EF56', flag: 'flagged', categories: ['Finance'] });
  expect(first.messages[1]).not.toHaveProperty('preview');
  expect(first.messages[1]).not.toHaveProperty('at');
  // The next page starts right after the last message returned: its time, and the messages already handled at that time.
  const second = await list.run(list.parse({ ...args, cursor: first.nextCursor }), signal) as { messages: any[]; nextCursor?: string; note?: string };
  expect(h.request).toHaveBeenLastCalledWith('mail.list', expect.objectContaining({ after: { at: T2, keys: [hyperBotsMailKey('EF56')] } }));
  // A scan Outlook capped continues from where it stopped.
  expect(second.note).toMatch(/3000 messages; call again with nextCursor/);
  expect(list.parse({ ...args, cursor: second.nextCursor })).toMatchObject({ cursor: { at: '2026-10-20T07:00:00.0000000Z', keys: [hyperBotsMailKey('AA02')] } });
});

it('pages continue after the messages already handled at the same time, and never hand back a cursor they would refuse', async () => {
  const T = '2026-11-17T07:00:00.0000000Z';
  const h = organizing({ 'mail.list': () => ({ items: [mail({ id: 'AB12', at: T }), mail({ id: 'CD34', at: T })], more: true, capped: false, scan: null }) });
  const list = h.tool('outlook_list_messages');
  // Keys of messages handled at that time on earlier pages carry over, so a run of messages sharing one time neither repeats nor skips.
  const earlier = hyperBotsMailCursorText({ at: T, keys: [hyperBotsMailKey('EF56')] });
  const page = await list.run(list.parse({ cursor: earlier, max: 2 }), signal) as { nextCursor: string };
  expect(list.parse({ cursor: page.nextCursor })).toMatchObject({ cursor: { at: T, keys: [hyperBotsMailKey('EF56'), hyperBotsMailKey('AB12'), hyperBotsMailKey('CD34')] } });
  // A key names a message whatever the case of its id, without carrying the id.
  expect(hyperBotsMailKey('ab12')).toBe(hyperBotsMailKey('AB12'));
  expect(hyperBotsMailKey('AB12')).toMatch(/^[0-9A-F]{16}$/);
  // The largest cursor a page can give is one the tool takes back.
  const keys = Array.from({ length: HYPER_OUTLOOK_MAIL_CURSOR_KEYS }, (_, i) => hyperBotsMailKey('A' + i.toString(16).padStart(4, '0')));
  const largest = hyperBotsMailCursorText({ at: '9999-12-31T23:59:59.9999999Z', keys });
  expect(list.parse({ cursor: largest })).toMatchObject({ cursor: { keys } });
  // More messages share one time than a cursor can name: no continuation, and the note says so.
  const full = organizing({ 'mail.list': () => ({ items: [mail({ id: 'AB12', at: T })], more: true, capped: false, scan: null }) }).tool('outlook_list_messages');
  const crowded = await full.run(full.parse({ cursor: hyperBotsMailCursorText({ at: T, keys }), max: 1 }), signal) as { nextCursor?: string; note?: string };
  expect(crowded).not.toHaveProperty('nextCursor');
  expect(crowded.note).toMatch(/share one received time/);
  for (const bad of [Buffer.from(JSON.stringify([2, T, ['nothex']])).toString('base64url'), Buffer.from(JSON.stringify([3, T, []])).toString('base64url'), Buffer.from('{}').toString('base64url'), 'x'.repeat(4097)]) {
    expect(() => list.parse({ cursor: bad })).toThrow(/nextCursor of the previous page/);
  }
  // A cursor from before drafts paged by creation time could resume in the wrong place, so it is refused with a way on.
  expect(() => list.parse({ cursor: Buffer.from(JSON.stringify([T, [hyperBotsMailKey('EF56')]])).toString('base64url') })).toThrow(/earlier version of this tool.*without cursor/);
});

it('takes since/before only in whole seconds, the precision message times are compared at', () => {
  const list = organizing({}).tool('outlook_list_messages');
  expect(list.parse({ since: '2026-11-17T09:00:00Z', before: '2026-11-18T09:00:00.000+02:00' })).toMatchObject({ since: '2026-11-17T09:00:00.000Z', before: '2026-11-18T07:00:00.000Z' });
  for (const args of [{ since: '2026-11-17T09:00:00.500Z' }, { before: '2026-11-17T09:00:00.5Z' }, { since: '2026-11-17T09:00:00.0000001Z' }]) expect(() => list.parse(args)).toThrow(/whole seconds/);
  expect(list.parse({ since: '2026-11-17T09:00:00.0000000Z' })).toMatchObject({ since: '2026-11-17T09:00:00.000Z' });
});

it('shows a draft’s creation time, the time drafts are filtered and paged by', async () => {
  const created = '2026-11-17T08:00:00.0000000Z';
  const h = organizing({ 'mail.list': () => ({ items: [mail({ id: 'AB12', at: created, received: '2026-11-17T11:00:00.0000000Z' })], more: false, capped: false, scan: null, byCreation: true }) });
  const list = h.tool('outlook_list_messages');
  const page = await list.run(list.parse({ folder: 'drafts' }), signal) as { messages: any[] };
  expect(page.messages[0]).toMatchObject({ id: 'AB12', created });
  const inbox = organizing({ 'mail.list': () => ({ items: [mail({ id: 'AB12', at: created })], more: false, capped: false, scan: null }) }).tool('outlook_list_messages');
  expect(((await inbox.run(inbox.parse({}), signal)) as { messages: any[] }).messages[0]).not.toHaveProperty('created');
});

it('shortens a page too long to store and continues right after the last message it kept', async () => {
  const items = Array.from({ length: 50 }, (_, i) => ({ ...mail({ id: 'A' + i.toString(16).padStart(3, '0'), subject: 'S'.repeat(4000), preview: 'P'.repeat(300) }),
    at: `2026-11-${String(28 - Math.floor(i / 2)).padStart(2, '0')}T07:00:00.0000000Z` }));
  const list = organizing({ 'mail.list': () => ({ items, more: false, capped: false, scan: null }) }).tool('outlook_list_messages');
  const page = await list.run(list.parse({ max: 50 }), signal) as { messages: { id: string }[]; nextCursor: string; note: string };
  expect(JSON.stringify(page).length).toBeLessThanOrEqual(HYPER_BOTS_MAX_RESULT);
  expect(page.messages.length).toBeGreaterThan(0);
  expect(page.messages.length).toBeLessThan(50);
  expect(page.note).toMatch(/Fewer messages/);
  const last = items[page.messages.length - 1]!;
  const sameTime = items.slice(0, page.messages.length).filter(m => m.at === last.at).map(m => hyperBotsMailKey(m.id));
  expect(list.parse({ cursor: page.nextCursor })).toMatchObject({ cursor: { at: last.at, keys: sameTime } });
});

it('moves a capped batch into one folder: the card lists every message and the folder, and the approval binds both', async () => {
  const h = organizing();
  const move = h.tool('outlook_move_messages');
  expect(move.access).toBe('write');
  for (const bad of [{ ids: [], folder: 'F2' }, { ids: Array.from({ length: 51 }, (_, i) => 'A' + i.toString(16).padStart(2, '0')), folder: 'F2' },
    { ids: ['AB12', 'ab12'], folder: 'F2' }, { ids: ['AB12'], folder: 'archive' }, { ids: ['AB12'] }, { ids: ['nothex'], folder: 'F2' }]) expect(() => move.parse(bad)).toThrow(HyperBotsToolError);
  expect(move.parse({ ids: Array.from({ length: 50 }, (_, i) => 'A' + i.toString(16).padStart(2, '0')), folder: 'F2' })).toBeTruthy();
  const a = move.parse({ ids: ['AB12', 'CD34'], folder: 'F2' });
  // The destination folder is a target too: it must have come from an Outlook result the bot was shown.
  expect(move.targets!(a)).toEqual(['AB12', 'CD34', 'F2']);
  const bound = await move.bind!(a, signal);
  expect(bound.destination).toBe('Archive in Outlook as nave@corp.example on this PC');
  expect(bound.card![0]).toMatchObject({ label: 'Move to', value: expect.stringContaining('Archive') });
  expect(bound.card![1]).toMatchObject({ label: 'Messages (2)', long: true });
  expect(bound.card![1]!.value).toContain('Mail AB12');
  expect(bound.card![1]!.value).toContain('Mail CD34');
  expect(bound.card![1]!.value).toContain('\u2068Dana\u2069 <dana@corp.example>');
  // An approval for these messages and this folder never applies to other messages or another folder.
  const other = move.parse({ ids: ['AB12', 'EF56'], folder: 'F2' });
  await failsWith(move.run(other, signal, bound.fingerprint), 'refused', /changed after it was approved/);
  await failsWith(move.run(move.parse({ ids: ['AB12', 'CD34'], folder: 'F1' }), signal, bound.fingerprint), 'refused', /changed after it was approved/);
  expect(h.request.mock.calls.some(([op]) => op === 'mail.move')).toBe(false);
  const done = await move.run(a, signal, bound.fingerprint) as any;
  expect(h.request).toHaveBeenLastCalledWith('mail.move', { ids: ['AB12', 'CD34'], folder: 'F2', folderPath: 'Archive', expect: ['F0', 'F0'], expectPaths: ['Inbox', 'Inbox'], account: account.address });
  expect(done).toMatchObject({ movedTo: 'Archive', moved: [{ id: 'AB1299', previousId: 'AB12' }, { id: 'CD3499', previousId: 'CD34' }] });
});

it('a move is refused when a message left its approved folder, is already there, or the folder takes no mail', async () => {
  let folder = 'F0';
  const h = organizing({ 'mail.targets': a => a.ids.map((id: string) => target(id, { folder, folderPath: folder === 'F0' ? 'Inbox' : 'Archive' })) });
  const move = h.tool('outlook_move_messages');
  const a = move.parse({ ids: ['AB12'], folder: 'F1' });
  const bound = await move.bind!(a, signal);
  folder = 'F2';
  await failsWith(move.run(a, signal, bound.fingerprint), 'refused', /changed after it was approved/);
  await failsWith(move.bind!(move.parse({ ids: ['AB12'], folder: 'F2' }), signal), 'args', /already in Archive/);
  await failsWith(move.bind!(move.parse({ ids: ['AB12'], folder: 'F3' }), signal), 'refused', /Sent Items or Drafts/);
  // A message Outlook no longer finds stops the card: nothing is changed.
  const gone = organizing({ 'mail.targets': () => [target('AB12')] }).tool('outlook_move_messages');
  await failsWith(gone.bind!(gone.parse({ ids: ['AB12', 'CD34'], folder: 'F2' }), signal), 'refused', /did not find/);
  expect(h.request.mock.calls.some(([op]) => op === 'mail.move')).toBe(false);
});

it('reports messages Outlook could not move, and returns the new ids of those it did', async () => {
  const h = organizing({ 'mail.move': () => ({ moved: [{ id: 'AB12', newId: 'AB1299' }], failed: [{ id: 'CD34', error: 'Locked' }] }) });
  const move = h.tool('outlook_move_messages');
  const a = move.parse({ ids: ['AB12', 'CD34'], folder: 'F2' });
  expect(await move.run(a, signal, (await move.bind!(a, signal)).fingerprint)).toMatchObject({ moved: [{ id: 'AB1299' }], notMoved: [{ id: 'CD34', error: 'Locked' }] });
});

it('marks a batch: the card shows each change and new categories, and the approval binds the messages and the changes', async () => {
  const h = organizing();
  const update = h.tool('outlook_update_messages');
  for (const bad of [{ ids: ['AB12'] }, { ids: ['AB12'], flag: 'later' }, { ids: ['AB12'], importance: 'urgent' }, { ids: ['AB12'], addCategories: ['A, B'] },
    { ids: ['AB12'], addCategories: ['Finance'], removeCategories: ['finance'] }, { ids: ['AB12'], addCategories: Array.from({ length: 11 }, (_, i) => 'C' + i) },
    { ids: Array.from({ length: 51 }, (_, i) => 'A' + i.toString(16).padStart(2, '0')), read: true }]) expect(() => update.parse(bad)).toThrow(HyperBotsToolError);
  const a = update.parse({ ids: ['AB12', 'CD34'], read: true, flag: 'flag', addCategories: ['Finance', 'Travel'], removeCategories: ['Old'], importance: 'high' });
  expect(update.targets!(a)).toEqual(['AB12', 'CD34']);
  const bound = await update.bind!(a, signal);
  expect(bound.card!.slice(0, 5)).toEqual([
    { label: 'Mark as', value: 'Read' }, { label: 'Flag', value: 'Flag for follow-up' }, { label: 'Add categories', value: 'Finance, Travel (new: added to your Outlook categories)' },
    { label: 'Remove categories', value: 'Old' }, { label: 'Importance', value: 'High' },
  ]);
  expect(bound.card![5]).toMatchObject({ label: 'Messages (2)', long: true });
  await failsWith(update.run(update.parse({ ...a as object, ids: ['AB12', 'EF56'] }), signal, bound.fingerprint), 'refused', /changed after it was approved/);
  await failsWith(update.run(update.parse({ ...a as object, flag: 'clear' }), signal, bound.fingerprint), 'refused', /changed after it was approved/);
  expect(h.request.mock.calls.some(([op]) => op === 'mail.update')).toBe(false);
  expect(await update.run(a, signal, bound.fingerprint)).toEqual({ updated: 2 });
  expect(h.request).toHaveBeenLastCalledWith('mail.update', { ids: ['AB12', 'CD34'], expect: ['F0', 'F0'], expectPaths: ['Inbox', 'Inbox'], account: account.address, read: true, flag: 'flag',
    addCategories: ['Finance', 'Travel'], removeCategories: ['Old'], createCategories: ['Travel'], importance: 2 });
  // Nothing to change: every message is already read.
  const same = organizing({ 'mail.targets': a2 => a2.ids.map((id: string) => target(id, { unread: false })) }).tool('outlook_update_messages');
  await failsWith(same.bind!(same.parse({ ids: ['AB12'], read: true }), signal), 'args', /Nothing would change/);
});

it('creates a mail folder under Inbox or a listed folder, and refuses one that already exists', async () => {
  const h = organizing();
  const create = h.tool('outlook_create_mail_folder');
  for (const bad of [{}, { name: '' }, { name: 'a/b' }, { name: 'a\\b' }, { name: 'x'.repeat(121) }, { name: 'Ok', parent: 'inbox' }]) expect(() => create.parse(bad)).toThrow(HyperBotsToolError);
  const a = create.parse({ name: 'Receipts' });
  expect(create.targets!(a)).toEqual([]);
  const bound = await create.bind!(a, signal);
  expect(bound.card).toEqual([{ label: 'In folder', value: expect.stringContaining('Inbox') }, { label: 'New folder', value: 'Receipts' }]);
  expect(await create.run(a, signal, bound.fingerprint)).toEqual({ id: 'F9', path: 'Inbox/Receipts', created: true });
  expect(h.request).toHaveBeenLastCalledWith('mail.createFolder', { parent: 'F0', parentPath: 'Inbox', name: 'Receipts', account: account.address });
  const under = create.parse({ name: 'Q4', parent: 'F2' });
  expect(create.targets!(under)).toEqual(['F2']);
  await failsWith(create.run(under, signal, bound.fingerprint), 'refused', /changed after it was approved/);
  await failsWith(create.bind!(create.parse({ name: 'projects' }), signal), 'args', /already exists in Inbox/);
  await failsWith(create.bind!(create.parse({ name: 'New', parent: 'F3' }), signal), 'refused', /Sent Items or Drafts/);
});

it('an approval goes stale when a folder its card named is renamed, for a move and for a new folder', async () => {
  let archive = { ...ARCHIVE }, inbox = { ...INBOX }, source = 'Inbox';
  const h = organizing({
    'mail.folder': a => a.id === 'F2' ? archive : a.id === 'inbox' || a.id === 'F0' ? inbox : FOLDERS.find(f => f.id === a.id),
    'mail.folders': () => ({ folders: [inbox, PROJECTS, archive, SENT], truncated: false }),
    'mail.targets': a => a.ids.map((id: string) => target(id, { folderPath: source })),
  });
  const move = h.tool('outlook_move_messages');
  const a = move.parse({ ids: ['AB12'], folder: 'F2' });
  const bound = await move.bind!(a, signal);
  // Same folder id, new name: the card the owner approved said "Archive".
  archive = { ...ARCHIVE, name: 'Legal Hold', path: 'Legal Hold' };
  await failsWith(move.run(a, signal, bound.fingerprint), 'refused', /changed after it was approved/);
  archive = { ...ARCHIVE };
  // A renamed source folder changes what the card showed for each message too.
  source = 'Inbox (old)';
  await failsWith(move.run(a, signal, bound.fingerprint), 'refused', /changed after it was approved/);
  source = 'Inbox';
  await move.run(a, signal, bound.fingerprint);
  expect(h.request).toHaveBeenLastCalledWith('mail.move', expect.objectContaining({ folder: 'F2', folderPath: 'Archive' }));
  const create = h.tool('outlook_create_mail_folder');
  const c = create.parse({ name: 'Receipts' });
  const made = await create.bind!(c, signal);
  inbox = { ...INBOX, name: 'Old mail', path: 'Old mail' };
  await failsWith(create.run(c, signal, made.fingerprint), 'refused', /changed after it was approved/);
  expect(h.request.mock.calls.some(([op]) => op === 'mail.createFolder')).toBe(false);
});

it('binds which added categories are new, and the card says a new one will be created', async () => {
  let known = [{ name: 'Finance', color: 7 }, { name: 'Travel', color: 3 }];
  const h = organizing({ 'mail.categories': () => known });
  const update = h.tool('outlook_update_messages');
  const a = update.parse({ ids: ['AB12'], addCategories: ['Travel'] });
  const bound = await update.bind!(a, signal);
  expect(bound.card![0]).toEqual({ label: 'Add categories', value: 'Travel' });
  // The owner deletes Travel while the card waits: the call would now create it, which the card never said.
  known = [{ name: 'Finance', color: 7 }];
  await failsWith(update.run(a, signal, bound.fingerprint), 'refused', /changed after it was approved/);
  expect(h.request.mock.calls.some(([op]) => op === 'mail.update')).toBe(false);
  const again = await update.bind!(a, signal);
  expect(again.card![0]).toEqual({ label: 'Add categories', value: 'Travel (new: added to your Outlook categories)' });
  await update.run(a, signal, again.fingerprint);
  expect(h.request).toHaveBeenLastCalledWith('mail.update', expect.objectContaining({ addCategories: ['Travel'], createCategories: ['Travel'] }));
});

it('flags only mail messages, keeps the flag and due date of mail already flagged, and says so', async () => {
  const h = organizing({
    'mail.targets': a => a.ids.map((id: string) => id === 'EF56' ? target(id, { kind: 'meeting_request', subject: 'Planning' }) : target(id, { flag: id === 'CD34' ? 'flagged' : 'none' })),
    'mail.update': a => ({ updated: a.ids, failed: [], flagKept: ['CD34'] }),
  });
  const update = h.tool('outlook_update_messages');
  // An invitation cannot take a flag: refused at the card, before anything (a new category included) is changed.
  await failsWith(update.bind!(update.parse({ ids: ['AB12', 'EF56'], flag: 'flag', addCategories: ['Brand New'] }), signal), 'args', /leave out "Planning" \(meeting request\)/);
  // Other changes to an invitation are fine.
  expect((await update.bind!(update.parse({ ids: ['EF56'], read: true }), signal)).card![0]).toEqual({ label: 'Mark as', value: 'Read' });
  const a = update.parse({ ids: ['AB12', 'CD34'], flag: 'flag' });
  const bound = await update.bind!(a, signal);
  expect(bound.card![0]).toEqual({ label: 'Flag', value: 'Flag for follow-up (1 already flagged keep their flag and due date)' });
  expect(await update.run(a, signal, bound.fingerprint)).toEqual({ updated: 2, flagLeftAsIs: { ids: ['CD34'], note: expect.stringMatching(/due dates were left as they were/) } });
});

it('keeps the largest organizing card within what the approval store keeps, so it survives a restart', async () => {
  const ids = Array.from({ length: HYPER_BOTS_MAIL_BATCH }, (_, i) => 'A' + i.toString(16).padStart(3, '0'));
  const long = (n: number, text: string) => text.repeat(Math.ceil(n / text.length)).slice(0, n);
  const h = organizing({ 'mail.targets': a => a.ids.map((id: string) => target(id, {
    subject: long(4096, 'Quarterly report דוח 𝔸 "quoted" '), from: { name: long(1024, 'Dana Levi-Cohen '), email: long(1000, 'd') + '@corp.example' },
    folderPath: long(4096, 'Clients/Acme/'),
  })) });
  const move = h.tool('outlook_move_messages');
  const bound = await move.bind!(move.parse({ ids, folder: 'F2' }), signal);
  for (const cardRow of bound.card!) expect(cardRow.value.length).toBeLessThanOrEqual(20000);
  const dir = mkdtempSync(join(tmpdir(), 'hyper-bots-mail-card-'));
  try {
    const file = join(dir, 'hyper-bots.json');
    let store = new HyperBotsStore(file);
    const run = store.createRun({ roomId: 'r1', botId: 'scout', triggerMessageId: 'm1', model: 'gpt-x', transcript: [{ role: 'user' as const, content: 'file these' }] });
    const { approval } = store.createApproval({ runId: run.id, roomId: 'r1', botId: 'scout', toolCallId: 'c1', tool: 'outlook_move_messages', access: 'write', args: { ids, folder: 'F2' },
      summary: 'Move 50 Outlook messages to another mail folder', status: 'pending', decidedBy: null, destination: bound.destination, fingerprint: bound.fingerprint, card: bound.card });
    store = new HyperBotsStore(file);
    expect(store.getApproval(approval.id)).toMatchObject({ status: 'pending', card: bound.card, error: null });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('always shows the sender address on an organizing card, shortening a long display name instead', async () => {
  const name = 'Dana Levi-Cohen, Head of Regional Partnerships and Strategic Vendor Relations for Europe, Middle East and Africa (EMEA) Region';
  expect(name.length).toBeGreaterThan(100);
  const h = organizing({ 'mail.targets': a => a.ids.map((id: string) => target(id, { from: { name, email: 'dana.levi-cohen@partners.corp.example' } })) });
  const move = h.tool('outlook_move_messages');
  const bound = await move.bind!(move.parse({ ids: ['AB12'], folder: 'F2' }), signal);
  const line = bound.card![1]!.value;
  expect(line).toContain('<dana.levi-cohen@partners.corp.example>');
  expect(line).toContain('\u2068Dana Levi-Cohen, Head of');
  expect(line).not.toContain('(EMEA) Region');
  // An address longer than any valid one keeps its start and its domain.
  const huge = organizing({ 'mail.targets': a => a.ids.map((id: string) => target(id, { from: { name: '', email: 'x'.repeat(900) + '@far.example' } })) }).tool('outlook_move_messages');
  const hugeLine = (await huge.bind!(huge.parse({ ids: ['AB12'], folder: 'F2' }), signal)).card![1]!.value;
  expect(hugeLine).toMatch(/from x+…x+@far\.example, /);
  expect(hugeLine.length).toBeLessThanOrEqual(390);
});

it('refuses a stored list call that asked for a later page by offset instead of quietly returning the first page', async () => {
  const h = organizing({ 'mail.list': () => ({ items: [mail({ at: '2026-11-17T07:00:00.0000000Z' })], more: true, capped: false, scan: null }) });
  const list = h.tool('outlook_list_messages');
  // What an approval stored before mail was paged by cursor holds: the old parsed arguments, with offset.
  const stored = { folder: 'inbox', unreadOnly: false, from: '', subject: '', offset: 10, max: 10, preview: true };
  await failsWith(list.run(stored, signal, 'outlook:local-mail'), 'refused', /no longer takes.*without offset.*nextCursor/s);
  expect(h.request.mock.calls.some(([op]) => op === 'mail.list')).toBe(false);
  // Offset 0 was the first page, which is what the call returns now.
  expect(await list.run({ ...stored, offset: 0 }, signal, 'outlook:local-mail')).toMatchObject({ messages: [{ id: ID }], nextCursor: expect.any(String) });
  expect(h.request).toHaveBeenLastCalledWith('mail.list', expect.objectContaining({ after: null }));
});

it('says when mail Outlook gave no time for was left out of a page', async () => {
  const h = organizing({ 'mail.list': () => ({ items: [mail({ at: '2026-11-17T07:00:00.0000000Z' })], more: false, capped: false, scan: null, unreadable: 2 }) });
  const list = h.tool('outlook_list_messages');
  expect(await list.run(list.parse({}), signal, 'outlook:local-mail')).toMatchObject({ note: expect.stringMatching(/no received time for 2 messages/) });
});

it('pages mail folders that do not fit one stored result, so every folder id stays reachable', async () => {
  const many = Array.from({ length: 100 }, (_, i) => ({ id: 'F' + i.toString(16).padStart(299, '0'), name: 'Box ' + i, path: 'Inbox/Box ' + i, kind: 'folder', items: 1, unread: 0, moveInto: true }));
  const list = organizing({ 'mail.folders': () => ({ folders: many, truncated: false }) }).tool('outlook_list_mail_folders');
  const seen: string[] = [];
  let offset: number | undefined = 0, calls = 0;
  while (offset !== undefined && calls++ < 20) {
    const page = await list.run(list.parse({ offset }), signal) as { folders: { id: string }[]; nextOffset?: number; note?: string };
    expect(JSON.stringify(page).length).toBeLessThanOrEqual(HYPER_BOTS_MAX_RESULT);
    seen.push(...page.folders.map(f => f.id));
    if (page.nextOffset !== undefined) expect(page.note).toMatch(/offset set to nextOffset/);
    offset = page.nextOffset;
  }
  expect(calls).toBeGreaterThan(1);
  expect(seen).toEqual(many.map(f => f.id));
  // An approval stored before folders were paged runs from the first folder.
  expect((await list.run({} as never, signal) as { folders: unknown[] }).folders[0]).toMatchObject({ id: many[0]!.id });
});

it('lists mail for an approval stored before preview existed, with the default preview', async () => {
  const h = organizing({ 'mail.list': () => ({ items: [], more: false, capped: false, scan: null }) });
  await h.tool('outlook_list_messages').run({ folder: 'inbox', unreadOnly: false, max: 10 } as never, signal);
  expect(h.request).toHaveBeenLastCalledWith('mail.list', expect.objectContaining({ preview: true, from: '', subject: '', after: null }));
});
