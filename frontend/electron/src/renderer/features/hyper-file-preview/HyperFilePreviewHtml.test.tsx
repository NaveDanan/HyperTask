// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { HyperBotFileTarget } from '@shared/HyperBotFiles';
import { hyperHtmlPreviewUrl } from '@shared/HyperHtmlPreview';
import { HyperFilePreviewPanel } from './HyperFilePreviewPanel';
import { HYPER_FILE_PREVIEW_EMPTY, hyperFilePreviewActions as A, type HyperFilePreviewPanelState } from './HyperFilePreviewStore';
import { HYPER_FILE_PREVIEW_TEXT_BYTES, type HyperFilePreviewApi } from './HyperFilePreviewView';
import { hyperFilePreviewIsHtml } from './HyperFilePreviewHtml';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  // Main serves the frame's page; happy-dom skips loading it (and logs that it did).
});

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) act(() => mounted!.root.unmount());
  mounted?.container.remove();
  mounted = null;
  Reflect.deleteProperty(window, 'hypertask');
});

const bytes = (text: string) => new TextEncoder().encode(text);
function fakeApi(files: Record<string, string>): HyperFilePreviewApi {
  return {
    readFile: vi.fn(async (target: HyperBotFileTarget) => ({ ok: true as const, value: { name: target.name, size: bytes(files[target.name]!).byteLength, data: bytes(files[target.name]!) } })),
    saveFile: vi.fn(async () => ({ ok: true as const, value: true })),
    launchFile: vi.fn(async () => ({ ok: true as const, value: undefined })),
    revealFile: vi.fn(async () => ({ ok: true as const, value: undefined })),
  } as never;
}
function bridge(open: (input: { html: string }) => Promise<unknown>) {
  const openHtmlPreview = vi.fn(open);
  const closeHtmlPreview = vi.fn(async (_input: { url: string }) => ({ ok: true, value: true }));
  Object.defineProperty(window, 'hypertask', { configurable: true, value: { hyperApps: { openHtmlPreview, closeHtmlPreview } } });
  return Object.assign(openHtmlPreview, { close: closeHtmlPreview });
}

let state: HyperFilePreviewPanelState = HYPER_FILE_PREVIEW_EMPTY;
let drive: (change: (panel: HyperFilePreviewPanelState) => HyperFilePreviewPanelState) => void = () => {};
async function mount(names: string[], api: HyperFilePreviewApi, prepare: (panel: HyperFilePreviewPanelState) => HyperFilePreviewPanelState = panel => panel) {
  const initial = prepare(names.reduce<HyperFilePreviewPanelState>((panel, name) => A.open(panel, { botId: 'scout', name }), HYPER_FILE_PREVIEW_EMPTY));
  function Harness() {
    const [panel, setPanel] = useState(initial);
    state = panel; drive = setPanel;
    return <HyperFilePreviewPanel panel={panel} mode="inline" direction="ltr" api={api} originOf={() => 'Bot files'} measureRow={() => 2000} update={change => setPanel(change)} />;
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

it('treats .html and .htm files as HTML, and nothing else', () => {
  expect(['a.html', 'B.HTM', 'report.Html'].map(hyperFilePreviewIsHtml)).toEqual([true, true, true]);
  expect(['a.xhtml', 'html', 'a.html.txt', 'a.md'].map(hyperFilePreviewIsHtml)).toEqual([false, false, false, false]);
});

it('renders an HTML file as an isolated page by default, with a source toggle', async () => {
  const page = '<!doctype html><h1>Report</h1><script>document.title = "x"</script>';
  const open = bridge(async () => ({ ok: true, value: { url: hyperHtmlPreviewUrl('k1') } }));
  const root = await mount(['report.html'], fakeApi({ 'report.html': page }));
  expect(open).toHaveBeenCalledWith({ html: page });
  const frame = root.querySelector<HTMLIFrameElement>('iframe[data-hyper-html-preview]')!;
  expect(frame.getAttribute('src')).toBe(hyperHtmlPreviewUrl('k1'));
  // Scripts only: no same origin, popups, top navigation, forms, downloads or modals.
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
  expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
  expect(frame.getAttribute('allow')).toContain("clipboard-read 'none'");
  expect(frame.getAttribute('title')).toBe('Contents of report.html');
  expect(root.textContent).toContain('Shown offline');
  expect(byLabel(root, 'Copy contents')).not.toBeNull();
  // The markup is never put into the app's own document.
  expect(root.querySelector('h1')).toBeNull();
  expect(root.querySelector('.hfp-source')).toBeNull();

  await act(async () => byLabel(root, 'Show HTML source')!.click());
  await settle();
  expect(state.tabs[0]).toMatchObject({ rendered: false });
  expect(root.querySelector('iframe')).toBeNull();
  expect(root.querySelector('.hfp-source')?.textContent).toContain('<h1>Report</h1>');
  expect(byLabel(root, 'Show rendered page')).not.toBeNull();
});

it('renders the whole file, not the part the source view shows, and does not say it was cut', async () => {
  const page = '<p>' + 'a'.repeat(HYPER_FILE_PREVIEW_TEXT_BYTES) + '</p><p id="end">end</p>';
  const open = bridge(async () => ({ ok: true, value: { url: hyperHtmlPreviewUrl('k2') } }));
  const root = await mount(['big.htm'], fakeApi({ 'big.htm': page }));
  expect(open.mock.calls[0]![0].html).toBe(page);
  expect(root.textContent).not.toContain('Preview limited to the first 16 MB');
  // Copy would take only the first 16 MB of a page that shows in full, so it waits for the source view.
  expect(byLabel(root, 'Copy contents')).toBeNull();
  expect(byLabel(root, 'Copy preview')).toBeNull();
  await act(async () => byLabel(root, 'Show HTML source')!.click());
  await settle();
  expect(root.textContent).toContain('Preview limited to the first 16 MB');
  expect(byLabel(root, 'Copy preview')).not.toBeNull();
});

it('shows an error with Try again when the page cannot be opened, and no frame', async () => {
  let fail = true;
  const open = bridge(async () => fail ? { ok: false, kind: 'state', message: 'x' } : { ok: true, value: { url: hyperHtmlPreviewUrl('k3') } });
  const root = await mount(['a.html'], fakeApi({ 'a.html': '<p>A</p>' }));
  expect(root.textContent).toContain('Could not show this page.');
  expect(root.querySelector('iframe')).toBeNull();
  fail = false;
  await act(async () => [...root.querySelectorAll('button')].find(button => button.textContent === 'Try again')!.click());
  await settle();
  expect(open).toHaveBeenCalledTimes(2);
  expect(root.querySelector('iframe')?.getAttribute('src')).toBe(hyperHtmlPreviewUrl('k3'));
});

it('asks main to close the page when its tab closes or another file replaces it', async () => {
  let n = 0;
  const open = bridge(async () => ({ ok: true, value: { url: hyperHtmlPreviewUrl('c' + ++n) } }));
  const root = await mount(['a.html', 'b.html'], fakeApi({ 'a.html': '<p>A</p>', 'b.html': '<p>B</p>' }));
  expect(open.close).not.toHaveBeenCalled();
  await act(async () => root.querySelectorAll<HTMLElement>('.hfp-tab__name')[0]!.click());
  await settle();
  expect(open.close).toHaveBeenCalledWith({ url: hyperHtmlPreviewUrl('c1') });
  act(() => mounted!.root.unmount());
  mounted!.container.remove(); mounted = null;
  expect(open.close).toHaveBeenLastCalledWith({ url: hyperHtmlPreviewUrl('c2') });
});

it('shows a tab restored from storage as source, and runs its page only when the owner shows it', async () => {
  const open = bridge(async () => ({ ok: true, value: { url: hyperHtmlPreviewUrl('r1') } }));
  const restore = (panel: HyperFilePreviewPanelState) => ({ ...panel, tabs: panel.tabs.map(tab => ({ ...tab, rendered: true, restored: true })) });
  const root = await mount(['flood.html'], fakeApi({ 'flood.html': '<script>for(;;)parent.postMessage(1,"*")</script>' }), restore);
  expect(open).not.toHaveBeenCalled();
  expect(root.querySelector('iframe')).toBeNull();
  expect(root.querySelector('.hfp-source')?.textContent).toContain('postMessage');
  await act(async () => byLabel(root, 'Show rendered page')!.click());
  await settle();
  expect(state.tabs[0]).toMatchObject({ rendered: true, restored: false });
  expect(open).toHaveBeenCalledOnce();
  expect(root.querySelector('iframe')?.getAttribute('src')).toBe(hyperHtmlPreviewUrl('r1'));
});

it('runs a restored tab the owner opens again from the file as it is now, never the bytes read at startup', async () => {
  const open = bridge(async () => ({ ok: true, value: { url: hyperHtmlPreviewUrl('n1') } }));
  const files = { 'r.html': '<p>OLD-PAGE</p>' };
  const api = fakeApi(files);
  const root = await mount(['r.html'], api, panel => ({ ...panel, tabs: panel.tabs.map(tab => ({ ...tab, restored: true })) }));
  expect(root.querySelector('.hfp-source')?.textContent).toContain('OLD-PAGE');
  files['r.html'] = '<p>NEW-PAGE</p>';
  let finish = () => {};
  const read = vi.mocked(api.readFile);
  const plain = read.getMockImplementation()!;
  read.mockImplementationOnce(target => new Promise(resolve => { finish = () => resolve(plain(target)); }));
  await act(async () => drive(panel => A.open(panel, { botId: 'scout', name: 'r.html' })));
  await settle();
  expect(open).not.toHaveBeenCalled();
  expect(root.querySelector('iframe')).toBeNull();
  await act(async () => finish());
  await settle();
  expect(open).toHaveBeenCalledOnce();
  expect(open.mock.calls[0]![0].html).toContain('NEW-PAGE');
  expect(open.mock.calls[0]![0].html).not.toContain('OLD-PAGE');
});

it('reloads a page that pulled the keyboard away from the owner\'s text box and gives the box its focus back', async () => {
  const open = bridge(async () => ({ ok: true, value: { url: hyperHtmlPreviewUrl('f1') } }));
  const root = await mount(['grab.html'], fakeApi({ 'grab.html': '<input autofocus>' }));
  const box = document.createElement('textarea');
  document.body.append(box);
  const before = root.querySelector('iframe')!;
  box.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  box.focus();
  before.focus();
  await act(async () => { window.dispatchEvent(new Event('blur')); });
  await settle();
  const after = root.querySelector('iframe')!;
  expect(after).not.toBe(before);
  expect(after.getAttribute('src')).toBe(hyperHtmlPreviewUrl('f1'));
  expect(document.activeElement).toBe(box);
  // The same page reloads in place: main keeps serving it, nothing is opened or closed.
  expect(open).toHaveBeenCalledOnce();
  expect(open.close).not.toHaveBeenCalled();
  box.remove();
});

it('restores saved tabs as restored, never saves that, and drops it when the owner opens or shows the file', async () => {
  localStorage.setItem('hypertask.hyperFilePreview.v1', JSON.stringify({ scout: { open: true, activeId: 'file:scout:::a.html', maximized: false,
    tabs: [{ id: 'file:scout:::a.html', target: { botId: 'scout', name: 'a.html' }, revision: 3, rendered: true }, { id: 'file:scout:::b.html', target: { botId: 'scout', name: 'b.html' }, revision: 0 }] } }));
  vi.resetModules();
  const fresh = await import('./HyperFilePreviewStore');
  const panel = fresh.useHyperFilePreviewStore.getState().panels.scout!;
  expect(panel.tabs.map(tab => [tab.target.name, tab.restored, tab.revision])).toEqual([['a.html', true, 0], ['b.html', true, 0]]);
  // Opening a file (card, list or reopen) or choosing a view is the owner's own step.
  const opened = fresh.hyperFilePreviewActions.open(panel, { botId: 'scout', name: 'a.html' });
  expect(opened.tabs[0]).toMatchObject({ revision: 1, rendered: true });
  expect(opened.tabs[0]!.restored).toBeUndefined();
  const browsed = fresh.hyperFilePreviewActions.browse(panel, { botId: 'scout', name: 'b.html' });
  expect(browsed.tabs[1]!.restored).toBeUndefined();
  expect(fresh.hyperFilePreviewActions.patchTab(panel, 'file:scout:::b.html', { rendered: true }).tabs[1]).toMatchObject({ rendered: true, restored: false });
  expect(fresh.hyperFilePreviewActions.patchTab(panel, 'file:scout:::b.html', { wrap: true }).tabs[1]).toMatchObject({ restored: true });
  fresh.useHyperFilePreviewStore.getState().update('scout', current => fresh.hyperFilePreviewActions.setMaximized(current, true));
  const saved = JSON.parse(localStorage.getItem('hypertask.hyperFilePreview.v1')!);
  expect(saved.scout.tabs.some((tab: object) => 'restored' in tab)).toBe(false);
  localStorage.clear();
});
