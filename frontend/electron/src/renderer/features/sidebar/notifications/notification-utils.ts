// Notification panel helpers: tab filtering and reminder timestamps.
import type { ReminderPB } from '@shared/protobuf/hyper-user/reminder_pb';
import { UserDateFormatPB, UserTimeFormatPB } from '@shared/protobuf/hyper-user/date_time_pb';
import { tr as translate, useI18nStore } from '@/i18n';
import { reminderIsArchived } from '../stores/reminder-store';

export type NotificationTabType = 'inbox' | 'unread' | 'archive';

/** NotificationTab._filterReminders: newest first, unique by id. */
export function filterReminders(reminders: ReminderPB[], tab: NotificationTabType): ReminderPB[] {
  const reversed = [...reminders].reverse();
  const filtered = reversed.filter((r) =>
    tab === 'inbox' ? !reminderIsArchived(r) : tab === 'archive' ? reminderIsArchived(r) : !r.isRead,
  );
  const seen = new Set<string>();
  return filtered.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));
}

// ---- date formatting (date_format_ext.dart / time_format_ext.dart, intl en_US patterns) ----



export function formatUserDate(date: Date, format: UserDateFormatPB, locale = useI18nStore.getState().locale): string {
  const formatter = new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit' });
  const parts = formatter.formatToParts(date);
  const y = parts.find(part => part.type === 'year')?.value;
  const m = parts.find(part => part.type === 'month')?.value;
  const d = parts.find(part => part.type === 'day')?.value;
  switch (format) {
    case UserDateFormatPB.Locally:
      return formatter.format(date);
    case UserDateFormatPB.US:
      return `${y}/${m}/${d}`;
    case UserDateFormatPB.ISO:
      return `${y}-${m}-${d}`;
    case UserDateFormatPB.DayMonthYear:
      return `${d}/${m}/${y}`;
    default:
      return new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: '2-digit' }).format(date);
  }
}

export function formatUserTime(date: Date, format: UserTimeFormatPB, locale = useI18nStore.getState().locale): string {
  const twentyFourHour = format === UserTimeFormatPB.TwentyFourHour;
  return new Intl.DateTimeFormat(locale, {
    hour: twentyFourHour ? '2-digit' : 'numeric', minute: '2-digit', hourCycle: twentyFourHour ? 'h23' : 'h12',
  }).format(date);
}

const isToday = (date: Date, now = new Date()) =>
  date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();

/** NotificationReminderBloc._formatTimestamp. Called on render, so the text follows a language switch. */
export function formatReminderTimestamp(
  ms: number,
  dateFormat: UserDateFormatPB,
  timeFormat: UserTimeFormatPB,
  now = new Date(),
  locale = useI18nStore.getState().locale,
): string {
  const date = new Date(ms);
  const diff = now.getTime() - ms;
  if (diff < 60_000) return translate('sideBar.justNow');
  if (diff < 3_600_000 && isToday(date, now)) {
    return new Intl.RelativeTimeFormat(locale).format(-Math.floor(diff / 60_000), 'minute');
  }
  if (diff >= 3_600_000 && isToday(date, now)) return formatUserTime(date, timeFormat, locale);
  return formatUserDate(date, dateFormat, locale);
}

/** A date mention in a reminder's preview (`@date`, with the time when the mention has one). */
export function formatReminderMention(
  attributes: Record<string, unknown>,
  dateFormat: UserDateFormatPB,
  timeFormat: UserTimeFormatPB,
  locale = useI18nStore.getState().locale,
): string {
  const date = typeof attributes.date === 'string' ? new Date(attributes.date) : null;
  if (!date || Number.isNaN(date.getTime())) return '@';
  const time = attributes.include_time === true ? ` ${formatUserTime(date, timeFormat, locale)}` : '';
  return `@${formatUserDate(date, dateFormat, locale)}${time}`;
}

