import { z } from 'zod';
import { hyperAppContract, type HyperAppMock } from './HyperAppCapability';

/**
 * Limits of the reminders capability. `aheadMs` is how far ahead a reminder may be set; `lateMs` how far in the past
 * `at` may lie (a reminder set for "now" fires at the next check). `perHour` counts notifications per app.
 */
export const HYPER_APP_REMINDER_LIMITS = {
  key: 80, title: 80, body: 200, perApp: 50, perAccount: 300, perHour: 5, hourMs: 60 * 60_000,
  aheadMs: 5 * 366 * 24 * 60 * 60_000, lateMs: 60_000, tickMs: 60_000,
} as const;
/** How recent the person's last click must be when the first reminder of an app asks for permission. */
export const HYPER_APP_REMINDER_GESTURE_MS = 300_000;
export const HYPER_APP_REMINDER_REPEATS = ['daily', 'weekly', 'monthly'] as const;
export type HyperAppReminderRepeat = typeof HYPER_APP_REMINDER_REPEATS[number];
/** One reminder as an app sees it. */
export interface HyperAppReminderItem { key: string; at: number; title: string; body?: string; repeat?: HyperAppReminderRepeat }
/** Sent to every open window of an app when its reminders change. */
export const HYPER_APP_REMINDERS_CHANGED = 'remind.changed';

const key = z.string().min(1).max(HYPER_APP_REMINDER_LIMITS.key);

/**
 * The checkers' stand-in: keeps reminders in the checker page and refuses (answers null, so `set` resolves false)
 * what the real methods refuse. Self-contained: it is turned into source text.
 */
const hyperAppRemindersMock: HyperAppMock = (args, state, method) => {
  const L = { key: 80, title: 80, body: 200, perApp: 50, aheadMs: 5 * 366 * 24 * 60 * 60_000, lateMs: 60_000 };
  const REPEATS = ['daily', 'weekly', 'monthly'];
  const fail = (code: string): never => { throw { refusal: code }; };
  const isPlain = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value);
  const only = (value: Record<string, any>, allowed: string[]) => { for (const name of Object.keys(value)) if (!allowed.includes(name)) fail('badRequest'); };
  const items: Record<string, any> = state.items ??= Object.create(null);
  const input = args === undefined || args === null ? {} : args;
  if (!isPlain(input)) fail('badRequest');
  if (method === 'remind.list') {
    only(input, []);
    return Object.values(items).sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1)).map(item => ({ ...item }));
  }
  if (method === 'remind.cancel') {
    only(input, ['key']);
    if (input.key === undefined) { const count = Object.keys(items).length; for (const name of Object.keys(items)) delete items[name]; return count; }
    if (typeof input.key !== 'string' || !input.key || input.key.length > L.key) fail('badRequest');
    if (!Object.prototype.hasOwnProperty.call(items, input.key)) return 0;
    delete items[input.key];
    return 1;
  }
  only(input, ['key', 'at', 'title', 'body', 'repeat']);
  const now = Date.now();
  if (typeof input.key !== 'string' || !input.key || input.key.length > L.key) fail('badRequest');
  // As main keeps it: without control or formatting characters, which leave nothing to show on their own.
  const plain = (text: string) => text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ').trim();
  if (typeof input.title !== 'string' || input.title.length > L.title || !plain(input.title)) fail('badRequest');
  if (input.body !== undefined && (typeof input.body !== 'string' || input.body.length > L.body)) fail('badRequest');
  if (input.repeat !== undefined && !REPEATS.includes(input.repeat)) fail('badRequest');
  if (typeof input.at !== 'number' || !Number.isFinite(input.at)) fail('badRequest');
  if (input.at < now - L.lateMs || input.at > now + L.aheadMs) fail('badTime');
  if (!Object.prototype.hasOwnProperty.call(items, input.key) && Object.keys(items).length >= L.perApp) fail('tooManyReminders');
  const body = typeof input.body === 'string' && input.body.trim() ? input.body.trim() : undefined;
  items[input.key] = { key: input.key, at: Math.round(input.at), title: input.title.trim(), ...(body ? { body } : {}), ...(input.repeat ? { repeat: input.repeat } : {}) };
  return true;
};

/** The reminders capability (docs/HYPER_CAPABILITIES.md): Windows notifications at a set time while HyperTask runs. */
export const hyperAppReminders = hyperAppContract({
  id: 'reminders',
  methods: {
    /** `{key, at, title, body?, repeat?}` -> true. The same key replaces the reminder. Asks once per app. */
    'remind.set': {
      args: z.strictObject({
        key, at: z.number().finite(),
        title: z.string().max(HYPER_APP_REMINDER_LIMITS.title).refine(text => !!text.trim()),
        body: z.string().max(HYPER_APP_REMINDER_LIMITS.body).optional(),
        repeat: z.enum(HYPER_APP_REMINDER_REPEATS).optional(),
      }),
      jsonBytes: 4096,
    },
    /** `{}` -> this app's reminders, soonest first. */
    'remind.list': { args: z.strictObject({}), jsonBytes: 1024 },
    /** `{key?}` -> how many were cancelled; without a key, all of this app's reminders. */
    'remind.cancel': { args: z.strictObject({ key: key.optional() }), jsonBytes: 1024 },
  },
  manifest: [{
    name: 'useReminders',
    signature: "useReminders(): {items: {key, at, title, body?, repeat?}[], ready, set(key, {at: Date|number, title, body?, repeat?: 'daily'|'weekly'|'monthly'}): Promise<boolean>, remove(key): Promise<boolean>} (Windows notifications at a set time while HyperTask runs)",
  }],
  prompt: [
    "Reminders (import { useReminders } from 'hyper'): Windows notifications at a set time, shown also when this app is closed, as long as HyperTask is running. HyperTask asks the person once per app before the first reminder and shows the reason when one is refused, so never build a permission screen or your own error message for it.",
    '- `const reminders = useReminders()` at the top of a component. `reminders.items` is this app\'s reminders, soonest first: {key, at (ms), title, body?, repeat?}. It refreshes by itself after a change and after one fires; `ready` turns true after the first read.',
    `- \`await reminders.set(key, {at, title, body?, repeat?})\` resolves true when scheduled and false otherwise (the person already saw why). \`at\` is a Date or a ms timestamp, in the future and at most 5 years ahead; for a day and time use \`new Date('2025-03-14T09:00')\` (local time). title up to ${HYPER_APP_REMINDER_LIMITS.title} characters, body up to ${HYPER_APP_REMINDER_LIMITS.body}. repeat is 'daily', 'weekly' or 'monthly' (the same day each month, or the month's last day).`,
    '- Give each thing one stable key, such as `\'task-\' + task.id`: setting the same key again moves that reminder instead of adding one. `await reminders.remove(key)` cancels it; remove it when its thing is deleted or done.',
    '- Call set only from a click handler, never on load or in an effect: the first set asks the person, which needs a click in the app within the last 5 minutes.',
    '- The notification reads "HyperTask · <app name> · <title>", with body below; clicking it opens this app. Do not repeat the app name in title.',
    '- Reminders do not fire after HyperTask is quit: one that came due while HyperTask was closed is reported as missed at the next start, then dropped (a repeating one moves to its next time). Say this in a short note next to the reminder controls.',
    `- At most ${HYPER_APP_REMINDER_LIMITS.perHour} notifications per app per hour; reminders due together arrive as one notification. Up to ${HYPER_APP_REMINDER_LIMITS.perApp} reminders per app.`,
    '- While the app is being edited, set and remove only pretend: items shows them but nothing is shown, and Save app drops them.',
    "Example: `const ok = await reminders.set('bill-' + bill.id, { at: new Date(bill.due + 'T09:00'), title: 'Pay ' + bill.vendor, repeat: 'monthly' });`",
  ].join('\n'),
  aliases: {
    useReminder: 'useReminders', useNotifications: 'useReminders', useNotification: 'useReminders', useNotify: 'useReminders',
    useSchedule: 'useReminders', useScheduler: 'useReminders', useAlarm: 'useReminders', useAlarms: 'useReminders', useAlerts: 'useReminders',
  },
  packageHints: [[
    /^(?:node-cron|node-schedule|cron|croner|toad-scheduler|agenda|bree|later|push\.js|notifyjs|react-push-notification)$/,
    "Use useReminders() from 'hyper': apps show notifications at a set time only through it.",
  ]],
  mock: { 'remind.set': hyperAppRemindersMock, 'remind.list': hyperAppRemindersMock, 'remind.cancel': hyperAppRemindersMock },
});
