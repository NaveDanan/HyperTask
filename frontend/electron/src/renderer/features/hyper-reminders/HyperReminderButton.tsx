import { Bell, BellRing } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { hyperMentionText } from '@/features/hyper-people/hyperMentions';
import { useTr } from '@/i18n';
import { hyperReminderIsUpcoming, hyperReminderUntitled } from '@shared/HyperReminders';
import { useHyperReminderStore, type HyperReminderDraft } from './HyperReminderStore';
import { hyperReminderDue, useHyperReminderClock } from './HyperReminderTime';

export function HyperReminderButton({ reminder, size = 'sm' }: { reminder: HyperReminderDraft; size?: 'sm' | 'default' }) {
  const { tr } = useTr();
  const clock = useHyperReminderClock();
  const disabled = useHyperReminderStore(state => !state.workspaceId || state.failed);
  const target = reminder.target;
  // The item's next reminder, so the button shows it and edits it instead of adding another.
  const existing = useHyperReminderStore(state => target ? state.reminders.find(item => hyperReminderIsUpcoming(item) &&
    item.input.target?.viewId === target.viewId && item.input.target.itemId === target.itemId) : undefined);
  const due = existing && hyperReminderDue(existing.input.dueAt, clock, existing.input.timeZone);
  return <Button type="button" size={size} variant="outline" disabled={disabled}
    aria-label={due ? tr('reminders.setFor', { namedArgs: { time: due } }) : undefined} title={due}
    onClick={() => useHyperReminderStore.setState({ draft: { ...reminder, existing,
      // An untitled row saves the stable fallback name; the shown name follows the language (hyperReminderShownTitle).
      title: hyperMentionText(reminder.title).trim().slice(0, 500) || hyperReminderUntitled[reminder.kind],
    } })}>
    {due ? <BellRing data-icon="inline-start" className="text-primary" /> : <Bell data-icon="inline-start" />}
    {due ? <bdi className="min-w-0 truncate">{due}</bdi> : tr('reminders.remind')}
  </Button>;
}
