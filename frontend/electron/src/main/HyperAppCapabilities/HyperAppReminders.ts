import { Notification, powerMonitor } from 'electron';
import { HyperAppError } from '@shared/HyperAppCapabilities/HyperAppCapability';
import {
  HYPER_APP_REMINDER_GESTURE_MS, HYPER_APP_REMINDER_LIMITS, HYPER_APP_REMINDERS_CHANGED, hyperAppReminders, type HyperAppReminderItem,
} from '@shared/HyperAppCapabilities/HyperAppRemindersContract';
import { hyperAppMain, type HyperAppCall, type HyperAppHooked, type HyperAppPanelRow } from './HyperAppMain';
import { HyperAppRemindersSchedule, hyperAppReminderText, type HyperAppReminderNotice } from './HyperAppRemindersSchedule';

/** Notification text, built here in the reminder's language: apps never write the HyperTask part. */
const TEXT = {
  'en-US': {
    missed: (count: number) => `${count} missed reminders`,
    several: (count: number) => `${count} reminders`,
    one: (time: string) => `Missed: due ${time}, while HyperTask was closed.`,
    first: (time: string) => `The first was due ${time}, while HyperTask was closed.`,
  },
  he: {
    missed: (count: number) => `${count} תזכורות שהוחמצו`,
    several: (count: number) => `${count} תזכורות`,
    one: (time: string) => `הוחמצה: הייתה אמורה להופיע ב-${time}, כש-HyperTask היה סגור.`,
    first: (time: string) => `הראשונה הייתה אמורה להופיע ב-${time}, כש-HyperTask היה סגור.`,
  },
} as const;
const time = (at: number, locale: 'he' | 'en-US') =>
  new Intl.DateTimeFormat(locale === 'he' ? 'he-IL' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(at);

/** Title and body of a notice: "HyperTask · app · title". Several reminders of one app that came due together share one. */
export function hyperAppReminderNotification(notice: HyperAppReminderNotice): { title: string; body: string } {
  const text = TEXT[notice.locale], [first] = notice.items, app = hyperAppReminderText(notice.appName, false) || 'App';
  const single = notice.items.length === 1;
  const what = single ? first!.title : notice.missed ? text.missed(notice.items.length) : text.several(notice.items.length);
  const lines = single ? [first!.body ?? ''] : notice.items.map(item => '• ' + item.title);
  if (notice.missed) lines.unshift((single ? text.one : text.first)(time(first!.at, notice.locale)));
  return { title: `HyperTask · ${app} · ${what}`, body: lines.filter(Boolean).join('\n').slice(0, 1000) };
}

/**
 * What `set` was asked, checked and cleaned: titles become one line, the time a whole millisecond within range. `late`
 * is how far in the past it may be: a time that was fine when the call came may have passed while the person read the card.
 */
function entryOf(args: { key: string; at: number; title: string; body?: string; repeat?: HyperAppReminderItem['repeat'] }, now: number, late: number = HYPER_APP_REMINDER_LIMITS.lateMs): HyperAppReminderItem {
  const at = Math.round(args.at);
  if (at < now - late || at > now + HYPER_APP_REMINDER_LIMITS.aheadMs) throw new HyperAppError('badTime');
  const title = hyperAppReminderText(args.title, false), body = args.body === undefined ? '' : hyperAppReminderText(args.body, true);
  if (!title) throw new HyperAppError('badRequest');
  return { key: args.key, at, title, ...(body && { body }), ...(args.repeat && { repeat: args.repeat }) };
}

/** While the app is being edited, set and cancel change only this overlay on the saved reminders (null cancels one). */
type Overlay = Map<string, HyperAppReminderItem | null>;
const OVERLAY = 'reminders';
const overlayOf = (call: HyperAppCall) => {
  let overlay = call.memory.get(OVERLAY) as Overlay | undefined;
  if (!overlay) call.memory.set(OVERLAY, overlay = new Map());
  return overlay;
};
const sorted = (items: Iterable<HyperAppReminderItem>) => [...items].sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1));

/** How long "Cancel all" waits for its confirmation in the access panel. */
const CONFIRM_MS = 60_000;

/**
 * The reminders capability in main: `remind.set|list|cancel` over the account's schedule, shown as Windows notifications
 * while HyperTask runs. Asked once per app (grant `notify`); removing that answer cancels the app's reminders.
 */
export const hyperAppRemindersMain = hyperAppMain(hyperAppReminders, services => {
  const open = new Set<Notification>();
  const show = (notice: HyperAppReminderNotice) => {
    if (!Notification.isSupported()) return;
    const { title, body } = hyperAppReminderNotification(notice);
    const notification = new Notification({ title, body });
    open.add(notification);
    const drop = () => open.delete(notification);
    notification.once('close', drop);
    notification.once('failed', (_event, error) => { drop(); console.warn('[hyper-apps] a reminder notification failed', error); });
    notification.once('click', () => { drop(); services.openApp(notice.workspaceId, notice.appId); });
    notification.show();
  };
  const schedule = new HyperAppRemindersSchedule({ notify: show });
  /** Hooked at the first sign-in (powerMonitor is ready only once the app is). */
  let resumeHooked = false;
  const confirming = new Map<string, number>();
  const changed = (app: { emit(event: string, data: unknown): void }) => app.emit(HYPER_APP_REMINDERS_CHANGED, null);

  /** The saved reminders with the draft's changes on top. */
  async function draftItems(call: HyperAppCall) {
    const items = new Map((await schedule.list(call.accountDir, call.key)).map(item => [item.key, item]));
    for (const [key, value] of overlayOf(call)) { if (value) items.set(key, value); else items.delete(key); }
    return items;
  }
  async function forgetAll(app: HyperAppHooked) {
    confirming.delete(app.key);
    if (await schedule.cancel(app.accountDir, app.key)) changed(app);
  }

  return {
    handlers: {
      'remind.set': {
        permission: (args, call) => ({
          // Checked before any question: a time the app could never use asks nothing.
          prepared: entryOf(args, Date.now()),
          ask: 'once', grant: 'notify', label: { key: 'hyperApps.cap.reminders.grant' },
          gesture: { ms: HYPER_APP_REMINDER_GESTURE_MS, on: 'prompt' },
          card: {
            title: { key: 'hyperApps.cap.reminders.ask.title' },
            body: [{ key: 'hyperApps.cap.reminders.ask.what' }, { key: 'hyperApps.cap.reminders.ask.running' }],
            rows: [{ label: { key: 'hyperApps.cap.reminders.ask.first' }, value: `${hyperAppReminderText(args.title, false)} · ${time(Math.round(args.at), call.locale)}` }],
            allow: { key: 'hyperApps.cap.reminders.ask.allow' },
          },
        }),
        draft: async (args, call) => {
          const entry = entryOf(args, Date.now());
          const items = await draftItems(call);
          if (!items.has(entry.key) && items.size >= HYPER_APP_REMINDER_LIMITS.perApp) throw new HyperAppError('tooManyReminders');
          overlayOf(call).set(entry.key, entry);
          return true;
        },
        preview: 'refuse',
        async run(args, call) {
          const entry = entryOf(args, Date.now(), Infinity);
          call.signal.throwIfAborted();
          await schedule.set(call.accountDir, {
            ...entry, anchor: entry.at, app: call.key, appId: call.appId, workspaceId: call.workspaceId, appName: call.appName, locale: call.locale,
          }, call.signal);
          changed(call);
          return true;
        },
      },
      'remind.list': {
        permission: 'silent',
        draft: async (_args, call) => sorted((await draftItems(call)).values()),
        preview: () => [],
        run: (_args, call) => schedule.list(call.accountDir, call.key),
      },
      'remind.cancel': {
        permission: 'silent',
        draft: async (args, call) => {
          const items = await draftItems(call), overlay = overlayOf(call);
          const keys = args.key === undefined ? [...items.keys()] : items.has(args.key) ? [args.key] : [];
          for (const key of keys) overlay.set(key, null);
          return keys.length;
        },
        preview: 'refuse',
        async run(args, call) {
          call.signal.throwIfAborted();
          const count = await schedule.cancel(call.accountDir, call.key, args.key, call.signal);
          if (count) changed(call);
          return count;
        },
      },
    },
    forget: forgetAll,
    async revoked(app, grant) { if (grant === 'notify') await forgetAll(app); },
    async panel(app, locale): Promise<HyperAppPanelRow[]> {
      const items = await schedule.list(app.accountDir, app.key);
      if (!items.length) return [];
      if ((confirming.get(app.key) ?? 0) > Date.now()) {
        return [{
          id: 'reminders', label: { key: 'hyperApps.cap.reminders.panel.confirm', values: { count: items.length } },
          actions: [{ id: 'confirm', label: { key: 'hyperApps.cap.reminders.panel.confirmCancel' }, danger: true }, { id: 'keep', label: { key: 'hyperApps.cap.reminders.panel.keep' } }],
        }];
      }
      return [{
        id: 'reminders', label: { key: 'hyperApps.cap.reminders.panel.summary', values: { count: items.length } }, detail: time(items[0]!.at, locale),
        actions: [{ id: 'cancel', label: { key: 'hyperApps.cap.reminders.panel.cancel' }, danger: true }],
      }];
    },
    async act(app, row, action) {
      if (row !== 'reminders') throw new HyperAppError('badRequest');
      if (action === 'cancel') { confirming.set(app.key, Date.now() + CONFIRM_MS); return; }
      if (action === 'keep') { confirming.delete(app.key); return; }
      if (action !== 'confirm' || (confirming.get(app.key) ?? 0) <= Date.now()) throw new HyperAppError('badRequest');
      await forgetAll(app);
    },
    start(account) {
      void schedule.start(account.dir);
      if (!resumeHooked) { resumeHooked = true; powerMonitor.on('resume', () => schedule.resume()); }
    },
    stop() {
      schedule.stop();
      confirming.clear();
      for (const notification of open) notification.close();
      open.clear();
    },
  };
});
