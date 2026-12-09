// The voice overlay's one-click Whisper setup: starts the speech model download, follows main's progress for it
// (also when Settings → Voice started it), and stops it on a second click.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { EnvironmentSpeechModel, EnvironmentSpeechModels } from '@shared/hyper-voice/speech';
import {
  cancelEnvironmentSpeechModelDownload,
  downloadEnvironmentSpeechModel,
  getEnvironmentSpeechModels,
  onEnvironmentSpeechModelsChanged,
  runEnvironmentSpeech,
  selectEnvironmentSpeechModel,
} from '../environment';
import { chooseAudioDestination } from '../speech/voiceConsent';

export const MULTILINGUAL_RECOMMENDED_MODEL_ID = 'handy-computer/whisper-large-v3-turbo-gguf';

const PROGRESS_POLL_MS = 700;
/** How long a stop waits for this window's download request to settle before sending the stop again. */
const STOP_RETRY_MS = 750;
const STOPPED_NOTE_MS = 6_000;

export type HyperVoiceModelDownloadView =
  | { readonly kind: 'idle'; readonly stopped: boolean }
  | { readonly kind: 'downloading'; readonly percent: number | null }
  | { readonly kind: 'verifying' }
  | { readonly kind: 'stopping' };

/** Thrown when the catalog has no model the overlay can set up. */
export class HyperVoiceSetupModelMissingError extends Error {}

/** The model the setup card installs: multilingual Whisper, else any English + Hebrew model. */
export function pickHyperVoiceSetupModel(models: readonly EnvironmentSpeechModel[]) {
  return (
    models.find((model) => model.id === MULTILINGUAL_RECOMMENDED_MODEL_ID) ??
    models.find((model) => model.languages.includes('he') && model.languages.includes('en')) ??
    models[0]
  );
}

type HyperVoiceDownloadRequest = 'none' | 'starting' | 'stopping';

/** What the setup button shows: this window's own stop first, then main's state for the model. */
export function hyperVoiceModelDownloadView(
  request: HyperVoiceDownloadRequest,
  model: EnvironmentSpeechModel | undefined,
  stopped: boolean,
): HyperVoiceModelDownloadView {
  if (request === 'stopping') return { kind: 'stopping' };
  if (model?.state === 'verifying') return { kind: 'verifying' };
  if (model?.state === 'downloading') {
    const percent =
      model.downloaded !== undefined && model.size > 0
        ? Math.min(99, Math.round((model.downloaded / model.size) * 100))
        : null;
    return { kind: 'downloading', percent };
  }
  if (request === 'starting') return { kind: 'downloading', percent: null };
  return { kind: 'idle', stopped };
}

const landed = (result: EnvironmentSpeechModels, modelId: string) =>
  result.models.find((model) => model.id === modelId);
const delay = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

export function useHyperVoiceModelDownload(options: {
  /** True while the setup card is on screen; only then does this window follow main's download state. */
  readonly active: boolean;
  readonly onInstalled: () => void;
  readonly onError: (error: unknown) => void;
}) {
  const [request, setRequest] = useState<HyperVoiceDownloadRequest>('none');
  const [model, setModel] = useState<EnvironmentSpeechModel | undefined>(undefined);
  const [stopped, setStopped] = useState(false);
  const callbacks = useRef(options);
  callbacks.current = options;
  const modelRef = useRef(model);
  modelRef.current = model;
  const startRef = useRef<Promise<void> | null>(null);
  const stopRequested = useRef(false);

  const refresh = useCallback(async () => {
    const target = pickHyperVoiceSetupModel(
      (await runEnvironmentSpeech(getEnvironmentSpeechModels(false))).models,
    );
    setModel(target);
    return target;
  }, []);

  const start = useCallback(() => {
    if (startRef.current) return startRef.current;
    stopRequested.current = false;
    setStopped(false);
    setRequest('starting');
    const run = (async () => {
      try {
        chooseAudioDestination({ kind: 'environment' });
        const target = await refresh();
        if (!target) throw new HyperVoiceSetupModelMissingError();
        if (stopRequested.current) {
          setStopped(true);
          return;
        }
        let result = target;
        if (target.state !== 'installed') {
          // Joins a download Settings → Voice already runs. A stop from either window resolves it too.
          const next = landed(await runEnvironmentSpeech(downloadEnvironmentSpeechModel(target.id)), target.id);
          setModel(next);
          if (next) result = next;
        }
        // A download that finished as the stop arrived is kept, so only a landed model counts as stopped.
        if (result.state !== 'installed') {
          setStopped(true);
          return;
        }
        await runEnvironmentSpeech(selectEnvironmentSpeechModel(target.id));
        callbacks.current.onInstalled();
      } catch (error) {
        callbacks.current.onError(error);
      } finally {
        startRef.current = null;
        if (!stopRequested.current) setRequest('none');
      }
    })();
    startRef.current = run;
    return run;
  }, [refresh]);

  const stop = useCallback(async () => {
    if (stopRequested.current) return;
    stopRequested.current = true;
    setRequest('stopping');
    try {
      const modelId = modelRef.current?.id ?? (await refresh())?.id;
      if (modelId) {
        await runEnvironmentSpeech(cancelEnvironmentSpeechModelDownload(modelId));
        // This window's download request may still be on its way to main; stop again until it settles.
        for (let pending = startRef.current; pending; pending = startRef.current) {
          const settled = await Promise.race([pending.then(() => true), delay(STOP_RETRY_MS).then(() => false)]);
          if (settled) break;
          await runEnvironmentSpeech(cancelEnvironmentSpeechModelDownload(modelId));
        }
      }
      if ((await refresh())?.state !== 'installed') setStopped(true);
    } catch (error) {
      callbacks.current.onError(error);
    } finally {
      stopRequested.current = false;
      setRequest('none');
    }
  }, [refresh]);

  const view = hyperVoiceModelDownloadView(request, model, stopped);
  const following = view.kind !== 'idle';

  // Shows a download Settings → Voice started, and follows starts and stops from any window.
  useEffect(() => {
    if (!options.active) return;
    void refresh().catch(() => undefined);
    return onEnvironmentSpeechModelsChanged(() => void refresh().catch(() => undefined));
  }, [options.active, refresh]);

  useEffect(() => {
    if (!options.active || !following) return;
    let disposed = false;
    let timer: number | undefined;
    const poll = async () => {
      await refresh().catch(() => undefined);
      if (!disposed) timer = window.setTimeout(() => void poll(), PROGRESS_POLL_MS);
    };
    timer = window.setTimeout(() => void poll(), PROGRESS_POLL_MS);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [following, options.active, refresh]);

  useEffect(() => {
    if (!stopped) return;
    const timer = window.setTimeout(() => setStopped(false), STOPPED_NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [stopped]);

  return { view, start, stop };
}
