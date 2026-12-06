import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
vi.mock('electron', () => ({ Tray: vi.fn(), Menu: { buildFromTemplate: vi.fn() }, nativeImage: { createFromPath: vi.fn(), createEmpty: vi.fn() } }));
import type { MenuItemConstructorOptions } from 'electron';
import { create, toBinary } from '@bufbuild/protobuf';
import { AppearanceSettingsPBSchema } from '@shared/protobuf/hyper-user/user_setting_pb';
import { HyperTray, hyperReadCoreAppearanceLocale, resolveHyperTrayIconPath, resolveHyperTrayLocale } from './HyperTray';

function createFakeTray() {
  const emitter = new EventEmitter();
  return Object.assign(emitter, {
    setToolTip: vi.fn(),
    setContextMenu: vi.fn(),
    isDestroyed: vi.fn(() => false),
    destroy: vi.fn(),
  });
}

describe('HyperTray', () => {
  it('resolves platform-appropriate tray icons', () => {
    const existing = new Set<string>([
      'C:\\app\\resources\\hypertask.ico',
      '/app/resources/hypertask.ico',
      '/app/out/renderer/favicon.png',
    ]);
    const exists = (p: string) => existing.has(p) || existing.has(p.replace(/\//g, '\\')) || existing.has(p.replace(/\\/g, '/'));
    expect(resolveHyperTrayIconPath('C:\\app', 'win32', exists)).toMatch(/hypertask\.ico$/);
    expect(resolveHyperTrayIconPath('/app', 'linux', exists)).toMatch(/favicon\.png$/);
  });

  it('creates tray menu with Ask Hyper-Bot, Show/Hide, Settings, and Quit actions', () => {
    const fakeTray = createFakeTray();
    let visible = false;
    let lastTemplate: MenuItemConstructorOptions[] = [];
    const callbacks = {
      onAskVoice: vi.fn(),
      onShowMain: vi.fn(() => {
        visible = true;
      }),
      onHideMain: vi.fn(() => {
        visible = false;
      }),
      onOpenSettings: vi.fn(),
      onQuit: vi.fn(),
    };
    const fakeImage = { isEmpty: () => false, resize: vi.fn(() => fakeImage) };
    const tray = new HyperTray({
      appRoot: '/app',
      platform: 'win32',
      isMainVisible: () => visible,
      ...callbacks,
      createTray: () => fakeTray,
      buildMenu: (template) => {
        lastTemplate = template;
        return { template } as never;
      },
      createImageFromPath: () => fakeImage as never,
      createEmptyImage: () => fakeImage as never,
      exists: () => true,
    });

    tray.init();
    expect(fakeTray.setToolTip).toHaveBeenCalledWith('HyperTask');
    expect(lastTemplate.map((item) => item.label ?? item.type)).toEqual([
      'Ask Hyper-Bot (Ctrl+Alt+Space)',
      'Show HyperTask',
      'Settings',
      'separator',
      'Quit HyperTask',
    ]);

    // Click triggers Show; menu refreshes to Hide.
    fakeTray.emit('click');
    expect(callbacks.onShowMain).toHaveBeenCalledTimes(1);
    tray.refreshMenu();
    expect(lastTemplate[1]?.label).toBe('Hide HyperTask');

    // Trigger each context menu item.
    lastTemplate[0]?.click?.({} as never, undefined, {} as never);
    expect(callbacks.onAskVoice).toHaveBeenCalledTimes(1);
    lastTemplate[1]?.click?.({} as never, undefined, {} as never);
    expect(callbacks.onHideMain).toHaveBeenCalledTimes(1);
    lastTemplate[2]?.click?.({} as never, undefined, {} as never);
    expect(callbacks.onOpenSettings).toHaveBeenCalledTimes(1);
    lastTemplate[4]?.click?.({} as never, undefined, {} as never);
    expect(callbacks.onQuit).toHaveBeenCalledTimes(1);

    tray.dispose();
    expect(fakeTray.destroy).toHaveBeenCalledTimes(1);
  });

  it('includes Check for updates action in tray menu when wired', () => {
    const fakeTray = createFakeTray();
    let lastTemplate: MenuItemConstructorOptions[] = [];
    const onCheckForUpdates = vi.fn();
    const fakeImage = { isEmpty: () => false, resize: vi.fn(() => fakeImage) };
    const tray = new HyperTray({
      appRoot: '/app',
      platform: 'win32',
      isMainVisible: () => true,
      onAskVoice: vi.fn(),
      onShowMain: vi.fn(),
      onHideMain: vi.fn(),
      onOpenSettings: vi.fn(),
      onCheckForUpdates,
      onQuit: vi.fn(),
      createTray: () => fakeTray,
      buildMenu: (template) => {
        lastTemplate = template;
        return { template } as never;
      },
      createImageFromPath: () => fakeImage as never,
      createEmptyImage: () => fakeImage as never,
      exists: () => true,
    });

    tray.init();
    expect(lastTemplate.map((item) => item.label ?? item.type)).toEqual([
      'Ask Hyper-Bot (Ctrl+Alt+Space)',
      'Hide HyperTask',
      'Settings',
      'Check for updates',
      'separator',
      'Quit HyperTask',
    ]);
    lastTemplate[3]?.click?.({} as never, undefined, {} as never);
    expect(onCheckForUpdates).toHaveBeenCalledTimes(1);

    tray.setLocale('he-IL');
    expect(lastTemplate.map(item => item.label ?? item.type)).toEqual([
      'לשאול את Hyper-Bot (\u2066Ctrl+Alt+Space\u2069)',
      'הסתרת HyperTask',
      'הגדרות',
      'בדיקת עדכונים',
      'separator',
      'יציאה מ-HyperTask',
    ]);
    tray.setLocale('en-US');
    expect(lastTemplate[2]?.label).toBe('Settings');
    tray.dispose();
  });

  it('builds its first menu in the core’s saved language when main has no saved copy yet', async () => {
    const payload = toBinary(AppearanceSettingsPBSchema, create(AppearanceSettingsPBSchema, { locale: { languageCode: 'he', countryCode: 'IL' } }));
    const request = vi.fn(async () => ({ status: 0, payload }));
    const locale = await resolveHyperTrayLocale({ cached: undefined, readCore: () => hyperReadCoreAppearanceLocale(request) });
    expect(request).toHaveBeenCalledWith('GetAppearanceSetting', expect.any(Uint8Array));
    expect(locale).toBe('he-IL');
    // A saved copy wins without asking the core; a signed-out or slow core leaves the default.
    expect(await resolveHyperTrayLocale({ cached: 'en-US', readCore: request as never })).toBe('en-US');
    expect(request).toHaveBeenCalledTimes(1);
    expect(await hyperReadCoreAppearanceLocale(async () => ({ status: 1, payload: new Uint8Array() }))).toBeNull();
    expect(await resolveHyperTrayLocale({ cached: null, readCore: () => new Promise(() => {}), timeoutMs: 5 })).toBeNull();

    const templates: MenuItemConstructorOptions[][] = [];
    const fakeImage = { isEmpty: () => false, resize: vi.fn(() => fakeImage) };
    const tray = new HyperTray({
      appRoot: '/app', platform: 'win32', isMainVisible: () => false,
      onAskVoice: vi.fn(), onShowMain: vi.fn(), onHideMain: vi.fn(), onOpenSettings: vi.fn(), onQuit: vi.fn(),
      createTray: () => createFakeTray(),
      buildMenu: (template) => { templates.push(template); return { template } as never; },
      createImageFromPath: () => fakeImage as never, createEmptyImage: () => fakeImage as never, exists: () => true,
    });
    tray.setLocale(locale!);
    tray.init();
    expect(templates).toHaveLength(1);
    expect(templates[0]?.[2]?.label).toBe('הגדרות');
    tray.dispose();
  });
});
