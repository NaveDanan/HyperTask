// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { HYPER_BOTS_DEFAULT_SETTINGS, type HyperBotsEvent, type HyperBotsSnapshot } from '@shared/HyperBots';
import type { HyperBotFileTarget } from '@shared/HyperBotFiles';
import { HyperBotsOutbox, type HyperBotsViewState } from './HyperBotsController';
import { HyperBotsView, type HyperBotActions } from './HyperBotScreen';
import { HYPER_FILE_PREVIEW_EMPTY, hyperFilePreviewActions as A, useHyperFilePreviewStore } from '../hyper-file-preview/HyperFilePreviewStore';

const snapshot: HyperBotsSnapshot = {
  settings: HYPER_BOTS_DEFAULT_SETTINGS, roomId: 'ops', messages: [], runs: [], approvals: [],
  connections: { model: { ready: true, detail: 'gpt-x at https://host/v1', defaultModel: 'gpt-x' }, outlook: { ready: false, problem: 'Off' }, jira: { ready: false, problem: 'Off' } },
};
const state: HyperBotsViewState = { phase: 'ready', snapshot, models: ['gpt-x'], sending: false, saving: false, deciding: [] };
const actions: HyperBotActions = { select: vi.fn(), reload: vi.fn(), send: vi.fn(), decide: vi.fn(), saveSettings: vi.fn() };

const resize: Array<(width: number) => void> = [];
let listeners: Array<(event: HyperBotsEvent) => void> = [];
let text = 'first';
const bytes = (value: string) => new TextEncoder().encode(value);
const api = {
  readFile: vi.fn(async (target: HyperBotFileTarget) => ({ ok: true as const, value: { name: target.name, size: bytes(text).byteLength, data: bytes(text) } })),
  saveFile: vi.fn(), launchFile: vi.fn(), revealFile: vi.fn(),
  onEvent: vi.fn((listener: (event: HyperBotsEvent) => void) => { listeners.push(listener); return () => { listeners = listeners.filter(row => row !== listener); }; }),
};

beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.innerWidth = 1280;
  globalThis.ResizeObserver = class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(element: Element) { resize.push(width => this.callback([{ target: element, contentRect: { width } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver)); }
    unobserve() {} disconnect() {}
  } as unknown as typeof ResizeObserver;
  (window as unknown as { hypertask: unknown }).hypertask = { hyperBots: api };
});

let mounted: { root: Root; container: HTMLElement } | undefined;
afterEach(() => {
  if (mounted) act(() => mounted!.root.unmount());
  mounted?.container.remove();
  mounted = undefined;
  resize.length = 0;
});

const settle = async (ms = 0) => { for (let i = 0; i < 5; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); }); };
async function mount() {
  useHyperFilePreviewStore.getState().update('u:ops', () => A.open(HYPER_FILE_PREVIEW_EMPTY, { botId: 'scout', name: 'notes.txt' }));
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(<HyperBotsView userId="u" state={state} outbox={new HyperBotsOutbox()} actions={actions} />));
  await settle();
  return container;
}
/** Reports the width the chat and the preview share to the screen's size observer. */
const share = (width: number) => act(() => { for (const report of resize) report(width); });
const mode = (root: HTMLElement) => root.querySelector('.hfp-panel')?.getAttribute('data-preview-panel-mode');

it('shows the preview beside the chat when they share a common laptop width, and as a modal sheet only below that', async () => {
  const root = await mount();
  // A 1280px window less the app's 56px rail and 330px bot list.
  share(894);
  expect(mode(root)).toBe('inline');
  expect(root.querySelector('.hfp-scrim')).toBeNull();
  expect(root.querySelector('main.chat')?.hasAttribute('inert')).toBe(false);
  share(720);
  expect(mode(root)).toBe('inline');
  share(719);
  expect(mode(root)).toBe('sheet');
  expect(root.querySelector('.hfp-scrim')).not.toBeNull();
  // The chat behind the sheet takes no focus.
  expect(root.querySelector('main.chat')?.hasAttribute('inert')).toBe(true);
});

it('reads the shown file again after a bot finishes a tool step or a run, once per burst', async () => {
  text = 'first';
  const root = await mount();
  share(894);
  expect(root.querySelector('.hfp-line__text')?.textContent).toBe('first');
  const reads = api.readFile.mock.calls.length;
  text = 'second';
  // A step that has not finished does not read the file.
  act(() => { for (const listener of listeners) listener({ type: 'message', roomId: 'ops', messageId: 'm' }); });
  await settle(60);
  expect(api.readFile.mock.calls.length).toBe(reads);
  act(() => {
    for (const listener of listeners) {
      listener({ type: 'agent', roomId: 'ops', runId: 'r', event: { kind: 'tool.completed' } as never });
      listener({ type: 'run', roomId: 'ops', runId: 'r', status: 'done' });
    }
  });
  await settle(80);
  expect(api.readFile.mock.calls.length).toBe(reads + 1);
  expect(root.querySelector('.hfp-line__text')?.textContent).toBe('second');
});
