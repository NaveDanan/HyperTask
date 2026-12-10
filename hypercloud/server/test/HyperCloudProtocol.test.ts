import { createHmac, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyHyperCloudToken } from '../src/HyperCloudAuth.js';
import { readHyperCloudConfig } from '../src/HyperCloudConfig.js';
import { HyperCloudRest, HyperCloudWsRequest } from '../src/HyperCloudProtocol.js';
import { firstHyperCloudOccurrence, nextHyperCloudOccurrence, shouldFireHyperCloudOccurrence } from '../src/HyperCloudTiming.js';

const secret = 'fixture signing key for unit tests only';
const userId = randomUUID();
const current = new Date('2026-12-01T10:00:00Z');
const exp = +current / 1000;

function token(claims = {}, algorithm = 'HS256') {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const message = encode({ alg: algorithm }) + '.' + encode({ sub: userId, aud: 'authenticated', exp: exp + 60, ...claims });
  return message + '.' + createHmac('sha256', secret).update(message).digest('base64url');
}

describe('GoTrue access token', () => {
  it('accepts a signed user token within the expiry skew', () => {
    expect(verifyHyperCloudToken(token({ exp: exp - 4 }), secret, +current).userId).toBe(userId);
  });

  it.each([
    ['different algorithm', token({}, 'HS512')], ['invalid signature', token() + 'b'],
    ['expired', token({ exp: exp - 5 })], ['wrong audience', token({ aud: 'anon' })],
    ['missing subject', token({ sub: undefined })], ['future nbf', token({ nbf: exp + 10 })],
  ])('rejects %s', (_, invalid) => {
    expect(() => verifyHyperCloudToken(invalid, secret, +current)).toThrow('unauthorized');
  });
});

describe('schedule timing', () => {
  it('preserves the interval anchor and advances past missed occurrences in one calculation', () => {
    const trigger = { kind: 'interval', seconds: 30, startsAt: '2026-12-01T09:00:15Z' } as const;
    const due = firstHyperCloudOccurrence(trigger, current);
    expect(due.toISOString()).toBe('2026-12-01T09:00:15.000Z');
    expect(nextHyperCloudOccurrence(trigger, due, current)?.toISOString()).toBe('2026-12-01T10:00:15.000Z');
    expect(shouldFireHyperCloudOccurrence('skip', due, current, 1000)).toBe(false);
    expect(shouldFireHyperCloudOccurrence('run_once', due, current, 1000)).toBe(true);
    expect(shouldFireHyperCloudOccurrence('skip', new Date(+current - 500), current, 1000)).toBe(true);
  });

  it('resolves five fields in the supplied IANA zone', () => {
    const trigger = { kind: 'cron', expression: '30 12 * * *', timeZone: 'Asia/Jerusalem' } as const;
    expect(firstHyperCloudOccurrence(trigger, current).toISOString()).toBe('2026-12-01T10:30:00.000Z');
    expect(() => firstHyperCloudOccurrence({ ...trigger, expression: '0 30 12 * * *' }, current)).toThrow('invalid_cron');
    expect(() => firstHyperCloudOccurrence({ ...trigger, timeZone: 'Invalid/Zone' }, current)).toThrow('invalid_cron');
  });

  it('consumes a once occurrence', () => {
    const trigger = { kind: 'once', at: '2026-12-01T12:00:00Z' } as const;
    expect(nextHyperCloudOccurrence(trigger, firstHyperCloudOccurrence(trigger, current), current)).toBeNull();
  });
});

describe('protocol schemas', () => {
  it('preserves omitted schedule fields and accepts clearing a room', () => {
    expect(HyperCloudRest.updateSchedule.parse({ name: 'Renamed' })).toEqual({ name: 'Renamed' });
    expect(HyperCloudRest.updateSchedule.parse({ roomId: null })).toEqual({ roomId: null });
    expect(HyperCloudRest.updateSchedule.safeParse({}).success).toBe(false);
  });

  it('rejects competing history cursors, invalid sequences and unknown worker fields', () => {
    expect(HyperCloudRest.history.safeParse({ beforeSeq: '1', afterSeq: '0' }).success).toBe(false);
    expect(HyperCloudRest.history.safeParse({ afterSeq: '9007199254740992' }).success).toBe(false);
    expect(HyperCloudWsRequest.safeParse({ type: 'register_worker', requestId: '1', workerId: userId, userId }).success).toBe(false);
  });
});

describe('database configuration', () => {
  const env = {
    JWT_SECRET: secret, PGUSER: 'hypercloud', PGDATABASE: 'hypercloud',
    POSTGRES_PASSWORD: 'fixture password', HYPERCLOUD_CLOUD_URL: 'https://cloud.example.test',
  };

  it.each(['PGUSER', 'PGDATABASE'] as const)('rejects a NUL in %s', key => {
    expect(readHyperCloudConfig(env)[key]).toBe('hypercloud');
    expect(() => readHyperCloudConfig({ ...env, [key]: 'hyper\0cloud' })).toThrow('Invalid settings: ' + key);
  });
});
