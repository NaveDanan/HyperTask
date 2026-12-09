import { TZDate } from '@date-fns/tz';

/** What Task Hub's working week needs here: its zone and working days (Sunday = 0), optionally its hours and days off. */
export type HyperHubWorkWeekLike = { zone: string; workdays: readonly number[]; hours?: { start: string }; daysOff?: readonly string[] };

const pad = (value: number) => String(value).padStart(2, '0');

/**
 * The start of the next working day after `nowMs` in Task Hub's zone: the first later day that is a working day and
 * not a day off, at the start of working hours (09:00 when the hours are unknown). An empty week means every day.
 */
export function hyperHubNextWorkStart(nowMs: number, week: HyperHubWorkWeekLike): number {
  const [hour = 9, minute = 0] = (week.hours?.start ?? '09:00').split(':').map(Number);
  const today = new TZDate(nowMs, week.zone);
  const daysOff = new Set(week.daysOff ?? []);
  const at = (step: number) => new TZDate(today.getFullYear(), today.getMonth(), today.getDate() + step, hour, minute, week.zone);
  for (let step = 1; step <= 366; step++) {
    const day = at(step);
    const date = `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
    if ((!week.workdays.length || week.workdays.includes(day.getDay())) && !daysOff.has(date)) return +day;
  }
  return +at(1);
}
