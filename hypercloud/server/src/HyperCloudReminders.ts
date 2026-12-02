import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { HyperCloudDenied, HyperCloudMissing } from './HyperCloudAuth.js';
import { logHyperCloud } from './HyperCloudConfig.js';
import { one } from './HyperCloudDatabase.js';
import type { HyperCloudReminder, HyperCloudReminderChange, HyperReminderInput } from './HyperCloudReminderProtocol.js';
import { hyperCloudCanRetryMail, type HyperCloudEmailSender } from './HyperCloudSmtp.js';

type Actor = { workspaceId: string; userId: string };
type Key = Actor & { id: string };
type ReminderRow = {
  id: string; workspace_id: string; owner_id: string; input: HyperReminderInput; revision: string;
  created_at: Date; updated_at: Date; deleted: boolean; email_sent_at: Date | null; email_claimed_at: Date | null;
  email_uncertain: boolean; email_attempts: number;
};

const claimTimeoutMs = 120_000;
const emailAddress = z.email();
const scoped = 'workspace_id = $1 AND owner_id = $2 AND id = $3 AND hypercloud.is_workspace_member(workspace_id, owner_id)';
const values = (key: Key) => [key.workspaceId, key.userId, key.id];

function view(row: ReminderRow): HyperCloudReminder {
  return {
    id: row.id, revision: Number(row.revision), deleted: row.deleted, input: row.input,
    createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(), emailedAt: row.email_sent_at?.toISOString() ?? null,
    emailUncertain: !row.email_sent_at && (row.email_uncertain ||
      Boolean(row.email_claimed_at && Date.now() - row.email_claimed_at.getTime() >= claimTimeoutMs)),
  };
}

export class HyperCloudReminders {
  constructor(private readonly pool: Pool, private readonly send?: HyperCloudEmailSender) {}

  async list(actor: Actor) {
    const { rows } = await this.pool.query<ReminderRow>(`SELECT * FROM hypercloud.reminders
      WHERE workspace_id = $1 AND owner_id = $2 AND hypercloud.is_workspace_member(workspace_id, owner_id)
      ORDER BY created_at, id`, [actor.workspaceId, actor.userId]);
    const recipient = this.send && await one<{ email: string }>(this.pool,
      'SELECT email FROM public.af_user WHERE uuid = $1 AND deleted_at IS NULL', [actor.userId]);
    return { emailAvailable: Boolean(recipient && emailAddress.safeParse(recipient.email).success), reminders: rows.map(view) };
  }

  async write(actor: Actor, input: HyperCloudReminderChange, existing = false) {
    const key = { ...actor, id: input.id };
    const parameters = [...values(key), input.revision, input.input, input.input.dueAt, input.input.email, input.deleted];
    const row = existing
      ? await one<ReminderRow>(this.pool, `UPDATE hypercloud.reminders SET revision = $4, input = $5, due_at = $6,
          email_enabled = $7, deleted = $8, updated_at = clock_timestamp() WHERE ${scoped} AND revision < $4 RETURNING *`, parameters)
      : await one<ReminderRow>(this.pool, `INSERT INTO hypercloud.reminders AS r
          (workspace_id, owner_id, id, revision, input, due_at, email_enabled, deleted)
          SELECT $1, $2, $3, $4, $5, $6, $7, $8 WHERE hypercloud.is_workspace_member($1, $2)
          ON CONFLICT (workspace_id, owner_id, id) DO UPDATE SET revision = excluded.revision,
            input = excluded.input, due_at = excluded.due_at, email_enabled = excluded.email_enabled,
            deleted = excluded.deleted, updated_at = clock_timestamp()
          WHERE r.revision < excluded.revision RETURNING *`, parameters);
    if (row) return view(row);
    const latest = await one<ReminderRow>(this.pool, `SELECT * FROM hypercloud.reminders WHERE ${scoped}`, values(key));
    if (latest) return view(latest);
    throw existing ? HyperCloudMissing() : HyperCloudDenied();
  }

  async remove(key: Key) {
    const row = await one<{ id: string }>(this.pool, `UPDATE hypercloud.reminders SET deleted = true, updated_at = clock_timestamp(),
      revision = GREATEST(revision + 1, (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint)
      WHERE ${scoped} AND NOT deleted RETURNING id`, values(key));
    if (row) return;
    if (!await one(this.pool, `SELECT id FROM hypercloud.reminders WHERE ${scoped}`, values(key))) throw HyperCloudMissing();
  }

  async poll() {
    if (!this.send) return;
    for (let count = 0; count < 10; count++) {
      if (!await this.sendNext(this.send)) break;
    }
  }

  private async sendNext(send: HyperCloudEmailSender) {
    const claimId = randomUUID();
    // Commit the claim before SMTP. An abandoned claim remains indeterminate and is never resent automatically.
    const row = await one<ReminderRow & { recipient: string }>(this.pool, `WITH next AS (
      SELECT r.workspace_id, r.owner_id, r.id, u.email AS recipient
      FROM hypercloud.reminders r JOIN public.af_user u ON u.uuid = r.owner_id
      WHERE r.email_enabled AND NOT r.deleted AND r.email_sent_at IS NULL AND r.email_claim_id IS NULL
        AND r.due_at <= clock_timestamp() AND r.email_retry_at <= clock_timestamp()
        AND u.deleted_at IS NULL AND u.email IS NOT NULL AND u.email <> ''
        AND hypercloud.is_workspace_member(r.workspace_id, r.owner_id)
      ORDER BY r.due_at, r.id LIMIT 1 FOR UPDATE OF r SKIP LOCKED
    )
    UPDATE hypercloud.reminders r SET email_claim_id = $1, email_claimed_at = clock_timestamp(), email_attempts = r.email_attempts + 1
      FROM next WHERE (r.workspace_id, r.owner_id, r.id) = (next.workspace_id, next.owner_id, next.id)
      RETURNING r.*, next.recipient`, [claimId]);
    if (!row) return false;

    const claim = [row.workspace_id, row.owner_id, row.id, claimId];
    const claimed = 'workspace_id = $1 AND owner_id = $2 AND id = $3 AND email_claim_id = $4';
    try {
      if (!emailAddress.safeParse(row.recipient).success) throw { command: 'RCPT TO' };
      await send({ id: row.id, workspaceId: row.workspace_id, ownerId: row.owner_id, recipient: row.recipient, input: row.input });
    } catch (error) {
      if (hyperCloudCanRetryMail(error)) {
        const delay = Math.min(3600, 30 * 2 ** (row.email_attempts - 1));
        await this.pool.query(`UPDATE hypercloud.reminders SET email_claim_id = NULL, email_claimed_at = NULL,
          email_retry_at = clock_timestamp() + $5 * interval '1 second' WHERE ${claimed}`, [...claim, delay]);
        logHyperCloud('error', 'reminder_email_retry');
      } else {
        await this.pool.query(`UPDATE hypercloud.reminders SET email_uncertain = true WHERE ${claimed}`, claim);
        logHyperCloud('error', 'reminder_email_uncertain');
      }
      return true;
    }
    await this.pool.query(`UPDATE hypercloud.reminders SET email_sent_at = clock_timestamp(),
      email_claim_id = NULL, email_claimed_at = NULL WHERE ${claimed}`, claim);
    return true;
  }
}
