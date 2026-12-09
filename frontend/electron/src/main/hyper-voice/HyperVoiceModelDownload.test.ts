// Stopping a speech model download from the voice overlay or Settings → Voice: the transfer is aborted, the partial
// file is deleted and the model reads as not downloaded, while a download that already passed its digest still lands.
import * as NodeFs from 'node:fs/promises';
import * as NodeOs from 'node:os';
import * as NodePath from 'node:path';
import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import * as NodePathLayer from '@effect/platform-node/NodePath';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Stream from 'effect/Stream';
import { FetchHttpClient } from 'effect/http';
import { afterEach, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ contents: 'HyperTask test speech model. '.repeat(512) }));

// A small catalog model, so a whole download fits in a test.
vi.mock('./model', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./model')>();
  const { createHash } = await import('node:crypto');
  const model = {
    ...actual.SPEECH_MODELS[0]!,
    id: 'test/whisper',
    revision: 'test',
    filename: 'test-whisper.gguf',
    size: Buffer.byteLength(fixture.contents),
    sha256: createHash('sha256').update(fixture.contents).digest('hex'),
  };
  return {
    ...actual,
    SPEECH_MODELS: [model],
    DEFAULT_SPEECH_MODEL_ID: model.id,
    getSpeechModel: (id: string) => (id === model.id ? model : undefined),
  };
});

const HostProcess = await import('./HostProcess');
const SpeechModelStore = await import('./SpeechModelStore');
const SpeechService = await import('./SpeechService');
const VoiceSettings = await import('./VoiceSettings');

const MODEL_ID = 'test/whisper';
const MODEL_URL = 'https://huggingface.co/test/whisper/resolve/test/test-whisper.gguf';
const bytes = new TextEncoder().encode(fixture.contents);

/** How the fake Hugging Face answers the model request; Silero always answers 404, as when offline. */
type Answer = 'full' | 'half-then-stall' | 'no-response';

function harness() {
  const state = {
    answer: 'full' as Answer,
    requests: [] as Array<{ signal: AbortSignal; range: string | null }>,
    /** Runs when the verified partial file is renamed into place, before the rename itself. */
    beforeRename: undefined as (() => void) | undefined,
    /** Holds the digest of a downloaded partial file, so the stop lands during verification. */
    stallDigest: false,
  };
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const signal = init?.signal ?? new AbortController().signal;
    if (url !== MODEL_URL) return new Response(null, { status: 404 });
    state.requests.push({ signal, range: new Headers(init?.headers).get('range') });
    const aborted = () => signal.reason ?? new DOMException('Aborted', 'AbortError');
    if (state.answer === 'no-response')
      return new Promise<Response>((_, reject) => signal.addEventListener('abort', () => reject(aborted()), { once: true }));
    const headers = { 'content-length': String(bytes.byteLength) };
    if (state.answer === 'full') return new Response(bytes, { status: 200, headers });
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, bytes.byteLength / 2));
        signal.addEventListener('abort', () => controller.error(aborted()), { once: true });
      },
    });
    return new Response(body, { status: 200, headers });
  }) as unknown as typeof globalThis.fetch;
  const fileSystem = Layer.effect(
    FileSystem.FileSystem,
    Effect.map(FileSystem.FileSystem, (fs) => ({
      ...fs,
      stream: (path: string, options?: Parameters<FileSystem.FileSystem['stream']>[1]) =>
        state.stallDigest && path.endsWith('.part') ? Stream.never : fs.stream(path, options),
      rename: (from: string, to: string) =>
        from.endsWith('.part')
          ? Effect.sync(() => state.beforeRename?.()).pipe(
              Effect.andThen(Effect.sleep('50 millis')),
              Effect.andThen(fs.rename(from, to)),
            )
          : fs.rename(from, to),
    })),
  ).pipe(Layer.provide(NodeFileSystem.layer));
  return { state, fetch, fileSystem };
}

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) await NodeFs.rm(directory, { recursive: true, force: true });
});

async function speechService() {
  const directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), 'hyper-voice-stop-'));
  directories.push(directory);
  const models = NodePath.join(directory, 'models');
  const { state, fetch, fileSystem } = harness();
  const platform = Layer.mergeAll(
    fileSystem,
    NodePathLayer.layer,
    SecureRandom.layerWebCrypto,
    FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch))),
    // An empty home, so no Hugging Face cache or Handy copy is linked instead of downloading.
    Layer.succeed(HostProcess.HomeDirectory, directory),
  );
  const store = SpeechModelStore.layer(models).pipe(Layer.provide(platform));
  const settings = VoiceSettings.layer(NodePath.join(directory, 'settings.json'));
  const runtime = ManagedRuntime.make(SpeechService.layer.pipe(Layer.provide(Layer.mergeAll(store, settings))));
  const run = <A, E>(use: (service: typeof SpeechService.SpeechService.Service) => Effect.Effect<A, E>) =>
    runtime.runPromise(Effect.gen(function* () { return yield* use(yield* SpeechService.SpeechService); }));
  const model = async () => (await run((service) => service.models(false))).models[0]!;
  const files = async () => NodeFs.readdir(models).catch(() => [] as string[]);
  return { state, run, model, files, models, dispose: () => runtime.dispose() };
}

describe('stopping a speech model download', () => {
  it('aborts the transfer, deletes the partial file and lets the next click start fresh', async () => {
    const speech = await speechService();
    try {
      speech.state.answer = 'half-then-stall';
      const changes = speech.run((service) => service.downloadChanges.pipe(Stream.take(2), Stream.runCollect));
      const download = speech.run((service) => service.downloadModel(MODEL_ID));
      await vi.waitFor(async () => expect((await speech.model()).downloaded).toBe(bytes.byteLength / 2));
      expect(await speech.model()).toMatchObject({ state: 'downloading' });
      expect((await speech.files()).filter((name) => name.endsWith('.part'))).toHaveLength(1);

      const stopped = await speech.run((service) => service.cancelDownload(MODEL_ID));
      expect(stopped.models[0]).toMatchObject({ state: 'downloadable', active: false });
      expect(stopped.models[0]!.downloaded).toBeUndefined();
      expect((await download).models[0]!.state).toBe('downloadable');
      expect(speech.state.requests[0]!.signal.aborted).toBe(true);
      expect(await speech.files()).toEqual([]);
      expect(Array.from(await changes)).toHaveLength(2);

      speech.state.answer = 'full';
      const again = await speech.run((service) => service.downloadModel(MODEL_ID));
      expect(again.models[0]!.state).toBe('installed');
      expect(speech.state.requests).toHaveLength(2);
      expect(speech.state.requests[1]!.range).toBeNull();
      expect((await speech.files()).sort()).toEqual(['test-whisper.gguf', 'test-whisper.gguf.verified']);
    } finally {
      await speech.dispose();
    }
  });

  it('stops at the very start, before the server answers', async () => {
    const speech = await speechService();
    try {
      speech.state.answer = 'no-response';
      const download = speech.run((service) => service.downloadModel(MODEL_ID));
      await vi.waitFor(() => expect(speech.state.requests).toHaveLength(1));
      expect(await speech.model()).toMatchObject({ state: 'downloading', downloaded: 0 });

      const stopped = await speech.run((service) => service.cancelDownload(MODEL_ID));
      expect(stopped.models[0]!.state).toBe('downloadable');
      expect((await download).models[0]!.state).toBe('downloadable');
      expect(speech.state.requests[0]!.signal.aborted).toBe(true);
      expect(await speech.files()).toEqual([]);
    } finally {
      await speech.dispose();
    }
  });

  it('stops during verification without leaving a model behind', async () => {
    const speech = await speechService();
    try {
      speech.state.stallDigest = true;
      const download = speech.run((service) => service.downloadModel(MODEL_ID));
      await vi.waitFor(async () => expect((await speech.model()).state).toBe('verifying'));

      const stopped = await speech.run((service) => service.cancelDownload(MODEL_ID));
      expect(stopped.models[0]!.state).toBe('downloadable');
      expect((await download).models[0]!.state).toBe('downloadable');
      expect(await speech.files()).toEqual([]);
    } finally {
      await speech.dispose();
    }
  });

  it('keeps a download that finishes as the stop arrives', async () => {
    const speech = await speechService();
    try {
      let stop: Promise<{ models: ReadonlyArray<{ state: string }> }> | undefined;
      speech.state.beforeRename = () => {
        stop = speech.run((service) => service.cancelDownload(MODEL_ID));
      };
      const download = await speech.run((service) => service.downloadModel(MODEL_ID));
      expect(stop).toBeDefined();
      expect((await stop!).models[0]!.state).toBe('installed');
      expect(download.models[0]!.state).toBe('installed');
      expect((await speech.files()).sort()).toEqual(['test-whisper.gguf', 'test-whisper.gguf.verified']);
      expect(await NodeFs.readFile(NodePath.join(speech.models, 'test-whisper.gguf'), 'utf8')).toBe(fixture.contents);
    } finally {
      await speech.dispose();
    }
  });

  it('does nothing when no download is running', async () => {
    const speech = await speechService();
    try {
      const stopped = await speech.run((service) => service.cancelDownload(MODEL_ID));
      expect(stopped.models[0]!.state).toBe('downloadable');
      expect(speech.state.requests).toEqual([]);
    } finally {
      await speech.dispose();
    }
  });
});
