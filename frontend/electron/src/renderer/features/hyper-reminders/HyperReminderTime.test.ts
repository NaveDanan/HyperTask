import { describe, expect, it } from 'vitest';
import { hyperReminderDue, hyperReminderTomorrowMorning } from './HyperReminderTime';

const now = Date.parse('2026-12-02T08:00:00Z');
const zone = 'Asia/Jerusalem';

describe('reminder times', () => {
  it('names nearby days and follows the 12/24-hour setting', () => {
    expect(hyperReminderDue('2026-12-02T08:30:00Z', { locale: 'en-US', hour12: false }, zone, now)).toBe('Today, 10:30');
    expect(hyperReminderDue('2026-12-03T07:00:00Z', { locale: 'en-US', hour12: true }, zone, now)).toBe('Tomorrow, 9:00 AM');
    expect(hyperReminderDue('2026-12-01T20:00:00Z', { locale: 'en-US', hour12: false }, zone, now)).toBe('Yesterday, 22:00');
    expect(hyperReminderDue('2026-12-02T08:30:00Z', { locale: 'he', hour12: false }, zone, now)).toBe('היום, 10:30');
  });

  it('adds the weekday, and the year only when it differs', () => {
    expect(hyperReminderDue('2026-12-09T12:30:00Z', { locale: 'en-US', hour12: false }, zone, now)).toBe('Wed, Dec 9, 14:30');
    expect(hyperReminderDue('2027-01-05T07:00:00Z', { locale: 'en-US', hour12: false }, zone, now)).toBe('Tue, Jan 5, 2027, 09:00');
  });

  it('picks 9:00 on the next local day', () => {
    const tomorrow = new Date(hyperReminderTomorrowMorning(now));
    expect([tomorrow.getHours(), tomorrow.getMinutes(), tomorrow.getDate() - new Date(now).getDate()]).toEqual([9, 0, 1]);
  });
});
