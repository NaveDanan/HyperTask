import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import {
  HyperDesktopChannel,
  type HyperDesktopOpenMainTarget,
  type HyperDesktopOverlayBounds,
  type HyperDesktopOverlayDockRequest,
  type HyperDesktopOverlayDockResult,
  type HyperDesktopSettingsPatch,
  type HyperDesktopSettingsSnapshot,
} from '@shared/HyperDesktop';
import type { HyperTrustedWindowRegistry } from './HyperTrustedWindows';

const settingsPatchSchema = z.strictObject({
  autoStart: z.boolean().optional(),
  closeToTray: z.boolean().optional(),
  updateReleaseUri: z.string().max(2048).optional(),
  developerMode: z.boolean().optional(),
});

const overlayResizeSchema = z.strictObject({
  width: z.number().finite().positive().max(4096),
  height: z.number().finite().positive().max(4096),
});

const overlayDockSchema = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('docked'),
    width: z.number().finite().positive().max(4096),
    height: z.number().finite().positive().max(4096),
    inset: z.number().finite().min(0).max(64),
    instant: z.boolean().optional(),
  }),
  z.strictObject({
    state: z.literal('centered'),
    focus: z.boolean(),
    instant: z.boolean().optional(),
  }),
]);

const openMainSchema = z
  .strictObject({
    route: z.enum(['hyper-bots', 'settings']).optional(),
    roomId: z.string().min(1).max(128).optional(),
    settingsPage: z.string().min(1).max(128).optional(),
  })
  .optional();

export interface HyperDesktopIpcDeps {
  trustedWindows: HyperTrustedWindowRegistry;
  getSettings: () => Promise<HyperDesktopSettingsSnapshot> | HyperDesktopSettingsSnapshot;
  setSettings: (patch: HyperDesktopSettingsPatch) => Promise<HyperDesktopSettingsSnapshot>;
  setLocale: (locale: string) => void | Promise<void>;
  /** Main's copy of the saved app language, read synchronously while a window boots. */
  getSavedLocale?: () => string | null;
  resizeOverlay: (bounds: HyperDesktopOverlayBounds) => void | Promise<void>;
  dockOverlay: (request: HyperDesktopOverlayDockRequest) => Promise<HyperDesktopOverlayDockResult>;
  hideOverlay: () => void | Promise<void>;
  openMain: (target?: HyperDesktopOpenMainTarget) => void | Promise<void>;
}

const CHANNELS = [
  HyperDesktopChannel.GetSettings,
  HyperDesktopChannel.SetSettings,
  HyperDesktopChannel.SetLocale,
  HyperDesktopChannel.OverlayResize,
  HyperDesktopChannel.OverlayDock,
  HyperDesktopChannel.OverlayHide,
  HyperDesktopChannel.OverlayOpenMain,
] as const;

export function registerHyperDesktopIpc(deps: HyperDesktopIpcDeps): () => void {
  const assertTrusted = (event: IpcMainInvokeEvent) => {
    if (!deps.trustedWindows.isTrustedSender(event)) {
      throw new Error('Untrusted desktop caller refused.');
    }
  };

  ipcMain.handle(HyperDesktopChannel.GetSettings, async (event) => {
    assertTrusted(event);
    return await deps.getSettings();
  });

  ipcMain.handle(HyperDesktopChannel.SetSettings, async (event, rawPatch: unknown) => {
    assertTrusted(event);
    const parsed = settingsPatchSchema.safeParse(rawPatch);
    if (!parsed.success) {
      throw new Error(parsed.error.issues[0]?.message ?? 'Invalid desktop settings update.');
    }
    return await deps.setSettings(parsed.data);
  });

  ipcMain.handle(HyperDesktopChannel.SetLocale, async (event, locale: unknown) => {
    assertTrusted(event);
    if (typeof locale !== 'string' || !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(locale) || locale.length > 40) {
      throw new Error('Invalid desktop locale.');
    }
    await deps.setLocale(locale);
  });

  // Synchronous so a window can pick its language before its first paint. Untrusted callers get nothing.
  const onGetSavedLocale = (event: IpcMainEvent) => {
    let locale: string | null = null;
    try {
      if (deps.trustedWindows.isTrustedSender(event)) locale = deps.getSavedLocale?.() ?? null;
    } catch {
      locale = null;
    }
    event.returnValue = locale;
  };
  ipcMain.on(HyperDesktopChannel.GetSavedLocale, onGetSavedLocale);

  ipcMain.handle(HyperDesktopChannel.OverlayResize, async (event, rawBounds: unknown) => {
    assertTrusted(event);
    const parsed = overlayResizeSchema.safeParse(rawBounds);
    if (!parsed.success) {
      throw new Error(parsed.error.issues[0]?.message ?? 'Invalid overlay size.');
    }
    await deps.resizeOverlay(parsed.data);
  });

  ipcMain.handle(HyperDesktopChannel.OverlayDock, async (event, rawRequest: unknown) => {
    assertTrusted(event);
    const parsed = overlayDockSchema.safeParse(rawRequest);
    if (!parsed.success) {
      throw new Error(parsed.error.issues[0]?.message ?? 'Invalid overlay dock request.');
    }
    return await deps.dockOverlay(parsed.data);
  });

  ipcMain.handle(HyperDesktopChannel.OverlayHide, async (event) => {
    assertTrusted(event);
    await deps.hideOverlay();
  });

  ipcMain.handle(HyperDesktopChannel.OverlayOpenMain, async (event, rawTarget?: unknown) => {
    assertTrusted(event);
    const parsed = openMainSchema.safeParse(rawTarget);
    if (!parsed.success) {
      throw new Error(parsed.error.issues[0]?.message ?? 'Invalid main window target.');
    }
    await deps.openMain(parsed.data);
  });

  return () => {
    ipcMain.removeListener(HyperDesktopChannel.GetSavedLocale, onGetSavedLocale);
    for (const channel of CHANNELS) {
      ipcMain.removeHandler(channel);
    }
  };
}
