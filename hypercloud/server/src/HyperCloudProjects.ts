import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { HyperCloudConflict, HyperCloudDenied, HyperCloudMissing } from './HyperCloudAuth.js';
import {
  hyperCloudTransaction, liveRunSql, messageView, one, recordRunChange, roomView,
} from './HyperCloudDatabase.js';
import type {
  HyperCloudMessageRow, HyperCloudQuery, HyperCloudRoomRow, HyperCloudRunRow, HyperCloudTransaction,
} from './HyperCloudDatabase.js';
import type {
  HyperCloudContact,
  HyperCloudContactInput,
  HyperCloudContactLink,
  HyperCloudContactPatch,
  HyperCloudContactSource,
  HyperCloudKanbanSyncInput,
  HyperCloudProjectChannel,
  HyperCloudProjectChannelPatch,
  HyperCloudProjectContact,
  HyperCloudProjectContactInput,
  HyperCloudProjectContactPatch,
  HyperCloudProjectEnsureInput,
  HyperCloudProjectRole,
} from './HyperCloudProtocol.js';
import {
  appendHyperCloudMessage,
  findHyperCloudRoom,
  isHyperCloudMember,
  listHyperCloudBots,
  loadHyperCloudReactions,
  requireHyperCloudRoom,
} from './HyperCloudRooms.js';

interface Actor {
  workspaceId: string;
  userId: string;
}
interface ContactKey extends Actor {
  contactId: string;
}
interface ProjectKey extends Actor {
  projectId: string;
  hasProjectPath?: (privateOwnerUid?: string) => Promise<boolean>;
  sharedProjectEmails?: (access?: 'read' | 'full') => Promise<Set<string>>;
}
interface ProjectContactKey extends ProjectKey {
  contactId: string;
}

interface ContactRow {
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
  links: HyperCloudContactLink[];
  tags: string[];
  avatar_url: string;
  source: HyperCloudContactSource;
  favorite: boolean;
  notes: string;
  created_by: string;
  created_at: Date;
  updated_at: Date;
  project_ids?: string[];
}

interface ProjectChannelRow {
  workspace_id: string;
  project_id: string;
  room_id: string;
  project_name: string;
  main_bot_enabled: boolean;
  kanban_sync_enabled: boolean;
  created_by: string;
  created_at: Date;
  updated_at: Date;
  contact_count?: number;
}

interface ProjectContactJoinedRow {
  workspace_id: string;
  project_id: string;
  contact_id: string;
  role: HyperCloudProjectRole;
  role_label: string;
  in_charge_of: string;
  responsibilities: string[];
  favorite: boolean;
  added_by: string;
  added_at: Date;
  updated_at: Date;
  online: boolean;
  workspace_member: boolean;
  project_user_id: string | null;
  c_id: string;
  c_workspace_id: string;
  c_user_id: string | null;
  c_display_name: string;
  c_email: string;
  c_personal_email: string;
  c_work_phone: string;
  c_personal_phone: string;
  c_company: string;
  c_job_title: string;
  c_department: string;
  c_office: string;
  c_birthday: string;
  c_links: HyperCloudContactLink[];
  c_tags: string[];
  c_avatar_url: string;
  c_source: HyperCloudContactSource;
  c_favorite: boolean;
  c_notes: string;
  c_created_by: string;
  c_created_at: Date;
  c_updated_at: Date;
}

const isPgUniqueViolation = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';

function contactView(row: ContactRow, projectIds?: string[]): HyperCloudContact {
  const result: HyperCloudContact = {
    id: row.id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    displayName: row.display_name,
    email: row.email,
    personalEmail: row.personal_email,
    workPhone: row.work_phone,
    personalPhone: row.personal_phone,
    company: row.company,
    jobTitle: row.job_title,
    department: row.department,
    office: row.office,
    birthday: row.birthday,
    links: row.links ?? [],
    tags: row.tags ?? [],
    avatarUrl: row.avatar_url,
    source: row.source,
    favorite: row.favorite,
    notes: row.notes,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
  if (projectIds !== undefined) result.projectIds = projectIds;
  else if (row.project_ids !== undefined) result.projectIds = row.project_ids;
  return result;
}

function projectChannelView(row: ProjectChannelRow, contactCount?: number): HyperCloudProjectChannel {
  const result: HyperCloudProjectChannel = {
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    roomId: row.room_id,
    projectName: row.project_name,
    mainBotEnabled: row.main_bot_enabled,
    kanbanSyncEnabled: row.kanban_sync_enabled,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
  if (contactCount !== undefined) result.contactCount = contactCount;
  else if (row.contact_count !== undefined) result.contactCount = Number(row.contact_count);
  return result;
}

function projectContactJoinedView(row: ProjectContactJoinedRow): HyperCloudProjectContact {
  const contact: HyperCloudContact = {
    id: row.c_id,
    workspaceId: row.c_workspace_id,
    userId: row.c_user_id,
    displayName: row.c_display_name,
    email: row.c_email,
    personalEmail: row.c_personal_email,
    workPhone: row.c_work_phone,
    personalPhone: row.c_personal_phone,
    company: row.c_company,
    jobTitle: row.c_job_title,
    department: row.c_department,
    office: row.c_office,
    birthday: row.c_birthday,
    links: row.c_links ?? [],
    tags: row.c_tags ?? [],
    avatarUrl: row.c_avatar_url,
    source: row.c_source,
    favorite: row.c_favorite,
    notes: row.c_notes,
    createdBy: row.c_created_by,
    createdAt: row.c_created_at.toISOString(),
    updatedAt: row.c_updated_at.toISOString(),
  };
  return {
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    contactId: row.contact_id,
    role: row.role,
    roleLabel: row.role_label,
    inChargeOf: row.in_charge_of,
    responsibilities: row.responsibilities ?? [],
    favorite: row.favorite,
    addedBy: row.added_by,
    addedAt: row.added_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    contact,
    userId: row.project_user_id,
    online: Boolean(row.workspace_member && row.online),
    workspaceMember: Boolean(row.workspace_member),
  };
}

const projectContactJoinSelect = `SELECT pc.*,
  c.id AS c_id, c.workspace_id AS c_workspace_id, c.user_id AS c_user_id,
  c.display_name AS c_display_name, c.email AS c_email, c.personal_email AS c_personal_email,
  c.work_phone AS c_work_phone, c.personal_phone AS c_personal_phone,
  c.company AS c_company, c.job_title AS c_job_title, c.department AS c_department,
  c.office AS c_office, c.birthday AS c_birthday, c.links AS c_links, c.tags AS c_tags,
  c.avatar_url AS c_avatar_url, c.source AS c_source, c.favorite AS c_favorite,
  c.notes AS c_notes, c.created_by AS c_created_by, c.created_at AS c_created_at,
  c.updated_at AS c_updated_at,
  p.user_id AS project_user_id,
  CASE WHEN p.user_id IS NOT NULL THEN EXISTS (
    SELECT 1 FROM hypercloud.workers w WHERE w.user_id = p.user_id AND w.alive_until > clock_timestamp()
  ) ELSE false END AS online,
  CASE WHEN p.user_id IS NOT NULL THEN hypercloud.is_workspace_member(pc.workspace_id, p.user_id)
  ELSE false END AS workspace_member
FROM hypercloud.project_contacts pc
JOIN hypercloud.contacts c ON c.id = pc.contact_id AND c.workspace_id = pc.workspace_id
JOIN hypercloud.project_channels ch ON ch.workspace_id = pc.workspace_id AND ch.project_id = pc.project_id
LEFT JOIN hypercloud.participants p ON p.room_id = ch.room_id AND p.user_id = c.user_id
  AND (p.role = 'owner' OR lower(pc.access_email) = lower(c.email))`;

function verifiedAccessEmail(email: string, requested?: string, existing?: string | null) {
  if (requested !== undefined && (!email || requested.toLowerCase() !== email.toLowerCase())) {
    throw HyperCloudConflict('contact_email_mismatch');
  }
  return requested ?? (existing?.toLowerCase() === email.toLowerCase() ? existing : null);
}

function formatKanbanMessage(input: HyperCloudKanbanSyncInput): string {
  const statusSuffix = input.status ? ` (${input.status})` : '';
  let text: string;
  switch (input.kind) {
    case 'assigned': {
      const names = input.assignees.map(a => a.name).join(', ') || 'unassigned';
      text = `Assigned "${input.taskTitle}" to ${names}${statusSuffix}`;
      break;
    }
    case 'status_changed':
      text = `Moved "${input.taskTitle}" to ${input.status || 'updated'}`;
      break;
    case 'created':
      text = `Created task "${input.taskTitle}"${statusSuffix}`;
      break;
    case 'updated':
      text = `Updated task "${input.taskTitle}"${statusSuffix}`;
      break;
  }
  return text.length > 16_384 ? text.slice(0, 16_381) + '...' : text;
}

async function emitContactsChanged(tx: HyperCloudTransaction, workspaceId: string) {
  const { rows } = await tx.db.query<{ user_id: string }>(`SELECT u.uuid AS user_id
    FROM public.af_workspace_member m
      JOIN public.af_user u ON u.uid = m.uid
      JOIN public.af_workspace w ON w.workspace_id = m.workspace_id
    WHERE m.workspace_id = $1 AND u.deleted_at IS NULL AND w.deleted_at IS NULL
    LIMIT 500`, [workspaceId]);
  for (const row of rows) {
    tx.events.push({
      workspaceId, roomId: null, userId: row.user_id,
      payload: { type: 'contacts_changed', workspaceId },
    });
  }
}

async function resolveWorkspaceUserByEmail(db: HyperCloudQuery, workspaceId: string, email: string): Promise<string | null> {
  const trimmed = email.trim();
  if (!trimmed) return null;
  const row = await one<{ user_id: string }>(db, `SELECT u.uuid AS user_id
    FROM public.af_workspace_member m
      JOIN public.af_user u ON u.uid = m.uid
      JOIN public.af_workspace w ON w.workspace_id = m.workspace_id
    WHERE m.workspace_id = $1 AND lower(u.email) = lower($2)
      AND u.deleted_at IS NULL AND w.deleted_at IS NULL
    LIMIT 1`, [workspaceId, trimmed]);
  return row?.user_id ?? null;
}

async function findProjectChannel(db: HyperCloudQuery, workspaceId: string, projectId: string) {
  return one<ProjectChannelRow>(db,
    'SELECT * FROM hypercloud.project_channels WHERE workspace_id = $1 AND project_id = $2',
    [workspaceId, projectId]);
}

async function requireProjectChannel(db: HyperCloudQuery, workspaceId: string, projectId: string) {
  const channel = await findProjectChannel(db, workspaceId, projectId);
  if (!channel) throw HyperCloudMissing();
  return channel;
}

async function getCallerProjectRole(db: HyperCloudQuery, key: ProjectKey): Promise<HyperCloudProjectRole | null> {
  const row = await one<{ role: HyperCloudProjectRole }>(db, `SELECT pc.role
    FROM hypercloud.project_contacts pc
    JOIN hypercloud.contacts c ON c.id = pc.contact_id AND c.workspace_id = pc.workspace_id
    WHERE pc.workspace_id = $1 AND pc.project_id = $2 AND c.user_id = $3
      AND lower(pc.access_email) = lower(c.email)
    ORDER BY CASE pc.role WHEN 'owner' THEN 1 WHEN 'lead' THEN 2 WHEN 'member' THEN 3 ELSE 4 END
    LIMIT 1`, [key.workspaceId, key.projectId, key.userId]);
  return row?.role ?? null;
}

async function readRoomDetail(db: HyperCloudQuery, workspaceId: string, room: HyperCloudRoomRow) {
  const { rows: participants } = await db.query<{ userId: string; role: 'owner' | 'member' }>(
    `SELECT user_id AS "userId", role
     FROM hypercloud.participants WHERE room_id = $1 AND hypercloud.is_workspace_member($2, user_id)
     ORDER BY role DESC, user_id`,
    [room.id, workspaceId],
  );
  const bots = await listHyperCloudBots(db, { workspaceId, roomId: room.id });
  return { ...roomView(room), currentSeq: Number(room.seq), participants, bots };
}

async function projectContactCount(db: HyperCloudQuery, workspaceId: string, projectId: string): Promise<number> {
  const row = await one<{ count: number }>(db,
    'SELECT COUNT(*)::int AS count FROM hypercloud.project_contacts WHERE workspace_id = $1 AND project_id = $2',
    [workspaceId, projectId]);
  return Number(row?.count ?? 0);
}

async function resolveProjectContacts(
  tx: HyperCloudTransaction,
  channel: ProjectChannelRow,
  key: ProjectKey,
  only: { userId?: string; contactId?: string } = {},
) {
  const { workspace_id: workspaceId, project_id: projectId, room_id: roomId } = channel;
  const resolved = await tx.db.query<{ id: string; user_id: string }>(`UPDATE hypercloud.contacts c
    SET user_id = m.user_id, updated_at = clock_timestamp()
    FROM (
      SELECT DISTINCT ON (c2.id) c2.id, c2.email, u.uuid AS user_id
      FROM hypercloud.project_contacts pc
      JOIN hypercloud.contacts c2 ON c2.id = pc.contact_id AND c2.workspace_id = pc.workspace_id
      JOIN public.af_workspace_member wm ON wm.workspace_id = pc.workspace_id
      JOIN public.af_user u ON u.uid = wm.uid
      JOIN public.af_workspace w ON w.workspace_id = wm.workspace_id
      WHERE pc.workspace_id = $1 AND pc.project_id = $2
        AND c2.user_id IS NULL AND c2.email <> ''
        AND lower(pc.access_email) = lower(c2.email)
        AND lower(u.email) = lower(c2.email)
        AND ($3::uuid IS NULL OR u.uuid = $3)
        AND ($4::uuid IS NULL OR pc.contact_id = $4)
        AND u.deleted_at IS NULL AND w.deleted_at IS NULL
    ) m
    WHERE c.id = m.id AND c.user_id IS NULL AND c.email = m.email
    RETURNING c.id, c.user_id`, [workspaceId, projectId, only.userId, only.contactId]);

  // Moving a page changes its visibility without updating collab ownership
  // or the creator's collab permission. Verify the current path or page share.
  const members = await tx.db.query<{
    user_id: string; email: string; workspace_access: boolean;
  }>(`SELECT DISTINCT c.user_id, u.email,
      r.name IN ('Owner','Member') AS workspace_access
    FROM hypercloud.project_contacts pc
    JOIN hypercloud.contacts c ON c.id = pc.contact_id AND c.workspace_id = pc.workspace_id
    JOIN public.af_user u ON u.uuid = c.user_id AND lower(u.email) = lower(c.email)
    JOIN public.af_workspace_member wm ON wm.workspace_id = pc.workspace_id AND wm.uid = u.uid
    JOIN public.af_roles r ON r.id = wm.role_id
    JOIN public.af_collab page ON page.workspace_id = pc.workspace_id AND page.oid = pc.project_id AND page.deleted_at IS NULL
    WHERE pc.workspace_id = $1 AND pc.project_id = $2
      AND c.user_id IS NOT NULL
      AND lower(pc.access_email) = lower(c.email)
      AND ($4::uuid IS NULL OR c.user_id = $4)
      AND ($5::uuid IS NULL OR pc.contact_id = $5)
      AND hypercloud.is_workspace_member($1, c.user_id)
      AND NOT EXISTS (
        SELECT 1 FROM hypercloud.participants p WHERE p.room_id = $3 AND p.user_id = c.user_id
      )`, [workspaceId, projectId, roomId, only.userId, only.contactId]);

  let participantsAdded = false;
  let publicPath: boolean | undefined;
  let sharedEmails: Set<string> | undefined;
  for (const member of members.rows) {
    if (member.workspace_access) publicPath ??= await key.hasProjectPath?.() ?? false;
    if (!member.workspace_access || !publicPath) {
      sharedEmails ??= await key.sharedProjectEmails?.() ?? new Set();
      if (!sharedEmails.has(member.email.trim().toLowerCase())) continue;
    }
    const inserted = await tx.db.query(
      "INSERT INTO hypercloud.participants (room_id, user_id, role) VALUES ($1,$2,'member') ON CONFLICT (room_id, user_id) DO NOTHING RETURNING user_id",
      [roomId, member.user_id],
    );
    if ((inserted.rowCount ?? inserted.rows.length) > 0) {
      participantsAdded = true;
      tx.events.push({
        workspaceId, roomId: null, userId: member.user_id,
        payload: { type: 'rooms_changed', workspaceId },
      });
      tx.events.push({
        workspaceId, roomId: null, userId: member.user_id,
        payload: {
          type: 'project_membership_changed', workspaceId, projectId, roomId,
          projectName: channel.project_name, action: 'added',
        },
      });
    }
  }
  if (resolved.rows.length > 0) {
    await emitContactsChanged(tx, workspaceId);
  }
  if (only.contactId || resolved.rows.length > 0 || participantsAdded) {
    tx.events.push({
      workspaceId, roomId, userId: null,
      payload: { type: 'project_contacts_changed', workspaceId, projectId, roomId },
    });
  }
  if (participantsAdded) {
    tx.events.push({
      workspaceId, roomId, userId: null,
      payload: { type: 'participants_changed', workspaceId, roomId },
    });
  }
  return participantsAdded;
}

async function finishProjectContactChange(tx: HyperCloudTransaction, channel: ProjectChannelRow, key: ProjectContactKey) {
  const { contactId } = key;
  const { workspace_id: workspaceId, project_id: projectId, room_id: roomId } = channel;
  const added = await resolveProjectContacts(tx, channel, key, { contactId });
  const joined = (await one<ProjectContactJoinedRow>(tx.db,
    `${projectContactJoinSelect} WHERE pc.workspace_id = $1 AND pc.project_id = $2 AND pc.contact_id = $3`,
    [workspaceId, projectId, contactId]))!;
  if (!added && joined.project_user_id && joined.workspace_member) {
    tx.events.push({
      workspaceId, roomId: null, userId: joined.project_user_id,
      payload: {
        type: 'project_membership_changed', workspaceId, projectId, roomId,
        projectName: channel.project_name, action: 'updated',
      },
    });
  }
  return projectContactJoinedView(joined);
}

interface LinkedProjectAccess {
  project_id: string;
  room_id: string;
  contact_role: HyperCloudProjectRole;
  caller_room_role: 'owner' | 'member' | null;
  caller_project_role: HyperCloudProjectRole | null;
  contact_room_role: 'owner' | 'member' | null;
  owner_count: number;
}

const isPrivilegedRole = (
  roomRole: 'owner' | 'member' | null,
  projectRole: HyperCloudProjectRole | null,
) => roomRole === 'owner' || projectRole === 'owner' || projectRole === 'lead';

async function loadContactProjectAccess(
  db: HyperCloudQuery,
  workspaceId: string,
  contactId: string,
  callerUserId: string,
  contactUserId: string | null,
): Promise<LinkedProjectAccess[]> {
  const { rows } = await db.query<LinkedProjectAccess>(
    `SELECT ch.project_id, ch.room_id, pc.role AS contact_role,
       p.role AS caller_room_role,
       (SELECT pc2.role
        FROM hypercloud.project_contacts pc2
        JOIN hypercloud.contacts c2 ON c2.id = pc2.contact_id AND c2.workspace_id = pc2.workspace_id
        WHERE pc2.workspace_id = pc.workspace_id AND pc2.project_id = pc.project_id AND c2.user_id = $3
          AND p.user_id IS NOT NULL AND lower(pc2.access_email) = lower(c2.email)
        ORDER BY CASE pc2.role WHEN 'owner' THEN 1 WHEN 'lead' THEN 2 WHEN 'member' THEN 3 ELSE 4 END
        LIMIT 1) AS caller_project_role,
       (SELECT p2.role FROM hypercloud.participants p2
        WHERE p2.room_id = ch.room_id AND p2.user_id = $4
        LIMIT 1) AS contact_room_role,
       (SELECT COUNT(*)::int FROM hypercloud.project_contacts pc3
        WHERE pc3.workspace_id = pc.workspace_id AND pc3.project_id = pc.project_id AND pc3.role = 'owner') AS owner_count
     FROM hypercloud.project_contacts pc
     JOIN hypercloud.project_channels ch ON ch.workspace_id = pc.workspace_id AND ch.project_id = pc.project_id
     LEFT JOIN hypercloud.participants p ON p.room_id = ch.room_id AND p.user_id = $3
     WHERE pc.workspace_id = $1 AND pc.contact_id = $2`,
    [workspaceId, contactId, callerUserId, contactUserId],
  );
  return rows;
}

async function assertCanEditWorkspaceContact(
  db: HyperCloudQuery,
  workspaceId: string,
  callerUserId: string,
  existing: ContactRow,
  nextEmail?: string,
): Promise<{ linkedProjects: LinkedProjectAccess[]; emailChanged: boolean; nextUserId: string | null }> {
  const isSelf = existing.user_id !== null && existing.user_id === callerUserId;
  const isCreator = existing.created_by === callerUserId;
  const linkedProjects = await loadContactProjectAccess(db, workspaceId, existing.id, callerUserId, existing.user_id);
  const effectiveEmail = nextEmail ?? existing.email;
  const emailChanged = nextEmail !== undefined && nextEmail.toLowerCase() !== existing.email.toLowerCase();

  if (existing.user_id !== null && !isSelf) {
    if (emailChanged) throw HyperCloudDenied();
    const allowed = linkedProjects.length === 0
      ? isCreator
      : linkedProjects.every(link =>
        isPrivilegedRole(link.caller_room_role, link.caller_project_role) &&
        (link.contact_role !== 'owner' || link.caller_room_role === 'owner' || link.caller_project_role === 'owner'));
    if (!allowed) throw HyperCloudDenied();
  } else if (!isSelf) {
    const allowed = linkedProjects.length === 0
      ? isCreator
      : linkedProjects.every(link => isPrivilegedRole(link.caller_room_role, link.caller_project_role));
    if (!allowed) throw HyperCloudDenied();
  }

  if (emailChanged && effectiveEmail) {
    const dup = await one<{ id: string }>(db,
      'SELECT id FROM hypercloud.contacts WHERE workspace_id = $1 AND lower(email) = lower($2) AND id <> $3 LIMIT 1',
      [workspaceId, effectiveEmail, existing.id]);
    if (dup) throw HyperCloudConflict('contact_email_exists');
  }
  let nextUserId = existing.user_id;
  if (emailChanged) {
    const resolved = await resolveWorkspaceUserByEmail(db, workspaceId, effectiveEmail);
    if (existing.user_id !== null) {
      if (resolved !== existing.user_id && (resolved !== null || linkedProjects.length > 0)) {
        throw HyperCloudConflict('contact_user_mismatch');
      }
      nextUserId = existing.user_id;
    } else {
      nextUserId = resolved;
      // A pending grant belongs to the old address, even if a later edit restores it.
      if (linkedProjects.length) {
        await db.query(`UPDATE hypercloud.project_contacts SET access_email = NULL
          WHERE workspace_id = $1 AND contact_id = $2 AND access_email IS NOT NULL`, [workspaceId, existing.id]);
      }
    }
  }
  return { linkedProjects, emailChanged, nextUserId };
}

export class HyperCloudProjects {
  constructor(private readonly pool: Pool) {}

  async listContacts(actor: Actor, query?: string): Promise<HyperCloudContact[]> {
    if (!await isHyperCloudMember(this.pool, actor.workspaceId, actor.userId)) throw HyperCloudDenied();
    const trimmed = query?.trim() ?? '';
    const params: unknown[] = [actor.workspaceId, actor.userId];
    let filterSql = '';
    if (trimmed) {
      const escaped = trimmed.replace(/[\\%_]/g, ch => '\\' + ch);
      params.push(`%${escaped}%`);
      filterSql = ` AND (
        c.display_name ILIKE $3 ESCAPE '\\'
        OR c.email ILIKE $3 ESCAPE '\\'
        OR c.personal_email ILIKE $3 ESCAPE '\\'
        OR c.company ILIKE $3 ESCAPE '\\'
        OR c.job_title ILIKE $3 ESCAPE '\\'
        OR c.department ILIKE $3 ESCAPE '\\'
        OR EXISTS (SELECT 1 FROM unnest(c.tags) AS t WHERE t ILIKE $3 ESCAPE '\\')
      )`;
    }
    const { rows } = await this.pool.query<ContactRow>(`SELECT c.*,
      COALESCE(array_agg(DISTINCT pc.project_id) FILTER (WHERE pc.project_id IS NOT NULL), '{}') AS project_ids
      FROM hypercloud.contacts c
      LEFT JOIN hypercloud.project_contacts pc ON pc.workspace_id = c.workspace_id AND pc.contact_id = c.id
        AND EXISTS (
          SELECT 1 FROM hypercloud.project_channels ch
          JOIN hypercloud.participants p ON p.room_id = ch.room_id AND p.user_id = $2
          WHERE ch.workspace_id = pc.workspace_id AND ch.project_id = pc.project_id
        )
      WHERE c.workspace_id = $1${filterSql}
      GROUP BY c.id
      ORDER BY c.display_name, c.id`, params);
    return rows.map(row => contactView(row));
  }

  async createContact(actor: Actor, input: HyperCloudContactInput): Promise<HyperCloudContact> {
    return hyperCloudTransaction(this.pool, async tx => {
      if (!await isHyperCloudMember(tx.db, actor.workspaceId, actor.userId)) throw HyperCloudDenied();
      if (input.email) {
        const dup = await one<{ id: string }>(tx.db,
          'SELECT id FROM hypercloud.contacts WHERE workspace_id = $1 AND lower(email) = lower($2) LIMIT 1',
          [actor.workspaceId, input.email]);
        if (dup) throw HyperCloudConflict('contact_email_exists');
      }
      const userId = await resolveWorkspaceUserByEmail(tx.db, actor.workspaceId, input.email);
      let row: ContactRow | undefined;
      try {
        row = await one<ContactRow>(tx.db, `INSERT INTO hypercloud.contacts
          (id, workspace_id, user_id, display_name, email, personal_email, work_phone, personal_phone,
           company, job_title, department, office, birthday, links, tags, avatar_url, source, favorite, notes, created_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
          RETURNING *`, [
          randomUUID(), actor.workspaceId, userId, input.displayName, input.email, input.personalEmail,
          input.workPhone, input.personalPhone, input.company, input.jobTitle, input.department, input.office,
          input.birthday, JSON.stringify(input.links), input.tags, input.avatarUrl, input.source, input.favorite,
          input.notes, actor.userId,
        ]);
      } catch (error) {
        if (isPgUniqueViolation(error)) throw HyperCloudConflict('contact_email_exists');
        throw error;
      }
      await emitContactsChanged(tx, actor.workspaceId);
      return contactView(row!, []);
    });
  }

  async updateContact(key: ContactKey, patch: HyperCloudContactPatch): Promise<HyperCloudContact> {
    return hyperCloudTransaction(this.pool, async tx => {
      if (!await isHyperCloudMember(tx.db, key.workspaceId, key.userId)) throw HyperCloudDenied();
      const existing = await one<ContactRow>(tx.db,
        'SELECT * FROM hypercloud.contacts WHERE id = $1 AND workspace_id = $2 FOR UPDATE',
        [key.contactId, key.workspaceId]);
      if (!existing) throw HyperCloudMissing();
      const { linkedProjects, nextUserId } = await assertCanEditWorkspaceContact(
        tx.db, key.workspaceId, key.userId, existing, patch.email,
      );
      const nextEmail = patch.email ?? existing.email;
      let updated: ContactRow | undefined;
      try {
        updated = await one<ContactRow>(tx.db, `UPDATE hypercloud.contacts SET
          user_id = $3, display_name = $4, email = $5, personal_email = $6, work_phone = $7, personal_phone = $8,
          company = $9, job_title = $10, department = $11, office = $12, birthday = $13, links = $14, tags = $15,
          avatar_url = $16, source = $17, favorite = $18, notes = $19, updated_at = clock_timestamp()
          WHERE id = $1 AND workspace_id = $2 RETURNING *`, [
          existing.id, key.workspaceId, nextUserId,
          patch.displayName ?? existing.display_name,
          nextEmail,
          patch.personalEmail ?? existing.personal_email,
          patch.workPhone ?? existing.work_phone,
          patch.personalPhone ?? existing.personal_phone,
          patch.company ?? existing.company,
          patch.jobTitle ?? existing.job_title,
          patch.department ?? existing.department,
          patch.office ?? existing.office,
          patch.birthday ?? existing.birthday,
          JSON.stringify(patch.links ?? existing.links ?? []),
          patch.tags ?? existing.tags ?? [],
          patch.avatarUrl ?? existing.avatar_url,
          patch.source ?? existing.source,
          patch.favorite ?? existing.favorite,
          patch.notes ?? existing.notes,
        ]);
      } catch (error) {
        if (isPgUniqueViolation(error)) throw HyperCloudConflict('contact_email_exists');
        throw error;
      }
      await emitContactsChanged(tx, key.workspaceId);
      for (const project of linkedProjects) {
        tx.events.push({
          workspaceId: key.workspaceId, roomId: project.room_id, userId: null,
          payload: {
            type: 'project_contacts_changed', workspaceId: key.workspaceId,
            projectId: project.project_id, roomId: project.room_id,
          },
        });
      }
      const { rows: visibleProjects } = await tx.db.query<{ project_id: string }>(
        `SELECT pc.project_id
         FROM hypercloud.project_contacts pc
         JOIN hypercloud.project_channels ch ON ch.workspace_id = pc.workspace_id AND ch.project_id = pc.project_id
         JOIN hypercloud.participants p ON p.room_id = ch.room_id AND p.user_id = $3
         WHERE pc.workspace_id = $1 AND pc.contact_id = $2
         ORDER BY pc.project_id`,
        [key.workspaceId, existing.id, key.userId],
      );
      return contactView(updated!, visibleProjects.map(row => row.project_id));
    });
  }

  async deleteContact(key: ContactKey): Promise<void> {
    await hyperCloudTransaction(this.pool, async tx => {
      if (!await isHyperCloudMember(tx.db, key.workspaceId, key.userId)) throw HyperCloudDenied();
      const existing = await one<ContactRow>(tx.db,
        'SELECT * FROM hypercloud.contacts WHERE id = $1 AND workspace_id = $2 FOR UPDATE',
        [key.contactId, key.workspaceId]);
      if (!existing) throw HyperCloudMissing();
      const isSelf = existing.user_id !== null && existing.user_id === key.userId;
      const isCreator = existing.created_by === key.userId;
      const linkedProjects = await loadContactProjectAccess(tx.db, key.workspaceId, existing.id, key.userId, existing.user_id);

      if (linkedProjects.length === 0) {
        if (!isSelf && !isCreator) throw HyperCloudDenied();
      } else {
        for (const link of linkedProjects) {
          if (!isSelf && !isPrivilegedRole(link.caller_room_role, link.caller_project_role)) {
            throw HyperCloudDenied();
          }
          if (!isSelf && link.contact_role === 'owner' &&
              link.caller_room_role !== 'owner' && link.caller_project_role !== 'owner') {
            throw HyperCloudDenied();
          }
        }
        throw HyperCloudConflict('contact_linked_to_projects');
      }

      const deleted = await one<{ id: string }>(tx.db,
        'DELETE FROM hypercloud.contacts WHERE id = $1 AND workspace_id = $2 RETURNING id',
        [key.contactId, key.workspaceId]);
      if (!deleted) throw HyperCloudMissing();
      await emitContactsChanged(tx, key.workspaceId);
    });
  }

  async listProjects(actor: Actor): Promise<HyperCloudProjectChannel[]> {
    if (!await isHyperCloudMember(this.pool, actor.workspaceId, actor.userId)) throw HyperCloudDenied();
    const { rows } = await this.pool.query<ProjectChannelRow>(`SELECT ch.*,
      (SELECT COUNT(*)::int FROM hypercloud.project_contacts pc
       WHERE pc.workspace_id = ch.workspace_id AND pc.project_id = ch.project_id) AS contact_count
      FROM hypercloud.project_channels ch
      JOIN hypercloud.participants p ON p.room_id = ch.room_id AND p.user_id = $2
      WHERE ch.workspace_id = $1 AND hypercloud.is_workspace_member($1, $2)
      ORDER BY ch.created_at, ch.project_id`, [actor.workspaceId, actor.userId]);
    return rows.map(row => projectChannelView(row));
  }

  async getProject(key: ProjectKey) {
    return hyperCloudTransaction(this.pool, async tx => {
      if (!await isHyperCloudMember(tx.db, key.workspaceId, key.userId)) throw HyperCloudDenied();
      const channel = await findProjectChannel(tx.db, key.workspaceId, key.projectId);
      if (!channel) throw HyperCloudMissing();
      let room = await findHyperCloudRoom(tx.db, { ...key, roomId: channel.room_id }, 'write');
      if (!room) {
        // The caller may have joined the workspace after being invited. Another
        // project may already have resolved the same workspace contact's ID.
        await resolveProjectContacts(tx, channel, key, { userId: key.userId });
        room = await requireHyperCloudRoom(tx.db, { ...key, roomId: channel.room_id }, 'read');
      }
      const count = await projectContactCount(tx.db, key.workspaceId, key.projectId);
      return {
        project: projectChannelView(channel, count),
        room: await readRoomDetail(tx.db, key.workspaceId, room),
      };
    });
  }

  async reconcileProject(key: ProjectKey) {
    return hyperCloudTransaction(this.pool, async tx => {
      const channel = await requireProjectChannel(tx.db, key.workspaceId, key.projectId);
      const room = await requireHyperCloudRoom(tx.db, { ...key, roomId: channel.room_id }, 'write');
      const callerRole = await getCallerProjectRole(tx.db, key);
      if (!isPrivilegedRole(room.role, callerRole)) throw HyperCloudDenied();
      await resolveProjectContacts(tx, channel, key);
      const count = await projectContactCount(tx.db, key.workspaceId, key.projectId);
      return {
        project: projectChannelView(channel, count),
        room: await readRoomDetail(tx.db, key.workspaceId, room),
      };
    });
  }

  async ensureProject(key: ProjectKey, input: HyperCloudProjectEnsureInput) {
    return hyperCloudTransaction(this.pool, async tx => {
      if (!await isHyperCloudMember(tx.db, key.workspaceId, key.userId)) throw HyperCloudDenied();
      await tx.db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [`project:${key.workspaceId}:${key.projectId}`]);
      const existing = await findProjectChannel(tx.db, key.workspaceId, key.projectId);
      if (existing) {
        const room = await requireHyperCloudRoom(tx.db, { ...key, roomId: existing.room_id }, 'write');
        if (isPrivilegedRole(room.role, await getCallerProjectRole(tx.db, key))) {
          await resolveProjectContacts(tx, existing, key);
        }
        const count = await projectContactCount(tx.db, key.workspaceId, key.projectId);
        return {
          project: projectChannelView(existing, count),
          room: await readRoomDetail(tx.db, key.workspaceId, room),
        };
      }
      // Collab permissions can survive a move. Before seeding the first room
      // owner, verify the current path using the caller's actual AppFlowy UID.
      const owner = await one<{
        allowed: boolean; uid: string; workspace_access: boolean; name: string; email: string;
      }>(tx.db,
        `SELECT hypercloud.can_manage_project($1, $2, $3) AS allowed,
          u.uid::text AS uid, r.name IN ('Owner','Member') AS workspace_access,
          COALESCE(u.name, '') AS name, COALESCE(u.email, '') AS email
         FROM public.af_user u
         JOIN public.af_workspace_member m ON m.uid = u.uid AND m.workspace_id = $1
         JOIN public.af_roles r ON r.id = m.role_id
         WHERE u.uuid = $3 AND u.deleted_at IS NULL`,
        [key.workspaceId, key.projectId, key.userId]);
      if (!owner?.allowed) throw HyperCloudDenied();
      const ownerEmail = owner.email.trim();
      const ownerName = owner.name.trim() || ownerEmail || 'Owner';
      const visible = owner.workspace_access && await key.hasProjectPath?.(owner.uid);
      if (!visible && !(ownerEmail && (await key.sharedProjectEmails?.('full'))?.has(ownerEmail.toLowerCase()))) {
        throw HyperCloudDenied();
      }

      const roomId = randomUUID();
      const room = (await one<HyperCloudRoomRow>(tx.db,
        `INSERT INTO hypercloud.rooms (id, workspace_id, name, project_id)
         VALUES ($1, $2, $3, $4) RETURNING *`,
        [roomId, key.workspaceId, input.projectName, key.projectId]))!;
      await tx.db.query(
        "INSERT INTO hypercloud.participants (room_id, user_id, role) VALUES ($1,$2,'owner')",
        [roomId, key.userId],
      );
      const channel = (await one<ProjectChannelRow>(tx.db,
        `INSERT INTO hypercloud.project_channels
         (workspace_id, project_id, room_id, project_name, created_by)
         VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [key.workspaceId, key.projectId, roomId, input.projectName, key.userId]))!;

      let ownerContact = await one<ContactRow>(tx.db,
        `SELECT * FROM hypercloud.contacts
         WHERE workspace_id = $1 AND (user_id = $2 OR ($3 <> '' AND lower(email) = lower($3)))
         ORDER BY CASE WHEN user_id = $2 THEN 0 ELSE 1 END
         LIMIT 1 FOR UPDATE`,
        [key.workspaceId, key.userId, ownerEmail]);
      let contactChanged = false;
      if (ownerContact) {
        if (ownerContact.user_id !== key.userId) {
          ownerContact = (await one<ContactRow>(tx.db,
            'UPDATE hypercloud.contacts SET user_id = $2, updated_at = clock_timestamp() WHERE id = $1 RETURNING *',
            [ownerContact.id, key.userId]))!;
          contactChanged = true;
        }
      } else {
        ownerContact = (await one<ContactRow>(tx.db,
          `INSERT INTO hypercloud.contacts
           (id, workspace_id, user_id, display_name, email, source, created_by)
           VALUES ($1,$2,$3,$4,$5,'workspace',$3) RETURNING *`,
          [randomUUID(), key.workspaceId, key.userId, ownerName, ownerEmail]))!;
        contactChanged = true;
      }

      await tx.db.query(
        `INSERT INTO hypercloud.project_contacts
         (workspace_id, project_id, contact_id, role, added_by, access_email)
         VALUES ($1,$2,$3,'owner',$4,$5)
         ON CONFLICT (workspace_id, project_id, contact_id) DO NOTHING`,
        [key.workspaceId, key.projectId, ownerContact.id, key.userId, ownerEmail || null],
      );

      if (contactChanged) await emitContactsChanged(tx, key.workspaceId);
      tx.events.push({
        workspaceId: key.workspaceId, roomId: null, userId: key.userId,
        payload: { type: 'rooms_changed', workspaceId: key.workspaceId },
      });
      tx.events.push({
        workspaceId: key.workspaceId, roomId: null, userId: key.userId,
        payload: {
          type: 'project_membership_changed', workspaceId: key.workspaceId, projectId: key.projectId,
          roomId, projectName: input.projectName, action: 'added',
        },
      });
      tx.events.push({
        workspaceId: key.workspaceId, roomId, userId: null,
        payload: { type: 'project_channel_changed', workspaceId: key.workspaceId, projectId: key.projectId, roomId },
      });
      tx.events.push({
        workspaceId: key.workspaceId, roomId, userId: null,
        payload: { type: 'project_contacts_changed', workspaceId: key.workspaceId, projectId: key.projectId, roomId },
      });
      await resolveProjectContacts(tx, channel, key);
      const count = await projectContactCount(tx.db, key.workspaceId, key.projectId);
      return {
        project: projectChannelView(channel, count),
        room: await readRoomDetail(tx.db, key.workspaceId, { ...room, role: 'owner' }),
      };
    });
  }

  async updateProject(key: ProjectKey, patch: HyperCloudProjectChannelPatch): Promise<HyperCloudProjectChannel> {
    return hyperCloudTransaction(this.pool, async tx => {
      const channel = await requireProjectChannel(tx.db, key.workspaceId, key.projectId);
      const room = await requireHyperCloudRoom(tx.db, { ...key, roomId: channel.room_id }, 'write');
      const callerRole = await getCallerProjectRole(tx.db, key);
      if (room.role !== 'owner' && callerRole !== 'owner' && callerRole !== 'lead') throw HyperCloudDenied();

      const updated = (await one<ProjectChannelRow>(tx.db,
        `UPDATE hypercloud.project_channels SET
         project_name = COALESCE($3, project_name), main_bot_enabled = COALESCE($4, main_bot_enabled),
         kanban_sync_enabled = COALESCE($5, kanban_sync_enabled), updated_at = clock_timestamp()
         WHERE workspace_id = $1 AND project_id = $2 RETURNING *`,
        [key.workspaceId, key.projectId, patch.projectName, patch.mainBotEnabled, patch.kanbanSyncEnabled]))!;

      if (patch.mainBotEnabled === false) {
        const revoked = await tx.db.query<{ id: string }>(
          `UPDATE hypercloud.contributions SET revoked_at = clock_timestamp()
           WHERE room_id = $1 AND is_main_bot = true AND revoked_at IS NULL RETURNING id`,
          [channel.room_id],
        );
        if (revoked.rows.length > 0) {
          const contributionIds = revoked.rows.map(row => row.id);
          const { rows: cancelledRuns } = await tx.db.query<HyperCloudRunRow>(
            `UPDATE hypercloud.runs
             SET status = 'cancelled', updated_at = clock_timestamp(), lease_until = NULL
             WHERE contribution_id = ANY($1::uuid[]) AND ${liveRunSql} RETURNING *`,
            [contributionIds],
          );
          for (const run of cancelledRuns) recordRunChange(tx, run);
          tx.notify(key.workspaceId, channel.room_id);
        }
      }
      if (patch.projectName !== undefined && patch.projectName !== room.name) {
        await tx.db.query('UPDATE hypercloud.rooms SET name = $2 WHERE id = $1', [channel.room_id, patch.projectName]);
        const { rows: participants } = await tx.db.query<{ user_id: string }>(
          'SELECT user_id FROM hypercloud.participants WHERE room_id = $1', [channel.room_id]);
        for (const participant of participants) {
          tx.events.push({
            workspaceId: key.workspaceId, roomId: null, userId: participant.user_id,
            payload: { type: 'rooms_changed', workspaceId: key.workspaceId },
          });
        }
      }
      tx.events.push({
        workspaceId: key.workspaceId, roomId: channel.room_id, userId: null,
        payload: {
          type: 'project_channel_changed', workspaceId: key.workspaceId,
          projectId: key.projectId, roomId: channel.room_id,
        },
      });
      const count = await projectContactCount(tx.db, key.workspaceId, key.projectId);
      return projectChannelView(updated, count);
    });
  }

  async listProjectContacts(key: ProjectKey): Promise<HyperCloudProjectContact[]> {
    return hyperCloudTransaction(this.pool, async tx => {
      const channel = await requireProjectChannel(tx.db, key.workspaceId, key.projectId);
      await requireHyperCloudRoom(tx.db, { ...key, roomId: channel.room_id }, 'read');
      const { rows } = await tx.db.query<ProjectContactJoinedRow>(
        `${projectContactJoinSelect}
         WHERE pc.workspace_id = $1 AND pc.project_id = $2
         ORDER BY pc.favorite DESC, c.display_name, pc.contact_id`,
        [key.workspaceId, key.projectId],
      );
      return rows.map(projectContactJoinedView);
    });
  }

  async addProjectContact(key: ProjectKey, input: HyperCloudProjectContactInput): Promise<{ contact: HyperCloudProjectContact; roomId: string }> {
    return hyperCloudTransaction(this.pool, async tx => {
      const channel = await requireProjectChannel(tx.db, key.workspaceId, key.projectId);
      const room = await requireHyperCloudRoom(tx.db, { ...key, roomId: channel.room_id }, 'write');
      const callerRole = await getCallerProjectRole(tx.db, key);
      const callerIsOwner = room.role === 'owner' || callerRole === 'owner';
      if (!callerIsOwner && callerRole !== 'lead') throw HyperCloudDenied();

      let contact: ContactRow | undefined;
      let contactChanged = false;
      if (input.contactId) {
        contact = await one<ContactRow>(tx.db,
          'SELECT * FROM hypercloud.contacts WHERE id = $1 AND workspace_id = $2 FOR UPDATE',
          [input.contactId, key.workspaceId]);
        if (!contact) throw HyperCloudMissing();
        if (contact.user_id === null && contact.email) {
          const resolved = await resolveWorkspaceUserByEmail(tx.db, key.workspaceId, contact.email);
          if (resolved) {
            contact = (await one<ContactRow>(tx.db,
              'UPDATE hypercloud.contacts SET user_id = $2, updated_at = clock_timestamp() WHERE id = $1 RETURNING *',
              [contact.id, resolved]))!;
            contactChanged = true;
          }
        }
      } else {
        const inline = input.contact!;
        const resolved = await resolveWorkspaceUserByEmail(tx.db, key.workspaceId, inline.email);
        if (inline.email) {
          contact = await one<ContactRow>(tx.db,
            'SELECT * FROM hypercloud.contacts WHERE workspace_id = $1 AND lower(email) = lower($2) LIMIT 1 FOR UPDATE',
            [key.workspaceId, inline.email]);
        }
        if (contact) {
          if (contact.user_id === null && resolved !== null) {
            contact = (await one<ContactRow>(tx.db,
              'UPDATE hypercloud.contacts SET user_id = $2, updated_at = clock_timestamp() WHERE id = $1 RETURNING *',
              [contact.id, resolved]))!;
            contactChanged = true;
          }
        } else {
          try {
            contact = (await one<ContactRow>(tx.db, `INSERT INTO hypercloud.contacts
              (id, workspace_id, user_id, display_name, email, personal_email, work_phone, personal_phone,
               company, job_title, department, office, birthday, links, tags, avatar_url, source, favorite, notes, created_by)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
              RETURNING *`, [
              randomUUID(), key.workspaceId, resolved, inline.displayName, inline.email, inline.personalEmail,
              inline.workPhone, inline.personalPhone, inline.company, inline.jobTitle, inline.department,
              inline.office, inline.birthday, JSON.stringify(inline.links), inline.tags, inline.avatarUrl,
              inline.source, inline.favorite, inline.notes, key.userId,
            ]))!;
          } catch (error) {
            if (isPgUniqueViolation(error)) throw HyperCloudConflict('contact_email_exists');
            throw error;
          }
          contactChanged = true;
        }
      }

      const existingPc = await one<{
        role: HyperCloudProjectRole; role_label: string; in_charge_of: string;
        responsibilities: string[]; favorite: boolean; access_email: string | null;
      }>(tx.db,
        'SELECT role, role_label, in_charge_of, responsibilities, favorite, access_email FROM hypercloud.project_contacts WHERE workspace_id = $1 AND project_id = $2 AND contact_id = $3 FOR UPDATE',
        [key.workspaceId, key.projectId, contact.id]);

      const accessEmail = verifiedAccessEmail(contact.email, input.accessEmail, existingPc?.access_email);
      const nextRole = input.role ?? existingPc?.role ?? 'member';
      if (nextRole === 'owner' && existingPc?.role !== 'owner' && !callerIsOwner) {
        throw HyperCloudDenied();
      }
      if (existingPc?.role === 'owner' && nextRole !== 'owner') {
        const owners = await one<{ count: number }>(tx.db,
          "SELECT COUNT(*)::int AS count FROM hypercloud.project_contacts WHERE workspace_id = $1 AND project_id = $2 AND role = 'owner'",
          [key.workspaceId, key.projectId]);
        if (Number(owners?.count ?? 0) <= 1) throw HyperCloudConflict('cannot_demote_sole_owner');
      }

      await tx.db.query(`INSERT INTO hypercloud.project_contacts
        (workspace_id, project_id, contact_id, role, role_label, in_charge_of, responsibilities, favorite, added_by, access_email)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        ON CONFLICT (workspace_id, project_id, contact_id) DO UPDATE SET
          access_email = EXCLUDED.access_email,
          role = EXCLUDED.role,
          role_label = EXCLUDED.role_label,
          in_charge_of = EXCLUDED.in_charge_of,
          responsibilities = EXCLUDED.responsibilities,
          favorite = EXCLUDED.favorite,
          updated_at = clock_timestamp()`, [
        key.workspaceId, key.projectId, contact.id, nextRole,
        input.roleLabel ?? existingPc?.role_label ?? '',
        input.inChargeOf ?? existingPc?.in_charge_of ?? '',
        input.responsibilities ?? existingPc?.responsibilities ?? [],
        input.favorite ?? existingPc?.favorite ?? false,
        key.userId, accessEmail,
      ]);

      if (contactChanged) await emitContactsChanged(tx, key.workspaceId);
      return { contact: await finishProjectContactChange(tx, channel, { ...key, contactId: contact.id }), roomId: channel.room_id };
    });
  }

  async updateProjectContact(key: ProjectContactKey, patch: HyperCloudProjectContactPatch): Promise<HyperCloudProjectContact> {
    return hyperCloudTransaction(this.pool, async tx => {
      const channel = await requireProjectChannel(tx.db, key.workspaceId, key.projectId);
      const room = await requireHyperCloudRoom(tx.db, { ...key, roomId: channel.room_id }, 'write');
      const existingPc = await one<{
        role: HyperCloudProjectRole; role_label: string; in_charge_of: string;
        responsibilities: string[]; favorite: boolean; access_email: string | null;
      }>(tx.db,
        'SELECT role, role_label, in_charge_of, responsibilities, favorite, access_email FROM hypercloud.project_contacts WHERE workspace_id = $1 AND project_id = $2 AND contact_id = $3 FOR UPDATE',
        [key.workspaceId, key.projectId, key.contactId]);
      if (!existingPc) throw HyperCloudMissing();
      const existingContact = (await one<ContactRow>(tx.db,
        'SELECT * FROM hypercloud.contacts WHERE id = $1 AND workspace_id = $2 FOR UPDATE',
        [key.contactId, key.workspaceId]))!;

      const callerRole = await getCallerProjectRole(tx.db, key);
      const callerIsOwner = room.role === 'owner' || callerRole === 'owner';
      const isPrivileged = callerIsOwner || callerRole === 'lead';
      const isSelf = existingContact.user_id !== null && existingContact.user_id === key.userId;

      if (!isPrivileged) {
        if (!isSelf || patch.accessEmail !== undefined) throw HyperCloudDenied();
        if (patch.role !== undefined && patch.role !== existingPc.role) throw HyperCloudDenied();
      }
      if (patch.role !== undefined && patch.role !== existingPc.role) {
        if (patch.role === 'owner' && !callerIsOwner) throw HyperCloudDenied();
        if (existingPc.role === 'owner') {
          const owners = await one<{ count: number }>(tx.db,
            "SELECT COUNT(*)::int AS count FROM hypercloud.project_contacts WHERE workspace_id = $1 AND project_id = $2 AND role = 'owner'",
            [key.workspaceId, key.projectId]);
          if (Number(owners?.count ?? 0) <= 1) throw HyperCloudConflict('cannot_demote_sole_owner');
        }
      }

      const accessEmail = verifiedAccessEmail(patch.contact?.email ?? existingContact.email, patch.accessEmail, existingPc.access_email);
      let contactChanged = false;
      if (patch.contact) {
        const cp = patch.contact;
        const { nextUserId } = await assertCanEditWorkspaceContact(
          tx.db, key.workspaceId, key.userId, existingContact, cp.email,
        );
        const nextEmail = cp.email ?? existingContact.email;
        try {
          await tx.db.query(`UPDATE hypercloud.contacts SET
            user_id = $3, display_name = $4, email = $5, personal_email = $6, work_phone = $7, personal_phone = $8,
            company = $9, job_title = $10, department = $11, office = $12, birthday = $13, links = $14, tags = $15,
            avatar_url = $16, source = $17, favorite = $18, notes = $19, updated_at = clock_timestamp()
            WHERE id = $1 AND workspace_id = $2`, [
            existingContact.id, key.workspaceId, nextUserId,
            cp.displayName ?? existingContact.display_name,
            nextEmail,
            cp.personalEmail ?? existingContact.personal_email,
            cp.workPhone ?? existingContact.work_phone,
            cp.personalPhone ?? existingContact.personal_phone,
            cp.company ?? existingContact.company,
            cp.jobTitle ?? existingContact.job_title,
            cp.department ?? existingContact.department,
            cp.office ?? existingContact.office,
            cp.birthday ?? existingContact.birthday,
            JSON.stringify(cp.links ?? existingContact.links ?? []),
            cp.tags ?? existingContact.tags ?? [],
            cp.avatarUrl ?? existingContact.avatar_url,
            cp.source ?? existingContact.source,
            cp.favorite ?? existingContact.favorite,
            cp.notes ?? existingContact.notes,
          ]);
        } catch (error) {
          if (isPgUniqueViolation(error)) throw HyperCloudConflict('contact_email_exists');
          throw error;
        }
        contactChanged = true;
      }

      await tx.db.query(`UPDATE hypercloud.project_contacts SET
        role = $4, role_label = $5, in_charge_of = $6, responsibilities = $7, favorite = $8,
        access_email = $9, updated_at = clock_timestamp()
        WHERE workspace_id = $1 AND project_id = $2 AND contact_id = $3`, [
        key.workspaceId, key.projectId, key.contactId,
        patch.role ?? existingPc.role,
        patch.roleLabel ?? existingPc.role_label,
        patch.inChargeOf ?? existingPc.in_charge_of,
        patch.responsibilities ?? existingPc.responsibilities,
        patch.favorite ?? existingPc.favorite,
        accessEmail,
      ]);

      if (contactChanged) await emitContactsChanged(tx, key.workspaceId);
      return finishProjectContactChange(tx, channel, key);
    });
  }

  async removeProjectContact(key: ProjectContactKey): Promise<void> {
    await hyperCloudTransaction(this.pool, async tx => {
      const channel = await requireProjectChannel(tx.db, key.workspaceId, key.projectId);
      const room = await requireHyperCloudRoom(tx.db, { ...key, roomId: channel.room_id }, 'write');
      const existing = await one<{ role: HyperCloudProjectRole; user_id: string | null }>(tx.db,
        `SELECT pc.role, c.user_id
         FROM hypercloud.project_contacts pc
         JOIN hypercloud.contacts c ON c.id = pc.contact_id AND c.workspace_id = pc.workspace_id
         WHERE pc.workspace_id = $1 AND pc.project_id = $2 AND pc.contact_id = $3
         FOR UPDATE OF pc`,
        [key.workspaceId, key.projectId, key.contactId]);
      if (!existing) throw HyperCloudMissing();

      const callerRole = await getCallerProjectRole(tx.db, key);
      const isPrivileged = room.role === 'owner' || callerRole === 'owner' || callerRole === 'lead';
      const isSelf = existing.user_id !== null && existing.user_id === key.userId;
      if (!isPrivileged && !isSelf) throw HyperCloudDenied();

      let participating = false;
      if (existing.user_id !== null) {
        const participant = await one<{ role: 'owner' | 'member' }>(tx.db,
          'SELECT role FROM hypercloud.participants WHERE room_id = $1 AND user_id = $2',
          [channel.room_id, existing.user_id]);
        if (participant?.role === 'owner') throw HyperCloudConflict('cannot_remove_owner');
        participating = Boolean(participant);
      }
      if (existing.role === 'owner') {
        const owners = await one<{ count: number }>(tx.db,
          "SELECT COUNT(*)::int AS count FROM hypercloud.project_contacts WHERE workspace_id = $1 AND project_id = $2 AND role = 'owner'",
          [key.workspaceId, key.projectId]);
        if (Number(owners?.count ?? 0) <= 1) throw HyperCloudConflict('cannot_remove_sole_owner');
      }

      await tx.db.query(
        'DELETE FROM hypercloud.project_contacts WHERE workspace_id = $1 AND project_id = $2 AND contact_id = $3',
        [key.workspaceId, key.projectId, key.contactId],
      );

      if (participating && existing.user_id !== null) {
        await tx.db.query(
          "DELETE FROM hypercloud.participants WHERE room_id = $1 AND user_id = $2 AND role <> 'owner'",
          [channel.room_id, existing.user_id],
        );
        await tx.db.query(
          `UPDATE hypercloud.contributions SET revoked_at = clock_timestamp()
           WHERE room_id = $1 AND owner_id = $2 AND revoked_at IS NULL`,
          [channel.room_id, existing.user_id],
        );
        const { rows: cancelled } = await tx.db.query<HyperCloudRunRow>(
          `UPDATE hypercloud.runs
           SET status = 'cancelled', updated_at = clock_timestamp(), lease_until = NULL
           WHERE room_id = $1 AND (owner_id = $2 OR requested_by = $2) AND ${liveRunSql} RETURNING *`,
          [channel.room_id, existing.user_id],
        );
        for (const run of cancelled) recordRunChange(tx, run);
        tx.events.push({
          workspaceId: key.workspaceId, roomId: null, userId: existing.user_id,
          payload: {
            type: 'project_membership_changed', workspaceId: key.workspaceId, projectId: key.projectId,
            roomId: channel.room_id, projectName: channel.project_name, action: 'removed',
          },
        });
        tx.events.push({
          workspaceId: key.workspaceId, roomId: null, userId: existing.user_id,
          payload: { type: 'rooms_changed', workspaceId: key.workspaceId },
        });
        tx.events.push({
          workspaceId: key.workspaceId, roomId: channel.room_id, userId: null,
          payload: { type: 'participants_changed', workspaceId: key.workspaceId, roomId: channel.room_id },
        });
      }

      tx.events.push({
        workspaceId: key.workspaceId, roomId: channel.room_id, userId: null,
        payload: {
          type: 'project_contacts_changed', workspaceId: key.workspaceId,
          projectId: key.projectId, roomId: channel.room_id,
        },
      });
    });
  }

  async kanbanSync(key: ProjectKey, input: HyperCloudKanbanSyncInput) {
    return hyperCloudTransaction(this.pool, async tx => {
      const channel = await requireProjectChannel(tx.db, key.workspaceId, key.projectId);
      await requireHyperCloudRoom(tx.db, { ...key, roomId: channel.room_id }, 'write');

      let postedMessage = null;
      if (input.postToChat && channel.kanban_sync_enabled) {
        const existing = await one<HyperCloudMessageRow>(tx.db,
          'SELECT * FROM hypercloud.messages WHERE room_id = $1 AND author_id = $2 AND client_request_id = $3',
          [channel.room_id, key.userId, input.clientRequestId]);
        if (existing) {
          if (existing.message_kind !== 'kanban') throw HyperCloudConflict('client_request_id_reused');
          const reactions = await loadHyperCloudReactions(tx.db, channel.room_id, [existing.seq]);
          return {
            updated: false,
            roomId: channel.room_id,
            message: messageView(existing, reactions.get(existing.seq) ?? []),
          };
        }
        const metadata = {
          source: 'kanban',
          viewId: input.viewId,
          rowId: input.rowId,
          taskTitle: input.taskTitle,
          kind: input.kind,
          status: input.status ?? null,
          assignees: input.assignees,
        };
        const row = await appendHyperCloudMessage(tx, {
          workspaceId: key.workspaceId,
          roomId: channel.room_id,
          authorId: key.userId,
          text: formatKanbanMessage(input),
          clientRequestId: input.clientRequestId,
          messageKind: 'kanban',
          metadata,
        });
        postedMessage = messageView(row, []);
      }

      tx.events.push({
        workspaceId: key.workspaceId,
        roomId: channel.room_id,
        userId: null,
        payload: {
          type: 'project_kanban_updated',
          workspaceId: key.workspaceId,
          projectId: key.projectId,
          roomId: channel.room_id,
          viewId: input.viewId,
          rowId: input.rowId,
          taskTitle: input.taskTitle,
          kind: input.kind,
          status: input.status ?? null,
          assignees: input.assignees,
          actorUserId: key.userId,
          updatedAt: new Date().toISOString(),
        },
      });
      return { updated: true, roomId: channel.room_id, message: postedMessage };
    });
  }
}
