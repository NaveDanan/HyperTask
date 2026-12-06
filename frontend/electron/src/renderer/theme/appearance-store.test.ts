// @vitest-environment happy-dom
import { create } from '@bufbuild/protobuf';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppearanceSettingsPBSchema, DateTimeSettingsPBSchema, ThemeModePB, type AppearanceSettingsPB } from '@shared/protobuf/hyper-user/user_setting_pb';
import { UserDateFormatPB } from '@shared/protobuf/hyper-user/date_time_pb';

const core = vi.hoisted(() => ({ appearance: null as unknown, dateTimeFails: false, writes: [] as unknown[] }));
vi.mock('@/backend/events', () => ({
  UserEventGetAppearanceSetting: vi.fn(async () => ({ ok: true, value: core.appearance })),
  UserEventGetDateTimeSettings: vi.fn(async () => core.dateTimeFails ? { ok: false, error: { msg: 'lost' } } : { ok: true, value: { dateFormat: 3 } }),
  UserEventSetAppearanceSetting: vi.fn(async (pb: unknown) => { core.writes.push(pb); return { ok: true, value: undefined }; }),
  UserEventSetDateTimeSettings: vi.fn(async () => ({ ok: true, value: undefined })),
}));
import { HYPER_OVERLAY_LOCALE_KEY, setLocale, useI18nStore } from '@/i18n';
vi.mock('@/startup/kv', () => ({ KVKeys: {}, KeyValueStorage: { get: () => null, set: async () => {}, getJson: () => null } }));
vi.mock('./theme', () => ({ applyTheme: vi.fn() }));
vi.mock('@/features/settings/workspace/hyper-theme', () => ({ isBuiltInTheme: () => true, loadCustomThemes: async () => [] }));
vi.mock('@/features/settings/workspace/google-fonts', () => ({ ensureGoogleFont: vi.fn() }));
vi.mock('@/features/settings/appearance/appearance-prefs', () => ({ loadAppearancePrefs: vi.fn() }));
const { appearanceActions, loadAppearance, reloadAppearance, useAppearanceStore } = await import('./appearance-store');

beforeEach(async () => {
  core.writes.length = 0;
  core.dateTimeFails = false;
  localStorage.clear();
  await setLocale('en-US');
});

afterEach(() => vi.unstubAllGlobals());

describe('appearance language', () => {
  it('saves the protobuf used on the next launch and caches the locale for the overlay', async () => {
    const setTrayLocale = vi.fn(async () => {});
    vi.stubGlobal('hypertask', { desktop: { setLocale: setTrayLocale } });
    await appearanceActions.setLocale('he');
    expect(setTrayLocale).toHaveBeenCalledExactlyOnceWith('he');
    expect(core.writes).toHaveLength(1);
    expect(core.writes[0]).toMatchObject({
      locale: { languageCode: 'he', countryCode: '' },
      resetToDefault: false,
    });
    expect(localStorage.getItem(HYPER_OVERLAY_LOCALE_KEY)).toBe('he');
    expect(document.documentElement.lang).toBe('he');
    expect(document.documentElement.dir).toBe('rtl');

    core.appearance = core.writes[0];
    localStorage.clear();
    await setLocale('en-US');
    await loadAppearance();
    expect(setTrayLocale).toHaveBeenCalledTimes(2);
    expect(setTrayLocale).toHaveBeenLastCalledWith('he');
    expect(useI18nStore.getState().locale).toBe('he');
    expect(localStorage.getItem(HYPER_OVERLAY_LOCALE_KEY)).toBe('he');
  });

  it('keeps the newest selection when writes overlap', async () => {
    await Promise.all([appearanceActions.setLocale('he'), appearanceActions.setLocale('en-US')]);
    expect(core.writes).toHaveLength(2);
    expect(core.writes.at(-1)).toMatchObject({ locale: { languageCode: 'en', countryCode: 'US' } });
    expect(localStorage.getItem(HYPER_OVERLAY_LOCALE_KEY)).toBe('en-US');
    expect(document.documentElement.dir).toBe('ltr');
  });
});

describe('appearance reload after a bot change', () => {
  it('refreshes the appearance even when the date/time read fails, so a later font change keeps the bot’s theme mode', async () => {
    useAppearanceStore.setState({
      appearance: create(AppearanceSettingsPBSchema, { themeMode: ThemeModePB.Light, font: '' }),
      dateTime: create(DateTimeSettingsPBSchema, { dateFormat: UserDateFormatPB.Friendly }),
    });
    // A bot switched to dark mode in the core; the window re-reads, but the date/time read fails.
    core.appearance = create(AppearanceSettingsPBSchema, { themeMode: ThemeModePB.Dark, font: '' });
    core.dateTimeFails = true;
    await reloadAppearance();
    expect(useAppearanceStore.getState().dateTime.dateFormat).toBe(UserDateFormatPB.Friendly);
    await appearanceActions.setFontFamily('Inter');
    expect(core.writes).toHaveLength(1);
    expect(core.writes[0]).toMatchObject({ themeMode: ThemeModePB.Dark, font: 'Inter' } satisfies Partial<AppearanceSettingsPB>);
  });
});
