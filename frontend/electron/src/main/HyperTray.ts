import { existsSync } from 'node:fs';
import path from 'node:path';
import { Menu, Tray, nativeImage, type MenuItemConstructorOptions, type NativeImage } from 'electron';
import { fromBinary } from '@bufbuild/protobuf';
import { HYPER_DESKTOP_HOTKEY_LABEL } from '@shared/HyperDesktop';
import { AppearanceSettingsPBSchema } from '@shared/protobuf/hyper-user/user_setting_pb';

export const HYPER_TRAY_LOCALE_CACHE = 'hyperDesktop.trayLocale';

const trayLabels = {
  'en-US': {
    askVoice: 'Ask Hyper-Bot', show: 'Show HyperTask', hide: 'Hide HyperTask',
    settings: 'Settings', updates: 'Check for updates', quit: 'Quit HyperTask',
  },
  he: {
    askVoice: 'לשאול את Hyper-Bot', show: 'הצגת HyperTask', hide: 'הסתרת HyperTask',
    settings: 'הגדרות', updates: 'בדיקת עדכונים', quit: 'יציאה מ-HyperTask',
  },
};

export interface HyperTrayLike {
  setToolTip(toolTip: string): void;
  setContextMenu(menu: Menu | null): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  isDestroyed?(): boolean;
  destroy(): void;
}

export interface HyperTrayDeps {
  appRoot: string;
  platform?: NodeJS.Platform;
  hotkeyLabel?: string;
  isMainVisible: () => boolean;
  onAskVoice: () => void;
  onShowMain: () => void;
  onHideMain: () => void;
  onOpenSettings: () => void;
  onCheckForUpdates?: () => void;
  onQuit: () => void;
  createTray?: (icon: NativeImage | string) => HyperTrayLike;
  buildMenu?: (template: MenuItemConstructorOptions[]) => Menu;
  createImageFromPath?: (filePath: string) => NativeImage;
  createEmptyImage?: () => NativeImage;
  exists?: (filePath: string) => boolean;
}

type HyperCoreRequest = (event: string, payload: Uint8Array) => Promise<{ status: number; payload: Uint8Array }>;

/** Reads the core's saved app language (the appearance setting the Language pickers write); null when signed out. */
export async function hyperReadCoreAppearanceLocale(request: HyperCoreRequest): Promise<string | null> {
  const reply = await request('GetAppearanceSetting', new Uint8Array());
  if (reply.status !== 0) return null;
  try {
    const locale = fromBinary(AppearanceSettingsPBSchema, reply.payload).locale;
    if (!locale?.languageCode) return null;
    return locale.countryCode ? `${locale.languageCode}-${locale.countryCode}` : locale.languageCode;
  } catch {
    return null;
  }
}

/**
 * The tray's language before its first menu is built: main's saved copy, or else (first start after an upgrade) the
 * core's appearance setting, waited for at most timeoutMs so a slow or signed-out core never keeps the tray away.
 */
export async function resolveHyperTrayLocale({
  cached,
  readCore,
  timeoutMs = 3000,
}: {
  cached: unknown;
  readCore: () => Promise<string | null>;
  timeoutMs?: number;
}): Promise<string | null> {
  if (typeof cached === 'string' && cached) return cached;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      readCore().catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Resolves the best tray icon path available for the current platform. */
export function resolveHyperTrayIconPath(
  appRoot: string,
  platform: NodeJS.Platform,
  exists: (filePath: string) => boolean = existsSync,
): string | null {
  const candidates =
    platform === 'win32'
      ? [
          path.join(appRoot, 'resources/hypertask.ico'),
          path.join(appRoot, 'out/renderer/favicon.png'),
          path.join(appRoot, 'src/renderer/public/favicon.png'),
        ]
      : [
          path.join(appRoot, 'resources/hypertask.png'),
          path.join(appRoot, 'out/renderer/favicon.png'),
          path.join(appRoot, 'src/renderer/public/favicon.png'),
          path.join(appRoot, 'resources/hypertask.ico'),
        ];
  return candidates.find((candidate) => exists(candidate)) ?? null;
}

/** Manages the HyperTask system tray icon, tooltip, left-click restore, and context menu. */
export class HyperTray {
  private tray: HyperTrayLike | null = null;
  private locale: keyof typeof trayLabels = 'en-US';
  private readonly platform: NodeJS.Platform;
  private readonly hotkeyLabel: string;
  private readonly createTrayImpl: (icon: NativeImage | string) => HyperTrayLike;
  private readonly buildMenuImpl: (template: MenuItemConstructorOptions[]) => Menu;
  private readonly createImageFromPathImpl: (filePath: string) => NativeImage;
  private readonly createEmptyImageImpl: () => NativeImage;
  private readonly existsImpl: (filePath: string) => boolean;

  constructor(private readonly deps: HyperTrayDeps) {
    this.platform = deps.platform ?? process.platform;
    this.hotkeyLabel = deps.hotkeyLabel ?? HYPER_DESKTOP_HOTKEY_LABEL;
    this.createTrayImpl = deps.createTray ?? ((icon) => new Tray(icon));
    this.buildMenuImpl = deps.buildMenu ?? ((template) => Menu.buildFromTemplate(template));
    this.createImageFromPathImpl = deps.createImageFromPath ?? ((filePath) => nativeImage.createFromPath(filePath));
    this.createEmptyImageImpl = deps.createEmptyImage ?? (() => nativeImage.createEmpty());
    this.existsImpl = deps.exists ?? existsSync;
  }

  private loadIcon(): NativeImage {
    const iconPath = resolveHyperTrayIconPath(this.deps.appRoot, this.platform, this.existsImpl);
    if (!iconPath) return this.createEmptyImageImpl();
    let image = this.createImageFromPathImpl(iconPath);
    if (this.platform === 'darwin' && !image.isEmpty?.()) {
      image = image.resize({ width: 18, height: 18 });
    } else if (this.platform === 'linux' && !image.isEmpty?.()) {
      image = image.resize({ width: 22, height: 22 });
    }
    return image;
  }

  setLocale(locale: string): void {
    const next = /^he(?:-|$)/i.test(locale) ? 'he' : 'en-US';
    if (this.locale === next) return;
    this.locale = next;
    this.refreshMenu();
  }

  buildTemplate(): MenuItemConstructorOptions[] {
    const labels = trayLabels[this.locale];
    const hotkey = this.locale === 'he' ? `\u2066${this.hotkeyLabel}\u2069` : this.hotkeyLabel;
    const visible = this.deps.isMainVisible();
    return [
      {
        label: `${labels.askVoice} (${hotkey})`,
        click: () => this.deps.onAskVoice(),
      },
      {
        label: visible ? labels.hide : labels.show,
        click: () => (visible ? this.deps.onHideMain() : this.deps.onShowMain()),
      },
      {
        label: labels.settings,
        click: () => this.deps.onOpenSettings(),
      },
      ...(this.deps.onCheckForUpdates
        ? [
            {
              label: labels.updates,
              click: () => this.deps.onCheckForUpdates?.(),
            },
          ]
        : []),
      { type: 'separator' },
      {
        label: labels.quit,
        click: () => this.deps.onQuit(),
      },
    ];
  }

  init(): void {
    if (this.tray) return;
    const tray = this.createTrayImpl(this.loadIcon());
    tray.setToolTip('HyperTask');
    tray.on('click', () => this.deps.onShowMain());
    tray.on('double-click', () => this.deps.onShowMain());
    tray.on('right-click', () => this.refreshMenu());
    this.tray = tray;
    this.refreshMenu();
  }

  refreshMenu(): void {
    if (!this.tray || this.tray.isDestroyed?.()) return;
    this.tray.setContextMenu(this.buildMenuImpl(this.buildTemplate()));
  }

  dispose(): void {
    if (!this.tray) return;
    const current = this.tray;
    this.tray = null;
    try {
      if (!current.isDestroyed?.()) current.destroy();
    } catch {
      /* Ignore tray teardown errors during app shutdown. */
    }
  }
}
