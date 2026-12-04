// @vitest-environment happy-dom
import { create } from '@bufbuild/protobuf';
import { describe, expect, it, vi } from 'vitest';
import { AppearanceSettingsPBSchema, DateTimeSettingsPBSchema, ThemeModePB, type AppearanceSettingsPB } from '@shared/protobuf/hyper-user/user_setting_pb';
import { UserDateFormatPB } from '@shared/protobuf/hyper-user/date_time_pb';

const core = vi.hoisted(() => ({ appearance: null as unknown, dateTimeFails: false, writes: [] as unknown[] }));
vi.mock('@/backend/events', () => ({
  UserEventGetAppearanceSetting: vi.fn(async () => ({ ok: true, value: core.appearance })),
  UserEventGetDateTimeSettings: vi.fn(async () => core.dateTimeFails ? { ok: false, error: { msg: 'lost' } } : { ok: true, value: { dateFormat: 3 } }),
  UserEventSetAppearanceSetting: vi.fn(async (pb: unknown) => { core.writes.push(pb); return { ok: true, value: undefined }; }),
  UserEventSetDateTimeSettings: vi.fn(async () => ({ ok: true, value: undefined })),
}));
vi.mock('@/i18n', () => ({ HYPER_OVERLAY_LOCALE_KEY: 'locale', resolveLocale: (language: string) => language, setLocale: vi.fn() }));
vi.mock('@/startup/kv', () => ({ KVKeys: {}, KeyValueStorage: { get: () => null, set: async () => {}, getJson: () => null } }));
vi.mock('./theme', () => ({ applyTheme: vi.fn() }));
vi.mock('@/features/settings/workspace/hyper-theme', () => ({ isBuiltInTheme: () => true, loadCustomThemes: async () => [] }));
vi.mock('@/features/settings/workspace/google-fonts', () => ({ ensureGoogleFont: vi.fn() }));
vi.mock('@/features/settings/appearance/appearance-prefs', () => ({ loadAppearancePrefs: vi.fn() }));
const { appearanceActions, reloadAppearance, useAppearanceStore } = await import('./appearance-store');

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
