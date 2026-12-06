import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HYPER_BOTS_CORE_FORBIDDEN_SETTINGS_PAGES, HYPER_BOTS_CORE_LOCALES, HYPER_BOTS_CORE_PERSONAL, HYPER_BOTS_CORE_SETTINGS_PAGES } from '@shared/HyperBotsCorePersonal';
import type { HyperDesktopOpenMainTarget, HyperDesktopSettingsScope } from '@shared/HyperDesktop';
import { ErrorCode } from '@shared/protobuf/hyper-error/code_pb';
import { HyperErrorSchema } from '@shared/protobuf/hyper-error/errors_pb';
import { WorkspaceLatestPBSchema, WorkspacePBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { UserDateFormatPB, UserTimeFormatPB } from '@shared/protobuf/hyper-user/date_time_pb';
import { RepeatedReminderPBSchema } from '@shared/protobuf/hyper-user/reminder_pb';
import { RepeatedViewPBSchema, ViewLayoutPB } from '@shared/protobuf/hyper-folder/view_pb';
import { UpdateUserProfilePayloadPBSchema, UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { AppearanceSettingsPBSchema, DateTimeSettingsPBSchema, NotificationSettingsPBSchema, ThemeModePB } from '@shared/protobuf/hyper-user/user_setting_pb';
import { AuthTypePB, WorkspaceTypePB } from '@shared/protobuf/hyper-user/workspace_pb';
import { hyperBotsReadIdentity } from './HyperBotsHub';
import { HYPER_BOTS_CORE_PERSONAL_EVENTS, hyperBotsCorePersonalTools } from './HyperBotsCorePersonal';
import type { HyperBotsProjectRequest } from './HyperBotsProjectCore';
import { HyperReminders, hyperRemindersBots } from './HyperReminders';
import { HyperBotsToolError } from './HyperBotsRuntime';
import { Status } from './core/protocol';
import type { HyperCloudReminder } from '../../../../hypercloud/server/src/HyperCloudReminderProtocol';

/** Renderer constants, read from the renderer source (main tests cannot import renderer modules). */
const rendererSource = (path: string) => readFileSync(new URL(`../renderer/features/settings/${path}`, import.meta.url), 'utf8');
function settingsPages(): string[] {
  const source = rendererSource('settings-dialog-store.ts');
  const start = source.indexOf('export enum SettingsPage {');
  return [...source.slice(start, source.indexOf('\n}', start)).matchAll(/^\s+\w+ = '([^']+)',/gm)].map(match => match[1]!);
}
function supportedLocales(): string[] {
  const source = rendererSource('language.ts');
  const start = source.indexOf('export const FLUTTER_SUPPORTED_LOCALES = [');
  return [...source.slice(start, source.indexOf('] as const', start)).matchAll(/'([^']+)'/g)].map(match => match[1]!);
}

const signal = new AbortController().signal;
const WORKSPACE = '1f0e7a52-9c1b-4d43-8b1e-2a7e7c4c9d10';
const ok = <D extends DescMessage>(schema: D, value: MessageInitShape<D>) => ({ status: Status.Ok, payload: toBinary(schema, create(schema, value)) });
const empty = () => ({ status: Status.Ok, payload: new Uint8Array() });
const failed = (code: ErrorCode) => ({ ...ok(HyperErrorSchema, { code, msg: 'raw diagnostic' }), status: Status.Err });
/** A whole minute about `hours` from now (reminder times are set to the minute). */
const inHours = (hours: number) => new Date(Math.ceil((Date.now() + hours * 3600_000) / 60_000) * 60_000).toISOString();

const directories: string[] = [];
const stores: HyperReminders[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.invalidate();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** A HyperCloud reminder service for the store: `write` acknowledges a change, or throws to leave it pending. */
type ReminderCloud = NonNullable<ConstructorParameters<typeof HyperReminders>[0]['cloud']>;
function reminderCloud(acknowledge: boolean): ReminderCloud {
  const remote = new Map<string, HyperCloudReminder>();
  return {
    identity: () => ({ origin: 'https://example.test', userId: '44c261bb-78f1-4156-9aa4-96b8e4d12050', accountId: '7' }),
    list: async () => ({ emailAvailable: true, reminders: [...remote.values()] }),
    write: async (_workspaceId, change) => {
      if (!acknowledge) throw new Error('offline');
      const saved = { ...change, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), emailedAt: null, emailUncertain: false };
      remote.set(change.id, saved);
      return saved;
    },
  };
}

async function fixture(options: { cloud?: boolean; reminderCloud?: ReminderCloud } = {}) {
  const state = {
    workspaceId: WORKSPACE,
    profile: create(UserProfilePBSchema, { id: 7n, email: 'owner@example.com', name: 'Owner', iconUrl: '🦊', token: '{"access_token":"secret-token"}',
      userAuthType: options.cloud === false ? AuthTypePB.Local : AuthTypePB.Server, workspaceType: options.cloud === false ? WorkspaceTypePB.LocalW : WorkspaceTypePB.ServerW }),
    appearance: create(AppearanceSettingsPBSchema, { theme: 'Default', themeMode: ThemeModePB.System, font: '', locale: { languageCode: 'en', countryCode: 'US' }, isMenuCollapsed: true }),
    dateTime: create(DateTimeSettingsPBSchema, { dateFormat: UserDateFormatPB.Friendly, timeFormat: UserTimeFormatPB.TwentyFourHour, timezoneId: 'Asia/Jerusalem' }),
    notifications: true,
    inbox: create(RepeatedReminderPBSchema, { items: [
      { id: 'r1', objectId: 'page-1', scheduledAt: 1_700_000_000n, isRead: true, title: 'Old mention', message: 'Seen' },
      { id: 'r2', objectId: 'page-2', scheduledAt: 1_800_000_000n, isRead: false, title: 'Review', message: 'Please review the plan', meta: { secret: 'x' } },
      // Not in the inbox panel: its page is gone; its mention could not be read. r4 is archived (the panel's Archived tab).
      { id: 'r3', objectId: 'page-gone', scheduledAt: 1_760_000_000n, isRead: false, title: 'Deleted page', message: 'Gone' },
      { id: 'r4', objectId: 'page-1', scheduledAt: 1_750_000_000n, isRead: false, title: 'Archived', message: 'Old', meta: { is_archived: 'true' } },
      { id: 'r5', objectId: 'page-doc', scheduledAt: 1_720_000_000n, isRead: false, title: 'Mention', message: 'Removed mention', meta: { block_id: 'b1' } },
    ] }).items,
    events: [] as string[],
    writes: [] as { event: string; payload: unknown }[],
    fail: undefined as ((event: string) => ErrorCode | 'transport' | undefined) | undefined,
    /** Called for every core event before it is answered (e.g. to change something in the middle of a call). */
    onEvent: undefined as ((event: string) => void) | undefined,
  };
  const record = <D extends DescMessage>(event: string, schema: D, payload: Uint8Array) => { const value = fromBinary(schema, payload); state.writes.push({ event, payload: value }); return value; };
  const request: HyperBotsProjectRequest = vi.fn(async (event: string, payload: Uint8Array) => {
    state.events.push(event);
    state.onEvent?.(event);
    const failure = state.fail?.(event);
    if (failure === 'transport') throw new Error('lost');
    if (failure !== undefined) return failed(failure);
    switch (event) {
      case 'GetUserProfile': return ok(UserProfilePBSchema, state.profile);
      case 'GetCurrentWorkspaceSetting': return ok(WorkspaceLatestPBSchema, { workspaceId: state.workspaceId });
      case 'ReadCurrentWorkspace': return ok(WorkspacePBSchema, { id: state.workspaceId, name: state.workspaceId === WORKSPACE ? 'Team' : 'Other team' });
      case 'GetAllReminders': return ok(RepeatedReminderPBSchema, { items: state.inbox });
      case 'GetAllViews': return ok(RepeatedViewPBSchema, { items: [{ id: 'page-1', layout: ViewLayoutPB.Grid }, { id: 'page-2', layout: ViewLayoutPB.Grid }, { id: 'page-doc', layout: ViewLayoutPB.Document }] });
      case 'OpenDocument': return failed(ErrorCode.RecordNotFound);
      case 'GetAppearanceSetting': return ok(AppearanceSettingsPBSchema, state.appearance);
      case 'SetAppearanceSetting': state.appearance = record(event, AppearanceSettingsPBSchema, payload); return empty();
      case 'GetDateTimeSettings': return ok(DateTimeSettingsPBSchema, state.dateTime);
      case 'SetDateTimeSettings': state.dateTime = record(event, DateTimeSettingsPBSchema, payload); return empty();
      case 'GetNotificationSettings': return ok(NotificationSettingsPBSchema, { notificationsEnabled: state.notifications });
      case 'SetNotificationSettings': state.notifications = record(event, NotificationSettingsPBSchema, payload).notificationsEnabled; return empty();
      case 'UpdateUserProfile': {
        const args = record(event, UpdateUserProfilePayloadPBSchema, payload);
        if (args.oneOfName.case === 'name') state.profile.name = args.oneOfName.value;
        return empty();
      }
      default: throw new Error(`Unexpected event ${event}`);
    }
  });
  const identity = (await hyperBotsReadIdentity(request))!;
  const directory = mkdtempSync(join(tmpdir(), 'hypertask-core-personal-'));
  directories.push(directory);
  const store = new HyperReminders({ directory, changed: () => {}, notify: () => {}, focus: () => {}, cloud: options.reminderCloud });
  stores.push(store);
  let current = true;
  const reminders = hyperRemindersBots(store, async (userKey, workspaceId, operation) => {
    if (!current || userKey !== identity.key || workspaceId !== state.workspaceId) return null;
    store.activate(identity.key, '7');
    return { value: operation() };
  });
  const opened: HyperDesktopOpenMainTarget[] = [];
  const reloads: HyperDesktopSettingsScope[] = [];
  const tools = hyperBotsCorePersonalTools({ request, userKey: identity.key, openMain: async target => { opened.push(target); }, reminders: () => reminders, settingsChanged: scope => reloads.push(scope) });
  const tool = (name: string) => tools.find(item => item.name === name)!;
  const exec = async (name: string, args: unknown) => {
    const found = tool(name), parsed = found.parse(args);
    const approved = found.bind ? await found.bind(parsed, signal) : null;
    return { binding: approved, result: await found.run(parsed, signal, approved?.fingerprint) as Record<string, unknown> };
  };
  return { state, request, tools, tool, exec, opened, reloads, store, identity, setCurrent: (value: boolean) => { current = value; } };
}

const refusal = async (promise: Promise<unknown>, pattern: RegExp) => {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(HyperBotsToolError);
  expect((error as HyperBotsToolError).kind).not.toBe('transport');
  expect((error as Error).message).toMatch(pattern);
};

describe('personal core tools', () => {
  it('declares one catalog entry per implementation, with remove as the only destructive tool', async () => {
    const t = await fixture();
    expect(t.tools.map(item => item.name).sort()).toEqual(Object.keys(HYPER_BOTS_CORE_PERSONAL.tools).sort());
    expect(Object.entries(HYPER_BOTS_CORE_PERSONAL.tools).filter(([, info]) => info.destructive).map(([name]) => name)).toEqual(['hypertask_remove_reminder']);
    for (const item of t.tools) {
      expect(item.parameters).toMatchObject({ type: 'object', additionalProperties: false });
      expect(item.bind, item.name).toBeTypeOf('function');
    }
  });

  it('keeps its language and settings-page lists in step with the renderer', () => {
    expect([...HYPER_BOTS_CORE_LOCALES]).toEqual(supportedLocales());
    const pages = settingsPages();
    expect(pages).toContain('appearance');
    for (const page of HYPER_BOTS_CORE_SETTINGS_PAGES) expect(pages.includes(page) || /^connections\/\w+$/.test(page), page).toBe(true);
  });

  it('validates arguments strictly', async () => {
    const t = await fixture();
    const bad: [string, unknown][] = [
      ['hypertask_create_reminder', { title: 'x', dueAt: 'tomorrow' }], ['hypertask_create_reminder', { title: 'Two\nlines', dueAt: inHours(1) }],
      ['hypertask_create_reminder', { title: 'x', dueAt: inHours(1), timeZone: 'Mars/Base' }], ['hypertask_create_reminder', { title: 'x', dueAt: inHours(1), extra: 1 }],
      ['hypertask_update_reminder', { reminderId: '1f0e7a52-9c1b-4d43-8b1e-2a7e7c4c9d10' }], ['hypertask_update_reminder', { reminderId: 'nope', title: 'x' }],
      ['hypertask_update_appearance', {}], ['hypertask_update_appearance', { language: 'xx-YY' }], ['hypertask_update_appearance', { font: 'url(evil)' }],
      ['hypertask_update_appearance', { theme: 'Dark' }], ['hypertask_update_date_time_format', { dateFormat: 'roman' }], ['hypertask_set_notifications', {}],
      ['hypertask_update_display_name', { name: '' }], ['hypertask_update_display_name', { name: 'x'.repeat(101) }], ['hypertask_list_inbox', { limit: 101 }],
    ];
    for (const [name, args] of bad) expect(() => t.tool(name).parse(args), `${name} ${JSON.stringify(args)}`).toThrow(HyperBotsToolError);
  });

  it('never reaches sign-in, password, email, account, cloud, AI, certificate, Developer mode or bot settings', async () => {
    const t = await fixture();
    const forbidden = /password|email|sign|auth|delete|account|cloud|server|endpoint|key|certificate|developer|permission|bot/i;
    for (const name of t.tools.map(item => item.name)) expect(name, name).not.toMatch(forbidden);
    for (const event of HYPER_BOTS_CORE_PERSONAL_EVENTS) expect(event).not.toMatch(/Password|SignIn|SignOut|DeleteAccount|Cloud|Encrypt|Secret|Passcode|Magic|OAuth/);
    for (const page of ['cloud', 'ai', 'billing', 'plan', 'featureFlags', 'companyCertificates', 'connections/server', 'connections/entra']) {
      expect(() => t.tool('hypertask_open_settings').parse({ page }), page).toThrow(HyperBotsToolError);
    }
    expect(() => t.tool('hypertask_update_display_name').parse({ name: 'x', email: 'a@b.co' })).toThrow(HyperBotsToolError);
    // Run every tool once; the fake core throws on any event outside the allowlist.
    await t.exec('hypertask_get_profile', {});
    await t.exec('hypertask_get_settings', {});
    await t.exec('hypertask_list_inbox', {});
    await t.exec('hypertask_open_settings', { page: 'appearance' });
    await t.exec('hypertask_update_appearance', { themeMode: 'dark', font: 'Inter' });
    await t.exec('hypertask_update_date_time_format', { dateFormat: 'iso', timeFormat: '12h' });
    await t.exec('hypertask_set_notifications', { enabled: false });
    await t.exec('hypertask_update_display_name', { name: 'Dana' });
    const created = await t.exec('hypertask_create_reminder', { title: 'Call', dueAt: inHours(2) });
    await t.exec('hypertask_update_reminder', { reminderId: created.result.reminderId, title: 'Call back' });
    await t.exec('hypertask_list_reminders', {});
    await t.exec('hypertask_remove_reminder', { reminderId: created.result.reminderId });
    expect(new Set(t.state.events).size).toBeGreaterThan(5);
    for (const event of t.state.events) expect(HYPER_BOTS_CORE_PERSONAL_EVENTS as readonly string[]).toContain(event);
  });

  it('creates, lists, edits and removes reminders in the store the Reminders panel uses', async () => {
    const t = await fixture();
    const due = inHours(3);
    const created = await t.exec('hypertask_create_reminder', { title: 'Send the report', dueAt: due, timeZone: 'Asia/Jerusalem' });
    expect(created.binding?.card).toEqual([{ label: 'Reminder', value: '⁨Send the report⁩' }, { label: 'When', value: expect.stringContaining('(Asia/Jerusalem)') }]);
    expect(created.binding?.destination).toBe(`Your reminders in workspace ⁨Team⁩ · ID ${WORKSPACE}`);
    expect(created.result).toMatchObject({ created: true, reminderId: expect.any(String), title: 'Send the report', dueAt: due, timeZone: 'Asia/Jerusalem', email: false });
    const id = created.result.reminderId as string;
    const listed = await t.exec('hypertask_list_reminders', {});
    expect(listed.result).toMatchObject({ total: 1, items: [{ id, title: 'Send the report', kind: 'message', dueAt: due, state: 'pending' }], email: 'sign_in' });
    expect((await t.exec('hypertask_list_reminders', { query: 'nothing' })).result).toMatchObject({ total: 0 });

    const later = inHours(5);
    const updated = await t.exec('hypertask_update_reminder', { reminderId: id, dueAt: later });
    expect(updated.binding?.card?.map(row => row.label)).toEqual(['Reminder', 'New time']);
    expect(t.store.snapshot(WORKSPACE)).toMatchObject({ ok: true, value: { reminders: [{ id, input: { title: 'Send the report', dueAt: later } }] } });

    const removed = await t.exec('hypertask_remove_reminder', { reminderId: id });
    expect(removed.binding?.card).toContainEqual(expect.objectContaining({ label: 'Remove', tone: 'warning' }));
    expect(removed.result).toEqual({ removed: id, title: 'Send the report' });
    expect(t.store.snapshot(WORKSPACE)).toMatchObject({ ok: true, value: { reminders: [] } });
    await refusal(t.exec('hypertask_remove_reminder', { reminderId: id }), /No reminder with that ID/);
  });

  it('refuses past times, email without HyperCloud email, and another workspace or account', async () => {
    const t = await fixture();
    await refusal(t.exec('hypertask_create_reminder', { title: 'Late', dueAt: inHours(-1) }), /future/);
    await refusal(t.exec('hypertask_create_reminder', { title: 'Far', dueAt: inHours(24 * 366 * 6) }), /five years/);
    await refusal(t.exec('hypertask_create_reminder', { title: 'Mail', dueAt: inHours(1), email: true }), /Email reminders need/);
    t.setCurrent(false);
    await refusal(t.exec('hypertask_list_reminders', {}), /not available/);
    t.setCurrent(true);
    const other = hyperBotsCorePersonalTools({ request: t.request, userKey: 'someone-else', reminders: () => undefined });
    await refusal(other.find(item => item.name === 'hypertask_list_reminders')!.bind!({}, signal), /account changed/);
    const headless = hyperBotsCorePersonalTools({ request: t.request, userKey: t.identity.key });
    await refusal(headless.find(item => item.name === 'hypertask_list_reminders')!.run({}, signal), /not available/);
  });

  it('runs a reminder write only as approved', async () => {
    const t = await fixture();
    const id = (await t.exec('hypertask_create_reminder', { title: 'Standup', dueAt: inHours(1) })).result.reminderId as string;
    const update = t.tool('hypertask_update_reminder'), args = update.parse({ reminderId: id, title: 'Standup notes' });
    const approved = await update.bind!(args, signal);
    // The owner edits the reminder after the approval: the bot's call is refused.
    t.store.act(WORKSPACE, { type: 'save', id, input: { kind: 'message', title: 'Standup moved', dueAt: inHours(2), timeZone: 'UTC', email: false, target: null } });
    await refusal(update.run(args, signal, approved.fingerprint), /changed since approval/);
    expect(t.store.snapshot(WORKSPACE)).toMatchObject({ ok: true, value: { reminders: [{ input: { title: 'Standup moved' } }] } });
  });

  it('reads the profile without the token, the inbox, and the settings', async () => {
    const t = await fixture();
    const profile = (await t.exec('hypertask_get_profile', {})).result;
    expect(profile).toEqual({ name: 'Owner', email: 'owner@example.com', icon: '🦊', account: 'hypercloud', workspace: 'cloud' });
    expect(JSON.stringify(profile)).not.toContain('secret-token');
    // As the inbox panel shows it: due (or read), page exists, mention still there; archived items say so.
    const at = (seconds: number) => new Date(seconds * 1000).toISOString();
    const r1 = { id: 'r1', title: 'Old mention', message: 'Seen', at: at(1_700_000_000), read: true, pageId: 'page-1' };
    const r4 = { id: 'r4', title: 'Archived', message: 'Old', at: at(1_750_000_000), read: false, pageId: 'page-1', archived: true };
    expect((await t.exec('hypertask_list_inbox', {})).result).toEqual({ total: 2, offset: 0, items: [r4, r1] });
    expect((await t.exec('hypertask_list_inbox', { unreadOnly: true })).result).toEqual({ total: 1, offset: 0, items: [r4] });
    // includeHidden adds what the panel does not show (not due yet, page gone, mention gone), each marked hidden.
    const inbox = (await t.exec('hypertask_list_inbox', { unreadOnly: true, includeHidden: true })).result;
    expect(inbox).toEqual({ total: 4, offset: 0, items: [
      { id: 'r2', title: 'Review', message: 'Please review the plan', at: '2027-01-15T08:00:00.000Z', read: false, pageId: 'page-2', hidden: true },
      { id: 'r3', title: 'Deleted page', message: 'Gone', at: at(1_760_000_000), read: false, pageId: 'page-gone', hidden: true },
      r4,
      { id: 'r5', title: 'Mention', message: 'Removed mention', at: at(1_720_000_000), read: false, pageId: 'page-doc', hidden: true },
    ] });
    expect(t.tool('hypertask_list_inbox').summarize({ includeHidden: true })).toMatch(/does not show/);
    expect(JSON.stringify(inbox)).not.toContain('secret');
    expect((await t.exec('hypertask_get_settings', {})).result).toEqual({
      appearance: { themeMode: 'system', font: 'system', language: 'en-US' },
      dateTime: { dateFormat: 'friendly', timeFormat: '24h', timeZone: 'Asia/Jerusalem' },
      notifications: { enabled: true },
    });
    expect(t.state.writes).toEqual([]);
  });

  it('changes appearance with a read-modify-write and tells the window to re-read it', async () => {
    const t = await fixture();
    const { binding, result } = await t.exec('hypertask_update_appearance', { themeMode: 'dark', font: 'Noto Sans Hebrew' });
    expect(binding?.card).toEqual([
      { label: 'Light/dark mode', value: 'System → Dark' }, { label: 'Font', value: 'system → Noto Sans Hebrew' },
    ]);
    expect(result).toEqual({ themeMode: 'dark', font: 'Noto Sans Hebrew' });
    // Everything else in the message is kept, including the owner's language.
    expect(t.state.appearance).toMatchObject({ theme: 'Default', themeMode: ThemeModePB.Dark, font: 'Noto Sans Hebrew', locale: { languageCode: 'en', countryCode: 'US' }, isMenuCollapsed: true });
    expect(t.reloads).toEqual(['appearance']);
    await t.exec('hypertask_update_appearance', { font: 'system' });
    expect(t.state.appearance.font).toBe('');
  });

  it('never changes the app language or direction, and says so instead of ignoring the request', async () => {
    const t = await fixture();
    const tool = t.tool('hypertask_update_appearance');
    expect(JSON.stringify(tool.parameters)).not.toMatch(/language|locale/i);
    expect(tool.description).toMatch(/cannot change the app language/);
    for (const args of [{ language: 'he' }, { themeMode: 'dark', language: 'he' }, { font: 'Inter', locale: 'he' }, { Language: 'en-US' }]) {
      expect(() => tool.parse(args), JSON.stringify(args)).toThrow(/Bots cannot change the app language/);
    }
    await expect(t.exec('hypertask_update_appearance', { themeMode: 'dark', language: 'he' })).rejects.toThrow(HyperBotsToolError);
    expect(t.state.appearance.locale).toMatchObject({ languageCode: 'en', countryCode: 'US' });
    expect(t.state.appearance.themeMode).toBe(ThemeModePB.System);
    expect(t.reloads).toEqual([]);
    // The bot can still read and report the current language.
    expect((await t.exec('hypertask_get_settings', {})).result).toMatchObject({ appearance: { language: 'en-US' } });
  });

  it('refuses an appearance change when the owner changed it after approval', async () => {
    const t = await fixture();
    const tool = t.tool('hypertask_update_appearance'), args = tool.parse({ themeMode: 'light' });
    const approved = await tool.bind!(args, signal);
    t.state.appearance.themeMode = ThemeModePB.Dark;
    await refusal(tool.run(args, signal, approved.fingerprint), /changed since approval/);
    expect(t.state.writes).toEqual([]);
  });

  it('sets date/time formats and notifications', async () => {
    const t = await fixture();
    const formats = await t.exec('hypertask_update_date_time_format', { dateFormat: 'dayMonthYear', timeFormat: '12h' });
    expect(formats.binding?.card).toEqual([{ label: 'Date format', value: 'Friendly (Dec 5, 2026) → Day/Month/Year' }, { label: 'Time format', value: '24h → 12h' }]);
    expect(t.state.dateTime).toMatchObject({ dateFormat: UserDateFormatPB.DayMonthYear, timeFormat: UserTimeFormatPB.TwelveHour, timezoneId: 'Asia/Jerusalem' });
    expect((await t.exec('hypertask_set_notifications', { enabled: true })).result).toEqual({ enabled: true, unchanged: true });
    const off = await t.exec('hypertask_set_notifications', { enabled: false });
    expect(off.binding?.card).toEqual([{ label: 'Notifications', value: 'On → Off' }]);
    expect(t.state.notifications).toBe(false);
    expect(t.reloads).toEqual(['appearance', 'notifications']);
  });

  it('changes only the display name', async () => {
    const t = await fixture();
    const { binding, result } = await t.exec('hypertask_update_display_name', { name: 'Dana Levi' });
    expect(binding?.card).toEqual([{ label: 'Current name', value: '⁨Owner⁩' }, { label: 'New name', value: '⁨Dana Levi⁩' }]);
    expect(result).toEqual({ name: 'Dana Levi' });
    const payload = t.state.writes[0]!.payload as { id: bigint; oneOfName: unknown; oneOfEmail: { case?: string }; oneOfPassword: { case?: string }; oneOfIconUrl: { case?: string } };
    expect(payload).toMatchObject({ id: 7n, oneOfName: { case: 'name', value: 'Dana Levi' } });
    expect([payload.oneOfEmail.case, payload.oneOfPassword.case, payload.oneOfIconUrl.case]).toEqual([undefined, undefined, undefined]);
  });

  it('opens a Settings page in the window', async () => {
    const t = await fixture();
    expect((await t.exec('hypertask_open_settings', { page: 'connections/outlook' })).result).toEqual({ opened: 'connections/outlook' });
    expect(t.opened).toEqual([{ route: 'settings', settingsPage: 'connections/outlook' }]);
    const headless = hyperBotsCorePersonalTools({ request: t.request, userKey: t.identity.key });
    await refusal(headless.find(item => item.name === 'hypertask_open_settings')!.run({ page: 'appearance' }, signal), /window is not available/);
  });

  it('reports a lost settings write as an unknown outcome', async () => {
    const t = await fixture();
    t.state.fail = event => event === 'SetNotificationSettings' ? 'transport' : undefined;
    const error = await t.exec('hypertask_set_notifications', { enabled: false }).then(() => null, (e: unknown) => e);
    expect(error).toMatchObject({ kind: 'transport' });
    expect(t.reloads).toEqual([]);
  });

  it('opens no Settings page with sign-in, passwords, servers, keys, certificates, billing, bot permissions or Developer mode', async () => {
    const t = await fixture();
    const open = t.tool('hypertask_open_settings');
    // The AI endpoint page holds the endpoint and its credentials.
    expect(() => open.parse({ page: 'connections/ai' })).toThrow(HyperBotsToolError);
    for (const page of HYPER_BOTS_CORE_FORBIDDEN_SETTINGS_PAGES) {
      expect(() => open.parse({ page }), page).toThrow(HyperBotsToolError);
      expect(HYPER_BOTS_CORE_SETTINGS_PAGES as readonly string[], page).not.toContain(page);
    }
    // Every page and connection of the renderer is either allowed or forbidden, so a new one is audited before it is offered.
    const connectionsSource = rendererSource('settings-dialog-store.ts');
    const connectionIds = [...(connectionsSource.match(/const connections = \[([^\]]+)\]/)?.[1] ?? '').matchAll(/'([^']+)'/g)].map(match => `connections/${match[1]}`);
    expect(connectionIds).toContain('connections/ai');
    for (const page of [...settingsPages(), ...connectionIds]) {
      expect([...HYPER_BOTS_CORE_SETTINGS_PAGES, ...HYPER_BOTS_CORE_FORBIDDEN_SETTINGS_PAGES] as readonly string[], page).toContain(page);
    }
  });

  it('never runs a display-name change approved in another workspace', async () => {
    const t = await fixture();
    const tool = t.tool('hypertask_update_display_name'), args = tool.parse({ name: 'Dana' });
    const approved = await tool.bind!(args, signal);
    t.state.workspaceId = '2b0e7a52-9c1b-4d43-8b1e-2a7e7c4c9d11';
    expect((await tool.bind!(args, signal)).fingerprint).not.toBe(approved.fingerprint);
    await refusal(tool.run(args, signal, approved.fingerprint), /changed since approval/);
    expect(t.state.writes).toEqual([]);
  });

  it('names the workspace on reminder cards and never runs one approved in another workspace', async () => {
    const t = await fixture();
    const tool = t.tool('hypertask_create_reminder'), args = tool.parse({ title: 'Standup', dueAt: inHours(1) });
    const approved = await tool.bind!(args, signal);
    expect(approved.destination).toMatch(/⁨Team⁩/);
    // The owner switches workspace while the call waits: the card for the new workspace names it, and the old approval is refused.
    t.state.workspaceId = '2b0e7a52-9c1b-4d43-8b1e-2a7e7c4c9d11';
    const rebound = await tool.bind!(args, signal);
    expect(rebound.destination).toBe('Your reminders in workspace ⁨Other team⁩ · ID 2b0e7a52-9c1b-4d43-8b1e-2a7e7c4c9d11');
    await refusal(tool.run(args, signal, approved.fingerprint), /changed since approval/);
    expect(t.store.snapshot('2b0e7a52-9c1b-4d43-8b1e-2a7e7c4c9d11')).toMatchObject({ ok: true, value: { reminders: [] } });
  });

  it('never overwrites a reminder edited in the panel while the bot’s approved edit runs', async () => {
    const t = await fixture();
    const id = (await t.exec('hypertask_create_reminder', { title: 'Standup', dueAt: inHours(1) })).result.reminderId as string;
    const update = t.tool('hypertask_update_reminder'), args = update.parse({ reminderId: id, title: 'Standup notes' });
    const approved = await update.bind!(args, signal);
    // The panel saves an edit after the run checked the reminder, right before the bot's change reaches the store.
    let workspaceReads = 0;
    t.state.onEvent = event => {
      // The run checks the workspace twice while it reads the reminder, then once more right before the store call.
      if (event === 'GetCurrentWorkspaceSetting' && ++workspaceReads === 3) {
        t.store.act(WORKSPACE, { type: 'save', id, input: { kind: 'message', title: 'Standup moved', dueAt: inHours(2), timeZone: 'UTC', email: false, target: null } });
      }
    };
    await refusal(update.run(args, signal, approved.fingerprint), /changed after approval/);
    expect(t.store.snapshot(WORKSPACE)).toMatchObject({ ok: true, value: { reminders: [{ input: { title: 'Standup moved' } }] } });
    // The same for removal.
    const remove = t.tool('hypertask_remove_reminder'), removeArgs = remove.parse({ reminderId: id });
    const removal = await remove.bind!(removeArgs, signal);
    workspaceReads = 0;
    await refusal(remove.run(removeArgs, signal, removal.fingerprint), /changed after approval/);
    expect(t.store.snapshot(WORKSPACE)).toMatchObject({ ok: true, value: { reminders: [{ id }] } });
  });

  it('reports an email reminder’s cancellation as pending until HyperCloud acknowledges the removal', async () => {
    for (const acknowledge of [true, false]) {
      const t = await fixture({ reminderCloud: reminderCloud(acknowledge) });
      t.store.activate(t.identity.key, '7');
      t.store.snapshot(WORKSPACE);
      await vi.waitFor(() => expect(t.store.snapshot(WORKSPACE)).toMatchObject({ ok: true, value: { email: 'available' } }));
      const id = (await t.exec('hypertask_create_reminder', { title: 'Pay rent', dueAt: inHours(4), email: true })).result.reminderId as string;
      const { binding, result } = await t.exec('hypertask_remove_reminder', { reminderId: id });
      expect(binding?.card).toContainEqual(expect.objectContaining({ label: 'Email', value: expect.stringMatching(/until then it may still be sent/), tone: 'warning' }));
      expect(binding?.card).not.toContainEqual(expect.objectContaining({ value: expect.stringMatching(/email.*cancel+ed\b/i) }));
      expect(result).toMatchObject({ removed: id, emailCancellation: acknowledge ? 'confirmed' : 'pending' });
      if (!acknowledge) expect(result.note).toMatch(/may still be sent/);
    }
  });

  it('accepts reminder times to the minute and shows seconds of an existing time', async () => {
    const t = await fixture();
    const due = new Date(Math.ceil((Date.now() + 2 * 3600_000) / 60_000) * 60_000);
    expect(() => t.tool('hypertask_create_reminder').parse({ title: 'x', dueAt: new Date(due.getTime() + 30_000).toISOString() })).toThrow(/whole minute/);
    expect(() => t.tool('hypertask_update_reminder').parse({ reminderId: WORKSPACE, dueAt: new Date(due.getTime() + 1).toISOString() })).toThrow(/whole minute/);
    // A reminder snoozed in the panel can be due at any second: its card shows the seconds.
    t.store.activate(t.identity.key, '7');
    t.store.act(WORKSPACE, { type: 'save', input: { kind: 'message', title: 'Snoozed', dueAt: new Date(due.getTime() + 30_000).toISOString(), timeZone: 'UTC', email: false, target: null } });
    const id = (t.store.snapshot(WORKSPACE) as { value: { reminders: { id: string }[] } }).value.reminders[0]!.id;
    const card = (await t.tool('hypertask_remove_reminder').bind!({ reminderId: id }, signal)).card!;
    expect(card.find(row => row.label === 'When')?.value).toMatch(/\d{2}:\d{2}:30 \(UTC\)/);
  });
});
