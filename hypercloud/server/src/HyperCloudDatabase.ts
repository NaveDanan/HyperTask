import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import type { HyperCloudConfig } from './HyperCloudConfig.js';
import { logHyperCloud } from './HyperCloudConfig.js';
import type {
  HyperCloudEvent, HyperCloudMessageKind, HyperCloudMessageReaction, HyperCloudRunStatus,
  HyperCloudWorkerRun, HyperCloudMessage, HyperCloudScheduleInput,
} from './HyperCloudProtocol.js';

export function hyperCloudConnection(config: HyperCloudConfig) {
  return {
    host: config.PGHOST, port: config.PGPORT, user: config.PGUSER, database: config.PGDATABASE,
    password: config.POSTGRES_PASSWORD, connectionTimeoutMillis: 3500,
    statement_timeout: 6000, idle_in_transaction_session_timeout: 10_000,
  };
}

export function openHyperCloudPool(config: HyperCloudConfig) {
  const pool = new pg.Pool({ ...hyperCloudConnection(config), max: 16 });
  pool.on('error', () => logHyperCloud('error', 'database_connection_error'));
  return pool;
}

export const hyperCloudChannel = 'hypercloud_changed';

export async function notifyHyperCloud(db: PoolClient, workspaceId?: string, roomId?: string | null, seq?: number) {
  await db.query('SELECT pg_notify($1, $2)', [hyperCloudChannel, JSON.stringify({ workspaceId, roomId, seq })]);
}

export type HyperCloudQuery = Pool | PoolClient;

export async function migrateHyperCloud(pool: Pool) {
  const path = new URL('./migrations/', import.meta.url);
  const versions = (await readdir(path)).filter(name => /^\d{3}_[a-z0-9_]+\.sql$/.test(name)).sort();
  if (versions.length === 0) throw new Error('Missing database migrations');
  await hyperCloudTransaction(pool, async ({ db }) => {
    await db.query('SELECT pg_advisory_xact_lock(1749260524, 1)');
    await db.query(`CREATE SCHEMA IF NOT EXISTS hypercloud;
      CREATE TABLE IF NOT EXISTS hypercloud.migrations (
        version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
      )`);
    const applied = await db.query<{ version: string }>('SELECT version FROM hypercloud.migrations');
    if (applied.rows.some(row => !versions.includes(row.version))) throw new Error('Database schema is newer than this server');
    const installed = new Set(applied.rows.map(row => row.version));
    for (const version of versions) {
      if (installed.has(version)) continue;
      await db.query(await readFile(new URL(version, path), 'utf8'));
      await db.query('INSERT INTO hypercloud.migrations (version) VALUES ($1)', [version]);
    }
  });
}

interface PendingEvent {
  workspaceId: string;
  roomId: string | null;
  userId: string | null;
  payload: HyperCloudEvent;
}

interface Notice { workspaceId: string; roomId: string | null; seq?: number }

function txNotification(notifications: Map<string, Notice>, workspaceId: string, roomId: string | null, seq?: number) {
  const key = roomId ? 'room:' + roomId : 'workspace:' + workspaceId;
  if (seq !== undefined || !notifications.has(key)) notifications.set(key, { workspaceId, roomId, seq });
}

export interface HyperCloudTransaction {
  db: PoolClient;
  events: PendingEvent[];
  notify: (workspaceId: string, roomId: string | null, seq?: number) => void;
}

export async function hyperCloudTransaction<T>(pool: Pool, action: (tx: HyperCloudTransaction) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  const events: PendingEvent[] = [];
  const notifications = new Map<string, Notice>();
  let releaseError: Error | undefined;
  try {
    await db.query('BEGIN');
    const result = await action({ db, events, notify: (workspaceId, roomId, seq) => txNotification(notifications, workspaceId, roomId, seq) });
    if (events.length) {
      // Assign IDs immediately before commit so another transaction cannot commit a higher ID first.
      await db.query('SELECT pg_advisory_xact_lock(1749260524, 2)');
      await db.query(`INSERT INTO hypercloud.events (workspace_id, room_id, user_id, payload)
        SELECT workspace_id, room_id, user_id, payload FROM jsonb_to_recordset($1)
        AS event(workspace_id uuid, room_id uuid, user_id uuid, payload jsonb)`,
      [JSON.stringify(events.map(event => ({
        workspace_id: event.workspaceId, room_id: event.roomId, user_id: event.userId, payload: event.payload,
      })))]);
    }
    for (const event of events) txNotification(notifications, event.workspaceId, event.roomId);
    for (const notice of notifications.values()) await notifyHyperCloud(db, notice.workspaceId, notice.roomId, notice.seq);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await db.query('ROLLBACK');
    } catch (rollbackError) {
      releaseError = rollbackError instanceof Error ? rollbackError : new Error('Rollback failed');
    }
    throw error;
  } finally {
    db.release(releaseError);
  }
}

export async function one<T extends QueryResultRow>(db: HyperCloudQuery, sql: string, values: unknown[] = []) {
  return (await db.query<T>(sql, values)).rows[0];
}

export interface HyperCloudRoomRow {
  id: string;
  workspace_id: string;
  name: string;
  seq: string;
  created_at: Date;
  role: 'owner' | 'member';
  project_id?: string | null;
}

export interface HyperCloudMessageRow {
  room_id: string;
  seq: string;
  author_id: string;
  bot_id: string | null;
  display_name: string | null;
  run_id: string | null;
  text: string;
  created_at: Date;
  mention_id: string | null;
  client_request_id: string | null;
  reply_to_seq?: string | null;
  message_kind?: HyperCloudMessageKind;
  metadata?: Record<string, unknown> | null;
}
export interface HyperCloudBotRow {
  id: string;
  owner_id: string;
  bot_id: string;
  display_name: string;
  capabilities: string[];
  available: boolean;
  is_main_bot?: boolean;
}
export interface HyperCloudRunRow {
  id: string;
  workspace_id: string;
  room_id: string | null;
  owner_id: string;
  requested_by: string;
  contribution_id: string | null;
  bot_id: string;
  display_name: string;
  capabilities: string[] | null;
  prompt: string;
  trigger_seq: string | null;
  schedule_id: string | null;
  status: HyperCloudRunStatus;
  progress: number | null;
  worker_id: string | null;
  lease_token: string | null;
  lease_until: Date | null;
  started_at: Date | null;
  expires_at: Date;
  created_at: Date;
  updated_at: Date;
}
export interface HyperCloudScheduleRow {
  id: string;
  workspace_id: string;
  room_id: string | null;
  owner_id: string;
  name: string;
  bot_id: string;
  prompt: string;
  trigger: HyperCloudScheduleInput['trigger'];
  enabled: boolean;
  missed_run_policy: HyperCloudScheduleInput['missedRunPolicy'];
  next_run_at: Date | null;
  last_run_status?: HyperCloudRunStatus | null;
  created_at: Date;
  updated_at: Date;
}

export const liveRunSql = "status IN ('queued', 'claimed', 'awaiting_owner_approval', 'running')";

export function roomView(row: HyperCloudRoomRow) {
  return {
    id: row.id, workspaceId: row.workspace_id, name: row.name,
    createdAt: row.created_at.toISOString(), projectId: row.project_id ?? null,
  };
}

export function messageView(row: HyperCloudMessageRow, reactions: HyperCloudMessageReaction[] = []): HyperCloudMessage {
  return {
    roomId: row.room_id, seq: Number(row.seq), text: row.text, createdAt: row.created_at.toISOString(), runId: row.run_id,
    clientRequestId: row.client_request_id,
    replyToSeq: row.reply_to_seq == null ? null : Number(row.reply_to_seq),
    messageKind: row.message_kind ?? 'chat',
    metadata: row.metadata ?? null,
    reactions,
    author: row.bot_id === null
      ? { kind: 'user', userId: row.author_id }
      : { kind: 'bot', botId: row.bot_id, ownerId: row.author_id, displayName: row.display_name! },
  };
}

export function botView(row: HyperCloudBotRow) {
  return {
    id: row.id, ownerId: row.owner_id, botId: row.bot_id, displayName: row.display_name,
    capabilities: row.capabilities, available: row.available, isMainBot: Boolean(row.is_main_bot),
  };
}

export function runView(row: HyperCloudRunRow) {
  return {
    id: row.id, workspaceId: row.workspace_id, roomId: row.room_id, ownerId: row.owner_id, requestedBy: row.requested_by,
    botId: row.bot_id, displayName: row.display_name, triggerSeq: row.trigger_seq === null ? null : Number(row.trigger_seq),
    status: row.status, progress: row.progress, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
  };
}

export function workerRunView(row: HyperCloudRunRow): HyperCloudWorkerRun {
  return { ...runView(row), scheduleId: row.schedule_id };
}

export function scheduleView(row: HyperCloudScheduleRow) {
  return {
    id: row.id, workspaceId: row.workspace_id, roomId: row.room_id, name: row.name, botId: row.bot_id, prompt: row.prompt,
    trigger: row.trigger, enabled: row.enabled, missedRunPolicy: row.missed_run_policy,
    lastRunStatus: row.last_run_status ?? null,
    nextRunAt: row.next_run_at?.toISOString() ?? null, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
  };
}

export function recordRunChange(tx: HyperCloudTransaction, row: HyperCloudRunRow) {
  if (row.room_id) tx.events.push({
    workspaceId: row.workspace_id, roomId: row.room_id, userId: null, payload: { type: 'run_status', run: runView(row) },
  });
  tx.events.push({
    workspaceId: row.workspace_id, roomId: row.room_id, userId: row.owner_id,
    payload: { type: 'worker_run_status', run: workerRunView(row) },
  });
}
