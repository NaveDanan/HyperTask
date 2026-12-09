// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';
import type { HyperHubSetupScope, HyperHubSnapshot } from '@shared/HyperTaskHub';

// Settings → Task Hub when its setup changes elsewhere (a Hyper-Bot change the owner approved, another window): the page
// shows it at once, or, while the owner is editing, says so instead of letting Save silently undo the other change.

const hub = vi.hoisted(() => ({ scope: null as HyperHubSetupScope | null }));
vi.mock('@/features/hyper-task-hub/state/HyperTaskHubClient', () => ({
  HyperTaskHubClient: { getSetupScope: vi.fn(async () => ({ scopeGeneration: 1, revision: 1, scope: hub.scope })) },
}));
const store = vi.hoisted(() => ({ current: null as null | ReturnType<typeof makeStore> }));
function makeStore() {
  return create(() => ({
    snapshot: null as HyperHubSnapshot | null, error: null as string | null,
    load: vi.fn(async () => {}), getSetupOptions: vi.fn(async () => ({ jira: { configured: false }, outlook: { available: false }, newsletter: { configured: false, gantt: false, projects: [] } })),
    setSetupScope: vi.fn(async () => {}), previewWeights: vi.fn(async () => ({ ok: false })), saveWeights: vi.fn(async () => ({ ok: true })),
  }));
}
vi.mock('@/features/hyper-task-hub/state/useHyperTaskHub', () => ({
  useHyperTaskHub: Object.assign((selector: (state: unknown) => unknown) => store.current!(selector as never), { getState: () => store.current!.getState() }),
}));
vi.mock('@/features/jira/logic/HyperJiraRegistry', () => ({ getHyperJiraStore: () => ({ getState: () => ({ config: null }) }) }));
vi.mock('@/features/view/view-service', () => ({ ViewBackendService: { getAllViews: async () => ({ ok: true, value: { items: [] } }) } }));
vi.mock('@/backend/events', () => ({ DatabaseEventGetDatabase: async () => ({ ok: false }) }));

import { HyperTaskHubSettings } from './HyperTaskHubSettings';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) act(() => mounted!.root.unmount());
  mounted?.container.remove();
  mounted = null;
});

const scope = (aliases: string[]): HyperHubSetupScope => ({
  jiraProjects: [], nativeViews: [{ databaseId: 'db', viewId: 'board' }], aliases, zone: 'Asia/Jerusalem', workdays: [0, 1, 2, 3, 4],
  hours: { start: '09:00', end: '18:00' }, breaks: [], daysOff: [],
});
const snapshot = (scopeGeneration: number) => ({
  scopeGeneration, revision: 1, asOf: { kind: 'instant', iso: '2026-12-08T10:00:00.000Z' }, tasks: [], ranking: [], sources: [],
  settings: { setupComplete: true, zone: 'Asia/Jerusalem', workdays: [0, 1, 2, 3, 4], weights: { slack: 45, importance: 25, unblocking: 20, age: 10 } },
}) as unknown as HyperHubSnapshot;
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0)); });
const names = (container: HTMLElement) => container.querySelector<HTMLInputElement>('#hyper-hub-aliases')!;
const type = (input: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const saveButton = (container: HTMLElement) => [...container.querySelectorAll('button')].find(button => /save/i.test(button.textContent ?? '') && !/weights/i.test(button.textContent ?? ''))!;

async function mount() {
  store.current = makeStore();
  store.current.setState({ snapshot: snapshot(1) });
  hub.scope = scope(['Dana']);
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted = { root, container };
  act(() => root.render(<HyperTaskHubSettings userId="7" />));
  await settle();
  return container;
}

describe('Settings → Task Hub when the setup changes elsewhere', () => {
  it('shows a change from elsewhere at once while the owner is not editing', async () => {
    const container = await mount();
    expect(names(container).value).toBe('Dana');
    hub.scope = scope(['Dana', 'דנה']);
    act(() => store.current!.setState({ snapshot: snapshot(2) }));
    await settle();
    expect(names(container).value).toBe('Dana, דנה');
    expect(container.querySelector('[data-hyper-hub-changed-elsewhere]')).toBeNull();
  });

  it('keeps the owner’s edits, says the settings changed elsewhere, and keeps Save off until Reload', async () => {
    const container = await mount();
    type(names(container), 'Dana Levi');
    expect(saveButton(container).disabled).toBe(false);
    // A bot turns something off while the owner edits: saving now would undo it.
    hub.scope = scope(['Dana', 'Bot change']);
    act(() => store.current!.setState({ snapshot: snapshot(2) }));
    await settle();
    expect(names(container).value).toBe('Dana Levi');
    const notice = container.querySelector('[data-hyper-hub-changed-elsewhere]');
    expect(notice).not.toBeNull();
    expect(saveButton(container).disabled).toBe(true);
    await act(async () => { notice!.querySelector('button')!.click(); });
    await settle();
    expect(names(container).value).toBe('Dana, Bot change');
    expect(container.querySelector('[data-hyper-hub-changed-elsewhere]')).toBeNull();
  });
});
