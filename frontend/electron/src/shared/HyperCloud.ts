import { z } from 'zod';
import { HyperCloudId, HyperCloudRest as R, HyperCloudSeq } from '../../../../hypercloud/server/src/HyperCloudProtocol';
import type { HyperCloudEvent, HyperCloudRestResponse } from '../../../../hypercloud/server/src/HyperCloudProtocol';

export * from '../../../../hypercloud/server/src/HyperCloudProtocol';

const workspace = { workspaceId: HyperCloudId };
const room = { ...workspace, roomId: HyperCloudId };
const schedule = { ...workspace, scheduleId: HyperCloudId };

export const HyperCloudAction = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('context') }),
  z.strictObject({ type: z.literal('rooms'), ...workspace }),
  z.strictObject({ type: z.literal('members'), ...workspace }),
  z.strictObject({ type: z.literal('createRoom'), ...workspace, input: R.createRoom }),
  z.strictObject({ type: z.literal('room'), ...room }),
  z.strictObject({ type: z.literal('addParticipant'), ...room, input: R.addParticipant }),
  z.strictObject({ type: z.literal('removeParticipant'), ...room, userId: HyperCloudId }),
  z.strictObject({ type: z.literal('contribute'), ...room, input: R.contribute }),
  z.strictObject({ type: z.literal('revoke'), ...room, contributionId: HyperCloudId }),
  z.strictObject({ type: z.literal('history'), ...room, beforeSeq: HyperCloudSeq.positive() }),
  z.strictObject({ type: z.literal('post'), ...room, input: R.sendMessage }),
  z.strictObject({ type: z.literal('runs'), ...room }),
  z.strictObject({ type: z.literal('subscribe'), ...room, afterSeq: HyperCloudSeq }),
  z.strictObject({ type: z.literal('unsubscribe'), ...room }),
  z.strictObject({ type: z.literal('schedules'), ...workspace }),
  z.strictObject({ type: z.literal('createSchedule'), ...workspace, input: R.createSchedule }),
  z.strictObject({ type: z.literal('updateSchedule'), ...schedule, input: R.updateSchedule }),
  z.strictObject({ type: z.literal('deleteSchedule'), ...schedule }),
  z.strictObject({ type: z.literal('runNow'), ...schedule, input: R.runNow }),
]);
export type HyperCloudAction = z.input<typeof HyperCloudAction>;
export type HyperCloudWorkspace = { id: string; name: string };
export type HyperCloudContext = {
  status: 'unavailable' | 'connecting' | 'connected' | 'offline';
  userId: string | null;
  workspaces: HyperCloudWorkspace[];
};
type Response<T extends keyof typeof HyperCloudRestResponse> = z.output<typeof HyperCloudRestResponse[T]>;
export interface HyperCloudResponses {
  context: HyperCloudContext;
  rooms: Response<'listRooms'>;
  members: Response<'members'>;
  createRoom: Response<'createRoom'>;
  room: Response<'room'>;
  addParticipant: Response<'participant'>;
  removeParticipant: void;
  contribute: Response<'contribution'>;
  revoke: void;
  history: Response<'history'>;
  post: Response<'postMessage'>;
  runs: Response<'roomRuns'>;
  subscribe: void;
  unsubscribe: void;
  schedules: Response<'listSchedules'>;
  createSchedule: Response<'schedule'>;
  updateSchedule: Response<'schedule'>;
  deleteSchedule: void;
  runNow: Response<'runNow'>;
}
export type HyperCloudDesktopEvent = HyperCloudEvent | { type: 'connection' } | { type: 'approvals_changed' } | { type: 'workspaces_changed' };
export interface HyperCloudApi {
  act<T extends HyperCloudAction>(action: T): Promise<HyperCloudResponses[T['type']]>;
  approvals(): Promise<import('./HyperBots').HyperBotsApproval[]>;
  onEvent(listener: (event: HyperCloudDesktopEvent) => void): () => void;
}
export const HyperCloudChannel = {
  Act: 'hypercloud:act', Approvals: 'hypercloud:approvals', Event: 'hypercloud:event',
} as const;
