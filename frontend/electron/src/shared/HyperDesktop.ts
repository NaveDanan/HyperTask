export const HYPER_DESKTOP_DEFAULT_HOTKEY = 'Control+Alt+Space';
export const HYPER_DESKTOP_HOTKEY_LABEL = 'Ctrl+Alt+Space';
export const HYPER_DESKTOP_AUTOSTART_ARG = '--hyper-autostart';

export const HyperDesktopChannel = {
  GetSettings: 'hyper-desktop:get-settings',
  SetSettings: 'hyper-desktop:set-settings',
  SetLocale: 'hyper-desktop:set-locale',
  /** Synchronous: main's copy of the saved app language, so a window with an empty renderer cache can boot in it. */
  GetSavedLocale: 'hyper-desktop:get-saved-locale',
  OverlayResize: 'hyper-desktop:overlay-resize',
  OverlayHide: 'hyper-desktop:overlay-hide',
  OverlayOpenMain: 'hyper-desktop:overlay-open-main',
  OverlayEvent: 'hyper-desktop:overlay-event',
  MainEvent: 'hyper-desktop:main-event',
  /** Main → every trusted window: the desktop settings changed (e.g. Developer mode), so open UI can update. */
  SettingsChanged: 'hyper-desktop:settings-changed',
} as const;

export interface HyperDesktopSettingsPatch {
  autoStart?: boolean;
  closeToTray?: boolean;
  updateReleaseUri?: string;
  developerMode?: boolean;
}

export interface HyperDesktopSettingsSnapshot {
  autoStart: boolean;
  closeToTray: boolean;
  autoStartSupported: boolean;
  autoStartApplied: boolean;
  hotkey: string;
  hotkeyRegistered: boolean;
  hotkeyError?: string;
  updateReleaseUri: string;
  /** Shows developer details, such as Hyper-Bot core tools in Bot settings. Default off; it never changes what bots may do. */
  developerMode: boolean;
}

export type HyperDesktopOverlayEvent =
  | { type: 'trigger'; source: 'hotkey' | 'tray' | 'ipc' }
  | { type: 'hidden' };

/** `view`: open a workspace page (viewId) in the main window, e.g. when a bot opens a page for the owner. */
export type HyperDesktopMainRoute = 'hyper-bots' | 'settings' | 'view';

/** Owner settings a bot changed in the core: the main window re-reads them (it caches them). The event carries no values. */
export type HyperDesktopSettingsScope = 'appearance' | 'notifications';

export type HyperDesktopMainEvent = {
  type: 'navigate';
  route: HyperDesktopMainRoute;
  roomId?: string;
  settingsPage?: string;
  viewId?: string;
} | { type: 'reload-settings'; scope: HyperDesktopSettingsScope };

export interface HyperDesktopOpenMainTarget {
  route?: HyperDesktopMainRoute;
  roomId?: string;
  settingsPage?: string;
  viewId?: string;
}

export interface HyperDesktopOverlayBounds {
  width: number;
  height: number;
}

export interface HyperDesktopApi {
  getSettings(): Promise<HyperDesktopSettingsSnapshot>;
  setSettings(patch: HyperDesktopSettingsPatch): Promise<HyperDesktopSettingsSnapshot>;
  setLocale?(locale: string): Promise<void>;
  /** Main's copy of the saved app language (null when none was saved yet). Optional: older preloads do not have it. */
  savedLocale?(): string | null;
  resizeOverlay(bounds: HyperDesktopOverlayBounds): Promise<void>;
  hideOverlay(): Promise<void>;
  openMain(target?: HyperDesktopOpenMainTarget): Promise<void>;
  onOverlayEvent(listener: (event: HyperDesktopOverlayEvent) => void): () => void;
  onMainEvent(listener: (event: HyperDesktopMainEvent) => void): () => void;
  /** Settings changed in main (from any window). Optional: older preloads do not have it. */
  onSettingsChanged?(listener: (snapshot: HyperDesktopSettingsSnapshot) => void): () => void;
  /** Main asks the main window about its tabs and theme (src/shared/HyperWindowBridge.ts). Optional: older preloads do not have it. */
  onWindowRequest?(listener: (message: import('./HyperWindowBridge').HyperWindowMessage) => void): () => void;
  replyWindowRequest?(envelope: import('./HyperWindowBridge').HyperWindowReplyEnvelope): Promise<void>;
}
