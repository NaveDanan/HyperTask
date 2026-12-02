import { useI18nStore } from '@/i18n';
import { useHyperReminderStore } from './HyperReminderStore';

export interface HyperReminderClock { locale: string; hour12: boolean }

/** The UI locale and the user's 12/24-hour setting, which every reminder time follows. */
export function useHyperReminderClock(): HyperReminderClock {
  const locale = useI18nStore(state => state.locale);
  const hour12 = useHyperReminderStore(state => state.hour12);
  return { locale, hour12 };
}

export function hyperReminderTimeOfDay(date: Date | number, { locale, hour12 }: HyperReminderClock, timeZone?: string) {
  return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', hour12, timeZone }).format(date);
}

/** 9:00 tomorrow in local time. */
export function hyperReminderTomorrowMorning(now = Date.now()) {
  const date = new Date(now);
  date.setDate(date.getDate() + 1);
  return date.setHours(9, 0, 0, 0);
}

const dayKey = (date: Date | number, timeZone?: string) =>
  Date.parse(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date));

/** "Today, 9:41", "Tomorrow, 9:00", "Wed, Dec 9, 14:30", or with the year when it isn't this year. */
export function hyperReminderDue(value: string | number, clock: HyperReminderClock, timeZone?: string, now = Date.now()) {
  const date = new Date(value);
  const days = Math.round((dayKey(date, timeZone) - dayKey(now, timeZone)) / 86_400_000);
  if (Math.abs(days) <= 1) {
    const day = new Intl.RelativeTimeFormat(clock.locale, { numeric: 'auto' }).format(days, 'day');
    return `${day.charAt(0).toLocaleUpperCase(clock.locale)}${day.slice(1)}, ${hyperReminderTimeOfDay(date, clock, timeZone)}`;
  }
  const sameYear = new Date(dayKey(date, timeZone)).getUTCFullYear() === new Date(dayKey(now, timeZone)).getUTCFullYear();
  return new Intl.DateTimeFormat(clock.locale, {
    weekday: 'short', month: 'short', day: 'numeric', year: sameYear ? undefined : 'numeric',
    hour: 'numeric', minute: '2-digit', hour12: clock.hour12, timeZone,
  }).format(date);
}

/** A readable zone name such as "Israel Time", falling back to the IANA id. */
export function hyperReminderZoneName(timeZone: string, locale: string) {
  try {
    return new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: 'longGeneric' })
      .formatToParts(Date.now()).find(part => part.type === 'timeZoneName')?.value ?? timeZone;
  } catch { return timeZone; }
}
