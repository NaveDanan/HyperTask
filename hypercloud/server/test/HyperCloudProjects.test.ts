import { createHmac, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { HyperCloudMembership } from '../src/HyperCloudAuth.js';
import { hyperCloudApi, hyperCloudHttp, hyperCloudWs, HyperCloudRateLimit } from '../src/HyperCloudHttp.js';
import { HyperCloudProjects } from '../src/HyperCloudProjects.js';
import {
  HyperCloudContactLink,
  HyperCloudEmoji,
  HyperCloudEvent,
  HyperCloudKanbanSyncInput,
  HyperCloudMessage,
  HyperCloudProjectContactInput,
  HyperCloudRest,
  HyperCloudRoom,
  HyperCloudSafeAvatar,
  HyperCloudWsRequest,
} from '../src/HyperCloudProtocol.js';
import { HyperCloudRooms } from '../src/HyperCloudRooms.js';
import { HyperCloudSockets } from '../src/HyperCloudSockets.js';
import { HyperCloudWorkers } from '../src/HyperCloudWorkers.js';

const secret = 'test-secret-of-at-least-thirty-two-characters';
const wsId = '11111111-1111-4111-8111-111111111111';
const ownerId = '22222222-2222-4222-8222-222222222222';
const leadId = '33333333-3333-4333-8333-333333333333';
const memberId = '44444444-4444-4444-8444-444444444444';
const outsiderId = '55555555-5555-4555-8555-555555555555';
const projectId = '66666666-6666-4666-8666-666666666666';

function signToken(sub: string) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = encode({ alg: 'HS256' }) + '.' + encode({
    sub, aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 300,
  });
  return body + '.' + createHmac('sha256', secret).update(body).digest('base64url');
}

interface MockRoom {
  id: string;
  workspace_id: string;
  name: string;
  seq: number;
  project_id: string | null;
  created_at: Date;
}
interface MockParticipant {
  room_id: string;
  user_id: string;
  role: 'owner' | 'member';
}
interface MockContact {
  id: string;
  workspace_id: string;
  user_id: string | null;
  display_name: string;
  email: string;
  personal_email: string;
  work_phone: string;
  personal_phone: string;
  company: string;
  job_title: string;
  department: string;
  office: string;
  birthday: string;
  links: Array<{ label: string; url: string }>;
  tags: string[];
  avatar_url: string;
  source: 'outlook' | 'ad' | 'workspace' | 'manual';
  favorite: boolean;
  notes: string;
  created_by: string;
  created_at: Date;
  updated_at: Date;
}
interface MockChannel {
  workspace_id: string;
  project_id: string;
  room_id: string;
  project_name: string;
  main_bot_enabled: boolean;
  kanban_sync_enabled: boolean;
  created_by: string;
  created_at: Date;
  updated_at: Date;
}
interface MockProjectContact {
  workspace_id: string;
  project_id: string;
  contact_id: string;
  access_email: string | null;
  role: 'owner' | 'lead' | 'member' | 'viewer';
  role_label: string;
  in_charge_of: string;
  responsibilities: string[];
  favorite: boolean;
  added_by: string;
  added_at: Date;
  updated_at: Date;
}
interface MockMessage {
  room_id: string;
  seq: string;
  author_id: string;
  text: string;
  bot_id: string | null;
  display_name: string | null;
  run_id: string | null;
  client_request_id: string | null;
  mention_id: string | null;
  reply_to_seq: string | null;
  message_kind: 'chat' | 'system' | 'kanban';
  metadata: Record<string, unknown> | null;
  created_at: Date;
}
interface MockReaction {
  room_id: string;
  seq: string;
  user_id: string;
  emoji: string;
  created_at: Date;
}
interface MockContribution {
  id: string;
  room_id: string;
  owner_id: string;
  bot_id: string;
  display_name: string;
  capabilities: string[];
  is_main_bot?: boolean;
  revoked_at: Date | null;
}
interface MockRun {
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
  status: string;
  progress: number | null;
  worker_id: string | null;
  lease_token: string | null;
  lease_until: Date | null;
  started_at: Date | null;
  expires_at: Date;
  created_at: Date;
  updated_at: Date;
}
interface MockEvent {
  id: number;
  workspace_id: string;
  room_id: string | null;
  user_id: string | null;
  payload: Record<string, unknown>;
}

function createMockDb() {
  const users = new Map<string, { uuid: string; name: string; email: string; workspaceIds: Set<string> }>([
    [ownerId, { uuid: ownerId, name: 'Owner User', email: 'owner@example.com', workspaceIds: new Set([wsId]) }],
    [leadId, { uuid: leadId, name: 'Lead User', email: 'lead@example.com', workspaceIds: new Set([wsId]) }],
    [memberId, { uuid: memberId, name: 'Member User', email: 'member@example.com', workspaceIds: new Set([wsId]) }],
  ]);
  const onlineWorkers = new Set<string>([leadId]);
  const rooms = new Map<string, MockRoom>();
  const participants: MockParticipant[] = [];
  const contacts = new Map<string, MockContact>();
  const channels = new Map<string, MockChannel>();
  const projectContacts: MockProjectContact[] = [];
  const messages: MockMessage[] = [];
  const reactions: MockReaction[] = [];
  const contributions: MockContribution[] = [];
  const runs: MockRun[] = [];
  const events: MockEvent[] = [];
  const notifications: Array<{ workspaceId?: string; roomId?: string | null; seq?: number }> = [];
  const deniedProjectManagers = new Set<string>();
  const guests = new Set<string>();
  const activeWorkers = new Map<string, { session_id: string; alive_until: Date }>();
  let nextEventId = 1;

  const isMember = (workspaceId: string, userId: string) => users.get(userId)?.workspaceIds.has(workspaceId) ?? false;
  const channelKey = (workspaceId: string, pid: string) => `${workspaceId}:${pid}`;
  const findParticipant = (roomId: string, userId: string) =>
    participants.find(p => p.room_id === roomId && p.user_id === userId);
  const hasAccess = (pc: MockProjectContact) =>
    !!pc.access_email && pc.access_email.toLowerCase() === contacts.get(pc.contact_id)?.email.toLowerCase();
  const joinProjectContact = (pc: MockProjectContact) => {
    const c = contacts.get(pc.contact_id)!;
    const channel = channels.get(channelKey(pc.workspace_id, pc.project_id))!;
    const participant = c.user_id ? findParticipant(channel.room_id, c.user_id) : undefined;
    const projectUserId = participant && (participant.role === 'owner' || hasAccess(pc)) ? participant.user_id : null;
    return {
      ...pc,
      project_user_id: projectUserId,
      online: projectUserId !== null && onlineWorkers.has(projectUserId),
      workspace_member: projectUserId !== null && isMember(pc.workspace_id, projectUserId),
      c_id: c.id,
      c_workspace_id: c.workspace_id,
      c_user_id: c.user_id,
      c_display_name: c.display_name,
      c_email: c.email,
      c_personal_email: c.personal_email,
      c_work_phone: c.work_phone,
      c_personal_phone: c.personal_phone,
      c_company: c.company,
      c_job_title: c.job_title,
      c_department: c.department,
      c_office: c.office,
      c_birthday: c.birthday,
      c_links: c.links,
      c_tags: c.tags,
      c_avatar_url: c.avatar_url,
      c_source: c.source,
      c_favorite: c.favorite,
      c_notes: c.notes,
      c_created_by: c.created_by,
      c_created_at: c.created_at,
      c_updated_at: c.updated_at,
    };
  };

  async function exec(sql: string, params: unknown[] = []) {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    if (normalized === 'BEGIN' || normalized === 'COMMIT' || normalized === 'ROLLBACK') return { rows: [], rowCount: 0 };
    if (normalized.startsWith('SELECT pg_advisory_xact_lock')) return { rows: [], rowCount: 0 };
    if (normalized.startsWith('SELECT pg_notify')) {
      notifications.push(JSON.parse(String(params[1])));
      return { rows: [], rowCount: 1 };
    }
    if (normalized.startsWith('INSERT INTO hypercloud.events')) {
      const batch = JSON.parse(String(params[0])) as Array<{
        workspace_id: string; room_id: string | null; user_id: string | null; payload: Record<string, unknown>;
      }>;
      for (const item of batch) {
        if (item.room_id === null && item.user_id === null) {
          throw Object.assign(new Error('events check violation'), { code: '23514' });
        }
        events.push({ id: nextEventId++, ...item });
      }
      return { rows: [], rowCount: batch.length };
    }
    if (normalized === 'SELECT COALESCE(max(id), 0)::text AS head FROM hypercloud.events') {
      return { rows: [{ head: String(events.at(-1)?.id ?? 0) }], rowCount: 1 };
    }
    if (normalized.startsWith('SELECT hypercloud.is_workspace_member')) {
      return { rows: [{ member: isMember(String(params[0]), String(params[1])) }], rowCount: 1 };
    }
    if (normalized.startsWith('SELECT hypercloud.can_manage_project')) {
      const wid = String(params[0]);
      const pid = String(params[1]);
      const uid = String(params[2]);
      const allowed = isMember(wid, uid) && !deniedProjectManagers.has(`${wid}:${pid}:${uid}`);
      const user = users.get(uid);
      return { rows: user ? [{ ...user, allowed, uid: uid === ownerId ? '123' : '456', workspace_access: !guests.has(uid) }] : [], rowCount: user ? 1 : 0 };
    }
    if (normalized.startsWith('SELECT worker_id FROM hypercloud.workers')) {
      const key = `${params[0]}:${params[1]}`;
      const w = activeWorkers.get(key);
      const ok = Boolean(w && w.session_id === params[2] && w.alive_until > new Date());
      return { rows: ok ? [{ worker_id: params[1] }] : [], rowCount: ok ? 1 : 0 };
    }
    if (normalized.startsWith('SELECT room_id FROM hypercloud.runs WHERE id = $1 AND workspace_id = $2 AND owner_id = $3')) {
      const r = runs.find(x => x.id === params[0] && x.workspace_id === params[1] && x.owner_id === params[2]);
      return { rows: r ? [{ room_id: r.room_id }] : [], rowCount: r ? 1 : 0 };
    }
    if (normalized.startsWith('SELECT r.* FROM hypercloud.runs r WHERE id = $1 AND workspace_id = $2 AND owner_id = $3')) {
      const r = runs.find(x => x.id === params[0] && x.workspace_id === params[1] && x.owner_id === params[2]);
      return { rows: r ? [{ ...r }] : [], rowCount: r ? 1 : 0 };
    }
    if (normalized === 'SELECT clock_timestamp() AS now') {
      return { rows: [{ now: new Date() }], rowCount: 1 };
    }
    if (normalized.startsWith('UPDATE hypercloud.runs SET status = $2, progress = $3')) {
      const r = runs.find(x => x.id === params[0]);
      if (!r) return { rows: [], rowCount: 0 };
      r.status = String(params[1]);
      r.progress = params[2] as number | null;
      r.updated_at = new Date();
      if (r.status === 'running' && !r.started_at) r.started_at = new Date();
      if (params[3]) r.lease_until = null;
      return { rows: [{ ...r }], rowCount: 1 };
    }
    if (normalized.startsWith('SELECT u.uuid AS user_id FROM public.af_workspace_member m') && normalized.includes('lower(u.email)')) {
      const wid = String(params[0]);
      const email = String(params[1]).toLowerCase();
      const match = [...users.values()].find(u => u.workspaceIds.has(wid) && u.email.toLowerCase() === email);
      return { rows: match ? [{ user_id: match.uuid }] : [], rowCount: match ? 1 : 0 };
    }
    if (normalized.startsWith('SELECT u.uuid AS user_id FROM public.af_workspace_member m')) {
      const wid = String(params[0]);
      const rows = [...users.values()].filter(u => u.workspaceIds.has(wid)).map(u => ({ user_id: u.uuid }));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith('SELECT id FROM hypercloud.rooms WHERE id = $1 AND workspace_id = $2')) {
      const room = rooms.get(String(params[0]));
      return { rows: room && room.workspace_id === params[1] ? [{ id: room.id }] : [], rowCount: room ? 1 : 0 };
    }
    if (normalized.startsWith('SELECT r.*, p.role FROM hypercloud.rooms r JOIN hypercloud.participants p')) {
      const room = rooms.get(String(params[0]));
      const part = findParticipant(String(params[0]), String(params[2]));
      if (!room || room.workspace_id !== params[1] || !part || !isMember(room.workspace_id, part.user_id)) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [{ ...room, seq: String(room.seq), role: part.role }], rowCount: 1 };
    }
    if (normalized.startsWith('INSERT INTO hypercloud.rooms')) {
      const room: MockRoom = {
        id: String(params[0]), workspace_id: String(params[1]), name: String(params[2]),
        seq: 0, project_id: params.length > 3 ? String(params[3]) : null, created_at: new Date(),
      };
      rooms.set(room.id, room);
      return { rows: [{ ...room, seq: '0' }], rowCount: 1 };
    }
    if (normalized.startsWith('UPDATE hypercloud.rooms SET name = $2 WHERE id = $1')) {
      const room = rooms.get(String(params[0]));
      if (room) room.name = String(params[1]);
      return { rows: [], rowCount: room ? 1 : 0 };
    }
    if (normalized.startsWith('UPDATE hypercloud.rooms SET seq = seq + 1 WHERE id = $1 RETURNING seq')) {
      const room = rooms.get(String(params[0]))!;
      room.seq += 1;
      return { rows: [{ seq: String(room.seq) }], rowCount: 1 };
    }
    if (normalized.startsWith('INSERT INTO hypercloud.participants')) {
      const roomId = String(params[0]);
      const userId = String(params[1]);
      const role: 'owner' | 'member' = normalized.includes("'owner'") ? 'owner' : 'member';
      if (findParticipant(roomId, userId)) return { rows: [], rowCount: 0 };
      participants.push({ room_id: roomId, user_id: userId, role });
      return { rows: [{ user_id: userId }], rowCount: 1 };
    }
    if (normalized.startsWith('SELECT role FROM hypercloud.participants WHERE room_id = $1 AND user_id = $2')) {
      const p = findParticipant(String(params[0]), String(params[1]));
      return { rows: p ? [{ role: p.role }] : [], rowCount: p ? 1 : 0 };
    }
    if (normalized.startsWith('SELECT user_id AS "userId", role FROM hypercloud.participants')) {
      const rows = participants
        .filter(p => p.room_id === params[0] && isMember(String(params[1]), p.user_id))
        .map(p => ({ userId: p.user_id, role: p.role }));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith('SELECT user_id FROM hypercloud.participants WHERE room_id = $1')) {
      const rows = participants.filter(p => p.room_id === params[0]).map(p => ({ user_id: p.user_id }));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("DELETE FROM hypercloud.participants WHERE room_id = $1 AND user_id = $2 AND role <> 'owner'")) {
      const idx = participants.findIndex(p => p.room_id === params[0] && p.user_id === params[1] && p.role !== 'owner');
      if (idx >= 0) {
        participants.splice(idx, 1);
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    if (normalized.startsWith('SELECT b.*, EXISTS')) {
      const rows = contributions.filter(c => c.room_id === params[0] && c.revoked_at === null && isMember(String(params[1]), c.owner_id))
        .map(c => ({ ...c, available: onlineWorkers.has(c.owner_id) }));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith('SELECT main_bot_enabled FROM hypercloud.project_channels')) {
      const channel = [...channels.values()].find(ch => ch.room_id === params[0]);
      return { rows: channel ? [channel] : [], rowCount: channel ? 1 : 0 };
    }
    if (normalized.startsWith('SELECT b.* FROM hypercloud.contributions b')) {
      const bot = contributions.find(c => c.revoked_at === null && (normalized.includes('WHERE b.id = $1')
        ? c.id === params[0] && c.room_id === params[1]
        : c.room_id === params[0] && c.owner_id === params[1] && c.bot_id === params[2]));
      return { rows: bot ? [bot] : [], rowCount: bot ? 1 : 0 };
    }
    if (normalized.startsWith('INSERT INTO hypercloud.contributions')) {
      contributions.push({
        id: String(params[0]), room_id: String(params[1]), owner_id: String(params[2]),
        bot_id: String(params[3]), display_name: String(params[4]), capabilities: params[5] as string[],
        is_main_bot: Boolean(params[6]), revoked_at: null,
      });
      return { rows: [], rowCount: 1 };
    }
    if (normalized.startsWith('UPDATE hypercloud.contributions SET revoked_at = clock_timestamp()')) {
      const revoked = contributions.filter(c => c.room_id === params[0] && c.revoked_at === null &&
        (normalized.includes('is_main_bot = true') ? c.is_main_bot : c.owner_id === params[1]));
      for (const c of revoked) c.revoked_at = new Date();
      return { rows: revoked.map(c => ({ id: c.id })), rowCount: revoked.length };
    }
    if (normalized.startsWith('UPDATE hypercloud.runs SET status = \'cancelled\'')) {
      const matched: MockRun[] = [];
      for (const r of runs) {
        const targeted = Array.isArray(params[0]) ? params[0].includes(r.contribution_id)
          : r.room_id === params[0] && (r.owner_id === params[1] || r.requested_by === params[1]);
        if (targeted && ['queued', 'claimed', 'awaiting_owner_approval', 'running'].includes(r.status)) {
          r.status = 'cancelled';
          r.lease_until = null;
          r.updated_at = new Date();
          matched.push({ ...r });
        }
      }
      return { rows: matched, rowCount: matched.length };
    }
    if (normalized.startsWith('SELECT * FROM hypercloud.project_channels WHERE workspace_id = $1 AND project_id = $2')) {
      const ch = channels.get(channelKey(String(params[0]), String(params[1])));
      return { rows: ch ? [{ ...ch }] : [], rowCount: ch ? 1 : 0 };
    }
    if (normalized.startsWith('SELECT ch.*, (SELECT COUNT(*)::int FROM hypercloud.project_contacts')) {
      const rows = [...channels.values()]
        .filter(ch => ch.workspace_id === params[0] && findParticipant(ch.room_id, String(params[1])) && isMember(ch.workspace_id, String(params[1])))
        .map(ch => ({
          ...ch,
          contact_count: projectContacts.filter(pc => pc.workspace_id === ch.workspace_id && pc.project_id === ch.project_id).length,
        }));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith('INSERT INTO hypercloud.project_channels')) {
      const now = new Date();
      const ch: MockChannel = {
        workspace_id: String(params[0]), project_id: String(params[1]), room_id: String(params[2]),
        project_name: String(params[3]), main_bot_enabled: true, kanban_sync_enabled: true,
        created_by: String(params[4]), created_at: now, updated_at: now,
      };
      channels.set(channelKey(ch.workspace_id, ch.project_id), ch);
      return { rows: [{ ...ch }], rowCount: 1 };
    }
    if (normalized.startsWith('UPDATE hypercloud.project_channels SET')) {
      const ch = channels.get(channelKey(String(params[0]), String(params[1])))!;
      if (params[2] != null) ch.project_name = String(params[2]);
      if (params[3] != null) ch.main_bot_enabled = Boolean(params[3]);
      if (params[4] != null) ch.kanban_sync_enabled = Boolean(params[4]);
      ch.updated_at = new Date();
      return { rows: [{ ...ch }], rowCount: 1 };
    }
    if (normalized.startsWith('SELECT ch.project_id, ch.room_id, pc.role AS contact_role')) {
      const wid = String(params[0]);
      const cid = String(params[1]);
      const callerUid = String(params[2]);
      const contactUid = (params[3] as string | null) ?? null;
      const roleOrder: Record<string, number> = { owner: 1, lead: 2, member: 3, viewer: 4 };
      const rows = projectContacts
        .filter(pc => pc.workspace_id === wid && pc.contact_id === cid)
        .map(pc => {
          const ch = channels.get(channelKey(wid, pc.project_id));
          if (!ch) return null;
          const callerPart = findParticipant(ch.room_id, callerUid);
          const contactPart = contactUid ? findParticipant(ch.room_id, contactUid) : undefined;
          const callerProjRoles = projectContacts
            .filter(p => callerPart && hasAccess(p) && p.workspace_id === wid && p.project_id === pc.project_id && contacts.get(p.contact_id)?.user_id === callerUid)
            .sort((a, b) => roleOrder[a.role] - roleOrder[b.role]);
          const ownerCount = projectContacts
            .filter(p => p.workspace_id === wid && p.project_id === pc.project_id && p.role === 'owner').length;
          return {
            project_id: ch.project_id,
            room_id: ch.room_id,
            contact_role: pc.role,
            caller_room_role: callerPart?.role ?? null,
            caller_project_role: callerProjRoles[0]?.role ?? null,
            contact_room_role: contactPart?.role ?? null,
            owner_count: ownerCount,
          };
        })
        .filter((row): row is NonNullable<typeof row> => row !== null);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith('SELECT c.*, COALESCE(array_agg')) {
      const wid = String(params[0]);
      const uid = String(params[1]);
      const rawPattern = params.length > 2 ? String(params[2]) : '';
      const needle = rawPattern ? rawPattern.slice(1, -1).replace(/\\([%_\\])/g, '$1').toLowerCase() : '';
      const rows = [...contacts.values()].filter(c => {
        if (c.workspace_id !== wid) return false;
        if (!needle) return true;
        return [c.display_name, c.email, c.personal_email, c.company, c.job_title, c.department, ...c.tags]
          .some(value => value.toLowerCase().includes(needle));
      }).map(c => ({
        ...c,
        project_ids: [...new Set(projectContacts.filter(pc => {
          if (pc.workspace_id !== wid || pc.contact_id !== c.id) return false;
          const ch = channels.get(channelKey(wid, pc.project_id));
          return Boolean(ch && findParticipant(ch.room_id, uid));
        }).map(pc => pc.project_id))],
      })).sort((a, b) => a.display_name.localeCompare(b.display_name));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith('SELECT id FROM hypercloud.contacts WHERE workspace_id = $1 AND lower(email) = lower($2) AND id <> $3')) {
      const found = [...contacts.values()].find(
        c => c.workspace_id === params[0] && c.email.toLowerCase() === String(params[1]).toLowerCase() && c.id !== params[2],
      );
      return { rows: found ? [{ id: found.id }] : [], rowCount: found ? 1 : 0 };
    }
    if (normalized.startsWith('SELECT id FROM hypercloud.contacts WHERE workspace_id = $1 AND lower(email) = lower($2)')) {
      const found = [...contacts.values()].find(
        c => c.workspace_id === params[0] && c.email.toLowerCase() === String(params[1]).toLowerCase(),
      );
      return { rows: found ? [{ id: found.id }] : [], rowCount: found ? 1 : 0 };
    }
    if (normalized.startsWith('SELECT * FROM hypercloud.contacts WHERE workspace_id = $1 AND (user_id = $2')) {
      const email = String(params[2]).toLowerCase();
      const found = [...contacts.values()].find(
        c => c.workspace_id === params[0] && (c.user_id === params[1] || (email !== '' && c.email.toLowerCase() === email)),
      );
      return { rows: found ? [{ ...found }] : [], rowCount: found ? 1 : 0 };
    }
    if (normalized.startsWith('SELECT * FROM hypercloud.contacts WHERE workspace_id = $1 AND lower(email) = lower($2)')) {
      const found = [...contacts.values()].find(
        c => c.workspace_id === params[0] && c.email.toLowerCase() === String(params[1]).toLowerCase(),
      );
      return { rows: found ? [{ ...found }] : [], rowCount: found ? 1 : 0 };
    }
    if (normalized.startsWith('SELECT * FROM hypercloud.contacts WHERE id = $1 AND workspace_id = $2')) {
      const c = contacts.get(String(params[0]));
      return { rows: c && c.workspace_id === params[1] ? [{ ...c }] : [], rowCount: c && c.workspace_id === params[1] ? 1 : 0 };
    }
    if (normalized.startsWith('INSERT INTO hypercloud.contacts (id, workspace_id, user_id, display_name, email, source, created_by)')) {
      const now = new Date();
      const c: MockContact = {
        id: String(params[0]), workspace_id: String(params[1]), user_id: String(params[2]),
        display_name: String(params[3]), email: String(params[4]), personal_email: '',
        work_phone: '', personal_phone: '', company: '', job_title: '', department: '',
        office: '', birthday: '', links: [], tags: [], avatar_url: '', source: 'workspace',
        favorite: false, notes: '', created_by: String(params[2]), created_at: now, updated_at: now,
      };
      contacts.set(c.id, c);
      return { rows: [{ ...c }], rowCount: 1 };
    }
    if (normalized.startsWith('INSERT INTO hypercloud.contacts')) {
      const email = String(params[4]);
      if (email && [...contacts.values()].some(c => c.workspace_id === params[1] && c.email.toLowerCase() === email.toLowerCase())) {
        throw Object.assign(new Error('duplicate email'), { code: '23505' });
      }
      const now = new Date();
      const c: MockContact = {
        id: String(params[0]), workspace_id: String(params[1]), user_id: params[2] as string | null,
        display_name: String(params[3]), email, personal_email: String(params[5]),
        work_phone: String(params[6]), personal_phone: String(params[7]), company: String(params[8]),
        job_title: String(params[9]), department: String(params[10]), office: String(params[11]),
        birthday: String(params[12]), links: JSON.parse(String(params[13])), tags: [...(params[14] as string[])],
        avatar_url: String(params[15]), source: params[16] as MockContact['source'],
        favorite: Boolean(params[17]), notes: String(params[18]), created_by: String(params[19]),
        created_at: now, updated_at: now,
      };
      contacts.set(c.id, c);
      return { rows: [{ ...c }], rowCount: 1 };
    }
    if (normalized.startsWith('UPDATE hypercloud.contacts SET user_id = $2, updated_at = clock_timestamp() WHERE id = $1')) {
      const c = contacts.get(String(params[0]))!;
      c.user_id = String(params[1]);
      c.updated_at = new Date();
      return { rows: [{ ...c }], rowCount: 1 };
    }
    if (normalized.startsWith('UPDATE hypercloud.contacts c SET user_id = m.user_id')) {
      const wid = String(params[0]);
      const pid = String(params[1]);
      const updated: Array<{ id: string; user_id: string }> = [];
      for (const pc of projectContacts) {
        if (pc.workspace_id !== wid || pc.project_id !== pid || !hasAccess(pc)) continue;
        if (params[3] != null && params[3] !== pc.contact_id) continue;
        const c = contacts.get(pc.contact_id);
        if (!c || c.user_id !== null || !c.email) continue;
        const user = [...users.values()].find(u => u.workspaceIds.has(wid) && u.email.toLowerCase() === c.email.toLowerCase());
        if (user && (params[2] == null || user.uuid === params[2])) {
          c.user_id = user.uuid;
          c.updated_at = new Date();
          updated.push({ id: c.id, user_id: user.uuid });
        }
      }
      return { rows: updated, rowCount: updated.length };
    }
    if (normalized.startsWith('UPDATE hypercloud.contacts SET user_id = COALESCE($3, user_id)')) {
      const c = contacts.get(String(params[0]))!;
      c.user_id = (params[2] as string | null) ?? c.user_id;
      c.display_name = String(params[3]);
      c.email = String(params[4]);
      c.personal_email = String(params[5]);
      c.work_phone = String(params[6]);
      c.personal_phone = String(params[7]);
      c.company = String(params[8]);
      c.job_title = String(params[9]);
      c.department = String(params[10]);
      c.office = String(params[11]);
      c.birthday = String(params[12]);
      c.links = JSON.parse(String(params[13]));
      c.tags = [...(params[14] as string[])];
      c.avatar_url = String(params[15]);
      c.source = params[16] as MockContact['source'];
      c.favorite = Boolean(params[17]);
      c.notes = String(params[18]);
      c.updated_at = new Date();
      return { rows: [{ ...c }], rowCount: 1 };
    }
    if (normalized.startsWith('UPDATE hypercloud.contacts SET user_id = $3,')) {
      const c = contacts.get(String(params[0]))!;
      c.user_id = params[2] as string | null;
      c.display_name = String(params[3]);
      c.email = String(params[4]);
      c.personal_email = String(params[5]);
      c.work_phone = String(params[6]);
      c.personal_phone = String(params[7]);
      c.company = String(params[8]);
      c.job_title = String(params[9]);
      c.department = String(params[10]);
      c.office = String(params[11]);
      c.birthday = String(params[12]);
      c.links = JSON.parse(String(params[13]));
      c.tags = [...(params[14] as string[])];
      c.avatar_url = String(params[15]);
      c.source = params[16] as MockContact['source'];
      c.favorite = Boolean(params[17]);
      c.notes = String(params[18]);
      c.updated_at = new Date();
      return { rows: [{ ...c }], rowCount: 1 };
    }
    if (normalized.startsWith('DELETE FROM hypercloud.contacts WHERE id = $1 AND workspace_id = $2')) {
      const c = contacts.get(String(params[0]));
      if (!c || c.workspace_id !== params[1]) return { rows: [], rowCount: 0 };
      contacts.delete(c.id);
      for (let i = projectContacts.length - 1; i >= 0; i--) {
        if (projectContacts[i].contact_id === c.id) projectContacts.splice(i, 1);
      }
      return { rows: [{ id: c.id }], rowCount: 1 };
    }
    if (normalized.startsWith('SELECT ch.project_id, ch.room_id FROM hypercloud.project_contacts pc')) {
      const rows = projectContacts
        .filter(pc => pc.workspace_id === params[0] && pc.contact_id === params[1])
        .map(pc => channels.get(channelKey(pc.workspace_id, pc.project_id)))
        .filter((ch): ch is MockChannel => Boolean(ch))
        .map(ch => ({ project_id: ch.project_id, room_id: ch.room_id }));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith('SELECT pc.project_id FROM hypercloud.project_contacts pc')) {
      const rows = projectContacts
        .filter(pc => {
          if (pc.workspace_id !== params[0] || pc.contact_id !== params[1]) return false;
          const ch = channels.get(channelKey(pc.workspace_id, pc.project_id));
          return Boolean(ch && findParticipant(ch.room_id, String(params[2])));
        })
        .map(pc => ({ project_id: pc.project_id }));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith('SELECT COUNT(*)::int AS count FROM hypercloud.project_contacts WHERE workspace_id = $1 AND project_id = $2 AND role = \'owner\'')) {
      const count = projectContacts.filter(pc => pc.workspace_id === params[0] && pc.project_id === params[1] && pc.role === 'owner').length;
      return { rows: [{ count }], rowCount: 1 };
    }
    if (normalized.startsWith('SELECT COUNT(*)::int AS count FROM hypercloud.project_contacts')) {
      const count = projectContacts.filter(pc => pc.workspace_id === params[0] && pc.project_id === params[1]).length;
      return { rows: [{ count }], rowCount: 1 };
    }
    if (normalized.startsWith('SELECT pc.role FROM hypercloud.project_contacts pc JOIN hypercloud.contacts c')) {
      const order: Record<string, number> = { owner: 1, lead: 2, member: 3, viewer: 4 };
      const matches = projectContacts
        .filter(pc => hasAccess(pc) && pc.workspace_id === params[0] && pc.project_id === params[1] && contacts.get(pc.contact_id)?.user_id === params[2])
        .sort((a, b) => order[a.role] - order[b.role]);
      return { rows: matches.length ? [{ role: matches[0].role }] : [], rowCount: matches.length ? 1 : 0 };
    }
    if (normalized.startsWith('SELECT pc.role, c.user_id FROM hypercloud.project_contacts pc JOIN hypercloud.contacts c')) {
      const pc = projectContacts.find(p => p.workspace_id === params[0] && p.project_id === params[1] && p.contact_id === params[2]);
      if (!pc) return { rows: [], rowCount: 0 };
      return { rows: [{ role: pc.role, user_id: contacts.get(pc.contact_id)?.user_id ?? null }], rowCount: 1 };
    }
    if (normalized.startsWith('SELECT DISTINCT c.user_id, u.email,')) {
      const rows = [...new Set(projectContacts
        .filter(pc => hasAccess(pc) && pc.workspace_id === params[0] && pc.project_id === params[1])
        .filter(pc => params[4] == null || params[4] === pc.contact_id)
        .map(pc => contacts.get(pc.contact_id)?.user_id)
        .filter(uid => params[3] == null || uid === params[3])
        .filter((uid): uid is string => uid !== null && uid !== undefined && isMember(String(params[0]), uid) && !findParticipant(String(params[2]), uid)))]
        .map(user_id => ({ user_id, email: users.get(user_id)!.email, workspace_access: !guests.has(user_id) }));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith('SELECT role, role_label, in_charge_of, responsibilities, favorite, access_email FROM hypercloud.project_contacts')) {
      const pc = projectContacts.find(p => p.workspace_id === params[0] && p.project_id === params[1] && p.contact_id === params[2]);
      return { rows: pc ? [{ ...pc }] : [], rowCount: pc ? 1 : 0 };
    }
    if (normalized.startsWith('INSERT INTO hypercloud.project_contacts (workspace_id, project_id, contact_id, role, added_by, access_email)')) {
      const exists = projectContacts.some(p => p.workspace_id === params[0] && p.project_id === params[1] && p.contact_id === params[2]);
      if (!exists) {
        const now = new Date();
        projectContacts.push({
          workspace_id: String(params[0]), project_id: String(params[1]), contact_id: String(params[2]),
          role: 'owner', role_label: '', in_charge_of: '', responsibilities: [], favorite: false,
          added_by: String(params[3]), access_email: params[4] as string | null, added_at: now, updated_at: now,
        });
      }
      return { rows: [], rowCount: exists ? 0 : 1 };
    }
    if (normalized.startsWith('INSERT INTO hypercloud.project_contacts')) {
      const existing = projectContacts.find(p => p.workspace_id === params[0] && p.project_id === params[1] && p.contact_id === params[2]);
      const now = new Date();
      if (existing) {
        existing.role = params[3] as MockProjectContact['role'];
        existing.role_label = String(params[4]);
        existing.in_charge_of = String(params[5]);
        existing.responsibilities = [...(params[6] as string[])];
        existing.favorite = Boolean(params[7]);
        existing.access_email = params[9] as string | null;
        existing.updated_at = now;
      } else {
        projectContacts.push({
          workspace_id: String(params[0]), project_id: String(params[1]), contact_id: String(params[2]),
          role: params[3] as MockProjectContact['role'], role_label: String(params[4]), in_charge_of: String(params[5]),
          responsibilities: [...(params[6] as string[])], favorite: Boolean(params[7]),
          added_by: String(params[8]), access_email: params[9] as string | null, added_at: now, updated_at: now,
        });
      }
      return { rows: [], rowCount: 1 };
    }
    if (normalized.startsWith('UPDATE hypercloud.project_contacts SET access_email = NULL')) {
      for (const pc of projectContacts) {
        if (pc.workspace_id === params[0] && pc.contact_id === params[1]) pc.access_email = null;
      }
      return { rows: [], rowCount: 0 };
    }
    if (normalized.startsWith('UPDATE hypercloud.project_contacts SET')) {
      const existing = projectContacts.find(p => p.workspace_id === params[0] && p.project_id === params[1] && p.contact_id === params[2])!;
      existing.role = params[3] as MockProjectContact['role'];
      existing.role_label = String(params[4]);
      existing.in_charge_of = String(params[5]);
      existing.responsibilities = [...(params[6] as string[])];
      existing.favorite = Boolean(params[7]);
      existing.access_email = params[8] as string | null;
      existing.updated_at = new Date();
      return { rows: [], rowCount: 1 };
    }
    if (normalized.startsWith('DELETE FROM hypercloud.project_contacts')) {
      const idx = projectContacts.findIndex(p => p.workspace_id === params[0] && p.project_id === params[1] && p.contact_id === params[2]);
      if (idx >= 0) projectContacts.splice(idx, 1);
      return { rows: [], rowCount: idx >= 0 ? 1 : 0 };
    }
    if (normalized.startsWith('SELECT pc.*, c.id AS c_id') && normalized.includes('pc.contact_id = $3')) {
      const pc = projectContacts.find(p => p.workspace_id === params[0] && p.project_id === params[1] && p.contact_id === params[2]);
      return { rows: pc ? [joinProjectContact(pc)] : [], rowCount: pc ? 1 : 0 };
    }
    if (normalized.startsWith('SELECT pc.*, c.id AS c_id')) {
      const rows = projectContacts
        .filter(p => p.workspace_id === params[0] && p.project_id === params[1])
        .map(joinProjectContact)
        .sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.c_display_name.localeCompare(b.c_display_name));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith('SELECT * FROM hypercloud.messages WHERE room_id = $1 AND author_id = $2 AND client_request_id = $3')) {
      const m = messages.find(x => x.room_id === params[0] && x.author_id === params[1] && x.client_request_id === params[2]);
      return { rows: m ? [{ ...m }] : [], rowCount: m ? 1 : 0 };
    }
    if (normalized.startsWith('WITH RECURSIVE chain(seq, reply_to_seq)')) {
      const bySeq = (seq: string) => messages.find(x => x.room_id === params[0] && x.seq === seq);
      let m = bySeq(String(params[1]));
      while (m && m.reply_to_seq != null && Number(m.reply_to_seq) < Number(m.seq)) m = bySeq(m.reply_to_seq);
      const rows = m && m.reply_to_seq === null ? [{ root_seq: m.seq }] : [];
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith('SELECT seq FROM hypercloud.messages WHERE room_id = $1 AND seq = $2')) {
      const m = messages.find(x => x.room_id === params[0] && Number(x.seq) === Number(params[1]));
      return { rows: m ? [{ seq: m.seq }] : [], rowCount: m ? 1 : 0 };
    }
    if (normalized.startsWith('SELECT * FROM hypercloud.messages WHERE room_id = $1 AND seq > $2')) {
      const rows = messages.filter(x => x.room_id === params[0] && Number(x.seq) > Number(params[1]))
        .sort((a, b) => Number(a.seq) - Number(b.seq))
        .slice(0, Number(params[2]));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith('SELECT * FROM hypercloud.messages WHERE room_id = $1 AND seq < $2')) {
      const rows = messages.filter(x => x.room_id === params[0] && Number(x.seq) < Number(params[1]))
        .sort((a, b) => Number(b.seq) - Number(a.seq))
        .slice(0, Number(params[2]));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith('INSERT INTO hypercloud.messages')) {
      const msg: MockMessage = {
        room_id: String(params[0]),
        seq: String(params[1]),
        author_id: String(params[2]),
        text: String(params[3]),
        client_request_id: (params[4] as string | null) ?? null,
        mention_id: (params[5] as string | null) ?? null,
        bot_id: (params[6] as string | null) ?? null,
        display_name: (params[7] as string | null) ?? null,
        run_id: (params[8] as string | null) ?? null,
        reply_to_seq: params[9] == null ? null : String(params[9]),
        message_kind: (params[10] as MockMessage['message_kind']) ?? 'chat',
        metadata: (params[11] as Record<string, unknown> | null) ?? null,
        created_at: new Date(),
      };
      messages.push(msg);
      return { rows: [{ ...msg }], rowCount: 1 };
    }
    if (normalized.startsWith('SELECT * FROM hypercloud.runs WHERE room_id = $1 AND trigger_seq = $2')) {
      const r = runs.find(x => x.room_id === params[0] && x.trigger_seq === String(params[1]));
      return { rows: r ? [{ ...r }] : [], rowCount: r ? 1 : 0 };
    }
    if (normalized.startsWith('SELECT seq::text AS seq, emoji, user_id FROM hypercloud.message_reactions')) {
      const seqSet = new Set((params[1] as string[]).map(String));
      const rows = reactions
        .filter(r => r.room_id === params[0] && seqSet.has(String(r.seq)))
        .sort((a, b) => Number(a.seq) - Number(b.seq) || a.emoji.localeCompare(b.emoji) || a.user_id.localeCompare(b.user_id))
        .map(r => ({ seq: r.seq, emoji: r.emoji, user_id: r.user_id }));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith('DELETE FROM hypercloud.message_reactions')) {
      const idx = reactions.findIndex(
        r => r.room_id === params[0] && Number(r.seq) === Number(params[1]) && r.user_id === params[2] && r.emoji === params[3],
      );
      if (idx >= 0) {
        reactions.splice(idx, 1);
        return { rows: [{ emoji: params[3] }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    if (normalized.startsWith('INSERT INTO hypercloud.message_reactions')) {
      const exists = reactions.some(
        r => r.room_id === params[0] && Number(r.seq) === Number(params[1]) && r.user_id === params[2] && r.emoji === params[3],
      );
      if (!exists) {
        reactions.push({
          room_id: String(params[0]), seq: String(params[1]), user_id: String(params[2]),
          emoji: String(params[3]), created_at: new Date(),
        });
      }
      return { rows: [], rowCount: exists ? 0 : 1 };
    }
    throw new Error(`Unhandled SQL in mock DB: ${normalized}`);
  }

  const client = { query: exec, release: () => {} };
  const pool = { query: exec, connect: async () => client } as unknown as Pool;
  return {
    pool, users, rooms, participants, contacts, channels, projectContacts, messages, reactions,
    contributions, runs, events, notifications, deniedProjectManagers, activeWorkers, guests,
  };
}

describe('HyperCloudProjectProtocol schemas', () => {
  it('validates safe avatar URLs and data URIs', () => {
    expect(HyperCloudSafeAvatar.safeParse('').success).toBe(true);
    expect(HyperCloudSafeAvatar.safeParse('https://cdn.example.com/avatar.png').success).toBe(true);
    expect(HyperCloudSafeAvatar.safeParse('data:image/png;base64,AAAA').success).toBe(true);
    expect(HyperCloudSafeAvatar.safeParse('data:image/jpeg;base64,AAAA==').success).toBe(true);
    expect(HyperCloudSafeAvatar.safeParse('data:image/webp;base64,AAAA').success).toBe(true);
    expect(HyperCloudSafeAvatar.safeParse('data:image/svg+xml;base64,AAAA').success).toBe(false);
    expect(HyperCloudSafeAvatar.safeParse('http://cdn.example.com/avatar.png').success).toBe(false);
    expect(HyperCloudSafeAvatar.safeParse(['javascript', ':', 'alert(1)'].join('')).success).toBe(false);
    expect(HyperCloudSafeAvatar.safeParse('https://example.com/' + 'a'.repeat(512)).success).toBe(false);
    expect(HyperCloudSafeAvatar.safeParse('data:image/png;base64,' + 'A'.repeat(48_000)).success).toBe(false);
  });

  it('validates contact links and rejects unsafe schemes or control chars', () => {
    expect(HyperCloudContactLink.safeParse({ label: 'Docs', url: 'https://example.com/docs' }).success).toBe(true);
    expect(HyperCloudContactLink.safeParse({ label: 'Site', url: 'http://example.com' }).success).toBe(true);
    expect(HyperCloudContactLink.safeParse({ label: 'Mail', url: 'mailto:person@example.com' }).success).toBe(true);
    expect(HyperCloudContactLink.safeParse({ label: 'XSS', url: ['javascript', ':', 'alert(1)'].join('') }).success).toBe(false);
    expect(HyperCloudContactLink.safeParse({ label: 'Data', url: ['data:text/html,', '<', 'script', '>'].join('') }).success).toBe(false);
    expect(HyperCloudContactLink.safeParse({ label: 'Ctrl', url: 'https://example.com/\nfoo' }).success).toBe(false);
    expect(HyperCloudContactLink.safeParse({ label: 'a'.repeat(41), url: 'https://example.com' }).success).toBe(false);
  });

  it('validates emoji, project contact inputs, kanban sync, typing, and new event unions', () => {
    expect(HyperCloudEmoji.safeParse('👍').success).toBe(true);
    expect(HyperCloudEmoji.safeParse('👍🏽').success).toBe(true);
    expect(HyperCloudEmoji.safeParse('').success).toBe(false);
    expect(HyperCloudEmoji.safeParse('a'.repeat(17)).success).toBe(false);
    expect(HyperCloudEmoji.safeParse('a\0b').success).toBe(false);

    expect(HyperCloudProjectContactInput.safeParse({}).success).toBe(false);
    expect(HyperCloudProjectContactInput.safeParse({
      contactId: ownerId, contact: { displayName: 'Both' },
    }).success).toBe(false);
    expect(HyperCloudProjectContactInput.safeParse({ contactId: ownerId }).success).toBe(true);
    expect(HyperCloudProjectContactInput.safeParse({ contactId: ownerId, accessEmail: '' }).success).toBe(false);
    expect(HyperCloudRest.updateProjectContact.safeParse({ accessEmail: 'invalid' }).success).toBe(false);
    expect(HyperCloudRest.updateProjectContact.safeParse({ accessEmail: 'a@example.com' }).success).toBe(true);
    expect(HyperCloudProjectContactInput.safeParse({ contact: { displayName: 'Alice', email: 'alice@example.com' } }).success).toBe(true);

    expect(HyperCloudKanbanSyncInput.safeParse({
      clientRequestId: 'req-1', viewId: 'v1', rowId: 'r1', taskTitle: 'Ship',
      kind: 'status_changed', status: 'Done', assignees: [{ name: 'Lead', email: 'lead@example.com' }], postToChat: true,
    }).success).toBe(true);
    expect(HyperCloudWsRequest.safeParse({
      type: 'typing', requestId: 't1', workspaceId: wsId, roomId: projectId, typing: true,
    }).success).toBe(true);
    expect(HyperCloudRoom.safeParse({
      id: projectId, workspaceId: wsId, name: 'General', createdAt: '2026-12-01T10:00:00.000Z',
    }).success).toBe(true);
    expect(HyperCloudMessage.safeParse({
      roomId: projectId, seq: 1, text: 'Hi', createdAt: '2026-12-01T10:00:00.000Z',
      author: { kind: 'user', userId: ownerId }, runId: null,
      replyToSeq: null, messageKind: 'chat', metadata: null, reactions: [{ emoji: '👍', userIds: [ownerId] }],
    }).success).toBe(true);
    expect(HyperCloudRest.sendMessage.safeParse({
      clientRequestId: 'm1', text: 'Reply', replyToSeq: 1,
    }).success).toBe(true);

    const events = [
      { type: 'contacts_changed', workspaceId: wsId },
      { type: 'project_contacts_changed', workspaceId: wsId, projectId, roomId: projectId },
      { type: 'project_membership_changed', workspaceId: wsId, projectId, roomId: projectId, projectName: 'Alpha', action: 'added' },
      { type: 'project_channel_changed', workspaceId: wsId, projectId, roomId: projectId },
      {
        type: 'project_kanban_updated', workspaceId: wsId, projectId, roomId: projectId,
        viewId: 'v1', rowId: 'r1', taskTitle: 'Task', kind: 'created', status: null,
        assignees: [], actorUserId: ownerId, updatedAt: '2026-12-01T10:00:00.000Z',
      },
      { type: 'message_reaction_changed', workspaceId: wsId, roomId: projectId, seq: 1, reactions: [] },
      { type: 'typing', workspaceId: wsId, roomId: projectId, userId: ownerId, typing: false },
    ];
    for (const event of events) {
      expect(HyperCloudEvent.safeParse(event).success).toBe(true);
    }
  });
});

describe('HyperCloudProjects & rooms collaboration', () => {
  it('supports contact CRUD, duplicate email conflict, and scoped projectIds', async () => {
    const db = createMockDb();
    const projects = new HyperCloudProjects(db.pool);
    const created = await projects.createContact(
      { workspaceId: wsId, userId: ownerId },
      HyperCloudRest.createContact.parse({ displayName: 'External Partner', email: 'Partner@Example.com' }),
    );
    expect(created.userId).toBeNull();
    expect(db.events.some(e => e.payload.type === 'contacts_changed' && e.user_id === ownerId)).toBe(true);
    expect(db.events.every(e => e.room_id !== null || e.user_id !== null)).toBe(true);

    await expect(projects.createContact(
      { workspaceId: wsId, userId: ownerId },
      HyperCloudRest.createContact.parse({ displayName: 'Duplicate', email: 'partner@example.com' }),
    )).rejects.toMatchObject({ status: 409, code: 'contact_email_exists' });

    const updated = await projects.updateContact(
      { workspaceId: wsId, userId: ownerId, contactId: created.id },
      { email: 'lead@example.com', jobTitle: 'Architect' },
    );
    expect(updated.userId).toBe(leadId);
    expect(updated.jobTitle).toBe('Architect');

    await projects.deleteContact({ workspaceId: wsId, userId: ownerId, contactId: created.id });
    expect(await projects.listContacts({ workspaceId: wsId, userId: ownerId })).toEqual([]);
  });

  it('blocks privilege escalation and unauthorized cascade deletes via contacts endpoints', async () => {
    const db = createMockDb();
    const projects = new HyperCloudProjects(db.pool);
    const { project } = await projects.ensureProject({ workspaceId: wsId, userId: ownerId, projectId, hasProjectPath: async () => true }, { projectName: 'Security Project' });
    const ownerContact = (await projects.listProjectContacts({ workspaceId: wsId, userId: ownerId, projectId }))
      .find(c => c.userId === ownerId)!;

    await projects.addProjectContact(
      { workspaceId: wsId, userId: ownerId, projectId, hasProjectPath: async () => true },
      HyperCloudRest.addProjectContact.parse({
        contact: { displayName: 'Lead User', email: 'lead@example.com' },
        accessEmail: 'lead@example.com',
        role: 'lead',
      }),
    );
    const memberAdded = await projects.addProjectContact(
      { workspaceId: wsId, userId: ownerId, projectId, hasProjectPath: async () => true },
      HyperCloudRest.addProjectContact.parse({
        contact: { displayName: 'Member User', email: 'member@example.com' },
        accessEmail: 'member@example.com',
        role: 'member',
      }),
    );

    // Member cannot hijack owner or lead contact by changing email or editing profile fields.
    await expect(projects.updateContact(
      { workspaceId: wsId, userId: memberId, contactId: ownerContact.contactId },
      { email: 'member@example.com' },
    )).rejects.toMatchObject({ status: 403 });
    await expect(projects.updateContact(
      { workspaceId: wsId, userId: memberId, contactId: ownerContact.contactId },
      { jobTitle: 'Hijacked' },
    )).rejects.toMatchObject({ status: 403 });

    // Lead cannot reassign owner's email or delete owner's contact.
    await expect(projects.updateContact(
      { workspaceId: wsId, userId: leadId, contactId: ownerContact.contactId },
      { email: 'lead@example.com' },
    )).rejects.toMatchObject({ status: 403 });
    await expect(projects.deleteContact(
      { workspaceId: wsId, userId: leadId, contactId: ownerContact.contactId },
    )).rejects.toMatchObject({ status: 403 });

    // Owner cannot delete owner's contact while it is linked to a project (S2).
    await expect(projects.deleteContact(
      { workspaceId: wsId, userId: ownerId, contactId: ownerContact.contactId },
    )).rejects.toMatchObject({ status: 409, code: 'contact_linked_to_projects' });
    // Even a linked member contact must be removed from projects before workspace deletion (S2).
    await expect(projects.deleteContact(
      { workspaceId: wsId, userId: ownerId, contactId: memberAdded.contact.contactId },
    )).rejects.toMatchObject({ status: 409, code: 'contact_linked_to_projects' });

    // Self cannot hijack another workspace user's identity by swapping email to theirs.
    await expect(projects.updateContact(
      { workspaceId: wsId, userId: memberId, contactId: memberAdded.contact.contactId },
      { email: 'owner@example.com' },
    )).rejects.toMatchObject({ status: 409, code: 'contact_email_exists' });

    // Member cannot delete another user's linked contact or hijack via updateProjectContact.
    await expect(projects.deleteContact(
      { workspaceId: wsId, userId: memberId, contactId: ownerContact.contactId },
    )).rejects.toMatchObject({ status: 403 });

    // Sole project owner cannot be removed via removeProjectContact even if participant role is member.
    const ownerPart = db.participants.find(p => p.room_id === project.roomId && p.user_id === ownerId)!;
    ownerPart.role = 'member';
    await expect(projects.removeProjectContact(
      { workspaceId: wsId, userId: ownerId, projectId, contactId: ownerContact.contactId },
    )).rejects.toMatchObject({ status: 409, code: 'cannot_remove_sole_owner' });
    ownerPart.role = 'owner';

    // Non-creator member cannot edit or delete an unlinked contact created by owner.
    const privateContact = await projects.createContact(
      { workspaceId: wsId, userId: ownerId },
      HyperCloudRest.createContact.parse({ displayName: 'Private Vendor', email: 'vendor@example.com' }),
    );
    await expect(projects.updateContact(
      { workspaceId: wsId, userId: memberId, contactId: privateContact.id },
      { notes: 'tampered' },
    )).rejects.toMatchObject({ status: 403 });
    await expect(projects.deleteContact(
      { workspaceId: wsId, userId: memberId, contactId: privateContact.id },
    )).rejects.toMatchObject({ status: 403 });

    // Self cannot swap email to another workspace user via updateProjectContact (no existing contact with new email).
    const otherUserId = '88888888-8888-4888-8888-888888888888';
    db.users.set(otherUserId, { uuid: otherUserId, name: 'Target User', email: 'target@example.com', workspaceIds: new Set([wsId]) });
    await expect(projects.updateContact(
      { workspaceId: wsId, userId: memberId, contactId: memberAdded.contact.contactId },
      { email: 'target@example.com' },
    )).rejects.toMatchObject({ status: 409, code: 'contact_user_mismatch' });
    await expect(projects.updateProjectContact(
      { workspaceId: wsId, userId: memberId, projectId, contactId: memberAdded.contact.contactId },
      { contact: { email: 'target@example.com' } },
    )).rejects.toMatchObject({ status: 409, code: 'contact_user_mismatch' });
  });

  it('ensures project idempotently, resolves members, enforces roles, and syncs removal cleanup', async () => {
    const db = createMockDb();
    const projects = new HyperCloudProjects(db.pool);
    const ensured = await projects.ensureProject(
      { workspaceId: wsId, userId: ownerId, projectId, hasProjectPath: async () => true },
      { projectName: 'Apollo Launch' },
    );
    const roomId = ensured.project.roomId;
    expect(ensured.room.projectId).toBe(projectId);
    expect(ensured.project.contactCount).toBe(1);

    // Non-participant cannot access existing project channel via ensure.
    await expect(projects.ensureProject(
      { workspaceId: wsId, userId: outsiderId, projectId },
      { projectName: 'Hijack' },
    )).rejects.toMatchObject({ status: 403 });
    await expect(projects.ensureProject(
      { workspaceId: wsId, userId: memberId, projectId },
      { projectName: 'Apollo Launch' },
    )).rejects.toMatchObject({ status: 404 });

    // Add an unresolved contact directly to the project, then ensure resolves them once they join the workspace.
    const futureMemberEmail = 'future@example.com';
    const futureUserId = '77777777-7777-4777-8777-777777777777';
    const futureAdded = await projects.addProjectContact(
      { workspaceId: wsId, userId: ownerId, projectId, hasProjectPath: async () => true },
      HyperCloudRest.addProjectContact.parse({
        contact: { displayName: 'Future Teammate', email: futureMemberEmail },
        accessEmail: futureMemberEmail,
        role: 'member',
      }),
    );
    expect(futureAdded.contact.userId).toBeNull();
    db.users.set(futureUserId, { uuid: futureUserId, name: 'Future Teammate', email: futureMemberEmail, workspaceIds: new Set([wsId]) });

    const ensuredAgain = await projects.ensureProject(
      { workspaceId: wsId, userId: ownerId, projectId, hasProjectPath: async () => true },
      { projectName: 'Ignored Name' },
    );
    expect(ensuredAgain.project.roomId).toBe(roomId);
    expect(ensuredAgain.room.participants.some(p => p.userId === futureUserId)).toBe(true);

    // Add lead and member; lead appears online from mock workers table.
    const leadAdded = await projects.addProjectContact(
      { workspaceId: wsId, userId: ownerId, projectId, hasProjectPath: async () => true },
      HyperCloudRest.addProjectContact.parse({
        contact: { displayName: 'Lead User', email: 'lead@example.com' },
        accessEmail: 'lead@example.com',
        role: 'lead',
        roleLabel: 'Tech Lead',
        inChargeOf: 'Backend',
      }),
    );
    expect(leadAdded.roomId).toBe(roomId);
    expect(leadAdded.contact.online).toBe(true);
    expect(leadAdded.contact.workspaceMember).toBe(true);

    const memberAdded = await projects.addProjectContact(
      { workspaceId: wsId, userId: leadId, projectId, hasProjectPath: async () => true },
      HyperCloudRest.addProjectContact.parse({
        contact: { displayName: 'Member User', email: 'member@example.com' },
        accessEmail: 'member@example.com',
        role: 'member',
      }),
    );
    expect(memberAdded.contact.userId).toBe(memberId);

    // Lead cannot grant owner role.
    await expect(projects.updateProjectContact(
      { workspaceId: wsId, userId: leadId, projectId, contactId: memberAdded.contact.contactId },
      { role: 'owner' },
    )).rejects.toMatchObject({ status: 403 });

    // Cannot demote sole project owner.
    const list = await projects.listProjectContacts({ workspaceId: wsId, userId: ownerId, projectId });
    const ownerContact = list.find(c => c.userId === ownerId)!;
    await expect(projects.updateProjectContact(
      { workspaceId: wsId, userId: ownerId, projectId, contactId: ownerContact.contactId },
      { role: 'lead' },
    )).rejects.toMatchObject({ status: 409, code: 'cannot_demote_sole_owner' });

    // Member can toggle own favorite and update own profile, but cannot change role or edit others.
    const selfUpdated = await projects.updateProjectContact(
      { workspaceId: wsId, userId: memberId, projectId, contactId: memberAdded.contact.contactId },
      { favorite: true, contact: { jobTitle: 'QA' } },
    );
    expect(selfUpdated.favorite).toBe(true);
    expect(selfUpdated.contact.jobTitle).toBe('QA');
    await expect(projects.updateProjectContact(
      { workspaceId: wsId, userId: memberId, projectId, contactId: memberAdded.contact.contactId },
      { role: 'lead' },
    )).rejects.toMatchObject({ status: 403 });
    await expect(projects.updateProjectContact(
      { workspaceId: wsId, userId: memberId, projectId, contactId: leadAdded.contact.contactId },
      { favorite: true },
    )).rejects.toMatchObject({ status: 403 });

    // Rename project channel updates room name and rejects non-privileged member.
    await expect(projects.updateProject(
      { workspaceId: wsId, userId: memberId, projectId },
      { kanbanSyncEnabled: false },
    )).rejects.toMatchObject({ status: 403 });
    const renamed = await projects.updateProject(
      { workspaceId: wsId, userId: leadId, projectId },
      { projectName: 'Apollo v2' },
    );
    expect(renamed.projectName).toBe('Apollo v2');
    expect(db.rooms.get(roomId)?.name).toBe('Apollo v2');

    // Cannot remove room owner.
    await expect(projects.removeProjectContact(
      { workspaceId: wsId, userId: ownerId, projectId, contactId: ownerContact.contactId },
    )).rejects.toMatchObject({ status: 409, code: 'cannot_remove_owner' });

    // Add contribution + live run for member, then remove member and verify cleanup + removed event delivery.
    db.contributions.push({
      id: randomUUID(), room_id: roomId, owner_id: memberId, bot_id: 'bot-1',
      display_name: 'Member Bot', capabilities: ['chat'], revoked_at: null,
    });
    db.runs.push({
      id: randomUUID(), workspace_id: wsId, room_id: roomId, owner_id: memberId, requested_by: memberId,
      contribution_id: null, bot_id: 'bot-1', display_name: 'Member Bot', capabilities: null, prompt: 'hi',
      trigger_seq: null, schedule_id: null, status: 'running', progress: 50, worker_id: null, lease_token: null,
      lease_until: new Date(Date.now() + 60_000), started_at: new Date(), expires_at: new Date(Date.now() + 60_000),
      created_at: new Date(), updated_at: new Date(),
    });
    await projects.removeProjectContact(
      { workspaceId: wsId, userId: ownerId, projectId, contactId: memberAdded.contact.contactId },
    );
    expect(db.participants.some(p => p.room_id === roomId && p.user_id === memberId)).toBe(false);
    expect(db.contributions[0].revoked_at).not.toBeNull();
    expect(db.runs[0].status).toBe('cancelled');
    expect(db.events.some(e =>
      e.room_id === null && e.user_id === memberId &&
      e.payload.type === 'project_membership_changed' && e.payload.action === 'removed',
    )).toBe(true);
  });

  it('requires current visibility before seeding a room owner and restricts explicit shares to full access', async () => {
    const db = createMockDb();
    const projects = new HyperCloudProjects(db.pool);
    const hasProjectPath = vi.fn(async (_uid?: string) => false);
    const sharedProjectEmails = vi.fn(async (_access?: 'read' | 'full') => new Set<string>());
    const key = { workspaceId: wsId, userId: memberId, projectId, hasProjectPath, sharedProjectEmails };
    const ensure = () => projects.ensureProject(key, { projectName: 'Moved' });
    await expect(ensure()).rejects.toMatchObject({ status: 403 });
    expect(hasProjectPath).toHaveBeenCalledWith('456');
    expect(sharedProjectEmails).toHaveBeenCalledWith('full');
    expect(db.channels.size).toBe(0);
    expect(db.rooms.size).toBe(0);
    expect(db.participants).toHaveLength(0);
    db.guests.add(memberId);
    hasProjectPath.mockResolvedValue(true);
    await expect(ensure()).rejects.toMatchObject({ status: 403 });
    sharedProjectEmails.mockResolvedValue(new Set(['member@example.com']));
    expect((await ensure()).room.participants).toEqual([{ userId: memberId, role: 'owner' }]);
  });

  it('leaves matching addresses pending without page access and never grants guests through workspace visibility', async () => {
    const db = createMockDb();
    db.guests.add(leadId);
    const projects = new HyperCloudProjects(db.pool);
    const hasProjectPath = vi.fn(async (uid?: string) => uid === '123');
    const shares = new Set<string>();
    const key = { workspaceId: wsId, userId: ownerId, projectId, hasProjectPath, sharedProjectEmails: async () => shares };
    await projects.ensureProject(key, { projectName: 'Pending' });
    for (const email of ['member@example.com', 'lead@example.com']) {
      const saved = await projects.addProjectContact(key, HyperCloudRest.addProjectContact.parse({
        contact: { displayName: email, email }, accessEmail: email,
      }));
      expect(saved.contact).toMatchObject({ userId: null, workspaceMember: false });
    }
    await expect(projects.getProject({ ...key, userId: memberId })).rejects.toMatchObject({ status: 404 });
    expect((await projects.reconcileProject(key)).room.participants.map(p => p.userId)).toEqual([ownerId]);
    expect(db.events.some(e => e.payload.type === 'project_membership_changed' && e.user_id === memberId)).toBe(false);
    hasProjectPath.mockResolvedValue(true);
    expect((await projects.reconcileProject(key)).room.participants.map(p => p.userId)).toEqual([ownerId, memberId]);
    await expect(projects.getProject({ ...key, userId: leadId })).rejects.toMatchObject({ status: 404 });
    shares.add('lead@example.com');
    expect((await projects.getProject({ ...key, userId: leadId })).room.participants)
      .toContainEqual({ userId: leadId, role: 'member' });
  });

  it('checks the exact AppFlowy page and confirmed email when reading explicit page shares', async () => {
    const authority = new HyperCloudMembership('http://127.0.0.1', 0);
    const identity = { token: signToken(ownerId), userId: ownerId, expiresAt: Date.now() + 60_000 };
    const data = { view_id: projectId, shared_with: [{ email: 'Lead@Example.com', access_level: 10 }] };
    const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ code: 0, data }));
    const read = () => authority.sharedProjectEmails(identity, wsId, projectId);
    try {
      expect(await read()).toEqual(new Set(['lead@example.com']));
      expect(await authority.sharedProjectEmails(identity, wsId, projectId, 'full')).toEqual(new Set());
      data.shared_with[0].access_level = 50;
      expect(await authority.sharedProjectEmails(identity, wsId, projectId, 'full')).toEqual(new Set(['lead@example.com']));
      data.view_id = randomUUID();
      expect(await read()).toEqual(new Set());
      request.mockResolvedValueOnce(Response.json({ code: 1067 }));
      expect(await read()).toEqual(new Set());
    } finally {
      request.mockRestore();
    }
  });

  it('rejects private and incomplete AppFlowy folder paths, including ordinary private roots', async () => {
    const authority = new HyperCloudMembership('http://127.0.0.1', 0);
    const identity = { token: signToken(ownerId), userId: ownerId, expiresAt: Date.now() + 60_000 };
    const parent = randomUUID();
    const folder = {
      meta: { current_workspace: wsId },
      views: { [parent]: { id: parent, bid: wsId, extra: '' }, [projectId]: { id: projectId, bid: parent, extra: '' } },
      relation: { [wsId]: [{ id: parent }], [parent]: [{ id: projectId }] },
      section: { private: { '123': [] as { id: string }[] }, trash: {} },
    };
    const read = () => authority.hasProjectPath(identity, wsId, projectId);
    const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({ code: 0, data: { collab: { folder } } }));
    try {
      expect(await read()).toBe(true);
      folder.section.private['123'].push({ id: parent });
      expect(await read()).toBe(false);
      expect(await authority.hasProjectPath(identity, wsId, projectId, '456')).toBe(false);
      expect(await authority.hasProjectPath(identity, wsId, projectId, '123')).toBe(true);
      folder.views[parent].extra = JSON.stringify({ is_space: true, space_permission: 1 });
      expect(await authority.hasProjectPath(identity, wsId, projectId, '123')).toBe(true);
      expect(await authority.hasProjectPath(identity, wsId, projectId, '456')).toBe(false);
      folder.section.private['123'].pop();
      expect(await authority.hasProjectPath(identity, wsId, projectId, '123')).toBe(false);
      expect(await read()).toBe(false);
      folder.views[parent].extra = '';
      folder.relation[wsId] = [];
      expect(await read()).toBe(false);
      request.mockRejectedValueOnce(new Error('offline'));
      expect(await read()).toBe(false);
    } finally {
      request.mockRestore();
    }
  });

  it('lets late joiners claim only their linked projects and managers reconcile other pending contacts', async () => {
    const db = createMockDb();
    const projects = new HyperCloudProjects(db.pool);
    const rooms = new HyperCloudRooms(db.pool, 60_000);
    const first = { workspaceId: wsId, userId: ownerId, projectId, hasProjectPath: async () => true };
    const second = { ...first, projectId: randomUUID() };
    const { room } = await projects.ensureProject(first, { projectName: 'First' });
    await projects.ensureProject(second, { projectName: 'Second' });
    db.users.get(memberId)!.workspaceIds.clear();
    db.users.get(leadId)!.workspaceIds.clear();
    const pending = await projects.addProjectContact(first, HyperCloudRest.addProjectContact.parse({
      contact: { displayName: 'Future Member', email: 'MEMBER@example.com' },
      accessEmail: 'member@example.com',
    }));
    const contactId = pending.contact.contactId;
    await projects.addProjectContact(second, { contactId, role: 'lead' });
    const other = await projects.addProjectContact(first, HyperCloudRest.addProjectContact.parse({
      contact: { displayName: 'Future Lead', email: 'lead@example.com' }, role: 'lead',
      accessEmail: 'lead@example.com',
    }));
    const member = { ...first, userId: memberId };
    await expect(projects.getProject(member)).rejects.toMatchObject({ status: 403 });
    db.users.get(memberId)!.workspaceIds.add(wsId);
    db.users.get(leadId)!.workspaceIds.add(wsId);
    const opened = await projects.getProject(member);
    expect(opened.room.participants.map(p => p.userId)).toEqual([ownerId, memberId]);
    expect(db.contacts.get(other.contact.contactId)?.user_id).toBeNull();
    const notYetShared = { ...second, userId: memberId };
    await expect(projects.getProject(notYetShared)).rejects.toMatchObject({ status: 404 });
    expect((await projects.reconcileProject(second)).room.participants.map(p => p.userId)).toEqual([ownerId]);
    expect((await projects.listProjectContacts(second)).find(c => c.contactId === contactId))
      .toMatchObject({ role: 'lead', userId: null, workspaceMember: false, online: false });
    await expect(projects.updateProjectContact({ ...second, contactId }, {
      accessEmail: 'lead@example.com',
    })).rejects.toMatchObject({ code: 'contact_email_mismatch' });
    await expect(projects.addProjectContact(second, {
      contactId, accessEmail: 'lead@example.com',
    })).rejects.toMatchObject({ code: 'contact_email_mismatch' });
    expect(db.events.filter(e => e.payload.type === 'project_membership_changed' && e.user_id === memberId)).toHaveLength(1);
    const authorized = await projects.updateProjectContact({ ...second, contactId }, {
      role: 'member', accessEmail: 'member@example.com',
    });
    expect(authorized).toMatchObject({ userId: memberId, workspaceMember: true });
    await expect(projects.updateProjectContact({ ...notYetShared, contactId }, {
      accessEmail: 'member@example.com',
    })).rejects.toMatchObject({ status: 403 });
    expect((await projects.getProject({ ...second, userId: memberId })).room.participants)
      .toContainEqual({ userId: memberId, role: 'member' });
    expect(db.events.filter(e => e.payload.type === 'project_membership_changed' && e.user_id === memberId)).toHaveLength(2);
    await expect(projects.reconcileProject(member)).rejects.toMatchObject({ status: 403 });
    const reconciled = await projects.reconcileProject(first);
    expect(reconciled.room.participants).toContainEqual({ userId: leadId, role: 'member' });
    const before = db.events.length;
    await projects.reconcileProject({ ...first, userId: leadId });
    expect(db.events).toHaveLength(before);
    const roomKey = { workspaceId: wsId, roomId: room.id, userId: ownerId };
    await expect(rooms.remove(roomKey, memberId)).rejects.toMatchObject({ code: 'manage_project_contacts' });
    await projects.removeProjectContact({ ...first, contactId: pending.contact.contactId });
    await expect(rooms.grant(roomKey, memberId)).rejects.toMatchObject({ code: 'manage_project_contacts' });
    await expect(projects.getProject(member)).rejects.toMatchObject({ status: 404 });
  });

  it('keeps a saved role pending after an address edit until a manager verifies the new email', async () => {
    const db = createMockDb();
    const projects = new HyperCloudProjects(db.pool);
    const key = { workspaceId: wsId, userId: ownerId, projectId, hasProjectPath: async (uid?: string) => uid === '123',
      sharedProjectEmails: async () => new Set(['lead@example.com']) };
    await projects.ensureProject(key, { projectName: 'Private' });
    const { contact } = await projects.addProjectContact(key, HyperCloudRest.addProjectContact.parse({
      contact: { displayName: 'Lead', email: 'pending@example.com' }, role: 'lead', accessEmail: 'pending@example.com',
    }));
    const target = { ...key, contactId: contact.contactId };
    const pending = await projects.updateProjectContact(target, { contact: { email: 'lead@example.com' } });
    expect(pending).toMatchObject({ role: 'lead', userId: null, workspaceMember: false, online: false });
    await projects.updateProjectContact(target, { favorite: true });
    await projects.reconcileProject(key);
    await expect(projects.getProject({ ...key, userId: leadId })).rejects.toMatchObject({ status: 404 });
    expect(db.events.some(e => e.payload.type === 'project_membership_changed' && e.user_id === leadId)).toBe(false);
    const confirmed = await projects.addProjectContact(key, { contactId: contact.contactId, accessEmail: 'LEAD@example.com' });
    expect(confirmed.contact).toMatchObject({ role: 'lead', userId: leadId, workspaceMember: true, online: true });
    const kept = await projects.addProjectContact(key, { contactId: contact.contactId });
    expect(kept.contact).toMatchObject({ role: 'lead', userId: leadId, workspaceMember: true });
  });

  it('disabling the main bot revokes all owners’ main bots and cancels only their active runs', async () => {
    const db = createMockDb();
    const projects = new HyperCloudProjects(db.pool);
    const rooms = new HyperCloudRooms(db.pool, 60_000);
    const project = { workspaceId: wsId, userId: ownerId, projectId, hasProjectPath: async () => true };
    const { room } = await projects.ensureProject(project, { projectName: 'Bot project' });
    await projects.addProjectContact(project, HyperCloudRest.addProjectContact.parse({
      contact: { displayName: 'Member', email: 'member@example.com' },
      accessEmail: 'member@example.com',
    }));
    const owner = { workspaceId: wsId, roomId: room.id, userId: ownerId };
    const member = { ...owner, userId: memberId };
    const mainInput = { botId: 'main', displayName: 'Main Bot', capabilities: [], isMainBot: true };
    const main = await rooms.contribute(member, mainInput);
    expect(main.isMainBot).toBe(true);
    await rooms.contribute(owner, mainInput);
    const assigned = await rooms.contribute(member, { botId: 'other', displayName: 'Project Bot', capabilities: [] });
    for (const bot of [main, assigned]) {
      db.runs.push({
        id: randomUUID(), workspace_id: wsId, room_id: room.id, owner_id: memberId, requested_by: ownerId,
        contribution_id: bot.id, bot_id: bot.botId, display_name: bot.displayName, capabilities: [], prompt: 'hi',
        trigger_seq: null, schedule_id: null, status: 'running', progress: 50, worker_id: null, lease_token: null,
        lease_until: new Date(Date.now() + 60_000), started_at: new Date(), expires_at: new Date(Date.now() + 60_000),
        created_at: new Date(), updated_at: new Date(),
      });
    }
    await projects.updateProject(project, { mainBotEnabled: false });
    expect((await rooms.detail(member)).bots).toEqual([assigned]);
    expect(db.runs.map(r => r.status)).toEqual(['cancelled', 'running']);
    expect(db.events.some(e => e.payload.type === 'run_status' && e.room_id === room.id)).toBe(true);
    await expect(rooms.contribute(member, mainInput)).rejects.toMatchObject({ code: 'main_bot_disabled' });
    await expect(rooms.post(owner, {
      clientRequestId: 'disabled', text: 'help', mentionContributionId: main.id,
    })).rejects.toMatchObject({ status: 404 });
    await projects.updateProject(project, { mainBotEnabled: true });
    expect((await rooms.contribute(member, mainInput)).id).not.toBe(main.id);
  });

  it('handles kanbanSync idempotency, toggle, replyToSeq validation, and reaction toggling', async () => {
    const db = createMockDb();
    const projects = new HyperCloudProjects(db.pool);
    const rooms = new HyperCloudRooms(db.pool, 60_000);
    const { project } = await projects.ensureProject({ workspaceId: wsId, userId: ownerId, projectId, hasProjectPath: async () => true }, { projectName: 'Board Sync' });
    const roomId = project.roomId;

    const first = await projects.kanbanSync({ workspaceId: wsId, userId: ownerId, projectId }, {
      clientRequestId: 'k-1', viewId: 'v1', rowId: 'r1', taskTitle: 'Design API',
      kind: 'assigned', status: 'In Progress', assignees: [{ name: 'Owner', email: 'owner@example.com' }], postToChat: true,
    });
    expect(first.updated).toBe(true);
    expect(first.message?.messageKind).toBe('kanban');
    expect(first.message?.metadata).toMatchObject({ source: 'kanban', rowId: 'r1', kind: 'assigned' });
    expect(db.notifications.some(n => n.roomId === roomId && n.seq === 1)).toBe(true);

    const dup = await projects.kanbanSync({ workspaceId: wsId, userId: ownerId, projectId }, {
      clientRequestId: 'k-1', viewId: 'v1', rowId: 'r1', taskTitle: 'Design API',
      kind: 'assigned', status: 'In Progress', assignees: [{ name: 'Owner', email: 'owner@example.com' }], postToChat: true,
    });
    expect(dup.updated).toBe(false);
    expect(dup.message?.seq).toBe(1);

    await projects.updateProject({ workspaceId: wsId, userId: ownerId, projectId }, { kanbanSyncEnabled: false });
    const noPost = await projects.kanbanSync({ workspaceId: wsId, userId: ownerId, projectId }, {
      clientRequestId: 'k-2', viewId: 'v1', rowId: 'r1', taskTitle: 'Design API',
      kind: 'status_changed', status: 'Done', assignees: [], postToChat: true,
    });
    expect(noPost.updated).toBe(true);
    expect(noPost.message).toBeNull();

    await expect(rooms.post({ workspaceId: wsId, roomId, userId: ownerId }, {
      clientRequestId: 'm-bad-reply', text: 'Invalid reply', replyToSeq: 99,
    })).rejects.toMatchObject({ status: 404 });

    const reply = await rooms.post({ workspaceId: wsId, roomId, userId: ownerId }, {
      clientRequestId: 'm-reply', text: 'Looks good!', replyToSeq: 1,
    });
    expect(reply.message.replyToSeq).toBe(1);
    expect(reply.message.reactions).toEqual([]);

    const added = await rooms.toggleReaction({ workspaceId: wsId, roomId, userId: ownerId }, 1, '🚀');
    expect(added).toEqual([{ emoji: '🚀', userIds: [ownerId] }]);
    expect(db.events.some(e => e.payload.type === 'message_reaction_changed' && e.payload.seq === 1)).toBe(true);

    const history = await rooms.history({ workspaceId: wsId, roomId, userId: ownerId }, { afterSeq: 0, limit: 10 });
    expect(history.messages[0].reactions).toEqual([{ emoji: '🚀', userIds: [ownerId] }]);
    expect(history.messages[1].replyToSeq).toBe(1);

    const removed = await rooms.toggleReaction({ workspaceId: wsId, roomId, userId: ownerId }, 1, '🚀');
    expect(removed).toEqual([]);

    await expect(rooms.toggleReaction({ workspaceId: wsId, roomId, userId: ownerId }, 999, '👍'))
      .rejects.toMatchObject({ status: 404 });
  });

  it('enforces S1 can_manage_project/getProject, S3 inline reuse & cross-project edits, and S10 flat threads + worker replies', async () => {
    const db = createMockDb();
    const projects = new HyperCloudProjects(db.pool);
    const rooms = new HyperCloudRooms(db.pool, 60_000);
    const workers = new HyperCloudWorkers(db.pool, {
      HYPERCLOUD_LEASE_MS: 30_000,
      HYPERCLOUD_OFFLINE_EXPIRY_MS: 60_000,
    } as never);

    // S1: GET /projects/:id returns 404 without creating a channel; ensureProject checks can_manage_project.
    await expect(projects.getProject({ workspaceId: wsId, userId: ownerId, projectId }))
      .rejects.toMatchObject({ status: 404 });
    expect(db.channels.size).toBe(0);

    db.deniedProjectManagers.add(`${wsId}:${projectId}:${memberId}`);
    await expect(projects.ensureProject({ workspaceId: wsId, userId: memberId, projectId }, { projectName: 'Blocked' }))
      .rejects.toMatchObject({ status: 403 });
    expect(db.channels.size).toBe(0);

    const { project } = await projects.ensureProject({ workspaceId: wsId, userId: ownerId, projectId, hasProjectPath: async () => true }, { projectName: 'Project A' });
    const roomId = project.roomId;
    const fetched = await projects.getProject({ workspaceId: wsId, userId: ownerId, projectId });
    expect(fetched.project.roomId).toBe(roomId);
    await expect(projects.getProject({ workspaceId: wsId, userId: memberId, projectId }))
      .rejects.toMatchObject({ status: 404 });

    // S3: Inline add reuses existing contact profile without overwriting it.
    const existing = await projects.createContact(
      { workspaceId: wsId, userId: ownerId },
      HyperCloudRest.createContact.parse({ displayName: 'Original Name', email: 'reuse@example.com', jobTitle: 'Principal' }),
    );
    const reused = await projects.addProjectContact(
      { workspaceId: wsId, userId: ownerId, projectId, hasProjectPath: async () => true },
      HyperCloudRest.addProjectContact.parse({
        contact: { displayName: 'Overwritten Name', email: 'REUSE@example.com', jobTitle: 'Intern' },
        role: 'member',
      }),
    );
    expect(reused.contact.contactId).toBe(existing.id);
    expect(reused.contact.contact.displayName).toBe('Original Name');
    expect(reused.contact.contact.jobTitle).toBe('Principal');

    // S3: Cross-project nested patch.contact denied when caller is not privileged in every linked project.
    const projectB = '99999999-9999-4999-8999-999999999999';
    await projects.ensureProject({ workspaceId: wsId, userId: ownerId, projectId: projectB, hasProjectPath: async () => true }, { projectName: 'Project B' });
    await projects.addProjectContact(
      { workspaceId: wsId, userId: ownerId, projectId, hasProjectPath: async () => true },
      HyperCloudRest.addProjectContact.parse({ contact: { displayName: 'Lead', email: 'lead@example.com' }, role: 'lead', accessEmail: 'lead@example.com' }),
    );
    await projects.addProjectContact(
      { workspaceId: wsId, userId: ownerId, projectId: projectB },
      HyperCloudRest.addProjectContact.parse({ contactId: existing.id, role: 'member' }),
    );
    // Lead is privileged in Project A, NOT in Project B -> nested contact edit must fail with 403.
    await expect(projects.updateProjectContact(
      { workspaceId: wsId, userId: leadId, projectId, contactId: existing.id },
      { contact: { jobTitle: 'Cross-Project Tamper' } },
    )).rejects.toMatchObject({ status: 403 });

    // S10: Flat Slack thread normalization on nested replies + idempotent retry.
    const rootMsg = await rooms.post({ workspaceId: wsId, roomId, userId: ownerId }, {
      clientRequestId: 's10-root', text: 'Thread root',
    });
    const firstReply = await rooms.post({ workspaceId: wsId, roomId, userId: ownerId }, {
      clientRequestId: 's10-reply-1', text: 'First reply', replyToSeq: rootMsg.message.seq,
    });
    expect(firstReply.message.replyToSeq).toBe(rootMsg.message.seq);
    const nestedReply = await rooms.post({ workspaceId: wsId, roomId, userId: ownerId }, {
      clientRequestId: 's10-reply-2', text: 'Nested reply', replyToSeq: firstReply.message.seq,
    });
    expect(nestedReply.message.replyToSeq).toBe(rootMsg.message.seq);
    const retryNested = await rooms.post({ workspaceId: wsId, roomId, userId: ownerId }, {
      clientRequestId: 's10-reply-2', text: 'Nested reply', replyToSeq: firstReply.message.seq,
    });
    expect(retryNested.message.seq).toBe(nestedReply.message.seq);

    // Existing data can still refer to a reply instead of its root.
    db.messages.find(m => Number(m.seq) === nestedReply.message.seq)!.reply_to_seq = String(firstReply.message.seq);
    const deep = { clientRequestId: 'legacy-chain', text: 'Deep reply', replyToSeq: nestedReply.message.seq };
    const actor = { workspaceId: wsId, roomId, userId: ownerId };
    expect((await rooms.post(actor, deep)).message.replyToSeq).toBe(rootMsg.message.seq);
    expect((await rooms.post(actor, deep)).message.replyToSeq).toBe(rootMsg.message.seq);

    // S10: Worker report attaches threaded trigger reply to thread root, channel-root trigger to channel root.
    const workerId = randomUUID();
    const sessionId = randomUUID();
    const leaseToken = randomUUID();
    db.activeWorkers.set(`${ownerId}:${workerId}`, { session_id: sessionId, alive_until: new Date(Date.now() + 60_000) });

    const threadedRunId = randomUUID();
    db.runs.push({
      id: threadedRunId, workspace_id: wsId, room_id: roomId, owner_id: ownerId, requested_by: ownerId,
      contribution_id: null, bot_id: 'bot-1', display_name: 'Main Bot', capabilities: null, prompt: 'help',
      trigger_seq: String(nestedReply.message.seq), schedule_id: null, status: 'running', progress: 50,
      worker_id: workerId, lease_token: leaseToken, lease_until: new Date(Date.now() + 60_000),
      started_at: new Date(), expires_at: new Date(Date.now() + 60_000), created_at: new Date(), updated_at: new Date(),
    });
    await workers.report(
      { userId: ownerId, workerId, sessionId },
      { type: 'report_run', requestId: 'rep-1', workspaceId: wsId, runId: threadedRunId, leaseToken, status: 'succeeded', result: 'Threaded bot reply' },
    );
    const botThreadMsg = db.messages.find(m => m.run_id === threadedRunId)!;
    expect(Number(botThreadMsg.reply_to_seq)).toBe(rootMsg.message.seq);

    const rootRunId = randomUUID();
    db.runs.push({
      id: rootRunId, workspace_id: wsId, room_id: roomId, owner_id: ownerId, requested_by: ownerId,
      contribution_id: null, bot_id: 'bot-1', display_name: 'Main Bot', capabilities: null, prompt: 'summary',
      trigger_seq: String(rootMsg.message.seq), schedule_id: null, status: 'running', progress: 50,
      worker_id: workerId, lease_token: leaseToken, lease_until: new Date(Date.now() + 60_000),
      started_at: new Date(), expires_at: new Date(Date.now() + 60_000), created_at: new Date(), updated_at: new Date(),
    });
    await workers.report(
      { userId: ownerId, workerId, sessionId },
      { type: 'report_run', requestId: 'rep-2', workspaceId: wsId, runId: rootRunId, leaseToken, status: 'succeeded', result: 'Root bot reply' },
    );
    const botRootMsg = db.messages.find(m => m.run_id === rootRunId)!;
    expect(botRootMsg.reply_to_seq).toBeNull();
  });
});

describe('HyperCloudProjects HTTP routing', () => {
  it('routes contacts, projects, kanban-sync, and reactions with auth and validation', async () => {
    const db = createMockDb();
    const projects = new HyperCloudProjects(db.pool);
    const rooms = new HyperCloudRooms(db.pool, 60_000);
    const membership = new HyperCloudMembership('http://127.0.0.1', 0);
    vi.spyOn(membership, 'require').mockResolvedValue();
    vi.spyOn(membership, 'hasProjectPath').mockResolvedValue(true);
    const handler = hyperCloudHttp({
      pool: db.pool, membership, jwtSecret: secret, rate: new HyperCloudRateLimit(100),
      rooms, projects, schedules: undefined as never, reminders: undefined as never,
    });

    async function call(method: string, path: string, user?: string, payload?: unknown) {
      let status = 0;
      let raw: string | undefined;
      const req = {
        complete: true, method, url: `${hyperCloudApi}/workspaces/${wsId}${path}`,
        headers: { ...(user ? { authorization: `Bearer ${signToken(user)}` } : {}), 'content-type': 'application/json' },
        async *iterator() { if (payload !== undefined) yield Buffer.from(JSON.stringify(payload)); },
      };
      const res = {
        destroyed: false, setHeader() {},
        writeHead(code: number) { status = code; return this; },
        end(value?: string) { raw = value; return this; },
      };
      await handler(req as unknown as IncomingMessage, res as unknown as ServerResponse);
      return { status, body: raw ? JSON.parse(raw) : undefined };
    }

    expect((await call('GET', '/contacts')).status).toBe(401);
    const created = await call('POST', '/contacts', ownerId, { displayName: 'Ada', email: 'ada@example.com' });
    expect(created.status).toBe(201);
    expect((await call('POST', '/contacts', ownerId, { displayName: 'Ada', email: 'ada@example.com' })).status).toBe(409);
    expect((await call('GET', '/contacts', ownerId)).body).toHaveLength(1);
    expect((await call('GET', '/contacts?query=ada', ownerId)).body).toHaveLength(1);
    expect((await call('GET', '/contacts?query=nomatch', ownerId)).body).toHaveLength(0);
    expect((await call('PATCH', `/contacts/${created.body.id}`, ownerId, {
      company: 'HyperTask', personalEmail: 'ada.home@personal.test', tags: ['vip-partner'],
    })).status).toBe(200);
    expect((await call('GET', '/contacts?query=hypertask', ownerId)).body).toHaveLength(1);
    expect((await call('GET', '/contacts?query=personal.test', ownerId)).body).toHaveLength(1);
    expect((await call('GET', '/contacts?query=vip-partner', ownerId)).body).toHaveLength(1);
    expect((await call('POST', '/contacts', ownerId, { displayName: 'Bad', avatarUrl: 'data:image/svg+xml;base64,AA==' })).status).toBe(400);
    expect((await call('GET', `/projects/${projectId}`, ownerId)).status).toBe(404);
    expect(db.channels.size).toBe(0);

    const ensured = await call('POST', `/projects/${projectId}/ensure`, ownerId, { projectName: 'Core' });
    expect(ensured.status).toBe(200);
    expect((await call('GET', `/projects/${projectId}`, ownerId)).status).toBe(200);
    expect((await call('POST', `/projects/${projectId}/reconcile`, ownerId)).body).toEqual(ensured.body);
    const roomId = ensured.body.project.roomId as string;
    expect((await call('GET', '/projects', ownerId)).body).toHaveLength(1);
    expect((await call('PATCH', `/projects/${projectId}`, ownerId, { mainBotEnabled: false })).body.mainBotEnabled).toBe(false);

    const linked = await call('POST', `/projects/${projectId}/contacts`, ownerId, {
      contactId: created.body.id, role: 'viewer',
    });
    expect(linked.status).toBe(200);
    expect((await call('GET', `/projects/${projectId}/contacts`, ownerId)).body).toHaveLength(2);
    expect((await call('PATCH', `/projects/${projectId}/contacts/${created.body.id}`, ownerId, { role: 'member' })).status).toBe(200);

    const synced = await call('POST', `/projects/${projectId}/kanban-sync`, ownerId, {
      clientRequestId: 'http-k1', viewId: 'v1', rowId: 'r1', taskTitle: 'Ship HTTP',
      kind: 'created', assignees: [], postToChat: true,
    });
    expect(synced.status).toBe(200);
    expect(synced.body.message.seq).toBe(1);

    const reacted = await call('POST', `/rooms/${roomId}/messages/1/reactions`, ownerId, { emoji: '🎉' });
    expect(reacted.status).toBe(200);
    expect(reacted.body).toEqual([{ emoji: '🎉', userIds: [ownerId] }]);
    expect((await call('POST', `/rooms/${roomId}/messages/999/reactions`, ownerId, { emoji: '🎉' })).status).toBe(404);
    expect((await call('POST', `/rooms/${roomId}/messages/1/reactions`, ownerId, { emoji: '' })).status).toBe(400);

    expect((await call('DELETE', `/projects/${projectId}/contacts/${created.body.id}`, ownerId)).status).toBe(204);
    expect((await call('DELETE', `/contacts/${created.body.id}`, ownerId)).status).toBe(204);
    expect((await call('DELETE', `/contacts/${created.body.id}`, ownerId)).status).toBe(404);
  });
});

describe('HyperCloudSockets typing broadcast and subscription cap', () => {
  it('broadcasts ephemeral typing only to other subscribed sockets in the same room and allows up to 32 subscriptions', async () => {
    const db = createMockDb();
    const roomIds: string[] = [];
    for (let i = 0; i < 33; i++) {
      const id = randomUUID();
      db.rooms.set(id, { id, workspace_id: wsId, name: `Room ${i}`, seq: 0, project_id: null, created_at: new Date() });
      db.participants.push({ room_id: id, user_id: ownerId, role: 'owner' });
      db.participants.push({ room_id: id, user_id: leadId, role: 'member' });
      roomIds.push(id);
    }

    const membership = new HyperCloudMembership('http://127.0.0.1', 0);
    vi.spyOn(membership, 'require').mockResolvedValue();
    const server = createServer((_req, res) => { res.writeHead(404).end(); });
    const sockets = new HyperCloudSockets(server, {
      pool: db.pool, membership, rate: new HyperCloudRateLimit(200),
      workers: { disconnect: vi.fn(), refresh: vi.fn().mockResolvedValue(true) } as never,
      jwtSecret: secret,
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;

    async function connect(userId: string) {
      const ws = new WebSocket(`ws://127.0.0.1:${port}${hyperCloudWs}`, 'hypercloud.v1');
      const inbox: Array<Record<string, unknown>> = [];
      ws.on('message', data => inbox.push(JSON.parse(data.toString())));
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
      const waitFor = async (predicate: (msg: Record<string, unknown>) => boolean) => {
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline) {
          const idx = inbox.findIndex(predicate);
          if (idx >= 0) return inbox.splice(idx, 1)[0];
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error(`Timed out waiting for WS message. Inbox: ${JSON.stringify(inbox)}`);
      };
      ws.send(JSON.stringify({ type: 'auth', token: signToken(userId) }));
      await waitFor(m => m.type === 'authenticated');
      return { ws, inbox, waitFor };
    }

    try {
      const sender = await connect(ownerId);
      const receiver = await connect(leadId);
      const otherRoom = await connect(leadId);

      // Sender subscribes to 32 rooms (succeeds), 33rd fails with too_many_subscriptions.
      for (let i = 0; i < 32; i++) {
        sender.ws.send(JSON.stringify({ type: 'subscribe', requestId: `s-${i}`, workspaceId: wsId, roomId: roomIds[i], afterSeq: 0 }));
        await sender.waitFor(m => m.type === 'subscribed' && m.requestId === `s-${i}`);
      }
      sender.ws.send(JSON.stringify({ type: 'subscribe', requestId: 's-32', workspaceId: wsId, roomId: roomIds[32], afterSeq: 0 }));
      const capError = await sender.waitFor(m => m.type === 'error' && m.requestId === 's-32');
      expect(capError.error).toBe('too_many_subscriptions');

      receiver.ws.send(JSON.stringify({ type: 'subscribe', requestId: 'r-0', workspaceId: wsId, roomId: roomIds[0], afterSeq: 0 }));
      await receiver.waitFor(m => m.type === 'subscribed' && m.requestId === 'r-0');
      otherRoom.ws.send(JSON.stringify({ type: 'subscribe', requestId: 'o-1', workspaceId: wsId, roomId: roomIds[1], afterSeq: 0 }));
      await otherRoom.waitFor(m => m.type === 'subscribed' && m.requestId === 'o-1');

      sender.ws.send(JSON.stringify({ type: 'typing', requestId: 't-1', workspaceId: wsId, roomId: roomIds[0], typing: true }));
      const typing = await receiver.waitFor(m => m.type === 'typing');
      expect(typing).toEqual({ type: 'typing', workspaceId: wsId, roomId: roomIds[0], userId: ownerId, typing: true });

      // Sender and socket subscribed only to another room do not receive the typing event; no DB event persisted.
      await new Promise(resolve => setTimeout(resolve, 40));
      expect(sender.inbox.some(m => m.type === 'typing')).toBe(false);
      expect(otherRoom.inbox.some(m => m.type === 'typing')).toBe(false);
      expect(db.events.some(e => e.payload.type === 'typing')).toBe(false);

      // Typing in unsubscribed room fails.
      otherRoom.ws.send(JSON.stringify({ type: 'typing', requestId: 't-bad', workspaceId: wsId, roomId: roomIds[0], typing: true }));
      const err = await otherRoom.waitFor(m => m.type === 'error' && m.requestId === 't-bad');
      expect(err.error).toBe('not_subscribed');
    } finally {
      await sockets.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
