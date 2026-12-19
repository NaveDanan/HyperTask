import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { z } from 'zod';
import { HyperCloudConflict, HyperCloudDenied, HyperCloudMissing } from './HyperCloudAuth.js';
import {
  botView, hyperCloudTransaction, liveRunSql, messageView, one, recordRunChange, roomView, runView,
} from './HyperCloudDatabase.js';
import type {
  HyperCloudBotRow, HyperCloudMessageRow, HyperCloudQuery, HyperCloudRoomRow, HyperCloudRunRow, HyperCloudTransaction,
} from './HyperCloudDatabase.js';
import type { HyperCloudMessageKind, HyperCloudMessageReaction, HyperCloudRest } from './HyperCloudProtocol.js';

export interface HyperCloudRoomKey {
  workspaceId: string;
  roomId: string;
}
interface RoomActor extends HyperCloudRoomKey {
  userId: string;
}

export async function isHyperCloudMember(db: HyperCloudQuery, workspaceId: string, userId: string) {
  return (await one<{ member: boolean }>(db, 'SELECT hypercloud.is_workspace_member($1, $2) AS member',
    [workspaceId, userId]))!.member;
}

export async function findHyperCloudRoom(db: HyperCloudQuery, key: RoomActor, lock?: 'read' | 'write') {
  if (lock) {
    const locked = await one(db, `SELECT id FROM hypercloud.rooms WHERE id = $1 AND workspace_id = $2
      FOR ${lock === 'write' ? 'UPDATE' : 'SHARE'}`, [key.roomId, key.workspaceId]);
    if (!locked) return undefined;
  }
  return one<HyperCloudRoomRow>(db, `SELECT r.*, p.role FROM hypercloud.rooms r
    JOIN hypercloud.participants p ON p.room_id = r.id
    WHERE r.id = $1 AND r.workspace_id = $2 AND p.user_id = $3
      AND hypercloud.is_workspace_member(r.workspace_id, p.user_id)`,
  [key.roomId, key.workspaceId, key.userId]);
}

export async function requireHyperCloudRoom(db: HyperCloudQuery, key: RoomActor, lock?: 'read' | 'write') {
  const room = await findHyperCloudRoom(db, key, lock);
  if (!room) throw HyperCloudMissing();
  return room;
}

export async function listHyperCloudBots(db: HyperCloudQuery, key: HyperCloudRoomKey) {
  const result = await db.query<HyperCloudBotRow>(`SELECT b.*, EXISTS (
    SELECT 1 FROM hypercloud.workers w WHERE w.user_id = b.owner_id AND w.alive_until > clock_timestamp()
    ) AS available FROM hypercloud.contributions b
    WHERE b.room_id = $1 AND b.revoked_at IS NULL AND hypercloud.is_workspace_member($2, b.owner_id)
    ORDER BY b.display_name, b.id`, [key.roomId, key.workspaceId]);
  return result.rows.map(botView);
}

export async function findHyperCloudBot(db: HyperCloudQuery, key: RoomActor, botId: string) {
  return one<HyperCloudBotRow>(db, `SELECT b.* FROM hypercloud.contributions b
    WHERE b.room_id = $1 AND b.owner_id = $2 AND b.bot_id = $3 AND b.revoked_at IS NULL`,
  [key.roomId, key.userId, botId]);
}

async function requireMainBotEnabled(db: HyperCloudQuery, roomId: string) {
  const channel = await one<{ main_bot_enabled: boolean }>(db,
    'SELECT main_bot_enabled FROM hypercloud.project_channels WHERE room_id = $1', [roomId]);
  if (channel && !channel.main_bot_enabled) throw HyperCloudConflict('main_bot_disabled');
}

export async function loadHyperCloudReactions(
  db: HyperCloudQuery,
  roomId: string,
  seqs: string[],
): Promise<Map<string, HyperCloudMessageReaction[]>> {
  const bySeq = new Map<string, HyperCloudMessageReaction[]>();
  if (seqs.length === 0) return bySeq;
  const { rows } = await db.query<{ seq: string; emoji: string; user_id: string }>(`SELECT seq::text AS seq, emoji, user_id
    FROM hypercloud.message_reactions
    WHERE room_id = $1 AND seq = ANY($2::bigint[])
    ORDER BY seq, emoji, created_at, user_id`, [roomId, seqs]);
  const grouped = new Map<string, Map<string, string[]>>();
  for (const row of rows) {
    let emojiMap = grouped.get(row.seq);
    if (!emojiMap) {
      emojiMap = new Map();
      grouped.set(row.seq, emojiMap);
    }
    let userIds = emojiMap.get(row.emoji);
    if (!userIds) {
      userIds = [];
      emojiMap.set(row.emoji, userIds);
    }
    userIds.push(row.user_id);
  }
  for (const [seq, emojiMap] of grouped) {
    bySeq.set(seq, [...emojiMap.entries()].map(([emoji, userIds]) => ({ emoji, userIds })));
  }
  return bySeq;
}

export async function resolveHyperCloudThreadRoot(
  db: HyperCloudQuery,
  roomId: string,
  seq: number,
): Promise<number | null> {
  // Each reply must refer to an earlier message, so legacy chains can be
  // followed to the root without a depth limit or the risk of cycling.
  const row = await one<{ root_seq: string }>(db, `WITH RECURSIVE chain(seq, reply_to_seq) AS (
    SELECT seq, reply_to_seq FROM hypercloud.messages WHERE room_id = $1 AND seq = $2
    UNION ALL
    SELECT m.seq, m.reply_to_seq
    FROM chain c
    JOIN hypercloud.messages m ON m.room_id = $1 AND m.seq = c.reply_to_seq
    WHERE m.seq < c.seq
  )
  SELECT seq::text AS root_seq FROM chain WHERE reply_to_seq IS NULL`, [roomId, seq]);
  return row ? Number(row.root_seq) : null;
}

export async function readHyperCloudHistory(db: HyperCloudQuery, roomId: string, query: z.output<typeof HyperCloudRest.history>) {
  const before = query.beforeSeq !== undefined;
  const { rows } = await db.query<HyperCloudMessageRow>(`SELECT * FROM hypercloud.messages
    WHERE room_id = $1 AND seq ${before ? '<' : '>'} $2 ORDER BY seq ${before ? 'DESC' : 'ASC'} LIMIT $3`,
  [roomId, query.beforeSeq ?? query.afterSeq ?? 0, query.limit + 1]);
  const page = before ? rows.slice(0, query.limit).reverse() : rows.slice(0, query.limit);
  const reactions = await loadHyperCloudReactions(db, roomId, page.map(row => row.seq));
  return {
    messages: page.map(row => messageView(row, reactions.get(row.seq) ?? [])),
    hasMore: rows.length > query.limit,
  };
}

interface NewRun {
  workspaceId: string;
  roomId: string | null;
  ownerId: string;
  requestedBy: string;
  botId: string;
  prompt: string;
  bot?: HyperCloudBotRow;
  triggerSeq?: string;
  scheduleId?: string;
  scheduledFor?: Date;
  clientRequestId?: string;
}

export async function enqueueHyperCloudRun(tx: HyperCloudTransaction, run: NewRun, expiryMs: number) {
  const row = (await one<HyperCloudRunRow>(tx.db, `INSERT INTO hypercloud.runs
    (id, workspace_id, room_id, owner_id, requested_by, contribution_id, bot_id, display_name, capabilities, prompt,
    trigger_seq, schedule_id, scheduled_for, client_request_id, expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,clock_timestamp() + $15 * interval '1 millisecond')
    RETURNING *`, [randomUUID(), run.workspaceId, run.roomId, run.ownerId, run.requestedBy, run.bot?.id ?? null,
    run.botId, run.bot?.display_name ?? run.botId, run.bot?.capabilities ?? null, run.prompt, run.triggerSeq ?? null,
    run.scheduleId ?? null, run.scheduledFor ?? null, run.clientRequestId ?? null, expiryMs]))!;
  recordRunChange(tx, row);
  return row;
}

export async function appendHyperCloudMessage(tx: HyperCloudTransaction, message: {
  workspaceId: string;
  roomId: string; authorId: string; text: string; clientRequestId?: string; mentionId?: string; run?: HyperCloudRunRow;
  replyToSeq?: number; messageKind?: HyperCloudMessageKind; metadata?: Record<string, unknown> | null;
}) {
  const { db } = tx;
  const { seq } = (await one<{ seq: string }>(db,
    'UPDATE hypercloud.rooms SET seq = seq + 1 WHERE id = $1 RETURNING seq', [message.roomId]))!;
  const row = (await one<HyperCloudMessageRow>(db, `INSERT INTO hypercloud.messages
    (room_id, seq, author_id, text, client_request_id, mention_id, bot_id, display_name, run_id, reply_to_seq, message_kind, metadata)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
  [message.roomId, seq, message.authorId, message.text, message.clientRequestId ?? null, message.mentionId ?? null,
    message.run?.bot_id ?? null, message.run?.display_name ?? null, message.run?.id ?? null,
    message.replyToSeq ?? null, message.messageKind ?? 'chat', message.metadata ?? null]))!;
  tx.notify(message.workspaceId, message.roomId, Number(seq));
  return row;
}

export class HyperCloudRooms {
  constructor(private readonly pool: Pool, private readonly offlineExpiryMs: number) {}

  async list(workspaceId: string, userId: string) {
    const { rows } = await this.pool.query<HyperCloudRoomRow>(`SELECT r.* FROM hypercloud.rooms r
      JOIN hypercloud.participants p ON r.id = p.room_id
      WHERE r.workspace_id = $1 AND p.user_id = $2 AND hypercloud.is_workspace_member($1, $2)
      ORDER BY r.created_at, r.id`, [workspaceId, userId]);
    return rows.map(roomView);
  }

  async members(workspaceId: string, userId: string) {
    if (!await isHyperCloudMember(this.pool, workspaceId, userId)) throw HyperCloudDenied();
    const { rows } = await this.pool.query<{ userId: string; name: string; email: string }>(`SELECT u.uuid AS "userId", COALESCE(u.name, '') AS name,
      COALESCE(u.email, '') AS email FROM public.af_workspace_member m JOIN public.af_user u ON u.uid = m.uid
      WHERE m.workspace_id = $1 AND u.deleted_at IS NULL ORDER BY name, email, u.uuid`, [workspaceId]);
    return rows;
  }

  async create(workspaceId: string, userId: string, name: string) {
    return hyperCloudTransaction(this.pool, async ({ db, notify }) => {
      if (!await isHyperCloudMember(db, workspaceId, userId)) throw HyperCloudDenied();
      const room = (await one<HyperCloudRoomRow>(db, `INSERT INTO hypercloud.rooms (id, workspace_id, name)
        VALUES ($1, $2, $3) RETURNING *`, [randomUUID(), workspaceId, name]))!;
      await db.query("INSERT INTO hypercloud.participants (room_id, user_id, role) VALUES ($1,$2,'owner')", [room.id, userId]);
      notify(workspaceId, room.id);
      return roomView(room);
    });
  }

  async detail(key: RoomActor) {
    return hyperCloudTransaction(this.pool, async ({ db }) => {
      const room = await requireHyperCloudRoom(db, key, 'read');
      const { rows } = await db.query<{ userId: string; role: 'owner' | 'member' }>(`SELECT user_id AS "userId", role
        FROM hypercloud.participants WHERE room_id = $1 AND hypercloud.is_workspace_member($2, user_id)
        ORDER BY role DESC, user_id`, [key.roomId, key.workspaceId]);
      const bots = await listHyperCloudBots(db, key);
      return { ...roomView(room), currentSeq: Number(room.seq), participants: rows, bots };
    });
  }

  async grant(key: RoomActor, userId: string) {
    return hyperCloudTransaction(this.pool, async ({ db, events }) => {
      const room = await requireHyperCloudRoom(db, key, 'write');
      if (room.role !== 'owner') throw HyperCloudDenied();
      if (room.project_id) throw HyperCloudConflict('manage_project_contacts');
      if (!await isHyperCloudMember(db, key.workspaceId, userId)) throw HyperCloudMissing();
      const row = await one<{ role: 'owner' | 'member' }>(db,
        `SELECT role FROM hypercloud.participants WHERE room_id = $1 AND user_id = $2`, [key.roomId, userId]);
      if (row) return { userId, role: row.role };
      await db.query("INSERT INTO hypercloud.participants (room_id, user_id, role) VALUES ($1,$2,'member')", [key.roomId, userId]);
      events.push({ workspaceId: key.workspaceId, roomId: null, userId, payload: { type: 'rooms_changed', workspaceId: key.workspaceId } });
      events.push({ ...key, userId: null, payload: { type: 'participants_changed', workspaceId: key.workspaceId, roomId: key.roomId } });
      return { userId, role: 'member' as const };
    });
  }

  async remove(key: RoomActor, userId: string) {
    return hyperCloudTransaction(this.pool, async tx => {
      const room = await requireHyperCloudRoom(tx.db, key, 'write');
      if (room.role !== 'owner') throw HyperCloudDenied();
      if (room.project_id) throw HyperCloudConflict('manage_project_contacts');
      if (userId === key.userId) throw HyperCloudConflict('cannot_remove_owner');
      await tx.db.query('DELETE FROM hypercloud.participants WHERE room_id = $1 AND user_id = $2', [key.roomId, userId]);
      await tx.db.query(`UPDATE hypercloud.contributions SET revoked_at = clock_timestamp()
        WHERE room_id = $1 AND owner_id = $2 AND revoked_at IS NULL`, [key.roomId, userId]);
      tx.events.push({ ...key, userId: null, payload: { type: 'participants_changed', workspaceId: key.workspaceId, roomId: key.roomId } });
      tx.events.push({ workspaceId: key.workspaceId, roomId: null, userId, payload: { type: 'rooms_changed', workspaceId: key.workspaceId } });
      const { rows } = await tx.db.query<HyperCloudRunRow>(`UPDATE hypercloud.runs
        SET status = 'cancelled', updated_at = clock_timestamp(), lease_until = NULL
        WHERE room_id = $1 AND (owner_id = $2 OR requested_by = $2) AND ${liveRunSql} RETURNING *`, [key.roomId, userId]);
      for (const row of rows) recordRunChange(tx, row);
    });
  }

  async contribute(key: RoomActor, input: z.output<typeof HyperCloudRest.contribute>) {
    return hyperCloudTransaction(this.pool, async ({ db, notify }) => {
      await requireHyperCloudRoom(db, key, 'write');
      const isMainBot = input.isMainBot ?? false;
      if (isMainBot) await requireMainBotEnabled(db, key.roomId);
      const existing = await findHyperCloudBot(db, key, input.botId);
      if (existing && (existing.display_name !== input.displayName ||
          JSON.stringify(existing.capabilities) !== JSON.stringify(input.capabilities) ||
          (input.isMainBot !== undefined && Boolean(existing.is_main_bot) !== input.isMainBot))) {
        throw HyperCloudConflict('revoke_contribution_before_changing_it');
      }
      if (!existing) {
        await db.query(`INSERT INTO hypercloud.contributions (id, room_id, owner_id, bot_id, display_name, capabilities, is_main_bot)
          VALUES ($1,$2,$3,$4,$5,$6,$7)`, [randomUUID(), key.roomId, key.userId, input.botId, input.displayName, input.capabilities, isMainBot]);
        notify(key.workspaceId, key.roomId);
      }
      return (await listHyperCloudBots(db, key)).find(bot => bot.ownerId === key.userId && bot.botId === input.botId)!;
    });
  }

  async revoke(key: RoomActor, contributionId: string) {
    return hyperCloudTransaction(this.pool, async tx => {
      await requireHyperCloudRoom(tx.db, key, 'write');
      const existing = await one(tx.db, `UPDATE hypercloud.contributions SET revoked_at = COALESCE(revoked_at, clock_timestamp())
        WHERE id = $1 AND room_id = $2 AND owner_id = $3 RETURNING id`, [contributionId, key.roomId, key.userId]);
      if (!existing) throw HyperCloudMissing();
      tx.notify(key.workspaceId, key.roomId);
      const { rows } = await tx.db.query<HyperCloudRunRow>(`UPDATE hypercloud.runs
        SET status = 'cancelled', updated_at = clock_timestamp(), lease_until = NULL
        WHERE contribution_id = $1 AND ${liveRunSql} RETURNING *`, [contributionId]);
      for (const row of rows) recordRunChange(tx, row);
    });
  }

  async history(key: RoomActor, query: z.output<typeof HyperCloudRest.history>) {
    return hyperCloudTransaction(this.pool, async ({ db }) => {
      await requireHyperCloudRoom(db, key, 'read');
      return readHyperCloudHistory(db, key.roomId, query);
    });
  }

  async recentRuns(key: RoomActor) {
    return hyperCloudTransaction(this.pool, async ({ db }) => {
      await requireHyperCloudRoom(db, key, 'read');
      const { rows } = await db.query<HyperCloudRunRow>(`SELECT * FROM hypercloud.runs
        WHERE room_id = $1 ORDER BY created_at DESC, id LIMIT 100`, [key.roomId]);
      return rows.map(runView);
    });
  }

  async post(key: RoomActor, input: z.output<typeof HyperCloudRest.sendMessage>) {
    return hyperCloudTransaction(this.pool, async tx => {
      await requireHyperCloudRoom(tx.db, key, 'write');
      const existing = await one<HyperCloudMessageRow>(tx.db, `SELECT * FROM hypercloud.messages
        WHERE room_id = $1 AND author_id = $2 AND client_request_id = $3`, [key.roomId, key.userId, input.clientRequestId]);
      if (existing) {
        const existingReply = existing.reply_to_seq == null ? null : Number(existing.reply_to_seq);
        let expectedReply: number | null = input.replyToSeq ?? null;
        if (expectedReply !== null && existingReply !== expectedReply) {
          const root = await resolveHyperCloudThreadRoot(tx.db, key.roomId, expectedReply);
          if (root !== null) expectedReply = root;
        }
        if (existing.text !== input.text || existing.mention_id !== (input.mentionContributionId ?? null) ||
            existingReply !== expectedReply) {
          throw HyperCloudConflict('client_request_id_reused');
        }
        const run = await one<HyperCloudRunRow>(tx.db, `SELECT * FROM hypercloud.runs WHERE room_id = $1 AND trigger_seq = $2`,
          [key.roomId, existing.seq]);
        const reactions = await loadHyperCloudReactions(tx.db, key.roomId, [existing.seq]);
        return { message: messageView(existing, reactions.get(existing.seq) ?? []), run: run ? runView(run) : null };
      }
      let replyToSeq: number | undefined;
      if (input.replyToSeq !== undefined) {
        const root = await resolveHyperCloudThreadRoot(tx.db, key.roomId, input.replyToSeq);
        if (root === null) throw HyperCloudMissing();
        replyToSeq = root;
      }
      const bot = input.mentionContributionId
        ? await one<HyperCloudBotRow>(tx.db, `SELECT b.* FROM hypercloud.contributions b
          WHERE b.id = $1 AND b.room_id = $2 AND b.revoked_at IS NULL AND hypercloud.is_workspace_member($3, b.owner_id)`,
        [input.mentionContributionId, key.roomId, key.workspaceId])
        : undefined;
      if (input.mentionContributionId && !bot) throw HyperCloudMissing();
      if (bot?.is_main_bot) await requireMainBotEnabled(tx.db, key.roomId);
      const message = await appendHyperCloudMessage(tx, {
        ...key, authorId: key.userId, text: input.text, clientRequestId: input.clientRequestId,
        mentionId: input.mentionContributionId, replyToSeq,
      });
      const run = bot ? await enqueueHyperCloudRun(tx, {
        ...key, ownerId: bot.owner_id, requestedBy: key.userId, botId: bot.bot_id, prompt: input.text, bot, triggerSeq: message.seq,
      }, this.offlineExpiryMs) : null;
      return { message: messageView(message, []), run: run ? runView(run) : null };
    });
  }

  async toggleReaction(key: RoomActor, seq: number, emoji: string): Promise<HyperCloudMessageReaction[]> {
    return hyperCloudTransaction(this.pool, async tx => {
      await requireHyperCloudRoom(tx.db, key, 'write');
      const exists = await one<{ seq: string }>(tx.db,
        'SELECT seq FROM hypercloud.messages WHERE room_id = $1 AND seq = $2', [key.roomId, seq]);
      if (!exists) throw HyperCloudMissing();
      const removed = await tx.db.query(
        'DELETE FROM hypercloud.message_reactions WHERE room_id = $1 AND seq = $2 AND user_id = $3 AND emoji = $4 RETURNING emoji',
        [key.roomId, seq, key.userId, emoji],
      );
      if ((removed.rowCount ?? removed.rows.length) === 0) {
        await tx.db.query(
          'INSERT INTO hypercloud.message_reactions (room_id, seq, user_id, emoji) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
          [key.roomId, seq, key.userId, emoji],
        );
      }
      const reactions = (await loadHyperCloudReactions(tx.db, key.roomId, [String(seq)])).get(String(seq)) ?? [];
      tx.events.push({
        workspaceId: key.workspaceId, roomId: key.roomId, userId: null,
        payload: { type: 'message_reaction_changed', workspaceId: key.workspaceId, roomId: key.roomId, seq, reactions },
      });
      return reactions;
    });
  }
}
