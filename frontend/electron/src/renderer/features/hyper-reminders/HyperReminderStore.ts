import { create } from 'zustand';
import type { HyperReminder, HyperReminderEmail, HyperReminderTarget } from '@shared/HyperReminders';

export type HyperReminderDraft =
  | { kind: 'message'; title: string; existing?: HyperReminder; target: null }
  | { kind: 'task' | 'event'; title: string; existing?: HyperReminder; target: HyperReminderTarget; eventStart?: Date; eventTimeZone?: string };

export const useHyperReminderStore = create<{
  workspaceId: string | null;
  reminders: HyperReminder[];
  email: HyperReminderEmail;
  failed: boolean;
  showPanel: boolean;
  draft: HyperReminderDraft | null;
  /** The user's 12-hour time setting, mirrored by the host so entry points don't load the appearance store. */
  hour12: boolean;
}>(() => ({ workspaceId: null, reminders: [], email: 'checking', failed: false, draft: null, showPanel: false, hour12: false }));
