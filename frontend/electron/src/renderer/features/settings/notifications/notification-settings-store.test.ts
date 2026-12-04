import { beforeEach, describe, expect, it, vi } from 'vitest';

const core = vi.hoisted(() => ({ enabled: true, sets: [] as boolean[] }));
const kv = vi.hoisted(() => new Map<string, string>());
vi.mock('@/backend/events', () => ({
  UserEventGetNotificationSettings: vi.fn(async () => ({ ok: true, value: { notificationsEnabled: core.enabled } })),
  UserEventSetNotificationSettings: vi.fn(async ({ notificationsEnabled }: { notificationsEnabled: boolean }) => {
    core.sets.push(notificationsEnabled); core.enabled = notificationsEnabled; return { ok: true, value: undefined };
  }),
}));
vi.mock('@/startup/kv', () => ({
  KeyValueStorage: { get: (key: string) => kv.get(key) ?? null, set: async (key: string, value: string) => { kv.set(key, value); } },
}));
const { initNotificationSettings, notificationSettingsActions, useNotificationSettingsStore, SHOW_NOTIFICATION_ICON_KEY } = await import('./notification-settings-store');

describe('notification settings', () => {
  beforeEach(() => { core.enabled = true; core.sets = []; kv.clear(); });

  it('saves the icon toggle on its own, never writing an older notifications value back to the core', async () => {
    await initNotificationSettings(true);
    expect(useNotificationSettingsStore.getState()).toMatchObject({ isNotificationsEnabled: true, isShowNotificationsIconEnabled: true });
    // A bot turns notifications off in the core; the window has not re-read them yet.
    core.enabled = false;
    await notificationSettingsActions.toggleShowNotificationIconEnabled();
    expect(kv.get(SHOW_NOTIFICATION_ICON_KEY)).toBe('false');
    expect(core.sets).toEqual([]);
    expect(core.enabled).toBe(false);
  });

  it('saves the notifications switch without touching the icon preference', async () => {
    kv.set(SHOW_NOTIFICATION_ICON_KEY, 'false');
    await initNotificationSettings(true);
    await notificationSettingsActions.toggleNotificationsEnabled();
    expect(core.sets).toEqual([false]);
    expect(kv.get(SHOW_NOTIFICATION_ICON_KEY)).toBe('false');
  });
});
