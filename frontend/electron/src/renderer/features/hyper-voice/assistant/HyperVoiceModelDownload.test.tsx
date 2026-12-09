// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnvironmentSpeechModel, EnvironmentSpeechModels } from '@shared/hyper-voice/speech';
import { withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { HyperRendererDirectionProvider } from '@/i18n/HyperRendererLocale';
import {
  hyperVoiceModelDownloadView,
  MULTILINGUAL_RECOMMENDED_MODEL_ID,
  useHyperVoiceModelDownload,
  type HyperVoiceModelDownloadView,
} from './HyperVoiceModelDownload';
import { HyperVoiceModelDownloadButton } from './HyperVoiceModelDownloadButton';

const SIZE = 1_000;
const whisper = (patch: Partial<EnvironmentSpeechModel> = {}): EnvironmentSpeechModel => ({
  id: MULTILINGUAL_RECOMMENDED_MODEL_ID,
  name: 'Whisper Large v3 Turbo',
  description: '',
  size: SIZE,
  languages: ['en', 'he'],
  accuracy: 0,
  speed: 0,
  recommended: true,
  supportsStreaming: false,
  supportsLanguageDetection: true,
  supportsTranslation: true,
  active: false,
  state: 'downloadable',
  ...patch,
});
const catalog = (model: EnvironmentSpeechModel) => ({ ok: true as const, value: { models: [model] } });

describe('the setup card download button', () => {
  const html = (view: HyperVoiceModelDownloadView) =>
    renderToStaticMarkup(<HyperVoiceModelDownloadButton view={view} onStart={() => undefined} onStop={() => undefined} />);

  it('reads as the stop control while downloading and keeps the progress visible', () => {
    expect(html({ kind: 'idle', stopped: false })).toContain('Enable local Whisper (English + Hebrew)');
    const downloading = html({ kind: 'downloading', percent: 31 });
    expect(downloading).toContain('Downloading Whisper (31%)…');
    expect(downloading).toContain('Click to stop');
    expect(downloading).toContain('width:31%');
    expect(html({ kind: 'verifying' })).toContain('Verifying Whisper…');
    expect(html({ kind: 'stopping' })).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*Stopping download…/);
    const stopped = html({ kind: 'idle', stopped: true });
    expect(stopped).toMatch(/<button[^>]*>[\s\S]*Download stopped[\s\S]*Click to download again[\s\S]*<\/button>/);
    expect(stopped).toContain('<span role="status" class="sr-only">Download stopped. The partial file was deleted.</span>');
    expect(html({ kind: 'idle', stopped: false })).not.toContain('Download stopped');
  });

  it('starts on the first click and stops on the second', async () => {
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const onStart = vi.fn();
    const onStop = vi.fn();
    const render = (view: HyperVoiceModelDownloadView) =>
      act(async () => root.render(<HyperVoiceModelDownloadButton view={view} onStart={onStart} onStop={onStop} />));
    try {
      await render({ kind: 'idle', stopped: false });
      await act(async () => container.querySelector('button')!.click());
      expect(onStart).toHaveBeenCalledTimes(1);
      expect(onStop).not.toHaveBeenCalled();
      await render({ kind: 'downloading', percent: 31 });
      await act(async () => container.querySelector('button')!.click());
      expect(onStop).toHaveBeenCalledTimes(1);
      expect(onStart).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    }
  });

  it('reads naturally in Hebrew, right to left', async () => {
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    try {
      await withHyperTestLocale('he', async () => {
        await act(async () => root.render(
          <HyperRendererDirectionProvider>
            <HyperVoiceModelDownloadButton view={{ kind: 'downloading', percent: 31 }} onStart={() => undefined} onStop={() => undefined} />
            <HyperVoiceModelDownloadButton view={{ kind: 'idle', stopped: true }} onStart={() => undefined} onStop={() => undefined} />
          </HyperRendererDirectionProvider>,
        ));
        const markup = container.innerHTML;
        expect(markup).toContain('מוריד את Whisper (31%)…');
        expect(markup).toContain('לחץ לעצירה');
        expect(markup).toContain('לחץ להורדה מחדש');
        expect(markup).toContain('ההורדה נעצרה. הקובץ החלקי נמחק.');
        // The progress fill grows from the inline start, so it fills from the right in Hebrew.
        expect(container.querySelector('[style*="width: 31%"], [style*="width:31%"]')?.className).toContain('start-0');
      });
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    }
  });
});

describe('hyperVoiceModelDownloadView', () => {
  it('follows main, with this window\'s own stop first', () => {
    expect(hyperVoiceModelDownloadView('none', whisper(), false)).toEqual({ kind: 'idle', stopped: false });
    expect(hyperVoiceModelDownloadView('none', whisper({ state: 'downloading', downloaded: 310 }), false)).toEqual({ kind: 'downloading', percent: 31 });
    expect(hyperVoiceModelDownloadView('none', whisper({ state: 'downloading', downloaded: SIZE }), false)).toEqual({ kind: 'downloading', percent: 99 });
    expect(hyperVoiceModelDownloadView('starting', whisper(), false)).toEqual({ kind: 'downloading', percent: null });
    expect(hyperVoiceModelDownloadView('none', whisper({ state: 'verifying' }), false)).toEqual({ kind: 'verifying' });
    expect(hyperVoiceModelDownloadView('stopping', whisper({ state: 'downloading', downloaded: 310 }), false)).toEqual({ kind: 'stopping' });
    expect(hyperVoiceModelDownloadView('none', whisper(), true)).toEqual({ kind: 'idle', stopped: true });
  });
});

describe('useHyperVoiceModelDownload', () => {
  let container: HTMLDivElement;
  let root: Root;
  let main: EnvironmentSpeechModel;
  let finishDownload: ((models: EnvironmentSpeechModels) => void) | undefined;
  const voice = {
    models: vi.fn(async () => catalog(main)),
    downloadModel: vi.fn(() => {
      main = whisper({ state: 'downloading', downloaded: 310 });
      return new Promise((resolve) => {
        finishDownload = (value) => resolve({ ok: true, value });
      });
    }),
    cancelModelDownload: vi.fn(async () => {
      if (main.state === 'downloading') {
        main = whisper();
        finishDownload?.({ models: [main] });
      }
      return catalog(main);
    }),
    selectModel: vi.fn(async () => catalog({ ...main, active: true })),
    onModelsChanged: vi.fn(() => () => undefined),
  };
  const onInstalled = vi.fn();
  const onError = vi.fn();
  let latest: ReturnType<typeof useHyperVoiceModelDownload>;
  function Card() {
    latest = useHyperVoiceModelDownload({ active: true, onInstalled, onError });
    return <HyperVoiceModelDownloadButton view={latest.view} onStart={() => void latest.start()} onStop={() => void latest.stop()} />;
  }
  const click = () => act(async () => container.querySelector('button')!.click());
  const text = () => container.textContent ?? '';

  beforeEach(async () => {
    main = whisper();
    finishDownload = undefined;
    vi.clearAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('hypertask', { hyperVoice: voice });
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    await act(async () => root.render(<Card />));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('stops the download it started, says so, and starts fresh on the next click', async () => {
    expect(voice.onModelsChanged).toHaveBeenCalled();
    await click();
    expect(voice.downloadModel).toHaveBeenCalledWith(MULTILINGUAL_RECOMMENDED_MODEL_ID);
    await act(async () => void (await latest.stop()));
    expect(voice.cancelModelDownload).toHaveBeenCalledWith(MULTILINGUAL_RECOMMENDED_MODEL_ID);
    expect(latest.view).toEqual({ kind: 'idle', stopped: true });
    expect(text()).toContain('Download stopped. The partial file was deleted.');
    expect(onInstalled).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();

    await click();
    expect(voice.downloadModel).toHaveBeenCalledTimes(2);
    expect(text()).not.toContain('Download stopped');
  });

  it('shows a download started in Settings and stops it from the overlay', async () => {
    main = whisper({ state: 'downloading', downloaded: 420 });
    await act(async () => {
      const changed = voice.onModelsChanged.mock.calls.at(-1) as unknown as [() => void] | undefined;
      changed?.[0]();
    });
    await vi.waitFor(() => expect(text()).toMatch(/Downloading Whisper \(42%\)….*Click to stop/));
    await click();
    await vi.waitFor(() => expect(voice.cancelModelDownload).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(text()).toContain('Download stopped'));
    expect(voice.downloadModel).not.toHaveBeenCalled();
  });

  it('keeps a download that finished as the stop arrived', async () => {
    await click();
    voice.cancelModelDownload.mockImplementationOnce(async () => {
      main = whisper({ state: 'installed' });
      finishDownload?.({ models: [main] });
      return catalog(main);
    });
    await act(async () => void (await latest.stop()));
    await vi.waitFor(() => expect(onInstalled).toHaveBeenCalledTimes(1));
    expect(voice.selectModel).toHaveBeenCalledWith(MULTILINGUAL_RECOMMENDED_MODEL_ID);
    expect(latest.view).toEqual({ kind: 'idle', stopped: false });
  });
});
