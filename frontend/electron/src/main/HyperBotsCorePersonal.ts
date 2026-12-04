import { z } from 'zod';
import { HYPER_BOTS_CORE_LOCALES, HYPER_BOTS_CORE_SETTINGS_PAGES } from '@shared/HyperBotsCorePersonal';
import type { HyperBotsCardRow } from '@shared/HyperBots';
import type { HyperDesktopSettingsScope } from '@shared/HyperDesktop';
import type { HyperReminder, HyperReminderCommand, HyperRemindersResult } from '@shared/HyperReminders';
import { UserDateFormatPB, UserTimeFormatPB } from '@shared/protobuf/hyper-user/date_time_pb';
import { UpdateUserProfilePayloadPBSchema, UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { AppearanceSettingsPBSchema, DateTimeSettingsPBSchema, NotificationSettingsPBSchema, ThemeModePB, type AppearanceSettingsPB } from '@shared/protobuf/hyper-user/user_setting_pb';
import { WorkspacePBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { AuthTypePB, WorkspaceTypePB } from '@shared/protobuf/hyper-user/workspace_pb';
import { hyperReminderTimeZone } from '../../../../hypercloud/server/src/HyperCloudReminderProtocol';
import {
  hyperBotsCoreEmoji, hyperBotsCoreEvents, hyperBotsCoreFingerprint, hyperBotsCoreIsolate, hyperBotsCoreLine, hyperBotsCoreNamed, hyperBotsCorePage, hyperBotsCoreSlice,
  hyperBotsCoreTool, hyperBotsCoreVerify, hyperBotsCoreWorkspaceBinding, type HyperBotsCoreContext, type HyperBotsCoreFactory,
} from './HyperBotsCoreKit';
import { HyperBotsToolError, type HyperBotsBinding } from './HyperBotsRuntime';
import { hyperBotsCoreInboxArchived, hyperBotsCoreInboxItems } from './HyperBotsCoreSidebar';

// Core domain "personal settings & reminders" (catalog: src/shared/HyperBotsCorePersonal.ts).
// - Reminders: the main-process HyperReminders store the Reminders panel uses (context.reminders), for the runtime's
//   account and the window's current workspace. The notification inbox is read from the core (GetAllReminders) and
//   filtered by the inbox panel's own rule (@shared/HyperReminderInbox, via HyperBotsCoreSidebar), so it lists what the
//   owner sees; includeHidden adds the rest, each marked hidden.
// - Settings: the same core events as Settings → Appearance / Notifications / Account. The window caches appearance,
//   date/time and notification settings, so after a change main sends it a value-free 'reload-settings' hint
//   (context.settingsChanged) and it re-reads them from the core.
// Every core event this domain may send is in HYPER_BOTS_CORE_PERSONAL_EVENTS; nothing here reaches sign-in, password,
// email, account deletion, cloud/server, AI endpoint, certificate, Developer mode or bot settings.

/** Every core event the personal domain sends (a test checks the tools never send anything else). */
export const HYPER_BOTS_CORE_PERSONAL_EVENTS = [
  'GetUserProfile', 'GetCurrentWorkspaceSetting', 'ReadCurrentWorkspace', 'GetAllReminders', 'GetAllViews', 'OpenDocument', 'GetAppearanceSetting', 'SetAppearanceSetting',
  'GetDateTimeSettings', 'SetDateTimeSettings', 'GetNotificationSettings', 'SetNotificationSettings', 'UpdateUserProfile',
] as const;

const DATE_FORMATS = { local: UserDateFormatPB.Locally, us: UserDateFormatPB.US, iso: UserDateFormatPB.ISO, friendly: UserDateFormatPB.Friendly, dayMonthYear: UserDateFormatPB.DayMonthYear } as const;
const DATE_LABEL: Record<keyof typeof DATE_FORMATS, string> = { local: 'Local', us: 'US (MM/DD/YYYY)', iso: 'ISO (YYYY-MM-DD)', friendly: 'Friendly (Dec 5, 2026)', dayMonthYear: 'Day/Month/Year' };
const TIME_FORMATS = { '12h': UserTimeFormatPB.TwelveHour, '24h': UserTimeFormatPB.TwentyFourHour } as const;
const THEME_MODES = { light: ThemeModePB.Light, dark: ThemeModePB.Dark, system: ThemeModePB.System } as const;
const MODE_LABEL = { light: 'Light', dark: 'Dark', system: 'System' } as const;
const MAX_AHEAD_MS = 5 * 366 * 24 * 3600_000;
/** How long removing an email reminder waits for HyperCloud to confirm it. */
const REMOVE_SETTLE_MS = 5_000;

const nameOf = <T extends Record<string, number>>(map: T, value: number) => (Object.keys(map) as (keyof T & string)[]).find(key => map[key] === value);
const clip = (text: string, max = 200) => text.length > max ? text.slice(0, max) + '…' : text;
const fold = (text: string) => text.normalize('NFKC').toLocaleLowerCase();
function time(value: bigint): string | undefined {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const date = new Date(n < 1e11 ? n * 1000 : n);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}
const localZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
function when(iso: string, zone: string): string {
  // A time with seconds (e.g. a snoozed reminder) is shown with them, so the card never rounds what will happen.
  const seconds = Date.parse(iso) % 60_000 !== 0;
  try { return `${new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: seconds ? 'medium' : 'short', timeZone: zone }).format(new Date(iso))} (${zone})`; }
  catch { return iso; }
}
const row = (label: string, value: string, extra?: Partial<HyperBotsCardRow>): HyperBotsCardRow => ({ label, value, ...extra });
const localeOf = (pb: AppearanceSettingsPB) => pb.locale?.languageCode ? (pb.locale.countryCode ? `${pb.locale.languageCode}-${pb.locale.countryCode}` : pb.locale.languageCode) : null;

const reminderId = z.uuid().describe('Reminder ID returned by hypertask_list_reminders.');
const title = hyperBotsCoreLine(300).refine(value => value.isWellFormed(), 'Use valid text.');
// Whole minutes only, as the Reminders panel sets them: the approval card shows hours and minutes.
const dueAt = z.iso.datetime({ offset: true }).refine(value => Date.parse(value) % 60_000 === 0, 'Use a whole minute, without seconds.')
  .describe('When to remind, to the minute: ISO 8601 with an offset, e.g. 2026-12-05T09:00:00+02:00. Must be in the future.');
const timeZone = hyperReminderTimeZone.optional().describe('IANA time zone shown with the reminder, e.g. Asia/Jerusalem. Defaults to this computer’s.');
const email = z.boolean().optional().describe('Also email the owner at that time (needs HyperCloud sign-in).');
const listRemindersArgs = z.strictObject({ query: hyperBotsCoreLine(100).optional().describe('Only reminders whose title contains this text.'), ...hyperBotsCorePage });
const createReminderArgs = z.strictObject({ title, dueAt, timeZone, email });
const updateReminderArgs = z.strictObject({ reminderId, title: title.optional(), dueAt: dueAt.optional(), timeZone, email })
  .refine(args => [args.title, args.dueAt, args.timeZone, args.email].some(value => value !== undefined), 'Give at least one change.');
const removeReminderArgs = z.strictObject({ reminderId });
const inboxArgs = z.strictObject({
  unreadOnly: z.boolean().optional(), query: hyperBotsCoreLine(100).optional(),
  includeHidden: z.boolean().optional().describe('Also list reminders the inbox panel does not show (not due yet, or their page or mention is gone), marked hidden: true. Default false.'),
  ...hyperBotsCorePage,
});
const appearanceArgs = z.strictObject({
  themeMode: z.enum(['light', 'dark', 'system']).optional().describe('Light, dark, or follow the system.'),
  font: z.string().trim().regex(/^(?:system|[A-Za-z0-9][A-Za-z0-9 ]{0,63})$/, 'Use a Google Fonts family name or "system".').optional()
    .describe('Interface font: a Google Fonts family such as Inter or Noto Sans Hebrew, or "system" for the system font.'),
  language: z.enum(HYPER_BOTS_CORE_LOCALES).optional().describe('App language (locale), e.g. en-US or he.'),
}).refine(args => args.themeMode !== undefined || args.font !== undefined || args.language !== undefined, 'Give at least one change.');
const dateTimeArgs = z.strictObject({
  dateFormat: z.enum(Object.keys(DATE_FORMATS) as [keyof typeof DATE_FORMATS, ...(keyof typeof DATE_FORMATS)[]]).optional(),
  timeFormat: z.enum(['12h', '24h']).optional(),
}).refine(args => args.dateFormat !== undefined || args.timeFormat !== undefined, 'Give a date or time format.');
const notificationsArgs = z.strictObject({ enabled: z.boolean().describe('true turns HyperTask notifications on, false turns them off.') });
const displayNameArgs = z.strictObject({ name: hyperBotsCoreLine(100).refine(value => value.isWellFormed(), 'Use valid text.') });
const openSettingsArgs = z.strictObject({ page: z.enum(HYPER_BOTS_CORE_SETTINGS_PAGES) });

const REMINDER_ERRORS: Record<Extract<HyperRemindersResult<unknown>, { ok: false }>['code'], string> = {
  unavailable: 'Reminders are not available for this account and workspace right now. Make sure HyperTask is open in this workspace, then try again.',
  invalid: 'HyperTask rejected the reminder. Its time must be in the future.',
  email_unavailable: 'Email reminders need a HyperCloud sign-in with email available for this workspace. Create it without email.',
  missing: 'That reminder no longer exists. List reminders again.',
  changed: 'The reminder changed after approval (for example in the Reminders panel); nothing was changed. List reminders again and request a new approval.',
};

function reminderItem(reminder: HyperReminder) {
  const { input } = reminder;
  return {
    id: reminder.id, title: clip(input.title), kind: input.kind, dueAt: input.dueAt, timeZone: input.timeZone, state: reminder.state,
    ...(reminder.missed && { missed: true }), ...(input.email && { email: true }), ...(input.target && { viewId: input.target.viewId, itemId: input.target.itemId }),
  };
}

export const hyperBotsCorePersonalTools: HyperBotsCoreFactory = (context: HyperBotsCoreContext) => {
  const changed = (scope: HyperDesktopSettingsScope) => { try { context.settingsChanged?.(scope); } catch { /* the window re-reads on its next start */ } };
  /** Reads are bound to the account and workspace (shown by name), so an approved read never runs in another workspace or account. */
  const fingerprintOf = (workspaceId: string) => hyperBotsCoreFingerprint([context.userKey, workspaceId]);
  const bindAccount = (_: unknown, signal: AbortSignal): Promise<HyperBotsBinding> => hyperBotsCoreWorkspaceBinding(context, signal);
  const readScope = async (signal: AbortSignal, approved?: string | null) => {
    const core = hyperBotsCoreEvents(context, signal);
    const workspaceId = await core.pin();
    hyperBotsCoreVerify(approved, fingerprintOf(workspaceId));
    return { core, workspaceId };
  };

  const store = () => {
    const reminders = context.reminders?.();
    if (!reminders) throw new HyperBotsToolError('refused', REMINDER_ERRORS.unavailable);
    return reminders;
  };
  const reminderScope = async (signal: AbortSignal) => {
    const core = hyperBotsCoreEvents(context, signal);
    const workspaceId = await core.pin();
    // Reminders belong to a workspace: every reminder card names it, so a call that follows the owner into another
    // workspace shows where it goes (its fingerprint includes the workspace too).
    let name = '';
    try {
      const workspace = await core.read('ReadCurrentWorkspace', WorkspacePBSchema);
      if (workspace.id === workspaceId) name = workspace.name;
    } catch { /* the ID alone still names the workspace */ }
    await core.pin();
    const listed = await store().list(context.userKey, workspaceId);
    if (!listed.ok) throw new HyperBotsToolError('refused', REMINDER_ERRORS[listed.code]);
    return { core, workspaceId, destination: `Your reminders in workspace ${name ? hyperBotsCoreNamed(name, workspaceId) : `ID ${workspaceId}`}`, ...listed.value };
  };
  /** `revision`: the reminder's revision the owner approved; the store refuses the change if it moved on since. */
  const act = async (scope: { core: { pin(): Promise<string> }; workspaceId: string }, command: HyperReminderCommand, options?: { revision?: number; settleMs?: number }) => {
    await scope.core.pin();
    const result = await store().act(context.userKey, scope.workspaceId, command, options);
    if (!result.ok) throw new HyperBotsToolError('refused', REMINDER_ERRORS[result.code]);
    return result.value;
  };
  const future = (iso: string) => {
    const at = Date.parse(iso);
    if (!(at > Date.now())) throw new HyperBotsToolError('refused', 'The reminder time must be in the future.');
    if (at - Date.now() > MAX_AHEAD_MS) throw new HyperBotsToolError('refused', 'Reminders can be set up to five years ahead.');
    return new Date(at).toISOString();
  };
  const findReminder = (reminders: HyperReminder[], id: string) => {
    const reminder = reminders.find(item => item.id === id);
    if (!reminder) throw new HyperBotsToolError('refused', 'No reminder with that ID in the current workspace. Use an ID from hypertask_list_reminders.');
    return reminder;
  };

  // Each write has one scope: it resolves what the call changes, its approval card and its fingerprint, used by both
  // bind and run (which verifies the approved fingerprint before changing anything).
  const createScope = async (args: z.output<typeof createReminderArgs>, signal: AbortSignal) => {
    const scope = await reminderScope(signal);
    const due = future(args.dueAt), zone = args.timeZone ?? localZone(), mail = args.email ?? false;
    if (mail && scope.email !== 'available') throw new HyperBotsToolError('refused', REMINDER_ERRORS.email_unavailable);
    const fingerprint = hyperBotsCoreFingerprint([context.userKey, scope.workspaceId, 'reminder-create', scope.destination, args.title, due, zone, mail]);
    const card = [row('Reminder', hyperBotsCoreIsolate(args.title)), row('When', when(due, zone)), ...(mail ? [row('Email', 'Also emailed to you at that time')] : [])];
    return { scope, input: { kind: 'message' as const, title: args.title, dueAt: due, timeZone: zone, email: mail, target: null }, fingerprint,
      binding: { destination: scope.destination, fingerprint, card } };
  };
  const updateScope = async (args: z.output<typeof updateReminderArgs>, signal: AbortSignal) => {
    const scope = await reminderScope(signal);
    const reminder = findReminder(scope.reminders, args.reminderId), old = reminder.input;
    if (args.dueAt === undefined && !(Date.parse(old.dueAt) > Date.now())) throw new HyperBotsToolError('refused', 'This reminder’s time has passed. Give a new dueAt with the change.');
    const due = future(args.dueAt ?? old.dueAt);
    const mail = args.email ?? old.email;
    if (mail && !old.email && scope.email !== 'available') throw new HyperBotsToolError('refused', REMINDER_ERRORS.email_unavailable);
    const input = { ...old, title: args.title ?? old.title, dueAt: due, timeZone: args.timeZone ?? old.timeZone, email: mail };
    const fingerprint = hyperBotsCoreFingerprint([context.userKey, scope.workspaceId, 'reminder-update', scope.destination, reminder.id, reminder.revision, input]);
    const card = [row('Reminder', hyperBotsCoreIsolate(clip(old.title))),
      ...(input.title !== old.title ? [row('New title', hyperBotsCoreIsolate(input.title))] : []),
      ...(input.dueAt !== old.dueAt || input.timeZone !== old.timeZone ? [row('New time', when(input.dueAt, input.timeZone))] : []),
      ...(input.email !== old.email ? [row('Email', input.email ? 'Also emailed to you' : 'No email')] : [])];
    return { scope, reminder, input, fingerprint, binding: { destination: scope.destination, fingerprint, card } };
  };
  const removeScope = async (args: z.output<typeof removeReminderArgs>, signal: AbortSignal) => {
    const scope = await reminderScope(signal);
    const reminder = findReminder(scope.reminders, args.reminderId);
    const fingerprint = hyperBotsCoreFingerprint([context.userKey, scope.workspaceId, 'reminder-remove', scope.destination, reminder.id, reminder.revision, reminder.input, reminder.emailedAt]);
    const email = reminder.input.email ? reminder.emailedAt ? `Already emailed on ${when(reminder.emailedAt, reminder.input.timeZone)}.`
      : 'HyperCloud cancels the scheduled email once it confirms the removal; until then it may still be sent. The result says whether it confirmed.' : null;
    const card = [row('Reminder', hyperBotsCoreIsolate(clip(reminder.input.title))), row('When', when(reminder.input.dueAt, reminder.input.timeZone)),
      row('Remove', 'The reminder is deleted and will not fire in HyperTask.', { tone: 'warning' }),
      ...(email ? [row('Email', email, { tone: 'warning', long: true })] : [])];
    return { scope, reminder, fingerprint, binding: { destination: scope.destination, fingerprint, card } };
  };
  const appearanceScope = async (args: z.output<typeof appearanceArgs>, signal: AbortSignal) => {
    const core = hyperBotsCoreEvents(context, signal);
    const workspaceId = await core.pin();
    const current = await core.read('GetAppearanceSetting', AppearanceSettingsPBSchema);
    const mode = nameOf(THEME_MODES, current.themeMode) ?? 'system', font = current.font || 'system', language = localeOf(current);
    const fingerprint = hyperBotsCoreFingerprint([context.userKey, workspaceId, 'appearance', mode, font, language, args.themeMode, args.font, args.language]);
    const card = [
      ...(args.themeMode !== undefined ? [row('Light/dark mode', `${MODE_LABEL[mode]} → ${MODE_LABEL[args.themeMode]}`)] : []),
      ...(args.font !== undefined ? [row('Font', `${font} → ${args.font}`)] : []),
      ...(args.language !== undefined ? [row('Language', `${language ?? 'Default'} → ${args.language}`)] : []),
    ];
    return { core, current, fingerprint, binding: { destination: 'Your appearance settings', fingerprint, card } };
  };
  const dateTimeScope = async (args: z.output<typeof dateTimeArgs>, signal: AbortSignal) => {
    const core = hyperBotsCoreEvents(context, signal);
    const workspaceId = await core.pin();
    const current = await core.read('GetDateTimeSettings', DateTimeSettingsPBSchema);
    const date = nameOf(DATE_FORMATS, current.dateFormat), clock = nameOf(TIME_FORMATS, current.timeFormat);
    const fingerprint = hyperBotsCoreFingerprint([context.userKey, workspaceId, 'date-time', date, clock, args.dateFormat, args.timeFormat]);
    const card = [
      ...(args.dateFormat !== undefined ? [row('Date format', `${date ? DATE_LABEL[date] : 'Default'} → ${DATE_LABEL[args.dateFormat]}`)] : []),
      ...(args.timeFormat !== undefined ? [row('Time format', `${clock ?? 'Default'} → ${args.timeFormat}`)] : []),
    ];
    return { core, current, fingerprint, binding: { destination: 'Your date and time settings', fingerprint, card } };
  };
  const notificationsScope = async (args: z.output<typeof notificationsArgs>, signal: AbortSignal) => {
    const core = hyperBotsCoreEvents(context, signal);
    const workspaceId = await core.pin();
    const current = await core.read('GetNotificationSettings', NotificationSettingsPBSchema);
    const fingerprint = hyperBotsCoreFingerprint([context.userKey, workspaceId, 'notifications', current.notificationsEnabled, args.enabled]);
    const card = [row('Notifications', `${current.notificationsEnabled ? 'On' : 'Off'} → ${args.enabled ? 'On' : 'Off'}`)];
    return { core, current, fingerprint, binding: { destination: 'Your notification settings', fingerprint, card } };
  };
  const displayNameScope = async (args: z.output<typeof displayNameArgs>, signal: AbortSignal) => {
    const core = hyperBotsCoreEvents(context, signal);
    const workspaceId = await core.pin();
    const profile = await core.read('GetUserProfile', UserProfilePBSchema);
    // The workspace too: an approval given in one workspace never runs after the owner switched to another.
    const fingerprint = hyperBotsCoreFingerprint([context.userKey, workspaceId, 'display-name', profile.id.toString(), profile.name, args.name]);
    const card = [row('Current name', hyperBotsCoreIsolate(clip(profile.name))), row('New name', hyperBotsCoreIsolate(args.name))];
    return { core, profile, fingerprint, binding: { destination: 'Your HyperTask profile', fingerprint, card } };
  };

  return [
    hyperBotsCoreTool('hypertask_list_reminders', listRemindersArgs,
      'List the owner’s upcoming and fired reminders in the current workspace (the Reminders panel), soonest first, with IDs. Paged.',
      () => 'List reminders',
      async (args, signal, fingerprint) => {
        const { workspaceId, reminders, email: emailStatus } = await reminderScope(signal);
        hyperBotsCoreVerify(fingerprint, fingerprintOf(workspaceId));
        const query = args.query && fold(args.query);
        return { ...hyperBotsCoreSlice(reminders.filter(item => !query || fold(item.input.title).includes(query)).map(reminderItem), args.offset, args.limit), email: emailStatus };
      }, { bind: bindAccount }),
    hyperBotsCoreTool('hypertask_list_inbox', inboxArgs,
      'List the notification inbox (mentions and page reminders) as the owner’s inbox panel shows it, newest first; archived items carry archived: true. Paged.',
      args => args.includeHidden ? 'Read the notification inbox, including items it does not show' : 'Read the notification inbox',
      async (args, signal, fingerprint) => {
        const { core } = await readScope(signal, fingerprint);
        // The panel's own rule (shared with the sidebar's inbox tool): due or read, its page exists, the mention is still there.
        const { all, shown } = await hyperBotsCoreInboxItems(core);
        const visible = new Set(shown);
        const query = args.query && fold(args.query);
        const rows = [...args.includeHidden ? all : shown].sort((a, b) => Number(b.scheduledAt - a.scheduledAt))
          .filter(item => (!args.unreadOnly || !item.isRead) && (!query || fold(item.title).includes(query) || fold(item.message).includes(query)))
          .map(item => ({ id: item.id, title: clip(item.title), message: clip(item.message, 500), at: time(item.scheduledAt), read: item.isRead, ...(item.objectId && { pageId: item.objectId }),
            ...(hyperBotsCoreInboxArchived(item) && { archived: true }), ...(!visible.has(item) && { hidden: true }) }));
        return hyperBotsCoreSlice(rows, args.offset, args.limit);
      }, { bind: bindAccount }),
    hyperBotsCoreTool('hypertask_get_profile', z.strictObject({}),
      'Read the owner’s profile: display name, email, icon and whether they use HyperCloud or a local account.',
      () => 'Read your profile',
      async (_, signal, fingerprint) => {
        const { core } = await readScope(signal, fingerprint);
        const profile = await core.read('GetUserProfile', UserProfilePBSchema);
        // Never the token or anything else from the profile.
        return { name: clip(profile.name), email: profile.email, ...(hyperBotsCoreEmoji.safeParse(profile.iconUrl).success && { icon: profile.iconUrl }),
          account: profile.userAuthType === AuthTypePB.Server ? 'hypercloud' : 'local', workspace: profile.workspaceType === WorkspaceTypePB.ServerW ? 'cloud' : 'local' };
      }, { bind: bindAccount }),
    hyperBotsCoreTool('hypertask_get_settings', z.strictObject({}),
      'Read the owner’s appearance (light/dark mode, font, language), date/time formats and whether notifications are on.',
      () => 'Read your settings',
      async (_, signal, fingerprint) => {
        const { core } = await readScope(signal, fingerprint);
        const [appearance, dateTime, notifications] = [await core.read('GetAppearanceSetting', AppearanceSettingsPBSchema),
          await core.read('GetDateTimeSettings', DateTimeSettingsPBSchema), await core.read('GetNotificationSettings', NotificationSettingsPBSchema)];
        return {
          appearance: { themeMode: nameOf(THEME_MODES, appearance.themeMode) ?? 'system', font: appearance.font || 'system', language: localeOf(appearance) },
          dateTime: { dateFormat: nameOf(DATE_FORMATS, dateTime.dateFormat) ?? null, timeFormat: nameOf(TIME_FORMATS, dateTime.timeFormat) ?? null, timeZone: dateTime.timezoneId || null },
          notifications: { enabled: notifications.notificationsEnabled },
        };
      }, { bind: bindAccount }),
    hyperBotsCoreTool('hypertask_open_settings', openSettingsArgs,
      'Open a Settings page in the HyperTask window for the owner to see or change something themselves. It changes nothing.',
      args => `Open Settings → ${args.page}`,
      async (args, signal, fingerprint) => {
        await readScope(signal, fingerprint);
        if (!context.openMain) throw new HyperBotsToolError('refused', 'The HyperTask window is not available.');
        await context.openMain({ route: 'settings', settingsPage: args.page });
        return { opened: args.page };
      }, { bind: bindAccount }),
    hyperBotsCoreTool('hypertask_create_reminder', createReminderArgs,
      'Create a reminder for the owner in the current workspace. HyperTask notifies them at that time.',
      args => `Create reminder “⁨${args.title}⁩”`,
      async (args, signal, approved) => {
        const { scope, input, fingerprint } = await createScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        const { id } = await act(scope, { type: 'save', input });
        return { created: true, ...(id && { reminderId: id }), title: input.title, dueAt: input.dueAt, timeZone: input.timeZone, email: input.email };
      }, { bind: async (args, signal) => (await createScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_update_reminder', updateReminderArgs,
      'Change a reminder’s title, time, time zone or email option. A fired reminder set to a new time becomes upcoming again.',
      () => 'Edit a reminder',
      async (args, signal, approved) => {
        const { scope, reminder, input, fingerprint } = await updateScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        await act(scope, { type: 'save', id: reminder.id, input }, { revision: reminder.revision });
        return { reminderId: reminder.id, title: clip(input.title), dueAt: input.dueAt, timeZone: input.timeZone, email: input.email };
      }, { bind: async (args, signal) => (await updateScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_remove_reminder', removeReminderArgs,
      'Delete a reminder so it never fires. Only when the owner asks to remove or cancel it.',
      () => 'Remove a reminder',
      async (args, signal, approved) => {
        const { scope, reminder, fingerprint } = await removeScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        // A synced reminder's removal reaches HyperCloud in the background: wait briefly for it to confirm, and say
        // whether it did, so a scheduled email is never reported cancelled before HyperCloud acknowledged it.
        const { cloud } = await act(scope, { type: 'delete', id: reminder.id }, { revision: reminder.revision, settleMs: reminder.input.email ? REMOVE_SETTLE_MS : 0 });
        return { removed: reminder.id, title: clip(reminder.input.title), ...(reminder.input.email && {
          emailCancellation: reminder.emailedAt ? 'alreadySent' : cloud === 'confirmed' ? 'confirmed' : 'pending',
          ...(!reminder.emailedAt && cloud !== 'confirmed' && { note: 'HyperCloud has not confirmed the removal yet, so the scheduled email may still be sent. HyperTask keeps retrying; tell the owner it is pending.' }),
        }) };
      }, { bind: async (args, signal) => (await removeScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_update_appearance', appearanceArgs,
      'Change the owner’s light/dark mode, interface font or app language.',
      () => 'Change appearance settings',
      async (args, signal, approved) => {
        const { core, current, fingerprint } = await appearanceScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        // Read-modify-write of the whole message, as the Appearance page does.
        if (args.themeMode !== undefined) current.themeMode = THEME_MODES[args.themeMode];
        if (args.font !== undefined) current.font = args.font === 'system' ? '' : args.font;
        if (args.language !== undefined) {
          const [languageCode = '', countryCode = ''] = args.language.split('-');
          current.locale = { $typeName: 'LocaleSettingsPB', languageCode, countryCode };
          current.resetToDefault = false;
        }
        await core.writeVoid('SetAppearanceSetting', AppearanceSettingsPBSchema, current);
        changed('appearance');
        return { themeMode: nameOf(THEME_MODES, current.themeMode) ?? 'system', font: current.font || 'system', language: localeOf(current) };
      }, { bind: async (args, signal) => (await appearanceScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_update_date_time_format', dateTimeArgs,
      'Change how dates (local, us, iso, friendly, dayMonthYear) and times (12h, 24h) are shown in the app.',
      () => 'Change date and time formats',
      async (args, signal, approved) => {
        const { core, current, fingerprint } = await dateTimeScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        if (args.dateFormat !== undefined) current.dateFormat = DATE_FORMATS[args.dateFormat];
        if (args.timeFormat !== undefined) current.timeFormat = TIME_FORMATS[args.timeFormat];
        await core.writeVoid('SetDateTimeSettings', DateTimeSettingsPBSchema, current);
        changed('appearance');
        return { dateFormat: nameOf(DATE_FORMATS, current.dateFormat) ?? null, timeFormat: nameOf(TIME_FORMATS, current.timeFormat) ?? null };
      }, { bind: async (args, signal) => (await dateTimeScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_set_notifications', notificationsArgs,
      'Turn the owner’s HyperTask notifications on or off.',
      args => args.enabled ? 'Turn notifications on' : 'Turn notifications off',
      async (args, signal, approved) => {
        const { core, current, fingerprint } = await notificationsScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        if (current.notificationsEnabled === args.enabled) return { enabled: args.enabled, unchanged: true };
        await core.writeVoid('SetNotificationSettings', NotificationSettingsPBSchema, { notificationsEnabled: args.enabled });
        changed('notifications');
        return { enabled: args.enabled };
      }, { bind: async (args, signal) => (await notificationsScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_update_display_name', displayNameArgs,
      'Change the owner’s display name (shown to coworkers). It does not change their email or sign-in.',
      args => `Change your display name to “⁨${args.name}⁩”`,
      async (args, signal, approved) => {
        const { core, profile, fingerprint } = await displayNameScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        await core.writeVoid('UpdateUserProfile', UpdateUserProfilePayloadPBSchema, { id: profile.id, oneOfName: { case: 'name', value: args.name } });
        return { name: args.name };
      }, { bind: async (args, signal) => (await displayNameScope(args, signal)).binding }),
  ];
};
