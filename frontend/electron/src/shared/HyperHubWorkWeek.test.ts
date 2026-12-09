import { expect, it } from 'vitest';
import { hyperHubNextWorkStart } from './HyperHubWorkWeek';

const at = (ms: number) => new Date(ms).toISOString();

it('moves to the start of the next working day of the Task Hub week, skipping the weekend and days off', () => {
  const week = { zone: 'Asia/Jerusalem', workdays: [0, 1, 2, 3, 4], hours: { start: '08:30' }, daysOff: ['2026-12-13'] };
  // Thursday 2026-12-10 15:00 in Jerusalem (UTC+2): Friday and Saturday are the weekend, Sunday is a day off.
  expect(at(hyperHubNextWorkStart(Date.parse('2026-12-10T13:00:00.000Z'), week))).toBe('2026-12-14T06:30:00.000Z');
  // Monday: the next day, at the start of working hours.
  expect(at(hyperHubNextWorkStart(Date.parse('2026-12-14T10:00:00.000Z'), week))).toBe('2026-12-15T06:30:00.000Z');
});

it('uses 09:00 without working hours and every day without working days', () => {
  expect(at(hyperHubNextWorkStart(Date.parse('2026-03-26T15:00:00.000Z'), { zone: 'America/New_York', workdays: [1, 2, 3, 4, 5] })))
    .toBe('2026-03-27T13:00:00.000Z');
  expect(at(hyperHubNextWorkStart(Date.parse('2026-03-27T15:00:00.000Z'), { zone: 'UTC', workdays: [] }))).toBe('2026-03-28T09:00:00.000Z');
});
