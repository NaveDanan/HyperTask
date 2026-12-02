import { DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel } from '@/components/ui/dropdown-menu';
import { useTr } from '@/i18n';
import { hyperReminderSnoozeMs } from '@shared/HyperReminders';
import { hyperReminderTimeOfDay, hyperReminderTomorrowMorning, useHyperReminderClock } from './HyperReminderTime';

export interface HyperReminderSnoozeChoice { label: string; until(now: number): number }

/** Snooze lengths offered wherever a reminder can be snoozed; each is measured from the click. */
export function useHyperReminderSnoozeChoices(): HyperReminderSnoozeChoice[] {
  const { tr } = useTr();
  const clock = useHyperReminderClock();
  return [
    { label: tr('reminders.snoozeFor.short'), until: now => now + hyperReminderSnoozeMs },
    { label: tr('reminders.snoozeFor.hour'), until: now => now + 60 * 60_000 },
    {
      label: tr('reminders.preset.tomorrow', { namedArgs: { time: hyperReminderTimeOfDay(hyperReminderTomorrowMorning(), clock) } }),
      until: hyperReminderTomorrowMorning,
    },
  ];
}

export const hyperReminderSnoozeUntil = (choice: HyperReminderSnoozeChoice) => new Date(choice.until(Date.now())).toISOString();

/** The snooze lengths as a labelled group in a reminder's actions; a submenu would open on the wrong side in RTL. */
export function HyperReminderSnoozeItems({ onSnooze }: { onSnooze: (until: string) => void }) {
  const { tr } = useTr();
  const choices = useHyperReminderSnoozeChoices();
  return <DropdownMenuGroup>
    <DropdownMenuLabel>{tr('reminders.snooze')}</DropdownMenuLabel>
    {choices.map(choice => <DropdownMenuItem key={choice.label} onClick={() => onSnooze(hyperReminderSnoozeUntil(choice))}>
      {choice.label}
    </DropdownMenuItem>)}
  </DropdownMenuGroup>;
}
