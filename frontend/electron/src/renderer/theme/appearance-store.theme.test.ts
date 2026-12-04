// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { THEME_HALVES_KEY, THEME_PREFERENCE_KEY } from './HyperThemeLibrary';

// Theme choices are saved through one path (appearance-store saveThemeSelection): a slow earlier save, e.g. a bot's,
// never lands on disk after a newer choice of the owner, and the preference and the light/dark mix change together.

vi.mock('@/i18n', () => ({ HYPER_OVERLAY_LOCALE_KEY: 'locale', resolveLocale: (language: string) => language, setLocale: vi.fn() }));
vi.mock('./theme', () => ({ applyTheme: vi.fn() }));
vi.mock('./HyperThemeLibrary', async original => ({ ...await original<typeof import('./HyperThemeLibrary')>(), applyThemePalette: vi.fn() }));
vi.mock('@/features/settings/workspace/hyper-theme', () => ({ isBuiltInTheme: () => true, loadCustomThemes: async () => [] }));
vi.mock('@/features/settings/workspace/google-fonts', () => ({ ensureGoogleFont: vi.fn() }));
vi.mock('@/features/settings/appearance/appearance-prefs', () => ({ loadAppearancePrefs: vi.fn() }));

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

async function setup(prefs: { update?: boolean; block: Promise<void> }) {
  const initial = { [THEME_PREFERENCE_KEY]: 'system', [THEME_HALVES_KEY]: '{"light":"light","dark":"dark"}' };
  const disk: Record<string, unknown> = { ...initial };
  const writes: string[] = [];
  let first = true;
  // The first write is slow (the bot's), every later one is quick (the owner's).
  const gate = async () => { if (first) { first = false; await prefs.block; } };
  vi.stubGlobal('hypertask', undefined);
  window.hypertask = { prefs: {
    getAll: async () => ({ ...initial }),
    set: async (key: string, value: unknown) => { await gate(); disk[key] = value; writes.push(`set ${key}`); },
    remove: async (key: string) => { await gate(); delete disk[key]; writes.push(`remove ${key}`); },
    ...(prefs.update && { update: async (changes: Record<string, string | null>) => {
      await gate();
      for (const [key, value] of Object.entries(changes)) { if (value === null) delete disk[key]; else disk[key] = value; }
      writes.push(`update ${Object.keys(changes).join(',')}`);
    } }),
  } } as never;
  // Fresh modules per test (the store keeps the selection it saves), all sharing this kv instance.
  const { loadKeyValueStorage } = await import('@/startup/kv');
  await loadKeyValueStorage();
  const store = await import('./appearance-store');
  const { hyperWindowBridgeDeps } = await import('@/features/hyper-window/HyperWindowBridge');
  return { ...store, disk, writes, deps: hyperWindowBridgeDeps('workspace', { accountId: () => 'acct', sessionId: '0f6a1b2c-3d4e-4f50-8a61-72b3c4d5e6f7' }) };
}

describe('theme persistence', () => {
  it.each([{ update: true }, { update: false }])('keeps the owner’s newer choice on disk when a bot’s save is slow (prefs.update: $update)', async ({ update }) => {
    let unblock!: () => void;
    const block = new Promise<void>(resolve => { unblock = resolve; });
    const { themeActions, useAppearanceStore, readThemeHalvesRaw, disk, deps } = await setup({ update, block });
    const { hyperWindowAnswer, hyperWindowThemes } = await import('@shared/HyperWindowBridgeHandler');
    const start = hyperWindowThemes(deps);
    const [botPick, ownerPick] = start.themes.filter(theme => theme.id !== 'default');
    const guard = { accountId: 'acct', workspaceId: 'workspace', sessionId: '0f6a1b2c-3d4e-4f50-8a61-72b3c4d5e6f7', expiresAt: Date.now() + 60_000 };
    const bot = hyperWindowAnswer({ type: 'set-theme', themeId: botPick.id, expect: start.state,
      theme: { label: botPick.label, modes: botPick.modes, builtIn: botPick.builtIn } }, deps, { guard });
    await Promise.resolve();
    // The owner picks another theme while the bot's save is still running.
    const owner = themeActions.setTheme(ownerPick.id);
    expect(useAppearanceStore.getState().themePreference).toBe(ownerPick.id);
    unblock();
    await Promise.all([bot, owner]);
    expect(disk[THEME_PREFERENCE_KEY]).toBe(ownerPick.id);
    expect(disk[THEME_HALVES_KEY]).toBeUndefined();
    expect(useAppearanceStore.getState().themePreference).toBe(ownerPick.id);
    expect(readThemeHalvesRaw()).toEqual({});
  });

  it('a light/dark half chosen after a whole theme is saved after it, with the preference, in one write', async () => {
    let unblock!: () => void;
    const block = new Promise<void>(resolve => { unblock = resolve; });
    const { themeActions, disk, writes } = await setup({ update: true, block });
    const whole = themeActions.setTheme('grove');
    const half = themeActions.setThemeHalf('dark', 'ocean');
    unblock();
    await Promise.all([whole, half]);
    expect(disk[THEME_PREFERENCE_KEY]).toBe('grove');
    expect(JSON.parse(String(disk[THEME_HALVES_KEY]))).toEqual({ dark: 'ocean' });
    expect(writes.every(write => write.startsWith('update '))).toBe(true);
  });
});
