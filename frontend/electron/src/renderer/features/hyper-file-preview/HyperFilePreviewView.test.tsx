// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { HyperFilePreviewView, type HyperFilePreviewApi } from './HyperFilePreviewView';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
afterEach(() => { document.body.innerHTML = ''; });

it('previews a text file past 1 MB whole: find reaches its last line and no notice says it was cut', async () => {
  const text = 'log line with some padding to make it longer\n'.repeat(40_000) + 'the very last marker\n';
  expect(new TextEncoder().encode(text).byteLength).toBeGreaterThan(1024 * 1024);
  const data = new TextEncoder().encode(text);
  const api = {
    readFile: vi.fn(async () => ({ ok: true as const, value: { name: 'big.log', size: data.byteLength, data } })),
    saveFile: vi.fn(), launchFile: vi.fn(), revealFile: vi.fn(),
  } as unknown as HyperFilePreviewApi;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<HyperFilePreviewView tab={{ id: 't1', target: { botId: 'scout', name: 'big.log' }, revision: 0 }} api={api} origin="Bot files" onPatch={() => {}} />));
  for (let tries = 0; tries < 100 && !container.querySelector('.hfp-source'); tries++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  const region = container.querySelector<HTMLElement>('.hfp-source')!;
  expect(container.querySelector('.hfp-notice')).toBeNull();
  await act(async () => { region.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true })); });
  await act(async () => {
    const input = container.querySelector<HTMLInputElement>('.hfp-find__input')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'very last marker');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(container.querySelector('.hfp-find__count')?.textContent).toBe('1/1');
  act(() => root.unmount());
});
