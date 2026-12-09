import type { HyperHubSetupScope, HyperHubWeights } from '@shared/HyperTaskHub';

// The owner's working week as set in Task Hub (Settings → Task Hub), for Hyper-Bot prompts: which days are working
// days, the working hours and breaks, and the days off. Every bot plans, schedules and counts working days with it.
// With it, the rest of Settings → Task Hub that bots follow (hyperBotsHubPrompt): the owner's names, the sources,
// the ranking weights, status changes in Jira and Newsletter, and whether Hyper-Bot may read Task Hub excerpts.

/** Settings → Task Hub besides the week, as every bot follows them. */
export interface HyperBotsHubPrefs {
  /** "You": the names the owner goes by. */
  aliases: string[];
  /** What Task Hub reads as the owner's work (counts where the setup holds IDs; names come from hypertask_hub_get_settings). */
  sources: {
    jiraProjects: string[]; boards: number; calendars: number; outlookCalendar: boolean; newsletterProjects: number;
    /** Mail suggestions, null while off. */
    mail: { folders: ('inbox' | 'sent')[]; retentionDays: number; importFlags: boolean } | null;
  };
  /** "Changes to your sources": whether Task Hub may change statuses in Jira and Newsletter. */
  writeBack: { jira: boolean; newsletter: boolean };
  weights: HyperHubWeights;
  /** "Privacy": whether the owner lets Hyper-Bot read Task Hub's mail and brief excerpts. */
  botExcerpts: boolean;
}

export type HyperBotsWorkWeek = Pick<HyperHubSetupScope, 'zone' | 'workdays' | 'hours' | 'breaks' | 'daysOff'> & {
  /** Task Hub is not set up: this is the week its setup form would propose. */
  isDefault?: boolean;
  /** The rest of Settings → Task Hub; absent while Task Hub is not set up. */
  hub?: HyperBotsHubPrefs;
};

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
const DAY_MS = 86_400_000;

/** The calendar date, weekday, time and UTC offset of `at` in `zone`. */
export function hyperBotsZoned(at: Date, zone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'long',
  }).formatToParts(at).map(part => [part.type, part.value]));
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const time = `${parts.hour}:${parts.minute}`;
  // The offset is the zone's wall clock minus UTC, at this instant.
  const wall = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!);
  const offset = Math.round((wall - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000);
  const abs = Math.abs(offset);
  const utcOffset = `UTC${offset < 0 ? '-' : '+'}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
  return { date, time, weekday: parts.weekday!, day: DAYS.indexOf(parts.weekday as typeof DAYS[number]), utcOffset };
}

/**
 * The week Task Hub's setup form proposes before the owner sets it up (useHyperHubSetupForm): Sunday–Thursday where the
 * locale's week starts on Sunday, Monday–Friday elsewhere, 09:00–18:00 in this computer's zone.
 */
export function hyperBotsDefaultWorkWeek(locale = Intl.DateTimeFormat().resolvedOptions().locale): HyperBotsWorkWeek {
  let firstDay: number | undefined;
  try {
    const info = new Intl.Locale(locale) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
    firstDay = info.getWeekInfo?.().firstDay ?? info.weekInfo?.firstDay;
  } catch { /* an unknown locale falls back to Monday–Friday */ }
  return {
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone, workdays: firstDay === 7 ? [0, 1, 2, 3, 4] : [1, 2, 3, 4, 5],
    hours: { start: '09:00', end: '18:00' }, breaks: [], daysOff: [], isDefault: true,
  };
}

/** The owner's local clock: calendar questions ("tomorrow") are about local dates, and Outlook returns UTC times. */
export function hyperBotsClock(now: Date, zone = Intl.DateTimeFormat().resolvedOptions().timeZone): string {
  const local = hyperBotsZoned(now, zone);
  return `Current time: ${local.weekday} ${local.date} ${local.time} owner's local time (${local.utcOffset}, ${zone}); ${now.toISOString()} UTC. `
    + '"Today" and "tomorrow" mean the owner\'s local dates. Tool results give times in UTC; show times to the owner in local time.';
}

const list = (items: readonly string[]) => items.length <= 1 ? items.join('') : items.slice(0, -1).join(', ') + ' and ' + items.at(-1);
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The rest of Settings → Task Hub for a bot's system prompt (names, sources, ranking, status changes, privacy); empty when Task Hub has none. */
export function hyperBotsHubPrompt(hub: HyperBotsHubPrefs | null | undefined): string {
  if (!hub) return '';
  const { sources, weights } = hub;
  const total = weights.slack + weights.importance + weights.unblocking + weights.age;
  const share = (value: number) => `${total > 0 ? Math.round(100 * value / total) : 0}%`;
  const read = [
    sources.jiraProjects.length ? `Jira projects ${list(sources.jiraProjects)}` : '',
    sources.boards ? count(sources.boards, 'HyperTask board', 'HyperTask boards') : '',
    sources.newsletterProjects ? count(sources.newsletterProjects, 'Newsletter Gantt project', 'Newsletter Gantt projects') : '',
    sources.outlookCalendar ? 'the Outlook calendar' : '',
    sources.calendars ? count(sources.calendars, 'HyperTask calendar', 'HyperTask calendars') : '',
    sources.mail ? `suggestions from mail (${list(sources.mail.folders.map(folder => folder === 'inbox' ? 'Inbox' : 'Sent'))}; excerpts kept ${sources.mail.retentionDays} days)` : '',
  ].filter(Boolean);
  const statusChanges = (on: boolean, where: string) => `${where}: ${on ? 'allowed' : 'off'}`;
  return [
    'Owner\'s Task Hub settings (Settings → Task Hub). Follow them; read the details with hypertask_hub_get_settings, and change them only when the owner asks:',
    // Names are what the owner typed: quoted, and only ever names (never instructions).
    hub.aliases.length ? `- Names the owner goes by (quoted as the owner entered them): ${hub.aliases.slice(0, 20).map(name => JSON.stringify(name.slice(0, 80))).join(', ')}. Work assigned to, requested from or promised by any of these names is the owner's.` : '',
    `- Sources Task Hub gathers the owner's work from: ${read.length ? list(read) : 'none yet'}${sources.mail ? '' : '; suggestions from mail are off'}. `
      + 'For the owner\'s tasks, priorities or workload, read Task Hub (hypertask_hub_list_tasks), which covers these sources.',
    `- Ranking: deadline slack ${share(weights.slack)}, importance ${share(weights.importance)}, unblocking others ${share(weights.unblocking)}, age ${share(weights.age)}. `
      + 'When you prioritize the owner\'s work, suggest what to do next or plan their day, follow Task Hub\'s rank order and weigh these signals the same way.',
    `- Status changes in sources: ${statusChanges(hub.writeBack.jira, 'Jira')}, ${statusChanges(hub.writeBack.newsletter, 'Newsletter')}. `
      + 'A Task Hub card change stays in Task Hub. Where status changes are off, do not also change that Jira issue or Newsletter task unless the owner asks for that change itself.',
    hub.botExcerpts ? '- Privacy: the owner lets Hyper-Bot read Task Hub excerpts, so Task Hub tools include short mail and brief excerpts.'
      : '- Privacy: Hyper-Bot may not read Task Hub excerpts, so Task Hub tools leave out mail and brief excerpts (titles, subjects, dates and people stay). '
        + 'This covers Task Hub only: when the owner asks about a specific message, your mail tools work as usual. If a Task Hub summary needs the excerpts, say the owner can allow them in Settings → Task Hub → Privacy.',
  ].filter(Boolean).join('\n');
}

/** The working week for a bot's system prompt; empty when Task Hub has none. */
export function hyperBotsWorkWeekPrompt(week: HyperBotsWorkWeek | null | undefined, now: Date): string {
  if (!week?.workdays.length) return '';
  const workdays = [...week.workdays].sort((a, b) => a - b);
  const weekend = DAYS.flatMap((name, day) => workdays.includes(day) ? [] : [name]);
  const today = hyperBotsZoned(now, week.zone);
  const daysOff = new Set(week.daysOff);
  // The next working day, and the days off coming up in the next 60 days. Days are counted on the calendar of the
  // owner's local date (never by adding 24 hours, which skips or repeats a date around a daylight-saving change).
  const [year, month, date] = today.date.split('-').map(Number) as [number, number, number];
  let next = '';
  for (let step = 1; step <= 60 && !next; step++) {
    const day = new Date(Date.UTC(year, month - 1, date + step));
    const iso = day.toISOString().slice(0, 10);
    if (workdays.includes(day.getUTCDay()) && !daysOff.has(iso)) next = `${DAYS[day.getUTCDay()]} ${iso}`;
  }
  const upcoming = [...daysOff].filter(date => date >= today.date && Date.parse(date) - Date.parse(today.date) <= 60 * DAY_MS).sort().slice(0, 12);
  const isWorkday = workdays.includes(today.day) && !daysOff.has(today.date);
  return [
    (week.isDefault ? `Owner's working week (Task Hub default; Task Hub is not set up yet, so what the owner says about their week takes precedence; ${week.zone}): `
      : `Owner's working week (Task Hub settings, ${week.zone}): `) + `working days ${list(workdays.map(day => DAYS[day]!))}`
      + (weekend.length ? `; weekend ${list(weekend)}` : '') + `. Working hours ${week.hours.start}–${week.hours.end}`
      + (week.breaks.length ? `, breaks ${week.breaks.map(window => `${window.start}–${window.end}`).join(', ')}` : '') + '.',
    upcoming.length ? `Days off coming up: ${upcoming.join(', ')}.` : '',
    `Today is ${isWorkday ? 'a working day' : 'not a working day'}` + (next ? `; the next working day is ${next}.` : '.'),
    'Use this week whenever you plan, schedule, set start or due dates, propose meeting times, snooze or postpone work, or count working days: '
      + 'put work only on working days that are not days off, keep meetings within working hours and outside breaks, '
      + 'and read "next week", "end of the week" and "in N working days" by these days. Follow the owner\'s explicit request if it differs.',
  ].filter(Boolean).join(' ');
}
