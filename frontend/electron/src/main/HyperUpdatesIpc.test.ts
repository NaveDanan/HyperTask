import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HYPER_UPDATES_DEFAULT_URI, HyperUpdateChannel, type HyperUpdateState } from '@shared/HyperUpdates';

const ipc = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>() }));
vi.mock('electron', () => ({
  ipcMain: {
    handle: (name: string, fn: (...args: unknown[]) => unknown) => ipc.handlers.set(name, fn),
    removeHandler: (name: string) => ipc.handlers.delete(name),
  },
}));

import { HyperTrustedWindows } from './HyperTrustedWindows';
import { registerHyperUpdatesIpc } from './HyperUpdatesIpc';

const BASE_STATE: HyperUpdateState = {
  currentVersion: '0.11.6',
  status: 'available',
  release: {
    version: '0.12.0',
    url: 'https://github.com/NaveDanan/HyperTask/releases/tag/v0.12.0',
    notes: 'Notes',
    installer: null,
  },
  error: null,
  canInstall: true,
  progress: null,
  releaseUri: HYPER_UPDATES_DEFAULT_URI,
};

describe('HyperUpdatesIpc', () => {
  let dispose: (() => void) | undefined;
  let state: HyperUpdateState;
  let exiting: boolean;
  const trustedWindows = new HyperTrustedWindows();
  const mainContents = { mainFrame: {}, isDestroyed: () => false, send: vi.fn() };
  const mainWin = { webContents: mainContents, isDestroyed: () => false };
  const updates = {
    getState: vi.fn(() => state),
    check: vi.fn(async () => state),
    download: vi.fn(async () => state),
    cancelDownload: vi.fn(async () => state),
    install: vi.fn(async () => state),
  };
  const openExternal = vi.fn(async () => {});

  beforeEach(() => {
    vi.clearAllMocks();
    ipc.handlers.clear();
    state = { ...BASE_STATE };
    exiting = false;
    trustedWindows.add(mainWin as never);
    dispose = registerHyperUpdatesIpc({
      trustedWindows,
      updates,
      openExternal,
      isExiting: () => exiting,
    });
  });

  afterEach(() => {
    dispose?.();
    trustedWindows.remove(mainWin as never);
  });

  it('refuses untrusted callers on every update channel', async () => {
    const badEvent = { sender: mainContents, senderFrame: {} };
    for (const channel of [
      HyperUpdateChannel.GetState,
      HyperUpdateChannel.Check,
      HyperUpdateChannel.Download,
      HyperUpdateChannel.CancelDownload,
      HyperUpdateChannel.Install,
      HyperUpdateChannel.OpenRelease,
    ]) {
      await expect(Promise.resolve().then(() => ipc.handlers.get(channel)!(badEvent))).rejects.toThrow(
        'Untrusted update caller refused.',
      );
    }
    expect(updates.check).not.toHaveBeenCalled();
  });

  it('forwards trusted calls, blocks mutating actions when exiting, and validates release URLs', async () => {
    const event = { sender: mainContents, senderFrame: mainContents.mainFrame };
    expect(ipc.handlers.get(HyperUpdateChannel.GetState)!(event)).toEqual(state);
    await ipc.handlers.get(HyperUpdateChannel.Check)!(event);
    await ipc.handlers.get(HyperUpdateChannel.Download)!(event);
    await ipc.handlers.get(HyperUpdateChannel.CancelDownload)!(event);
    await ipc.handlers.get(HyperUpdateChannel.Install)!(event);
    expect(updates.check).toHaveBeenCalledTimes(1);
    expect(updates.download).toHaveBeenCalledTimes(1);
    expect(updates.cancelDownload).toHaveBeenCalledTimes(1);
    expect(updates.install).toHaveBeenCalledTimes(1);

    expect(await ipc.handlers.get(HyperUpdateChannel.OpenRelease)!(event)).toBe(true);
    expect(openExternal).toHaveBeenCalledWith('https://github.com/NaveDanan/HyperTask/releases/tag/v0.12.0');

    // Refuses vendor URLs.
    state = {
      ...state,
      release: { ...state.release!, url: 'https://hypertask.io/releases/v0.12.0' },
    };
    expect(await ipc.handlers.get(HyperUpdateChannel.OpenRelease)!(event)).toBe(false);

    // Blocks download/install/cancel when exiting.
    exiting = true;
    await ipc.handlers.get(HyperUpdateChannel.Download)!(event);
    await ipc.handlers.get(HyperUpdateChannel.Install)!(event);
    expect(updates.download).toHaveBeenCalledTimes(1);
    expect(updates.install).toHaveBeenCalledTimes(1);

    dispose?.();
    dispose = undefined;
    expect(ipc.handlers.size).toBe(0);
  });
});
