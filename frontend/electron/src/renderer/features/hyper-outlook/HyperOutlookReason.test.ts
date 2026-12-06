import { expect, it } from 'vitest';
import { tr } from '@/i18n';
import { missingHyperTranslationKeys, withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { HYPER_OUTLOOK_REASONS } from '@shared/HyperOutlookPresence';
import { hyperOutlookReasonText } from './HyperOutlookReason';

it('translates main’s known Outlook reasons, keeps Outlook’s own diagnostic, and leaves English and unknown text unchanged', async () => {
  const disconnected = HYPER_OUTLOOK_REASONS.disconnected + ' RPC_E_DISCONNECTED: The object invoked has disconnected from its clients.';
  // English shows main's text exactly.
  for (const reason of [...Object.values(HYPER_OUTLOOK_REASONS), disconnected]) expect(hyperOutlookReasonText(reason, tr)).toBe(reason);
  const hebrew = await withHyperTestLocale('he', () => ({
    timedOut: hyperOutlookReasonText(HYPER_OUTLOOK_REASONS.timedOut, tr),
    disconnected: hyperOutlookReasonText(disconnected, tr),
    unknown: hyperOutlookReasonText('Cannot complete the operation. You are not connected. (0x800CCC0E)', tr),
    missingKey: hyperOutlookReasonText(HYPER_OUTLOOK_REASONS.required, key => key),
    launchFailed: hyperOutlookReasonText('Could not open Outlook. Open it from the Start menu, then try again.', tr),
    missing: missingHyperTranslationKeys(Object.keys(HYPER_OUTLOOK_REASONS).map(code => 'hyperOutlook.reason.' + code)),
  }));
  expect(hebrew.timedOut).toBe('Outlook לא הגיב בזמן. יש לרענן ולבדוק אם השינוי הושלם לפני שמנסים שוב.');
  expect(hebrew.disconnected).toBe('החיבור ל-Outlook נותק. יש לפתוח את Outlook כדי להתחבר מחדש. RPC_E_DISCONNECTED: The object invoked has disconnected from its clients.');
  expect(hebrew.unknown).toBe('Cannot complete the operation. You are not connected. (0x800CCC0E)');
  expect(hebrew.missingKey).toBe(HYPER_OUTLOOK_REASONS.required);
  expect(hebrew.launchFailed).not.toContain('Could not open Outlook');
  expect(hebrew.missing).toEqual([]);
});
