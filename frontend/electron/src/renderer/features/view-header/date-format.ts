// DateFormatter on UserDateFormatPB (workspace/application/settings/date_time/date_format_ext.dart)
// with intl's en DateFormat patterns.
import { UserDateFormatPB, UserTimeFormatPB } from '@shared/protobuf/hyper-user/date_time_pb';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');

/**
 * The Friendly date format: intl's `MMM dd, y` in English ("Mar 05, 2024"), the locale's short month, two-digit day
 * and year elsewhere. The Created footer and the Appearance preview both use it.
 */
export function formatFriendlyDate(date: Date, locale = 'en-US'): string {
  if (locale === 'en-US') return `${MONTHS[date.getMonth()]} ${pad(date.getDate())}, ${date.getFullYear()}`;
  try {
    return new Intl.DateTimeFormat(locale, { day: '2-digit', month: 'short', year: 'numeric' }).format(date);
  } catch {
    return formatFriendlyDate(date);
  }
}

function formatDay(date: Date, format: UserDateFormatPB, locale = 'en-US'): string {
  const y = date.getFullYear();
  const MM = pad(date.getMonth() + 1);
  const dd = pad(date.getDate());
  switch (format) {
    case UserDateFormatPB.Locally:
      return `${MM}/${dd}/${y}`; // MM/dd/y
    case UserDateFormatPB.US:
      return `${y}/${MM}/${dd}`; // y/MM/dd
    case UserDateFormatPB.ISO:
      return `${y}-${MM}-${dd}`; // y-MM-dd
    case UserDateFormatPB.DayMonthYear:
      return `${dd}/${MM}/${y}`; // dd/MM/y
    default:
      return formatFriendlyDate(date, locale); // MMM dd, y
  }
}

/** add_Hm → "HH:mm"; add_jm → "h:mm AM" (en). */
export function formatTime(date: Date, timeFormat: UserTimeFormatPB): string {
  if (timeFormat === UserTimeFormatPB.TwentyFourHour) return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const h = date.getHours() % 12 || 12;
  return `${h}:${pad(date.getMinutes())} ${date.getHours() < 12 ? 'AM' : 'PM'}`;
}

/** UserDateFormatPB.formatDate(date, includeTime, timeFormat). */
export function formatDate(date: Date, format: UserDateFormatPB, includeTime: boolean, timeFormat?: UserTimeFormatPB, locale = 'en-US'): string {
  const day = locale !== 'en-US' && format === UserDateFormatPB.Locally
    ? new Intl.DateTimeFormat(locale).format(date)
    : formatDay(date, format, locale);
  if (!includeTime || timeFormat === undefined) return day;
  const time = locale === 'en-US' ? formatTime(date, timeFormat) : new Intl.DateTimeFormat(locale, {
    hour: 'numeric', minute: '2-digit', hour12: timeFormat !== UserTimeFormatPB.TwentyFourHour,
  }).format(date);
  return `${day} ${time}`;
}

/** DateFormat('MM/dd/yyyy hh:mm a') (trash cells). */
export function formatTrashDate(seconds: bigint, locale = "en-US"): string {
  const date = new Date(Number(seconds) * 1000);
  if (locale !== "en-US") return new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(date);
  const h = date.getHours() % 12 || 12;
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())}/${date.getFullYear()} ${pad(h)}:${pad(date.getMinutes())} ${
    date.getHours() < 12 ? 'AM' : 'PM'
  }`;
}
