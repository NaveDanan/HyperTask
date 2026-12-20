import { format, parseISO, subWeeks } from 'date-fns';

export type HyperRow = { id: string };
export interface HyperTopic extends HyperRow { topic: string; presenter: string; minutes: number; elapsed: number }
export interface HyperMeeting {
  items: HyperTopic[];
  active: number;
  since: number;
  ended: boolean;
}
export function hyperMeeting(topics: string[]): HyperMeeting {
  return { items: topics.map((topic, i) => ({ id: String(i), topic, presenter: '', minutes: 5, elapsed: 0 })),
    active: 0, since: 0, ended: false };
}

// Persist only completed intervals. Reopening an app during a meeting resumes the wall clock.
export function hyperAgenda(meeting: HyperMeeting, now: number) {
  const { items, active, since, ended } = meeting;
  const rows = items.map((row, i) => {
    const elapsed = row.elapsed + (i === active && since ? Math.max(0, now - since) : 0);
    return { ...row, elapsed, over: elapsed > row.minutes * 60000 };
  });
  const planned = rows.reduce((sum, row) => sum + row.minutes * 60000, 0);
  const elapsed = rows.reduce((sum, row) => sum + row.elapsed, 0);
  const remaining = ended ? 0 : rows.slice(active).reduce((sum, row) => sum + Math.max(0, row.minutes * 60000 - row.elapsed), 0);
  const late = Math.max(0, elapsed + remaining - planned);
  return { rows, planned, elapsed, end: now + remaining, trim: Math.ceil(Math.min(remaining, late) / 60000) };
}

export function hyperAdvance(meeting: HyperMeeting, command: 'start' | 'pause' | 'next' | 'end' | 'reset', now: number): HyperMeeting {
  const items = meeting.items.map((item, i) => ({ ...item, elapsed: command === 'reset' ? 0 :
    item.elapsed + (meeting.since && i === meeting.active ? Math.max(0, now - meeting.since) : 0) }));
  if (command === 'reset') return { items, active: 0, since: 0, ended: false };
  const active = meeting.active + Number(command === 'next');
  const ended = command === 'end' || active >= items.length;
  const running = command === 'start' || (command === 'next' && !!meeting.since);
  return { items, active, ended, since: !ended && running ? now : 0 };
}

export interface HyperAction extends HyperRow { task: string; owner: string; due: string; state: string }
export function hyperDue(due: string, today: string) {
  if (!due) return '';
  const days = (Date.parse(due) - Date.parse(today)) / 86400000;
  return days < 0 ? 'overdue' : days <= 2 ? 'soon' : '';
}
export function hyperOwners(actions: HyperAction[]) {
  const loads = new Map<string, number>();
  for (const row of actions) loads.set(row.owner, (loads.get(row.owner) ?? 0) + Number(row.state !== 'done'));
  return loads;
}

export interface HyperTask extends HyperRow {
  task: string; importance: number; urgency: number; hours: number; due: string; done: boolean;
}
export interface HyperPlanner { tasks: HyperTask[]; capacity: number }
export function hyperMatrix({ tasks, capacity }: HyperPlanner, today: string) {
  const ranked = tasks.filter(task => !task.done).map(task => {
    const due = hyperDue(task.due, today);
    const urgency = Math.max(task.urgency, due === 'overdue' ? 5 : due === 'soon' ? 4 : 1);
    const quadrant = task.importance >= 4 ? (urgency >= 4 ? 'do' : 'schedule') : (urgency >= 4 ? 'delegate' : 'drop');
    return { ...task, quadrant, urgency, score: task.importance * urgency };
  }).sort((a, b) => b.score - a.score || (a.due || 'z').localeCompare(b.due || 'z'));
  const hours = ranked.reduce((sum, row) => sum + (row.importance >= 4 ? Math.round(row.hours * 100) : 0), 0) / 100;
  return { ranked, hours, overload: Math.max(0, hours - capacity) };
}

export interface HyperRisk extends HyperRow {
  risk: string; owner: string; probability: number; impact: number; mitigation: string; state: string;
}
export function hyperBand(score: number) {
  return score >= 20 ? 'critical' : score >= 12 ? 'high' : score >= 6 ? 'medium' : 'low';
}
export function hyperRisks(risks: HyperRisk[]) {
  const heat = Array.from({ length: 5 }, () => Array<number>(5).fill(0));
  const ranked = risks.map(risk => {
    const score = risk.probability * risk.impact;
    if (risk.state !== 'closed') heat[5 - risk.probability]![risk.impact - 1]!++;
    return { ...risk, score, band: hyperBand(score) };
  }).sort((a, b) => b.score - a.score);
  return { ranked, heat, top: ranked.find(r => r.state !== 'closed') };
}

export const hyperRoles = ['', 'R', 'A', 'C', 'I'] as const;
export type HyperRole = typeof hyperRoles[number];
export interface HyperResponsibilities { people: string[]; rows: { task: string; roles: HyperRole[] }[] }
export function hyperRaci({ people, rows }: HyperResponsibilities) {
  const issues = rows.map(({ roles }) => {
    const count = (role: HyperRole) => roles.filter(value => value === role).length;
    const errors: string[] = [];
    if (count('A') !== 1) errors.push('oneA');
    if (!count('R')) errors.push('oneR');
    if (count('C') + count('I') > 3) errors.push('manyCI');
    return errors;
  });
  const load = people.map((_, i) => {
    const owned = rows.filter(row => row.roles[i] === 'R' || row.roles[i] === 'A').length;
    return { owned, overloaded: owned > 3 };
  });
  return { issues, load };
}

export interface HyperStream extends HyperRow { stream: string; rag: string; percent: number; wins: string; nextSteps: string }
export type HyperWeeks = Record<string, HyperStream[]>;
export function hyperWeek(today: string, offset = 0) {
  return format(subWeeks(parseISO(today), offset), "RRRR-'W'II");
}
export function hyperStatus(weeks: HyperWeeks, today: string, offset = 0) {
  const key = hyperWeek(today, offset);
  const previous = weeks[hyperWeek(today, offset + 1)] ?? [];
  const rows = weeks[key] ?? [];
  const overall = ['red', 'amber', 'green'].find(color => rows.some(r => r.rag === color));
  const trends = rows.map(row => {
    const before = previous.find(old => old.id === row.id);
    return before ? row.percent - before.percent : undefined;
  });
  return { key, rows, overall, trends, previous };
}

export interface HyperReviewer extends HyperRow { reviewer: string; role: string; due: string; state: string; required: boolean }
export const hyperSeverities = ['critical', 'major', 'minor'] as const;
export interface HyperVersion extends HyperRow {
  version: string;
  reviewers: HyperReviewer[];
  comments: Record<typeof hyperSeverities[number], { total: number; resolved: number }>;
}
export function hyperVersion(id: string, version: string): HyperVersion {
  const counts = () => ({ total: 0, resolved: 0 });
  return { id, version, reviewers: [], comments: { critical: counts(), major: counts(), minor: counts() } };
}
export function hyperReview({ reviewers, comments }: HyperVersion, today: string) {
  const required = reviewers.filter(r => r.required);
  const missing = required.filter(r => r.state !== 'approved').length;
  const overdue = reviewers.filter(r => r.due && r.due < today && r.state !== 'approved');
  const blockers: string[] = [];
  if (comments.critical.total > comments.critical.resolved) blockers.push('resolveCritical');
  if (reviewers.some(r => r.state === 'changes')) blockers.push('addressChanges');
  if (!reviewers.length) blockers.push('invite');
  if (missing) blockers.push('getApproval');
  const total = Object.values(comments).reduce((n, c) => n + c.total, 0);
  const resolved = Object.values(comments).reduce((n, c) => n + c.resolved, 0);
  // Each resolved comment and required approval counts as one completed check.
  const checks = total + required.length;
  const passed = resolved + required.length - missing;
  const ready = !blockers.length && resolved === total;
  const score = ready ? 100 : checks && reviewers.length ? Math.min(99, Math.round(100 * passed / checks)) : 0;
  return { score, missing, blockers, overdue, next: blockers[0] ?? (resolved < total ? 'resolveRemaining' : 'ready') };
}
