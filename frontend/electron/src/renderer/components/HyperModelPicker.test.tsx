// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { hyperEncode, type HyperModelGroup } from '@shared/HyperModels';
import { HyperModelPicker } from './HyperModelPicker';
import { HyperBotsOutbox } from '@/features/hyper-bots/HyperBotsController';

const groups: HyperModelGroup[] = [{ id: 'primary', name: 'Studio', defaultModel: 'basic',
  models: [{ id: 'basic' }, { id: 'pro', efforts: ['low', 'high'], defaultEffort: 'high', fast: true }] }];
const render = (model: string) => renderToStaticMarkup(<HyperModelPicker model={model} groups={groups} onModel={vi.fn()} />);
afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); document.body.innerHTML = ''; });

it('shows reasoning effort and Fast only for supported models, with an unset effort reading Default', () => {
  expect(render('basic')).not.toMatch(/Reasoning effort|Fast mode/);
  expect(render('legacy')).toContain('legacy');
  expect(render('pro')).toMatch(/aria-label="Reasoning effort"[^]*Default/);
  const picked = render(hyperEncode({ endpoint: 'primary', id: 'pro', effort: 'low', fast: true }));
  expect(picked).toMatch(/aria-label="Reasoning effort"[^]*Low/);
  expect(picked).toMatch(/aria-label="Fast mode"[^>]*aria-pressed="true"/);
});

it('restores the bot composer choice per user and forgets it when returning to bot defaults', () => {
  const picked = hyperEncode({ endpoint: 'primary', id: 'pro', effort: 'low', fast: true });
  new HyperBotsOutbox('user1').setModel(picked);
  expect(new HyperBotsOutbox('user1').getModel()).toBe(picked);
  expect(new HyperBotsOutbox('user2').getModel()).toBe('');
  new HyperBotsOutbox('user1').setModel('');
  expect(new HyperBotsOutbox('user1').getModel()).toBe('');
});

const catalog: HyperModelGroup[] = [{ id: 'primary', name: '', defaultModel: 'gpt-6.1-sol', models: [
  { id: 'gpt-6.1-sol', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { id: 'claude-opus-5-5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'high' },
  { id: 'claude-opus-5.5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'high' },
  { id: 'gpt-4-0613' }, { id: 'gpt-4o-2024-08-06' }, { id: 'mai-code-2-flash' },
] }];

async function mount(model: string, { groups: list = catalog, fallback = 'gpt-6.1-sol' }: { groups?: HyperModelGroup[]; fallback?: string } = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const onModel = vi.fn();
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const rerender = async (next: string) => act(async () => root.render(<HyperModelPicker model={next} groups={list} onModel={onModel} defaultLabel="Bot default" fallback={fallback} />));
  await rerender(model);
  const input = () => document.querySelector<HTMLInputElement>('.hyper-model-search input')!;
  const key = async (name: string, init: KeyboardEventInit = {}) => act(async () => { input().dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init })); });
  const type = async (text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), text);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
  const open = async () => act(async () => host.querySelector<HTMLButtonElement>('.hyper-model-trigger')!.click());
  const rows = () => [...document.querySelectorAll<HTMLElement>('.hyper-model-list [role=option]')];
  const highlighted = () => document.querySelector<HTMLElement>('.hyper-model-list [data-highlighted]');
  return { host, onModel, input, key, type, open, rows, highlighted, rerender, unmount: () => act(() => root.unmount()) };
}

it('names the bot default, dedupes aliases, folds older models and navigates by keyboard', async () => {
  const ui = await mount('');
  try {
    expect(ui.host.querySelector('.hyper-model-trigger')?.textContent).toBe('GPT-6.1 Sol');
    await ui.open();
    expect(ui.input()).not.toBeNull();
    const names = () => ui.rows().map(row => row.querySelector('.hyper-model-name')?.textContent);
    expect(names()).toEqual(['Bot default', 'GPT-6.1 Sol', 'Older models', 'Claude Opus 5.5', 'MAI Code 2 Flash']);
    expect(ui.rows()[0].querySelector('.hyper-model-hint')?.textContent).toBe('GPT-6.1 Sol');
    expect(ui.rows()[0].getAttribute('aria-selected')).toBe('true');
    expect(ui.input().getAttribute('aria-activedescendant')).toBe(ui.rows()[0].id);
    // No per-row effort noise.
    expect(document.querySelector('.hyper-model-list')?.textContent).not.toMatch(/Model default|High/);
    await ui.key('End');
    expect(ui.highlighted()?.textContent).toBe('MAI Code 2 Flash');
    await ui.key('ArrowDown');
    expect(ui.highlighted()?.textContent).toBe('Bot default' + 'GPT-6.1 Sol');
    await ui.key('ArrowDown'); await ui.key('ArrowDown');
    expect(ui.highlighted()?.textContent).toContain('Older models');
    await ui.key('Enter');
    expect(ui.highlighted()?.getAttribute('aria-expanded')).toBe('true');
    expect(names()).toEqual(['Bot default', 'GPT-6.1 Sol', 'Hide older models', 'GPT-4o (2024-08-06)', 'GPT-4 (0613)', 'Claude Opus 5.5', 'MAI Code 2 Flash']);
    expect(ui.onModel).not.toHaveBeenCalled();
    await ui.key('ArrowDown');
    expect(ui.highlighted()?.title).toBe('gpt-4o-2024-08-06');
    await ui.key('ArrowDown'); await ui.key('Enter');
    expect(ui.onModel).toHaveBeenLastCalledWith('gpt-4-0613');
    expect(document.querySelector('.hyper-model-search')).toBeNull();
    await ui.open();
    await ui.type('claude');
    expect(names()).toEqual(['Claude Opus 5.5']);
    expect(ui.rows()[0].title).toBe('claude-opus-5.5');
    await ui.key('Enter');
    expect(ui.onModel).toHaveBeenLastCalledWith('claude-opus-5.5');
    await ui.open();
    await ui.type('zzz');
    expect(document.querySelector('.hyper-model-empty')?.textContent).toBe('No matching models');
    await ui.key('Escape');
    expect(document.querySelector('.hyper-model-search')).toBeNull();
  } finally { await ui.unmount(); }
});

it('keeps a selected dashed alias, stars favorites into their own section and switches provider tabs', async () => {
  const ui = await mount(hyperEncode({ endpoint: 'primary', id: 'claude-opus-5-5', effort: 'medium' }));
  try {
    expect(ui.host.querySelector('.hyper-model-trigger')?.textContent).toBe('Claude Opus 5.5');
    expect(ui.host.querySelector('[aria-label="Reasoning effort"]')?.textContent).toContain('Medium');
    await ui.open();
    const opus = ui.rows().find(row => row.title === 'claude-opus-5-5')!;
    expect(opus.getAttribute('aria-selected')).toBe('true');
    expect(ui.rows().some(row => row.title === 'claude-opus-5.5')).toBe(false);
    await act(async () => opus.querySelector<HTMLButtonElement>('.hyper-model-star')!.click());
    expect(JSON.parse(localStorage.getItem('hypertask.hyperModels.favorites.v1.local')!)).toEqual([hyperEncode({ endpoint: 'primary', id: 'claude-opus-5-5' })]);
    expect([...document.querySelectorAll('.hyper-model-heading')].map(node => node.textContent)).toEqual(['Favorites', 'OpenAI', 'Microsoft']);
    expect(ui.onModel).not.toHaveBeenCalled();
    const tabs = [...document.querySelectorAll<HTMLButtonElement>('.hyper-model-rail-button')];
    expect(tabs.map(tab => tab.getAttribute('aria-label'))).toEqual(['All models', 'Favorites', 'OpenAI', 'Anthropic', 'Microsoft']);
    await act(async () => tabs[2].click());
    expect(ui.rows().map(row => row.title || row.textContent)).toEqual(['gpt-6.1-sol', 'Older models2']);
    await act(async () => tabs[1].click());
    expect(ui.rows().map(row => row.title)).toEqual(['claude-opus-5-5']);
    // Choosing another model and returning restores the effort chosen for this one.
    await act(async () => tabs[0].click());
    await ui.type('mai'); await ui.key('Enter');
    expect(ui.onModel).toHaveBeenLastCalledWith('mai-code-2-flash');
  } finally { await ui.unmount(); }
});

it('keeps a model starred under its dashed alias after switching to another model', async () => {
  const ui = await mount(hyperEncode({ endpoint: 'primary', id: 'claude-opus-5-5' }));
  try {
    await ui.open();
    await act(async () => ui.rows().find(row => row.title === 'claude-opus-5-5')!.querySelector<HTMLButtonElement>('.hyper-model-star')!.click());
    // The row reverts to the dotted spelling once the dashed one is no longer selected.
    await ui.rerender('gpt-6.1-sol');
    const opus = ui.rows().find(row => row.title === 'claude-opus-5.5')!;
    expect(opus.querySelector('.hyper-model-star')?.getAttribute('data-favorite')).toBe('true');
    expect([...document.querySelectorAll('.hyper-model-heading')].map(node => node.textContent)).toContain('Favorites');
    await act(async () => opus.click());
    // Requests keep the exact listed ID.
    expect(ui.onModel).toHaveBeenLastCalledWith('claude-opus-5.5');
  } finally { await ui.unmount(); }
});

it('shows an inherited effort and Fast and keeps Fast when the effort changes', async () => {
  const inherited = hyperEncode({ endpoint: 'primary', id: 'pro', effort: 'low', fast: true });
  const ui = await mount('', { groups, fallback: inherited });
  try {
    expect(ui.host.querySelector('[aria-label="Reasoning effort"] [data-slot=select-value]')?.textContent).toBe('Low');
    expect(ui.host.querySelector('[aria-label="Fast mode"]')?.getAttribute('aria-pressed')).toBe('true');
    await act(async () => {
      const trigger = ui.host.querySelector<HTMLButtonElement>('[aria-label="Reasoning effort"]')!;
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    await act(async () => [...document.querySelectorAll<HTMLElement>('.hyper-effort-menu [role=option]')].find(item => item.textContent === 'High')!.click());
    expect(ui.onModel).toHaveBeenLastCalledWith(hyperEncode({ endpoint: 'primary', id: 'pro', effort: 'high', fast: true }));
    await act(async () => ui.host.querySelector<HTMLButtonElement>('[aria-label="Fast mode"]')!.click());
    expect(ui.onModel).toHaveBeenLastCalledWith(hyperEncode({ endpoint: 'primary', id: 'pro', effort: 'low' }));
  } finally { await ui.unmount(); }
});

it('toggles the highlighted model as a favorite with Ctrl+D or Cmd+D and announces it', async () => {
  const ui = await mount('');
  try {
    await ui.open();
    expect(ui.input().getAttribute('aria-keyshortcuts')).toBe('Control+D Meta+D');
    const status = () => document.querySelector('.hyper-model-announce')?.textContent;
    // The inherited default row has no star; the shortcut does nothing there.
    await ui.key('d', { ctrlKey: true });
    expect(localStorage.getItem('hypertask.hyperModels.favorites.v1.local')).toBeNull();
    await ui.key('ArrowDown');
    expect(ui.highlighted()?.title).toBe('gpt-6.1-sol');
    await ui.key('d', { ctrlKey: true });
    expect(JSON.parse(localStorage.getItem('hypertask.hyperModels.favorites.v1.local')!)).toEqual(['gpt-6.1-sol']);
    expect(status()).toBe('GPT-6.1 Sol added to favorites');
    expect(ui.highlighted()?.title).toBe('gpt-6.1-sol');
    await ui.key('D', { metaKey: true });
    expect(JSON.parse(localStorage.getItem('hypertask.hyperModels.favorites.v1.local')!)).toEqual([]);
    expect(status()).toBe('GPT-6.1 Sol removed from favorites');
    expect(ui.onModel).not.toHaveBeenCalled();
    expect(document.querySelector('.hyper-model-search')).not.toBeNull();
  } finally { await ui.unmount(); }
});

it('keeps a model whose ID is "default" apart from the inherited default row', async () => {
  const ui = await mount('', { groups: [{ id: 'primary', name: '', defaultModel: 'basic', models: [{ id: 'basic' }, { id: 'default' }] }], fallback: 'basic' });
  try {
    await ui.open();
    const ids = ui.rows().map(row => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ui.rows().filter(row => row.getAttribute('aria-selected') === 'true').map(row => row.textContent)).toEqual(['Bot default' + 'basic']);
    expect(document.querySelectorAll('.hyper-model-list [data-highlighted]')).toHaveLength(1);
    await ui.key('End'); await ui.key('Enter');
    expect(ui.onModel).toHaveBeenLastCalledWith('default');
  } finally { await ui.unmount(); }
});
