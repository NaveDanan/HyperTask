// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeAll, expect, it, vi } from 'vitest';

const closeCurrentTab = vi.fn();
vi.mock('../tabs/tabs-store', () => ({ tabsActions: { closeCurrentTab, selectTab: vi.fn() }, useTabsStore: { getState: () => ({ currentIndex: 0 }) } }));
vi.mock('@/startup/kv', () => ({ KeyValueStorage: { set: vi.fn() } }));
vi.mock('@/theme/appearance-store', () => ({ appearanceActions: {}, effectiveBrightness: () => 'light', useAppearanceStore: { getState: () => ({}) } }));
vi.mock('./home-setting-store', () => ({ homeSettingActions: {}, useHomeSettingStore: { getState: () => ({}) } }));
vi.mock('./notifiers', () => ({ createNewPage: { emit: vi.fn() }, openSettings: { emit: vi.fn() }, renameSelectedView: { emit: vi.fn() }, switchToNextSpace: { emit: vi.fn() }, toggleCommandPalette: { emit: vi.fn() } }));

const { useHomeHotKeys } = await import('./hotkeys');
const { hyperRegisterTabShortcuts } = await import('./HyperTabShortcuts');

beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  function Keys() { useHomeHotKeys(); return null; }
  const container = document.createElement('div');
  document.body.append(container);
  act(() => createRoot(container).render(<Keys />));
});

const press = (init: KeyboardEventInit) => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ctrlKey: true, ...init });
  document.body.dispatchEvent(event);
  return event;
};

it('Ctrl+W closes the preview tab of a page that takes it, and the app tab otherwise; Ctrl+Shift+T reopens', () => {
  let open = true;
  const close = vi.fn(() => open);
  const reopen = vi.fn(() => true);
  const unregister = hyperRegisterTabShortcuts({ close, reopen });
  expect(press({ key: 'w' }).defaultPrevented).toBe(true);
  expect(close).toHaveBeenCalledTimes(1);
  expect(closeCurrentTab).not.toHaveBeenCalled();
  open = false;
  press({ key: 'w' });
  expect(closeCurrentTab).toHaveBeenCalledTimes(1);
  expect(press({ key: 'T', shiftKey: true, code: 'KeyT' }).defaultPrevented).toBe(true);
  expect(reopen).toHaveBeenCalledTimes(1);
  // A Hebrew layout reports another letter for the W key: the preview still takes it, the app tab does not close.
  open = true;
  expect(press({ key: 'ו', code: 'KeyW' }).defaultPrevented).toBe(true);
  expect(close).toHaveBeenCalledTimes(3);
  open = false;
  expect(press({ key: 'ו', code: 'KeyW' }).defaultPrevented).toBe(false);
  expect(closeCurrentTab).toHaveBeenCalledTimes(1);
  // On AZERTY the W key types Z: Ctrl+Z stays undo, the preview does not take it.
  open = true;
  expect(press({ key: 'z', code: 'KeyW' }).defaultPrevented).toBe(false);
  // An accented Latin letter, or AltGr typing a character, is not the shortcut either.
  expect(press({ key: 'å', code: 'KeyW' }).defaultPrevented).toBe(false);
  expect(press({ key: 'ש', code: 'KeyW', altKey: true }).defaultPrevented).toBe(false);
  expect(close).toHaveBeenCalledTimes(4);
  unregister();
  // Nothing to reopen: the key passes on.
  expect(press({ key: 'T', shiftKey: true, code: 'KeyT' }).defaultPrevented).toBe(false);
  press({ key: 'w' });
  expect(closeCurrentTab).toHaveBeenCalledTimes(2);
});
