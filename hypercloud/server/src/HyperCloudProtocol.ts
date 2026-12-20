import { z } from 'zod';
import {
  HyperCloudContact,
  HyperCloudContactInput,
  HyperCloudContactPatch,
  HyperCloudKanbanAssignee,
  HyperCloudKanbanSyncInput,
  HyperCloudKanbanSyncKind,
  HyperCloudMessageKind,
  HyperCloudMessageReaction,
  HyperCloudProjectChannel,
  HyperCloudProjectChannelPatch,
  HyperCloudProjectContact,
  HyperCloudProjectContactInput,
  HyperCloudProjectContactPatch,
  HyperCloudProjectEnsureInput,
  HyperCloudProjectMembershipAction,
  HyperCloudReactionToggleInput,
} from './HyperCloudProjectProtocol.js';
import { hyperCloudReminder, hyperCloudReminderList, postgresText } from './HyperCloudReminderProtocol.js';

export * from './HyperCloudProjectProtocol.js';

export const HyperCloudId = z.uuid().transform(value => value.toLowerCase());
export const HyperCloudRequestId = z.string().min(1).max(128).refine(postgresText);
export const HyperCloudBotId = z.string().trim().min(1).max(128).refine(postgresText);
export const HyperCloudText = z.string().trim().min(1).max(16_384).refine(postgresText);
export const HyperCloudDisplayName = z.string().trim().min(1).max(120).refine(postgresText);
export const HyperCloudCapabilities = z.array(z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/)).max(64)
  .refine(items => new Set(items).size === items.length, 'Capabilities must be unique');
export const HyperCloudTimestamp = z.iso.datetime({ offset: true });
export const HyperCloudSeq = z.number().int().nonnegative();
export const HyperCloudRunStatus = z.enum([
  'queued', 'claimed', 'awaiting_owner_approval', 'running', 'succeeded', 'failed', 'cancelled', 'expired',
]);
export const HyperCloudRole = z.enum(['owner', 'member']);
export const HyperCloudRoom = z.object({
  id: HyperCloudId, workspaceId: HyperCloudId, name: HyperCloudDisplayName, createdAt: HyperCloudTimestamp,
  projectId: HyperCloudId.nullable().optional(),
});
export const HyperCloudParticipant = z.object({ userId: HyperCloudId, role: HyperCloudRole });
export const HyperCloudContribution = z.object({
  id: HyperCloudId, ownerId: HyperCloudId, botId: HyperCloudBotId,
  displayName: HyperCloudDisplayName, capabilities: HyperCloudCapabilities, available: z.boolean(),
  isMainBot: z.boolean().optional(),
});
export const HyperCloudMessage = z.object({
  roomId: HyperCloudId, seq: HyperCloudSeq, text: HyperCloudText, createdAt: HyperCloudTimestamp,
  author: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('user'), userId: HyperCloudId }),
    z.object({ kind: z.literal('bot'), botId: HyperCloudBotId, ownerId: HyperCloudId, displayName: HyperCloudDisplayName }),
  ]),
  runId: HyperCloudId.nullable(),
  clientRequestId: HyperCloudRequestId.nullable().optional(),
  replyToSeq: HyperCloudSeq.nullable().optional(),
  messageKind: HyperCloudMessageKind.optional(),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
  reactions: z.array(HyperCloudMessageReaction).optional(),
});
export const HyperCloudRun = z.object({
  id: HyperCloudId, workspaceId: HyperCloudId, roomId: HyperCloudId.nullable(),
  ownerId: HyperCloudId, requestedBy: HyperCloudId, botId: HyperCloudBotId,
  displayName: z.string().min(1).max(128), triggerSeq: HyperCloudSeq.nullable(),
  status: HyperCloudRunStatus, progress: z.number().int().min(0).max(100).nullable(),
  createdAt: HyperCloudTimestamp, updatedAt: HyperCloudTimestamp,
});
export const HyperCloudWorkerRun = HyperCloudRun.extend({ scheduleId: HyperCloudId.nullable() });
export const HyperCloudGrant = z.object({
  run: HyperCloudWorkerRun, prompt: HyperCloudText, capabilities: HyperCloudCapabilities.nullable(),
  leaseToken: HyperCloudId, leaseUntil: HyperCloudTimestamp, started: z.boolean(),
});
export const HyperCloudTrigger = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('once'), at: HyperCloudTimestamp }),
  z.strictObject({
    kind: z.literal('interval'), seconds: z.number().int().min(1).max(31_536_000),
    startsAt: HyperCloudTimestamp.optional(),
  }),
  z.strictObject({
    kind: z.literal('cron'), expression: z.string().trim().max(120).regex(/^\S+(?:\s+\S+){4}$/),
    timeZone: z.string().trim().min(1).max(100),
  }),
]);
const scheduleFields = {
  name: HyperCloudDisplayName, botId: HyperCloudBotId, prompt: HyperCloudText,
  roomId: HyperCloudId.nullable(), trigger: HyperCloudTrigger,
  enabled: z.boolean(), missedRunPolicy: z.enum(['run_once', 'skip']),
};
export const HyperCloudScheduleInput = z.strictObject({
  ...scheduleFields, roomId: scheduleFields.roomId.default(null),
  enabled: scheduleFields.enabled.default(true), missedRunPolicy: scheduleFields.missedRunPolicy.default('run_once'),
});
export const HyperCloudScheduleUpdate = z.strictObject(scheduleFields).partial().refine(
  value => Object.keys(value).length > 0, 'At least one field is required',
);
export const HyperCloudSchedule = HyperCloudScheduleInput.extend({
  id: HyperCloudId, workspaceId: HyperCloudId, nextRunAt: HyperCloudTimestamp.nullable(),
  lastRunStatus: HyperCloudRunStatus.nullable().optional(),
  createdAt: HyperCloudTimestamp, updatedAt: HyperCloudTimestamp,
});
export const HyperCloudRest = {
  workspaceParams: z.object({ workspaceId: HyperCloudId }),
  roomParams: z.object({ workspaceId: HyperCloudId, roomId: HyperCloudId }),
  participantParams: z.object({ workspaceId: HyperCloudId, roomId: HyperCloudId, userId: HyperCloudId }),
  contributionParams: z.object({ workspaceId: HyperCloudId, roomId: HyperCloudId, contributionId: HyperCloudId }),
  scheduleParams: z.object({ workspaceId: HyperCloudId, scheduleId: HyperCloudId }),
  contactParams: z.object({ workspaceId: HyperCloudId, contactId: HyperCloudId }),
  projectParams: z.object({ workspaceId: HyperCloudId, projectId: HyperCloudId }),
  projectContactParams: z.object({ workspaceId: HyperCloudId, projectId: HyperCloudId, contactId: HyperCloudId }),
  reactionParams: z.object({
    workspaceId: HyperCloudId, roomId: HyperCloudId,
    seq: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  }),
  createRoom: z.strictObject({ name: HyperCloudDisplayName }),
  addParticipant: z.strictObject({ userId: HyperCloudId }),
  contribute: z.strictObject({
    botId: HyperCloudBotId, displayName: HyperCloudDisplayName, capabilities: HyperCloudCapabilities,
    isMainBot: z.boolean().optional(),
  }),
  sendMessage: z.strictObject({
    clientRequestId: HyperCloudRequestId, text: HyperCloudText, mentionContributionId: HyperCloudId.optional(),
    replyToSeq: HyperCloudSeq.optional(),
  }),
  history: z.strictObject({
    afterSeq: z.coerce.number().int().nonnegative().optional(),
    beforeSeq: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  }).refine(value => value.afterSeq === undefined || value.beforeSeq === undefined, 'Use one sequence cursor'),
  createSchedule: HyperCloudScheduleInput,
  updateSchedule: HyperCloudScheduleUpdate,
  runNow: z.strictObject({ clientRequestId: HyperCloudRequestId }),
  createContact: HyperCloudContactInput,
  updateContact: HyperCloudContactPatch,
  ensureProject: HyperCloudProjectEnsureInput,
  updateProject: HyperCloudProjectChannelPatch,
  addProjectContact: HyperCloudProjectContactInput,
  updateProjectContact: HyperCloudProjectContactPatch,
  kanbanSync: HyperCloudKanbanSyncInput,
  toggleReaction: HyperCloudReactionToggleInput,
};
export const HyperCloudRoomDetail = HyperCloudRoom.extend({
  participants: z.array(HyperCloudParticipant), bots: z.array(HyperCloudContribution), currentSeq: HyperCloudSeq,
});
export const HyperCloudHistory = z.object({ messages: z.array(HyperCloudMessage), hasMore: z.boolean() });
export const HyperCloudPostedMessage = z.object({
  message: HyperCloudMessage, run: HyperCloudRun.nullable(),
});

const request = { requestId: HyperCloudRequestId };
const room = { ...request, workspaceId: HyperCloudId, roomId: HyperCloudId };
const run = { ...request, workspaceId: HyperCloudId, runId: HyperCloudId };
export const HyperCloudWorkerStatus = z.enum(['awaiting_owner_approval', 'running', 'succeeded', 'failed', 'cancelled']);
export const HyperCloudWsRequest = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('auth'), token: z.string().min(1).max(8192) }),
  z.strictObject({ type: z.literal('subscribe'), ...room, afterSeq: HyperCloudSeq.default(0) }),
  z.strictObject({ type: z.literal('unsubscribe'), ...room }),
  z.strictObject({ type: z.literal('typing'), ...room, typing: z.boolean() }),
  z.strictObject({ type: z.literal('register_worker'), ...request, workerId: HyperCloudId }),
  z.strictObject({ type: z.literal('list_runs'), ...request, workspaceId: HyperCloudId }),
  z.strictObject({ type: z.literal('claim_run'), ...run, resumeLeaseToken: HyperCloudId.optional() }),
  z.strictObject({ type: z.literal('heartbeat'), ...run, leaseToken: HyperCloudId }),
  z.strictObject({
    type: z.literal('report_run'), ...run, leaseToken: HyperCloudId,
    status: HyperCloudWorkerStatus, progress: z.number().int().min(0).max(100).optional(),
    result: HyperCloudText.optional(),
  }),
]);

export const HyperCloudEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('message'), workspaceId: HyperCloudId, message: HyperCloudMessage }),
  z.object({ type: z.literal('run_status'), run: HyperCloudRun }),
  z.object({ type: z.literal('worker_run_status'), run: HyperCloudWorkerRun }),
  z.object({ type: z.literal('presence'), workspaceId: HyperCloudId, roomId: HyperCloudId, bots: z.array(HyperCloudContribution) }),
  z.object({ type: z.literal('schedule_fired'), workspaceId: HyperCloudId, scheduleId: HyperCloudId, runId: HyperCloudId }),
  z.object({ type: z.literal('rooms_changed'), workspaceId: HyperCloudId }),
  z.object({ type: z.literal('participants_changed'), workspaceId: HyperCloudId, roomId: HyperCloudId }),
  z.object({ type: z.literal('access_revoked'), workspaceId: HyperCloudId, roomId: HyperCloudId }),
  z.object({ type: z.literal('contacts_changed'), workspaceId: HyperCloudId }),
  z.object({ type: z.literal('project_contacts_changed'), workspaceId: HyperCloudId, projectId: HyperCloudId, roomId: HyperCloudId }),
  z.object({
    type: z.literal('project_membership_changed'), workspaceId: HyperCloudId, projectId: HyperCloudId,
    roomId: HyperCloudId, projectName: HyperCloudDisplayName, action: HyperCloudProjectMembershipAction,
  }),
  z.object({ type: z.literal('project_channel_changed'), workspaceId: HyperCloudId, projectId: HyperCloudId, roomId: HyperCloudId }),
  z.object({
    type: z.literal('project_kanban_updated'), workspaceId: HyperCloudId, projectId: HyperCloudId, roomId: HyperCloudId,
    viewId: z.string().min(1).max(128), rowId: z.string().min(1).max(128), taskTitle: z.string().min(1).max(240),
    kind: HyperCloudKanbanSyncKind, status: z.string().max(80).nullable(), assignees: z.array(HyperCloudKanbanAssignee),
    actorUserId: HyperCloudId, updatedAt: HyperCloudTimestamp,
  }),
  z.object({
    type: z.literal('message_reaction_changed'), workspaceId: HyperCloudId, roomId: HyperCloudId,
    seq: HyperCloudSeq, reactions: z.array(HyperCloudMessageReaction),
  }),
  z.object({ type: z.literal('typing'), workspaceId: HyperCloudId, roomId: HyperCloudId, userId: HyperCloudId, typing: z.boolean() }),
]);
export const HyperCloudError = z.object({ error: z.string() });
export const HyperCloudRestResponse = {
  reminder: hyperCloudReminder, reminders: hyperCloudReminderList,
  listRooms: z.array(HyperCloudRoom),
  members: z.array(z.object({ userId: HyperCloudId, name: z.string(), email: z.string() })),
  createRoom: HyperCloudRoom,
  room: HyperCloudRoomDetail,
  participant: HyperCloudParticipant,
  contribution: HyperCloudContribution,
  history: HyperCloudHistory,
  postMessage: HyperCloudPostedMessage,
  roomRuns: z.array(HyperCloudRun),
  listSchedules: z.array(HyperCloudSchedule),
  schedule: HyperCloudSchedule,
  runNow: HyperCloudWorkerRun,
  contacts: z.array(HyperCloudContact),
  contact: HyperCloudContact,
  projects: z.array(HyperCloudProjectChannel),
  project: HyperCloudProjectChannel,
  projectEnsure: z.object({ project: HyperCloudProjectChannel, room: HyperCloudRoomDetail }),
  projectReconcile: z.object({ project: HyperCloudProjectChannel, room: HyperCloudRoomDetail }),
  projectContacts: z.array(HyperCloudProjectContact),
  projectContactAdded: z.object({ contact: HyperCloudProjectContact, roomId: HyperCloudId }),
  projectContact: HyperCloudProjectContact,
  kanbanSync: z.object({ updated: z.boolean(), roomId: HyperCloudId, message: HyperCloudMessage.nullable() }),
  reactions: z.array(HyperCloudMessageReaction),
  error: HyperCloudError,
};
export const HyperCloudWsResponse = z.union([
  HyperCloudEvent,
  z.object({ type: z.literal('authenticated'), userId: HyperCloudId, expiresAt: HyperCloudTimestamp }),
  z.object({ type: z.literal('subscribed'), ...request, currentSeq: HyperCloudSeq }),
  z.object({ type: z.literal('unsubscribed'), ...request }),
  z.object({ type: z.literal('worker_registered'), ...request, workerId: HyperCloudId }),
  z.object({ type: z.literal('runs'), ...request, runs: z.array(HyperCloudWorkerRun) }),
  z.object({ type: z.literal('run_claimed'), ...request, grant: HyperCloudGrant }),
  z.object({ type: z.literal('lease_extended'), ...request, leaseUntil: HyperCloudTimestamp }),
  z.object({ type: z.literal('run_reported'), ...request, run: HyperCloudWorkerRun }),
  z.object({ type: z.literal('error'), requestId: HyperCloudRequestId.optional(), ...HyperCloudError.shape }),
]);

export type HyperCloudGrant = z.infer<typeof HyperCloudGrant>;
export type HyperCloudWsRequest = z.infer<typeof HyperCloudWsRequest>;
export type HyperCloudEvent = z.infer<typeof HyperCloudEvent>;
export type HyperCloudWsResponse = z.infer<typeof HyperCloudWsResponse>;
export type HyperCloudTrigger = z.infer<typeof HyperCloudTrigger>;
export type HyperCloudScheduleInput = z.infer<typeof HyperCloudScheduleInput>;
export type HyperCloudSchedulePatch = z.infer<typeof HyperCloudScheduleUpdate>;
export type HyperCloudRun = z.infer<typeof HyperCloudRun>;
export type HyperCloudRunStatus = z.infer<typeof HyperCloudRunStatus>;
export type HyperCloudWorkerRun = z.infer<typeof HyperCloudWorkerRun>;
export type HyperCloudMessage = z.infer<typeof HyperCloudMessage>;
export type HyperCloudContribution = z.infer<typeof HyperCloudContribution>;
