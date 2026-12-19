import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { HyperCloudConflict, HyperCloudMissing } from './HyperCloudAuth.js';
import {
  hyperCloudTransaction, liveRunSql, notifyHyperCloud, one, recordRunChange, workerRunView,
} from './HyperCloudDatabase.js';
import type { HyperCloudQuery, HyperCloudRunRow, HyperCloudTransaction } from './HyperCloudDatabase.js';
import { appendHyperCloudMessage, requireHyperCloudRoom } from './HyperCloudRooms.js';
import type { HyperCloudConfig } from './HyperCloudConfig.js';
import type { HyperCloudWsRequest } from './HyperCloudProtocol.js';

export const workerTtlMs = 20_000;
export interface HyperCloudWorkerSession {
  userId: string;
  workerId: string;
  sessionId: string;
}

type Report = Extract<HyperCloudWsRequest, { type: 'report_run' }>;
type Claim = Extract<HyperCloudWsRequest, { type: 'claim_run' }>;

const allowedRunSql = `hypercloud.is_workspace_member(r.workspace_id, r.owner_id)
  AND (r.room_id IS NULL OR (
    hypercloud.is_workspace_member(r.workspace_id, r.requested_by)
    AND EXISTS (SELECT 1 FROM hypercloud.participants p WHERE p.room_id = r.room_id AND p.user_id = r.owner_id)
    AND EXISTS (SELECT 1 FROM hypercloud.participants p WHERE p.room_id = r.room_id AND p.user_id = r.requested_by)
    AND EXISTS (SELECT 1 FROM hypercloud.contributions b WHERE b.id = r.contribution_id AND b.revoked_at IS NULL)
  ))`;

const workerParams = (worker: HyperCloudWorkerSession) => [worker.userId, worker.workerId, worker.sessionId];

async function requireSession(db: HyperCloudQuery, worker: HyperCloudWorkerSession) {
  const match = await one(db, `SELECT worker_id FROM hypercloud.workers
    WHERE user_id = $1 AND worker_id = $2 AND session_id = $3 AND alive_until > clock_timestamp() FOR UPDATE`,
  workerParams(worker));
  if (!match) throw HyperCloudConflict('worker_session_replaced');
}

async function lockRun(tx: HyperCloudTransaction, worker: HyperCloudWorkerSession, workspaceId: string, runId: string) {
  await requireSession(tx.db, worker);
  const values = [runId, workspaceId, worker.userId];
  const key = await one<{ room_id: string | null }>(tx.db,
    'SELECT room_id FROM hypercloud.runs WHERE id = $1 AND workspace_id = $2 AND owner_id = $3', values);
  if (!key) throw HyperCloudMissing();
  if (key.room_id) await requireHyperCloudRoom(tx.db, { workspaceId, roomId: key.room_id, userId: worker.userId }, 'write');
  const run = await one<HyperCloudRunRow>(tx.db, `SELECT r.* FROM hypercloud.runs r
    WHERE id = $1 AND workspace_id = $2 AND owner_id = $3 AND ${allowedRunSql} FOR UPDATE OF r`, values);
  if (!run) throw HyperCloudMissing();
  // Evaluate the time after acquiring the row lock as another replica might have been updating it.
  const { now } = (await one<{ now: Date }>(tx.db, 'SELECT clock_timestamp() AS now'))!;
  return { ...run, now };
}

function isLive(run: HyperCloudRunRow) {
  return ['queued', 'claimed', 'awaiting_owner_approval', 'running'].includes(run.status);
}

function requireLease(run: HyperCloudRunRow & { now: Date }, worker: HyperCloudWorkerSession, leaseToken: string) {
  if (run.worker_id !== worker.workerId || run.lease_token !== leaseToken) throw HyperCloudConflict('lease_lost');
  if (!run.lease_until || run.lease_until <= run.now) throw HyperCloudConflict('lease_lost');
}

export class HyperCloudWorkers {
  private readonly leaseMs: number;
  private readonly expiryMs: number;

  constructor(private readonly pool: Pool, config: HyperCloudConfig) {
    this.leaseMs = config.HYPERCLOUD_LEASE_MS;
    this.expiryMs = config.HYPERCLOUD_OFFLINE_EXPIRY_MS;
  }

  async register(worker: HyperCloudWorkerSession) {
    await hyperCloudTransaction(this.pool, async ({ db }) => {
      await db.query(`INSERT INTO hypercloud.workers (user_id, worker_id, session_id, alive_until)
      VALUES ($1,$2,$3,clock_timestamp() + $4 * interval '1 millisecond')
      ON CONFLICT (user_id, worker_id) DO UPDATE SET session_id = EXCLUDED.session_id, alive_until = EXCLUDED.alive_until`,
    [...workerParams(worker), workerTtlMs]);
      await notifyHyperCloud(db);
    });
  }

  async refresh(worker: HyperCloudWorkerSession) {
    const result = await this.pool.query(`UPDATE hypercloud.workers SET alive_until = clock_timestamp() + $4 * interval '1 millisecond'
      WHERE user_id = $1 AND worker_id = $2 AND session_id = $3 AND alive_until > clock_timestamp()`,
    [...workerParams(worker), workerTtlMs]);
    return result.rowCount === 1;
  }

  async disconnect(worker: HyperCloudWorkerSession) {
    await hyperCloudTransaction(this.pool, async ({ db }) => {
      const removed = await db.query('DELETE FROM hypercloud.workers WHERE user_id = $1 AND worker_id = $2 AND session_id = $3',
      workerParams(worker));
      if (removed.rowCount) await notifyHyperCloud(db);
    });
  }

  async list(worker: HyperCloudWorkerSession, workspaceId: string) {
    return hyperCloudTransaction(this.pool, async ({ db }) => {
      await requireSession(db, worker);
      const { rows } = await db.query<HyperCloudRunRow>(`SELECT r.* FROM hypercloud.runs r
        WHERE owner_id = $1 AND workspace_id = $2 AND ${liveRunSql} AND ${allowedRunSql}
          AND (lease_until > clock_timestamp() OR expires_at > clock_timestamp())
          AND (worker_id = $3 OR (started_at IS NULL AND (lease_until IS NULL OR lease_until <= clock_timestamp())))
        ORDER BY created_at, id LIMIT 100`, [worker.userId, workspaceId, worker.workerId]);
      return rows.map(workerRunView);
    });
  }

  async claim(worker: HyperCloudWorkerSession, input: Claim) {
    return hyperCloudTransaction(this.pool, async tx => {
      const row = await lockRun(tx, worker, input.workspaceId, input.runId);
      const active = row.lease_until !== null && row.lease_until > row.now;
      if (!isLive(row) || (!active && row.expires_at <= row.now)) throw HyperCloudConflict('run_unavailable');
      const sameWorker = row.worker_id === worker.workerId;
      if ((active && !sameWorker) ||
          (row.started_at && (!sameWorker || input.resumeLeaseToken !== row.lease_token))) {
        throw HyperCloudConflict('run_already_claimed');
      }
      const keepClaim = sameWorker && (active || row.started_at !== null);
      const updated = (await one<HyperCloudRunRow>(tx.db, `UPDATE hypercloud.runs
        SET worker_id = $2, lease_token = $3, lease_until = clock_timestamp() + $4 * interval '1 millisecond',
          expires_at = GREATEST(expires_at, clock_timestamp() + $4 * interval '1 millisecond' + $5 * interval '1 millisecond'),
          status = $6, progress = $7, updated_at = clock_timestamp() WHERE id = $1 RETURNING *`,
      [row.id, worker.workerId, keepClaim ? row.lease_token : randomUUID(), this.leaseMs, this.expiryMs,
        keepClaim ? row.status : 'claimed', keepClaim ? row.progress : null]))!;
      if (!keepClaim) recordRunChange(tx, updated);
      return {
        run: workerRunView(updated), prompt: updated.prompt, capabilities: updated.capabilities,
        leaseToken: updated.lease_token!, leaseUntil: updated.lease_until!.toISOString(), started: updated.started_at !== null,
      };
    });
  }

  async heartbeat(worker: HyperCloudWorkerSession, input: Extract<HyperCloudWsRequest, { type: 'heartbeat' }>) {
    return hyperCloudTransaction(this.pool, async tx => {
      const run = await lockRun(tx, worker, input.workspaceId, input.runId);
      requireLease(run, worker, input.leaseToken);
      const row = (await one<HyperCloudRunRow>(tx.db, `UPDATE hypercloud.runs
        SET lease_until = clock_timestamp() + $2 * interval '1 millisecond',
          expires_at = GREATEST(expires_at, clock_timestamp() + $2 * interval '1 millisecond' + $3 * interval '1 millisecond')
        WHERE id = $1 RETURNING *`, [run.id, this.leaseMs, this.expiryMs]))!;
      return row.lease_until!.toISOString();
    });
  }

  async report(worker: HyperCloudWorkerSession, input: Report) {
    return hyperCloudTransaction(this.pool, async tx => {
      const run = await lockRun(tx, worker, input.workspaceId, input.runId);
      if (!isLive(run) && run.worker_id === worker.workerId && run.lease_token === input.leaseToken && run.status === input.status) {
        return workerRunView(run);
      }
      requireLease(run, worker, input.leaseToken);
      if (input.status === 'succeeded' && run.status !== 'running') throw HyperCloudConflict('run_not_running');
      if (input.status === 'succeeded' && run.room_id && !input.result) throw HyperCloudConflict('shared_run_result_required');
      if (input.result !== undefined && (input.status !== 'succeeded' || !run.room_id)) {
        throw HyperCloudConflict('result_requires_shared_success');
      }
      const terminal = ['succeeded', 'failed', 'cancelled'].includes(input.status);
      const progress = input.progress ?? run.progress;
      if (input.status === run.status && progress === run.progress) return workerRunView(run);
      const updated = (await one<HyperCloudRunRow>(tx.db, `UPDATE hypercloud.runs
        SET status = $2, progress = $3, updated_at = clock_timestamp(),
          started_at = CASE WHEN $2 = 'running' THEN COALESCE(started_at, clock_timestamp()) ELSE started_at END,
          lease_until = CASE WHEN $4 THEN NULL ELSE lease_until END
        WHERE id = $1 RETURNING *`, [run.id, input.status, progress, terminal]))!;
      if (run.room_id && input.result) {
        let replyToSeq: number | undefined;
        if (run.trigger_seq !== null) {
          const trigger = await one<{ seq: string; reply_to_seq: string | null }>(tx.db,
            'SELECT seq, reply_to_seq FROM hypercloud.messages WHERE room_id = $1 AND seq = $2',
            [run.room_id, run.trigger_seq]);
          if (trigger?.reply_to_seq != null) replyToSeq = Number(trigger.reply_to_seq);
        }
        await appendHyperCloudMessage(tx, {
          workspaceId: run.workspace_id, roomId: run.room_id, authorId: run.owner_id,
          text: input.result, run, replyToSeq,
        });
      }
      recordRunChange(tx, updated);
      return workerRunView(updated);
    });
  }

  async expire() {
    await hyperCloudTransaction(this.pool, async tx => {
      const { rows } = await tx.db.query<HyperCloudRunRow>(`WITH due AS (
        SELECT r.id, CASE WHEN NOT (${allowedRunSql}) THEN 'cancelled' ELSE 'expired' END AS next_status
        FROM hypercloud.runs r WHERE ${liveRunSql}
          AND (NOT (${allowedRunSql}) OR (r.expires_at <= clock_timestamp() AND
            (r.lease_until IS NULL OR r.lease_until <= clock_timestamp())))
        ORDER BY r.expires_at, r.id LIMIT 50 FOR UPDATE OF r SKIP LOCKED
      ) UPDATE hypercloud.runs r SET status = due.next_status, lease_until = NULL, updated_at = clock_timestamp()
        FROM due WHERE r.id = due.id RETURNING r.*`);
      for (const row of rows) recordRunChange(tx, row);
    });
  }
}
