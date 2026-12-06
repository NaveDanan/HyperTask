import { useCallback, useEffect, useState } from 'react';
import type { HyperUpdateState, HyperUpdatesApi } from '@shared/HyperUpdates';
import { useTr } from '@/i18n';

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
  const [localErrorKey, setLocalErrorKey] = useState<string | null>(null);
  const { tr } = useTr();
  const bridge = getUpdatesBridge();

  useEffect(() => {
    if (!bridge) return;
    let alive = true;
    const unsubscribe = bridge.onState((next) => {
      if (alive) {
        setState(next);
        setLocalErrorKey(null);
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
    async (invoke: (api: HyperUpdatesApi) => Promise<HyperUpdateState>, failureKey: string) => {
      const api = getUpdatesBridge();
      if (!api) return;
      setActionBusy(true);
      setLocalErrorKey(null);
      try {
        const next = await invoke(api);
        if (next) setState(next);
      } catch {
        setLocalErrorKey(failureKey);
      } finally {
        setActionBusy(false);
      }
    },
    [],
  );

  const check = useCallback(
    () => runAction((api) => api.check(), 'hyperUpdates.checkError'),
    [runAction],
  );
  const download = useCallback(
    () => runAction((api) => api.download(), 'hyperUpdates.downloadError'),
    [runAction],
  );
  const cancelDownload = useCallback(
    () => runAction((api) => api.cancelDownload(), 'hyperUpdates.cancelError'),
    [runAction],
  );
  const install = useCallback(
    () => runAction((api) => api.install(), 'hyperUpdates.installError'),
    [runAction],
  );
  const openRelease = useCallback(async () => {
    const api = getUpdatesBridge();
    if (!api) return;
    setLocalErrorKey(null);
    try {
      const opened = await api.openRelease();
      if (!opened) setLocalErrorKey('hyperUpdates.openError');
    } catch {
      setLocalErrorKey('hyperUpdates.openError');
    }
  }, []);

  return {
    state,
    available: Boolean(bridge),
    actionBusy,
    localError: localErrorKey ? tr(localErrorKey) : null,
    check,
    download,
    cancelDownload,
    install,
    openRelease,
  };
}
