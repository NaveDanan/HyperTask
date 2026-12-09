import path from 'node:path';
import {
  BrowserWindow,
  screen,
  systemPreferences,
  type BrowserWindowConstructorOptions,
  type Rectangle,
} from 'electron';
import {
  HYPER_DESKTOP_OVERLAY_SLIDE_MS,
  HyperDesktopChannel,
  type HyperDesktopOverlayBounds,
  type HyperDesktopOverlayDockRequest,
  type HyperDesktopOverlayDockResult,
  type HyperDesktopOverlayEvent,
} from '@shared/HyperDesktop';
import type { HyperTrustedWindows } from './HyperTrustedWindows';

export const HYPER_OVERLAY_DEFAULT_SIZE: HyperDesktopOverlayBounds = { width: 320, height: 320 };
const OVERLAY_MIN_WIDTH = 220;
const OVERLAY_MIN_HEIGHT = 220;
const OVERLAY_MAX_WIDTH = 640;
const OVERLAY_MAX_HEIGHT = 760;
const OVERLAY_EDGE_MARGIN = 24;
/** Gap between the docked pill and the work area's edges, so it sits just above a bottom taskbar. */
export const HYPER_OVERLAY_DOCK_MARGIN = 16;
/** How long the pill slides between the middle and the corner. */
export const HYPER_OVERLAY_SLIDE_MS = HYPER_DESKTOP_OVERLAY_SLIDE_MS;
const OVERLAY_SLIDE_FRAME_MS = 16;

export function clampOverlayBounds(workArea: Rectangle, requested: HyperDesktopOverlayBounds): Rectangle {
  const maxWidth = Math.max(OVERLAY_MIN_WIDTH, Math.min(OVERLAY_MAX_WIDTH, workArea.width - OVERLAY_EDGE_MARGIN * 2));
  const maxHeight = Math.max(OVERLAY_MIN_HEIGHT, Math.min(OVERLAY_MAX_HEIGHT, workArea.height - OVERLAY_EDGE_MARGIN * 2));
  const width = Math.min(maxWidth, Math.max(OVERLAY_MIN_WIDTH, Math.round(requested.width)));
  const height = Math.min(maxHeight, Math.max(OVERLAY_MIN_HEIGHT, Math.round(requested.height)));
  const bottomMargin = Math.min(72, Math.max(OVERLAY_EDGE_MARGIN, Math.round(workArea.height * 0.08)));
  const x = Math.round(workArea.x + (workArea.width - width) / 2);
  const idealY = workArea.y + workArea.height - height - bottomMargin;
  const y = Math.round(Math.max(workArea.y + OVERLAY_EDGE_MARGIN, Math.min(workArea.y + workArea.height - height - OVERLAY_EDGE_MARGIN, idealY)));
  return { x, y, width, height };
}

/** CSS `cubic-bezier(x1, y1, x2, y2)` as a function of time, so the window slide eases like the overlay's CSS. */
export function hyperCubicBezier(x1: number, y1: number, x2: number, y2: number): (time: number) => number {
  const curve = (a: number, b: number, t: number) => 3 * a * (1 - t) ** 2 * t + 3 * b * (1 - t) * t ** 2 + t ** 3;
  return (time) => {
    if (time <= 0) return 0;
    if (time >= 1) return 1;
    let low = 0;
    let high = 1;
    for (let step = 0; step < 24; step += 1) {
      const middle = (low + high) / 2;
      if (curve(x1, x2, middle) < time) low = middle;
      else high = middle;
    }
    return curve(y1, y2, (low + high) / 2);
  };
}

/** The overlay's ease-out: quick start, long gentle landing. The renderer's CSS uses the same curve. */
export const hyperOverlayEase = hyperCubicBezier(0.22, 1, 0.36, 1);

/** A `size` rectangle that shares `rect`'s bottom-right corner. */
export function hyperPillAtBottomRight(rect: Rectangle, size: HyperDesktopOverlayBounds): Rectangle {
  return {
    x: Math.round(rect.x + rect.width - size.width),
    y: Math.round(rect.y + rect.height - size.height),
    width: Math.round(size.width),
    height: Math.round(size.height),
  };
}

/**
 * Where the docked pill window rests: the bottom-right of the work area (so above a bottom taskbar and beside a side
 * one), with the visible pill `HYPER_OVERLAY_DOCK_MARGIN` from the edges. `inset` is the window's transparent margin.
 */
export function dockedOverlayBounds(workArea: Rectangle, pill: HyperDesktopOverlayBounds, inset = 0): Rectangle {
  const width = Math.round(Math.min(pill.width, workArea.width));
  const height = Math.round(Math.min(pill.height, workArea.height));
  const gap = Math.max(0, HYPER_OVERLAY_DOCK_MARGIN - inset);
  return {
    x: Math.round(Math.max(workArea.x, workArea.x + workArea.width - width - gap)),
    y: Math.round(Math.max(workArea.y, workArea.y + workArea.height - height - gap)),
    width,
    height,
  };
}

type HyperOverlayDockState = 'centered' | 'docking' | 'docked' | 'undocking';

export interface HyperVoiceOverlayWindowDeps {
  preloadPath: string;
  rendererHtmlPath: string;
  rendererUrl?: string;
  isPackaged: boolean;
  platform?: NodeJS.Platform;
  trustedWindows: Pick<HyperTrustedWindows, 'add' | 'remove'>;
  createBrowserWindow?: (options: BrowserWindowConstructorOptions) => BrowserWindow;
  getCursorWorkArea?: () => Rectangle;
  /** Work area of the display a window is on (the docked pill stays on the overlay's display). */
  getWorkAreaMatching?: (bounds: Rectangle) => Rectangle;
  /** The OS asks for less motion: the pill then moves without sliding. */
  prefersReducedMotion?: () => boolean;
  now?: () => number;
  askMicrophoneAccess?: () => Promise<boolean>;
}

/**
 * Owns the floating, frameless, transparent, always-on-top overlay BrowserWindow for the Hyper-Bot
 * spinning voice sphere and inline confirmation HUD. Pre-warmed and reused across triggers.
 * While Hyper-Bot works it can dock: the window shrinks to a pill and slides to the screen's bottom-right corner
 * without focus, then slides back. The renderer decides when; this class owns the bounds and the motion.
 */
export class HyperVoiceOverlayWindow {
  private win: BrowserWindow | null = null;
  private readyPromise: Promise<void> | null = null;
  private disposing = false;
  private currentSize: HyperDesktopOverlayBounds = { ...HYPER_OVERLAY_DEFAULT_SIZE };
  private activeWorkArea: Rectangle | null = null;
  private dockState: HyperOverlayDockState = 'centered';
  // The size main gave the pill. Read back on a scaled display, the window can report a pixel or two more.
  private pillSize: HyperDesktopOverlayBounds | null = null;
  private slide: { cancel: () => void } | null = null;

  private readonly platform: NodeJS.Platform;
  private readonly createBrowserWindow: (options: BrowserWindowConstructorOptions) => BrowserWindow;
  private readonly getCursorWorkArea: () => Rectangle;
  private readonly getWorkAreaMatching: (bounds: Rectangle) => Rectangle;
  private readonly prefersReducedMotion: () => boolean;
  private readonly now: () => number;
  private readonly askMicrophoneAccess: () => Promise<boolean>;

  constructor(private readonly deps: HyperVoiceOverlayWindowDeps) {
    this.platform = deps.platform ?? process.platform;
    this.createBrowserWindow = deps.createBrowserWindow ?? ((options) => new BrowserWindow(options));
    this.getCursorWorkArea =
      deps.getCursorWorkArea ??
      (() => {
        const point = screen.getCursorScreenPoint();
        return screen.getDisplayNearestPoint(point).workArea;
      });
    this.getWorkAreaMatching = deps.getWorkAreaMatching ?? ((bounds) => screen.getDisplayMatching(bounds).workArea);
    this.prefersReducedMotion =
      deps.prefersReducedMotion ??
      (() => {
        try {
          return systemPreferences.getAnimationSettings?.().prefersReducedMotion ?? false;
        } catch {
          return false;
        }
      });
    this.now = deps.now ?? (() => performance.now());
    this.askMicrophoneAccess =
      deps.askMicrophoneAccess ??
      (async () => {
        if (this.platform !== 'darwin') return true;
        if (typeof systemPreferences.getMediaAccessStatus === 'function') {
          if (systemPreferences.getMediaAccessStatus('microphone') === 'granted') return true;
        }
        if (typeof systemPreferences.askForMediaAccess === 'function') {
          return systemPreferences.askForMediaAccess('microphone').catch(() => false);
        }
        return true;
      });
  }

  get window(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed?.() ? this.win : null;
  }

  private overlayDevUrl(): string | null {
    if (this.deps.isPackaged || !this.deps.rendererUrl) return null;
    const sep = this.deps.rendererUrl.includes('?') ? '&' : '?';
    return `${this.deps.rendererUrl}${sep}mode=voice-overlay`;
  }

  private ensureCreated(): Promise<void> {
    if (this.win && !this.win.isDestroyed?.() && this.readyPromise) {
      return this.readyPromise;
    }
    const workArea = this.getCursorWorkArea();
    this.activeWorkArea = workArea;
    const initialBounds = clampOverlayBounds(workArea, this.currentSize);
    const win = this.createBrowserWindow({
      ...initialBounds,
      show: false,
      frame: false,
      transparent: true,
      thickFrame: false,
      hasShadow: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      backgroundColor: '#00000000',
      title: 'Hyper-Bot Voice',
      webPreferences: {
        preload: this.deps.preloadPath,
        contextIsolation: true,
        sandbox: false,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    win.setAlwaysOnTop?.(true, 'floating');
    win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    this.deps.trustedWindows.add(win);

    win.on('close', (event) => {
      if (!this.disposing) {
        event.preventDefault();
        this.hide();
      }
    });
    win.on('closed', () => {
      this.deps.trustedWindows.remove(win);
      if (this.win === win) {
        this.resetDock();
        this.win = null;
        this.readyPromise = null;
      }
    });

    win.webContents.setWindowOpenHandler?.(() => ({ action: 'deny' }));
    win.webContents.on?.('will-navigate', (event, url) => {
      if (url !== win.webContents.getURL?.()) event.preventDefault();
    });

    this.win = win;
    const devUrl = this.overlayDevUrl();
    this.readyPromise = (
      devUrl
        ? win.loadURL(devUrl)
        : win.loadFile(path.resolve(this.deps.rendererHtmlPath), { query: { mode: 'voice-overlay' } })
    ).catch((error) => {
      console.error('[hyper-desktop] failed to load voice overlay', error);
      throw error;
    });
    return this.readyPromise;
  }

  async prewarm(): Promise<void> {
    if (this.disposing) return;
    await this.ensureCreated().catch(() => undefined);
  }

  private sendEvent(event: HyperDesktopOverlayEvent): void {
    const win = this.window;
    if (!win || win.webContents.isDestroyed?.()) return;
    try {
      win.webContents.send(HyperDesktopChannel.OverlayEvent, event);
    } catch {
      /* Ignore delivery error if overlay is tearing down. */
    }
  }

  async trigger(source: 'hotkey' | 'tray' | 'ipc'): Promise<void> {
    if (this.disposing) return;
    await this.ensureCreated();
    const win = this.window;
    if (!win) return;
    if (this.platform === 'darwin') {
      void this.askMicrophoneAccess().catch(() => false);
    }
    const visible = win.isVisible?.() ?? false;
    if (!visible) {
      this.resetDock();
      const workArea = this.getCursorWorkArea();
      this.activeWorkArea = workArea;
      const bounds = clampOverlayBounds(workArea, this.currentSize);
      win.setBounds?.(bounds, false);
      win.setAlwaysOnTop?.(true, 'floating');
      win.show();
    }
    win.focus?.();
    this.sendEvent({ type: 'trigger', source });
  }

  resize(bounds: HyperDesktopOverlayBounds): void {
    this.currentSize = {
      width: Number.isFinite(bounds.width) ? bounds.width : this.currentSize.width,
      height: Number.isFinite(bounds.height) ? bounds.height : this.currentSize.height,
    };
    const win = this.window;
    // The pill owns the bounds while docked; the card size is kept for the way back.
    if (!win || this.dockState !== 'centered') return;
    const workArea = this.activeWorkArea ?? this.getCursorWorkArea();
    const next = clampOverlayBounds(workArea, this.currentSize);
    win.setBounds?.(next, false);
  }

  /**
   * `docked`: shrink to the pill around the card's bottom-right corner (the renderer has faded the card out, so the
   * resize shows nothing), give focus back to the app the owner was in, and slide to the corner of this display.
   * `centered`: slide the pill to the bottom-right corner of the normal bounds, where the card grows back from.
   * A new request redirects a running slide from wherever the window is; hide() cancels it.
   */
  async dock(request: HyperDesktopOverlayDockRequest): Promise<HyperDesktopOverlayDockResult> {
    const win = this.window;
    if (this.disposing || !win || !(win.isVisible?.() ?? false)) return { completed: false };
    this.slide?.cancel();
    const current = win.getBounds();

    if (request.state === 'docked') {
      const workArea = this.getWorkAreaMatching(current);
      this.activeWorkArea = workArea;
      const target = dockedOverlayBounds(workArea, request, request.inset);
      this.pillSize = { width: target.width, height: target.height };
      const from =
        this.dockState === 'centered'
          ? hyperPillAtBottomRight(current, target)
          : { x: current.x, y: current.y, width: target.width, height: target.height };
      this.dockState = 'docking';
      this.shrinkWithoutFocus(win, from);
      const completed = await this.slideTo(win, from, target, request.instant);
      if (completed) this.dockState = 'docked';
      return { completed };
    }

    if (this.dockState === 'centered') {
      if (request.focus) this.takeFocus(win);
      return { completed: true };
    }
    const workArea = this.activeWorkArea ?? this.getWorkAreaMatching(current);
    const size = this.pillSize ?? current;
    const from = { x: current.x, y: current.y, width: size.width, height: size.height };
    const target = hyperPillAtBottomRight(clampOverlayBounds(workArea, this.currentSize), size);
    this.dockState = 'undocking';
    const completed = await this.slideTo(win, from, target, request.instant);
    if (!completed) return { completed: false };
    this.dockState = 'centered';
    if (request.focus) this.takeFocus(win);
    return { completed: true };
  }

  private slideTo(win: BrowserWindow, from: Rectangle, to: Rectangle, instant = false): Promise<boolean> {
    const place = (x: number, y: number) =>
      win.setBounds({ x: Math.round(x), y: Math.round(y), width: to.width, height: to.height }, false);
    if (instant || this.prefersReducedMotion() || (from.x === to.x && from.y === to.y)) {
      place(to.x, to.y);
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const startedAt = this.now();
      let timer: ReturnType<typeof setTimeout> | null = null;
      const settle = (completed: boolean) => {
        if (timer) clearTimeout(timer);
        timer = null;
        if (this.slide === handle) this.slide = null;
        resolve(completed);
      };
      const handle = { cancel: () => settle(false) };
      // Moves a window of constant size once per frame: no per-frame resize, so the transparent window never flickers.
      const frame = () => {
        timer = null;
        if (this.slide !== handle) return;
        if (win.isDestroyed?.()) {
          settle(false);
          return;
        }
        const progress = Math.min(1, (this.now() - startedAt) / HYPER_OVERLAY_SLIDE_MS);
        const eased = hyperOverlayEase(progress);
        place(from.x + (to.x - from.x) * eased, from.y + (to.y - from.y) * eased);
        if (progress >= 1) settle(true);
        else timer = setTimeout(frame, OVERLAY_SLIDE_FRAME_MS);
      };
      this.slide = handle;
      frame();
    });
  }

  /**
   * Shrinks to the pill and hands keyboard focus back to the app the owner was using, so the docked pill never
   * interrupts typing. blur() activates the next window below in z-order; for an always-on-top window that is the
   * taskbar, so the overlay leaves the always-on-top band for that moment, where the owner's app is right below it.
   */
  private shrinkWithoutFocus(win: BrowserWindow, bounds: Rectangle): void {
    win.setBounds(bounds, false);
    if (!win.isFocused?.()) return;
    win.setAlwaysOnTop?.(false);
    win.blur?.();
    win.setAlwaysOnTop?.(true, 'floating');
  }

  private takeFocus(win: BrowserWindow): void {
    win.setAlwaysOnTop?.(true, 'floating');
    win.focus?.();
  }

  private resetDock(): void {
    this.slide?.cancel();
    this.slide = null;
    this.pillSize = null;
    this.dockState = 'centered';
  }

  hide(): void {
    this.resetDock();
    const win = this.window;
    if (!win) return;
    const wasVisible = win.isVisible?.() ?? true;
    win.hide?.();
    if (wasVisible) {
      this.sendEvent({ type: 'hidden' });
    }
  }

  dispose(): void {
    this.disposing = true;
    this.resetDock();
    const win = this.win;
    this.win = null;
    this.readyPromise = null;
    if (!win) return;
    this.deps.trustedWindows.remove(win);
    try {
      if (!win.isDestroyed?.()) win.destroy();
    } catch {
      /* Ignore teardown error on exit. */
    }
  }
}
