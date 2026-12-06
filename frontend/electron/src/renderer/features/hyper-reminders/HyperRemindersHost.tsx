import { useEffect, useRef, useState } from 'react';
import { BellRing, X } from 'lucide-react';
import { toast } from 'sonner';
import { hyperReminderShownTitle, type HyperReminder, type HyperReminderCommand, type HyperReminderDestination } from '@shared/HyperReminders';
import { Button } from '@/components/ui/button';
import { tr, useI18nStore, useTr } from '@/i18n';
import { useDeepLinkStore } from '@/startup/deep-link';
import { useAppearanceStore } from '@/theme/appearance-store';
import { UserTimeFormatPB } from '@shared/protobuf/hyper-user/date_time_pb';
import { homeSettingActions, useHomeSettingStore } from '../home/home-setting-store';
import { performOpenViewAction } from '../sidebar/navigation';
import { useWorkspaceStore, workspaceActions } from '../sidebar/stores/workspace-store';
import { HyperReminderEditor } from './HyperReminderEditor';
import { hyperReminderSnoozeUntil, useHyperReminderSnoozeChoices } from './HyperReminderSnooze';
import { hyperReminderDue, useHyperReminderClock } from './HyperReminderTime';
import { hyperReminderAlign, useHyperReminderDirection } from './useHyperReminderDirection';
import { useHyperReminderStore } from './HyperReminderStore';

export async function openHyperReminder(destination: HyperReminderDestination) {
  const { workspaceId, target } = destination;
  const workspace = useWorkspaceStore.getState();
  const active = workspace.currentWorkspace?.workspaceId ?? useHyperReminderStore.getState().workspaceId;
  if (active !== workspaceId) {
    const next = workspace.workspaces.find(item => item.workspaceId === workspaceId);
    if (next) await workspaceActions.openWorkspace(workspaceId, next.workspaceType);
    if (!next || useWorkspaceStore.getState().currentWorkspace?.workspaceId !== workspaceId) {
      toast.error(tr('reminders.targetMissing'));
      return;
    }
  }
  const collapsed = useHomeSettingStore.getState().isNotificationPanelCollapsed;
  if (!target) {
    useHyperReminderStore.setState({ showPanel: true });
    if (collapsed) homeSettingActions.collapseNotificationPanel();
    return;
  }
  if (!collapsed) homeSettingActions.collapseNotificationPanel();
  if (!await performOpenViewAction({ objectId: target.viewId, rowId: target.itemId })) toast.error(tr('reminders.targetMissing'));
}

const reminderToastId = (reminder: HyperReminder) => 'reminder-' + reminder.id + '-' + reminder.revision;

export async function actOnHyperReminder(reminder: HyperReminder, type: Exclude<HyperReminderCommand['type'], 'save'>, until?: string) {
  try {
    const { id } = reminder;
    const firedRevision = reminder.state === 'fired' ? reminder.revision : undefined;
    const command = type === 'snooze' ? { type, id, until, firedRevision } :
      type === 'dismiss' ? { type, id, firedRevision } : { type, id };
    const result = await window.hypertask.reminders.act(reminder.workspaceId, command);
    if (result.ok) {
      toast.dismiss(reminderToastId(reminder));
      return true;
    }
  } catch { /* The same message covers a workspace or storage failure. */ }
  toast.error(tr('reminders.saveFailed'));
  return false;
}

function HyperReminderToast({ reminder, toastId, dir }: { reminder: HyperReminder; toastId: string | number; dir: 'rtl' | 'ltr' }) {
  const { tr } = useTr();
  const clock = useHyperReminderClock();
  const choices = useHyperReminderSnoozeChoices();
  const [snoozing, setSnoozing] = useState(false);
  const act = (type: 'dismiss' | 'snooze', until?: string) =>
    void actOnHyperReminder(reminder, type, until);
  // Sonner hides only its own styled toasts' content while the stack is collapsed, so the toast does it here.
  return <div dir={dir} className="w-[var(--width)] max-w-[calc(100vw-2rem)] overflow-hidden rounded-lg border bg-popover text-popover-foreground shadow-lg in-data-[front=false]:in-data-[expanded=false]:h-(--front-toast-height)">
    <div className="p-3 transition-opacity in-data-[front=false]:in-data-[expanded=false]:opacity-0">
      <button type="button" className="group/reminder flex w-full items-start gap-3 rounded-sm text-start outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => { toast.dismiss(toastId); void openHyperReminder({ workspaceId: reminder.workspaceId, target: reminder.input.target }); }}>
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary"><BellRing className="size-4" /></span>
        <span className="min-w-0 flex-1">
          <span className="block text-xs text-muted-foreground">
            {tr(reminder.missed ? 'reminders.missed' : 'reminders.toast')} · <bdi>{hyperReminderDue(reminder.input.dueAt, clock, reminder.input.timeZone)}</bdi>
          </span>
          <span dir="auto" className={'mt-0.5 line-clamp-3 break-words text-sm font-medium group-hover/reminder:underline ' + hyperReminderAlign(dir)}>
            {hyperReminderShownTitle(reminder.input, kind => tr('reminders.kind.' + kind))}
          </span>
        </span>
      </button>
      {/* The snooze lengths replace the actions in place: sonner measures a custom toast once, and a menu would open under the toaster. */}
      {snoozing ? <div role="group" aria-label={tr('reminders.snooze')} className="mt-2 flex items-center justify-end gap-1">
        <Button size="icon-sm" variant="ghost" className="me-auto" aria-label={tr('reminders.cancel')} onClick={() => setSnoozing(false)}><X /></Button>
        {choices.map((choice, index) => <Button key={choice.label} size="sm" variant="outline" autoFocus={index === 0}
          onClick={() => act('snooze', hyperReminderSnoozeUntil(choice))}>{choice.label}</Button>)}
      </div> : <div className="mt-2 flex justify-end gap-1.5">
        <Button size="sm" variant="ghost" onClick={() => act('dismiss')}>{tr('reminders.dismiss')}</Button>
        <Button size="sm" variant="outline" onClick={() => setSnoozing(true)}>{tr('reminders.snoozeOptions')}</Button>
      </div>}
    </div>
  </div>;
}

function displayReminder(reminder: HyperReminder, dir: 'rtl' | 'ltr', toastId: string) {
  toast.custom(id => <HyperReminderToast reminder={reminder} toastId={id} dir={dir} />,
    { id: toastId, duration: Infinity, closeButton: false });
}

export function HyperRemindersHost({ initialWorkspaceId }: { initialWorkspaceId: string }) {
  const workspaceId = useWorkspaceStore(state => state.currentWorkspace?.workspaceId) || initialWorkspaceId;
  const accountLoaded = useWorkspaceStore(state => Boolean(state.currentWorkspace));
  const locale = useI18nStore(state => state.locale);
  const dir = useHyperReminderDirection();
  const draft = useHyperReminderStore(state => state.draft);
  const link = useDeepLinkStore(state => state.reminder);
  const toastIds = useRef(new Map<string, HyperReminder>());
  const hour12 = useAppearanceStore(state => state.dateTime.timeFormat === UserTimeFormatPB.TwelveHour);

  useEffect(() => { useHyperReminderStore.setState({ hour12 }); }, [hour12]);

  useEffect(() => {
    useHyperReminderStore.setState({ workspaceId, reminders: [], email: 'checking', failed: false, draft: null });
  }, [workspaceId]);

  useEffect(() => {
    const api = window.hypertask.reminders;
    if (!api || !workspaceId) return;
    let active = true;
    let reading = false;
    let again = false;
    const refresh = async () => {
      if (reading) { again = true; return; }
      reading = true;
      do {
        again = false;
        try {
          const result = await api.snapshot(workspaceId, locale);
          if (!active) return;
          if (!result.ok) { useHyperReminderStore.setState({ failed: true }); continue; }
          const { reminders, email, fired, open } = result.value;
          useHyperReminderStore.setState({ reminders, email, failed: false });
          for (const reminder of fired) {
            const previous = toastIds.current.get(reminder.id);
            if (previous && reminderToastId(previous) !== reminderToastId(reminder)) toast.dismiss(reminderToastId(previous));
            toastIds.current.set(reminder.id, reminder);
            displayReminder(reminder, dir, reminderToastId(reminder));
          }
          // Another desktop can snooze, dismiss or edit a reminder whose toast is still shown here.
          for (const [id, shown] of toastIds.current) {
            if (shown.workspaceId !== workspaceId) continue;
            const current = reminders.find(reminder => reminder.id === id);
            if (current?.state === 'fired' && current.revision === shown.revision) continue;
            toast.dismiss(reminderToastId(shown));
            if (current?.state === 'fired') { toastIds.current.set(id, current); displayReminder(current, dir, reminderToastId(current)); } else toastIds.current.delete(id);
          }
          if (open) void openHyperReminder(open);
          api.acknowledge(result.value.receipt);
        } catch { if (active) useHyperReminderStore.setState({ failed: true }); }
      } while (active && again);
      reading = false;
    };
    const stop = api.onChanged(() => { void refresh(); });
    void refresh();
    return () => { active = false; stop(); };
  }, [workspaceId, locale, dir]);

  useEffect(() => {
    if (!link || !accountLoaded) return;
    useDeepLinkStore.setState({ reminder: null });
    void openHyperReminder(link);
  }, [link, accountLoaded]);

  useEffect(() => {
    const ids = toastIds.current;
    return () => {
      for (const reminder of ids.values()) toast.dismiss(reminderToastId(reminder));
      ids.clear();
      useHyperReminderStore.setState({ workspaceId: null, draft: null, reminders: [], showPanel: false, failed: false });
    };
  }, []);

  return draft && workspaceId ? <HyperReminderEditor draft={draft} workspaceId={workspaceId} /> : null;
}
