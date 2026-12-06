import { fromBinary } from '@bufbuild/protobuf';
import { app, BrowserWindow, ipcMain, Notification, powerMonitor, type IpcMainInvokeEvent } from 'electron';
import { WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { HyperRemindersChannel as Channel, hyperReminderCommand, hyperReminderKindName, hyperReminderShownTitle, hyperReminderWorkspace } from '@shared/HyperReminders';
import { HyperReminders, hyperRemindersBots } from './HyperReminders';
import type { HyperCloudClient } from './HyperCloudClient';
import { hyperBotsReadIdentity } from './HyperBotsHub';

export function registerHyperRemindersIpc(options: {
  directory: string;
  window(): BrowserWindow | null;
  focus(): void;
  cloud?: HyperCloudClient;
  request(event: string, payload: Uint8Array): Promise<{ status: number; payload: Uint8Array }>;
}) {
  const { cloud } = options;
  const native = new Set<Notification>();
  const reminders = new HyperReminders({
    directory: options.directory,
    cloud: cloud && {
      identity: () => cloud.identity(),
      list: workspaceId => cloud.rest(workspaceId, '/reminders', 'reminders'),
      write: (workspaceId, change) => cloud.rest(workspaceId, '/reminders/' + change.id, 'reminder', 'PUT', change),
    },
    changed: () => options.window()?.webContents.send(Channel.Changed),
    focus: options.focus,
    notify: (reminder, locale, onClick) => {
      const window = options.window();
      if (window?.isVisible() && !window.isMinimized() && window.isFocused()) return;
      if (!Notification.isSupported()) return;
      const hebrew = /^he(?:-|$)/.test(locale);
      const title = reminder.missed ? (hebrew ? 'תזכורת שהוחמצה' : 'Missed reminder') : (hebrew ? 'תזכורת' : 'Reminder');
      try {
        const notification = new Notification({ title: 'HyperTask · ' + title, body: hyperReminderShownTitle(reminder.input, kind => hyperReminderKindName(kind, locale)) });
        native.add(notification);
        notification.once('close', () => native.delete(notification));
        if (!app.isPackaged) notification.once('show', () => console.debug('[hyper-reminders] Native notification shown.'));
        notification.once('failed', () => { native.delete(notification); console.warn('[hyper-reminders] Native notification failed.'); });
        notification.once('click', () => { native.delete(notification); onClick(); });
        notification.show();
      } catch {
        console.error('[hyper-reminders] Could not show a native reminder notification.');
      }
    },
  });
  const unsubscribe = cloud?.onEvent(event => {
    if (event.type === 'connection') reminders.requestSync();
  });
  const resume = () => reminders.fireDueSafely();
  powerMonitor.on('resume', resume);
  let generation = 0;
  let transitions = 0;
  function invalidate() {
    generation++;
    reminders.invalidate();
    for (const notification of native) notification.close();
    native.clear();
  }

  const allowed = (event: IpcMainInvokeEvent) =>
    event.sender === options.window()?.webContents && event.senderFrame === event.sender.mainFrame;

  /**
   * Runs `operation` (synchronous) for the signed-in account and, with `requireCurrent`, the window's current workspace,
   * or resolves null. The account (`userKey` when given) and workspace are read in one step and must still be valid
   * when it ends: no transition began and none ran meanwhile. `operation` runs right after that check with nothing
   * awaited in between, so the store it uses is the one for the account that was checked.
   */
  async function scope<T>(workspaceId: string, operation: () => T, checks: { requireCurrent?: boolean; userKey?: string } = {}): Promise<{ value: T } | null> {
    const { requireCurrent = true, userKey } = checks;
    if (transitions) return null;
    const current = generation;
    const [identity, reply] = await Promise.all([
      hyperBotsReadIdentity(options.request),
      requireCurrent ? options.request('GetCurrentWorkspaceSetting', new Uint8Array()) : null,
    ]);
    if (transitions || current !== generation || !identity) return null;
    if (userKey !== undefined && identity.key !== userKey) return null;
    if (reply && (reply.status !== 0 || fromBinary(WorkspaceLatestPBSchema, reply.payload).workspaceId !== workspaceId)) return null;
    reminders.activate(identity.key, identity.userId);
    return { value: operation() };
  }

  const unavailable = { ok: false, code: 'unavailable' } as const;
  const invalid = { ok: false, code: 'invalid' } as const;
  ipcMain.handle(Channel.Snapshot, async (event, workspaceId: unknown, locale: unknown) => {
    if (!allowed(event)) return unavailable;
    const workspace = hyperReminderWorkspace.safeParse(workspaceId);
    if (!workspace.success || typeof locale !== 'string' || locale.length > 40) return invalid;
    try {
      reminders.setLocale(locale);
      return (await scope(workspace.data, () => reminders.snapshot(workspace.data)))?.value ?? unavailable;
    } catch { return unavailable; }
  });
  ipcMain.on(Channel.Acknowledge, (event, receipt: unknown) => {
    if (allowed(event) && typeof receipt === 'number' && Number.isSafeInteger(receipt) && receipt >= 0) reminders.acknowledge(receipt);
  });
  ipcMain.handle(Channel.Act, async (event, workspaceId: unknown, raw: unknown) => {
    if (!allowed(event)) return unavailable;
    const workspace = hyperReminderWorkspace.safeParse(workspaceId);
    const command = hyperReminderCommand.safeParse(raw);
    if (!workspace.success || !command.success) return invalid;
    try {
      return (await scope(workspace.data, () => reminders.act(workspace.data, command.data), { requireCurrent: !command.data.id }))?.value ?? unavailable;
    } catch { return unavailable; }
  });
  /** Hyper-Bot core tools: only for the bot runtime's account and the window's current workspace. */
  const bots = hyperRemindersBots(reminders, (userKey, workspaceId, operation) => scope(workspaceId, operation, { userKey }));
  return {
    bots,
    invalidate,
    beginTransition() {
      transitions++;
      invalidate();
      return () => { transitions--; };
    },
    stop() {
      powerMonitor.off('resume', resume);
      unsubscribe?.();
      invalidate();
    },
  };
}
