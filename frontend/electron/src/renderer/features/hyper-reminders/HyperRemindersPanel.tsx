import { AlarmClock, Bell, BellRing, Ellipsis, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { useTr } from '@/i18n';
import { hyperReminderIsUpcoming, hyperReminderShownTitle, type HyperReminder } from '@shared/HyperReminders';
import { actOnHyperReminder, openHyperReminder } from './HyperRemindersHost';
import { HyperReminderSnoozeItems } from './HyperReminderSnooze';
import { hyperReminderDue, useHyperReminderClock } from './HyperReminderTime';
import { hyperReminderAlign, useHyperReminderDirection } from './useHyperReminderDirection';
import { useHyperReminderStore } from './HyperReminderStore';

export const newHyperReminderMessage = () => useHyperReminderStore.setState({ draft: { kind: 'message', title: '', target: null } });

export function HyperRemindersPanel() {
  const { tr } = useTr();
  const dir = useHyperReminderDirection();
  const reminders = useHyperReminderStore(state => state.reminders);
  const failed = useHyperReminderStore(state => state.failed);
  const upcoming = reminders.filter(hyperReminderIsUpcoming);
  const fired = reminders.filter(reminder => reminder.state === 'fired').reverse();
  const heading = 'px-4 pt-3 pb-1 text-xs font-medium text-muted-foreground';
  return <section dir={dir} aria-label={tr('reminders.title')} className="flex min-h-0 flex-1 flex-col text-start">
    {failed ? <p role="alert" className="px-4 py-3 text-sm text-destructive">{tr('reminders.loadFailed')}</p> :
      !upcoming.length && !fired.length ? <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon"><AlarmClock className="size-5" /></EmptyMedia>
          <EmptyTitle>{tr('reminders.emptyTitle')}</EmptyTitle>
          <EmptyDescription>{tr('reminders.emptyDescription')}</EmptyDescription>
        </EmptyHeader>
        <Button size="sm" variant="outline" onClick={newHyperReminderMessage}><Plus data-icon="inline-start" />{tr('reminders.new')}</Button>
      </Empty> : <div className="min-h-0 flex-1 overflow-y-auto">
        <h3 className={heading}>{tr('reminders.upcoming')}</h3>
        {upcoming.length ? <ul>{upcoming.map(reminder => <HyperReminderItem key={reminder.id} reminder={reminder} />)}</ul> :
          <p className="border-b px-4 pt-1 pb-3 text-sm text-muted-foreground">{tr('reminders.empty')}</p>}
        {fired.length > 0 && <>
          <div className="flex items-center justify-between gap-2 pe-2.5">
            <h3 className={heading}>{tr('reminders.recent')}</h3>
            <Button size="xs" variant="ghost" className="mt-2 text-muted-foreground"
              onClick={() => { for (const reminder of fired) void actOnHyperReminder(reminder, 'dismiss'); }}>
              {tr('reminders.dismissAll')}
            </Button>
          </div>
          <ul>{fired.map(reminder => <HyperReminderItem key={reminder.id} reminder={reminder} />)}</ul>
        </>}
      </div>}
  </section>;
}

function HyperReminderItem({ reminder }: { reminder: HyperReminder }) {
  const { tr } = useTr();
  const clock = useHyperReminderClock();
  const dir = useHyperReminderDirection();
  const { input, workspaceId } = reminder;
  const { dueAt, timeZone, target } = input;
  const due = hyperReminderDue(dueAt, clock, timeZone);
  const isFired = reminder.state === 'fired';
  const edit = () => useHyperReminderStore.setState({ draft: { ...input, existing: reminder } });
  const emailStatus = reminder.emailedAt ? 'emailSent' : reminder.emailUncertain ? 'emailUncertain' :
    input.email ? (reminder.emailSyncPending ? 'emailSyncPending' : 'emailOn') : null;
  const tag = 'rounded px-1.5 py-px font-medium';
  const titleClass = 'line-clamp-2 break-words text-sm font-medium ' + hyperReminderAlign(dir);
  const title = hyperReminderShownTitle(input, kind => tr('reminders.kind.' + kind));
  return <li className="relative flex items-start gap-3 border-b px-4 py-3 hover:bg-muted/50">
    <span className={'flex size-8 shrink-0 items-center justify-center rounded-md ' + (isFired ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground')}>
      {isFired ? <BellRing className="size-4" /> : <Bell className="size-4" />}
    </span>
    <div className="min-w-0 flex-1">
      {target ? <button type="button" dir="auto" title={title}
        className={titleClass + ' w-full rounded-sm hover:underline focus-visible:outline-2 focus-visible:outline-ring'}
        onClick={() => void openHyperReminder({ workspaceId, target })}>{title}</button> :
        <p dir="auto" className={titleClass}>{title}</p>}
      <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
        <span>{tr('reminders.kind.' + input.kind)}</span>
        <span aria-hidden>·</span>
        <time dateTime={dueAt} title={timeZone}><bdi>{due}</bdi></time>
        {reminder.missed && <span className={tag + ' bg-warning-surface text-warning-foreground'}>{tr('reminders.missedBadge')}</span>}
        {reminder.state === 'snoozed' && <span className={tag + ' bg-secondary text-secondary-foreground'}>{tr('reminders.snoozed')}</span>}
      </p>
      {emailStatus && <p className="mt-0.5 text-xs text-muted-foreground">{tr('reminders.' + emailStatus)}</p>}
    </div>
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" className="-me-1.5" aria-label={tr('reminders.actions')} />}>
        <Ellipsis />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" dir={dir} className="min-w-44">
        {hyperReminderIsUpcoming(reminder) && <DropdownMenuItem onClick={edit}>{tr('reminders.edit')}</DropdownMenuItem>}
        {isFired && <DropdownMenuItem onClick={() => void actOnHyperReminder(reminder, 'dismiss')}>{tr('reminders.dismiss')}</DropdownMenuItem>}
        <DropdownMenuSeparator />
        <HyperReminderSnoozeItems onSnooze={until => void actOnHyperReminder(reminder, 'snooze', until)} />
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={() => void actOnHyperReminder(reminder, 'delete')}>{tr('reminders.delete')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </li>;
}
