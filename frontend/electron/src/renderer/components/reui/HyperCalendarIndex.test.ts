import { startOfDay } from 'date-fns';
import { expect, it, vi } from 'vitest';
import { buildEventIndex, segmentOccurrence } from './event-calendar/event-calendar-lib';

vi.mock('date-fns', async importOriginal => {
  const dates = await importOriginal<typeof import('date-fns')>();
  return { ...dates, startOfDay: vi.fn(dates.startOfDay) };
});

it('reuses zoned boundaries from the repeated hour through the end of a 25-hour day', () => {
  const range = { start: new Date('2026-10-24T22:00Z'), end: new Date('2026-10-25T23:00Z') };
  const options = { timeZone: 'Europe/Berlin', weekStartsOn: 1 } as const;
  const events = [
    { id: 'a', title: 'First 02:15', start: new Date('2026-10-25T00:15Z'), end: new Date('2026-10-25T00:45Z') },
    { id: 'b', title: 'Second 02:15', start: new Date('2026-10-25T01:15Z'), end: new Date('2026-10-25T01:45Z') },
    { id: 'c', title: 'Late', start: new Date('2026-10-25T21:30Z'), end: range.end },
  ];
  vi.mocked(startOfDay).mockClear();
  buildEventIndex(events.slice(0, 1), range, options);
  const oneEventCalls = vi.mocked(startOfDay).mock.calls.length;
  vi.mocked(startOfDay).mockClear();
  const { byDay } = buildEventIndex(events, range, options);
  expect([...byDay.keys()]).toEqual(['2026-10-25']);
  expect(byDay.get('2026-10-25')?.timed.map(s => [s.startMin, s.endMin])).toEqual([
    [135, 165], [195, 225], [1410, 1500],
  ]);
  expect(startOfDay).toHaveBeenCalledTimes(oneEventCalls);
});

it('rechecks the lower day bound when a custom order visits an earlier day', () => {
  const range = { start: new Date('2026-03-28T12:00Z'), end: new Date('2026-03-29T12:00Z') };
  const events = [
    { id: 'a', title: 'Later', start: new Date('2026-03-29T09:00Z'), end: new Date('2026-03-29T10:00Z') },
    { id: 'b', title: 'Earlier', start: new Date('2026-03-28T13:00Z'), end: new Date('2026-03-28T14:00Z') },
    { id: 'c', title: 'Clipped', start: new Date('2026-03-28T11:00Z'), end: new Date('2026-03-28T13:00Z') },
  ];
  const { byDay } = buildEventIndex(events, range, {
    timeZone: 'Europe/Berlin', weekStartsOn: 1, eventOrder: (a, b) => a.eventId.localeCompare(b.eventId),
  });
  expect([...byDay.keys()]).toEqual(['2026-03-29', '2026-03-28']);
  expect(byDay.get('2026-03-28')?.timed.map(s => [s.startMin, s.continuesBefore])).toEqual([
    [840, false], [780, true],
  ]);
});

it('matches segmentation at a repeated midnight with and without a cached previous day', () => {
  const timeZone = 'Atlantic/Azores';
  const range = { start: new Date('2026-10-24T12:00Z'), end: new Date('2026-10-25T12:00Z') };
  const previous = { id: 'a', title: 'Previous', start: new Date('2026-10-24T23:15Z'), end: new Date('2026-10-24T23:45Z') };
  const repeated = { id: 'b', title: 'First 00:15', start: new Date('2026-10-25T00:15Z'), end: new Date('2026-10-25T00:45Z') };
  for (const events of [[repeated], [previous, repeated]]) {
    const { occurrences, byDay } = buildEventIndex(events, range, { timeZone, weekStartsOn: 1 });
    const expected = occurrences.flatMap(o => segmentOccurrence(o, range, timeZone));
    expect([...byDay.values()].flatMap(b => b.timed)).toMatchObject(expected);
  }
});
