// @vitest-environment happy-dom
import { act, useState, type ReactNode } from 'react';
import { createHash } from 'node:crypto';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import type { HyperBotFileTarget } from '@shared/HyperBotFiles';
import { setLocale } from '@/i18n';
import { hyperRunTabShortcut } from '@/features/home/HyperTabShortcuts';
import { HyperFilePreviewPanel } from './HyperFilePreviewPanel';
import { HYPER_FILE_PREVIEW_EMPTY, hyperFilePreviewActions as A, useHyperFilePreviewStore, type HyperFilePreviewPanelState } from './HyperFilePreviewStore';
import { hyperFilePreviewMessageKey, type HyperFilePreviewApi } from './HyperFilePreviewView';
import type { HyperFilePreviewEntry, HyperFilePreviewFiles } from './HyperFilePreviewFiles';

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
let setRefreshKey: (key: string) => void = () => {};
let changePanel: (change: (panel: HyperFilePreviewPanelState) => HyperFilePreviewPanelState) => void = () => {};
let setFiles: (files: HyperFilePreviewFiles) => void = () => {};
async function mount(names: (string | HyperBotFileTarget)[], api: HyperFilePreviewApi, options: { mode?: 'inline' | 'sheet'; direction?: 'ltr' | 'rtl'; maximized?: boolean; before?: ReactNode; files?: HyperFilePreviewFiles } = {}) {
  const initial = A.setOpen(A.setMaximized(names.reduce<HyperFilePreviewPanelState>((panel, name) => A.open(panel, typeof name === 'string' ? { botId: 'scout', name } : name), HYPER_FILE_PREVIEW_EMPTY), options.maximized ?? false), true);
  function Harness() {
    const [panel, setPanel] = useState(initial);
    const [refreshKey, setKey] = useState('0');
    const [files, setFilesState] = useState(options.files);
    setRefreshKey = setKey;
    setFiles = setFilesState;
    changePanel = setPanel;
    state = panel;
    return <div dir={options.direction ?? 'ltr'}>{options.before}<HyperFilePreviewPanel panel={panel} mode={options.mode ?? 'inline'} direction={options.direction ?? 'ltr'} api={api}
      originOf={() => 'Bot files'} measureRow={() => 2000} update={change => setPanel(change)} refreshKey={refreshKey} {...(files && { files })} /></div>;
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
/** Waits for lazily loaded content, which can take longer than a few turns on a busy machine. */
const until = async (ready: () => unknown) => { for (let i = 0; i < 100 && !ready(); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); }); };
const byLabel = (root: ParentNode, label: string) => root.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const tabNames = (root: ParentNode) => [...root.querySelectorAll('.hfp-tab__name')].map(node => node.textContent);

it('shows the active text file with line numbers, its size, and copy, save, open and show-in-folder actions', async () => {
  const api = fakeApi({ 'a.txt': 'first\nsecond\n', 'b.docx': 'PK' });
  const root = await mount(['b.docx', 'a.txt'], api);
  await until(() => root.querySelector('.hfp-line__number'));
  expect(tabNames(root)).toEqual(['b.docx', 'a.txt']);
  expect(api.readFile).toHaveBeenCalledWith({ botId: 'scout', name: 'a.txt' });
  expect([...root.querySelectorAll('.hfp-line__number')].map(node => node.textContent)).toEqual(['1', '2']);
  expect([...root.querySelectorAll('.hfp-line__text')].map(node => node.textContent)).toEqual(['first', 'second']);
  expect(root.querySelector('.hfp-crumbs')?.textContent).toContain('13 B');
  for (const [label, call] of [['Save file', api.saveFile], ['Open a copy in default app', api.launchFile], ['Show in folder', api.revealFile]] as const) {
    await act(async () => byLabel(root, label)!.click());
    expect(call).toHaveBeenCalledWith({ botId: 'scout', name: 'a.txt' });
  }
  expect(byLabel(root, 'Copy contents')).not.toBeNull();
});

it('offers to open a copy only for files that open as a copy; code shows in its folder instead', async () => {
  const api = fakeApi({ 'main.ts': 'const a = 1;\n' });
  const root = await mount(['main.ts'], api);
  expect(byLabel(root, 'Open a copy in default app')).toBeNull();
  expect(byLabel(root, 'Show in folder')).not.toBeNull();
});

it('shows a clear fallback for a type without a renderer, whose button says it shows the file in its folder', async () => {
  const api = fakeApi({ 'b.zip': 'PK' });
  const root = await mount(['b.zip'], api);
  expect(root.textContent).toContain('No preview for this file');
  expect(root.textContent).toContain('Open it in an app that supports zip files.');
  const fallback = root.querySelector('.hfp-fallback')!;
  expect([...fallback.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Show in folder', 'Save file']);
  await act(async () => [...fallback.querySelectorAll('button')][0]!.click());
  expect(api.revealFile).toHaveBeenCalledWith({ botId: 'scout', name: 'b.zip' });
  expect(api.launchFile).not.toHaveBeenCalled();
});

const project = '44444444-4444-4444-8444-444444444444';
function fakeFiles(entries: HyperFilePreviewEntry[] | null, extra: Partial<HyperFilePreviewFiles> = {}): HyperFilePreviewFiles {
  return { label: 'Scout', entries, loading: false, errorKey: null, covers: target => !!target.projectId || target.botId === 'scout', refresh: vi.fn(), ...extra };
}
const listed = [
  { folder: [], target: { botId: 'scout', name: 'a.txt' }, size: 1 },
  { folder: [], target: { botId: 'scout', name: 'b.txt' }, size: 1 },
  { folder: ['Launch'], target: { botId: 'scout', name: 'plan.md', projectId: project, projectName: 'Launch' }, size: 6 },
];
const treeRows = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>('[role="treeitem"]')];
const rowNames = (root: ParentNode) => treeRows(root).map(row => row.textContent);
const press = (node: Element, key: string) => act(async () => { node.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });

it('with no file open, the panel lists the conversation\'s files; a file opens beside the list, which can be hidden', async () => {
  const api = fakeApi({ 'a.txt': 'a', 'b.txt': 'b', 'plan.md': '# Plan' });
  const files = fakeFiles(listed);
  const root = await mount([], api, { files });
  expect(state.open).toBe(true);
  const explorer = byLabel(root, 'File explorer')!;
  expect(explorer.classList.contains('is-fill')).toBe(true);
  expect(byLabel(root, 'Scout files')?.getAttribute('role')).toBe('tree');
  expect(rowNames(root)).toEqual(['Launch', 'a.txt', 'b.txt']);
  await act(async () => treeRows(root)[0]!.click());
  expect(rowNames(root)).toEqual(['Launch', 'plan.md', 'a.txt', 'b.txt']);
  await act(async () => treeRows(root)[1]!.click());
  await settle();
  expect(tabNames(root)).toEqual(['plan.md']);
  expect(api.readFile).toHaveBeenLastCalledWith({ botId: 'scout', name: 'plan.md', projectId: project, projectName: 'Launch' });
  // The list is now a column beside the file, with the file on show selected.
  expect(byLabel(root, 'File explorer')!.classList.contains('is-column')).toBe(true);
  expect(treeRows(root)[1]!.getAttribute('aria-selected')).toBe('true');
  await act(async () => byLabel(root, 'Hide file explorer')!.click());
  expect(byLabel(root, 'File explorer')).toBeNull();
  expect(localStorage.getItem('hypertask.hyperFilePreview.explorerOpen')).toBe('false');
  await act(async () => byLabel(root, 'Show file explorer')!.click());
  expect(byLabel(root, 'File explorer')).not.toBeNull();
  // Searching opens every folder that has a match.
  const search = byLabel(root, 'Search Scout files') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'B.T');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(rowNames(root)).toEqual(['b.txt']);
  await press(search, 'Escape');
  expect(rowNames(root)).toEqual(['Launch', 'plan.md', 'a.txt', 'b.txt']);
});

it('a refreshed list keeps a folder the owner closed closed; a newly shown file opens its folder again', async () => {
  const api = fakeApi({ 'plan.md': '# Plan', 'a.txt': 'a' });
  const root = await mount([{ botId: 'scout', name: 'plan.md', projectId: project }], api, { files: fakeFiles(listed) });
  expect(rowNames(root)).toEqual(['Launch', 'plan.md', 'a.txt', 'b.txt']);
  await act(async () => treeRows(root)[0]!.click());
  expect(rowNames(root)).toEqual(['Launch', 'a.txt', 'b.txt']);
  await act(async () => setFiles(fakeFiles(listed.map(entry => ({ ...entry })))));
  await settle();
  expect(rowNames(root)).toEqual(['Launch', 'a.txt', 'b.txt']);
  await act(async () => treeRows(root)[1]!.click());
  await settle();
  await act(async () => changePanel(current => A.activate(current, current.tabs[0]!.id)));
  await settle();
  expect(rowNames(root)).toEqual(['Launch', 'plan.md', 'a.txt', 'b.txt']);
});

it('too narrow for both, the list covers the file while asked for and goes once a file is picked', async () => {
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.classList.contains('hfp-stage') ? 380 : 0; });
  onTestFinished(() => width.mockRestore());
  const api = fakeApi({ 'a.txt': 'a', 'b.txt': 'b' });
  const root = await mount(['a.txt'], api, { files: fakeFiles(listed) });
  expect(byLabel(root, 'File explorer')).toBeNull();
  await act(async () => byLabel(root, 'Show file explorer')!.click());
  expect(byLabel(root, 'File explorer')!.classList.contains('is-over')).toBe(true);
  expect(root.querySelector('.hfp-stage')!.classList.contains('is-listing')).toBe(true);
  const picked = treeRows(root).find(row => row.textContent === 'b.txt')!;
  picked.focus();
  await act(async () => picked.click());
  await settle();
  expect(tabNames(root)).toEqual(['a.txt', 'b.txt']);
  expect(byLabel(root, 'File explorer')).toBeNull();
  // Focus goes to the picked file's tab, as the row it was on is gone.
  expect(document.activeElement?.getAttribute('role')).toBe('tab');
  expect(document.activeElement?.textContent).toBe('b.txt');
  // The choice for wider panels is not touched.
  expect(localStorage.getItem('hypertask.hyperFilePreview.explorerOpen')).toBeNull();
});

it('says when there are no files, and offers to retry a list that failed', async () => {
  const empty = await mount([], fakeApi({}), { files: fakeFiles([]) });
  expect(empty.textContent).toContain('No files yet.');
  act(() => mounted!.root.unmount());
  mounted = null;
  const files = fakeFiles(null, { errorKey: 'hyperBots.files.listError' });
  const failed = await mount([], fakeApi({}), { files });
  const retry = [...failed.querySelectorAll('button')].find(button => button.textContent?.endsWith('Click to retry.'))!;
  await act(async () => retry.click());
  expect(files.refresh).toHaveBeenCalled();
});

it('moves through the list with the arrow keys, mirrored in Hebrew, and opens a file with Enter', async () => {
  for (const direction of ['ltr', 'rtl'] as const) {
    const api = fakeApi({ 'plan.md': '# Plan' });
    const root = await mount([], api, { files: fakeFiles(listed), direction });
    const [folder] = treeRows(root);
    expect(folder!.tabIndex).toBe(0);
    folder!.focus();
    const inward = direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
    await press(folder!, inward);
    expect(folder!.getAttribute('aria-expanded')).toBe('true');
    await press(folder!, inward);
    expect(document.activeElement?.textContent).toBe('plan.md');
    await press(document.activeElement!, direction === 'rtl' ? 'ArrowRight' : 'ArrowLeft');
    expect(document.activeElement).toBe(folder);
    await press(folder!, 'End');
    expect(document.activeElement?.textContent).toBe('b.txt');
    await press(document.activeElement!, 'Home');
    await press(document.activeElement!, 'ArrowDown');
    await press(document.activeElement!, 'Enter');
    await settle();
    expect(tabNames(root)).toEqual(['plan.md']);
    expect(document.activeElement?.textContent).toBe('plan.md');
    act(() => mounted!.root.unmount());
    mounted?.container.remove();
    mounted = null;
  }
});

it('the folder breadcrumb lists the files beside the shown one and opens them; a folder outside the list has no menu', async () => {
  const api = fakeApi({ 'a.txt': 'a', 'b.txt': 'b' });
  const root = await mount(['a.txt'], api, { files: fakeFiles(listed) });
  await act(async () => byLabel(root, 'Browse Bot files')!.click());
  await settle();
  const items = [...document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  expect(items.map(item => item.textContent)).toEqual(['a.txt', 'b.txt']);
  expect(items[0]!.getAttribute('aria-checked')).toBe('true');
  await act(async () => items[1]!.click());
  await settle();
  expect(tabNames(root)).toEqual(['a.txt', 'b.txt']);
  expect(state.activeId).toBe(state.tabs[1]!.id);
  act(() => mounted!.root.unmount());
  mounted?.container.remove();
  mounted = null;
  const other = await mount([{ botId: 'other', name: 'a.txt' }], api, { files: fakeFiles(listed) });
  expect(other.querySelector('.hfp-crumbs__menu')).toBeNull();
  expect(other.querySelector('.hfp-crumbs__sep')).not.toBeNull();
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
  // The table loads on demand; a first, uncached load can take longer than settle().
  await vi.waitFor(() => expect([...root.querySelectorAll('[role="columnheader"]')].map(cell => cell.textContent)).toEqual(['name', 'city']));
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
  // Hiding a maximised panel restores it, so the next file opens beside the chat.
  await act(async () => byLabel(root, 'Maximize preview')!.click());
  await act(async () => byLabel(root, 'Hide file preview')!.click());
  expect(state).toMatchObject({ open: false, maximized: false });
  expect(root.querySelector('.hfp-panel')!.className).not.toContain('is-maximized');
});

const digest = 'a'.repeat(64);
/** A file the bot has changed in place since a reply's card: reading it by the card's digest fails. */
function changedApi(text: () => string) {
  const api = fakeApi({});
  api.readFile.mockImplementation(async (target: HyperBotFileTarget) => target.digest
    ? { ok: false as const, kind: 'state' as const, message: 'This file was removed or changed.' }
    : { ok: true as const, value: { name: target.name, size: bytes(text()).byteLength, data: bytes(text()) } });
  return api;
}

it('a file opened from its chat card shows its current version once the bot changed it, and its actions use that version', async () => {
  const api = changedApi(() => 'new text\n');
  const root = await mount([{ botId: 'scout', name: 'notes.txt', digest }], api);
  expect(api.readFile).toHaveBeenNthCalledWith(1, { botId: 'scout', name: 'notes.txt', digest });
  expect(api.readFile).toHaveBeenNthCalledWith(2, { botId: 'scout', name: 'notes.txt' });
  expect(root.querySelector('[role="alert"]')).toBeNull();
  expect(root.querySelector('.hfp-line__text')?.textContent).toBe('new text');
  expect(root.querySelector('.hfp-notice')?.textContent).toBe('This file changed after this reply. Showing the current version.');
  // The actions take the version on show, by its digest: a later change by the bot makes them refuse, not take that.
  const shown = { botId: 'scout', name: 'notes.txt', digest: createHash('sha256').update('new text\n').digest('hex') };
  for (const [label, call] of [['Save file', api.saveFile], ['Open a copy in default app', api.launchFile], ['Show in folder', api.revealFile]] as const) {
    await act(async () => byLabel(root, label)!.click());
    expect(call).toHaveBeenCalledWith(shown);
  }
  // The tab keeps the card's digest, so opening the card again shows the notice again.
  expect(state.tabs[0]!.target.digest).toBe(digest);
});

it('a file that is gone says so in the owner\'s language, and an unchanged card file has no notice', async () => {
  const api = fakeApi({ 'same.txt': 'same' });
  const root = await mount([{ botId: 'scout', name: 'same.txt', digest }, { botId: 'scout', name: 'gone.txt', digest }], api);
  expect(root.querySelector('[role="alert"]')?.textContent).toContain('This file was removed or changed.');
  // Without its digest the file is still missing.
  expect(api.readFile).toHaveBeenLastCalledWith({ botId: 'scout', name: 'gone.txt' });
  await setLocale('he');
  try {
    await settle();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('הקובץ הוסר או השתנה.');
    expect(byLabel(root, 'רענן')).not.toBeNull();
  } finally { await setLocale('en-US'); }
  await act(async () => root.querySelectorAll<HTMLElement>('.hfp-tab__name')[0]!.click());
  await settle();
  expect(root.querySelector('.hfp-line__text')?.textContent).toBe('same');
  expect(root.querySelector('.hfp-notice')).toBeNull();
});

it('translates main\'s file errors and leaves other failures to the action\'s own message', () => {
  expect(hyperFilePreviewMessageKey({ message: 'This file is too large to preview.' }, 'hyperBots.preview.loadError')).toBe('hyperBots.preview.tooLarge');
  expect(hyperFilePreviewMessageKey({ message: 'This file exceeds the size limit.' }, 'hyperBots.preview.saveError')).toBe('hyperBots.preview.overLimit');
  expect(hyperFilePreviewMessageKey({ message: 'The operating system could not open this item.' }, 'hyperBots.preview.openError')).toBe('hyperBots.preview.systemOpen');
  expect(hyperFilePreviewMessageKey({ message: 'Choose a destination outside the managed bot folders.' }, 'hyperBots.preview.saveError')).toBe('hyperBots.preview.saveOutside');
  expect(hyperFilePreviewMessageKey({ message: 'hyperBots.preview.gone' }, 'hyperBots.preview.loadError')).toBe('hyperBots.preview.gone');
  expect(hyperFilePreviewMessageKey({ message: 'EPERM: operation not permitted' }, 'hyperBots.preview.saveError')).toBe('hyperBots.preview.saveError');
});

it('reads the shown file again when the bot may have changed it, and on Refresh, without a loading flash', async () => {
  let text = 'one\n';
  const api = changedApi(() => text);
  const root = await mount([{ botId: 'scout', name: 'notes.txt', digest }], api);
  expect(root.querySelector('.hfp-line__text')?.textContent).toBe('one');
  const source = root.querySelector('.hfp-source');
  text = 'two\n';
  await act(async () => setRefreshKey('1'));
  expect(root.querySelector('[role="status"][aria-label="Loading file"]')).toBeNull();
  await settle();
  expect(root.querySelector('.hfp-line__text')?.textContent).toBe('two');
  text = 'three\n';
  await act(async () => byLabel(root, 'Refresh')!.click());
  await settle();
  expect(root.querySelector('.hfp-line__text')?.textContent).toBe('three');
  // The same view stays mounted, so the place in the file is kept.
  expect(root.querySelector('.hfp-source')).toBe(source);
});

it('opening the same unchanged file another way makes the actions use that target', async () => {
  const api = fakeApi({ 'notes.txt': 'same' });
  const root = await mount([{ botId: 'scout', name: 'notes.txt', digest }], api);
  await act(async () => byLabel(root, 'Save file')!.click());
  expect(api.saveFile).toHaveBeenLastCalledWith({ botId: 'scout', name: 'notes.txt', digest });
  // The Files view opens it without a digest.
  await act(async () => changePanel(current => A.open(current, { botId: 'scout', name: 'notes.txt' })));
  await settle();
  await act(async () => byLabel(root, 'Save file')!.click());
  expect(api.saveFile).toHaveBeenLastCalledWith({ botId: 'scout', name: 'notes.txt' });
});

it('Ctrl+W closes the active file tab while the panel is open, and Ctrl+Shift+T reopens it', async () => {
  const api = fakeApi({ 'a.txt': 'a', 'b.txt': 'b' });
  await mount(['a.txt', 'b.txt'], api);
  const run = async (which: 'close' | 'reopen') => {
    let taken = false;
    await act(async () => { taken = hyperRunTabShortcut(which); });
    await settle();
    return taken;
  };
  expect(await run('close')).toBe(true);
  expect(tabNames(mounted!.container)).toEqual(['a.txt']);
  expect(await run('reopen')).toBe(true);
  expect(tabNames(mounted!.container)).toEqual(['a.txt', 'b.txt']);
  expect(state.activeId).toContain('b.txt');
  expect(await run('reopen')).toBe(false);
  // Hidden, the panel passes Ctrl+W on (it then closes the app tab).
  await act(async () => byLabel(mounted!.container, 'Hide file preview')!.click());
  expect(hyperRunTabShortcut('close')).toBe(false);
  act(() => mounted!.root.unmount());
  mounted = null;
  expect(hyperRunTabShortcut('reopen')).toBe(false);
});

it('the narrow-window sheet takes focus when it opens and keeps Tab inside it', async () => {
  // happy-dom does not lay out: every element counts as shown.
  const rects = vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  onTestFinished(() => rects.mockRestore());
  const api = fakeApi({ 'a.txt': 'a' });
  const root = await mount(['a.txt'], api, { mode: 'sheet', before: <button type="button">In the chat</button> });
  const panel = root.querySelector<HTMLElement>('.hfp-panel')!;
  expect(panel.contains(document.activeElement)).toBe(true);
  expect(document.activeElement?.getAttribute('role')).toBe('tab');
  const stops = [...panel.querySelectorAll<HTMLElement>('button, [tabindex]')].filter(node => node.tabIndex >= 0 && !(node as HTMLButtonElement).disabled);
  stops.at(-1)!.focus();
  const forward = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
  act(() => { stops.at(-1)!.dispatchEvent(forward); });
  expect(forward.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(stops[0]);
  const back = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
  act(() => { stops[0]!.dispatchEvent(back); });
  expect(document.activeElement).toBe(stops.at(-1));
  // Focus that left for the page body (switching app tabs blurs it) comes back on Tab.
  (document.activeElement as HTMLElement).blur();
  const fromBody = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
  act(() => { document.body.dispatchEvent(fromBody); });
  expect(fromBody.defaultPrevented).toBe(true);
  expect(panel.contains(document.activeElement)).toBe(true);
});

it('closing the focused tab of the sheet keeps focus in it, and closing the last returns focus to the panel toggle', async () => {
  const rects = vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  onTestFinished(() => rects.mockRestore());
  const api = fakeApi({ 'a.txt': 'a', 'b.txt': 'b' });
  const root = await mount(['a.txt', 'b.txt'], api, { mode: 'sheet', before: <button type="button" data-hfp-toggle>Preview</button> });
  expect(document.activeElement?.textContent).toBe('b.txt');
  await act(async () => { hyperRunTabShortcut('close'); });
  await settle();
  expect(document.activeElement?.textContent).toBe('a.txt');
  await act(async () => { hyperRunTabShortcut('close'); });
  await settle();
  expect(state.open).toBe(false);
  expect(document.activeElement).toBe(root.querySelector('[data-hfp-toggle]'));
});

it('a preview in a background app tab leaves Escape and Ctrl+W to the page on show', async () => {
  const api = fakeApi({ 'a.txt': 'a' });
  await mount(['a.txt'], api, { mode: 'sheet' });
  const had = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'checkVisibility');
  Object.defineProperty(HTMLElement.prototype, 'checkVisibility', { configurable: true, value: () => false });
  onTestFinished(() => { if (had) Object.defineProperty(HTMLElement.prototype, 'checkVisibility', had); else delete (HTMLElement.prototype as { checkVisibility?: unknown }).checkVisibility; });
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  await act(async () => { document.body.dispatchEvent(escape); });
  expect(escape.defaultPrevented).toBe(false);
  expect(state.open).toBe(true);
  expect(hyperRunTabShortcut('close')).toBe(false);
});

it('keeps closed tabs for reopening in memory only', () => {
  const panel = A.close(A.open(A.open(HYPER_FILE_PREVIEW_EMPTY, { botId: 'scout', name: 'a.txt' }), { botId: 'scout', name: 'b.txt' }), 'file:scout:::b.txt');
  useHyperFilePreviewStore.getState().update('scope', () => panel);
  expect(useHyperFilePreviewStore.getState().panels.scope?.closed).toHaveLength(1);
  expect(localStorage.getItem('hypertask.hyperFilePreview.v1')).toContain('a.txt');
  expect(localStorage.getItem('hypertask.hyperFilePreview.v1')).not.toContain('closed');
});
