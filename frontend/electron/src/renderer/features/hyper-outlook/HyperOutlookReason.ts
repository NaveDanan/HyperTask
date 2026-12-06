import { HyperOutlookClosed } from '@shared/HyperOutlookPresence';

/** The stable reason the calendar keeps when Outlook reports no reason of its own. */
export const HyperOutlookUnavailable = 'Outlook unavailable';

const HyperOutlookReasonKeys: Record<string, string> = {
  [HyperOutlookClosed]: 'hyperOutlook.useHyperOutlookEvents.outlookClosed',
  [HyperOutlookUnavailable]: 'hyperOutlook.useHyperOutlookEvents.outlookUnavailable',
};

/** Outlook state keeps the stable English reason (main sends the same text); translate the known reasons only on screen. */
export function hyperOutlookReasonText(reason: string, translate: (key: string) => string): string {
  const key = HyperOutlookReasonKeys[reason];
  return key ? translate(key) : reason;
}
