import { fromBinary } from '@bufbuild/protobuf';
import { app, BrowserWindow, ipcMain, Notification, powerMonitor, type IpcMainInvokeEvent } from 'electron';
import { WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { HyperRemindersChannel as Channel, hyperReminderCommand, hyperReminderWorkspace } from '@shared/HyperReminders';
import { HyperReminders } from './HyperReminders';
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
        const notification = new Notification({ title: 'HyperTask · ' + title, body: reminder.input.title });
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

  async function scope(workspaceId: string, requireCurrent = true) {
    if (transitions) return false;
    const current = generation;
    const [identity, reply] = await Promise.all([
      hyperBotsReadIdentity(options.request),
      requireCurrent ? options.request('GetCurrentWorkspaceSetting', new Uint8Array()) : null,
    ]);
    if (current !== generation || !identity) return false;
    if (reply && (reply.status !== 0 || fromBinary(WorkspaceLatestPBSchema, reply.payload).workspaceId !== workspaceId)) return false;
    reminders.activate(identity.key, identity.userId);
    return true;
  }

  const unavailable = { ok: false, code: 'unavailable' } as const;
  const invalid = { ok: false, code: 'invalid' } as const;
  ipcMain.handle(Channel.Snapshot, async (event, workspaceId: unknown, locale: unknown) => {
    if (!allowed(event)) return unavailable;
    const workspace = hyperReminderWorkspace.safeParse(workspaceId);
    if (!workspace.success || typeof locale !== 'string' || locale.length > 40) return invalid;
    try {
      reminders.setLocale(locale);
      return await scope(workspace.data) ? reminders.snapshot(workspace.data) : unavailable;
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
      return await scope(workspace.data, !command.data.id) ? reminders.act(workspace.data, command.data) : unavailable;
    } catch { return unavailable; }
  });
  return {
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
