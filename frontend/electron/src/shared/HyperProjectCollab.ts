import { z } from 'zod';

/**
 * Shared contract for HyperTask Project Contacts, Realtime Sync, and Combined Project Chat.
 * Self-contained Zod schemas + TypeScript types used by Electron main, preload, and renderer.
 * Does not import unreleased definitions from hypercloud/server/src/HyperCloudProtocol.ts.
 */

export const HyperProjectId = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);

export const HyperProjectRequestId = z.string().trim().min(1).max(128);
export const HyperProjectTimestamp = z.string().min(1).max(64);
export const HyperProjectSeq = z.number().int().nonnegative();
export const HyperProjectBotId = z.string().trim().min(1).max(128);
export const HyperProjectMessageText = z.string().trim().min(1).max(16_384);
export const HyperProjectEmoji = z.string().trim().min(1).max(32);

export const HyperProjectRole = z.enum(['owner', 'lead', 'member', 'viewer']);
export type HyperProjectRole = z.infer<typeof HyperProjectRole>;

export const HyperContactSource = z.enum(['outlook', 'ad', 'workspace', 'manual']);
export type HyperContactSource = z.infer<typeof HyperContactSource>;

export const HyperKanbanSyncKind = z.enum(['assigned', 'status_changed', 'created', 'updated']);
export type HyperKanbanSyncKind = z.infer<typeof HyperKanbanSyncKind>;

export const HyperProjectShareStatus = z.enum([
  'saved',
  'synced',
  'shared',
  'invited',
  'pending',
  'needs_workspace_invite',
  'local',
  'error',
]);
export type HyperProjectShareStatus = z.infer<typeof HyperProjectShareStatus>;

export const HyperProjectRunStatus = z.enum([
  'queued',
  'claimed',
  'awaiting_owner_approval',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'expired',
]);
export type HyperProjectRunStatus = z.infer<typeof HyperProjectRunStatus>;

const MAX_AVATAR_DATA_URL_LENGTH = 48_000;
const MAX_AVATAR_HTTPS_URL_LENGTH = 512;
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;

/**
 * Accepts empty string, https:// URLs (<= 512 chars), or png/jpeg/webp base64 data URLs (<= 48,000 chars).
 * Strips oversized or unsafe avatars (e.g. SVG, javascript:, http:, oversized Outlook photos) without throwing.
 */
export function sanitizeHyperAvatar(url?: string | null): string {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (SAFE_DATA_IMAGE_RE.test(trimmed)) {
    return trimmed.length <= MAX_AVATAR_DATA_URL_LENGTH ? trimmed : '';
  }
  if (trimmed.length > MAX_AVATAR_HTTPS_URL_LENGTH) return '';
  if (!URL.canParse(trimmed)) return '';
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? trimmed : '';
  } catch {
    return '';
  }
}

export const HyperSafeAvatar = z
  .string()
  .refine(
    (value) => value === '' || sanitizeHyperAvatar(value) === value,
    'Avatar must be empty, an https:// URL (<=512 chars), or a png/jpeg/webp base64 data URL (<=48,000 chars).',
  );
export type HyperSafeAvatar = z.infer<typeof HyperSafeAvatar>;

const SAFE_LINK_PROTOCOLS = new Set(['https:', 'http:', 'mailto:']);

export function isSafeHyperContactLinkUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 512 || !URL.canParse(trimmed)) return false;
  try {
    return SAFE_LINK_PROTOCOLS.has(new URL(trimmed).protocol);
  } catch {
    return false;
  }
}

export const HyperContactLink = z.strictObject({
  label: z.string().trim().min(1).max(80),
  url: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .refine(isSafeHyperContactLinkUrl, 'Link URL must use https://, http://, or mailto: (<=512 chars).'),
});
export type HyperContactLink = z.infer<typeof HyperContactLink>;

const optionalText = (max: number) => z.string().trim().max(max).optional();
const optionalEmail = z
  .string()
  .trim()
  .max(320)
  .refine((val) => val === '' || z.email().safeParse(val).success, 'Enter a valid email address.')
  .optional();

export const HyperContactInput = z.strictObject({
  displayName: z.string().trim().min(1).max(200),
  email: optionalEmail,
  personalEmail: optionalEmail,
  workPhone: optionalText(64),
  personalPhone: optionalText(64),
  company: optionalText(160),
  jobTitle: optionalText(160),
  department: optionalText(160),
  office: optionalText(160),
  birthday: optionalText(64),
  links: z.array(HyperContactLink).max(20).optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(32).optional(),
  avatarUrl: HyperSafeAvatar.optional(),
  source: HyperContactSource.optional(),
  favorite: z.boolean().optional(),
  notes: optionalText(4000),
});
export type HyperContactInput = z.input<typeof HyperContactInput>;

export const HyperContactPatch = HyperContactInput.partial();
export type HyperContactPatch = z.input<typeof HyperContactPatch>;

export const HyperContact = z.object({
  id: HyperProjectId,
  workspaceId: HyperProjectId,
  userId: HyperProjectId.nullable(),
  displayName: z.string().max(200),
  email: z.string().max(320),
  personalEmail: z.string().max(320),
  workPhone: z.string().max(64),
  personalPhone: z.string().max(64),
  company: z.string().max(160),
  jobTitle: z.string().max(160),
  department: z.string().max(160),
  office: z.string().max(160),
  birthday: z.string().max(64),
  links: z.array(HyperContactLink),
  tags: z.array(z.string()),
  avatarUrl: z.string(),
  source: HyperContactSource,
  favorite: z.boolean(),
  notes: z.string().max(4000),
  createdBy: z.string(),
  createdAt: HyperProjectTimestamp,
  updatedAt: HyperProjectTimestamp,
  projectIds: z.array(HyperProjectId).default([]),
});
export type HyperContact = z.infer<typeof HyperContact>;

export const HyperProjectContact = z.object({
  workspaceId: HyperProjectId,
  projectId: HyperProjectId,
  contactId: HyperProjectId,
  role: HyperProjectRole,
  roleLabel: z.string().max(120),
  inChargeOf: z.string().max(300),
  responsibilities: z.array(z.string().max(200)),
  favorite: z.boolean(),
  addedBy: z.string(),
  addedAt: HyperProjectTimestamp,
  updatedAt: HyperProjectTimestamp,
  contact: HyperContact,
  userId: HyperProjectId.nullable(),
  online: z.boolean(),
  workspaceMember: z.boolean(),
});
export type HyperProjectContact = z.infer<typeof HyperProjectContact>;

export const HyperProjectContactInput = z
  .strictObject({
    contactId: HyperProjectId.optional(),
    contact: HyperContactInput.optional(),
    role: HyperProjectRole.optional(),
    roleLabel: optionalText(120),
    inChargeOf: optionalText(300),
    responsibilities: z.array(z.string().trim().min(1).max(200)).max(32).optional(),
    favorite: z.boolean().optional(),
    sendWorkspaceInvite: z.boolean().optional(),
  })
  .refine((value) => Boolean(value.contactId || value.contact), 'Provide contactId or contact.');
export type HyperProjectContactInput = z.input<typeof HyperProjectContactInput>;

export const HyperProjectContactPatch = z.strictObject({
  role: HyperProjectRole.optional(),
  roleLabel: optionalText(120),
  inChargeOf: optionalText(300),
  responsibilities: z.array(z.string().trim().min(1).max(200)).max(32).optional(),
  favorite: z.boolean().optional(),
  contact: HyperContactPatch.optional(),
});
export type HyperProjectContactPatch = z.input<typeof HyperProjectContactPatch>;

export const HyperProjectChannel = z.object({
  workspaceId: HyperProjectId,
  projectId: HyperProjectId,
  roomId: z.union([HyperProjectId, z.literal('')]),
  projectName: z.string().max(200),
  mainBotEnabled: z.boolean(),
  kanbanSyncEnabled: z.boolean(),
  createdBy: z.string(),
  createdAt: HyperProjectTimestamp,
  updatedAt: HyperProjectTimestamp,
  assignedLocalBotIds: z.array(HyperProjectBotId).optional(),
  localBotRoomId: z.string().max(128).nullable().optional(),
});
export type HyperProjectChannel = z.infer<typeof HyperProjectChannel>;

export const HyperProjectChannelPatch = z.strictObject({
  projectName: z.string().trim().min(1).max(200).optional(),
  mainBotEnabled: z.boolean().optional(),
  kanbanSyncEnabled: z.boolean().optional(),
});
export type HyperProjectChannelPatch = z.input<typeof HyperProjectChannelPatch>;

export const HyperProjectBotInfo = z.object({
  botId: HyperProjectBotId,
  displayName: z.string().min(1).max(120),
  ownerId: HyperProjectId.nullable(),
  contributionId: HyperProjectId.nullable(),
  isMainBot: z.boolean(),
  available: z.boolean(),
  isLocal: z.boolean(),
  assigned: z.boolean(),
});
export type HyperProjectBotInfo = z.infer<typeof HyperProjectBotInfo>;

export const HyperMessageReaction = z.object({
  emoji: HyperProjectEmoji,
  userIds: z.array(z.string()),
});
export type HyperMessageReaction = z.infer<typeof HyperMessageReaction>;

export const HyperProjectMessageAuthor = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('user'), userId: z.string() }),
  z.object({
    kind: z.literal('bot'),
    botId: HyperProjectBotId,
    ownerId: z.string(),
    displayName: z.string().min(1).max(120),
  }),
]);

export const HyperProjectMessage = z.object({
  roomId: HyperProjectId,
  seq: HyperProjectSeq,
  text: z.string().max(16_384),
  createdAt: HyperProjectTimestamp,
  author: HyperProjectMessageAuthor,
  runId: HyperProjectId.nullable(),
  clientRequestId: HyperProjectRequestId.nullable().optional(),
  replyToSeq: HyperProjectSeq.nullable().optional(),
  messageKind: z.enum(['chat', 'system', 'kanban']).default('chat'),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
  reactions: z.array(HyperMessageReaction).default([]),
});
export type HyperProjectMessage = z.infer<typeof HyperProjectMessage>;

export const HyperProjectRun = z.object({
  id: HyperProjectId,
  workspaceId: HyperProjectId,
  roomId: HyperProjectId,
  ownerId: z.string(),
  requestedBy: z.string(),
  botId: HyperProjectBotId,
  displayName: z.string().min(1).max(128),
  triggerSeq: HyperProjectSeq.nullable(),
  status: HyperProjectRunStatus,
  progress: z.number().int().min(0).max(100).nullable(),
  createdAt: HyperProjectTimestamp,
  updatedAt: HyperProjectTimestamp,
  botRoomId: z.string().max(128).nullable().optional(),
});
export type HyperProjectRun = z.infer<typeof HyperProjectRun>;

export const HyperDirectoryEntry = z.object({
  name: z.string().max(512),
  email: z.string().max(320),
  personalEmail: z.string().max(320).optional(),
  workPhone: z.string().max(256).optional(),
  personalPhone: z.string().max(256).optional(),
  company: z.string().max(1024).optional(),
  jobTitle: z.string().max(1024).optional(),
  department: z.string().max(1024).optional(),
  office: z.string().max(1024).optional(),
  birthday: z.string().max(64).optional(),
  website: z.string().max(512).optional(),
  photo: z.string().optional(),
  source: HyperContactSource,
  userId: HyperProjectId.nullable().optional(),
  workspaceMember: z.boolean(),
  existingContactId: HyperProjectId.nullable().optional(),
});
export type HyperDirectoryEntry = z.infer<typeof HyperDirectoryEntry>;

export const HyperKanbanAssignee = z.strictObject({
  name: z.string().trim().max(200),
  email: z.string().trim().max(320),
});

export const HyperKanbanSyncInput = z.strictObject({
  clientRequestId: HyperProjectRequestId,
  viewId: HyperProjectId,
  rowId: HyperProjectId,
  taskTitle: z.string().trim().min(1).max(500),
  kind: HyperKanbanSyncKind,
  status: z.string().trim().max(120).optional(),
  assignees: z.array(HyperKanbanAssignee).max(50),
  postToChat: z.boolean().optional(),
});
export type HyperKanbanSyncInput = z.input<typeof HyperKanbanSyncInput>;

export const HyperProjectMember = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
});
export type HyperProjectMember = z.infer<typeof HyperProjectMember>;

export const HyperProjectState = z.object({
  mode: z.enum(['cloud', 'local']),
  currentUserId: z.string(),
  canInviteToWorkspace: z.boolean().optional(),
  channel: HyperProjectChannel,
  contacts: z.array(HyperProjectContact),
  roomBots: z.array(HyperProjectBotInfo),
  mainBotId: HyperProjectBotId.nullable(),
  messages: z.array(HyperProjectMessage),
  hasMore: z.boolean(),
  runs: z.array(HyperProjectRun),
  members: z.array(HyperProjectMember),
  localBots: z.array(z.object({ id: HyperProjectBotId, name: z.string(), isMainBot: z.boolean() })),
});
export type HyperProjectState = z.infer<typeof HyperProjectState>;

export const HyperProjectEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('contacts_changed'), workspaceId: HyperProjectId }),
  z.object({
    type: z.literal('project_contacts_changed'),
    workspaceId: HyperProjectId,
    projectId: HyperProjectId,
    roomId: HyperProjectId,
  }),
  z.object({
    type: z.literal('project_membership_changed'),
    workspaceId: HyperProjectId,
    projectId: HyperProjectId,
    roomId: HyperProjectId,
    projectName: z.string(),
    action: z.enum(['added', 'updated', 'removed']),
  }),
  z.object({
    type: z.literal('project_channel_changed'),
    workspaceId: HyperProjectId,
    projectId: HyperProjectId,
    roomId: HyperProjectId,
  }),
  z.object({
    type: z.literal('project_kanban_updated'),
    workspaceId: HyperProjectId,
    projectId: HyperProjectId,
    roomId: HyperProjectId,
    viewId: HyperProjectId,
    rowId: HyperProjectId,
    taskTitle: z.string(),
    kind: HyperKanbanSyncKind,
    status: z.string().nullable().optional(),
    assignees: z.array(HyperKanbanAssignee),
    actorUserId: z.string(),
    updatedAt: HyperProjectTimestamp,
  }),
  z.object({
    type: z.literal('message'),
    workspaceId: HyperProjectId,
    projectId: HyperProjectId.optional(),
    roomId: HyperProjectId,
    message: HyperProjectMessage,
  }),
  z.object({ type: z.literal('run_status'), run: HyperProjectRun }),
  z.object({
    type: z.literal('presence'),
    workspaceId: HyperProjectId,
    roomId: HyperProjectId,
    bots: z.array(HyperProjectBotInfo),
  }),
  z.object({
    type: z.literal('message_reaction_changed'),
    workspaceId: HyperProjectId,
    roomId: HyperProjectId,
    seq: HyperProjectSeq,
    reactions: z.array(HyperMessageReaction),
  }),
  z.object({
    type: z.literal('typing'),
    workspaceId: HyperProjectId,
    roomId: HyperProjectId,
    userId: z.string(),
    typing: z.boolean(),
  }),
  z.object({
    type: z.literal('access_revoked'),
    workspaceId: HyperProjectId,
    roomId: HyperProjectId,
  }),
  z.object({
    type: z.literal('connection'),
    status: z.enum(['cloud', 'local', 'offline']),
  }),
]);
export type HyperProjectEvent = z.infer<typeof HyperProjectEvent>;

export const HyperProjectsChannel = {
  Act: 'hyper-projects:act',
  Event: 'hyper-projects:event',
} as const;

export const HyperProjectSendMessageInput = z.strictObject({
  clientRequestId: HyperProjectRequestId,
  text: HyperProjectMessageText,
  mentionBotId: HyperProjectBotId.optional(),
  mentionContributionId: HyperProjectId.optional(),
  replyToSeq: HyperProjectSeq.nullable().optional(),
});
export type HyperProjectSendMessageInput = z.input<typeof HyperProjectSendMessageInput>;

export const HyperProjectAction = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('listContacts'),
    workspaceId: HyperProjectId,
    query: z.string().max(200).optional(),
  }),
  z.strictObject({
    type: z.literal('createContact'),
    workspaceId: HyperProjectId,
    input: HyperContactInput,
  }),
  z.strictObject({
    type: z.literal('updateContact'),
    workspaceId: HyperProjectId,
    contactId: HyperProjectId,
    patch: HyperContactPatch,
  }),
  z.strictObject({
    type: z.literal('deleteContact'),
    workspaceId: HyperProjectId,
    contactId: HyperProjectId,
  }),
  z.strictObject({
    type: z.literal('searchDirectory'),
    workspaceId: HyperProjectId,
    query: z.string().trim().min(1).max(128),
  }),
  z.strictObject({
    type: z.literal('getProjectState'),
    workspaceId: HyperProjectId,
    projectId: HyperProjectId,
    projectName: z.string().trim().max(200).optional(),
  }),
  z.strictObject({
    type: z.literal('updateProjectSettings'),
    workspaceId: HyperProjectId,
    projectId: HyperProjectId,
    patch: HyperProjectChannelPatch,
  }),
  z.strictObject({
    type: z.literal('addProjectContact'),
    workspaceId: HyperProjectId,
    projectId: HyperProjectId,
    input: HyperProjectContactInput,
    projectName: z.string().trim().max(200).optional(),
  }),
  z.strictObject({
    type: z.literal('updateProjectContact'),
    workspaceId: HyperProjectId,
    projectId: HyperProjectId,
    contactId: HyperProjectId,
    patch: HyperProjectContactPatch,
  }),
  z.strictObject({
    type: z.literal('removeProjectContact'),
    workspaceId: HyperProjectId,
    projectId: HyperProjectId,
    contactId: HyperProjectId,
  }),
  z.strictObject({
    type: z.literal('assignProjectBot'),
    workspaceId: HyperProjectId,
    projectId: HyperProjectId,
    botId: HyperProjectBotId,
    displayName: z.string().trim().min(1).max(120).optional(),
    capabilities: z.array(z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/)).max(64).optional(),
  }),
  z.strictObject({
    type: z.literal('revokeProjectBot'),
    workspaceId: HyperProjectId,
    projectId: HyperProjectId,
    botIdOrContributionId: HyperProjectBotId,
  }),
  z.strictObject({
    type: z.literal('loadEarlierMessages'),
    workspaceId: HyperProjectId,
    projectId: HyperProjectId,
    beforeSeq: HyperProjectSeq.positive(),
  }),
  z.strictObject({
    type: z.literal('sendMessage'),
    workspaceId: HyperProjectId,
    projectId: HyperProjectId,
    input: HyperProjectSendMessageInput,
  }),
  z.strictObject({
    type: z.literal('toggleReaction'),
    workspaceId: HyperProjectId,
    projectId: HyperProjectId,
    seq: HyperProjectSeq,
    emoji: HyperProjectEmoji,
  }),
  z.strictObject({
    type: z.literal('sendTyping'),
    workspaceId: HyperProjectId,
    projectId: HyperProjectId,
    typing: z.boolean(),
  }),
  z.strictObject({
    type: z.literal('broadcastKanbanUpdate'),
    workspaceId: HyperProjectId,
    projectId: HyperProjectId,
    input: HyperKanbanSyncInput,
    projectName: z.string().trim().max(200).optional(),
  }),
  z.strictObject({
    type: z.literal('subscribeProject'),
    workspaceId: HyperProjectId,
    projectId: HyperProjectId,
  }),
  z.strictObject({
    type: z.literal('unsubscribeProject'),
    workspaceId: HyperProjectId,
    projectId: HyperProjectId,
  }),
]);
export type HyperProjectAction = z.input<typeof HyperProjectAction>;

export interface HyperProjectsApi {
  listContacts(workspaceId: string, query?: string): Promise<HyperContact[]>;
  createContact(workspaceId: string, input: HyperContactInput): Promise<HyperContact>;
  updateContact(workspaceId: string, contactId: string, patch: HyperContactPatch): Promise<HyperContact>;
  deleteContact(workspaceId: string, contactId: string): Promise<void>;
  searchDirectory(workspaceId: string, query: string): Promise<HyperDirectoryEntry[]>;
  getProjectState(workspaceId: string, projectId: string, projectName?: string): Promise<HyperProjectState>;
  updateProjectSettings(
    workspaceId: string,
    projectId: string,
    patch: HyperProjectChannelPatch,
  ): Promise<HyperProjectChannel>;
  addProjectContact(
    workspaceId: string,
    projectId: string,
    input: HyperProjectContactInput,
    projectName?: string,
  ): Promise<{ member: HyperProjectContact; shareStatus: HyperProjectShareStatus; shareNote?: string }>;
  updateProjectContact(
    workspaceId: string,
    projectId: string,
    contactId: string,
    patch: HyperProjectContactPatch,
  ): Promise<{ member: HyperProjectContact; shareStatus: HyperProjectShareStatus; shareNote?: string }>;
  removeProjectContact(
    workspaceId: string,
    projectId: string,
    contactId: string,
  ): Promise<{ shareStatus: HyperProjectShareStatus; shareNote?: string }>;
  assignProjectBot(
    workspaceId: string,
    projectId: string,
    botId: string,
    displayName?: string,
    capabilities?: string[],
  ): Promise<HyperProjectBotInfo[]>;
  revokeProjectBot(
    workspaceId: string,
    projectId: string,
    botIdOrContributionId: string,
  ): Promise<HyperProjectBotInfo[]>;
  loadEarlierMessages(
    workspaceId: string,
    projectId: string,
    beforeSeq: number,
  ): Promise<{ messages: HyperProjectMessage[]; hasMore: boolean }>;
  sendMessage(
    workspaceId: string,
    projectId: string,
    input: HyperProjectSendMessageInput,
  ): Promise<{ message: HyperProjectMessage; run: HyperProjectRun | null }>;
  toggleReaction(
    workspaceId: string,
    projectId: string,
    seq: number,
    emoji: string,
  ): Promise<{ seq: number; reactions: HyperMessageReaction[] }>;
  sendTyping(workspaceId: string, projectId: string, typing: boolean): Promise<void>;
  broadcastKanbanUpdate(
    workspaceId: string,
    projectId: string,
    input: HyperKanbanSyncInput,
    projectName?: string,
  ): Promise<{ ok: true; message?: HyperProjectMessage | null }>;
  subscribeProject(workspaceId: string, projectId: string): Promise<void>;
  unsubscribeProject(workspaceId: string, projectId: string): Promise<void>;
  onEvent(listener: (event: HyperProjectEvent) => void): () => void;
}
