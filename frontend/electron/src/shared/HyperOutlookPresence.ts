export interface HyperOutlookPresenceState { installed: boolean; running: boolean; connected: boolean }
export const HyperOutlookClosed = 'Outlook is closed. Open Outlook to use your calendar and mail.';

/**
 * The connection reasons main and its Outlook host report, by stable code. Main sends the English text, which is the
 * code on the wire; the renderer shows it in the app's language (HyperOutlookReason). A reason may continue with
 * Outlook's or Windows' own diagnostic, which stays as reported.
 */
export const HYPER_OUTLOOK_REASONS = {
  closed: HyperOutlookClosed,
  required: 'Classic Outlook for Windows is required. Run HyperTask and Outlook as the same Windows user without elevation.',
  disconnected: 'Outlook disconnected. Open Outlook to reconnect.',
  connectionClosed: 'Outlook connection closed. Refresh to reconnect.',
  connectionStopped: 'Outlook connection has stopped.',
  invalidResponse: 'Outlook returned an invalid response. Refresh to reconnect.',
  timedOut: 'Outlook timed out. Refresh to check whether the change completed before retrying.',
  profileLoading: 'Outlook profile is still loading.',
  mailboxLost: 'Outlook mailbox access lost.',
  calendarUnavailable: 'Outlook calendar unavailable.',
} as const;
export type HyperOutlookReasonCode = keyof typeof HYPER_OUTLOOK_REASONS;
