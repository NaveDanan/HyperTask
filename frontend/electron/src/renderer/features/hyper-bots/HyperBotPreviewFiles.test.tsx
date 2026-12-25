// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { HYPER_BOTS_DEFAULT_SETTINGS, type HyperBotsEvent, type HyperBotsSettings, type HyperBotsSnapshot } from '@shared/HyperBots';
import type { HyperBotFileTarget } from '@shared/HyperBotFiles';
import { HyperBotsOutbox, type HyperBotsViewState } from './HyperBotsController';
import { HyperBotsView, type HyperBotActions } from './HyperBotScreen';
import { hyperBotPreviewEntries, hyperBotScopedPreviewApi } from './HyperBotPreviewFiles';
import { HYPER_FILE_PREVIEW_EMPTY, useHyperFilePreviewStore } from '../hyper-file-preview/HyperFilePreviewStore';

const project = '44444444-4444-4444-8444-444444444444';
const other = '55555555-5555-4555-8555-555555555555';
const labels = { memory: 'Memory', soul: 'Soul' };
const brain = (path: string) => ({ path, content: 'abc' });
const names = (entries: ReturnType<typeof hyperBotPreviewEntries>) => entries.map(entry => [...entry.folder, entry.target.name].join('/'));

it('lists a direct chat\'s files as the Files dialog does: the bot\'s at the top, its memory and soul, then each project', () => {
  const entries = hyperBotPreviewEntries({
    bots: [{ id: 'scout', name: 'Scout', files: [{ name: 'notes.txt', size: 3 }, { name: 'MEMORY.md', size: 9 }], brain: [brain('memory/people.md'), brain('soul/voice.md'), brain('memory/deep/x.md')] }],
    projects: [{ projectId: project, name: 'Launch', files: [{ name: 'plan.md', size: 6 }] }, { projectId: other, name: 'memory', files: [{ name: 'x.md', size: 1 }] }],
    group: false, labels,
  });
  expect(names(entries)).toEqual(['notes.txt', 'MEMORY.md', 'Memory/people.md', 'Soul/voice.md', 'Launch/plan.md', 'memory (55555555)/x.md']);
  expect(entries.map(entry => entry.target)).toEqual([
    { botId: 'scout', name: 'notes.txt' }, { botId: 'scout', name: 'MEMORY.md' },
    { botId: 'scout', name: 'people.md', folder: 'memory' }, { botId: 'scout', name: 'voice.md', folder: 'soul' },
    { botId: 'scout', name: 'plan.md', projectId: project, projectName: 'Launch' }, { botId: 'scout', name: 'x.md', projectId: other, projectName: 'memory' },
  ]);
  expect(entries[2]!.size).toBe(3);
});

it('lists a group chat\'s files in a folder per member bot, and the project folders once', () => {
  const entries = hyperBotPreviewEntries({
    bots: [
      { id: 'scout', name: 'Helper', files: [{ name: 'a.txt', size: 1 }], brain: [brain('memory/m.md')] },
      { id: 'scribe', name: 'Helper', files: [{ name: 'b.txt', size: 1 }], brain: [] },
    ],
    projects: [{ projectId: project, name: 'Helper (scout)', files: [{ name: 'plan.md', size: 6 }] }],
    group: true, labels,
  });
  expect(names(entries)).toEqual(['Helper (scout)/a.txt', 'Helper (scout)/Memory/m.md', 'Helper (scribe)/b.txt', 'Helper (scout) (44444444)/plan.md']);
  expect(entries.at(-1)!.target).toMatchObject({ botId: 'scout', projectId: project });
  // Bots whose ids share a beginning still get folders of their own.
  const twins = hyperBotPreviewEntries({
    bots: [{ id: 'assistant', name: 'Assistant', files: [{ name: 'a.txt', size: 1 }], brain: [] }, { id: 'assistant-2', name: 'Assistant', files: [{ name: 'a.txt', size: 1 }], brain: [] }],
    projects: [], group: true, labels,
  });
  expect(names(twins)).toEqual(['Assistant (assistant)/a.txt', 'Assistant (assistant-2)/a.txt']);
});

it('reads a bot file addressed without its instance only while its bot is in the conversation', async () => {
  const base = { readFile: vi.fn(async () => ({ ok: true as const, value: { name: 'a', size: 0, data: new Uint8Array() } })), saveFile: vi.fn(), launchFile: vi.fn(), revealFile: vi.fn() };
  const scoped = hyperBotScopedPreviewApi(base as never, new Set(['scout']));
  expect((await scoped.readFile({ botId: 'scout', name: 'a.txt' })).ok).toBe(true);
  // A reply's file names its bot's instance, and project files belong to the account.
  expect((await scoped.readFile({ botId: 'gone', name: 'a.txt', botInstance: '66666666-6666-4666-8666-666666666666' })).ok).toBe(true);
  expect((await scoped.readFile({ botId: 'gone', name: 'a.txt', projectId: project })).ok).toBe(true);
  expect(await scoped.readFile({ botId: 'gone', name: 'a.txt' })).toMatchObject({ ok: false, message: 'This bot folder is unavailable.' });
  expect(await scoped.revealFile({ botId: 'gone', name: 'a.txt' })).toMatchObject({ ok: false });
  expect(base.readFile).toHaveBeenCalledTimes(3);
  expect(base.revealFile).not.toHaveBeenCalled();
});

const snapshot = (settings: HyperBotsSettings, roomId: string): HyperBotsSnapshot => ({
  settings, roomId, messages: [], runs: [], approvals: [],
  connections: { model: { ready: true, detail: 'gpt-x at https://host/v1', defaultModel: 'gpt-x' }, outlook: { ready: false, problem: 'Off' }, jira: { ready: false, problem: 'Off' } },
});
const actions: HyperBotActions = { select: vi.fn(), reload: vi.fn(), send: vi.fn(), decide: vi.fn(), saveSettings: vi.fn() };
const filesOf: Record<string, string[]> = { scout: ['scout.txt'], scribe: ['scribe.txt'], spy: ['secret.txt'] };
const bytes = (value: string) => new TextEncoder().encode(value);
let listeners: Array<(event: HyperBotsEvent) => void> = [];
const api = {
  readFile: vi.fn(async (target: HyperBotFileTarget) => ({ ok: true as const, value: { name: target.name, size: 1, data: bytes('x') } })),
  saveFile: vi.fn(), launchFile: vi.fn(), revealFile: vi.fn(),
  onEvent: vi.fn((listener: (event: HyperBotsEvent) => void) => { listeners.push(listener); return () => { listeners = listeners.filter(row => row !== listener); }; }),
  listFiles: vi.fn(async ({ botId }: { botId: string }) => ({ ok: true as const, value: (filesOf[botId] ?? []).map(name => ({ name, size: 1 })) })),
  notes: vi.fn(async (_input: { botId: string }) => ({ ok: true as const, value: { files: [], revision: '0'.repeat(64), canUndo: false } })),
  listProjectFolders: vi.fn(async () => ({ ok: true as const, value: [] })),
};

beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.innerWidth = 1280;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  (window as unknown as { hypertask: unknown }).hypertask = { hyperBots: api };
});
beforeEach(() => {
  vi.clearAllMocks();
  for (const scope of ['u:ops', 'u:dm-scout']) useHyperFilePreviewStore.getState().update(scope, () => HYPER_FILE_PREVIEW_EMPTY);
});

let mounted: { root: Root; container: HTMLElement } | undefined;
afterEach(() => {
  if (mounted) act(() => mounted!.root.unmount());
  mounted?.container.remove();
  mounted = undefined;
  localStorage.clear();
});
const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
async function mount(settings: HyperBotsSettings, roomId: string) {
  const state: HyperBotsViewState = { phase: 'ready', snapshot: snapshot(settings, roomId), models: ['gpt-x'], sending: false, saving: false, deciding: [] };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(<HyperBotsView userId="u" state={state} outbox={new HyperBotsOutbox()} actions={actions} />));
  await settle();
  return container;
}
const rows = (root: ParentNode) => [...root.querySelectorAll('[role="treeitem"]')].map(row => row.textContent);
const spy = { ...HYPER_BOTS_DEFAULT_SETTINGS.bots[0]!, id: 'spy', name: 'Spy' };

it('shows the panel toggle with no file open; the panel lists the group\'s bots\' files only', async () => {
  const settings: HyperBotsSettings = { ...HYPER_BOTS_DEFAULT_SETTINGS, bots: [...HYPER_BOTS_DEFAULT_SETTINGS.bots, spy] };
  const root = await mount(settings, 'ops');
  const toggle = root.querySelector<HTMLButtonElement>('[data-hfp-toggle]')!;
  expect(toggle.getAttribute('aria-pressed')).toBe('false');
  // Nothing is listed while the panel is closed.
  expect(api.listFiles).not.toHaveBeenCalled();
  await act(async () => toggle.click());
  await settle();
  expect(toggle.getAttribute('aria-pressed')).toBe('true');
  expect(root.querySelector('[aria-label="Ops files"]')).not.toBeNull();
  expect(rows(root)).toEqual(['Scout', 'Scribe']);
  expect(api.listFiles.mock.calls.map(([input]) => input.botId).sort()).toEqual(['scout', 'scribe']);
  expect(api.notes.mock.calls.map(([input]) => input.botId).sort()).toEqual(['scout', 'scribe']);
  await act(async () => root.querySelector<HTMLElement>('[aria-label="Expand all folders"]')!.click());
  expect(rows(root)).toEqual(['Scout', 'scout.txt', 'Scribe', 'scribe.txt']);
  expect(root.textContent).not.toContain('secret.txt');
});

it('in a direct chat, the panel lists the bot\'s files at the top and opens one beside the list', async () => {
  const settings: HyperBotsSettings = { ...HYPER_BOTS_DEFAULT_SETTINGS, bots: [...HYPER_BOTS_DEFAULT_SETTINGS.bots, spy], rooms: [...HYPER_BOTS_DEFAULT_SETTINGS.rooms, { id: 'dm-scout', name: 'Scout', kind: 'direct', botIds: ['scout'] }] };
  const root = await mount(settings, 'dm-scout');
  await act(async () => root.querySelector<HTMLButtonElement>('[data-hfp-toggle]')!.click());
  await settle();
  expect(rows(root)).toEqual(['scout.txt']);
  expect(api.listFiles.mock.calls.map(([input]) => input.botId)).toEqual(['scout']);
  await act(async () => root.querySelector<HTMLElement>('[role="treeitem"]')!.click());
  await settle();
  expect(api.readFile).toHaveBeenCalledWith({ botId: 'scout', name: 'scout.txt' });
  expect(root.querySelector('.hfp-explorer')?.classList.contains('is-column')).toBe(true);
  expect(root.querySelector('[aria-label="Browse Bot files"]')).not.toBeNull();
});

it('lists again once after a burst of memory changes of this room\'s bots, and not for other rooms', async () => {
  const root = await mount(HYPER_BOTS_DEFAULT_SETTINGS, 'ops');
  await act(async () => root.querySelector<HTMLButtonElement>('[data-hfp-toggle]')!.click());
  await settle();
  const before = api.listFiles.mock.calls.length;
  const emit = (event: HyperBotsEvent) => act(() => { for (const listener of listeners) listener(event); });
  emit({ type: 'memory', roomId: 'elsewhere', botId: 'scout' });
  emit({ type: 'memory', roomId: 'ops', botId: 'spy' });
  for (let i = 0; i < 4; i++) emit({ type: 'memory', roomId: 'ops', botId: 'scout' });
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
  // One listing: each of the two bots once.
  expect(api.listFiles.mock.calls.length - before).toBe(2);
});
