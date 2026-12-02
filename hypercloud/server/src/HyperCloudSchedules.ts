import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { HyperCloudConflict, HyperCloudDenied, HyperCloudMissing } from './HyperCloudAuth.js';
import { hyperCloudTransaction, one, scheduleView, workerRunView } from './HyperCloudDatabase.js';
import type { HyperCloudQuery, HyperCloudRunRow, HyperCloudScheduleRow, HyperCloudTransaction } from './HyperCloudDatabase.js';
import { enqueueHyperCloudRun, findHyperCloudBot, findHyperCloudRoom, isHyperCloudMember } from './HyperCloudRooms.js';
import type { HyperCloudConfig } from './HyperCloudConfig.js';
import type { HyperCloudScheduleInput, HyperCloudSchedulePatch } from './HyperCloudProtocol.js';
import { firstHyperCloudOccurrence, nextHyperCloudOccurrence, shouldFireHyperCloudOccurrence } from './HyperCloudTiming.js';

interface ScheduleActor {
  workspaceId: string;
  userId: string;
}
interface ScheduleKey extends ScheduleActor {
  scheduleId: string;
}

async function lockSchedule(db: HyperCloudQuery, key: ScheduleKey) {
  const schedule = await one<HyperCloudScheduleRow>(db, `SELECT * FROM hypercloud.schedules
    WHERE id = $1 AND workspace_id = $2 AND owner_id = $3 AND hypercloud.is_workspace_member(workspace_id, owner_id)
    FOR UPDATE`, [key.scheduleId, key.workspaceId, key.userId]);
  if (!schedule) throw HyperCloudMissing();
  return schedule;
}

async function roomBot(db: HyperCloudQuery, actor: ScheduleActor, target: { roomId: string; botId: string }) {
  const key = { ...actor, roomId: target.roomId };
  if (!await findHyperCloudRoom(db, key, 'write')) return undefined;
  return findHyperCloudBot(db, key, target.botId);
}

async function clock(db: HyperCloudQuery) {
  return (await one<{ now: Date }>(db, 'SELECT clock_timestamp() AS now'))!.now;
}

function scheduleFired(tx: HyperCloudTransaction, row: HyperCloudScheduleRow, runId: string) {
  tx.events.push({
    workspaceId: row.workspace_id, roomId: null, userId: row.owner_id,
    payload: { type: 'schedule_fired', workspaceId: row.workspace_id, scheduleId: row.id, runId },
  });
}

export class HyperCloudSchedules {
  private readonly offlineExpiryMs: number;
  private readonly misfireGraceMs: number;

  constructor(private readonly pool: Pool, config: HyperCloudConfig) {
    this.offlineExpiryMs = config.HYPERCLOUD_OFFLINE_EXPIRY_MS;
    this.misfireGraceMs = config.HYPERCLOUD_MISFIRE_GRACE_MS;
  }

  async list(actor: ScheduleActor) {
    const { rows } = await this.pool.query<HyperCloudScheduleRow>(`SELECT s.*, last_run.status AS last_run_status FROM hypercloud.schedules s
      LEFT JOIN LATERAL (SELECT status FROM hypercloud.runs WHERE schedule_id = s.id ORDER BY created_at DESC, id DESC LIMIT 1) last_run ON true
      WHERE s.workspace_id = $1 AND s.owner_id = $2 AND hypercloud.is_workspace_member(s.workspace_id, s.owner_id)
      ORDER BY s.created_at, s.id`, [actor.workspaceId, actor.userId]);
    return rows.map(scheduleView);
  }

  async create(actor: ScheduleActor, input: HyperCloudScheduleInput) {
    return hyperCloudTransaction(this.pool, async ({ db }) => {
      if (!await isHyperCloudMember(db, actor.workspaceId, actor.userId)) throw HyperCloudDenied();
      if (input.roomId && !await roomBot(db, actor, { roomId: input.roomId, botId: input.botId })) throw HyperCloudMissing();
      const next = firstHyperCloudOccurrence(input.trigger, await clock(db));
      const row = (await one<HyperCloudScheduleRow>(db, `INSERT INTO hypercloud.schedules
        (id, workspace_id, owner_id, room_id, name, bot_id, prompt, trigger, enabled, missed_run_policy, next_run_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`, [randomUUID(), actor.workspaceId, actor.userId,
        input.roomId, input.name, input.botId, input.prompt, input.trigger, input.enabled, input.missedRunPolicy, next]))!;
      return scheduleView(row);
    });
  }

  async update(key: ScheduleKey, patch: HyperCloudSchedulePatch) {
    return hyperCloudTransaction(this.pool, async ({ db }) => {
      const prior = await lockSchedule(db, key);
      const merged = { ...scheduleView(prior), ...patch };
      const targetChanged = patch.roomId !== undefined || patch.botId !== undefined;
      if (merged.roomId && (targetChanged || patch.enabled === true) &&
          !await roomBot(db, key, { roomId: merged.roomId, botId: merged.botId })) throw HyperCloudMissing();
      const next = patch.trigger ? firstHyperCloudOccurrence(merged.trigger, await clock(db)) : prior.next_run_at;
      const row = (await one<HyperCloudScheduleRow>(db, `UPDATE hypercloud.schedules SET
        room_id = $2, name = $3, bot_id = $4, prompt = $5, trigger = $6, enabled = $7,
        missed_run_policy = $8, next_run_at = $9, updated_at = clock_timestamp()
        WHERE id = $1 RETURNING *`, [prior.id, merged.roomId, merged.name, merged.botId, merged.prompt, merged.trigger,
        merged.enabled, merged.missedRunPolicy, next]))!;
      return scheduleView(row);
    });
  }

  async remove(key: ScheduleKey) {
    await hyperCloudTransaction(this.pool, async ({ db }) => {
      const row = await lockSchedule(db, key);
      await db.query('DELETE FROM hypercloud.schedules WHERE id = $1', [row.id]);
    });
  }

  async runNow(key: ScheduleKey, clientRequestId: string) {
    return hyperCloudTransaction(this.pool, async tx => {
      const row = await lockSchedule(tx.db, key);
      const bot = row.room_id ? await roomBot(tx.db, key, { roomId: row.room_id, botId: row.bot_id }) : undefined;
      if (row.room_id && !bot) throw HyperCloudMissing();
      const prior = await one<HyperCloudRunRow>(tx.db, `SELECT * FROM hypercloud.runs
        WHERE schedule_id = $1 AND client_request_id = $2`, [row.id, clientRequestId]);
      if (prior) return workerRunView(prior);
      const run = await enqueueHyperCloudRun(tx, {
        ...key, roomId: row.room_id, ownerId: row.owner_id, requestedBy: row.owner_id,
        botId: row.bot_id, prompt: row.prompt, scheduleId: row.id, clientRequestId, bot,
      }, this.offlineExpiryMs);
      scheduleFired(tx, row, run.id);
      return workerRunView(run);
    });
  }

  async poll() {
    for (let count = 0; count < 25; count++) {
      if (!await this.fireNext()) break;
    }
  }

  private async fireNext() {
    return hyperCloudTransaction(this.pool, async tx => {
      const row = await one<HyperCloudScheduleRow>(tx.db, `SELECT * FROM hypercloud.schedules
        WHERE enabled AND next_run_at <= now() ORDER BY next_run_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`);
      if (!row?.next_run_at) return false;
      const actor = { workspaceId: row.workspace_id, userId: row.owner_id };
      const member = await isHyperCloudMember(tx.db, actor.workspaceId, actor.userId);
      const bot = member && row.room_id ? await roomBot(tx.db, actor, { roomId: row.room_id, botId: row.bot_id }) : undefined;
      if (!member || (row.room_id && !bot)) {
        await tx.db.query('UPDATE hypercloud.schedules SET enabled = false, updated_at = clock_timestamp() WHERE id = $1', [row.id]);
        return true;
      }
      const now = await clock(tx.db);
      const due = row.next_run_at;
      const shouldFire = shouldFireHyperCloudOccurrence(row.missed_run_policy, due, now, this.misfireGraceMs);
      const next = nextHyperCloudOccurrence(row.trigger, due, now);
      await tx.db.query('UPDATE hypercloud.schedules SET next_run_at = $2, updated_at = clock_timestamp() WHERE id = $1', [row.id, next]);
      const prior = shouldFire
        ? await one(tx.db, 'SELECT id FROM hypercloud.runs WHERE schedule_id = $1 AND scheduled_for = $2', [row.id, due])
        : undefined;
      if (shouldFire && !prior) {
        const run = await enqueueHyperCloudRun(tx, {
          ...actor, roomId: row.room_id, ownerId: row.owner_id, requestedBy: row.owner_id,
          botId: row.bot_id, prompt: row.prompt, scheduleId: row.id, scheduledFor: due, bot,
        }, this.offlineExpiryMs);
        scheduleFired(tx, row, run.id);
      }
      return true;
    });
  }
}
