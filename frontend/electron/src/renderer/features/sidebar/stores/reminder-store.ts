import { create as createMessage } from '@bufbuild/protobuf';
import { create } from 'zustand';
import { ReminderPBSchema, type ReminderPB } from '@shared/protobuf/hyper-user/reminder_pb';
import type { ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { DocumentEventOpenDocument, UserEventGetAllReminders, UserEventRemoveReminder, UserEventUpdateReminder } from '@/backend/events';
import { ViewBackendService } from '@/features/view/view-service';
import { hyperRemindersInInbox } from '@shared/HyperReminderInbox';

/** ReminderMetaKeys (user/application/reminder/reminder_extension.dart). */
export const ReminderMetaKeys = {
  includeTime: 'include_time',
  blockId: 'block_id',
  rowId: 'row_id',
  createdAt: 'created_at',
  isArchived: 'is_archived',
  date: 'date',
} as const;

export const reminderIsArchived = (r: ReminderPB) => r.meta[ReminderMetaKeys.isArchived] === 'true';
const reminderIncludeTime = (r: ReminderPB): boolean | null => {
  const value = r.meta[ReminderMetaKeys.includeTime];
  return value === undefined ? null : value === 'true';
};
const reminderDate = (r: ReminderPB): number | null => {
  const value = r.meta[ReminderMetaKeys.date];
  return value === undefined ? null : Number.parseInt(value, 10);
};
/** scheduledAt is in seconds. */
export const scheduledAtMs = (r: ReminderPB) => Number(r.scheduledAt) * 1000;

const uniqueReminders = (list: ReminderPB[]) => {
  const seen = new Set<string>();
  return list.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));
};

/** ReminderState's constructor: past reminders, then upcoming ones, each by scheduledAt ascending. */
export function normalizeReminders(list: ReminderPB[], now = Date.now()): ReminderPB[] {
  const past = list.filter((r) => scheduledAtMs(r) < now).sort((a, b) => Number(a.scheduledAt - b.scheduledAt));
  const upcoming = list.filter((r) => scheduledAtMs(r) >= now).sort((a, b) => Number(a.scheduledAt - b.scheduledAt));
  return uniqueReminders([...past, ...upcoming]);
}

/** ReminderUpdate (reminder_bloc.dart). Unset fields are null, as in Dart. */
export interface ReminderUpdate {
  id: string;
  isAck?: boolean | null;
  isRead?: boolean | null;
  /** ms since epoch */
  scheduledAt?: number | null;
  includeTime?: boolean | null;
  isArchived?: boolean | null;
  /** ms since epoch */
  date?: number | null;
}

/**
 * ReminderUpdate.merge, including its quirks: a null includeTime/isArchived that differs from the
 * reminder's value is written as the string "null", and isAck is only recomputed from a new
 * scheduledAt.
 */
export function mergeReminderUpdate(update: ReminderUpdate, a: ReminderPB, now = Date.now()): ReminderPB {
  const isAck = (update.isAck ?? null) === null && update.scheduledAt != null ? update.scheduledAt < now : a.isAck;
  const meta = { ...a.meta };
  const includeTime = update.includeTime ?? null;
  if (includeTime !== reminderIncludeTime(a)) meta[ReminderMetaKeys.includeTime] = String(includeTime);
  const isArchived = update.isArchived ?? null;
  if (isArchived !== reminderIsArchived(a)) meta[ReminderMetaKeys.isArchived] = String(isArchived);
  if (update.date != null && update.date !== reminderDate(a)) meta[ReminderMetaKeys.date] = String(update.date);
  return createMessage(ReminderPBSchema, {
    id: a.id,
    objectId: a.objectId,
    scheduledAt: update.scheduledAt != null ? BigInt(Math.floor(update.scheduledAt / 1000)) : a.scheduledAt,
    isAck,
    isRead: update.isRead ?? a.isRead,
    title: a.title,
    message: a.message,
    meta,
  });
}

export interface ReminderState {
  /** ReminderState.reminders: available reminders, past first. */
  reminders: ReminderPB[];
  serverReminders: ReminderPB[];
}

/** ReminderBloc (user/application/reminder/reminder_bloc.dart): an app-wide singleton. */
export const useReminderStore = create<ReminderState>(() => ({ reminders: [], serverReminders: [] }));
const get = useReminderStore.getState;
const set = useReminderStore.setState;

const setReminders = (reminders: ReminderPB[]) => set({ reminders: normalizeReminders(reminders) });
const allReminders = () => uniqueReminders([...get().serverReminders, ...get().reminders]);
export const unreadReminderCount = (state: ReminderState) => state.reminders.filter((r) => !r.isRead).length;

let allViews: ViewPB[] = [];
// A batch can still be waiting for a document when the sidebar switches workspaces or is disposed.
let generation = 0;
let timer: number | undefined;
let onFocus: (() => void) | null = null;

function resetReminders() {
  generation++;
  allViews = [];
  set({ reminders: [], serverReminders: [] });
}

function availableReminders(reminders: ReminderPB[], reminderIds?: Set<string>) {
  const gen = generation;
  return hyperRemindersInInbox(reminders, {
    now: Date.now(),
    view: (viewId) => allViews.find((v) => v.id === viewId),
    openDocument: async (documentId) => {
      if (gen !== generation) return null;
      const doc = await DocumentEventOpenDocument({ documentId });
      return doc.ok ? doc.value : null;
    },
  }, reminderIds);
}

function periodicCheck() {
  window.clearInterval(timer);
  timer = window.setInterval(() => void reminderActions.refresh(), 30_000);
}

export const reminderActions = {
  /** ReminderEvent.started → refresh. Also starts the 30 s refresh timer the bloc owns. */
  started({ workspaceChanged = false } = {}) {
    if (workspaceChanged) resetReminders();
    if (timer === undefined) {
      periodicCheck();
      // AppLifecycleListener.onResume → resetTimer.
      onFocus = () => periodicCheck();
      window.addEventListener('focus', onFocus);
    }
    void reminderActions.refresh();
  },

  dispose() {
    window.clearInterval(timer);
    timer = undefined;
    if (onFocus) window.removeEventListener('focus', onFocus);
    onFocus = null;
    resetReminders();
  },

  async refresh() {
    const gen = generation;
    const result = await UserEventGetAllReminders();
    if (gen !== generation) return;
    const views = await ViewBackendService.getAllViews();
    if (gen !== generation) return;
    if (views.ok) allViews = views.value.items;
    if (!result.ok) return;
    const reminders = result.value.items;
    const available = await availableReminders(reminders);
    if (gen !== generation) return;
    set({ reminders: normalizeReminders(available), serverReminders: reminders });
  },

  async removeReminder(reminderId: string) {
    const result = await UserEventRemoveReminder({ id: reminderId });
    if (result.ok) setReminders(get().reminders.filter((r) => r.id !== reminderId));
  },

  async update(update: ReminderUpdate) {
    const gen = generation;
    const reminder = allReminders().find((r) => r.id === update.id);
    if (!reminder) return;
    const next = mergeReminderUpdate(update, reminder);
    const result = await UserEventUpdateReminder(next);
    if (!result.ok || gen !== generation) return;
    const ids = new Set(allReminders().map((r) => r.id));
    const index = get().reminders.findIndex((r) => r.id === next.id);
    const [available] = await availableReminders([next], ids);
    if (gen !== generation) return;
    if (index === -1) {
      if (available) setReminders([...get().reminders, next]);
      return;
    }
    const reminders = [...get().reminders];
    if (available) reminders.splice(index, 1, next);
    else reminders.splice(index, 1);
    setReminders(reminders);
  },

  /** markAllRead: every unread reminder is updated one by one. */
  async markAllRead() {
    for (const r of get().reminders.filter((r) => !r.isRead)) {
      await UserEventUpdateReminder({ ...r, isRead: true });
    }
    setReminders(get().reminders.map((r) => (r.isRead ? r : { ...r, isRead: true })));
  },

  /** archiveAll: archived reminders are also marked read. */
  async archiveAll() {
    const archive = (r: ReminderPB) => ({ ...r, isRead: true, meta: { ...r.meta, [ReminderMetaKeys.isArchived]: 'true' } });
    for (const r of get().reminders.filter((r) => !reminderIsArchived(r))) {
      await UserEventUpdateReminder(archive(r));
    }
    setReminders(get().reminders.map((r) => (reminderIsArchived(r) ? r : archive(r))));
  },

  /** pressReminder: mark past reminders read; the caller navigates to the reminder's page. */
  pressReminder(reminderId: string): ReminderPB | null {
    const reminder = get().reminders.find((r) => r.id === reminderId);
    if (!reminder) return null;
    const isPast = scheduledAtMs(reminder) < Date.now();
    void reminderActions.update({ id: reminderId, isRead: isPast });
    return reminder;
  },
};
