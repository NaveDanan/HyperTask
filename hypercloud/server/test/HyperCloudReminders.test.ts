import { createHmac } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { HyperCloudMembership } from '../src/HyperCloudAuth.js';
import { hyperCloudHttp, HyperCloudRateLimit, hyperCloudApi } from '../src/HyperCloudHttp.js';
import { HyperCloudReminders } from '../src/HyperCloudReminders.js';
import { hyperCloudReminderMail, readHyperCloudSmtp } from '../src/HyperCloudSmtp.js';
import type { HyperCloudReminderChange } from '../src/HyperCloudReminderProtocol.js';

const workspaceId = '20c261bb-78f1-4156-9aa4-96b8e4d12050';
const userId = '28c261bb-78f1-4156-9aa4-96b8e4d12050';
const otherUser = '54c261bb-78f1-4156-9aa4-96b8e4d12050';
const id = '1dc261bb-78f1-4156-9aa4-96b8e4d12050';
const secret = 'test-secret-of-at-least-thirty-two-characters';
const email = 'recipient@example.test';
const actor = { workspaceId, userId };
const change: HyperCloudReminderChange = {
  id, revision: 1, deleted: false, input: { kind: 'event', target: { viewId: 'calendar', itemId: 'event' },
    title: '<Planning>', dueAt: '2026-01-01T00:00:00.000Z', timeZone: 'Asia/Jerusalem', email: true },
};
const row = { id, workspace_id: workspaceId, owner_id: userId, revision: '1', input: change.input,
  deleted: false, created_at: new Date(change.input.dueAt), updated_at: new Date(change.input.dueAt), email_sent_at: null,
  email_uncertain: false, email_claimed_at: null, email_attempts: 1, recipient: email };

function token(subject: string) {
  const part = (data: object) => Buffer.from(JSON.stringify(data)).toString('base64url');
  const body = part({ alg: 'HS256' }) + '.' + part({ sub: subject, aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 60 });
  return body + '.' + createHmac('sha256', secret).update(body).digest('base64url');
}

describe('HyperCloud reminders', () => {
  it('authenticates reminder routes and scopes every query to the JWT subject and workspace', async () => {
    const query = vi.fn(async (sql: string, params: unknown[]) => ({
      rows: sql.includes('SELECT * FROM hypercloud.reminders') && params[1] === userId ? [row] : [],
    }));
    const pool = { query } as unknown as Pool;
    const membership = new HyperCloudMembership('http://127.0.0.1', 0);
    const requireMembership = vi.spyOn(membership, 'require').mockResolvedValue();
    const handler = hyperCloudHttp({ pool, membership, jwtSecret: secret, rate: new HyperCloudRateLimit(100),
      reminders: new HyperCloudReminders(pool), rooms: undefined as never, schedules: undefined as never });

    async function request(method: string, user?: string, item = '', payload?: unknown) {
      let status = 0;
      let body: string | undefined;
      const req = {
        complete: true, method, url: hyperCloudApi + '/workspaces/' + workspaceId + '/reminders' + item,
        headers: { ...(user ? { authorization: 'Bearer ' + token(user) } : {}), 'content-type': 'application/json' },
        async *iterator() { if (payload) yield Buffer.from(JSON.stringify(payload)); },
      };
      const res = {
        destroyed: false, setHeader() {},
        writeHead(code: number) { status = code; return this; },
        end(value?: string) { body = value; return this; },
      };
      await handler(req as unknown as IncomingMessage, res as unknown as ServerResponse);
      return { status, body: body && JSON.parse(body) };
    }

    expect((await request('GET')).status).toBe(401);
    expect(query).not.toHaveBeenCalled();
    expect((await request('GET', userId)).body.reminders[0].id).toBe(id);
    expect((await request('GET', otherUser)).body.reminders).toEqual([]);
    expect((await request('PUT', userId, '/' + id, change)).status).toBe(200);
    expect((await request('PUT', otherUser, '/' + id, { ...change, ownerId: userId })).status).toBe(400);
    for (const title of ['Planning\0meeting', 'Planning\uD800meeting']) {
      for (const input of [{ ...change.input, title }, { ...change.input, title, kind: 'message', target: null }]) {
        expect(await request('PUT', otherUser, '/' + id, { ...change, input })).toEqual({
          status: 400, body: { error: 'invalid_input' },
        });
      }
    }
    expect(query.mock.calls.every(([, parameters]) => parameters[0] === workspaceId)).toBe(true);
    expect(query.mock.calls.at(-1)?.[1]).toEqual([workspaceId, userId, id]);
    expect(requireMembership).toHaveBeenLastCalledWith(expect.objectContaining({ userId: otherUser }), workspaceId, true);
  });

  it('resets email delivery state only when rescheduling or re-enabling email', async () => {
    const dueAt = '2099-01-01T00:00:00.000Z';
    const input = { ...change.input, dueAt };
    const query = vi.fn(async (_sql: string, _params: unknown[]) => ({ rows: [{ ...row, revision: '2', input }] }));
    const reminders = new HyperCloudReminders({ query } as unknown as Pool);
    await reminders.write(actor, { ...change, revision: 2, input });

    expect(query).toHaveBeenCalledOnce();
    const [[sql, params]] = query.mock.calls;
    expect(params).toEqual([workspaceId, userId, id, 2, input, dueAt, true, false]);
    const reset = 'r.due_at <> excluded.due_at OR (excluded.email_enabled AND NOT r.email_enabled)';
    for (const [column, value] of Object.entries({
      email_sent_at: 'NULL', email_claim_id: 'NULL', email_claimed_at: 'NULL',
      email_uncertain: 'false', email_attempts: '0', email_retry_at: "'-infinity'",
    })) {
      expect(sql).toContain(`${column} = CASE WHEN ${reset} THEN ${value} ELSE r.${column} END`);
    }
    expect(sql).toContain('WHERE r.revision < excluded.revision');
  });

  it('advertises email only with a sender and a usable account email', async () => {
    const query = vi.fn().mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ email }] }).mockResolvedValue({ rows: [] });
    const pool = { query } as unknown as Pool;
    expect((await new HyperCloudReminders(pool).list(actor)).emailAvailable).toBe(false);
    const enabled = new HyperCloudReminders(pool, vi.fn());
    expect((await enabled.list(actor)).emailAvailable).toBe(true);
    expect((await enabled.list(actor)).emailAvailable).toBe(false);
  });

  function scheduler(send: ReturnType<typeof vi.fn>) {
    let claim: string | null = null;
    let sent = false;
    const query = vi.fn(async (sql: string, params: string[]) => {
      if (sql.includes('FOR UPDATE OF r SKIP LOCKED')) {
        if (claim || sent) return { rows: [] };
        claim = params[0];
        return { rows: [row] };
      }
      expect(params.slice(0, 4)).toEqual([workspaceId, userId, id, claim]);
      if (sql.includes('email_sent_at = clock_timestamp()')) sent = true;
      if (sql.includes('email_claim_id = NULL')) claim = null;
      return { rows: [] };
    });
    const pool = { query } as unknown as Pool;
    return { query, poll: () => new HyperCloudReminders(pool, send).poll() };
  }

  it('claims once across concurrent ticks and records acceptance durably', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const { query, poll } = scheduler(send);
    await Promise.all([poll(), poll()]);
    await poll();
    expect(send).toHaveBeenCalledExactlyOnceWith({ id, workspaceId, ownerId: userId, recipient: email, input: change.input });
    expect(query.mock.calls.filter(([sql]) => sql.includes('email_sent_at = clock_timestamp()'))).toHaveLength(1);
  });

  it('finishes an in-progress send without acquiring another claim during shutdown', async () => {
    const sending = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const send = vi.fn(() => {
      sending.resolve();
      return finish.promise;
    });
    const query = vi.fn().mockResolvedValueOnce({ rows: [row] }).mockResolvedValue({ rows: [] });
    const reminders = new HyperCloudReminders({ query } as unknown as Pool, send);

    const poll = reminders.poll();
    await sending.promise;
    reminders.stop();
    finish.resolve();
    await poll;
    await reminders.poll();

    expect(send).toHaveBeenCalledOnce();
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1][0]).toContain('email_sent_at = clock_timestamp()');
  });

  it('retries explicit SMTP rejection and retains an indeterminate claim after DATA', async () => {
    const send = vi.fn().mockRejectedValueOnce({ command: 'DATA', responseCode: 451 })
      .mockRejectedValueOnce({ command: 'DATA', code: 'ETIMEDOUT' });
    const { query, poll } = scheduler(send);
    await poll();
    await poll();
    expect(send).toHaveBeenCalledTimes(2);
    expect(query.mock.calls.some(([sql]) => sql.includes('email_retry_at = clock_timestamp()'))).toBe(true);
    expect(query.mock.calls.some(([sql]) => sql.includes('email_uncertain = true'))).toBe(true);
    expect(query.mock.calls.some(([sql]) => sql.includes('email_sent_at = clock_timestamp()'))).toBe(false);
  });

  it('parses optional SMTP configuration and builds the branded, escaped message', () => {
    const env = { HYPERCLOUD_SMTP_HOST: '127.0.0.1', HYPERCLOUD_SMTP_FROM_ADDRESS: 'sender@example.test' };
    expect(readHyperCloudSmtp({})).toBeNull();
    expect(readHyperCloudSmtp({ ...env, HYPERCLOUD_SMTP_PORT: '70000' })).toBeNull();
    expect(readHyperCloudSmtp({ ...env, HYPERCLOUD_SMTP_USER: 'configured-user' })).toBeNull();
    expect(readHyperCloudSmtp({ ...env, HYPERCLOUD_SMTP_SECURE: 'true', HYPERCLOUD_SMTP_STARTTLS: 'true' })).toBeNull();
    const config = readHyperCloudSmtp(env)!;
    expect(config).toMatchObject({ port: 587, secure: false, requireTLS: true, from: { name: 'HyperTask' } });
    expect(readHyperCloudSmtp({ ...env, HYPERCLOUD_SMTP_SECURE: 'true' })).toMatchObject({ port: 465, secure: true, requireTLS: false });
    const message = hyperCloudReminderMail(config.from, { id, workspaceId, ownerId: userId, recipient: email, input: change.input });
    expect(message.text).toContain('hypertask-flutter://reminder?');
    expect(message.text).toContain('Asia/Jerusalem');
    expect(message.html).toContain('&lt;Planning&gt;');
    expect(message.html).toContain('&amp;item=event');
    expect(message.messageId).toMatch(/^<[a-f0-9]{64}@example\.test>$/);
    const messageId = (dueAt: string) => hyperCloudReminderMail(config.from, { id, workspaceId, ownerId: userId, recipient: email, input: { ...change.input, dueAt } }).messageId;
    expect(messageId(change.input.dueAt)).toBe(message.messageId);
    expect(messageId(new Date(Date.parse(change.input.dueAt) + 600_000).toISOString())).not.toBe(message.messageId);
  });
});
