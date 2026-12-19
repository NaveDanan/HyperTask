import { create } from 'zustand';
import type { HyperBotsApproval, HyperBotsDelivery } from '@shared/HyperBots';
import type {
  HyperMessageReaction,
  HyperProjectBotInfo,
  HyperProjectChannel,
  HyperProjectChannelPatch,
  HyperProjectContact,
  HyperProjectEvent,
  HyperProjectMember,
  HyperProjectMessage,
  HyperProjectRun,
  HyperProjectSendMessageInput,
  HyperProjectState,
  HyperProjectsApi,
} from '@shared/HyperProjectCollab';
import { hyperProjectForView } from '@shared/HyperGeneralProject';
import { ViewBackendService } from '@/features/view/view-service';

export type HyperProjectDrawerMode = 'none' | 'thread' | 'team';
export type HyperProjectHubTab = 'overview' | 'contacts' | 'chat';

export interface HyperProjectOutboxItem {
  clientRequestId: string;
  text: string;
  mentionBotId?: string;
  mentionContributionId?: string;
  replyToSeq: number | null;
  failed: boolean;
  createdAt: string;
}

export interface HyperProjectChatSlice {
  workspaceId: string;
  projectId: string;
  projectName: string;
  mode: 'cloud' | 'local';
  connectionStatus: 'cloud' | 'local' | 'offline';
  currentUserId: string;
  channel: HyperProjectChannel | null;
  contacts: HyperProjectContact[];
  roomBots: HyperProjectBotInfo[];
  mainBotId: string | null;
  messages: HyperProjectMessage[];
  hasMore: boolean;
  runs: HyperProjectRun[];
  members: HyperProjectMember[];
  localBots: Array<{ id: string; name: string; isMainBot: boolean }>;
  typingUsers: Record<string, number>;
  threadSeq: number | null;
  drawerMode: HyperProjectDrawerMode;
  loading: boolean;
  loadingEarlier: boolean;
  error: string | null;
  accessRevoked: boolean;
  outbox: HyperProjectOutboxItem[];
  approvals: HyperBotsApproval[];
  decidingApprovalId: string;
  approvalError: string | null;
}

export const getHyperProjectKey = (workspaceId: string, projectId: string) => `${workspaceId}:${projectId}`;

const EMPTY_OUTBOX: HyperProjectOutboxItem[] = [];
const EMPTY_CONTACTS: HyperProjectContact[] = [];
const EMPTY_BOTS: HyperProjectBotInfo[] = [];
const EMPTY_MESSAGES: HyperProjectMessage[] = [];
const EMPTY_RUNS: HyperProjectRun[] = [];
const EMPTY_MEMBERS: HyperProjectMember[] = [];
const EMPTY_LOCAL_BOTS: Array<{ id: string; name: string; isMainBot: boolean }> = [];
const EMPTY_APPROVALS: HyperBotsApproval[] = [];
const EMPTY_TYPING: Record<string, number> = {};

export const EMPTY_HYPER_PROJECT_CHAT_SLICE: HyperProjectChatSlice = {
  workspaceId: '',
  projectId: '',
  projectName: '',
  mode: 'local',
  connectionStatus: 'local',
  currentUserId: '',
  channel: null,
  contacts: EMPTY_CONTACTS,
  roomBots: EMPTY_BOTS,
  mainBotId: null,
  messages: EMPTY_MESSAGES,
  hasMore: false,
  runs: EMPTY_RUNS,
  members: EMPTY_MEMBERS,
  localBots: EMPTY_LOCAL_BOTS,
  typingUsers: EMPTY_TYPING,
  threadSeq: null,
  drawerMode: 'none',
  loading: false,
  loadingEarlier: false,
  error: null,
  accessRevoked: false,
  outbox: EMPTY_OUTBOX,
  approvals: EMPTY_APPROVALS,
  decidingApprovalId: '',
  approvalError: null,
};

function emptySlice(workspaceId: string, projectId: string, projectName = ''): HyperProjectChatSlice {
  return {
    ...EMPTY_HYPER_PROJECT_CHAT_SLICE,
    workspaceId,
    projectId,
    projectName,
  };
}

function getProjectsApi(): HyperProjectsApi | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.hypertask?.hyperProjects;
}

function mergeMessages(previous: HyperProjectMessage[], incoming: HyperProjectMessage[]): HyperProjectMessage[] {
  const bySeq = new Map(previous.map((msg) => [msg.seq, msg]));
  for (const msg of incoming) {
    bySeq.set(msg.seq, msg);
  }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

function mergeRuns(previous: HyperProjectRun[], incoming: HyperProjectRun[]): HyperProjectRun[] {
  const byId = new Map(previous.map((run) => [run.id, run]));
  for (const run of incoming) {
    const existing = byId.get(run.id);
    if (!existing || existing.updatedAt <= run.updatedAt) {
      byId.set(run.id, run);
    }
  }
  return [...byId.values()];
}

function toggleLocalReactions(
  reactions: HyperMessageReaction[],
  emoji: string,
  userId: string,
): HyperMessageReaction[] {
  if (!userId) return reactions;
  const idx = reactions.findIndex((r) => r.emoji === emoji);
  if (idx === -1) {
    return [...reactions, { emoji, userIds: [userId] }];
  }
  const existing = reactions[idx]!;
  const has = existing.userIds.includes(userId);
  const nextUserIds = has ? existing.userIds.filter((id) => id !== userId) : [...existing.userIds, userId];
  if (nextUserIds.length === 0) {
    return reactions.filter((_, i) => i !== idx);
  }
  return reactions.map((r, i) => (i === idx ? { ...r, userIds: nextUserIds } : r));
}

/**
 * Matches bots mentioned by their complete @displayName.
 * A shorter name inside a longer mentioned name (e.g. "Ann" inside "@Anna") does not match.
 */
export function resolveHyperBotMentions<T extends { displayName: string }>(text: string, bots: readonly T[]): T[] {
  const lower = text.toLocaleLowerCase();
  const complete = bots.filter((bot) => {
    const token = '@' + bot.displayName.toLocaleLowerCase();
    for (let at = lower.indexOf(token); at >= 0; at = lower.indexOf(token, at + 1)) {
      const prev = at > 0 ? lower[at - 1] ?? '' : '';
      if (prev && /[\p{L}\p{N}_]/u.test(prev)) continue;
      const next = lower[at + token.length] ?? '';
      if (!next || !/[\p{L}\p{N}_]/u.test(next)) return true;
    }
    return false;
  });
  return complete.filter(
    (bot) =>
      !complete.some(
        (other) =>
          other.displayName.length > bot.displayName.length &&
          other.displayName.toLocaleLowerCase().startsWith(bot.displayName.toLocaleLowerCase()),
      ),
  );
}

/** Small cross-surface signal so ShareButton can switch a project page straight to Contacts or Chat. */
export const useHyperProjectTabRequestStore = create<{
  requests: Record<string, { tab: HyperProjectHubTab; nonce: number }>;
}>(() => ({ requests: {} }));

export function requestHyperProjectTab(projectId: string, tab: HyperProjectHubTab) {
  useHyperProjectTabRequestStore.setState((state) => ({
    requests: {
      ...state.requests,
      [projectId]: { tab, nonce: (state.requests[projectId]?.nonce ?? 0) + 1 },
    },
  }));
}

/** Lightweight shared cache of project contacts (used by ShareButton and HyperPeoplePicker). */
const contactsCache = new Map<string, { contacts: HyperProjectContact[]; updatedAt: number }>();
const CONTACTS_CACHE_TTL_MS = 15_000;

export function getCachedHyperProjectContacts(workspaceId: string, projectId: string): HyperProjectContact[] | undefined {
  return contactsCache.get(getHyperProjectKey(workspaceId, projectId))?.contacts;
}

export function setCachedHyperProjectContacts(
  workspaceId: string,
  projectId: string,
  contacts: HyperProjectContact[],
) {
  contactsCache.set(getHyperProjectKey(workspaceId, projectId), { contacts, updatedAt: Date.now() });
}

export async function fetchHyperProjectContacts(
  workspaceId: string,
  projectId: string,
  force = false,
): Promise<HyperProjectContact[]> {
  if (!workspaceId || !projectId) return [];
  const key = getHyperProjectKey(workspaceId, projectId);
  const cached = contactsCache.get(key);
  if (!force && cached && Date.now() - cached.updatedAt < CONTACTS_CACHE_TTL_MS) {
    return cached.contacts;
  }
  const api = getProjectsApi();
  if (!api) return cached?.contacts ?? [];
  try {
    const state = await api.getProjectState(workspaceId, projectId);
    setCachedHyperProjectContacts(workspaceId, projectId, state.contacts);
    return state.contacts;
  } catch {
    return cached?.contacts ?? [];
  }
}

/** Short-lived cache resolving a database/document viewId to its owning dedicated project view. */
const viewProjectCache = new Map<string, { projectId: string | null; projectName: string; at: number }>();
const VIEW_PROJECT_CACHE_TTL_MS = 20_000;

export async function resolveHyperProjectForViewId(
  viewId: string,
): Promise<{ projectId: string; projectName: string } | null> {
  if (!viewId) return null;
  const cached = viewProjectCache.get(viewId);
  if (cached && Date.now() - cached.at < VIEW_PROJECT_CACHE_TTL_MS) {
    return cached.projectId ? { projectId: cached.projectId, projectName: cached.projectName } : null;
  }
  try {
    const result = await ViewBackendService.getAllViews();
    if (!result.ok) return null;
    const views = result.value.items;
    const self = views.find((v) => v.id === viewId);
    if (!self) return null;
    const project = hyperProjectForView(self, views);
    const entry = {
      projectId: project?.id ?? null,
      projectName: project?.name ?? '',
      at: Date.now(),
    };
    viewProjectCache.set(viewId, entry);
    return project ? { projectId: project.id, projectName: project.name } : null;
  } catch {
    return null;
  }
}

export function clearHyperProjectCachesForTest() {
  contactsCache.clear();
  viewProjectCache.clear();
}

const TYPING_EXPIRY_MS = 5_000;
const refCounts = new Map<string, number>();
const typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
const presenceVersions = new Map<string, number>();
const stateRequestVersions = new Map<string, number>();
const approvalRequestVersions = new Map<string, number>();
let globalEventsUnsub: (() => void) | null = null;
let globalCloudUnsub: (() => void) | null = null;
let globalBotsUnsub: (() => void) | null = null;
let totalSubscriptions = 0;

interface StoreState {
  projects: Record<string, HyperProjectChatSlice>;
  loadProjectState: (workspaceId: string, projectId: string, projectName?: string, silent?: boolean) => Promise<void>;
  subscribeProject: (workspaceId: string, projectId: string, projectName?: string) => Promise<void>;
  unsubscribeProject: (workspaceId: string, projectId: string) => void;
  loadEarlierMessages: (workspaceId: string, projectId: string) => Promise<void>;
  sendMessage: (
    workspaceId: string,
    projectId: string,
    input: {
      text: string;
      mentionBotId?: string;
      mentionContributionId?: string;
      replyToSeq?: number | null;
      clientRequestId?: string;
    },
  ) => Promise<void>;
  retryOutbox: (workspaceId: string, projectId: string, clientRequestId: string) => Promise<void>;
  toggleReaction: (workspaceId: string, projectId: string, seq: number, emoji: string) => Promise<void>;
  sendTyping: (workspaceId: string, projectId: string, typing: boolean) => void;
  updateSettings: (workspaceId: string, projectId: string, patch: HyperProjectChannelPatch) => Promise<void>;
  assignBot: (
    workspaceId: string,
    projectId: string,
    botId: string,
    displayName?: string,
    capabilities?: string[],
  ) => Promise<void>;
  revokeBot: (workspaceId: string, projectId: string, botIdOrContributionId: string) => Promise<void>;
  setDrawerMode: (workspaceId: string, projectId: string, mode: HyperProjectDrawerMode) => void;
  openThread: (workspaceId: string, projectId: string, seq: number) => void;
  closeDrawer: (workspaceId: string, projectId: string) => void;
  refreshApprovals: (workspaceId: string, projectId: string) => Promise<void>;
  decideApproval: (
    workspaceId: string,
    projectId: string,
    approvalId: string,
    approved: boolean,
    delivery?: HyperBotsDelivery,
  ) => Promise<void>;
  handleEvent: (event: HyperProjectEvent) => void;
  resetForTest: () => void;
}

function updateSlice(
  key: string,
  workspaceId: string,
  projectId: string,
  updater: (slice: HyperProjectChatSlice) => HyperProjectChatSlice,
) {
  useHyperProjectChatStore.setState((state) => {
    const current = state.projects[key] ?? emptySlice(workspaceId, projectId);
    return {
      projects: {
        ...state.projects,
        [key]: updater(current),
      },
    };
  });
}

function revokeProjectAccess(key: string, slice: HyperProjectChatSlice) {
  // Invalidate requests made while the account still had access.
  stateRequestVersions.set(key, (stateRequestVersions.get(key) ?? 0) + 1);
  approvalRequestVersions.set(key, (approvalRequestVersions.get(key) ?? 0) + 1);
  contactsCache.delete(key);
  updateSlice(key, slice.workspaceId, slice.projectId, () => ({
    ...emptySlice(slice.workspaceId, slice.projectId, slice.projectName),
    mode: slice.mode,
    connectionStatus: slice.connectionStatus,
    accessRevoked: true,
    error: 'hyperProjectChat.message.accessRevoked',
  }));
}

function applyProjectState(
  slice: HyperProjectChatSlice,
  snapshot: HyperProjectState,
  presenceVersionAtStart: number,
  key: string,
): HyperProjectChatSlice {
  const latestPresenceVersion = presenceVersions.get(key) ?? 0;
  const keepPresence = latestPresenceVersion !== presenceVersionAtStart;
  setCachedHyperProjectContacts(snapshot.channel.workspaceId, snapshot.channel.projectId, snapshot.contacts);
  const confirmedClientIds = new Set(
    snapshot.messages
      .filter((m) => m.author.kind === 'user' && m.author.userId === snapshot.currentUserId && m.clientRequestId)
      .map((m) => m.clientRequestId!),
  );
  return {
    ...slice,
    workspaceId: snapshot.channel.workspaceId,
    projectId: snapshot.channel.projectId,
    projectName: snapshot.channel.projectName || slice.projectName,
    mode: snapshot.mode,
    connectionStatus: snapshot.mode,
    currentUserId: snapshot.currentUserId,
    channel: snapshot.channel,
    contacts: snapshot.contacts,
    roomBots: keepPresence ? slice.roomBots : snapshot.roomBots,
    mainBotId: snapshot.mainBotId,
    messages: mergeMessages(slice.messages, snapshot.messages),
    hasMore: snapshot.messages.length > 0 && slice.messages.length === 0 ? snapshot.hasMore : slice.hasMore || snapshot.hasMore,
    runs: mergeRuns(slice.runs, snapshot.runs),
    members: snapshot.members,
    localBots: snapshot.localBots,
    outbox: slice.outbox.filter((item) => !confirmedClientIds.has(item.clientRequestId)),
    loading: false,
    error: null,
    accessRevoked: false,
  };
}

function findKeysByRoom(workspaceId: string, roomId: string): string[] {
  const projects = useHyperProjectChatStore.getState().projects;
  return Object.entries(projects)
    .filter(([, slice]) => slice.workspaceId === workspaceId && slice.channel?.roomId === roomId)
    .map(([key]) => key);
}

function clearTypingTimer(timerKey: string) {
  const existing = typingTimers.get(timerKey);
  if (existing !== undefined) {
    clearTimeout(existing);
    typingTimers.delete(timerKey);
  }
}

function setTypingUser(key: string, workspaceId: string, projectId: string, userId: string, typing: boolean) {
  const timerKey = `${key}::${userId}`;
  clearTypingTimer(timerKey);
  if (!typing) {
    updateSlice(key, workspaceId, projectId, (slice) => {
      if (!(userId in slice.typingUsers)) return slice;
      const next = { ...slice.typingUsers };
      delete next[userId];
      return { ...slice, typingUsers: next };
    });
    return;
  }
  const expiresAt = Date.now() + TYPING_EXPIRY_MS;
  updateSlice(key, workspaceId, projectId, (slice) => ({
    ...slice,
    typingUsers: { ...slice.typingUsers, [userId]: expiresAt },
  }));
  typingTimers.set(
    timerKey,
    setTimeout(() => {
      typingTimers.delete(timerKey);
      updateSlice(key, workspaceId, projectId, (slice) => {
        if (!(userId in slice.typingUsers)) return slice;
        const next = { ...slice.typingUsers };
        delete next[userId];
        return { ...slice, typingUsers: next };
      });
    }, TYPING_EXPIRY_MS),
  );
}

function ensureGlobalListeners() {
  if (!globalEventsUnsub) {
    const api = getProjectsApi();
    if (api) {
      globalEventsUnsub = api.onEvent((event) => {
        useHyperProjectChatStore.getState().handleEvent(event);
      });
    }
  }
  if (!globalCloudUnsub && typeof window !== 'undefined' && window.hypertask?.hyperCloud?.onEvent) {
    globalCloudUnsub = window.hypertask.hyperCloud.onEvent((event) => {
      if (event.type === 'approvals_changed' || event.type === 'connection') {
        const projects = useHyperProjectChatStore.getState().projects;
        for (const slice of Object.values(projects)) {
          if (slice.mode === 'cloud' && (refCounts.get(getHyperProjectKey(slice.workspaceId, slice.projectId)) ?? 0) > 0) {
            void useHyperProjectChatStore.getState().refreshApprovals(slice.workspaceId, slice.projectId);
          }
        }
      }
    });
  }
  if (!globalBotsUnsub && typeof window !== 'undefined' && window.hypertask?.hyperBots?.onEvent) {
    globalBotsUnsub = window.hypertask.hyperBots.onEvent((event) => {
      if (event.type === 'approval' || event.type === 'run') {
        const projects = useHyperProjectChatStore.getState().projects;
        for (const slice of Object.values(projects)) {
          if (slice.mode === 'local' && (refCounts.get(getHyperProjectKey(slice.workspaceId, slice.projectId)) ?? 0) > 0) {
            void useHyperProjectChatStore.getState().refreshApprovals(slice.workspaceId, slice.projectId);
          }
        }
      }
    });
  }
}

function maybeReleaseGlobalListeners() {
  if (totalSubscriptions > 0) return;
  globalEventsUnsub?.();
  globalEventsUnsub = null;
  globalCloudUnsub?.();
  globalCloudUnsub = null;
  globalBotsUnsub?.();
  globalBotsUnsub = null;
}

export const useHyperProjectChatStore = create<StoreState>((set, get) => ({
  projects: {},

  async loadProjectState(workspaceId, projectId, projectName, silent = false) {
    const api = getProjectsApi();
    const key = getHyperProjectKey(workspaceId, projectId);
    if (!api) {
      updateSlice(key, workspaceId, projectId, (slice) => ({
        ...slice,
        projectName: projectName || slice.projectName,
        loading: false,
        error: 'Project chat API is unavailable.',
      }));
      return;
    }
    const reqId = (stateRequestVersions.get(key) ?? 0) + 1;
    stateRequestVersions.set(key, reqId);
    const presenceAtStart = presenceVersions.get(key) ?? 0;
    if (!silent) {
      updateSlice(key, workspaceId, projectId, (slice) => ({
        ...slice,
        projectName: projectName || slice.projectName,
        loading: !slice.channel,
        error: null,
      }));
    }
    try {
      const snapshot = await api.getProjectState(workspaceId, projectId, projectName);
      if (stateRequestVersions.get(key) !== reqId) return;
      const current = get().projects[key];
      if (!snapshot.channel.roomId && current && (current.channel?.roomId || current.accessRevoked)) {
        revokeProjectAccess(key, current);
        return;
      }
      updateSlice(key, workspaceId, projectId, (slice) =>
        applyProjectState(slice, snapshot, presenceAtStart, key),
      );
      void get().refreshApprovals(workspaceId, projectId);
    } catch (err) {
      if (stateRequestVersions.get(key) !== reqId) return;
      updateSlice(key, workspaceId, projectId, (slice) => ({
        ...slice,
        loading: false,
        error: err instanceof Error ? err.message : 'hyperProjectChat.message.loadError',
      }));
    }
  },

  async subscribeProject(workspaceId, projectId, projectName) {
    if (!workspaceId || !projectId) return;
    const key = getHyperProjectKey(workspaceId, projectId);
    const prevCount = refCounts.get(key) ?? 0;
    refCounts.set(key, prevCount + 1);
    totalSubscriptions += 1;
    ensureGlobalListeners();
    if (prevCount === 0) {
      const api = getProjectsApi();
      void get().loadProjectState(workspaceId, projectId, projectName, false);
      try {
        await api?.subscribeProject(workspaceId, projectId);
      } catch {
        // loadProjectState reports user-facing error; subscription retries on connection events.
      }
    }
  },

  unsubscribeProject(workspaceId, projectId) {
    if (!workspaceId || !projectId) return;
    const key = getHyperProjectKey(workspaceId, projectId);
    const prevCount = refCounts.get(key) ?? 0;
    if (prevCount <= 0) return;
    const nextCount = prevCount - 1;
    totalSubscriptions = Math.max(0, totalSubscriptions - 1);
    if (nextCount === 0) {
      refCounts.delete(key);
      for (const timerKey of [...typingTimers.keys()]) {
        if (timerKey.startsWith(`${key}::`)) clearTypingTimer(timerKey);
      }
      void getProjectsApi()?.unsubscribeProject(workspaceId, projectId).catch(() => {});
    } else {
      refCounts.set(key, nextCount);
    }
    maybeReleaseGlobalListeners();
  },

  async loadEarlierMessages(workspaceId, projectId) {
    const api = getProjectsApi();
    const key = getHyperProjectKey(workspaceId, projectId);
    const slice = get().projects[key];
    if (!api || !slice || !slice.hasMore || slice.loadingEarlier) return;
    const beforeSeq = slice.messages[0]?.seq;
    if (!beforeSeq || beforeSeq <= 1) {
      updateSlice(key, workspaceId, projectId, (s) => ({ ...s, hasMore: false }));
      return;
    }
    updateSlice(key, workspaceId, projectId, (s) => ({ ...s, loadingEarlier: true }));
    try {
      const page = await api.loadEarlierMessages(workspaceId, projectId, beforeSeq);
      updateSlice(key, workspaceId, projectId, (s) => ({
        ...s,
        messages: mergeMessages(s.messages, page.messages),
        hasMore: page.hasMore,
        loadingEarlier: false,
      }));
    } catch (err) {
      updateSlice(key, workspaceId, projectId, (s) => ({
        ...s,
        loadingEarlier: false,
        error: err instanceof Error ? err.message : 'hyperProjectChat.message.loadError',
      }));
    }
  },

  async sendMessage(workspaceId, projectId, input) {
    const api = getProjectsApi();
    const trimmed = input.text.trim();
    if (!api || !trimmed) return;
    const key = getHyperProjectKey(workspaceId, projectId);
    const clientRequestId =
      input.clientRequestId ?? (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    const outboxItem: HyperProjectOutboxItem = {
      clientRequestId,
      text: trimmed,
      ...(input.mentionBotId ? { mentionBotId: input.mentionBotId } : {}),
      ...(input.mentionContributionId ? { mentionContributionId: input.mentionContributionId } : {}),
      replyToSeq: input.replyToSeq ?? null,
      failed: false,
      createdAt: new Date().toISOString(),
    };
    updateSlice(key, workspaceId, projectId, (slice) => ({
      ...slice,
      outbox: [...slice.outbox.filter((item) => item.clientRequestId !== clientRequestId), outboxItem],
    }));

    const payload: HyperProjectSendMessageInput = {
      clientRequestId,
      text: trimmed,
      ...(input.mentionBotId ? { mentionBotId: input.mentionBotId } : {}),
      ...(input.mentionContributionId ? { mentionContributionId: input.mentionContributionId } : {}),
      ...(input.replyToSeq != null ? { replyToSeq: input.replyToSeq } : {}),
    };
    try {
      const result = await api.sendMessage(workspaceId, projectId, payload);
      updateSlice(key, workspaceId, projectId, (slice) => ({
        ...slice,
        messages: mergeMessages(slice.messages, [result.message]),
        runs: result.run ? mergeRuns(slice.runs, [result.run]) : slice.runs,
        outbox: slice.outbox.filter((item) => item.clientRequestId !== clientRequestId),
      }));
      if (result.run) {
        void get().refreshApprovals(workspaceId, projectId);
      }
    } catch {
      updateSlice(key, workspaceId, projectId, (slice) => ({
        ...slice,
        outbox: slice.outbox.map((item) =>
          item.clientRequestId === clientRequestId ? { ...item, failed: true } : item,
        ),
      }));
    }
  },

  async retryOutbox(workspaceId, projectId, clientRequestId) {
    const key = getHyperProjectKey(workspaceId, projectId);
    const pending = get().projects[key]?.outbox.find((item) => item.clientRequestId === clientRequestId);
    if (!pending) return;
    await get().sendMessage(workspaceId, projectId, {
      clientRequestId: pending.clientRequestId,
      text: pending.text,
      mentionBotId: pending.mentionBotId,
      mentionContributionId: pending.mentionContributionId,
      replyToSeq: pending.replyToSeq,
    });
  },

  async toggleReaction(workspaceId, projectId, seq, emoji) {
    const api = getProjectsApi();
    const key = getHyperProjectKey(workspaceId, projectId);
    const slice = get().projects[key];
    if (!api || !slice) return;
    const prevMessages = slice.messages;
    if (slice.currentUserId) {
      updateSlice(key, workspaceId, projectId, (s) => ({
        ...s,
        messages: s.messages.map((msg) =>
          msg.seq === seq
            ? { ...msg, reactions: toggleLocalReactions(msg.reactions, emoji, s.currentUserId) }
            : msg,
        ),
      }));
    }
    try {
      const result = await api.toggleReaction(workspaceId, projectId, seq, emoji);
      updateSlice(key, workspaceId, projectId, (s) => ({
        ...s,
        messages: s.messages.map((msg) =>
          msg.seq === result.seq ? { ...msg, reactions: result.reactions } : msg,
        ),
      }));
    } catch {
      updateSlice(key, workspaceId, projectId, (s) => ({
        ...s,
        messages: prevMessages,
        error: 'hyperProjectChat.message.actionError',
      }));
    }
  },

  sendTyping(workspaceId, projectId, typing) {
    void getProjectsApi()?.sendTyping(workspaceId, projectId, typing).catch(() => {});
  },

  async updateSettings(workspaceId, projectId, patch) {
    const api = getProjectsApi();
    const key = getHyperProjectKey(workspaceId, projectId);
    if (!api) return;
    try {
      const channel = await api.updateProjectSettings(workspaceId, projectId, patch);
      updateSlice(key, workspaceId, projectId, (slice) => ({
        ...slice,
        channel,
        error: null,
      }));
    } catch (err) {
      updateSlice(key, workspaceId, projectId, (slice) => ({
        ...slice,
        error: err instanceof Error ? err.message : 'hyperProjectChat.message.actionError',
      }));
    }
  },

  async assignBot(workspaceId, projectId, botId, displayName, capabilities) {
    const api = getProjectsApi();
    const key = getHyperProjectKey(workspaceId, projectId);
    if (!api) return;
    try {
      const bots = await api.assignProjectBot(workspaceId, projectId, botId, displayName, capabilities);
      presenceVersions.set(key, (presenceVersions.get(key) ?? 0) + 1);
      updateSlice(key, workspaceId, projectId, (slice) => ({
        ...slice,
        roomBots: bots,
        error: null,
      }));
    } catch (err) {
      updateSlice(key, workspaceId, projectId, (slice) => ({
        ...slice,
        error: err instanceof Error ? err.message : 'hyperProjectChat.message.actionError',
      }));
    }
  },

  async revokeBot(workspaceId, projectId, botIdOrContributionId) {
    const api = getProjectsApi();
    const key = getHyperProjectKey(workspaceId, projectId);
    if (!api) return;
    try {
      const bots = await api.revokeProjectBot(workspaceId, projectId, botIdOrContributionId);
      presenceVersions.set(key, (presenceVersions.get(key) ?? 0) + 1);
      updateSlice(key, workspaceId, projectId, (slice) => ({
        ...slice,
        roomBots: bots,
        error: null,
      }));
    } catch (err) {
      updateSlice(key, workspaceId, projectId, (slice) => ({
        ...slice,
        error: err instanceof Error ? err.message : 'hyperProjectChat.message.actionError',
      }));
    }
  },

  setDrawerMode(workspaceId, projectId, mode) {
    const key = getHyperProjectKey(workspaceId, projectId);
    updateSlice(key, workspaceId, projectId, (slice) => ({
      ...slice,
      drawerMode: mode,
      threadSeq: mode === 'thread' ? slice.threadSeq : null,
    }));
  },

  openThread(workspaceId, projectId, seq) {
    const key = getHyperProjectKey(workspaceId, projectId);
    updateSlice(key, workspaceId, projectId, (slice) => ({
      ...slice,
      drawerMode: 'thread',
      threadSeq: seq,
    }));
  },

  closeDrawer(workspaceId, projectId) {
    const key = getHyperProjectKey(workspaceId, projectId);
    updateSlice(key, workspaceId, projectId, (slice) => ({
      ...slice,
      drawerMode: 'none',
      threadSeq: null,
    }));
  },

  async refreshApprovals(workspaceId, projectId) {
    const key = getHyperProjectKey(workspaceId, projectId);
    const slice = get().projects[key];
    if (!slice || !slice.channel) return;

    if (slice.mode === 'local') {
      const botsApi = typeof window !== 'undefined' ? window.hypertask?.hyperBots : undefined;
      if (!botsApi?.open) return;
      const localBotRoomId = slice.channel.localBotRoomId;
      const roomIds = new Set<string>();
      if (localBotRoomId) roomIds.add(localBotRoomId);
      for (const run of slice.runs) {
        roomIds.add(run.botRoomId || `dm-${run.botId}`);
      }
      if (roomIds.size === 0) {
        updateSlice(key, workspaceId, projectId, (s) => (s.approvals.length ? { ...s, approvals: EMPTY_APPROVALS } : s));
        return;
      }
      const reqId = (approvalRequestVersions.get(key) ?? 0) + 1;
      approvalRequestVersions.set(key, reqId);
      const runIds = new Set(slice.runs.map((r) => r.id));
      try {
        const snapshots = await Promise.all(
          [...roomIds].map((roomId) => botsApi.open({ roomId }).catch(() => null)),
        );
        if (approvalRequestVersions.get(key) !== reqId) return;
        const byId = new Map<string, HyperBotsApproval>();
        for (const reply of snapshots) {
          if (!reply || !reply.ok) continue;
          for (const card of reply.value.approvals ?? []) {
            if (card.status !== 'pending') continue;
            // A fallback bot DM may contain unrelated personal and project approvals.
            if (card.roomId !== localBotRoomId && !runIds.has(card.runId)) continue;
            byId.set(card.id, card);
          }
        }
        const pendingLocal = [...byId.values()];
        updateSlice(key, workspaceId, projectId, (s) => ({
          ...s,
          approvals: pendingLocal.length ? pendingLocal : EMPTY_APPROVALS,
        }));
      } catch {
        if (approvalRequestVersions.get(key) !== reqId) return;
        updateSlice(key, workspaceId, projectId, (s) => ({
          ...s,
          approvals: EMPTY_APPROVALS,
        }));
      }
      return;
    }

    const cloud = typeof window !== 'undefined' ? window.hypertask?.hyperCloud : undefined;
    if (!slice.channel.roomId || !cloud?.approvals) return;
    const reqId = (approvalRequestVersions.get(key) ?? 0) + 1;
    approvalRequestVersions.set(key, reqId);
    const roomId = slice.channel.roomId;
    try {
      const cards = await cloud.approvals();
      if (approvalRequestVersions.get(key) !== reqId) return;
      const pendingForRoom = cards.filter((card) => card.status === 'pending' && card.roomId === roomId);
      updateSlice(key, workspaceId, projectId, (s) => ({
        ...s,
        approvals: pendingForRoom,
      }));
    } catch {
      if (approvalRequestVersions.get(key) !== reqId) return;
      updateSlice(key, workspaceId, projectId, (s) => ({
        ...s,
        approvals: EMPTY_APPROVALS,
      }));
    }
  },

  async decideApproval(workspaceId, projectId, approvalId, approved, delivery) {
    const key = getHyperProjectKey(workspaceId, projectId);
    const botsApi = typeof window !== 'undefined' ? window.hypertask?.hyperBots : undefined;
    if (!botsApi?.decide) return;
    updateSlice(key, workspaceId, projectId, (s) => ({
      ...s,
      decidingApprovalId: approvalId,
      approvalError: null,
    }));
    try {
      const result = await botsApi.decide({ approvalId, approved, delivery });
      if (!result.ok) throw new Error(result.message);
    } catch {
      updateSlice(key, workspaceId, projectId, (s) => ({
        ...s,
        approvalError: 'hyperProjectChat.message.approvalError',
      }));
    } finally {
      await get().refreshApprovals(workspaceId, projectId);
      updateSlice(key, workspaceId, projectId, (s) => ({
        ...s,
        decidingApprovalId: '',
      }));
    }
  },

  handleEvent(event) {
    const projects = get().projects;
    switch (event.type) {
      case 'connection': {
        for (const [key, slice] of Object.entries(projects)) {
          updateSlice(key, slice.workspaceId, slice.projectId, (s) => ({
            ...s,
            connectionStatus: event.status,
          }));
          if (event.status !== 'offline' && (refCounts.get(key) ?? 0) > 0) {
            void get().loadProjectState(slice.workspaceId, slice.projectId, slice.projectName, true);
          }
        }
        break;
      }
      case 'message': {
        const directKey = event.projectId ? getHyperProjectKey(event.workspaceId, event.projectId) : null;
        const targetKeys =
          directKey && projects[directKey]
            ? [directKey]
            : findKeysByRoom(event.workspaceId, event.roomId);
        for (const key of targetKeys) {
          const slice = get().projects[key];
          if (!slice || slice.accessRevoked || (slice.channel?.roomId && slice.channel.roomId !== event.roomId)) continue;
          updateSlice(key, slice.workspaceId, slice.projectId, (s) => ({
            ...s,
            messages: mergeMessages(s.messages, [event.message]),
            outbox:
              event.message.author.kind === 'user' &&
              event.message.author.userId === s.currentUserId &&
              event.message.clientRequestId
                ? s.outbox.filter((item) => item.clientRequestId !== event.message.clientRequestId)
                : s.outbox,
          }));
          if (event.message.author.kind === 'user') {
            setTypingUser(key, slice.workspaceId, slice.projectId, event.message.author.userId, false);
          }
        }
        break;
      }
      case 'run_status': {
        const targetKeys = findKeysByRoom(event.run.workspaceId, event.run.roomId);
        for (const key of targetKeys) {
          const slice = get().projects[key];
          if (!slice) continue;
          updateSlice(key, slice.workspaceId, slice.projectId, (s) => ({
            ...s,
            runs: mergeRuns(s.runs, [event.run]),
          }));
          if (slice.mode === 'local' && (refCounts.get(key) ?? 0) > 0) {
            void get().refreshApprovals(slice.workspaceId, slice.projectId);
          }
        }
        break;
      }
      case 'presence': {
        const targetKeys = findKeysByRoom(event.workspaceId, event.roomId);
        for (const key of targetKeys) {
          const slice = get().projects[key];
          if (!slice) continue;
          presenceVersions.set(key, (presenceVersions.get(key) ?? 0) + 1);
          updateSlice(key, slice.workspaceId, slice.projectId, (s) => ({
            ...s,
            roomBots: event.bots,
          }));
        }
        break;
      }
      case 'message_reaction_changed': {
        const targetKeys = findKeysByRoom(event.workspaceId, event.roomId);
        for (const key of targetKeys) {
          const slice = get().projects[key];
          if (!slice) continue;
          updateSlice(key, slice.workspaceId, slice.projectId, (s) => ({
            ...s,
            messages: s.messages.map((msg) =>
              msg.seq === event.seq ? { ...msg, reactions: event.reactions } : msg,
            ),
          }));
        }
        break;
      }
      case 'typing': {
        const targetKeys = findKeysByRoom(event.workspaceId, event.roomId);
        for (const key of targetKeys) {
          const slice = get().projects[key];
          if (!slice || event.userId === slice.currentUserId) continue;
          setTypingUser(key, slice.workspaceId, slice.projectId, event.userId, event.typing);
        }
        break;
      }
      case 'project_membership_changed':
      case 'project_contacts_changed':
      case 'project_channel_changed': {
        const key = getHyperProjectKey(event.workspaceId, event.projectId);
        const slice = projects[key];
        if (!slice) break;
        if (event.type === 'project_membership_changed' && event.action === 'removed') {
          revokeProjectAccess(key, slice);
        } else if (refCounts.has(key)) {
          // Accept messages delivered after the new grant while the history snapshot is in flight.
          if (slice.accessRevoked && event.type === 'project_membership_changed' && event.action === 'added') {
            updateSlice(key, event.workspaceId, event.projectId, s => ({ ...s, accessRevoked: false, loading: true, error: null }));
          }
          void get().loadProjectState(event.workspaceId, event.projectId, slice.projectName, true);
        }
        break;
      }
      case 'access_revoked': {
        const targetKeys = findKeysByRoom(event.workspaceId, event.roomId);
        for (const key of targetKeys) {
          const slice = get().projects[key];
          if (slice) revokeProjectAccess(key, slice);
        }
        break;
      }
      default:
        break;
    }
  },

  resetForTest() {
    for (const timer of typingTimers.values()) clearTimeout(timer);
    typingTimers.clear();
    refCounts.clear();
    presenceVersions.clear();
    stateRequestVersions.clear();
    approvalRequestVersions.clear();
    totalSubscriptions = 0;
    maybeReleaseGlobalListeners();
    contactsCache.clear();
    viewProjectCache.clear();
    set({ projects: {} });
  },
}));
