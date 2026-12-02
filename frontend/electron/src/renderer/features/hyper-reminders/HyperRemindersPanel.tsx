import { Bell, Ellipsis, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useI18nStore, useTr } from '@/i18n';
import { hyperReminderIsUpcoming, type HyperReminder } from '@shared/HyperReminders';
import { actOnHyperReminder, openHyperReminder } from './HyperRemindersHost';
import { useHyperReminderDirection } from './useHyperReminderDirection';
import { useHyperReminderStore } from './HyperReminderStore';

export function HyperRemindersPanel() {
  const { tr } = useTr();
  const dir = useHyperReminderDirection();
  const reminders = useHyperReminderStore(state => state.reminders);
  const failed = useHyperReminderStore(state => state.failed);
  const upcoming = reminders.filter(hyperReminderIsUpcoming);
  const fired = reminders.filter(reminder => reminder.state === 'fired').reverse();
  return <section dir={dir} aria-label={tr('reminders.title')} className="flex min-h-0 flex-1 flex-col overflow-y-auto text-start">
    <div className="flex items-center justify-between gap-2 border-b px-4 py-3">
      <h2 className="text-sm font-semibold">{tr('reminders.upcoming')}</h2>
      <Button size="sm" variant="outline" disabled={failed}
        onClick={() => useHyperReminderStore.setState({ draft: { kind: 'message', title: '', target: null } })}>
        <Plus className="size-4" />{tr('reminders.new')}
      </Button>
    </div>
    {failed ? <p role="alert" className="px-4 py-3 text-sm text-destructive">{tr('reminders.loadFailed')}</p> : <>
      {upcoming.length ? <ul>{upcoming.map(reminder => <HyperReminderItem key={reminder.id} reminder={reminder} />)}</ul> :
        <p className="px-4 py-4 text-sm text-muted-foreground">{tr('reminders.empty')}</p>}
      {fired.length > 0 && <>
        <h2 className="px-4 pb-1 pt-4 text-sm font-semibold">{tr('reminders.recent')}</h2>
        <ul>{fired.map(reminder => <HyperReminderItem key={reminder.id} reminder={reminder} />)}</ul>
      </>}
    </>}
  </section>;
}

function HyperReminderItem({ reminder }: { reminder: HyperReminder }) {
  const { tr } = useTr();
  const locale = useI18nStore(state => state.locale);
  const { input, workspaceId } = reminder;
  const { dueAt, timeZone, target } = input;
  const due = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(dueAt));
  const edit = () => useHyperReminderStore.setState({ draft: { ...input, existing: reminder } });
  const emailStatus = reminder.emailedAt ? 'emailSent' : reminder.emailUncertain ? 'emailUncertain' :
    input.email ? (reminder.emailSyncPending ? 'emailSyncPending' : 'emailOn') : null;
  return <li className="flex items-start gap-2.5 border-b px-4 py-2.5">
    <Bell className="mt-1 size-4 shrink-0 text-muted-foreground" />
    <div className="min-w-0 flex-1">
      {target ? <button className="block w-full truncate rounded-sm text-start text-sm font-medium hover:underline focus-visible:outline-2 focus-visible:outline-ring"
        onClick={() => void openHyperReminder({ workspaceId, target })}><bdi>{input.title}</bdi></button> :
        <p className="break-words text-sm font-medium" dir="auto">{input.title}</p>}
      <p className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
        <span>{tr('reminders.kind.' + input.kind)}</span>
        <time dateTime={dueAt} title={timeZone}><bdi>{due}</bdi></time>
        {reminder.missed && <span>{tr('reminders.missed')}</span>}
        {reminder.state === 'snoozed' && <span>{tr('reminders.snoozed')}</span>}
      </p>
      {emailStatus && <p className="mt-0.5 text-xs text-muted-foreground">{tr('reminders.' + emailStatus)}</p>}
    </div>
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label={tr('reminders.actions')} />}>
        <Ellipsis />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {hyperReminderIsUpcoming(reminder) && <DropdownMenuItem onClick={edit}>{tr('reminders.edit')}</DropdownMenuItem>}
        <DropdownMenuItem onClick={() => void actOnHyperReminder(reminder, 'snooze')}>{tr('reminders.snooze')}</DropdownMenuItem>
        {reminder.state === 'fired' && <DropdownMenuItem onClick={() => void actOnHyperReminder(reminder, 'dismiss')}>{tr('reminders.dismiss')}</DropdownMenuItem>}
        <DropdownMenuItem variant="destructive" onClick={() => void actOnHyperReminder(reminder, 'delete')}>{tr('reminders.delete')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </li>;
}
