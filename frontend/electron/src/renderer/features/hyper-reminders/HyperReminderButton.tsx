import { Bell } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { hyperMentionText } from '@/features/hyper-people/hyperMentions';
import { useTr } from '@/i18n';
import { useHyperReminderStore, type HyperReminderDraft } from './HyperReminderStore';

export function HyperReminderButton({ reminder }: { reminder: HyperReminderDraft }) {
  const { tr } = useTr();
  const disabled = useHyperReminderStore(state => !state.workspaceId || state.failed);
  return <Button type="button" size="sm" variant="outline" disabled={disabled}
    onClick={() => useHyperReminderStore.setState({ draft: { ...reminder,
      title: hyperMentionText(reminder.title).trim().slice(0, 500) || tr('reminders.kind.' + reminder.kind),
    } })}>
    <Bell className="size-4" />{tr('reminders.remind')}
  </Button>;
}
