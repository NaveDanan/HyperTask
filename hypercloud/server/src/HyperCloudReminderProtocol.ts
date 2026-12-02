import { z } from 'zod';

const referenceId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const instant = z.iso.datetime({ precision: 3 });
export const hyperReminderTimeZone = z.string().max(100).refine(value => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
});
export const hyperReminderTarget = z.strictObject({ viewId: referenceId, itemId: referenceId });
export const hyperReminderInput = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('message'), title: z.string().trim().min(1).max(500),
    dueAt: instant, timeZone: hyperReminderTimeZone, email: z.boolean(), target: z.null(),
  }),
  z.strictObject({
    kind: z.enum(['task', 'event']), title: z.string().trim().min(1).max(500),
    dueAt: instant, timeZone: hyperReminderTimeZone, email: z.boolean(), target: hyperReminderTarget,
  }),
]);

export const hyperCloudReminderRevision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const hyperCloudReminderChange = z.strictObject({
  id: z.uuid(), revision: hyperCloudReminderRevision, deleted: z.boolean(), input: hyperReminderInput,
});
export const hyperCloudReminder = hyperCloudReminderChange.extend({
  createdAt: instant,
  updatedAt: instant,
  emailedAt: instant.nullable(),
  emailUncertain: z.boolean(),
});
export const hyperCloudReminderList = z.strictObject({
  emailAvailable: z.boolean(),
  reminders: z.array(hyperCloudReminder),
});
export type HyperCloudReminder = z.infer<typeof hyperCloudReminder>;
export type HyperCloudReminderChange = z.infer<typeof hyperCloudReminderChange>;
export type HyperReminderInput = z.infer<typeof hyperReminderInput>;
export type HyperReminderTarget = z.infer<typeof hyperReminderTarget>;

export function hyperReminderLink(workspaceId: string, target: HyperReminderTarget): string {
  const params = new URLSearchParams({ workspace: workspaceId, view: target.viewId, item: target.itemId });
  return 'hypertask-flutter://reminder?' + params;
}
