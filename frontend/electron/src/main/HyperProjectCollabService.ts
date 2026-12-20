import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { HyperCloudRest } from '@shared/HyperCloud';
import {
  hyperBotIsCoreTool,
  hyperBotIsExcelLiveTool,
  hyperBotIsFileTool,
  hyperBotIsVaultTool,
  type HyperBotsEvent,
  type HyperBotsRunStatus,
} from '@shared/HyperBots';
import { HYPER_BOTS_CORE_LOADER } from '@shared/HyperBotsCoreTools';
import { hyperTaskViewExtra } from '@shared/HyperTaskView';
import { HyperErrorSchema } from '@shared/protobuf/hyper-error/errors_pb';
import {
  HyperContact,
  HyperMessageReaction,
  HyperProjectBotId,
  HyperProjectChannel,
  HyperProjectContact,
  HyperProjectEvent,
  HyperProjectId,
  HyperProjectMember,
  HyperProjectMessage,
  HyperProjectRun,
  HyperProjectRunStatus,
  HyperProjectSeq,
  HyperProjectTimestamp,
  isSafeHyperContactLinkUrl,
  sanitizeHyperAvatar,
  type HyperContactInput,
  type HyperContactPatch,
  type HyperDirectoryEntry,
  type HyperKanbanSyncInput,
  type HyperProjectBotInfo,
  type HyperProjectChannelPatch,
  type HyperProjectContactInput,
  type HyperProjectContactPatch,
  type HyperProjectRole,
  type HyperProjectSendMessageInput,
  type HyperProjectShareStatus,
  type HyperProjectState,
} from '@shared/HyperProjectCollab';
import {
  AFAccessLevelPB,
  GetSharedUsersPayloadPBSchema,
  GetSharedViewSectionResponsePBSchema,
  RemoveUserFromSharedPagePayloadPBSchema,
  RepeatedSharedUserPBSchema,
  RepeatedViewPBSchema,
  SharedViewSectionPB,
  SharePageWithUserPayloadPBSchema,
  ViewIdPBSchema,
  ViewLayoutPB,
  ViewPBSchema,
} from '@shared/protobuf/hyper-folder/view_pb';
import { GetWorkspaceViewPBSchema, WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { RepeatedUserWorkspacePBSchema, UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import {
  AFRolePB,
  AuthTypePB,
  QueryWorkspacePBSchema,
  RepeatedWorkspaceMemberPBSchema,
  WorkspaceMemberInvitationPBSchema,
  WorkspaceTypePB,
} from '@shared/protobuf/hyper-user/workspace_pb';
import type { HyperCloudClient } from './HyperCloudClient';
import { HyperCloudError } from './HyperCloudClient';
import { hyperBotsReadIdentity, type HyperBotsHub } from './HyperBotsHub';
import type { HyperBotsRuntime } from './HyperBotsRuntime';
import type { HyperPersonSchema } from './HyperOutlookSchema';
import { buildLocalProjectBots, HyperProjectCollabStore } from './HyperProjectCollabStore';

export class HyperProjectCollabError extends Error {
  constructor(readonly code: string, message?: string) {
    super(message ?? code);
    this.name = 'HyperProjectCollabError';
  }
}

export interface HyperProjectCollabDeps {
  directory: string;
  cloud?: Pick<
    HyperCloudClient,
    'identity' | 'context' | 'restJson' | 'subscribe' | 'unsubscribe' | 'sendTyping' | 'onEvent' | 'onRawEvent'
  >;
  requestCore: (event: string, payload: Uint8Array) => Promise<{ status: number; payload: Uint8Array }>;
  botsHub?: Pick<HyperBotsHub, 'current' | 'onSwitch'>;
  outlook?: {
    request(
      op: 'people.search',
      args: { query: string; limit?: number },
    ): Promise<Array<z.output<typeof HyperPersonSchema>>>;
  };
}

const CloudContributionSchema = z.object({
  id: HyperProjectId,
  ownerId: HyperProjectId,
  botId: HyperProjectBotId,
  displayName: z.string().min(1).max(120),
  capabilities: z.array(z.string()).default([]),
  available: z.boolean(),
  isMainBot: z.boolean().optional(),
});

const CloudRoomDetailSchema = z.object({
  id: HyperProjectId,
  workspaceId: HyperProjectId,
  name: z.string(),
  createdAt: HyperProjectTimestamp,
  participants: z.array(z.object({ userId: HyperProjectId, role: z.enum(['owner', 'member']) })).default([]),
  bots: z.array(CloudContributionSchema).default([]),
  currentSeq: HyperProjectSeq,
});

const CloudHistorySchema = z.object({
  messages: z.array(HyperProjectMessage),
  hasMore: z.boolean(),
});

const CloudPostedMessageSchema = z.object({
  message: HyperProjectMessage,
  run: HyperProjectRun.nullable(),
});

const CloudEnsureResponseSchema = z.object({
  project: HyperProjectChannel,
  room: CloudRoomDetailSchema,
});

const CloudProjectContactAddedSchema = z.object({
  contact: HyperProjectContact,
  roomId: HyperProjectId,
});

const CloudReactionListSchema = z.array(HyperMessageReaction);

const CloudKanbanSyncResponseSchema = z.object({
  updated: z.boolean(),
  roomId: HyperProjectId,
  message: HyperProjectMessage.nullable(),
});

const CloudContactListSchema = z.array(HyperContact);
const CloudProjectContactListSchema = z.array(HyperProjectContact);
const CloudMemberListSchema = z.array(HyperProjectMember);
const CloudRunListSchema = z.array(HyperProjectRun);

const LOCAL_ROOM_ID_RE = /^[a-z0-9-]{1,32}$/;

const ROLE_TO_ACCESS: Record<HyperProjectRole, AFAccessLevelPB> = {
  owner: AFAccessLevelPB.FullAccess,
  lead: AFAccessLevelPB.FullAccess,
  member: AFAccessLevelPB.ReadAndWrite,
  viewer: AFAccessLevelPB.ReadOnly,
};

type ShareResult = { shareStatus: HyperProjectShareStatus; shareNote?: string };

function savedCloudContact(member: HyperProjectContact, share: ShareResult): ShareResult & { member: HyperProjectContact } {
  // Core may have accepted the change before HyperCloud can confirm the page grant.
  if (!member.workspaceMember && (share.shareStatus === 'shared' || share.shareStatus === 'synced')) {
    return { member, shareStatus: 'pending' };
  }
  return { member, ...share };
}

type ContactChange =
  | { kind: 'add'; input: HyperProjectContactInput; projectName?: string }
  | { kind: 'update'; contactId: string; patch: HyperProjectContactPatch }
  | { kind: 'remove'; contactId: string };

// Validate the cloud's stricter limits before any page grant or invitation is sent.
function validateContactRequest(schema: z.ZodType, input: unknown): void {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new HyperProjectCollabError('invalid_input', parsed.error.issues[0]?.message);
  if (Buffer.byteLength(JSON.stringify(input)) > 72 * 1024) throw new HyperProjectCollabError('payload_too_large');
}

function contactMatchesQuery(contact: HyperContact, q: string): boolean {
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
}

function enc(segment: string): string {
  return encodeURIComponent(segment);
}

function sanitizeContactInput<T extends { avatarUrl?: string; links?: Array<{ label: string; url: string }> }>(
  input: T,
): T {
  const next: T = { ...input };
  if ('avatarUrl' in input && input.avatarUrl !== undefined) {
    next.avatarUrl = sanitizeHyperAvatar(input.avatarUrl);
  }
  if (input.links !== undefined) {
    next.links = input.links.filter((link) => isSafeHyperContactLinkUrl(link.url));
  }
  return next;
}

function mapBotRunStatus(status: HyperBotsRunStatus): z.infer<typeof HyperProjectRunStatus> {
  switch (status) {
    case 'queued':
      return 'queued';
    case 'running':
      return 'running';
    case 'waiting_approval':
      return 'awaiting_owner_approval';
    case 'done':
      return 'succeeded';
    case 'failed':
      return 'failed';
  }
}

function toProjectBotInfo(
  contribution: z.infer<typeof CloudContributionSchema>,
  currentUserId: string,
  mainBotId: string | null,
): HyperProjectBotInfo {
  const isLocal = contribution.ownerId === currentUserId;
  return {
    botId: contribution.botId,
    displayName: contribution.displayName,
    ownerId: contribution.ownerId,
    contributionId: contribution.id,
    isMainBot: contribution.isMainBot ?? (isLocal && mainBotId !== null && contribution.botId === mainBotId),
    available: contribution.available,
    isLocal,
    assigned: true,
  };
}

interface WorkspaceScope {
  mode: 'cloud' | 'local';
  accountKey: string;
  currentUserId: string;
  profileId: bigint;
  userEmail: string;
  isServerWorkspace: boolean;
}

interface LocalBotDispatch {
  accountKey: string;
  workspaceId: string;
  projectId: string;
  roomId: string;
  botRoomId: string;
  botId: string;
  displayName: string;
  ownerId: string;
  triggerSeq: number;
  threadRootSeq: number | null;
}

const MAX_LOCAL_BOT_DISPATCHES = 500;

function isNotFoundError(error: unknown): boolean {
  return error instanceof HyperCloudError && (error.status === 404 || error.code === 'not_found');
}

interface ProjectSubscription {
  workspaceId: string;
  projectId: string;
  refCount: number;
  roomId?: string;
  pending?: Promise<void>;
}

export class HyperProjectCollabService {
  private readonly listeners = new Set<(event: HyperProjectEvent) => void>();
  private readonly stores = new Map<string, HyperProjectCollabStore>();
  private readonly projectToRoom = new Map<string, string>();
  private readonly roomToProject = new Map<string, { workspaceId: string; projectId: string }>();
  private readonly roomLastSeq = new Map<string, number>();
  private readonly desiredSubscriptions = new Map<string, ProjectSubscription>();
  private readonly localBotDispatches = new Map<string, LocalBotDispatch>();
  private readonly pendingLocalPosts = new Map<string, LocalBotDispatch>();
  private readonly mirroredRuntimeMessages = new Set<string>();
  private readonly unsubscribers: Array<() => void> = [];
  private attachedRuntime: HyperBotsRuntime | null = null;
  private detachRuntime?: () => void;

  constructor(private readonly deps: HyperProjectCollabDeps) {
    if (deps.cloud) {
      this.unsubscribers.push(
        deps.cloud.onEvent((event) => {
          if (event.type === 'connection') {
            const status = deps.cloud!.context().status;
            this.emit({ type: 'connection', status: status === 'connected' ? 'cloud' : status === 'offline' ? 'offline' : 'local' });
            if (status === 'connected') this.reconcileDesiredSubscriptions();
            if (status === 'unavailable') {
              // A cleared session drops every feed in HyperCloudClient.
              for (const sub of this.desiredSubscriptions.values()) sub.roomId = undefined;
              this.projectToRoom.clear();
              this.roomToProject.clear();
              this.roomLastSeq.clear();
            }
          } else if (event.type === 'rooms_changed') {
            this.reconcileDesiredSubscriptions(event.workspaceId);
          } else if (event.type === 'access_revoked') {
            this.forgetRoom(event.workspaceId, event.roomId);
            this.emit(event);
          }
        }),
      );
      this.unsubscribers.push(deps.cloud.onRawEvent((raw) => this.handleRawCloudEvent(raw)));
    }
    if (deps.botsHub) {
      this.unsubscribers.push(
        deps.botsHub.onSwitch((runtime) => {
          this.attachRuntime(runtime);
        }),
      );
    }
  }

  onEvent(listener: (event: HyperProjectEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: HyperProjectEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        /* best effort */
      }
    }
  }

  invalidate(): void {
    this.stores.clear();
    this.projectToRoom.clear();
    this.roomToProject.clear();
    this.roomLastSeq.clear();
    this.desiredSubscriptions.clear();
    this.localBotDispatches.clear();
    this.pendingLocalPosts.clear();
    this.mirroredRuntimeMessages.clear();
    this.detachRuntime?.();
    this.detachRuntime = undefined;
    this.attachedRuntime = null;
    this.emit({ type: 'connection', status: 'offline' });
  }

  dispose(): void {
    this.invalidate();
    for (const off of this.unsubscribers.splice(0)) off();
  }

  private cacheRoom(workspaceId: string, projectId: string, roomId: string): void {
    const key = `${workspaceId}:${projectId}`;
    const prev = this.projectToRoom.get(key);
    this.projectToRoom.set(key, roomId);
    this.roomToProject.set(`${workspaceId}:${roomId}`, { workspaceId, projectId });
    if (prev !== roomId) this.reconcileDesiredSubscriptions(workspaceId, projectId);
  }

  private forgetRoom(workspaceId: string, roomId: string): void {
    const roomKey = `${workspaceId}:${roomId}`;
    const ref = this.roomToProject.get(roomKey);
    if (!ref) return;
    this.roomToProject.delete(roomKey);
    this.roomLastSeq.delete(roomKey);
    const key = `${workspaceId}:${ref.projectId}`;
    if (this.projectToRoom.get(key) === roomId) this.projectToRoom.delete(key);
    const sub = this.desiredSubscriptions.get(key);
    if (sub?.roomId === roomId) sub.roomId = undefined;
  }

  private getStore(accountKey: string): HyperProjectCollabStore {
    let store = this.stores.get(accountKey);
    if (!store) {
      store = new HyperProjectCollabStore(this.deps.directory, accountKey);
      this.stores.set(accountKey, store);
    }
    return store;
  }

  private async resolveScope(workspaceId: string): Promise<WorkspaceScope> {
    const profileReply = await this.deps.requestCore('GetUserProfile', new Uint8Array());
    if (profileReply.status !== 0) {
      throw new HyperProjectCollabError('sign_in_required', 'Sign in to HyperTask to use project contacts and chat.');
    }
    const profile = fromBinary(UserProfilePBSchema, profileReply.payload);
    if (profile.id === 0n) {
      throw new HyperProjectCollabError('sign_in_required', 'Sign in to HyperTask to use project contacts and chat.');
    }
    const identity = await hyperBotsReadIdentity(this.deps.requestCore);
    if (!identity) {
      throw new HyperProjectCollabError('sign_in_required', 'Sign in to HyperTask to use project contacts and chat.');
    }

    let isServerWorkspace = false;
    if (profile.userAuthType === AuthTypePB.Server) {
      const wsReply = await this.deps.requestCore('GetAllWorkspace', new Uint8Array());
      if (wsReply.status === 0) {
        try {
          const list = fromBinary(RepeatedUserWorkspacePBSchema, wsReply.payload);
          const ws = list.items.find((item) => item.workspaceId === workspaceId);
          isServerWorkspace = ws?.workspaceType === WorkspaceTypePB.ServerW;
        } catch {
          isServerWorkspace = false;
        }
      }
    }

    const cloudIdentity = this.deps.cloud?.identity() ?? null;
    const isCloud = profile.userAuthType === AuthTypePB.Server && isServerWorkspace && cloudIdentity !== null;

    return {
      mode: isCloud ? 'cloud' : 'local',
      accountKey: identity.key,
      currentUserId: isCloud ? cloudIdentity.userId : identity.userId,
      profileId: profile.id,
      userEmail: profile.email ?? '',
      isServerWorkspace,
    };
  }

  private async readLocalBots(): Promise<{ bots: Array<{ id: string; name: string; tools: string[] }>; mainBotId: string | null }> {
    if (!this.deps.botsHub) return { bots: [], mainBotId: null };
    try {
      const { runtime } = await this.deps.botsHub.current();
      this.attachRuntime(runtime);
      const bots = runtime.settings().bots.map((bot) => ({ id: bot.id, name: bot.name, tools: [...bot.tools] }));
      return { bots, mainBotId: bots[0]?.id ?? null };
    } catch {
      return { bots: [], mainBotId: null };
    }
  }

  private attachRuntime(runtime: HyperBotsRuntime | null): void {
    if (this.attachedRuntime === runtime) return;
    this.detachRuntime?.();
    this.detachRuntime = undefined;
    this.attachedRuntime = runtime;
    if (!runtime) return;

    const handler = (ev: HyperBotsEvent) => {
      if (ev.type !== 'run' && ev.type !== 'message') return;
      void this.handleLocalBotEvent(runtime, ev).catch(() => {});
    };
    runtime.events.on('event', handler);
    this.detachRuntime = () => {
      runtime.events.off('event', handler);
    };
  }

  private recordLocalBotDispatch(runId: string, dispatch: LocalBotDispatch): void {
    this.localBotDispatches.delete(runId);
    this.localBotDispatches.set(runId, dispatch);
    while (this.localBotDispatches.size > MAX_LOCAL_BOT_DISPATCHES) {
      const oldest = this.localBotDispatches.keys().next().value;
      if (oldest === undefined) break;
      this.localBotDispatches.delete(oldest);
    }
  }

  private resolveLocalDispatchForRun(
    snapshot: ReturnType<HyperBotsRuntime['snapshot']>,
    runId: string,
  ): LocalBotDispatch | undefined {
    const existing = this.localBotDispatches.get(runId);
    if (existing) return existing;
    const run = snapshot.runs.find((r) => r.id === runId);
    if (!run) return undefined;
    const trigger = snapshot.messages.find((m) => m.id === run.triggerMessageId);
    const pending = trigger ? this.pendingLocalPosts.get(trigger.clientMessageId) : undefined;
    if (!pending) return undefined;
    const bound: LocalBotDispatch = { ...pending, botId: run.botId };
    this.recordLocalBotDispatch(runId, bound);
    return bound;
  }

  private async handleLocalBotEvent(
    runtime: HyperBotsRuntime,
    ev: Extract<HyperBotsEvent, { type: 'run' | 'message' }>,
  ): Promise<void> {
    const snapshot = runtime.snapshot(ev.roomId);

    if (ev.type === 'run') {
      const dispatch = this.resolveLocalDispatchForRun(snapshot, ev.runId);
      if (!dispatch) return;
      const scope = await this.resolveScope(dispatch.workspaceId).catch(() => null);
      if (!scope || scope.mode !== 'local' || scope.accountKey !== dispatch.accountKey) return;
      const found = snapshot.runs.find((r) => r.id === ev.runId);
      if (!found) return;
      const store = this.getStore(scope.accountKey);
      const mapped: HyperProjectRun = {
        id: found.id,
        workspaceId: dispatch.workspaceId,
        roomId: dispatch.roomId,
        ownerId: dispatch.ownerId,
        requestedBy: dispatch.ownerId,
        botId: found.botId,
        displayName: runtime.settings().bots.find((b) => b.id === found.botId)?.name ?? dispatch.displayName,
        triggerSeq: dispatch.triggerSeq,
        status: mapBotRunStatus(found.status),
        progress: found.status === 'done' ? 100 : null,
        createdAt: found.createdAt,
        updatedAt: found.updatedAt,
        botRoomId: dispatch.botRoomId,
      };
      await store.upsertRun(dispatch.workspaceId, dispatch.roomId, mapped);
      this.emit({ type: 'run_status', run: mapped });
      return;
    }

    if (this.mirroredRuntimeMessages.has(ev.messageId)) return;
    const found = snapshot.messages.find((m) => m.id === ev.messageId);
    if (!found || found.author.kind !== 'bot' || !found.runId) return;
    const dispatch = this.resolveLocalDispatchForRun(snapshot, found.runId);
    if (!dispatch) return;
    const scope = await this.resolveScope(dispatch.workspaceId).catch(() => null);
    if (!scope || scope.mode !== 'local' || scope.accountKey !== dispatch.accountKey) return;
    this.mirroredRuntimeMessages.add(ev.messageId);
    const store = this.getStore(scope.accountKey);
    const botId = found.author.botId;
    const displayName = runtime.settings().bots.find((b) => b.id === botId)?.name ?? dispatch.displayName;
    const { message, created } = await store.appendMessage(dispatch.workspaceId, dispatch.roomId, {
      text: found.text,
      createdAt: found.createdAt,
      author: { kind: 'bot', botId, ownerId: dispatch.ownerId, displayName },
      runId: found.runId,
      clientRequestId: `local-bot-${found.id}`,
      replyToSeq: dispatch.threadRootSeq ?? null,
      messageKind: 'chat',
      metadata: null,
    });
    if (created) {
      this.emit({
        type: 'message',
        workspaceId: dispatch.workspaceId,
        projectId: dispatch.projectId,
        roomId: dispatch.roomId,
        message,
      });
    }
  }

  private handleRawCloudEvent(raw: Record<string, unknown>): void {
    const type = raw.type;
    if (typeof type !== 'string') return;
    const workspaceId = typeof raw.workspaceId === 'string' ? raw.workspaceId : '';

    if (type === 'message') {
      const msgParsed = HyperProjectMessage.safeParse(raw.message);
      if (!msgParsed.success || !workspaceId) return;
      const roomId = msgParsed.data.roomId;
      const prevSeq = this.roomLastSeq.get(`${workspaceId}:${roomId}`) ?? 0;
      if (msgParsed.data.seq > prevSeq) this.roomLastSeq.set(`${workspaceId}:${roomId}`, msgParsed.data.seq);
      const ref = this.roomToProject.get(`${workspaceId}:${roomId}`);
      this.emit({
        type: 'message',
        workspaceId,
        ...(ref ? { projectId: ref.projectId } : {}),
        roomId,
        message: msgParsed.data,
      });
      return;
    }

    if (type === 'presence') {
      const roomId = typeof raw.roomId === 'string' ? raw.roomId : '';
      const rawBots = z.array(CloudContributionSchema).safeParse(raw.bots);
      if (!workspaceId || !roomId || !rawBots.success) return;
      const currentUserId = this.deps.cloud?.identity()?.userId ?? '';
      const bots = rawBots.data.map((c) => toProjectBotInfo(c, currentUserId, null));
      this.emit({ type: 'presence', workspaceId, roomId, bots });
      return;
    }

    if (type === 'run_status') {
      const runParsed = HyperProjectRun.safeParse(raw.run);
      if (runParsed.success) this.emit({ type: 'run_status', run: runParsed.data });
      return;
    }

    if (type === 'access_revoked') return; // Already handled by the typed client listener.
    const parsed = HyperProjectEvent.safeParse(raw);
    if (parsed.success) {
      this.emit(parsed.data);
      if (parsed.data.type === 'project_membership_changed' || parsed.data.type === 'project_channel_changed') {
        if (parsed.data.type === 'project_membership_changed' && parsed.data.action === 'removed') {
          this.forgetRoom(parsed.data.workspaceId, parsed.data.roomId);
        } else {
          this.reconcileDesiredSubscriptions(parsed.data.workspaceId, parsed.data.projectId);
        }
      }
    }
  }

  private async projectManagerAccess(
    workspaceId: string,
    projectId: string,
    profileId: bigint,
    userEmail: string,
  ): Promise<'newDocument' | 'manager' | null> {
    const emailLower = userEmail.trim().toLowerCase();
    try {
      const viewReply = await this.deps.requestCore(
        'GetView',
        toBinary(ViewIdPBSchema, create(ViewIdPBSchema, { value: projectId })),
      );
      if (viewReply.status === 0) {
        const view = fromBinary(ViewPBSchema, viewReply.payload);
        if (view.id === projectId && view.oneOfCreatedBy.case === 'createdBy' && view.oneOfCreatedBy.value === profileId) {
          const created = Number(view.createTime);
          const ageMs = Date.now() - (created < 1e11 ? created * 1000 : created);
          return view.layout === ViewLayoutPB.Document && ageMs >= 0 && ageMs < 60_000 ? 'newDocument' : 'manager';
        }
      }
    } catch {
      /* continue to role/share checks */
    }

    let callerRole: AFRolePB | undefined;
    try {
      const membersReply = await this.deps.requestCore(
        'GetWorkspaceMembers',
        toBinary(QueryWorkspacePBSchema, create(QueryWorkspacePBSchema, { workspaceId })),
      );
      if (membersReply.status === 0) {
        const members = fromBinary(RepeatedWorkspaceMemberPBSchema, membersReply.payload).items;
        const caller = members.find((m) => m.email.toLowerCase() === emailLower);
        callerRole = caller?.role;
        if (callerRole === AFRolePB.Owner) return 'manager';
      }
    } catch {
      /* continue */
    }

    if (callerRole !== undefined && callerRole !== AFRolePB.Guest) {
      try {
        if (await this.isWorkspacePublicProject(workspaceId, projectId)) return 'manager';
      } catch {
        /* continue */
      }
    }

    if (emailLower) {
      try {
        const sharedReply = await this.deps.requestCore(
          'GetCloudSharedUsers',
          toBinary(GetSharedUsersPayloadPBSchema, create(GetSharedUsersPayloadPBSchema, { viewId: projectId })),
        );
        if (sharedReply.status === 0) {
          const shared = fromBinary(RepeatedSharedUserPBSchema, sharedReply.payload).items;
          if (
            shared.some(
              (u) => u.email.toLowerCase() === emailLower && u.accessLevel === AFAccessLevelPB.FullAccess,
            )
          ) {
            return 'manager';
          }
        }
      } catch {
        /* fail closed */
      }
    }

    return null;
  }

  private async isWorkspacePublicProject(workspaceId: string, projectId: string): Promise<boolean> {
    // The section lookup only checks space permissions. A regular page can
    // itself be a private root. ReadWorkspaceViews excludes all such roots.
    const id = toBinary(ViewIdPBSchema, create(ViewIdPBSchema, { value: projectId }));
    const section = await this.deps.requestCore('GetSharedViewSection', id);
    if (section.status !== 0 ||
        fromBinary(GetSharedViewSectionResponsePBSchema, section.payload).section !== SharedViewSectionPB.PublicSection) {
      return false;
    }
    const ancestors = await this.deps.requestCore('GetViewAncestors', id);
    if (ancestors.status !== 0) return false;
    const { items } = fromBinary(RepeatedViewPBSchema, ancestors.payload);
    const path = items[0]?.id === workspaceId ? items.slice(1) : items;
    const root = path[0];
    if (!root || path.at(-1)?.id !== projectId || root.parentViewId !== workspaceId) return false;
    for (const [index, view] of path.entries()) {
      if (index && view.parentViewId !== path[index - 1]!.id) return false;
      const extra = hyperTaskViewExtra(view);
      if (extra?.is_space === true && extra.space_permission !== 0) return false;
    }
    const roots = await this.deps.requestCore(
      'ReadWorkspaceViews',
      toBinary(GetWorkspaceViewPBSchema, create(GetWorkspaceViewPBSchema, { value: workspaceId })),
    );
    return roots.status === 0 && fromBinary(RepeatedViewPBSchema, roots.payload).items.some(view => view.id === root.id);
  }

  private async getCloudProject(
    workspaceId: string,
    projectId: string,
  ): Promise<{ channel: HyperProjectChannel; room: z.infer<typeof CloudRoomDetailSchema> } | null> {
    try {
      const existing = await this.deps.cloud!.restJson(
        workspaceId,
        `/projects/${enc(projectId)}`,
        CloudEnsureResponseSchema,
      );
      this.cacheRoom(workspaceId, projectId, existing.project.roomId);
      this.roomLastSeq.set(`${workspaceId}:${existing.project.roomId}`, existing.room.currentSeq);
      return { channel: existing.project, room: existing.room };
    } catch (error) {
      if (isNotFoundError(error)) return null;
      throw error;
    }
  }

  private async ensureCloudChannel(
    workspaceId: string,
    projectId: string,
    scope: WorkspaceScope,
    projectName?: string,
    knownAccess?: 'newDocument' | 'manager',
  ): Promise<{ channel: HyperProjectChannel; room: z.infer<typeof CloudRoomDetailSchema> }> {
    if (!knownAccess) {
      const existing = await this.getCloudProject(workspaceId, projectId);
      if (existing) return existing;
    }
    const access = knownAccess ?? await this.projectManagerAccess(workspaceId, projectId, scope.profileId, scope.userEmail);
    if (!access) {
      throw new HyperProjectCollabError(
        'forbidden',
        'You do not have permission to initialize this project channel.',
      );
    }
    const ensure = () => this.deps.cloud!.restJson(
      workspaceId,
      `/projects/${enc(projectId)}/ensure`,
      CloudEnsureResponseSchema,
      'POST',
      { projectName: (projectName?.trim() || 'Project').slice(0, 120) },
    );
    // Core registers new documents in the background. Only their creator
    // retries while that registration reaches the server's access check.
    const delays = access === 'newDocument' ? [200, 500, 1000, 2000] : [];
    let ensured: Awaited<ReturnType<typeof ensure>>;
    for (;;) {
      try {
        ensured = await ensure();
        break;
      } catch (error) {
        const delay = delays.shift();
        if (delay === undefined || !(error instanceof HyperCloudError) || error.status !== 403) throw error;
        await new Promise(resolve => setTimeout(resolve, delay));
        await this.assertSharingScope(scope, workspaceId);
      }
    }
    this.cacheRoom(workspaceId, projectId, ensured.project.roomId);
    this.roomLastSeq.set(`${workspaceId}:${ensured.project.roomId}`, ensured.room.currentSeq);
    if (ensured.project.mainBotEnabled) {
      const { mainBotId } = await this.readLocalBots();
      const alreadyContributed =
        mainBotId !== null &&
        ensured.room.bots.some((c) => c.ownerId === scope.currentUserId && c.botId === mainBotId);
      if (mainBotId && !alreadyContributed) {
        await this.assignProjectBot(workspaceId, projectId, mainBotId).catch(() => {});
        const refreshed = await this.deps.cloud!
          .restJson(workspaceId, `/rooms/${enc(ensured.project.roomId)}`, CloudRoomDetailSchema)
          .catch(() => ensured.room);
        return { channel: ensured.project, room: refreshed };
      }
    }
    return { channel: ensured.project, room: ensured.room };
  }

  private async resolveCloudRoomId(
    workspaceId: string,
    projectId: string,
    scope: WorkspaceScope,
    projectName?: string,
  ): Promise<string> {
    const cached = this.projectToRoom.get(`${workspaceId}:${projectId}`);
    if (cached) return cached;
    const { channel } = await this.ensureCloudChannel(workspaceId, projectId, scope, projectName);
    return channel.roomId;
  }

  private async assertSharingScope(scope: WorkspaceScope, workspaceId: string): Promise<void> {
    // The Rust sharing events use the active workspace, not a workspace ID from the payload.
    const identity = await hyperBotsReadIdentity(this.deps.requestCore);
    const workspace = await this.deps.requestCore('GetCurrentWorkspaceSetting', new Uint8Array());
    if (identity?.key !== scope.accountKey || this.deps.cloud?.identity()?.userId !== scope.currentUserId ||
        workspace.status !== 0 || fromBinary(WorkspaceLatestPBSchema, workspace.payload).workspaceId !== workspaceId) {
      throw new HyperProjectCollabError('forbidden', 'The active account or workspace changed. Please try again.');
    }
  }

  private async readPageAccess(projectId: string, email: string): Promise<AFAccessLevelPB | null | 'unsupported'> {
    const shared = await this.deps.requestCore(
      'GetCloudSharedUsers',
      toBinary(GetSharedUsersPayloadPBSchema, create(GetSharedUsersPayloadPBSchema, { viewId: projectId })),
    );
    if (shared.status !== 0) {
      // Core maps AppFlowy 1067 to Internal and preserves the server message.
      const error = fromBinary(HyperErrorSchema, shared.payload);
      if (/does not support guest editors/i.test(error.msg)) return 'unsupported';
      throw new HyperProjectCollabError('share_failed', 'Could not verify current project access.');
    }
    return fromBinary(RepeatedSharedUserPBSchema, shared.payload).items
      .find(user => user.email.trim().toLowerCase() === email.toLowerCase())?.accessLevel ?? null;
  }

  private async writePageAccess(projectId: string, email: string, access: AFAccessLevelPB | null): Promise<void> {
    const target = { viewId: projectId, emails: [email] };
    const reply = access === null
      ? await this.deps.requestCore(
          'RemoveUserFromSharedPage',
          toBinary(RemoveUserFromSharedPagePayloadPBSchema, create(RemoveUserFromSharedPagePayloadPBSchema, target)),
        )
      : await this.deps.requestCore(
          'SharePageWithUser',
          toBinary(SharePageWithUserPayloadPBSchema, create(SharePageWithUserPayloadPBSchema, {
            ...target, accessLevel: access, autoConfirm: false,
          })),
        );
    if (reply.status !== 0) {
      throw new HyperProjectCollabError(access === null ? 'unshare_failed' : 'share_failed', 'Could not update project page access.');
    }
  }

  private async changeProjectAccess<T>(
    scope: WorkspaceScope,
    workspaceId: string,
    projectId: string,
    change: ContactChange,
    save: (accessEmail?: string) => Promise<T>,
  ): Promise<{ value: T; share: ShareResult }> {
    const project = change.kind === 'add'
      ? await this.ensureCloudChannel(workspaceId, projectId, scope, change.projectName)
      : await this.getCloudProject(workspaceId, projectId);
    if (!project) throw new HyperProjectCollabError('not_found');
    const contacts = await this.deps.cloud!.restJson(
      workspaceId, `/projects/${enc(projectId)}/contacts`, CloudProjectContactListSchema,
    );
    const callerRole = contacts.find(c => c.userId === scope.currentUserId)?.role;
    const roomOwner = project.room.participants.find(p => p.role === 'owner')?.userId ?? project.channel.createdBy;
    const isOwner = roomOwner === scope.currentUserId || callerRole === 'owner';
    const contactId = change.kind === 'add' ? change.input.contactId : change.contactId;
    const inlineEmail = change.kind === 'add' ? change.input.contact?.email?.trim() : undefined;
    const existing = contacts.find(c => contactId ? c.contactId === contactId
      : inlineEmail && c.contact.email.toLowerCase() === inlineEmail.toLowerCase());
    if (change.kind !== 'add' && !existing) throw new HyperProjectCollabError('not_found');
    const requestedRole = change.kind === 'add' ? change.input.role : change.kind === 'update' ? change.patch.role : null;
    const isSelf = existing?.userId === scope.currentUserId;
    if (!isOwner && callerRole !== 'lead' &&
        (!isSelf || change.kind === 'add' || (requestedRole && requestedRole !== existing.role))) {
      throw new HyperProjectCollabError('forbidden');
    }
    if (requestedRole === 'owner' && existing?.role !== 'owner' && !isOwner) {
      throw new HyperProjectCollabError('forbidden');
    }
    if (change.kind === 'remove' && existing?.userId === roomOwner) {
      throw new HyperProjectCollabError('cannot_remove_owner');
    }
    if (existing?.role === 'owner' && requestedRole !== undefined && requestedRole !== 'owner' &&
        !contacts.some(c => c.role === 'owner' && c.contactId !== existing.contactId)) {
      throw new HyperProjectCollabError(change.kind === 'remove' ? 'cannot_remove_sole_owner' : 'cannot_demote_sole_owner');
    }

    let email = existing?.contact.email.trim() ?? inlineEmail ?? '';
    if (change.kind === 'add' && contactId && !existing) {
      const saved = await this.deps.cloud!.restJson(workspaceId, '/contacts', CloudContactListSchema);
      const target = saved.find(c => c.id === contactId);
      if (!target) throw new HyperProjectCollabError('not_found');
      email = target.email.trim();
    }
    if (change.kind === 'update' && change.patch.contact?.email !== undefined) {
      const next = change.patch.contact.email.trim();
      const changed = next.toLowerCase() !== email.toLowerCase();
      if (!changed && requestedRole === undefined) {
        return { value: await save(), share: { shareStatus: 'saved' } };
      }
      if (changed && existing?.userId && !isSelf) throw new HyperProjectCollabError('forbidden');
      email = next;
    }
    if (isSelf || !email || email.toLowerCase() === scope.userEmail.trim().toLowerCase()) {
      return { value: await save(), share: { shareStatus: change.kind === 'remove' ? 'synced' : 'saved' } };
    }

    const role = requestedRole ?? existing?.role ?? 'member';
    const nextAccess = change.kind === 'remove' ? null : ROLE_TO_ACCESS[role];
    let invite = false;
    let workspaceAccess = false;
    if (nextAccess !== null) {
      const members = await this.deps.requestCore(
        'GetWorkspaceMembers',
        toBinary(QueryWorkspacePBSchema, create(QueryWorkspacePBSchema, { workspaceId })),
      );
      if (members.status !== 0) throw new HyperProjectCollabError('share_failed', 'Could not read workspace members.');
      const list = fromBinary(RepeatedWorkspaceMemberPBSchema, members.payload).items;
      const recipient = list.find(m => m.email.toLowerCase() === email.toLowerCase());
      workspaceAccess = recipient?.role === AFRolePB.Owner || recipient?.role === AFRolePB.Member;
      if (!recipient) {
        const caller = list.find(m => m.email.toLowerCase() === scope.userEmail.toLowerCase());
        invite = change.kind === 'add' && !!change.input.sendWorkspaceInvite && caller?.role === AFRolePB.Owner;
        // Saving a contact does not grant a future workspace member access.
        // An explicit invitation or a later verified share can enable sync.
        if (!invite) return { value: await save(), share: { shareStatus: 'needs_workspace_invite' } };
      }
    }

    await this.assertSharingScope(scope, workspaceId);
    const previous = await this.readPageAccess(projectId, email);
    if (previous === 'unsupported' && nextAccess !== null) {
      // Workspace-public projects already sync to members through Core. Never
      // infer private-page access from workspace membership or an arbitrary error.
      if (!(workspaceAccess || invite) || !await this.isWorkspacePublicProject(workspaceId, projectId)) {
        throw new HyperProjectCollabError('share_failed', 'This server requires a workspace member and a project in a public space.');
      }
      await this.assertSharingScope(scope, workspaceId);
    }
    const accessChanged = previous !== 'unsupported' && previous !== nextAccess;
    if (accessChanged) {
      await this.assertSharingScope(scope, workspaceId);
      await this.writePageAccess(projectId, email, nextAccess);
    }
    let value: T;
    try {
      if (this.deps.cloud?.identity()?.userId !== scope.currentUserId) throw new HyperProjectCollabError('forbidden');
      value = await save(nextAccess === null ? undefined : email);
    } catch (error) {
      if (accessChanged) {
        try {
          await this.assertSharingScope(scope, workspaceId);
          // Do not overwrite a concurrent change by another project manager.
          const current = await this.readPageAccess(projectId, email);
          if (current !== previous && current !== nextAccess) throw new HyperProjectCollabError('share_conflict');
          await this.assertSharingScope(scope, workspaceId);
          await this.writePageAccess(projectId, email, previous);
        } catch {
          throw new HyperProjectCollabError('share_rollback_failed', 'The contact change failed and page access could not be restored. Check project sharing.');
        }
      }
      throw error;
    }

    // An emailed workspace invitation cannot be rolled back. Send only after both writes succeeded.
    if (invite) {
      await this.assertSharingScope(scope, workspaceId);
      const sent = await this.deps.requestCore(
        'InviteWorkspaceMember',
        toBinary(WorkspaceMemberInvitationPBSchema, create(WorkspaceMemberInvitationPBSchema, {
          workspaceId, inviteeEmail: email, role: AFRolePB.Member,
        })),
      );
      if (sent.status !== 0) {
        return { value, share: { shareStatus: 'error', shareNote: 'Contact saved, but the workspace invitation failed.' } };
      }
      return { value, share: { shareStatus: 'invited' } };
    }
    return { value, share: { shareStatus: nextAccess === null || previous === 'unsupported' ? 'synced' : 'shared' } };
  }

  async listContacts(workspaceId: string, query?: string): Promise<HyperContact[]> {
    const scope = await this.resolveScope(workspaceId);
    if (scope.mode === 'cloud') {
      const trimmed = query?.trim() ?? '';
      const qs = trimmed ? `?query=${enc(trimmed)}` : '';
      const contacts = await this.deps.cloud!.restJson(workspaceId, `/contacts${qs}`, CloudContactListSchema);
      return trimmed ? contacts.filter((contact) => contactMatchesQuery(contact, trimmed.toLocaleLowerCase())) : contacts;
    }
    return this.getStore(scope.accountKey).listContacts(workspaceId, query);
  }

  async createContact(workspaceId: string, input: HyperContactInput): Promise<HyperContact> {
    const scope = await this.resolveScope(workspaceId);
    const clean = sanitizeContactInput(input);
    if (scope.mode === 'cloud') {
      return this.deps.cloud!.restJson(workspaceId, '/contacts', HyperContact, 'POST', clean);
    }
    const contact = await this.getStore(scope.accountKey).createContact(workspaceId, scope.currentUserId, clean);
    this.emit({ type: 'contacts_changed', workspaceId });
    return contact;
  }

  async updateContact(workspaceId: string, contactId: string, patch: HyperContactPatch): Promise<HyperContact> {
    const scope = await this.resolveScope(workspaceId);
    const clean = sanitizeContactInput(patch);
    if (scope.mode === 'cloud') {
      return this.deps.cloud!.restJson(workspaceId, `/contacts/${enc(contactId)}`, HyperContact, 'PATCH', clean);
    }
    const updated = await this.getStore(scope.accountKey).updateContact(workspaceId, contactId, clean);
    if (!updated) throw new HyperProjectCollabError('not_found', 'Contact not found.');
    this.emit({ type: 'contacts_changed', workspaceId });
    return updated;
  }

  async deleteContact(workspaceId: string, contactId: string): Promise<void> {
    const scope = await this.resolveScope(workspaceId);
    if (scope.mode === 'cloud') {
      await this.deps.cloud!.restJson(workspaceId, `/contacts/${enc(contactId)}`, null, 'DELETE');
      return;
    }
    const store = this.getStore(scope.accountKey);
    const result = await store.deleteContact(workspaceId, contactId);
    if (!result.deleted) {
      throw new HyperProjectCollabError(
        'contact_linked_to_projects',
        'Remove this contact from all projects before deleting it.',
      );
    }
    this.emit({ type: 'contacts_changed', workspaceId });
  }

  async searchDirectory(workspaceId: string, query: string): Promise<HyperDirectoryEntry[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const scope = await this.resolveScope(workspaceId);
    const q = trimmed.toLocaleLowerCase();

    const [outlookPeople, members, savedContacts] = await Promise.all([
      trimmed.length >= 2 && this.deps.outlook
        ? this.deps.outlook.request('people.search', { query: trimmed, limit: 20 }).catch(() => [])
        : Promise.resolve([]),
      this.readMembersForSearch(workspaceId, scope).catch(() => []),
      this.listContacts(workspaceId, trimmed).catch(() => []),
    ]);

    const merged = new Map<string, HyperDirectoryEntry>();
    const entryKey = (email: string, name: string) =>
      (email.trim().toLowerCase() || `name:${name.trim().toLocaleLowerCase()}`);

    const mergeEntry = (incoming: HyperDirectoryEntry) => {
      const key = entryKey(incoming.email, incoming.name);
      const existing = merged.get(key);
      if (!existing) {
        merged.set(key, incoming);
        return;
      }
      const preferIncomingMeta =
        (incoming.source === 'ad' || incoming.source === 'outlook') &&
        existing.source !== 'ad' &&
        existing.source !== 'outlook';
      const pick = (a?: string, b?: string) => (preferIncomingMeta ? b || a : a || b);
      merged.set(key, {
        name: pick(existing.name, incoming.name) || existing.email || incoming.email,
        email: existing.email || incoming.email,
        ...(pick(existing.personalEmail, incoming.personalEmail)
          ? { personalEmail: pick(existing.personalEmail, incoming.personalEmail) }
          : {}),
        ...(pick(existing.workPhone, incoming.workPhone) ? { workPhone: pick(existing.workPhone, incoming.workPhone) } : {}),
        ...(pick(existing.personalPhone, incoming.personalPhone)
          ? { personalPhone: pick(existing.personalPhone, incoming.personalPhone) }
          : {}),
        ...(pick(existing.company, incoming.company) ? { company: pick(existing.company, incoming.company) } : {}),
        ...(pick(existing.jobTitle, incoming.jobTitle) ? { jobTitle: pick(existing.jobTitle, incoming.jobTitle) } : {}),
        ...(pick(existing.department, incoming.department)
          ? { department: pick(existing.department, incoming.department) }
          : {}),
        ...(pick(existing.office, incoming.office) ? { office: pick(existing.office, incoming.office) } : {}),
        ...(pick(existing.birthday, incoming.birthday) ? { birthday: pick(existing.birthday, incoming.birthday) } : {}),
        ...(pick(existing.website, incoming.website) ? { website: pick(existing.website, incoming.website) } : {}),
        ...(pick(existing.photo, incoming.photo) ? { photo: pick(existing.photo, incoming.photo) } : {}),
        source: preferIncomingMeta ? incoming.source : existing.source,
        userId: existing.userId ?? incoming.userId ?? null,
        workspaceMember: existing.workspaceMember || incoming.workspaceMember,
        existingContactId: existing.existingContactId ?? incoming.existingContactId ?? null,
      });
    };

    for (const person of outlookPeople) {
      const photo = sanitizeHyperAvatar(person.photo);
      const website = person.website && isSafeHyperContactLinkUrl(person.website) ? person.website.trim() : undefined;
      mergeEntry({
        name: person.name || person.email,
        email: person.email,
        ...(person.phone ? { workPhone: person.phone } : {}),
        ...(person.company ? { company: person.company } : {}),
        ...(person.title ? { jobTitle: person.title } : {}),
        ...(person.department ? { department: person.department } : {}),
        ...(person.office ? { office: person.office } : {}),
        ...(website ? { website } : {}),
        ...(photo ? { photo } : {}),
        source: person.source,
        userId: null,
        workspaceMember: false,
        existingContactId: null,
      });
    }

    for (const member of members) {
      if (!member.name.toLocaleLowerCase().includes(q) && !member.email.toLocaleLowerCase().includes(q)) continue;
      mergeEntry({
        name: member.name || member.email,
        email: member.email,
        source: 'workspace',
        userId: member.userId || null,
        workspaceMember: true,
        existingContactId: null,
      });
    }

    for (const contact of savedContacts) {
      if (!contactMatchesQuery(contact, q)) continue;
      const photo = sanitizeHyperAvatar(contact.avatarUrl);
      const website = contact.links.find((link) => isSafeHyperContactLinkUrl(link.url))?.url;
      mergeEntry({
        name: contact.displayName || contact.email,
        email: contact.email,
        ...(contact.personalEmail ? { personalEmail: contact.personalEmail } : {}),
        ...(contact.workPhone ? { workPhone: contact.workPhone } : {}),
        ...(contact.personalPhone ? { personalPhone: contact.personalPhone } : {}),
        ...(contact.company ? { company: contact.company } : {}),
        ...(contact.jobTitle ? { jobTitle: contact.jobTitle } : {}),
        ...(contact.department ? { department: contact.department } : {}),
        ...(contact.office ? { office: contact.office } : {}),
        ...(contact.birthday ? { birthday: contact.birthday } : {}),
        ...(website ? { website } : {}),
        ...(photo ? { photo } : {}),
        source: contact.source,
        userId: contact.userId,
        workspaceMember: Boolean(contact.userId),
        existingContactId: contact.id,
      });
    }

    return [...merged.values()].slice(0, 40);
  }

  private async readMembersForSearch(
    workspaceId: string,
    scope: WorkspaceScope,
  ): Promise<Array<{ userId: string; name: string; email: string }>> {
    if (scope.mode === 'cloud') {
      return this.deps.cloud!.restJson(workspaceId, '/members', CloudMemberListSchema);
    }
    if (!scope.isServerWorkspace) return [];
    const reply = await this.deps.requestCore(
      'GetWorkspaceMembers',
      toBinary(QueryWorkspacePBSchema, create(QueryWorkspacePBSchema, { workspaceId })),
    );
    if (reply.status !== 0) return [];
    const members = fromBinary(RepeatedWorkspaceMemberPBSchema, reply.payload).items;
    return members.map((m) => ({ userId: '', name: m.name, email: m.email }));
  }

  private async isWorkspaceOwner(scope: WorkspaceScope, workspaceId: string): Promise<boolean> {
    const email = scope.userEmail.trim().toLowerCase();
    if (!email) return false;
    try {
      const reply = await this.deps.requestCore(
        'GetWorkspaceMembers',
        toBinary(QueryWorkspacePBSchema, create(QueryWorkspacePBSchema, { workspaceId })),
      );
      if (reply.status !== 0) return false;
      const members = fromBinary(RepeatedWorkspaceMemberPBSchema, reply.payload).items;
      if (members.find(m => m.email.trim().toLowerCase() === email)?.role !== AFRolePB.Owner) return false;
      await this.assertSharingScope(scope, workspaceId);
      return true;
    } catch {
      return false;
    }
  }

  async getProjectState(workspaceId: string, projectId: string, projectName?: string): Promise<HyperProjectState> {
    const scope = await this.resolveScope(workspaceId);
    const { bots: localBotConfigs, mainBotId } = await this.readLocalBots();
    const localBots = localBotConfigs.map((bot) => ({
      id: bot.id,
      name: bot.name,
      isMainBot: bot.id === mainBotId,
    }));

    if (scope.mode === 'cloud') {
      let existing = await this.getCloudProject(workspaceId, projectId);
      if (!existing) {
        const canManage = await this.projectManagerAccess(
          workspaceId,
          projectId,
          scope.profileId,
          scope.userEmail,
        );
        if (!canManage) {
          const now = new Date().toISOString();
          return {
            mode: 'cloud',
            currentUserId: scope.currentUserId,
            channel: {
              workspaceId,
              projectId,
              roomId: '',
              projectName: projectName?.trim() || 'Project',
              mainBotEnabled: false,
              kanbanSyncEnabled: false,
              createdBy: '',
              createdAt: now,
              updatedAt: now,
            },
            contacts: [],
            roomBots: [],
            mainBotId,
            messages: [],
            hasMore: false,
            runs: [],
            members: [],
            localBots,
          };
        }
        existing = await this.ensureCloudChannel(workspaceId, projectId, scope, projectName, canManage);
      }
      const { channel, room } = existing;
      const roomId = channel.roomId;
      const readContacts = () => this.deps.cloud!.restJson(
        workspaceId, `/projects/${enc(projectId)}/contacts`, CloudProjectContactListSchema,
      );
      const [initialContacts, runs, members] = await Promise.all([
        readContacts(),
        this.deps.cloud!.restJson(workspaceId, `/rooms/${enc(roomId)}/runs`, CloudRunListSchema),
        this.deps.cloud!.restJson(workspaceId, '/members', CloudMemberListSchema),
      ]);
      let contacts = initialContacts;
      const canManage = () => room.participants.some(p => p.userId === scope.currentUserId && p.role === 'owner') ||
        contacts.some(c => c.userId === scope.currentUserId && (c.role === 'owner' || c.role === 'lead'));
      const participants = new Set(room.participants.map(p => p.userId));
      if (canManage() && contacts.some(c => c.userId ? !participants.has(c.userId) : Boolean(c.contact.email))) {
        await this.deps.cloud!.restJson(
          workspaceId, `/projects/${enc(projectId)}/reconcile`, CloudEnsureResponseSchema, 'POST',
        );
        contacts = await readContacts();
      }
      this.roomLastSeq.set(`${workspaceId}:${roomId}`, room.currentSeq);
      const history = await this.deps.cloud!.restJson(
        workspaceId,
        `/rooms/${enc(roomId)}/messages?beforeSeq=${room.currentSeq + 1}&limit=50`,
        CloudHistorySchema,
      );
      const roomBots = room.bots.map((c) => toProjectBotInfo(c, scope.currentUserId, mainBotId));
      return {
        mode: 'cloud',
        currentUserId: scope.currentUserId,
        canInviteToWorkspace: canManage() && await this.isWorkspaceOwner(scope, workspaceId),
        channel,
        contacts,
        roomBots,
        mainBotId,
        messages: history.messages,
        hasMore: history.hasMore,
        runs,
        members,
        localBots,
      };
    }

    const store = this.getStore(scope.accountKey);
    const channel = await store.ensureChannel(workspaceId, projectId, scope.currentUserId, projectName);
    const [contacts, history, runs] = await Promise.all([
      store.listProjectContacts(workspaceId, projectId),
      store.getMessages(workspaceId, channel.roomId, { limit: 50 }),
      store.listRuns(workspaceId, channel.roomId),
    ]);
    const { roomBots, mainBotId: localMainBotId } = buildLocalProjectBots(localBotConfigs, channel);
    return {
      mode: 'local',
      currentUserId: scope.currentUserId,
      channel,
      contacts,
      roomBots,
      mainBotId: localMainBotId,
      messages: history.messages,
      hasMore: history.hasMore,
      runs,
      members: [],
      localBots,
    };
  }

  async updateProjectSettings(
    workspaceId: string,
    projectId: string,
    patch: HyperProjectChannelPatch,
  ): Promise<HyperProjectChannel> {
    const scope = await this.resolveScope(workspaceId);
    if (scope.mode === 'cloud') {
      const channel = await this.deps.cloud!.restJson(
        workspaceId,
        `/projects/${enc(projectId)}`,
        HyperProjectChannel,
        'PATCH',
        patch,
      );
      this.cacheRoom(workspaceId, projectId, channel.roomId);
      if (patch.mainBotEnabled !== undefined) {
        const { mainBotId } = await this.readLocalBots();
        if (mainBotId) {
          const room = await this.deps.cloud!.restJson(
            workspaceId,
            `/rooms/${enc(channel.roomId)}`,
            CloudRoomDetailSchema,
          );
          const existing = room.bots.find(
            (c) => c.ownerId === scope.currentUserId && c.botId === mainBotId,
          );
          if (patch.mainBotEnabled && !existing) {
            await this.assignProjectBot(workspaceId, projectId, mainBotId);
          } else if (!patch.mainBotEnabled && existing) {
            await this.revokeProjectBot(workspaceId, projectId, existing.id);
          }
        }
      }
      return channel;
    }
    const channel = await this.getStore(scope.accountKey).updateChannel(
      workspaceId,
      projectId,
      scope.currentUserId,
      patch,
    );
    this.emit({ type: 'project_channel_changed', workspaceId, projectId, roomId: channel.roomId });
    return channel;
  }

  async addProjectContact(
    workspaceId: string,
    projectId: string,
    input: HyperProjectContactInput,
    projectName?: string,
  ): Promise<{ member: HyperProjectContact; shareStatus: HyperProjectShareStatus; shareNote?: string }> {
    const scope = await this.resolveScope(workspaceId);
    const { sendWorkspaceInvite = false, ...rest } = input;
    const sanitizedInput = {
      ...rest,
      ...(rest.contact ? { contact: sanitizeContactInput(rest.contact) } : {}),
    };

    if (scope.mode === 'cloud') {
      const payload = {
        ...sanitizedInput,
        ...(sanitizedInput.contactId !== undefined ? { contact: undefined } : {}),
      };
      if (payload.contact === undefined) delete payload.contact;
      validateContactRequest(HyperCloudRest.addProjectContact, payload);
      const { value: added, share } = await this.changeProjectAccess(
        scope, workspaceId, projectId, { kind: 'add', input: { ...payload, sendWorkspaceInvite }, projectName },
        (accessEmail) => this.deps.cloud!.restJson(
          workspaceId, `/projects/${enc(projectId)}/contacts`, CloudProjectContactAddedSchema, 'POST',
          accessEmail ? { ...payload, accessEmail } : payload,
        ),
      );
      this.cacheRoom(workspaceId, projectId, added.roomId);
      return savedCloudContact(added.contact, share);
    }

    const store = this.getStore(scope.accountKey);
    const member = await store.addProjectContact(
      workspaceId,
      projectId,
      scope.currentUserId,
      sanitizedInput,
      projectName,
    );
    const roomId = `local-${projectId}`;
    this.emit({ type: 'project_contacts_changed', workspaceId, projectId, roomId });
    this.emit({ type: 'contacts_changed', workspaceId });
    return { member, shareStatus: 'local' };
  }

  async updateProjectContact(
    workspaceId: string,
    projectId: string,
    contactId: string,
    patch: HyperProjectContactPatch,
  ): Promise<{ member: HyperProjectContact; shareStatus: HyperProjectShareStatus; shareNote?: string }> {
    const scope = await this.resolveScope(workspaceId);
    const sanitizedPatch = {
      ...patch,
      ...(patch.contact ? { contact: sanitizeContactInput(patch.contact) } : {}),
    };

    if (scope.mode === 'cloud') {
      validateContactRequest(HyperCloudRest.updateProjectContact, sanitizedPatch);
      const save = (accessEmail?: string) => this.deps.cloud!.restJson(
        workspaceId, `/projects/${enc(projectId)}/contacts/${enc(contactId)}`, HyperProjectContact, 'PATCH',
        accessEmail ? { ...sanitizedPatch, accessEmail } : sanitizedPatch,
      );
      if (sanitizedPatch.role === undefined && sanitizedPatch.contact?.email === undefined) {
        return { member: await save(), shareStatus: 'synced' };
      }
      const { value: member, share } = await this.changeProjectAccess(
        scope, workspaceId, projectId, { kind: 'update', contactId, patch: sanitizedPatch }, save,
      );
      return savedCloudContact(member, share);
    }

    const updated = await this.getStore(scope.accountKey).updateProjectContact(
      workspaceId,
      projectId,
      contactId,
      sanitizedPatch,
    );
    if (!updated) throw new HyperProjectCollabError('not_found', 'Project contact not found.');
    const roomId = `local-${projectId}`;
    this.emit({ type: 'project_contacts_changed', workspaceId, projectId, roomId });
    if (sanitizedPatch.contact) this.emit({ type: 'contacts_changed', workspaceId });
    return { member: updated, shareStatus: 'local' };
  }

  async removeProjectContact(
    workspaceId: string,
    projectId: string,
    contactId: string,
  ): Promise<{ shareStatus: HyperProjectShareStatus; shareNote?: string }> {
    const scope = await this.resolveScope(workspaceId);
    if (scope.mode === 'cloud') {
      const { share } = await this.changeProjectAccess(
        scope, workspaceId, projectId, { kind: 'remove', contactId },
        () => this.deps.cloud!.restJson(
          workspaceId, `/projects/${enc(projectId)}/contacts/${enc(contactId)}`, null, 'DELETE',
        ),
      );
      return share;
    }

    const removed = await this.getStore(scope.accountKey).removeProjectContact(workspaceId, projectId, contactId);
    if (!removed) throw new HyperProjectCollabError('not_found', 'Project contact not found.');
    const roomId = `local-${projectId}`;
    this.emit({ type: 'project_contacts_changed', workspaceId, projectId, roomId });
    return { shareStatus: 'local' };
  }

  async assignProjectBot(
    workspaceId: string,
    projectId: string,
    botId: string,
    displayName?: string,
    capabilities?: string[],
  ): Promise<HyperProjectBotInfo[]> {
    const scope = await this.resolveScope(workspaceId);
    const { bots: localBots, mainBotId } = await this.readLocalBots();
    const bot = localBots.find((b) => b.id === botId);
    if (!bot) throw new HyperProjectCollabError('not_found', 'Selected bot was not found.');

    if (scope.mode === 'cloud') {
      const roomId = await this.resolveCloudRoomId(workspaceId, projectId, scope);
      const requested = capabilities ?? bot.tools;
      const safeCapabilities = requested.filter(
        (tool) =>
          bot.tools.includes(tool) &&
          !hyperBotIsFileTool(tool) &&
          !hyperBotIsCoreTool(tool) &&
          !hyperBotIsVaultTool(tool) &&
          !hyperBotIsExcelLiveTool(tool) &&
          tool !== HYPER_BOTS_CORE_LOADER,
      );
      await this.deps.cloud!.restJson(
        workspaceId,
        `/rooms/${enc(roomId)}/bots`,
        CloudContributionSchema,
        'POST',
        {
          botId: bot.id,
          displayName: displayName?.trim() || bot.name,
          capabilities: safeCapabilities,
          isMainBot: bot.id === mainBotId,
        },
      );
      const room = await this.deps.cloud!.restJson(workspaceId, `/rooms/${enc(roomId)}`, CloudRoomDetailSchema);
      const roomBots = room.bots.map((c) => toProjectBotInfo(c, scope.currentUserId, mainBotId));
      this.emit({ type: 'presence', workspaceId, roomId, bots: roomBots });
      return roomBots;
    }

    const store = this.getStore(scope.accountKey);
    const channel = await store.ensureChannel(workspaceId, projectId, scope.currentUserId);
    const updatedChannel = bot.id === mainBotId
      ? await this.updateProjectSettings(workspaceId, projectId, { mainBotEnabled: true })
      : await store.setAssignedLocalBots(workspaceId, projectId, [...(channel.assignedLocalBotIds ?? []), bot.id]);
    const { roomBots } = buildLocalProjectBots(localBots, updatedChannel);
    this.emit({ type: 'presence', workspaceId, roomId: updatedChannel.roomId, bots: roomBots });
    return roomBots;
  }

  async revokeProjectBot(
    workspaceId: string,
    projectId: string,
    botIdOrContributionId: string,
  ): Promise<HyperProjectBotInfo[]> {
    const scope = await this.resolveScope(workspaceId);
    const { bots: localBots, mainBotId } = await this.readLocalBots();

    if (scope.mode === 'cloud') {
      const roomId = await this.resolveCloudRoomId(workspaceId, projectId, scope);
      const before = await this.deps.cloud!.restJson(workspaceId, `/rooms/${enc(roomId)}`, CloudRoomDetailSchema);
      const match =
        before.bots.find((c) => c.id === botIdOrContributionId) ??
        before.bots.find((c) => c.ownerId === scope.currentUserId && c.botId === botIdOrContributionId);
      if (!match) throw new HyperProjectCollabError('not_found', 'Assigned bot not found in this project chat.');
      await this.deps.cloud!.restJson(workspaceId, `/rooms/${enc(roomId)}/bots/${enc(match.id)}`, null, 'DELETE');
      const room = await this.deps.cloud!.restJson(workspaceId, `/rooms/${enc(roomId)}`, CloudRoomDetailSchema);
      const roomBots = room.bots.map((c) => toProjectBotInfo(c, scope.currentUserId, mainBotId));
      this.emit({ type: 'presence', workspaceId, roomId, bots: roomBots });
      return roomBots;
    }

    const store = this.getStore(scope.accountKey);
    const channel = await store.ensureChannel(workspaceId, projectId, scope.currentUserId);
    const remaining = (channel.assignedLocalBotIds ?? []).filter((id) => id !== botIdOrContributionId);
    const updatedChannel = botIdOrContributionId === mainBotId
      ? await this.updateProjectSettings(workspaceId, projectId, { mainBotEnabled: false })
      : await store.setAssignedLocalBots(workspaceId, projectId, remaining);
    const { roomBots } = buildLocalProjectBots(localBots, updatedChannel);
    this.emit({ type: 'presence', workspaceId, roomId: updatedChannel.roomId, bots: roomBots });
    return roomBots;
  }

  async loadEarlierMessages(
    workspaceId: string,
    projectId: string,
    beforeSeq: number,
  ): Promise<{ messages: HyperProjectMessage[]; hasMore: boolean }> {
    const scope = await this.resolveScope(workspaceId);
    if (scope.mode === 'cloud') {
      const roomId = await this.resolveCloudRoomId(workspaceId, projectId, scope);
      return this.deps.cloud!.restJson(
        workspaceId,
        `/rooms/${enc(roomId)}/messages?beforeSeq=${beforeSeq}&limit=50`,
        CloudHistorySchema,
      );
    }
    const store = this.getStore(scope.accountKey);
    const channel = await store.ensureChannel(workspaceId, projectId, scope.currentUserId);
    return store.getMessages(workspaceId, channel.roomId, { beforeSeq, limit: 50 });
  }

  async sendMessage(
    workspaceId: string,
    projectId: string,
    input: HyperProjectSendMessageInput,
  ): Promise<{ message: HyperProjectMessage; run: HyperProjectRun | null }> {
    const scope = await this.resolveScope(workspaceId);
    if (scope.mode === 'cloud') {
      const roomId = await this.resolveCloudRoomId(workspaceId, projectId, scope);
      let mentionContributionId = input.mentionContributionId;
      if (!mentionContributionId && input.mentionBotId) {
        const room = await this.deps.cloud!.restJson(workspaceId, `/rooms/${enc(roomId)}`, CloudRoomDetailSchema);
        const match =
          room.bots.find((c) => c.ownerId === scope.currentUserId && c.botId === input.mentionBotId) ??
          room.bots.find((c) => c.botId === input.mentionBotId);
        mentionContributionId = match?.id;
      }
      const posted = await this.deps.cloud!.restJson(
        workspaceId,
        `/rooms/${enc(roomId)}/messages`,
        CloudPostedMessageSchema,
        'POST',
        {
          clientRequestId: input.clientRequestId,
          text: input.text,
          ...(mentionContributionId ? { mentionContributionId } : {}),
          ...(input.replyToSeq !== undefined && input.replyToSeq !== null ? { replyToSeq: input.replyToSeq } : {}),
        },
      );
      this.roomLastSeq.set(
        `${workspaceId}:${roomId}`,
        Math.max(this.roomLastSeq.get(`${workspaceId}:${roomId}`) ?? 0, posted.message.seq),
      );
      this.emit({ type: 'message', workspaceId, projectId, roomId, message: posted.message });
      if (posted.run) this.emit({ type: 'run_status', run: posted.run });
      return posted;
    }

    const store = this.getStore(scope.accountKey);
    const channel = await store.ensureChannel(workspaceId, projectId, scope.currentUserId);
    const { message, created } = await store.appendMessage(workspaceId, channel.roomId, {
      text: input.text,
      author: { kind: 'user', userId: scope.currentUserId },
      runId: null,
      clientRequestId: input.clientRequestId,
      replyToSeq: input.replyToSeq ?? null,
      messageKind: 'chat',
      metadata: null,
    });
    if (created) {
      this.emit({ type: 'message', workspaceId, projectId, roomId: channel.roomId, message });
    }

    let run: HyperProjectRun | null = null;
    if (created && input.mentionBotId && this.deps.botsHub) {
      run = await this.dispatchLocalBot(
        scope.accountKey,
        workspaceId,
        projectId,
        channel,
        scope.currentUserId,
        message,
        input,
      );
    }
    return { message, run };
  }

  private async dispatchLocalBot(
    accountKey: string,
    workspaceId: string,
    projectId: string,
    channel: HyperProjectChannel,
    ownerId: string,
    message: HyperProjectMessage,
    input: HyperProjectSendMessageInput,
  ): Promise<HyperProjectRun | null> {
    const store = this.getStore(accountKey);
    try {
      const { runtime } = await this.deps.botsHub!.current();
      this.attachRuntime(runtime);
      const settings = runtime.settings();
      const targetBot = settings.bots.find((b) => b.id === input.mentionBotId);
      if (!targetBot || !buildLocalProjectBots(settings.bots, channel).roomBots.some(b => b.botId === targetBot.id)) return null;

      let botRoomId = await store.getLocalBotRoom(workspaceId, projectId);
      let room = botRoomId ? settings.rooms.find((r) => r.id === botRoomId) : undefined;
      if (!room || !room.botIds.includes(targetBot.id)) {
        const directFallback = settings.rooms.find((r) => r.kind === 'direct' && r.botIds[0] === targetBot.id);
        if (room && room.botIds.length < 8 && !room.botIds.includes(targetBot.id)) {
          try {
            const nextSettings = {
              ...settings,
              rooms: settings.rooms.map((r) =>
                r.id === room!.id ? { ...r, botIds: [...r.botIds, targetBot.id] } : r,
              ),
            };
            const saved = runtime.saveSettings(nextSettings);
            room = saved.rooms.find((r) => r.id === room!.id);
            botRoomId = room?.id ?? null;
          } catch {
            room = directFallback;
            botRoomId = directFallback?.id ?? null;
          }
        } else if (settings.rooms.length < 24) {
          const slug = projectId.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 26) || 'chat';
          const candidateId = `proj-${slug}`;
          const safeId = LOCAL_ROOM_ID_RE.test(candidateId) && !settings.rooms.some((r) => r.id === candidateId)
            ? candidateId
            : `proj-${randomUUID().slice(0, 8)}`;
          try {
            const nextRoom = {
              id: safeId,
              name: (channel.projectName || 'Project').slice(0, 40),
              kind: 'group' as const,
              botIds: [targetBot.id],
            };
            const saved = runtime.saveSettings({ ...settings, rooms: [...settings.rooms, nextRoom] });
            room = saved.rooms.find((r) => r.id === safeId);
            botRoomId = room?.id ?? null;
            if (botRoomId) await store.setLocalBotRoom(workspaceId, projectId, botRoomId);
          } catch {
            room = directFallback;
            botRoomId = directFallback?.id ?? null;
          }
        } else {
          room = directFallback ?? settings.rooms.find((r) => r.id === `dm-${targetBot.id}`);
          botRoomId = room?.id ?? `dm-${targetBot.id}`;
        }
      }
      if (!botRoomId) {
        const directFallback = settings.rooms.find((r) => r.id === `dm-${targetBot.id}`);
        botRoomId = directFallback?.id ?? `dm-${targetBot.id}`;
      }

      const threadRootSeq = message.replyToSeq ?? null;
      const baseDispatch: LocalBotDispatch = {
        accountKey,
        workspaceId,
        projectId,
        roomId: channel.roomId,
        botRoomId,
        botId: targetBot.id,
        displayName: targetBot.name,
        ownerId,
        triggerSeq: message.seq,
        threadRootSeq,
      };

      const alreadyMentioned =
        input.text.toLocaleLowerCase().includes(`@${targetBot.id.toLocaleLowerCase()}`) ||
        input.text.toLocaleLowerCase().includes(`@${targetBot.name.toLocaleLowerCase()}`);
      const promptText = alreadyMentioned ? input.text : `@${targetBot.id} ${input.text}`;
      // The project idempotency key is room-scoped. Fallback DMs can be shared across projects.
      const clientMessageId = randomUUID();

      this.pendingLocalPosts.set(clientMessageId, baseDispatch);
      let posted: Awaited<ReturnType<HyperBotsRuntime['post']>>;
      try {
        posted = await runtime.post({ roomId: botRoomId, clientMessageId, text: promptText });
      } finally {
        this.pendingLocalPosts.delete(clientMessageId);
      }
      for (const r of posted.runs) {
        this.recordLocalBotDispatch(r.id, { ...baseDispatch, botId: r.botId });
      }
      const runtimeRun = posted.runs.find((r) => r.botId === targetBot.id) ?? posted.runs[0];
      if (!runtimeRun) return null;

      const mappedRun: HyperProjectRun = {
        id: runtimeRun.id,
        workspaceId,
        roomId: channel.roomId,
        botRoomId,
        ownerId,
        requestedBy: ownerId,
        botId: runtimeRun.botId,
        displayName: targetBot.name,
        triggerSeq: message.seq,
        status: mapBotRunStatus(runtimeRun.status),
        progress: runtimeRun.status === 'done' ? 100 : null,
        createdAt: runtimeRun.createdAt,
        updatedAt: runtimeRun.updatedAt,
      };
      await store.upsertRun(workspaceId, channel.roomId, mappedRun);
      this.emit({ type: 'run_status', run: mappedRun });
      return mappedRun;
    } catch {
      const now = new Date().toISOString();
      const failedRun: HyperProjectRun = {
        id: randomUUID(),
        workspaceId,
        roomId: channel.roomId,
        ownerId,
        requestedBy: ownerId,
        botId: input.mentionBotId!,
        displayName: input.mentionBotId!,
        triggerSeq: message.seq,
        status: 'failed',
        progress: null,
        createdAt: now,
        updatedAt: now,
      };
      await store.upsertRun(workspaceId, channel.roomId, failedRun);
      this.emit({ type: 'run_status', run: failedRun });
      return failedRun;
    }
  }

  async toggleReaction(
    workspaceId: string,
    projectId: string,
    seq: number,
    emoji: string,
  ): Promise<{ seq: number; reactions: z.infer<typeof HyperMessageReaction>[] }> {
    const scope = await this.resolveScope(workspaceId);
    if (scope.mode === 'cloud') {
      const roomId = await this.resolveCloudRoomId(workspaceId, projectId, scope);
      const reactions = await this.deps.cloud!.restJson(
        workspaceId,
        `/rooms/${enc(roomId)}/messages/${seq}/reactions`,
        CloudReactionListSchema,
        'POST',
        { emoji: emoji.trim().slice(0, 16) },
      );
      this.emit({
        type: 'message_reaction_changed',
        workspaceId,
        roomId,
        seq,
        reactions,
      });
      return { seq, reactions };
    }

    const store = this.getStore(scope.accountKey);
    const channel = await store.ensureChannel(workspaceId, projectId, scope.currentUserId);
    const reactions = await store.toggleReaction(workspaceId, channel.roomId, seq, scope.currentUserId, emoji);
    if (!reactions) throw new HyperProjectCollabError('not_found', 'Message not found.');
    this.emit({
      type: 'message_reaction_changed',
      workspaceId,
      roomId: channel.roomId,
      seq,
      reactions,
    });
    return { seq, reactions };
  }

  async sendTyping(workspaceId: string, projectId: string, typing: boolean): Promise<void> {
    const scope = await this.resolveScope(workspaceId);
    if (scope.mode !== 'cloud' || !this.deps.cloud) return;
    const roomId = this.projectToRoom.get(`${workspaceId}:${projectId}`);
    if (!roomId) return;
    this.deps.cloud.sendTyping(workspaceId, roomId, typing);
  }

  async broadcastKanbanUpdate(
    workspaceId: string,
    projectId: string,
    input: HyperKanbanSyncInput,
    projectName?: string,
  ): Promise<{ ok: true; message?: HyperProjectMessage | null }> {
    const scope = await this.resolveScope(workspaceId);
    if (scope.mode === 'cloud') {
      const cloudPayload = {
        ...input,
        taskTitle: input.taskTitle.trim().slice(0, 240),
        ...(input.status !== undefined ? { status: input.status.trim().slice(0, 80) } : {}),
        assignees: input.assignees
          .filter((a) => a.name.trim() || a.email.trim())
          .slice(0, 32)
          .map((a) => ({ name: (a.name.trim() || a.email.trim()).slice(0, 120), email: a.email.trim() })),
      };
      const result = await this.deps.cloud!.restJson(
        workspaceId,
        `/projects/${enc(projectId)}/kanban-sync`,
        CloudKanbanSyncResponseSchema,
        'POST',
        cloudPayload,
      );
      this.cacheRoom(workspaceId, projectId, result.roomId);
      return { ok: true, message: result.message };
    }

    const store = this.getStore(scope.accountKey);
    const result = await store.recordKanbanSync(workspaceId, projectId, scope.currentUserId, input, projectName);
    if (!result.duplicate) {
      if (result.message) {
        this.emit({
          type: 'message',
          workspaceId,
          projectId,
          roomId: result.channel.roomId,
          message: result.message,
        });
      }
      this.emit({
        type: 'project_kanban_updated',
        workspaceId,
        projectId,
        roomId: result.channel.roomId,
        viewId: input.viewId,
        rowId: input.rowId,
        taskTitle: input.taskTitle,
        kind: input.kind,
        status: input.status ?? null,
        assignees: input.assignees,
        actorUserId: scope.currentUserId,
        updatedAt: new Date().toISOString(),
      });
    }
    return { ok: true, message: result.message };
  }

  private reconcileDesiredSubscriptions(workspaceId?: string, projectId?: string): void {
    for (const [key, sub] of this.desiredSubscriptions) {
      if (workspaceId && sub.workspaceId !== workspaceId) continue;
      if (projectId && sub.projectId !== projectId) continue;
      if (!sub.roomId) void this.followProject(key, sub).catch(() => {});
    }
  }

  // Boards can mount before a channel exists. Keep their interest until unmount, and
  // serialize lookups so a membership change during an earlier 404 isn't lost.
  private followProject(key: string, sub: ProjectSubscription): Promise<void> {
    const { workspaceId, projectId } = sub;
    const cloud = this.deps.cloud!;
    const wanted = () => this.desiredSubscriptions.get(key) === sub && !sub.roomId;
    const follow = async () => {
      if (!wanted() || !cloud.identity()) return;
      const scope = await this.resolveScope(workspaceId);
      if (!wanted() || scope.mode !== 'cloud') return;
      const roomId = this.projectToRoom.get(key) ??
        (await this.getCloudProject(workspaceId, projectId))?.channel.roomId;
      if (!roomId || !wanted()) return;
      const afterSeq = this.roomLastSeq.get(`${workspaceId}:${roomId}`) ?? 0;
      sub.roomId = roomId;
      try {
        await cloud.subscribe({ workspaceId, roomId, afterSeq });
      } catch (error) {
        if (sub.roomId === roomId && this.desiredSubscriptions.get(key) === sub) {
          sub.roomId = undefined;
          await cloud.unsubscribe({ workspaceId, roomId });
        }
        throw error;
      }
    };
    const pending = (sub.pending ?? Promise.resolve()).then(follow, follow);
    sub.pending = pending;
    return pending;
  }

  async subscribeProject(workspaceId: string, projectId: string): Promise<void> {
    if (!this.deps.cloud) return;
    const key = `${workspaceId}:${projectId}`;
    const sub = this.desiredSubscriptions.get(key) ?? { workspaceId, projectId, refCount: 0 };
    this.desiredSubscriptions.set(key, sub);
    sub.refCount++;
    if (!sub.roomId) await this.followProject(key, sub);
  }

  async unsubscribeProject(workspaceId: string, projectId: string): Promise<void> {
    if (!this.deps.cloud) return;
    const key = `${workspaceId}:${projectId}`;
    const sub = this.desiredSubscriptions.get(key);
    if (!sub || --sub.refCount > 0) return;
    this.desiredSubscriptions.delete(key);
    if (sub.roomId) await this.deps.cloud.unsubscribe({ workspaceId, roomId: sub.roomId });
  }
}

export function mapHyperCloudError(error: unknown): { ok: false; code: string; message: string } {
  if (error instanceof HyperProjectCollabError) {
    return { ok: false, code: error.code, message: error.message };
  }
  if (error instanceof HyperCloudError) {
    return { ok: false, code: error.code, message: error.code };
  }
  return {
    ok: false,
    code: 'service_unavailable',
    message: error instanceof Error ? error.message : 'service_unavailable',
  };
}
