// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { hyperDecode, hyperEncode, type HyperModelGroup } from '@shared/HyperModels';
import { hyperModelsChanged } from '@/components/HyperModelPicker';
import { useHyperAppModels } from './HyperAppModels';

const key = 'hypertask.hyperApps.model.v1';
const groups: HyperModelGroup[] = [
  { id: 'primary', name: 'Work', defaultModel: 'basic', models: [
    { id: 'hidden', hidden: true, efforts: ['minimal'] }, { id: 'basic' },
    { id: 'custom', name: 'Studio', efforts: ['low', 'high'], defaultEffort: 'high', fast: true },
  ] },
  { id: '00000000-0000-4000-8000-000000000000', name: 'OpenCode', defaultModel: 'custom',
    models: [{ id: 'custom', name: 'Studio', efforts: ['low', 'max'] }] },
];

let result: ReturnType<typeof useHyperAppModels>;
function Picker({ enabled }: { enabled: boolean }) {
  result = useHyperAppModels(false, enabled);
  return result.picker;
}
async function mount(data: HyperModelGroup[], enabled = true) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const catalog = vi.fn(async () => ({ ok: true, value: data }));
  vi.stubGlobal('hypertask', { aiEndpoint: { catalog } });
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const render = async (enabled: boolean, key = 'first') => act(async () => root.render(<Picker key={key} enabled={enabled} />));
  await render(enabled);
  const open = async (selector: string) => {
    const trigger = container.querySelector<HTMLButtonElement>(selector)!;
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
  };
  const pick = async () => act(async () => container.querySelector<HTMLButtonElement>('.hyper-model-trigger')!.click());
  return { container, catalog, render, open, pick, unmount: () => act(() => { root.unmount(); container.remove(); }) };
}
const buttons = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const click = async (element: HTMLElement) => act(async () => element.click());
afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

it('does not query models in local mode and keeps a disabled picker and empty transport without endpoints', async () => {
  const ui = await mount([], false);
  try {
    await act(async () => { window.dispatchEvent(new Event(hyperModelsChanged)); });
    expect(ui.catalog).not.toHaveBeenCalled();
    await ui.render(true);
    expect(ui.catalog).toHaveBeenCalledOnce();
    expect(result.ready).toBe(false);
    expect(result.transport).toEqual({ kind: 'endpoint', model: '' });
    expect(result.privacy).toContain('Settings');
    expect(ui.container.querySelector('button')?.disabled).toBe(true);
    expect(ui.container.textContent).toContain('Choose model');
  } finally { ui.unmount(); }
});

it('replaces the retired testing choice, groups visible models and remembers endpoint and effort after remount', async () => {
  localStorage.setItem(key, hyperEncode({ endpoint: 'opencode', id: 'retired-model', effort: 'xhigh' }));
  const ui = await mount(groups);
  try {
    expect(result.transport.model).toBe('basic');
    expect(result.privacy).toContain('Work');
    expect(localStorage.getItem(key)).toBeNull();
    expect(ui.container.querySelector('[aria-label="Reasoning effort"]')).toBeNull();
    await ui.pick();
    expect(buttons('.hyper-model-list [role=option]')).toHaveLength(3);
    expect(document.querySelector('.hyper-model-list')?.textContent).not.toContain('hidden');
    const matches = buttons('.hyper-model-list [role=option]');
    await click(matches.at(-1)!);
    expect(result.privacy).toContain('OpenCode');
    expect(hyperDecode(result.transport.model)).toMatchObject({ endpoint: groups[1].id, id: 'custom' });
    await ui.open('[aria-label="Reasoning effort"]');
    const levels = buttons('.hyper-effort-menu [role=option]');
    expect(levels.map(item => item.textContent)).toEqual(['Default', 'Low', 'Maximum']);
    await click(levels[1]);
    const selected = hyperEncode({ endpoint: groups[1].id, id: 'custom', effort: 'low' });
    expect(localStorage.getItem(key)).toBe(selected);
    await ui.render(true, 'second');
    expect(result.transport.model).toBe(selected);
    expect(ui.container.querySelector('[aria-label="Reasoning effort"] [data-slot=select-value]')?.textContent).toBe('Low');
  } finally { ui.unmount(); }
});

it('keeps unavailable endpoint selections blocked instead of sending to another provider', async () => {
  localStorage.setItem(key, hyperEncode({ endpoint: groups[1].id, id: 'custom', effort: 'low' }));
  const ui = await mount(groups.slice(0, 1));
  try {
    expect(result.ready).toBe(false);
    expect(result.transport.model).toBe('');
    expect(result.privacy).toContain('unavailable');
  } finally { ui.unmount(); }
});

it('drops unsupported saved settings before building and clears the route on switching to local mode', async () => {
  localStorage.setItem(key, hyperEncode({ endpoint: 'primary', id: 'basic', effort: 'max', fast: true }));
  const ui = await mount(groups);
  try {
    expect(result.transport.model).toBe('basic');
    expect(result.ready).toBe(true);
    await ui.render(false);
    expect(result.ready).toBe(false);
    expect(result.transport.model).toBe('');
    ui.catalog.mockClear();
    await act(async () => { window.dispatchEvent(new Event(hyperModelsChanged)); });
    expect(ui.catalog).not.toHaveBeenCalled();
  } finally { ui.unmount(); }
});

it('searches endpoints, changes the current effort and preserves Fast', async () => {
  localStorage.setItem(key, hyperEncode({ endpoint: 'primary', id: 'custom', effort: 'high', fast: true }));
  const ui = await mount(groups);
  try {
    await ui.pick();
    const input = document.querySelector<HTMLInputElement>('[aria-label="Search models or endpoints"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'work');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const matches = buttons('.hyper-model-list [role=option]');
    expect(matches).toHaveLength(2);
    await click(matches[1]);
    await ui.open('[aria-label="Reasoning effort"]');
    await click(buttons('.hyper-effort-menu [role=option]').find(item => item.textContent === 'Low')!);
    expect(hyperDecode(result.transport.model)).toEqual({ endpoint: 'primary', id: 'custom', effort: 'low', fast: true });
    await ui.pick();
    await click(buttons('.hyper-model-list [role=option]').find(item => item.querySelector('.hyper-model-name')?.textContent === 'basic')!);
    expect(result.transport.model).toBe('basic');
    expect(ui.container.querySelector('[aria-label="Reasoning effort"]')).toBeNull();
    await ui.pick();
    await click(buttons('.hyper-model-list [role=option]').find(item => item.title === 'custom')!);
    expect(hyperDecode(result.transport.model).effort).toBe('low');
  } finally { ui.unmount(); }
});
