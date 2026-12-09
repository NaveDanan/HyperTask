import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('electron', () => ({
  BrowserWindow: vi.fn(),
  screen: { getCursorScreenPoint: vi.fn(), getDisplayNearestPoint: vi.fn() },
  systemPreferences: { getMediaAccessStatus: vi.fn(), askForMediaAccess: vi.fn() },
}));
import type { BrowserWindow, BrowserWindowConstructorOptions, Rectangle } from 'electron';
import { HyperDesktopChannel } from '@shared/HyperDesktop';
import { HyperTrustedWindows } from './HyperTrustedWindows';
import {
  HYPER_OVERLAY_DOCK_MARGIN,
  HYPER_OVERLAY_SLIDE_MS,
  HyperVoiceOverlayWindow,
  clampOverlayBounds,
  dockedOverlayBounds,
  hyperOverlayEase,
  hyperPillAtBottomRight,
} from './HyperVoiceOverlayWindow';

function createFakeWindow() {
  const emitter = new EventEmitter();
  let visible = false;
  let destroyed = false;
  let focused = false;
  let bounds: Rectangle = { x: 0, y: 0, width: 320, height: 320 };
  const webContents = Object.assign(new EventEmitter(), {
    mainFrame: {},
    isDestroyed: () => destroyed,
    send: vi.fn(),
    setWindowOpenHandler: vi.fn(),
    getURL: () => 'http://localhost:5173/?mode=voice-overlay',
  });
  return Object.assign(emitter, {
    webContents,
    setAlwaysOnTop: vi.fn(),
    setVisibleOnAllWorkspaces: vi.fn(),
    setBounds: vi.fn((next: Rectangle) => {
      bounds = { ...next };
    }),
    getBounds: vi.fn(() => ({ ...bounds })),
    show: vi.fn(() => {
      visible = true;
      focused = true;
    }),
    hide: vi.fn(() => {
      visible = false;
      focused = false;
    }),
    showInactive: vi.fn(() => {
      visible = true;
    }),
    focus: vi.fn(() => {
      focused = true;
    }),
    blur: vi.fn(() => {
      focused = false;
    }),
    isFocused: vi.fn(() => focused),
    isVisible: vi.fn(() => visible),
    isDestroyed: vi.fn(() => destroyed),
    loadURL: vi.fn(async () => undefined),
    loadFile: vi.fn(async () => undefined),
    destroy: vi.fn(() => {
      destroyed = true;
      emitter.emit('closed');
    }),
  });
}

describe('HyperVoiceOverlayWindow', () => {
  it('clamps overlay bounds cleanly inside small and normal display workAreas', () => {
    const workArea: Rectangle = { x: 1920, y: 0, width: 1920, height: 1040 };
    const compact = clampOverlayBounds(workArea, { width: 320, height: 320 });
    expect(compact.width).toBe(320);
    expect(compact.height).toBe(320);
    expect(compact.x).toBe(1920 + (1920 - 320) / 2);
    expect(compact.y).toBeGreaterThanOrEqual(24);
    expect(compact.y + compact.height).toBeLessThanOrEqual(1040 - 24);

    const tinyArea: Rectangle = { x: 0, y: 0, width: 400, height: 400 };
    const expanded = clampOverlayBounds(tinyArea, { width: 520, height: 600 });
    expect(expanded.width).toBe(352);
    expect(expanded.height).toBe(352);
    expect(expanded.x).toBe(24);
    expect(expanded.y).toBe(24);
  });

  it('creates transparent always-on-top overlay, registers as trusted, triggers, resizes, hides without destroying, and destroys on dispose', async () => {
    const trustedWindows = new HyperTrustedWindows();
    let createdOptions: BrowserWindowConstructorOptions | undefined;
    const fakeWin = createFakeWindow();
    const overlay = new HyperVoiceOverlayWindow({
      preloadPath: '/app/out/preload/index.js',
      rendererHtmlPath: '/app/out/renderer/index.html',
      rendererUrl: 'http://localhost:5173',
      isPackaged: false,
      platform: 'win32',
      trustedWindows,
      createBrowserWindow: (opts) => {
        createdOptions = opts;
        return fakeWin as unknown as BrowserWindow;
      },
      getCursorWorkArea: () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
    });

    await overlay.trigger('hotkey');

    expect(createdOptions).toMatchObject({
      transparent: true,
      frame: false,
      thickFrame: false,
      hasShadow: false,
      resizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      backgroundColor: '#00000000',
    });
    expect(fakeWin.loadURL).toHaveBeenCalledWith('http://localhost:5173?mode=voice-overlay');
    expect(fakeWin.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    expect(fakeWin.show).toHaveBeenCalledTimes(1);
    expect(fakeWin.focus).toHaveBeenCalledTimes(1);
    expect(fakeWin.webContents.send).toHaveBeenCalledWith(HyperDesktopChannel.OverlayEvent, {
      type: 'trigger',
      source: 'hotkey',
    });
    expect(
      trustedWindows.isTrustedSender({
        sender: fakeWin.webContents as never,
        senderFrame: fakeWin.webContents.mainFrame as never,
      }),
    ).toBe(true);

    // Resize updates bounds within active display.
    overlay.resize({ width: 460, height: 540 });
    expect(fakeWin.setBounds).toHaveBeenLastCalledWith(
      expect.objectContaining({ width: 460, height: 540 }),
      false,
    );

    // Close event hides instead of destroying while not disposing.
    const preventDefault = vi.fn();
    fakeWin.emit('close', { preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(fakeWin.hide).toHaveBeenCalledTimes(1);
    expect(fakeWin.webContents.send).toHaveBeenLastCalledWith(HyperDesktopChannel.OverlayEvent, {
      type: 'hidden',
    });
    expect(fakeWin.destroy).not.toHaveBeenCalled();

    // Dispose tears down window and removes from trusted registry.
    overlay.dispose();
    expect(fakeWin.destroy).toHaveBeenCalledTimes(1);
    expect(trustedWindows.webContents()).toHaveLength(0);
  });

  it('loads index.html with ?mode=voice-overlay query when packaged', async () => {
    const trustedWindows = new HyperTrustedWindows();
    const fakeWin = createFakeWindow();
    const overlay = new HyperVoiceOverlayWindow({
      preloadPath: '/app/out/preload/index.js',
      rendererHtmlPath: '/app/out/renderer/index.html',
      isPackaged: true,
      platform: 'win32',
      trustedWindows,
      createBrowserWindow: () => fakeWin as unknown as BrowserWindow,
      getCursorWorkArea: () => ({ x: 0, y: 0, width: 1280, height: 720 }),
    });

    await overlay.prewarm();
    expect(fakeWin.loadFile).toHaveBeenCalledWith(
      expect.stringMatching(/index\.html$/),
      { query: { mode: 'voice-overlay' } },
    );
    expect(fakeWin.show).not.toHaveBeenCalled();
    overlay.dispose();
  });
});

describe('HyperVoiceOverlayWindow docking', () => {
  const PILL = { width: 252, height: 80, inset: 14 };
  // A 1920x1080 display with a 40px taskbar at the bottom.
  const PRIMARY: Rectangle = { x: 0, y: 0, width: 1920, height: 1040 };
  // A second display to the right, higher up, with its taskbar on the left.
  const SECONDARY: Rectangle = { x: 1980, y: -200, width: 2500, height: 1440 };

  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(options: { reducedMotion?: boolean; workAreaOf?: (bounds: Rectangle) => Rectangle } = {}) {
    vi.useFakeTimers();
    const fakeWin = createFakeWindow();
    const getWorkAreaMatching = vi.fn(options.workAreaOf ?? (() => PRIMARY));
    const overlay = new HyperVoiceOverlayWindow({
      preloadPath: '/app/out/preload/index.js',
      rendererHtmlPath: '/app/out/renderer/index.html',
      isPackaged: true,
      platform: 'win32',
      trustedWindows: new HyperTrustedWindows(),
      createBrowserWindow: () => fakeWin as unknown as BrowserWindow,
      getCursorWorkArea: () => PRIMARY,
      getWorkAreaMatching,
      prefersReducedMotion: () => options.reducedMotion ?? false,
      now: () => Date.now(),
    });
    return { fakeWin, overlay, getWorkAreaMatching };
  }

  const placed = (fakeWin: ReturnType<typeof createFakeWindow>) =>
    fakeWin.setBounds.mock.calls.map(([bounds]) => bounds as Rectangle);

  it('rests the visible pill 16px from the bottom-right of the work area, above the taskbar, on any display', () => {
    const onPrimary = dockedOverlayBounds(PRIMARY, PILL, PILL.inset);
    expect(onPrimary.width).toBe(252);
    expect(onPrimary.height).toBe(80);
    // The window's transparent inset plus the gap makes the visible pill sit 16px from the edges.
    expect(PRIMARY.x + PRIMARY.width - (onPrimary.x + onPrimary.width - PILL.inset)).toBe(HYPER_OVERLAY_DOCK_MARGIN);
    expect(PRIMARY.y + PRIMARY.height - (onPrimary.y + onPrimary.height - PILL.inset)).toBe(HYPER_OVERLAY_DOCK_MARGIN);
    // The bottom of the work area is the top of the taskbar (1040 < 1080).
    expect(onPrimary.y + onPrimary.height).toBeLessThanOrEqual(1040);

    const onSecondary = dockedOverlayBounds(SECONDARY, PILL, PILL.inset);
    expect(onSecondary).toEqual({ x: 1980 + 2500 - 252 - 2, y: -200 + 1440 - 80 - 2, width: 252, height: 80 });

    // No inset: the window edge itself keeps the margin. A work area smaller than the pill keeps it on screen.
    expect(dockedOverlayBounds(PRIMARY, { width: 200, height: 50 })).toEqual({ x: 1704, y: 974, width: 200, height: 50 });
    expect(dockedOverlayBounds({ x: 10, y: 20, width: 120, height: 40 }, PILL, PILL.inset)).toEqual({
      x: 10,
      y: 20,
      width: 120,
      height: 40,
    });
  });

  it('eases out on the same curve as the CSS and anchors pills at a bottom-right corner', () => {
    expect(hyperOverlayEase(0)).toBe(0);
    expect(hyperOverlayEase(1)).toBe(1);
    expect(hyperOverlayEase(0.25)).toBeGreaterThan(0.6);
    let previous = 0;
    for (let t = 0.05; t <= 1; t += 0.05) {
      expect(hyperOverlayEase(t)).toBeGreaterThanOrEqual(previous);
      previous = hyperOverlayEase(t);
    }
    expect(hyperPillAtBottomRight({ x: 714, y: 378, width: 492, height: 590 }, PILL)).toEqual({
      x: 954,
      y: 888,
      width: 252,
      height: 80,
    });
  });

  it('shrinks to the pill at the card corner, gives focus back, slides at a constant size, and holds the card size', async () => {
    const { fakeWin, overlay } = setup();
    await overlay.trigger('hotkey');
    overlay.resize({ width: 492, height: 590 });
    const card = fakeWin.getBounds();
    expect(fakeWin.isFocused()).toBe(true);
    fakeWin.setBounds.mockClear();

    fakeWin.webContents.send.mockClear();
    const docking = overlay.dock({ state: 'docked', ...PILL });
    const [first] = placed(fakeWin);
    expect(first).toEqual(hyperPillAtBottomRight(card, PILL));
    // Focus goes back to the owner's app: blur() from outside the always-on-top band, so the next window down is their
    // app and not the taskbar; then the pill is always on top again. It never hides.
    expect(fakeWin.blur).toHaveBeenCalledTimes(1);
    const order = (mock: { mock: { invocationCallOrder: number[] } }, index = 0) => mock.mock.invocationCallOrder.at(index)!;
    const dropped = fakeWin.setAlwaysOnTop.mock.calls.findIndex(([onTop]) => onTop === false);
    expect(dropped).toBeGreaterThanOrEqual(0);
    expect(order(fakeWin.setAlwaysOnTop, dropped)).toBeLessThan(order(fakeWin.blur));
    expect(order(fakeWin.setAlwaysOnTop, dropped + 1)).toBeGreaterThan(order(fakeWin.blur));
    expect(fakeWin.setAlwaysOnTop.mock.calls[dropped + 1]).toEqual([true, 'floating']);
    expect(fakeWin.hide).not.toHaveBeenCalled();
    expect(fakeWin.isFocused()).toBe(false);
    expect(fakeWin.isVisible()).toBe(true);
    // That hide is not the overlay closing: the renderer keeps its state.
    expect(fakeWin.webContents.send).not.toHaveBeenCalledWith(HyperDesktopChannel.OverlayEvent, { type: 'hidden' });

    // The card size the renderer asks for while docked is kept, not applied.
    overlay.resize({ width: 492, height: 590 });
    await vi.advanceTimersByTimeAsync(HYPER_OVERLAY_SLIDE_MS / 2);
    const middle = fakeWin.getBounds();
    await vi.advanceTimersByTimeAsync(HYPER_OVERLAY_SLIDE_MS);
    await expect(docking).resolves.toEqual({ completed: true });

    const target = dockedOverlayBounds(PRIMARY, PILL, PILL.inset);
    const frames = placed(fakeWin);
    expect(frames.length).toBeGreaterThan(15);
    expect(frames.every((bounds) => bounds.width === 252 && bounds.height === 80)).toBe(true);
    expect(frames.at(-1)).toEqual(target);
    // Ease-out: more than half way at half the time, and never past the target.
    expect(middle.x - first!.x).toBeGreaterThan((target.x - first!.x) / 2);
    expect(frames.every((bounds) => bounds.x <= target.x && bounds.y <= target.y)).toBe(true);
    expect(fakeWin.focus).toHaveBeenCalledTimes(1);
    overlay.dispose();
  });

  it('docks on the display the overlay is on', async () => {
    const workAreaOf = (bounds: Rectangle) => (bounds.x >= SECONDARY.x ? SECONDARY : PRIMARY);
    const { fakeWin, overlay, getWorkAreaMatching } = setup({ workAreaOf });
    await overlay.trigger('hotkey');
    fakeWin.setBounds({ x: 2900, y: 300, width: 492, height: 590 });
    const docking = overlay.dock({ state: 'docked', ...PILL });
    await vi.runAllTimersAsync();
    await expect(docking).resolves.toEqual({ completed: true });
    expect(getWorkAreaMatching).toHaveBeenCalledWith({ x: 2900, y: 300, width: 492, height: 590 });
    expect(fakeWin.getBounds()).toEqual(dockedOverlayBounds(SECONDARY, PILL, PILL.inset));
    overlay.dispose();
  });

  it('slides back to the corner of the centered card bounds, takes focus, then lets the card size apply', async () => {
    const { fakeWin, overlay } = setup();
    await overlay.trigger('tray');
    overlay.resize({ width: 492, height: 590 });
    const centered = clampOverlayBounds(PRIMARY, { width: 492, height: 590 });
    expect(fakeWin.getBounds()).toEqual(centered);
    const docking = overlay.dock({ state: 'docked', ...PILL });
    await vi.runAllTimersAsync();
    await docking;
    fakeWin.focus.mockClear();
    fakeWin.setAlwaysOnTop.mockClear();

    const undocking = overlay.dock({ state: 'centered', focus: true });
    // Still sliding: a card resize waits until the pill is back.
    overlay.resize({ width: 492, height: 590 });
    expect(fakeWin.getBounds().width).toBe(252);
    expect(fakeWin.focus).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    await expect(undocking).resolves.toEqual({ completed: true });

    const back = hyperPillAtBottomRight(centered, PILL);
    expect(fakeWin.getBounds()).toEqual(back);
    expect(fakeWin.setAlwaysOnTop).toHaveBeenCalledWith(true, 'floating');
    expect(fakeWin.focus).toHaveBeenCalledTimes(1);
    expect(fakeWin.isFocused()).toBe(true);

    // The renderer then grows the card: its bottom-right corner is where the pill was.
    overlay.resize({ width: 492, height: 590 });
    expect(fakeWin.getBounds()).toEqual(centered);
    expect(centered.x + centered.width).toBe(back.x + back.width);
    expect(centered.y + centered.height).toBe(back.y + back.height);

    // Bringing back a card that never docked only focuses it.
    await expect(overlay.dock({ state: 'centered', focus: false })).resolves.toEqual({ completed: true });
    expect(fakeWin.getBounds()).toEqual(centered);
    overlay.dispose();
  });

  it('slides back at the pill size it gave, even when a scaled display reports the window a pixel or two larger', async () => {
    const { fakeWin, overlay } = setup();
    await overlay.trigger('hotkey');
    overlay.resize({ width: 492, height: 590 });
    const docking = overlay.dock({ state: 'docked', ...PILL });
    await vi.runAllTimersAsync();
    await docking;
    // At 125% a fractional pixel position rounds the window outwards: Electron then reports 254x82.
    const rested = fakeWin.getBounds();
    fakeWin.setBounds({ ...rested, width: 254, height: 82 });
    fakeWin.setBounds.mockClear();
    const undocking = overlay.dock({ state: 'centered', focus: true });
    await vi.runAllTimersAsync();
    await undocking;
    const frames = placed(fakeWin);
    expect(frames[0]).toMatchObject({ x: rested.x, y: rested.y });
    expect(frames.every((bounds) => bounds.width === 252 && bounds.height === 80)).toBe(true);
    expect(frames.at(-1)).toEqual(hyperPillAtBottomRight(clampOverlayBounds(PRIMARY, { width: 492, height: 590 }), PILL));
    overlay.dispose();
  });

  it('keeps focus elsewhere when docking an overlay that does not have it', async () => {
    const { fakeWin, overlay } = setup();
    await overlay.trigger('hotkey');
    fakeWin.blur();
    fakeWin.blur.mockClear();
    fakeWin.setAlwaysOnTop.mockClear();
    const docking = overlay.dock({ state: 'docked', ...PILL });
    await vi.runAllTimersAsync();
    await docking;
    expect(fakeWin.blur).not.toHaveBeenCalled();
    expect(fakeWin.setAlwaysOnTop).not.toHaveBeenCalledWith(false);
    expect(fakeWin.focus).toHaveBeenCalledTimes(1);
    overlay.dispose();
  });

  it('cancels a slide on hide, and the next open is the normal centered card', async () => {
    const { fakeWin, overlay } = setup();
    await overlay.trigger('hotkey');
    overlay.resize({ width: 492, height: 590 });
    const docking = overlay.dock({ state: 'docked', ...PILL });
    await vi.advanceTimersByTimeAsync(HYPER_OVERLAY_SLIDE_MS / 3);

    overlay.hide();
    await expect(docking).resolves.toEqual({ completed: false });
    const callsAtHide = fakeWin.setBounds.mock.calls.length;
    await vi.advanceTimersByTimeAsync(HYPER_OVERLAY_SLIDE_MS * 2);
    expect(fakeWin.setBounds.mock.calls.length).toBe(callsAtHide);
    expect(fakeWin.webContents.send).toHaveBeenLastCalledWith(HyperDesktopChannel.OverlayEvent, { type: 'hidden' });

    // Docking a hidden overlay does nothing.
    await expect(overlay.dock({ state: 'docked', ...PILL })).resolves.toEqual({ completed: false });

    await overlay.trigger('hotkey');
    expect(fakeWin.getBounds()).toEqual(clampOverlayBounds(PRIMARY, { width: 492, height: 590 }));
    // Resizes apply again: the dock state was reset.
    overlay.resize({ width: 320, height: 300 });
    expect(fakeWin.getBounds()).toEqual(clampOverlayBounds(PRIMARY, { width: 320, height: 300 }));
    overlay.dispose();
  });

  it('redirects a running slide from where the window is, without a jump', async () => {
    const { fakeWin, overlay } = setup();
    await overlay.trigger('hotkey');
    overlay.resize({ width: 492, height: 590 });
    const docking = overlay.dock({ state: 'docked', ...PILL });
    await vi.advanceTimersByTimeAsync(HYPER_OVERLAY_SLIDE_MS / 4);
    const halfway = fakeWin.getBounds();
    const callsBefore = fakeWin.setBounds.mock.calls.length;

    const undocking = overlay.dock({ state: 'centered', focus: true });
    await expect(docking).resolves.toEqual({ completed: false });
    await vi.runAllTimersAsync();
    await expect(undocking).resolves.toEqual({ completed: true });

    const after = placed(fakeWin).slice(callsBefore);
    // The first step back starts where the dock slide stopped.
    expect(after[0]).toEqual(halfway);
    expect(after.every((bounds) => bounds.width === 252 && bounds.height === 80)).toBe(true);
    expect(after.at(-1)).toEqual(hyperPillAtBottomRight(clampOverlayBounds(PRIMARY, { width: 492, height: 590 }), PILL));

    // And docking again mid-way back redirects to the corner from the current spot.
    const again = overlay.dock({ state: 'centered', focus: false });
    await vi.runAllTimersAsync();
    await again;
    const redock = overlay.dock({ state: 'docked', ...PILL });
    await vi.runAllTimersAsync();
    await expect(redock).resolves.toEqual({ completed: true });
    expect(fakeWin.getBounds()).toEqual(dockedOverlayBounds(PRIMARY, PILL, PILL.inset));
    overlay.dispose();
  });

  it('moves at once when the OS or the renderer asks for less motion', async () => {
    const reduced = setup({ reducedMotion: true });
    await reduced.overlay.trigger('hotkey');
    reduced.fakeWin.setBounds.mockClear();
    await expect(reduced.overlay.dock({ state: 'docked', ...PILL })).resolves.toEqual({ completed: true });
    // One resize at the card corner, one move to the dock: no frames in between.
    expect(placed(reduced.fakeWin)).toHaveLength(2);
    expect(reduced.fakeWin.getBounds()).toEqual(dockedOverlayBounds(PRIMARY, PILL, PILL.inset));
    reduced.overlay.dispose();
    vi.useRealTimers();

    const asked = setup();
    await asked.overlay.trigger('hotkey');
    const docking = asked.overlay.dock({ state: 'docked', ...PILL, instant: true });
    await expect(docking).resolves.toEqual({ completed: true });
    asked.fakeWin.setBounds.mockClear();
    await expect(asked.overlay.dock({ state: 'centered', focus: true, instant: true })).resolves.toEqual({ completed: true });
    expect(placed(asked.fakeWin)).toHaveLength(1);
    asked.overlay.dispose();
  });
});
