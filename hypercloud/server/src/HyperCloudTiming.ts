import { Cron } from 'croner';
import { HyperCloudConflict } from './HyperCloudAuth.js';
import type { HyperCloudTrigger } from './HyperCloudProtocol.js';

function cronNext(trigger: Extract<HyperCloudTrigger, { kind: 'cron' }>, now: Date): Date {
  try {
    // Intl rejects unknown zones. Croner's strict mode here is explicitly the five-field mode.
    new Intl.DateTimeFormat('en', { timeZone: trigger.timeZone });
    if (/^[+-]/.test(trigger.timeZone)) throw new Error('Offset is not an IANA zone');
    const next = new Cron(trigger.expression, { timezone: trigger.timeZone, mode: '5-part' }).nextRun(now);
    if (next) return next;
  } catch {
    throw HyperCloudConflict('invalid_cron');
  }
  throw HyperCloudConflict('invalid_cron');
}

export function firstHyperCloudOccurrence(trigger: HyperCloudTrigger, now: Date): Date {
  switch (trigger.kind) {
    case 'once': return new Date(trigger.at);
    case 'interval': return trigger.startsAt ? new Date(trigger.startsAt) : new Date(+now + trigger.seconds * 1000);
    case 'cron': return cronNext(trigger, now);
  }
}

export function nextHyperCloudOccurrence(trigger: HyperCloudTrigger, due: Date, now: Date): Date | null {
  switch (trigger.kind) {
    case 'once': return null;
    case 'interval': {
      const ms = trigger.seconds * 1000;
      return new Date(+due + (Math.floor((+now - +due) / ms) + 1) * ms);
    }
    case 'cron': {
      try {
        return cronNext(trigger, now);
      } catch {
        // A valid but exhausted expression has no further occurrence.
        return null;
      }
    }
  }
}

export function shouldFireHyperCloudOccurrence(policy: 'run_once' | 'skip', due: Date, now: Date, graceMs: number) {
  return policy === 'run_once' || +now - +due <= graceMs;
}
