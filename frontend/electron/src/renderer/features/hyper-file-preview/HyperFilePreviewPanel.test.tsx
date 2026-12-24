// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import type { HyperBotFileTarget } from '@shared/HyperBotFiles';
import { HyperFilePreviewPanel } from './HyperFilePreviewPanel';
import { HYPER_FILE_PREVIEW_EMPTY, hyperFilePreviewActions as A, type HyperFilePreviewPanelState } from './HyperFilePreviewStore';
import type { HyperFilePreviewApi } from './HyperFilePreviewView';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) act(() => mounted!.root.unmount());
  mounted?.container.remove();
  mounted = null;
  localStorage.clear();
});

const bytes = (text: string) => new TextEncoder().encode(text);
function fakeApi(files: Record<string, string>): HyperFilePreviewApi & { [K in keyof HyperFilePreviewApi]: ReturnType<typeof vi.fn> } {
  return {
    readFile: vi.fn(async (target: HyperBotFileTarget) => target.name in files
      ? { ok: true as const, value: { name: target.name, size: bytes(files[target.name]!).byteLength, data: bytes(files[target.name]!) } }
      : { ok: false as const, kind: 'state' as const, message: 'This file was removed or changed.' }),
    saveFile: vi.fn(async () => ({ ok: true as const, value: true })),
    launchFile: vi.fn(async () => ({ ok: true as const, value: undefined })),
    revealFile: vi.fn(async () => ({ ok: true as const, value: undefined })),
  } as never;
}

let state: HyperFilePreviewPanelState = HYPER_FILE_PREVIEW_EMPTY;
async function mount(names: string[], api: HyperFilePreviewApi, options: { mode?: 'inline' | 'sheet'; direction?: 'ltr' | 'rtl'; maximized?: boolean } = {}) {
  const initial = A.setMaximized(names.reduce<HyperFilePreviewPanelState>((panel, name) => A.open(panel, { botId: 'scout', name }), HYPER_FILE_PREVIEW_EMPTY), options.maximized ?? false);
  function Harness() {
    const [panel, setPanel] = useState(initial);
    state = panel;
    return <div dir={options.direction ?? 'ltr'}><HyperFilePreviewPanel panel={panel} mode={options.mode ?? 'inline'} direction={options.direction ?? 'ltr'} api={api}
      originOf={() => 'Bot files'} measureRow={() => 2000} update={change => setPanel(change)} /></div>;
  }
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(<Harness />));
  await settle();
  return container;
}
const settle = async () => { for (let i = 0; i < 5; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
const byLabel = (root: ParentNode, label: string) => root.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const tabNames = (root: ParentNode) => [...root.querySelectorAll('.hfp-tab__name')].map(node => node.textContent);

it('shows the active text file with line numbers, its size, and copy, save, open and show-in-folder actions', async () => {
  const api = fakeApi({ 'a.txt': 'first\nsecond\n', 'b.docx': 'PK' });
  const root = await mount(['b.docx', 'a.txt'], api);
  expect(tabNames(root)).toEqual(['b.docx', 'a.txt']);
  expect(api.readFile).toHaveBeenCalledWith({ botId: 'scout', name: 'a.txt' });
  expect([...root.querySelectorAll('.hfp-line__number')].map(node => node.textContent)).toEqual(['1', '2']);
  expect([...root.querySelectorAll('.hfp-line__text')].map(node => node.textContent)).toEqual(['first', 'second']);
  expect(root.querySelector('.hfp-crumbs')?.textContent).toContain('13 B');
  for (const [label, call] of [['Save file', api.saveFile], ['Open in default app', api.launchFile], ['Show in folder', api.revealFile]] as const) {
    await act(async () => byLabel(root, label)!.click());
    expect(call).toHaveBeenCalledWith({ botId: 'scout', name: 'a.txt' });
  }
  expect(byLabel(root, 'Copy contents')).not.toBeNull();
});

it('shows a clear fallback with Open for a type without a renderer yet', async () => {
  const api = fakeApi({ 'b.docx': 'PK' });
  const root = await mount(['b.docx'], api);
  expect(root.textContent).toContain('No preview for this file');
  expect(root.textContent).toContain('Open it in an app that supports docx files.');
  const open = [...root.querySelectorAll('button')].find(button => button.textContent === 'Open')!;
  await act(async () => open.click());
  expect(api.launchFile).toHaveBeenCalledWith({ botId: 'scout', name: 'b.docx' });
});

it('shows why a file could not be read, and Try again reads it again', async () => {
  const api = fakeApi({});
  const root = await mount(['gone.txt'], api);
  expect(root.querySelector('[role="alert"]')?.textContent).toContain('This file was removed or changed.');
  await act(async () => [...root.querySelectorAll('button')].find(button => button.textContent === 'Try again')!.click());
  await settle();
  expect(api.readFile).toHaveBeenCalledTimes(2);
});

it('renders CSV as a table and Markdown rendered, each with a source toggle', async () => {
  // The table's rows are virtualised: give the scroll area a size, which happy-dom does not lay out.
  const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  onTestFinished(() => { height.mockRestore(); width.mockRestore(); });
  const api = fakeApi({ 'data.csv': 'name,city\nDana,Haifa\n', 'notes.md': '# Title\n\nBody' });
  const root = await mount(['notes.md', 'data.csv'], api);
  expect([...root.querySelectorAll('[role="columnheader"]')].map(cell => cell.textContent)).toEqual(['name', 'city']);
  expect([...root.querySelectorAll('[role="cell"]')].map(cell => cell.textContent)).toEqual(['Dana', 'Haifa']);
  await act(async () => byLabel(root, 'Show source')!.click());
  await settle();
  expect(root.querySelector('.hfp-source')).not.toBeNull();
  expect(state.tabs[1]).toMatchObject({ rendered: false });
  await act(async () => root.querySelectorAll<HTMLElement>('.hfp-tab__name')[0]!.click());
  await settle();
  expect(root.querySelector('.hfp-markdown h1')?.textContent).toBe('Title');
});

it('closes a tab by its X and by middle click; closing the last tab closes the panel', async () => {
  const api = fakeApi({ 'a.txt': 'a', 'b.txt': 'b' });
  const root = await mount(['a.txt', 'b.txt'], api);
  await act(async () => byLabel(root, 'Close b.txt')!.click());
  expect(tabNames(root)).toEqual(['a.txt']);
  const tab = root.querySelector('.hfp-tab')!;
  await act(async () => { tab.dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true })); });
  expect(state).toMatchObject({ open: false, tabs: [] });
});

it('Escape closes the narrow-window sheet, and restores a maximised panel', async () => {
  const api = fakeApi({ 'a.txt': 'a' });
  let root = await mount(['a.txt'], api, { mode: 'sheet' });
  await act(async () => { root.querySelector('.hfp-panel')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  expect(state.open).toBe(false);
  expect(state.tabs).toHaveLength(1);
  act(() => mounted!.root.unmount());
  mounted = null;
  root = await mount(['a.txt'], api, { maximized: true });
  expect(root.querySelector('.hfp-resize')).toBeNull();
  await act(async () => { root.querySelector('.hfp-panel')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  expect(state).toMatchObject({ open: true, maximized: false });
});

it('grows by the arrow that points away from the panel: left in English, right in Hebrew', async () => {
  const api = fakeApi({ 'a.txt': 'a' });
  for (const [direction, grow, shrink] of [['ltr', 'ArrowLeft', 'ArrowRight'], ['rtl', 'ArrowRight', 'ArrowLeft']] as const) {
    const root = await mount(['a.txt'], api, { direction });
    const handle = root.querySelector<HTMLElement>('[role="separator"]')!;
    expect(handle.getAttribute('aria-valuenow')).toBe('540');
    await act(async () => { handle.dispatchEvent(new KeyboardEvent('keydown', { key: grow, bubbles: true, cancelable: true })); });
    expect(handle.getAttribute('aria-valuenow')).toBe('556');
    await act(async () => { handle.dispatchEvent(new KeyboardEvent('keydown', { key: shrink, shiftKey: true, bubbles: true, cancelable: true })); });
    expect(handle.getAttribute('aria-valuenow')).toBe('492');
    // The width is remembered.
    expect(localStorage.getItem('hypertask.hyperFilePreview.width')).toBe('492');
    act(() => mounted!.root.unmount());
    mounted = null;
    localStorage.clear();
  }
});

it('animates its width for an open or close only, not when it is restored open', async () => {
  const api = fakeApi({ 'a.txt': 'a' });
  const root = await mount(['a.txt'], api);
  const panel = root.querySelector('.hfp-panel')!;
  expect(panel.classList.contains('is-animated')).toBe(false);
  await act(async () => [...root.querySelectorAll<HTMLElement>('.hfp-tabbar button')].at(-1)!.click());
  expect(state.open).toBe(false);
  expect(panel.classList.contains('is-animated')).toBe(true);
});

it('Escape works while focus stays in the chat, and a hidden maximised panel takes no room', async () => {
  const api = fakeApi({ 'a.txt': 'a' });
  // Opened from a chat card, focus stays outside the sheet.
  let root = await mount(['a.txt'], api, { mode: 'sheet' });
  await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  expect(state.open).toBe(false);
  act(() => mounted!.root.unmount());
  mounted = null;
  root = await mount(['a.txt'], api, { maximized: true });
  await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  expect(state).toMatchObject({ open: true, maximized: false });
  // Hiding a maximised panel leaves it closed, not stretched across the chat.
  await act(async () => byLabel(root, 'Maximize preview')!.click());
  await act(async () => byLabel(root, 'Hide file preview')!.click());
  expect(state).toMatchObject({ open: false, maximized: true });
  expect(root.querySelector('.hfp-panel')!.className).not.toContain('is-maximized');
});
