import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  sanitizeHyperAvatar,
  type HyperContact,
  type HyperContactInput,
  type HyperContactPatch,
  type HyperKanbanSyncInput,
  type HyperMessageReaction,
  type HyperProjectBotInfo,
  type HyperProjectChannel,
  type HyperProjectChannelPatch,
  type HyperProjectContact,
  type HyperProjectContactInput,
  type HyperProjectContactPatch,
  type HyperProjectMessage,
  type HyperProjectRole,
  type HyperProjectRun,
} from '@shared/HyperProjectCollab';

export interface StoredProjectContactLink {
  workspaceId: string;
  projectId: string;
  contactId: string;
  role: HyperProjectRole;
  roleLabel: string;
  inChargeOf: string;
  responsibilities: string[];
  favorite: boolean;
  addedBy: string;
  addedAt: string;
  updatedAt: string;
}

export interface StoredWorkspaceState {
  contacts: Record<string, HyperContact>;
  channels: Record<string, HyperProjectChannel>;
  projectContacts: Record<string, StoredProjectContactLink[]>;
  messages: Record<string, HyperProjectMessage[]>;
  runs: Record<string, HyperProjectRun[]>;
  kanbanRequestIds: Record<string, string[]>;
  localBotRooms: Record<string, string>;
}

export interface StoredProjectCollabFile {
  version: 1;
  workspaces: Record<string, StoredWorkspaceState>;
}

const MAX_MESSAGES_PER_ROOM = 1000;
const MAX_RUNS_PER_ROOM = 200;
const MAX_KANBAN_REQUEST_IDS = 500;
const ACCOUNT_KEY_RE = /^[a-f0-9]{16,64}$/i;
const WINDOWS_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

function emptyWorkspace(): StoredWorkspaceState {
  return {
    contacts: {},
    channels: {},
    projectContacts: {},
    messages: {},
    runs: {},
    kanbanRequestIds: {},
    localBotRooms: {},
  };
}

function emptyFile(): StoredProjectCollabFile {
  return { version: 1, workspaces: {} };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function renameWithRetry(tmpPath: string, targetPath: string): Promise<void> {
  const maxAttempts = 6;
  for (let attempt = 1; ; attempt++) {
    try {
      await fs.rename(tmpPath, targetPath);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (!code || !WINDOWS_RETRY_CODES.has(code) || attempt >= maxAttempts) {
        throw error;
      }
      await delay(attempt * 25);
    }
  }
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.join(dir, `${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`);
  const payload = JSON.stringify(data, null, 2);
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(tmpPath, 'w', 0o600);
    await handle.writeFile(payload, 'utf8');
    await handle.sync();
    await handle.close();
    handle = undefined;
    await renameWithRetry(tmpPath, filePath);
  } catch (error) {
    if (handle) await handle.close().catch(() => {});
    await fs.unlink(tmpPath).catch(() => {});
    throw error;
  }
}

function sanitizeAccountFolder(accountKey: string): string {
  const normalized = accountKey.trim().toLowerCase();
  if (!ACCOUNT_KEY_RE.test(normalized)) {
    throw new Error('Invalid account key for HyperProjectCollabStore.');
  }
  return normalized.slice(0, 32);
}

export function resolveLocalThreadRoot(
  messages: ReadonlyArray<{ seq: number; replyToSeq?: number | null }>,
  seq: number,
): number {
  const bySeq = new Map(messages.map((m) => [m.seq, m]));
  const seen = new Set<number>();
  let currSeq = seq;
  while (!seen.has(currSeq)) {
    seen.add(currSeq);
    const curr = bySeq.get(currSeq);
    if (curr?.replyToSeq == null) return currSeq;
    currSeq = curr.replyToSeq;
  }
  return seq;
}

/**
 * Per-account atomic JSON store for local/offline project contacts, channels, messages, reactions, and runs.
 * Path: <baseDir>/<accountKeyPrefix>/state.json (typically <support>/hyper_projects/users/<account>/state.json).
 */
export class HyperProjectCollabStore {
  private readonly filePath: string;
  private state: StoredProjectCollabFile | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(baseDir: string, accountKey: string) {
    this.filePath = path.join(baseDir, sanitizeAccountFolder(accountKey), 'state.json');
  }

  get path(): string {
    return this.filePath;
  }

  private async ensureLoaded(): Promise<StoredProjectCollabFile> {
    if (this.state) return this.state;
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoredProjectCollabFile>;
      if (parsed && parsed.version === 1 && parsed.workspaces && typeof parsed.workspaces === 'object') {
        this.state = { version: 1, workspaces: parsed.workspaces };
      } else {
        this.state = emptyFile();
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT' || error instanceof SyntaxError) {
        this.state = emptyFile();
      } else {
        throw error;
      }
    }
    return this.state;
  }

  private workspace(data: StoredProjectCollabFile, workspaceId: string): StoredWorkspaceState {
    let ws = data.workspaces[workspaceId];
    if (!ws) {
      ws = emptyWorkspace();
      data.workspaces[workspaceId] = ws;
    }
    return ws;
  }

  private async mutate<T>(fn: (data: StoredProjectCollabFile) => T): Promise<T> {
    let result!: T;
    const run = async () => {
      const data = await this.ensureLoaded();
      result = fn(data);
      await atomicWriteJson(this.filePath, data);
    };
    const next = this.writeQueue.catch(() => {}).then(run);
    this.writeQueue = next;
    await next;
    return result;
  }

  private projectIdsForContact(ws: StoredWorkspaceState, contactId: string): string[] {
    const ids: string[] = [];
    for (const [projectId, links] of Object.entries(ws.projectContacts)) {
      if (links.some((link) => link.contactId === contactId)) ids.push(projectId);
    }
    return ids.sort();
  }

  private hydrateContact(ws: StoredWorkspaceState, contact: HyperContact): HyperContact {
    return {
      ...contact,
      avatarUrl: sanitizeHyperAvatar(contact.avatarUrl),
      projectIds: this.projectIdsForContact(ws, contact.id),
    };
  }

  private hydrateProjectContact(ws: StoredWorkspaceState, link: StoredProjectContactLink): HyperProjectContact | null {
    const raw = ws.contacts[link.contactId];
    if (!raw) return null;
    const contact = this.hydrateContact(ws, raw);
    return {
      ...link,
      contact,
      userId: contact.userId,
      online: false,
      workspaceMember: Boolean(contact.userId),
    };
  }

  async listContacts(workspaceId: string, query?: string): Promise<HyperContact[]> {
    const data = await this.ensureLoaded();
    const ws = data.workspaces[workspaceId];
    if (!ws) return [];
    const q = query?.trim().toLocaleLowerCase() ?? '';
    return Object.values(ws.contacts)
      .map((contact) => this.hydrateContact(ws, contact))
      .filter((contact) => {
        if (!q) return true;
        return [
          contact.displayName,
          contact.email,
          contact.personalEmail,
          contact.company,
          contact.jobTitle,
          contact.department,
          ...contact.tags,
        ].some((field) => field.toLocaleLowerCase().includes(q));
      })
      .sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.displayName.localeCompare(b.displayName));
  }

  async getContact(workspaceId: string, contactId: string): Promise<HyperContact | null> {
    const data = await this.ensureLoaded();
    const ws = data.workspaces[workspaceId];
    const contact = ws?.contacts[contactId];
    return ws && contact ? this.hydrateContact(ws, contact) : null;
  }

  async createContact(workspaceId: string, actorUserId: string, input: HyperContactInput): Promise<HyperContact> {
    return this.mutate((data) => {
      const ws = this.workspace(data, workspaceId);
      const now = new Date().toISOString();
      const id = randomUUID();
      const contact: HyperContact = {
        id,
        workspaceId,
        userId: null,
        displayName: input.displayName.trim(),
        email: input.email?.trim() ?? '',
        personalEmail: input.personalEmail?.trim() ?? '',
        workPhone: input.workPhone?.trim() ?? '',
        personalPhone: input.personalPhone?.trim() ?? '',
        company: input.company?.trim() ?? '',
        jobTitle: input.jobTitle?.trim() ?? '',
        department: input.department?.trim() ?? '',
        office: input.office?.trim() ?? '',
        birthday: input.birthday?.trim() ?? '',
        links: input.links ? [...input.links] : [],
        tags: input.tags ? [...new Set(input.tags.map((t) => t.trim()).filter(Boolean))] : [],
        avatarUrl: sanitizeHyperAvatar(input.avatarUrl),
        source: input.source ?? 'manual',
        favorite: Boolean(input.favorite),
        notes: input.notes?.trim() ?? '',
        createdBy: actorUserId,
        createdAt: now,
        updatedAt: now,
        projectIds: [],
      };
      ws.contacts[id] = contact;
      return this.hydrateContact(ws, contact);
    });
  }

  async updateContact(workspaceId: string, contactId: string, patch: HyperContactPatch): Promise<HyperContact | null> {
    return this.mutate((data) => {
      const ws = this.workspace(data, workspaceId);
      const existing = ws.contacts[contactId];
      if (!existing) return null;
      const updated: HyperContact = {
        ...existing,
        ...(patch.displayName !== undefined ? { displayName: patch.displayName.trim() } : {}),
        ...(patch.email !== undefined ? { email: patch.email.trim() } : {}),
        ...(patch.personalEmail !== undefined ? { personalEmail: patch.personalEmail.trim() } : {}),
        ...(patch.workPhone !== undefined ? { workPhone: patch.workPhone.trim() } : {}),
        ...(patch.personalPhone !== undefined ? { personalPhone: patch.personalPhone.trim() } : {}),
        ...(patch.company !== undefined ? { company: patch.company.trim() } : {}),
        ...(patch.jobTitle !== undefined ? { jobTitle: patch.jobTitle.trim() } : {}),
        ...(patch.department !== undefined ? { department: patch.department.trim() } : {}),
        ...(patch.office !== undefined ? { office: patch.office.trim() } : {}),
        ...(patch.birthday !== undefined ? { birthday: patch.birthday.trim() } : {}),
        ...(patch.links !== undefined ? { links: [...patch.links] } : {}),
        ...(patch.tags !== undefined ? { tags: [...new Set(patch.tags.map((t) => t.trim()).filter(Boolean))] } : {}),
        ...(patch.avatarUrl !== undefined ? { avatarUrl: sanitizeHyperAvatar(patch.avatarUrl) } : {}),
        ...(patch.source !== undefined ? { source: patch.source } : {}),
        ...(patch.favorite !== undefined ? { favorite: patch.favorite } : {}),
        ...(patch.notes !== undefined ? { notes: patch.notes.trim() } : {}),
        updatedAt: new Date().toISOString(),
      };
      ws.contacts[contactId] = updated;
      return this.hydrateContact(ws, updated);
    });
  }

  private hydrateChannel(ws: StoredWorkspaceState, channel: HyperProjectChannel): HyperProjectChannel {
    return {
      ...channel,
      localBotRoomId: ws.localBotRooms[channel.projectId] ?? null,
    };
  }

  async deleteContact(workspaceId: string, contactId: string): Promise<{ deleted: boolean; projectIds: string[] }> {
    return this.mutate((data) => {
      const ws = this.workspace(data, workspaceId);
      const projectIds = this.projectIdsForContact(ws, contactId);
      if (projectIds.length > 0) {
        return { deleted: false, projectIds };
      }
      delete ws.contacts[contactId];
      return { deleted: true, projectIds: [] };
    });
  }

  async ensureChannel(
    workspaceId: string,
    projectId: string,
    actorUserId: string,
    projectName?: string,
  ): Promise<HyperProjectChannel> {
    return this.mutate((data) => {
      const ws = this.workspace(data, workspaceId);
      const existing = ws.channels[projectId];
      if (existing) {
        if (projectName && projectName.trim() && existing.projectName !== projectName.trim()) {
          const updated: HyperProjectChannel = {
            ...existing,
            projectName: projectName.trim(),
            updatedAt: new Date().toISOString(),
          };
          ws.channels[projectId] = updated;
          return this.hydrateChannel(ws, updated);
        }
        return this.hydrateChannel(ws, existing);
      }
      const now = new Date().toISOString();
      const channel: HyperProjectChannel = {
        workspaceId,
        projectId,
        roomId: `local-${projectId}`,
        projectName: projectName?.trim() || 'Project',
        mainBotEnabled: true,
        kanbanSyncEnabled: true,
        createdBy: actorUserId,
        createdAt: now,
        updatedAt: now,
        assignedLocalBotIds: [],
      };
      ws.channels[projectId] = channel;
      return this.hydrateChannel(ws, channel);
    });
  }

  async updateChannel(
    workspaceId: string,
    projectId: string,
    actorUserId: string,
    patch: HyperProjectChannelPatch,
  ): Promise<HyperProjectChannel> {
    return this.mutate((data) => {
      const ws = this.workspace(data, workspaceId);
      const existing = ws.channels[projectId] ?? {
        workspaceId,
        projectId,
        roomId: `local-${projectId}`,
        projectName: patch.projectName?.trim() || 'Project',
        mainBotEnabled: true,
        kanbanSyncEnabled: true,
        createdBy: actorUserId,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        assignedLocalBotIds: [],
      };
      const updated: HyperProjectChannel = {
        ...existing,
        ...(patch.projectName !== undefined ? { projectName: patch.projectName.trim() } : {}),
        ...(patch.mainBotEnabled !== undefined ? { mainBotEnabled: patch.mainBotEnabled } : {}),
        ...(patch.kanbanSyncEnabled !== undefined ? { kanbanSyncEnabled: patch.kanbanSyncEnabled } : {}),
        updatedAt: new Date().toISOString(),
      };
      ws.channels[projectId] = updated;
      return this.hydrateChannel(ws, updated);
    });
  }

  async setAssignedLocalBots(workspaceId: string, projectId: string, botIds: string[]): Promise<HyperProjectChannel> {
    return this.mutate((data) => {
      const ws = this.workspace(data, workspaceId);
      const existing = ws.channels[projectId];
      if (!existing) throw new Error('Project channel not found.');
      const updated: HyperProjectChannel = {
        ...existing,
        assignedLocalBotIds: [...new Set(botIds)],
        updatedAt: new Date().toISOString(),
      };
      ws.channels[projectId] = updated;
      return this.hydrateChannel(ws, updated);
    });
  }

  async listProjectContacts(workspaceId: string, projectId: string): Promise<HyperProjectContact[]> {
    const data = await this.ensureLoaded();
    const ws = data.workspaces[workspaceId];
    if (!ws) return [];
    const links = ws.projectContacts[projectId] ?? [];
    return links
      .map((link) => this.hydrateProjectContact(ws, link))
      .filter((entry): entry is HyperProjectContact => entry !== null);
  }

  async addProjectContact(
    workspaceId: string,
    projectId: string,
    actorUserId: string,
    input: HyperProjectContactInput,
    projectName?: string,
  ): Promise<HyperProjectContact> {
    return this.mutate((data) => {
      const ws = this.workspace(data, workspaceId);
      if (!ws.channels[projectId]) {
        const now = new Date().toISOString();
        ws.channels[projectId] = {
          workspaceId,
          projectId,
          roomId: `local-${projectId}`,
          projectName: projectName?.trim() || 'Project',
          mainBotEnabled: true,
          kanbanSyncEnabled: true,
          createdBy: actorUserId,
          createdAt: now,
          updatedAt: now,
          assignedLocalBotIds: [],
        };
      }
      const now = new Date().toISOString();
      let contactId = input.contactId;
      if (contactId && !ws.contacts[contactId]) {
        if (!input.contact) throw new Error('Contact not found.');
        contactId = undefined;
      }
      if (!contactId) {
        if (!input.contact) throw new Error('Provide contactId or contact.');
        const emailLower = input.contact.email?.trim().toLowerCase() ?? '';
        const existingByEmail = emailLower
          ? Object.values(ws.contacts).find((c) => c.email.trim().toLowerCase() === emailLower)
          : undefined;
        if (existingByEmail) {
          contactId = existingByEmail.id;
        } else {
          contactId = randomUUID();
          ws.contacts[contactId] = {
            id: contactId,
            workspaceId,
            userId: null,
            displayName: input.contact.displayName.trim(),
            email: input.contact.email?.trim() ?? '',
            personalEmail: input.contact.personalEmail?.trim() ?? '',
            workPhone: input.contact.workPhone?.trim() ?? '',
            personalPhone: input.contact.personalPhone?.trim() ?? '',
            company: input.contact.company?.trim() ?? '',
            jobTitle: input.contact.jobTitle?.trim() ?? '',
            department: input.contact.department?.trim() ?? '',
            office: input.contact.office?.trim() ?? '',
            birthday: input.contact.birthday?.trim() ?? '',
            links: input.contact.links ? [...input.contact.links] : [],
            tags: input.contact.tags ? [...new Set(input.contact.tags.map((t) => t.trim()).filter(Boolean))] : [],
            avatarUrl: sanitizeHyperAvatar(input.contact.avatarUrl),
            source: input.contact.source ?? 'manual',
            favorite: Boolean(input.contact.favorite),
            notes: input.contact.notes?.trim() ?? '',
            createdBy: actorUserId,
            createdAt: now,
            updatedAt: now,
            projectIds: [],
          };
        }
      }
      const links = (ws.projectContacts[projectId] ??= []);
      const existingIdx = links.findIndex((link) => link.contactId === contactId);
      const link: StoredProjectContactLink = existingIdx >= 0
        ? {
            ...links[existingIdx]!,
            ...(input.role !== undefined ? { role: input.role } : {}),
            ...(input.roleLabel !== undefined ? { roleLabel: input.roleLabel.trim() } : {}),
            ...(input.inChargeOf !== undefined ? { inChargeOf: input.inChargeOf.trim() } : {}),
            ...(input.responsibilities !== undefined ? { responsibilities: [...input.responsibilities] } : {}),
            ...(input.favorite !== undefined ? { favorite: input.favorite } : {}),
            updatedAt: now,
          }
        : {
            workspaceId,
            projectId,
            contactId,
            role: input.role ?? 'member',
            roleLabel: input.roleLabel?.trim() ?? '',
            inChargeOf: input.inChargeOf?.trim() ?? '',
            responsibilities: input.responsibilities ? [...input.responsibilities] : [],
            favorite: Boolean(input.favorite),
            addedBy: actorUserId,
            addedAt: now,
            updatedAt: now,
          };
      if (existingIdx >= 0) links[existingIdx] = link;
      else links.push(link);
      return this.hydrateProjectContact(ws, link)!;
    });
  }

  async updateProjectContact(
    workspaceId: string,
    projectId: string,
    contactId: string,
    patch: HyperProjectContactPatch,
  ): Promise<HyperProjectContact | null> {
    return this.mutate((data) => {
      const ws = this.workspace(data, workspaceId);
      const links = ws.projectContacts[projectId] ?? [];
      const idx = links.findIndex((link) => link.contactId === contactId);
      if (idx < 0) return null;
      const now = new Date().toISOString();
      if (patch.contact && ws.contacts[contactId]) {
        const existing = ws.contacts[contactId]!;
        const cPatch = patch.contact;
        ws.contacts[contactId] = {
          ...existing,
          ...(cPatch.displayName !== undefined ? { displayName: cPatch.displayName.trim() } : {}),
          ...(cPatch.email !== undefined ? { email: cPatch.email.trim() } : {}),
          ...(cPatch.personalEmail !== undefined ? { personalEmail: cPatch.personalEmail.trim() } : {}),
          ...(cPatch.workPhone !== undefined ? { workPhone: cPatch.workPhone.trim() } : {}),
          ...(cPatch.personalPhone !== undefined ? { personalPhone: cPatch.personalPhone.trim() } : {}),
          ...(cPatch.company !== undefined ? { company: cPatch.company.trim() } : {}),
          ...(cPatch.jobTitle !== undefined ? { jobTitle: cPatch.jobTitle.trim() } : {}),
          ...(cPatch.department !== undefined ? { department: cPatch.department.trim() } : {}),
          ...(cPatch.office !== undefined ? { office: cPatch.office.trim() } : {}),
          ...(cPatch.birthday !== undefined ? { birthday: cPatch.birthday.trim() } : {}),
          ...(cPatch.links !== undefined ? { links: [...cPatch.links] } : {}),
          ...(cPatch.tags !== undefined ? { tags: [...new Set(cPatch.tags.map((t) => t.trim()).filter(Boolean))] } : {}),
          ...(cPatch.avatarUrl !== undefined ? { avatarUrl: sanitizeHyperAvatar(cPatch.avatarUrl) } : {}),
          ...(cPatch.source !== undefined ? { source: cPatch.source } : {}),
          ...(cPatch.favorite !== undefined ? { favorite: cPatch.favorite } : {}),
          ...(cPatch.notes !== undefined ? { notes: cPatch.notes.trim() } : {}),
          updatedAt: now,
        };
      }
      const next: StoredProjectContactLink = {
        ...links[idx]!,
        ...(patch.role !== undefined ? { role: patch.role } : {}),
        ...(patch.roleLabel !== undefined ? { roleLabel: patch.roleLabel.trim() } : {}),
        ...(patch.inChargeOf !== undefined ? { inChargeOf: patch.inChargeOf.trim() } : {}),
        ...(patch.responsibilities !== undefined ? { responsibilities: [...patch.responsibilities] } : {}),
        ...(patch.favorite !== undefined ? { favorite: patch.favorite } : {}),
        updatedAt: now,
      };
      links[idx] = next;
      return this.hydrateProjectContact(ws, next);
    });
  }

  async removeProjectContact(
    workspaceId: string,
    projectId: string,
    contactId: string,
  ): Promise<HyperContact | null> {
    return this.mutate((data) => {
      const ws = this.workspace(data, workspaceId);
      const links = ws.projectContacts[projectId] ?? [];
      const idx = links.findIndex((link) => link.contactId === contactId);
      if (idx < 0) return null;
      links.splice(idx, 1);
      const contact = ws.contacts[contactId];
      return contact ? this.hydrateContact(ws, contact) : null;
    });
  }

  async getMessages(
    workspaceId: string,
    roomId: string,
    options?: { beforeSeq?: number; limit?: number },
  ): Promise<{ messages: HyperProjectMessage[]; hasMore: boolean }> {
    const data = await this.ensureLoaded();
    const ws = data.workspaces[workspaceId];
    const all = ws?.messages[roomId] ?? [];
    const limit = Math.min(Math.max(options?.limit ?? 50, 1), 100);
    const filtered = options?.beforeSeq !== undefined ? all.filter((m) => m.seq < options.beforeSeq!) : all;
    const start = Math.max(0, filtered.length - limit);
    return {
      messages: filtered.slice(start),
      hasMore: start > 0,
    };
  }

  async appendMessage(
    workspaceId: string,
    roomId: string,
    input: Omit<HyperProjectMessage, 'seq' | 'createdAt' | 'roomId' | 'reactions'> & {
      createdAt?: string;
      reactions?: HyperMessageReaction[];
    },
  ): Promise<{ message: HyperProjectMessage; created: boolean }> {
    return this.mutate((data) => {
      const ws = this.workspace(data, workspaceId);
      const list = (ws.messages[roomId] ??= []);
      if (input.clientRequestId) {
        const existing = list.find((m) => m.clientRequestId === input.clientRequestId);
        if (existing) return { message: existing, created: false };
      }
      const nextSeq = list.length > 0 ? list[list.length - 1]!.seq + 1 : 1;
      const resolvedReplyToSeq: number | null =
        input.replyToSeq != null ? resolveLocalThreadRoot(list, input.replyToSeq) : null;
      const message: HyperProjectMessage = {
        roomId,
        seq: nextSeq,
        text: input.text,
        createdAt: input.createdAt ?? new Date().toISOString(),
        author: input.author,
        runId: input.runId,
        clientRequestId: input.clientRequestId ?? null,
        replyToSeq: resolvedReplyToSeq,
        messageKind: input.messageKind ?? 'chat',
        metadata: input.metadata ?? null,
        reactions: input.reactions ? input.reactions.map((r) => ({ emoji: r.emoji, userIds: [...r.userIds] })) : [],
      };
      list.push(message);
      if (list.length > MAX_MESSAGES_PER_ROOM) {
        list.splice(0, list.length - MAX_MESSAGES_PER_ROOM);
      }
      return { message, created: true };
    });
  }

  async toggleReaction(
    workspaceId: string,
    roomId: string,
    seq: number,
    userId: string,
    emoji: string,
  ): Promise<HyperMessageReaction[] | null> {
    return this.mutate((data) => {
      const ws = this.workspace(data, workspaceId);
      const message = (ws.messages[roomId] ?? []).find((m) => m.seq === seq);
      if (!message) return null;
      const reactions = message.reactions.map((r) => ({ emoji: r.emoji, userIds: [...r.userIds] }));
      const idx = reactions.findIndex((r) => r.emoji === emoji);
      if (idx < 0) {
        reactions.push({ emoji, userIds: [userId] });
      } else {
        const users = reactions[idx]!.userIds;
        const userIdx = users.indexOf(userId);
        if (userIdx >= 0) users.splice(userIdx, 1);
        else users.push(userId);
        if (users.length === 0) reactions.splice(idx, 1);
      }
      message.reactions = reactions;
      return reactions;
    });
  }

  async listRuns(workspaceId: string, roomId: string): Promise<HyperProjectRun[]> {
    const data = await this.ensureLoaded();
    return [...(data.workspaces[workspaceId]?.runs[roomId] ?? [])];
  }

  async upsertRun(workspaceId: string, roomId: string, run: HyperProjectRun): Promise<HyperProjectRun> {
    return this.mutate((data) => {
      const ws = this.workspace(data, workspaceId);
      const runs = (ws.runs[roomId] ??= []);
      const idx = runs.findIndex((r) => r.id === run.id);
      if (idx >= 0) runs[idx] = run;
      else runs.push(run);
      if (runs.length > MAX_RUNS_PER_ROOM) {
        runs.splice(0, runs.length - MAX_RUNS_PER_ROOM);
      }
      return run;
    });
  }

  async recordKanbanSync(
    workspaceId: string,
    projectId: string,
    actorUserId: string,
    input: HyperKanbanSyncInput,
    projectName?: string,
  ): Promise<{ duplicate: boolean; channel: HyperProjectChannel; message: HyperProjectMessage | null }> {
    return this.mutate((data) => {
      const ws = this.workspace(data, workspaceId);
      let channel = ws.channels[projectId];
      if (!channel) {
        const now = new Date().toISOString();
        channel = {
          workspaceId,
          projectId,
          roomId: `local-${projectId}`,
          projectName: projectName?.trim() || 'Project',
          mainBotEnabled: true,
          kanbanSyncEnabled: true,
          createdBy: actorUserId,
          createdAt: now,
          updatedAt: now,
          assignedLocalBotIds: [],
        };
        ws.channels[projectId] = channel;
      }
      const seen = (ws.kanbanRequestIds[projectId] ??= []);
      if (seen.includes(input.clientRequestId)) {
        const existingMessage = (ws.messages[channel.roomId] ?? []).find(
          (m) => m.clientRequestId === input.clientRequestId,
        );
        return { duplicate: true, channel, message: existingMessage ?? null };
      }
      seen.push(input.clientRequestId);
      if (seen.length > MAX_KANBAN_REQUEST_IDS) {
        seen.splice(0, seen.length - MAX_KANBAN_REQUEST_IDS);
      }
      if (!channel.kanbanSyncEnabled || input.postToChat === false) {
        return { duplicate: false, channel, message: null };
      }
      const list = (ws.messages[channel.roomId] ??= []);
      const nextSeq = list.length > 0 ? list[list.length - 1]!.seq + 1 : 1;
      const who = input.assignees.map((a) => a.name || a.email).filter(Boolean).join(', ');
      const verb =
        input.kind === 'assigned'
          ? who ? `assigned to ${who}` : 'assignments updated'
          : input.kind === 'status_changed'
            ? input.status ? `moved to ${input.status}` : 'status changed'
            : input.kind === 'created'
              ? 'created'
              : 'updated';
      const message: HyperProjectMessage = {
        roomId: channel.roomId,
        seq: nextSeq,
        text: `Kanban task "${input.taskTitle}" ${verb}.`,
        createdAt: new Date().toISOString(),
        author: { kind: 'user', userId: actorUserId },
        runId: null,
        clientRequestId: input.clientRequestId,
        replyToSeq: null,
        messageKind: 'kanban',
        metadata: {
          viewId: input.viewId,
          rowId: input.rowId,
          taskTitle: input.taskTitle,
          kind: input.kind,
          status: input.status ?? null,
          assignees: input.assignees,
        },
        reactions: [],
      };
      list.push(message);
      if (list.length > MAX_MESSAGES_PER_ROOM) {
        list.splice(0, list.length - MAX_MESSAGES_PER_ROOM);
      }
      return { duplicate: false, channel, message };
    });
  }

  async getLocalBotRoom(workspaceId: string, projectId: string): Promise<string | null> {
    const data = await this.ensureLoaded();
    return data.workspaces[workspaceId]?.localBotRooms[projectId] ?? null;
  }

  async setLocalBotRoom(workspaceId: string, projectId: string, botRoomId: string): Promise<void> {
    await this.mutate((data) => {
      const ws = this.workspace(data, workspaceId);
      ws.localBotRooms[projectId] = botRoomId;
    });
  }
}

export function buildLocalProjectBots(
  bots: Array<{ id: string; name: string }>,
  channel: HyperProjectChannel,
): { roomBots: HyperProjectBotInfo[]; mainBotId: string | null } {
  const mainBotId = bots[0]?.id ?? null;
  const assignedSet = new Set(channel.assignedLocalBotIds ?? []);
  if (mainBotId) {
    if (channel.mainBotEnabled) assignedSet.add(mainBotId);
    else assignedSet.delete(mainBotId);
  }
  const roomBots: HyperProjectBotInfo[] = bots
    .filter((bot) => assignedSet.has(bot.id))
    .map((bot) => ({
      botId: bot.id,
      displayName: bot.name,
      ownerId: null,
      contributionId: null,
      isMainBot: bot.id === mainBotId,
      available: true,
      isLocal: true,
      assigned: true,
    }));
  return { roomBots, mainBotId };
}
