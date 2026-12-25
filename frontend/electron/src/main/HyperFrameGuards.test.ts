import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import type { Session } from 'electron';
import { hyperBlockedFrameRequest, hyperDownloadAllowed, hyperFrameInSandbox, hyperRendererOrigin, registerHyperDownloadGuard } from './HyperFrameGuards';

type Frame = { url: string; origin?: string; parent: Frame | null };
const app: Frame = { url: 'file:///C:/HyperTask/out/renderer/index.html', origin: 'file://', parent: null };
const preview: Frame = { url: 'hyper-app://preview-0b9c/', origin: 'null', parent: app };
const srcdoc: Frame = { url: 'about:srcdoc', origin: 'null', parent: preview };
const blobChild: Frame = { url: 'blob:null/1234', origin: 'null', parent: srcdoc };
const appFrame: Frame = { url: 'hyper-app://sandbox/k', origin: 'null', parent: app };
const editorPreview: Frame = { url: 'about:srcdoc', origin: 'null', parent: app };

it('places a frame inside a hyper-app: page, however deep, and nothing else', () => {
  for (const frame of [preview, srcdoc, blobChild, appFrame]) expect(hyperFrameInSandbox(frame), frame.url).toBe(true);
  // The document editor's own sandbox="" preview is a srcdoc child of the app page, not of a hyper-app: page.
  for (const frame of [app, editorPreview, null, undefined]) expect(hyperFrameInSandbox(frame)).toBe(false);
  // A frame being torn down cannot be read; the app page's own requests must not stop on that.
  const disposed = { get url(): string { throw new Error('Render frame was disposed'); }, parent: null };
  expect(hyperFrameInSandbox(disposed)).toBe(false);
});

it('places a frame however many frames deep it is, as a file of nested srcdoc frames can go past any fixed depth', () => {
  const chain = (top: Frame, length: number) => { let frame = top; for (let i = 0; i < length; i++) frame = { url: 'about:srcdoc', origin: 'null', parent: frame }; return frame; };
  for (const length of [63, 64, 65, 70, 200]) {
    expect(hyperFrameInSandbox(chain(preview, length)), `${length} deep`).toBe(true);
    expect(hyperBlockedFrameRequest({ url: 'http://127.0.0.1:9/static?d=secret', frame: chain(preview, length) as never, initiatorOrigin: 'null' }), `${length} deep`).toBe(true);
    // The document editor's own nested previews stay outside, however deep.
    expect(hyperFrameInSandbox(chain(app, length)), `app ${length} deep`).toBe(false);
  }
});

it('refuses http(s) and ws(s) requests from hyper-app: frames, as an Alt+click on a link sends them', () => {
  const blocked = (url: string, frame: Frame | null) => hyperBlockedFrameRequest({ url, frame: frame as never });
  for (const url of ['https://example.invalid/?d=secret', 'http://127.0.0.1:9/x', 'ws://127.0.0.1:9/', 'WSS://example.invalid/'])
    for (const frame of [preview, srcdoc, appFrame]) expect(blocked(url, frame), `${url} from ${frame.url}`).toBe(true);
  // The app page and the document editor preview keep their requests; the page's own document and data loads too.
  expect(blocked('https://example.invalid/', app)).toBe(false);
  expect(blocked('https://example.invalid/', editorPreview)).toBe(false);
  expect(blocked('https://example.invalid/', null)).toBe(false);
  expect(blocked('hyper-app://preview-0b9c/', preview)).toBe(false);
  expect(blocked('data:text/plain,x', preview)).toBe(false);
});

it('refuses a web request whose frame is already gone when a sandboxed page started it, as a page that removes its child frame on click does', () => {
  const blocked = (initiatorOrigin: string | undefined, frame: unknown) => hyperBlockedFrameRequest({ url: 'http://127.0.0.1:9/alt?d=secret', frame: frame as never, initiatorOrigin });
  const disposed = { get url(): string { throw new Error('Render frame was disposed'); }, parent: null };
  // A sandboxed page (opaque origin) or a hyper-app: page, with no frame left, or one that can no longer be read.
  for (const initiator of ['null', 'hyper-app://preview-0b9c', 'hyper-app://sandbox'])
    for (const frame of [null, undefined, disposed]) expect(blocked(initiator, frame), `${initiator} ${String(frame)}`).toBe(true);
  // The app page's own requests, built and in development, and main's net.fetch (no initiator) still pass.
  for (const initiator of ['file://', 'http://localhost:5173', undefined])
    for (const frame of [null, disposed]) expect(blocked(initiator, frame), String(initiator)).toBe(false);
  expect(blocked('file://', app)).toBe(false);
  // A readable frame decides, whoever started the request: the document editor preview keeps its requests.
  expect(blocked('null', editorPreview)).toBe(false);
  expect(hyperBlockedFrameRequest({ url: 'hyper-app://preview-0b9c/', frame: null, initiatorOrigin: 'null' })).toBe(false);
});

it('lets only the app page\'s own blob: downloads through, and refuses the rest before a Save dialog', () => {
  expect(hyperDownloadAllowed('blob:file:///6f1c-theme', 'file://')).toBe(true);
  expect(hyperDownloadAllowed('blob:http://localhost:5173/6f1c', 'http://localhost:5173')).toBe(true);
  for (const url of ['blob:null/6f1c', 'data:text/plain,hostile', 'https://example.invalid/file.zip', 'blob:http://localhost:5173/x', 'blob:file:', 'blob:file://evil/x'])
    expect(hyperDownloadAllowed(url, 'file://'), url).toBe(false);
  expect(hyperRendererOrigin(undefined, false)).toBe('file://');
  expect(hyperRendererOrigin('http://localhost:5173/', false)).toBe('http://localhost:5173');
  // A packaged app always loads the built page, whatever the environment says.
  expect(hyperRendererOrigin('http://localhost:5173/', true)).toBe('file://');
  expect(hyperRendererOrigin('not a url', false)).toBe('file://');

  const session = new EventEmitter();
  registerHyperDownloadGuard(session as unknown as Session, 'file://');
  const download = (url: string) => { const event = { preventDefault: vi.fn() }; session.emit('will-download', event, { getURL: () => url }, {}); return event.preventDefault.mock.calls.length === 0; };
  expect(download('blob:file:///6f1c')).toBe(true);
  expect(download('blob:null/6f1c')).toBe(false);
  expect(download('https://example.invalid/?d=secret')).toBe(false);
});
