import { HYPER_OUTLOOK_REASONS, HyperOutlookClosed, type HyperOutlookReasonCode } from '@shared/HyperOutlookPresence';

/** The stable reason the calendar keeps when Outlook reports no reason of its own. */
export const HyperOutlookUnavailable = 'Outlook unavailable';

const HyperOutlookReasonKeys: Record<string, string> = {
  [HyperOutlookClosed]: 'hyperOutlook.useHyperOutlookEvents.outlookClosed',
  [HyperOutlookUnavailable]: 'hyperOutlook.useHyperOutlookEvents.outlookUnavailable',
  // Main's launch failure (HyperOutlookPresenceWindows), returned as an unsuccessful IPC result.
  'Could not open Outlook. Open it from the Start menu, then try again.': 'hyperOutlook.presenceNotice.couldNotOpenOutlookOpenIt',
};

/**
 * Outlook state keeps the stable English reason (main sends the same text); translate the known reasons only on screen.
 * A known reason followed by Outlook's or Windows' own diagnostic is translated and keeps the diagnostic as reported.
 * Unknown text, and any reason whose key is missing, is shown unchanged.
 */
export function hyperOutlookReasonText(reason: string, translate: (key: string) => string): string {
  const key = HyperOutlookReasonKeys[reason];
  if (key) return translate(key);
  for (const code of Object.keys(HYPER_OUTLOOK_REASONS) as HyperOutlookReasonCode[]) {
    const text = HYPER_OUTLOOK_REASONS[code];
    if (!reason.startsWith(text)) continue;
    const codeKey = 'hyperOutlook.reason.' + code;
    const translated = translate(codeKey);
    if (translated === codeKey) return reason;
    const rest = reason.slice(text.length).trim();
    return rest ? translated + ' ' + rest : translated;
  }
  return reason;
}
