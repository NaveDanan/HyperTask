import { z } from 'zod';
import {
  hyperReminderInput, hyperReminderTarget, type HyperReminderTarget,
} from '../../../../hypercloud/server/src/HyperCloudReminderProtocol';

export { hyperReminderInput, hyperReminderLink, type HyperReminderInput, type HyperReminderTarget } from '../../../../hypercloud/server/src/HyperCloudReminderProtocol';

export const hyperReminderWorkspace = z.uuid();
export const hyperReminderState = z.enum(['pending', 'fired', 'dismissed', 'snoozed']);
export const hyperReminderEmail = z.enum(['available', 'sign_in', 'unavailable', 'offline', 'checking']);
export const hyperReminderRecord = z.strictObject({
  id: z.uuid(), workspaceId: hyperReminderWorkspace, input: hyperReminderInput, revision: z.number().int().positive(),
  createdAt: z.iso.datetime({ precision: 3 }), updatedAt: z.iso.datetime({ precision: 3 }),
  state: hyperReminderState, missed: z.boolean(),
  emailedAt: z.iso.datetime({ precision: 3 }).nullable(), emailUncertain: z.boolean(),
});
export type HyperReminder = z.infer<typeof hyperReminderRecord> & { emailSyncPending: boolean };
export type HyperReminderEmail = z.infer<typeof hyperReminderEmail>;

export const hyperReminderCommand = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('save'), id: z.uuid().optional(), input: hyperReminderInput }),
  z.strictObject({ type: z.literal('delete'), id: z.uuid() }),
  z.strictObject({ type: z.literal('dismiss'), id: z.uuid(), firedRevision: z.number().int().positive().optional() }),
  z.strictObject({ type: z.literal('snooze'), id: z.uuid(), until: z.iso.datetime({ precision: 3 }).optional(),
    firedRevision: z.number().int().positive().optional() }),
]);
export type HyperReminderCommand = z.infer<typeof hyperReminderCommand>;
export interface HyperReminderDestination {
  workspaceId: string;
  target: HyperReminderTarget | null;
}

export function parseHyperReminderLink(url: URL): HyperReminderDestination | null {
  if (url.protocol !== 'hypertask-flutter:' || url.host !== 'reminder' || url.username || url.password ||
    url.hash || (url.pathname !== '' && url.pathname !== '/')) return null;
  const workspaceId = hyperReminderWorkspace.safeParse(url.searchParams.get('workspace'));
  const target = hyperReminderTarget.safeParse({ viewId: url.searchParams.get('view'), itemId: url.searchParams.get('item') });
  return workspaceId.success && target.success ? { workspaceId: workspaceId.data, target: target.data } : null;
}

export interface HyperRemindersSnapshot {
  reminders: HyperReminder[];
  email: HyperReminderEmail;
  fired: HyperReminder[];
  open: HyperReminderDestination | null;
  receipt: number;
}

/** 'changed': the reminder changed since the caller read it (a Hyper-Bot change approved against an older revision). */
export type HyperRemindersResult<T> = { ok: true; value: T } | { ok: false; code: 'unavailable' | 'invalid' | 'email_unavailable' | 'missing' | 'changed' };
export interface HyperRemindersApi {
  snapshot(workspaceId: string, locale: string): Promise<HyperRemindersResult<HyperRemindersSnapshot>>;
  act(workspaceId: string, command: HyperReminderCommand): Promise<HyperRemindersResult<null>>;
  acknowledge(receipt: number): void;
  onChanged(listener: () => void): () => void;
}

export const HyperRemindersChannel = {
  Snapshot: 'hyper-reminders:snapshot',
  Act: 'hyper-reminders:act',
  Changed: 'hyper-reminders:changed',
  Acknowledge: 'hyper-reminders:acknowledge',
} as const;

export const hyperReminderSnoozeMs = 15 * 60_000;

type HyperReminderKind = 'message' | 'task' | 'event';
/**
 * The reminder protocol (shared with the cloud and its emails) needs a title. A task or event row without one is saved
 * under this stable English name, the same text saved before the language switch; the name shown follows the language.
 */
export const hyperReminderUntitled: Record<HyperReminderKind, string> = { message: 'Message', task: 'Task', event: 'Event' };
const hyperReminderUntitledHebrew: Record<HyperReminderKind, string> = { message: 'הודעה', task: 'משימה', event: 'אירוע' };

/** True for a saved fallback name, including the Hebrew one earlier builds saved. Typed messages are never fallbacks. */
export function hyperReminderHasFallbackTitle(input: { kind: HyperReminderKind; title: string }) {
  return input.kind !== 'message' && [hyperReminderUntitled[input.kind], hyperReminderUntitledHebrew[input.kind]].includes(input.title.trim());
}

/** The title to show: the saved one, or the kind's name in the given language for a saved fallback. */
export function hyperReminderShownTitle(input: { kind: HyperReminderKind; title: string }, kindName: (kind: HyperReminderKind) => string) {
  return hyperReminderHasFallbackTitle(input) ? kindName(input.kind) : input.title;
}

/** Main's kind names (it has no catalog): Hebrew or English. */
export const hyperReminderKindName = (kind: HyperReminderKind, locale: string) =>
  (/^he(?:-|$)/i.test(locale) ? hyperReminderUntitledHebrew : hyperReminderUntitled)[kind];

export function hyperReminderIsUpcoming(reminder: Pick<HyperReminder, 'state'>) {
  return reminder.state === 'pending' || reminder.state === 'snoozed';
}
