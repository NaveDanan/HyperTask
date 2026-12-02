import { useEffect, useRef } from 'react';
import { Bell } from 'lucide-react';
import { toast } from 'sonner';
import type { HyperReminder, HyperReminderCommand, HyperReminderDestination } from '@shared/HyperReminders';
import { Button } from '@/components/ui/button';
import { tr, useI18nStore } from '@/i18n';
import { useDeepLinkStore } from '@/startup/deep-link';
import { homeSettingActions, useHomeSettingStore } from '../home/home-setting-store';
import { performOpenViewAction } from '../sidebar/navigation';
import { useWorkspaceStore, workspaceActions } from '../sidebar/stores/workspace-store';
import { HyperReminderEditor } from './HyperReminderEditor';
import { useHyperReminderDirection } from './useHyperReminderDirection';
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

export async function actOnHyperReminder(reminder: HyperReminder, type: Exclude<HyperReminderCommand['type'], 'save'>) {
  try {
    const result = await window.hypertask.reminders.act(reminder.workspaceId, { type, id: reminder.id });
    if (result.ok) return true;
  } catch { /* The same message covers a workspace or storage failure. */ }
  toast.error(tr('reminders.saveFailed'));
  return false;
}

function displayReminder(reminder: HyperReminder, dir: 'rtl' | 'ltr') {
  toast.custom(id => (
    <div dir={dir} className="w-full rounded-lg border bg-popover p-3 text-popover-foreground shadow-md">
      <button type="button" className="flex w-full items-start gap-2 rounded-sm text-start focus-visible:outline-2 focus-visible:outline-ring"
        onClick={() => { toast.dismiss(id); void openHyperReminder({ workspaceId: reminder.workspaceId, target: reminder.input.target }); }}>
        <Bell className="mt-0.5 size-4 shrink-0" />
        <span className="min-w-0">
          <span className="block text-xs font-medium text-muted-foreground">{tr(reminder.missed ? 'reminders.missed' : 'reminders.title')}</span>
          <span className="block break-words text-sm font-medium" dir="auto">{reminder.input.title}</span>
        </span>
      </button>
      <div className="mt-2 flex flex-wrap justify-end gap-1">
        <Button size="sm" variant="ghost" onClick={() => void actOnHyperReminder(reminder, 'dismiss').then(ok => { if (ok) toast.dismiss(id); })}>
          {tr('reminders.dismiss')}
        </Button>
        <Button size="sm" variant="outline" onClick={() => void actOnHyperReminder(reminder, 'snooze').then(ok => { if (ok) toast.dismiss(id); })}>
          {tr('reminders.snooze')}
        </Button>
      </div>
    </div>
  ), { id: 'reminder-' + reminder.id, duration: Infinity, closeButton: false });
}

export function HyperRemindersHost({ initialWorkspaceId }: { initialWorkspaceId: string }) {
  const workspaceId = useWorkspaceStore(state => state.currentWorkspace?.workspaceId) || initialWorkspaceId;
  const accountLoaded = useWorkspaceStore(state => Boolean(state.currentWorkspace));
  const locale = useI18nStore(state => state.locale);
  const dir = useHyperReminderDirection();
  const draft = useHyperReminderStore(state => state.draft);
  const link = useDeepLinkStore(state => state.reminder);
  const toastIds = useRef(new Set<string>());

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
            toastIds.current.add('reminder-' + reminder.id);
            displayReminder(reminder, dir);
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
      for (const id of ids) toast.dismiss(id);
      ids.clear();
      useHyperReminderStore.setState({ workspaceId: null, draft: null, reminders: [], showPanel: false, failed: false });
    };
  }, []);

  return draft && workspaceId ? <HyperReminderEditor draft={draft} workspaceId={workspaceId} /> : null;
}
