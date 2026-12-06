import { subMilliseconds } from "date-fns"

function dateFormatter(locale: string, date: Date, options: Intl.DateTimeFormatOptions) {
  // The calendar and timeline pass TZDate values for their configured zone.
  const timeZone = (date as Date & { timeZone?: string }).timeZone
  return new Intl.DateTimeFormat(locale, { ...options, timeZone })
}

export function hyperReuiDayRange(locale: string, start: Date, end: Date) {
  const last = end > start ? subMilliseconds(end, 1) : start
  return dateFormatter(locale, start, { dateStyle: "medium" }).formatRange(start, last)
}

export function hyperReuiEventTime(locale: string, start: Date, end: Date) {
  const day = dateFormatter(locale, start, { dateStyle: "short" })
  const time = dateFormatter(locale, start, {
    timeStyle: "short",
    ...(day.format(start) === day.format(end) ? {} : { dateStyle: "medium" }),
  })
  return time.formatRange(start, end)
}

export function hyperReuiDayTitle(locale: string, date: Date, options: Intl.DateTimeFormatOptions) {
  return dateFormatter(locale, date, options).format(date)
}
