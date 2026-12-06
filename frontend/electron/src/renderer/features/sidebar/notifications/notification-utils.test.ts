import { describe, expect, it } from 'vitest';
import { UserDateFormatPB, UserTimeFormatPB } from '@shared/protobuf/hyper-user/date_time_pb';
import { tr, useI18nStore } from '@/i18n';
import { missingHyperTranslationKeys, withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { formatReminderMention, formatReminderTimestamp } from './notification-utils';

const now = new Date(2024, 2, 20, 12, 0);
const lastWeek = new Date(2024, 2, 5, 9, 30).getTime();

describe('notification reminder text', () => {
  it('formats the timestamp in the language it is rendered in', async () => {
    const english = formatReminderTimestamp(lastWeek, UserDateFormatPB.Friendly, UserTimeFormatPB.TwentyFourHour, now);
    expect(english).toBe('Mar 05, 2024');
    await withHyperTestLocale('he', () => {
      const locale = useI18nStore.getState().locale;
      const hebrew = formatReminderTimestamp(lastWeek, UserDateFormatPB.Friendly, UserTimeFormatPB.TwentyFourHour, now, locale);
      expect(hebrew).toMatch(/מרץ/);
      expect(hebrew).not.toBe(english);
      expect(formatReminderTimestamp(now.getTime() - 5 * 60_000, UserDateFormatPB.Friendly, UserTimeFormatPB.TwentyFourHour, now, locale))
        .toMatch(/דקות/);
    });
    // The same raw value formats in English again after switching back.
    expect(formatReminderTimestamp(lastWeek, UserDateFormatPB.Friendly, UserTimeFormatPB.TwentyFourHour, now)).toBe(english);
  });

  it('formats date mentions in the preview with the given language', () => {
    const mention = { date: new Date(2024, 2, 5, 9, 30).toISOString(), include_time: true };
    expect(formatReminderMention(mention, UserDateFormatPB.Friendly, UserTimeFormatPB.TwentyFourHour, 'en-US')).toBe('@Mar 05, 2024 09:30');
    expect(formatReminderMention(mention, UserDateFormatPB.Friendly, UserTimeFormatPB.TwentyFourHour, 'he')).toMatch(/^@.*מרץ.*09:30$/);
    expect(formatReminderMention({ date: 'nope' }, UserDateFormatPB.Friendly, UserTimeFormatPB.TwentyFourHour, 'he')).toBe('@');
  });

  it('has Hebrew for the notification tabs and empty states', async () => {
    const keys = ['tabs.inbox', 'tabs.unread', 'tabs.archived', 'empty.inbox.title', 'empty.inbox.description',
      'empty.unread.title', 'empty.unread.description', 'empty.archived.title', 'empty.archived.description']
      .map((key) => `hyperWorkspace.notifications.${key}`);
    expect(missingHyperTranslationKeys(keys)).toEqual([]);
    expect(tr('hyperWorkspace.notifications.tabs.inbox')).toBe('Inbox');
    expect(tr('hyperWorkspace.notifications.empty.inbox.title')).toBe('Inbox Zero!');
    await withHyperTestLocale('he', () => {
      expect(tr('hyperWorkspace.notifications.tabs.inbox')).toBe('נכנסות');
      expect(tr('hyperWorkspace.notifications.tabs.archived')).toBe('בארכיון');
      expect(tr('hyperWorkspace.notifications.empty.inbox.title')).toBe('אין התראות חדשות!');
    });
  });
});
