import { useCallback, useEffect, useState } from 'react';
import type { HyperUpdateState, HyperUpdatesApi } from '@shared/HyperUpdates';

function getUpdatesBridge(): HyperUpdatesApi | null {
  if (typeof window === 'undefined') return null;
  return window.hypertask?.updates ?? null;
}

export interface UseHyperUpdatesResult {
  state: HyperUpdateState | null;
  available: boolean;
  actionBusy: boolean;
  localError: string | null;
  check: () => Promise<void>;
  download: () => Promise<void>;
  cancelDownload: () => Promise<void>;
  install: () => Promise<void>;
  openRelease: () => Promise<void>;
}

/** Subscribes to main-process HyperTask update state and exposes update actions. */
export function useHyperUpdates(): UseHyperUpdatesResult {
  const [state, setState] = useState<HyperUpdateState | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const bridge = getUpdatesBridge();

  useEffect(() => {
    if (!bridge) return;
    let alive = true;
    const unsubscribe = bridge.onState((next) => {
      if (alive) {
        setState(next);
        setLocalError(null);
      }
    });
    void bridge
      .getState()
      .then((initial) => {
        if (alive && initial) setState(initial);
      })
      .catch(() => {
        /* Ignore initial bridge fetch errors when shutting down. */
      });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [bridge]);

  const runAction = useCallback(
    async (invoke: (api: HyperUpdatesApi) => Promise<HyperUpdateState>, failureMessage: string) => {
      const api = getUpdatesBridge();
      if (!api) return;
      setActionBusy(true);
      setLocalError(null);
      try {
        const next = await invoke(api);
        if (next) setState(next);
      } catch {
        setLocalError(failureMessage);
      } finally {
        setActionBusy(false);
      }
    },
    [],
  );

  const check = useCallback(
    () => runAction((api) => api.check(), 'Unable to check for updates. Try again later.'),
    [runAction],
  );
  const download = useCallback(
    () => runAction((api) => api.download(), 'Unable to download the update. Try again.'),
    [runAction],
  );
  const cancelDownload = useCallback(
    () => runAction((api) => api.cancelDownload(), 'Unable to cancel the download. Try again.'),
    [runAction],
  );
  const install = useCallback(
    () => runAction((api) => api.install(), 'Unable to start installation. Try again or download the installer from the release page.'),
    [runAction],
  );
  const openRelease = useCallback(async () => {
    const api = getUpdatesBridge();
    if (!api) return;
    setLocalError(null);
    try {
      const opened = await api.openRelease();
      if (!opened) setLocalError('Unable to open the release page in your browser. Try again.');
    } catch {
      setLocalError('Unable to open the release page in your browser. Try again.');
    }
  }, []);

  return {
    state,
    available: Boolean(bridge),
    actionBusy,
    localError,
    check,
    download,
    cancelDownload,
    install,
    openRelease,
  };
}
