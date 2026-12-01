import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { HyperUpdateChannel, type HyperUpdateState } from '@shared/HyperUpdates';
import { isVendorUrl } from '@shared/self-hosted-policy';
import type { HyperTrustedWindowRegistry } from './HyperTrustedWindows';
import type { HyperUpdateChecker } from './HyperUpdates';

export interface HyperUpdatesIpcDeps {
  trustedWindows: HyperTrustedWindowRegistry;
  updates: Pick<HyperUpdateChecker, 'getState' | 'check' | 'download' | 'cancelDownload' | 'install'>;
  openExternal: (url: string) => Promise<void>;
  isExiting: () => boolean;
}

const CHANNELS = [
  HyperUpdateChannel.GetState,
  HyperUpdateChannel.Check,
  HyperUpdateChannel.Download,
  HyperUpdateChannel.CancelDownload,
  HyperUpdateChannel.Install,
  HyperUpdateChannel.OpenRelease,
] as const;

export function registerHyperUpdatesIpc(deps: HyperUpdatesIpcDeps): () => void {
  const assertTrusted = (event: IpcMainInvokeEvent) => {
    if (!deps.trustedWindows.isTrustedSender(event)) {
      throw new Error('Untrusted update caller refused.');
    }
  };

  ipcMain.handle(HyperUpdateChannel.GetState, (event): HyperUpdateState => {
    assertTrusted(event);
    return deps.updates.getState();
  });

  ipcMain.handle(HyperUpdateChannel.Check, async (event): Promise<HyperUpdateState> => {
    assertTrusted(event);
    return await deps.updates.check();
  });

  ipcMain.handle(HyperUpdateChannel.Download, async (event): Promise<HyperUpdateState> => {
    assertTrusted(event);
    if (deps.isExiting()) return deps.updates.getState();
    return await deps.updates.download();
  });

  ipcMain.handle(HyperUpdateChannel.CancelDownload, async (event): Promise<HyperUpdateState> => {
    assertTrusted(event);
    if (deps.isExiting()) return deps.updates.getState();
    return await deps.updates.cancelDownload();
  });

  ipcMain.handle(HyperUpdateChannel.Install, async (event): Promise<HyperUpdateState> => {
    assertTrusted(event);
    if (deps.isExiting()) return deps.updates.getState();
    return await deps.updates.install();
  });

  ipcMain.handle(HyperUpdateChannel.OpenRelease, async (event): Promise<boolean> => {
    assertTrusted(event);
    const release = deps.updates.getState().release;
    if (!release?.url) return false;
    try {
      const parsed = new URL(release.url);
      if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || isVendorUrl(parsed.toString())) {
        return false;
      }
      await deps.openExternal(parsed.toString());
      return true;
    } catch {
      return false;
    }
  });

  return () => {
    for (const channel of CHANNELS) {
      ipcMain.removeHandler(channel);
    }
  };
}
