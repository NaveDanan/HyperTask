import { expect, it } from 'vitest';
import {
  hyperAdvance, hyperAgenda, hyperBand, hyperDue, hyperMatrix, hyperMeeting, hyperOwners, hyperRaci, hyperReview,
  hyperRisks, hyperStatus, hyperVersion, hyperWeek, type HyperRole,
} from './HyperAppOffice';
import { hyperWriting } from './HyperAppWriting';
import { hyperBrief } from './HyperAppBrief';
import { parseHyperApp } from './HyperAppProgram';

const today = '2026-12-20';
it('reports English readability, pace, and sentence-level suggestions without losing non-Latin counts', () => {
  const simple = hyperWriting('The cat sat.', 5);
  expect(simple).toMatchObject({ count: 3, characters: 12, compact: 10, average: 3, difference: -2 });
  expect(simple.ease).toBeCloseTo(119.19);
  expect(simple.grade).toBeCloseTo(-2.62);
  const text = 'The plan was written and was approved.\nIt is really really good. ' + 'Word '.repeat(26);
  expect(hyperWriting(text, 0)).toMatchObject({
    passive: ['was written', 'was approved'], fillers: ['really', 'really'], repeats: ['really', 'word'],
    paragraphs: 2, sentences: 3, long: ['Word '.repeat(26).trim()],
  });
  expect(hyperWriting('word '.repeat(238), 238)).toMatchObject({ read: 60, speak: 110, difference: 0 });
  expect(hyperWriting('שלום עולם!\nבדיקה.', 0)).toMatchObject({ count: 3, sentences: 2, ease: undefined, grade: undefined });
  expect(hyperWriting('A mixed מסמך', 0).ease).toBeUndefined();
});

it('escalates urgency through the inclusive two-day boundary and excludes delegated and completed work', () => {
  const task = { id: 'a', task: 'Sign', hours: 3, importance: 4, urgency: 1, due: '', done: false };
  const result = hyperMatrix({ capacity: 6, tasks: [task, { ...task, due: '2026-12-22' },
    { ...task, due: '2026-12-19', importance: 5 }, { ...task, importance: 2, urgency: 4 },
    { ...task, importance: 1 }, { ...task, done: true }] }, today);
  expect(result.ranked.map(r => r.quadrant)).toEqual(['do', 'do', 'delegate', 'schedule', 'drop']);
  expect(result.ranked[0]).toMatchObject({ urgency: 5, score: 25 });
  expect(result).toMatchObject({ hours: 9, overload: 3 });
  expect(hyperDue('2026-12-23', today)).toBe('');
  expect(hyperDue(today, today)).toBe('soon');
});

it('summarizes outstanding actions per owner', () => {
  const base = { task: 'Sign', owner: 'Dana', due: '', id: 'a', state: 'blocked' };
  expect([...hyperOwners([base, { ...base, state: 'done' }, { ...base, owner: 'Avi' }])]).toEqual([['Dana', 1], ['Avi', 1]]);
});

it('scores all risk bands and maps active risks only, highest probability first', () => {
  expect([5,6,11,12,19,20].map(hyperBand)).toEqual(['low','medium','medium','high','high','critical']);
  const risk = { id: 'a', risk: 'Delay', owner: '', probability: 4, impact: 3, mitigation: '', state: 'open' };
  const { top, heat } = hyperRisks([risk, risk, { ...risk, probability: 5, impact: 5, state: 'closed' }]);
  expect(top?.score).toBe(12);
  expect(heat[1]![2]).toBe(2);
  expect(heat.flat().reduce((a, b) => a + b)).toBe(2);
});

it('requires one accountable and at least one responsible person, and flags excess roles and load', () => {
  const row = (...roles: HyperRole[]) => ({ task: '', roles });
  const result = hyperRaci({ people: ['a','b','c','d','e','f'], rows: [
    row('A','A'), row('R','A'), row('A','R','C','C','I','I'), row('R'), row(),
  ] });
  expect(result.issues).toEqual([['oneA','oneR'], [], ['manyCI'], ['oneA'], ['oneA','oneR']]);
  expect(result.load[0]).toEqual({ owned: 4, overloaded: true });
});

it('freezes paused intervals and projects the end from remaining time, including overruns', () => {
  const start = hyperAdvance(hyperMeeting(['A','B']), 'start', 1000);
  const stats = hyperAgenda(start, 361000);
  expect(stats).toMatchObject({ planned: 600000, elapsed: 360000, end: 661000, trim: 1 });
  expect(stats.rows[0]!.over).toBe(true);
  const paused = hyperAdvance(start, 'pause', 361000);
  expect(hyperAgenda(paused, 400000).elapsed).toBe(360000);
  const next = hyperAdvance(hyperAdvance(paused, 'start', 400000), 'next', 400000);
  const ended = hyperAdvance(next, 'end', 410000);
  expect(hyperAgenda(ended, 600000)).toMatchObject({ elapsed: 370000, trim: 0 });
  expect(hyperAdvance(ended, 'reset', 600000)).toEqual(hyperMeeting(['A','B']));
});

it('rolls up the worst health and matches weekly changes by id across ISO years', () => {
  const stream = { id: 'a', stream: 'A', rag: 'green', percent: 35, wins: '', nextSteps: '' };
  expect(hyperWeek('2027-01-01')).toBe('2026-W53');
  expect(hyperStatus({ '2026-W53': [stream], '2027-W01': [
    { ...stream, id: 'b', rag: 'red' }, { ...stream, rag: 'amber', percent: 55 },
  ] }, '2027-01-04')).toMatchObject({ overall: 'red', trends: [undefined, 20] });
});

it('blocks critical comments, requested changes and missing approvals, including overdue reviewers', () => {
  const v = hyperVersion('a', 'v1');
  expect(hyperReview(v, today)).toMatchObject({ score: 0, next: 'invite' });
  const reviewer = { id: 'a', reviewer: 'Dana', role: 'Editor', due: '2026-12-19', required: true, state: 'changes' };
  v.reviewers.push(reviewer);
  v.comments.critical.total = 1;
  expect(hyperReview(v, today)).toMatchObject({ blockers: ['resolveCritical', 'addressChanges', 'getApproval'], overdue: [reviewer] });
  v.comments.critical.resolved = 1;
  expect(hyperReview(v, today).score).toBe(50);
  reviewer.state = 'approved';
  expect(hyperReview(v, today)).toMatchObject({ score: 100, next: 'ready', overdue: [] });
});

it('exports escaped rich tables and readable plain text with localized dates', () => {
  const program = parseHyperApp('root = HyperApp("A&B","book","iris","",[log,copy])\nlog = HyperLog("Decisions",["Decision:text","Date:date"],"Add","")\ncopy = HyperBrief("Word","minutes")');
  const result = hyperBrief(program, { 'log:log': [{ values: [['<', 'script', '> &'].join(''), today] }] }, 'minutes', key => key, 'he', true, today, 0);
  expect(result.html).toContain('dir="rtl"');
  expect(result.html).toContain('<table style=');
  expect(result.html).toContain('&lt;script&gt; &amp;');
  expect(result.html).not.toContain(['<', 'script', '>'].join(''));
  expect(result.text).toContain(['Decision\tDate\n', '<', 'script', '> &\t20.12.2026'].join(''));
});

it('builds the selected weekly and version snapshots alongside decisions, responsibilities and priorities', () => {
  const program = parseHyperApp([
    'root = HyperApp("Pilot","flag","mint","",[weeks,board,risks,actions,raci,plan,agenda,brief])',
    'weeks = HyperStatus("Workstreams")',
    'board = HyperReview("Reviews")',
    'risks = HyperRisks("Register")',
    'actions = HyperActions("Actions")',
    'raci = HyperRaci("Assignments")',
    'plan = HyperMatrix("Plan")',
    'agenda = HyperAgenda("Meeting",["Intro"])',
    'brief = HyperBrief("Export","plan")',
  ].join('\n'));
  const data = {
    'status:weeks': { [hyperWeek(today, 1)]: [{ stream: 'Pilot', percent: 45, rag: 'amber', wins: 'Shipped', nextSteps: 'Train' }] },
    'review:board': [hyperVersion('a', 'First draft'), hyperVersion('b', 'Revised draft')],
    'risks:risks': [{ risk: 'Delay', owner: 'Avi', probability: 4, impact: 5, mitigation: 'Call', state: 'open' }],
    'actions:actions': [{ task: 'Confirm', owner: 'Dana', due: today, state: 'blocked' }],
    'raci:raci': { people: ['Avi','Dana'], rows: [{ task: 'Delivery', roles: ['R','A'] }] },
    'matrix:plan': { capacity: 4, tasks: [{ task: 'Schedule call', importance: 5, urgency: 1, due: today, hours: 3 }] },
  };
  const result = hyperBrief(program, data, 'plan', key => key, 'en-US', false, today, 0, { board: 'a', weeks: 1 });
  for (const label of ['Intro', 'Shipped', 'First draft', 'critical', 'blocked', 'Delivery', 'Schedule call']) {
    expect(result.html).toContain(label);
    expect(result.text).toContain(label);
  }
  expect(result.text).not.toContain('Revised draft');
  expect(result.html.match(/<table/g)).toHaveLength(7);
});
