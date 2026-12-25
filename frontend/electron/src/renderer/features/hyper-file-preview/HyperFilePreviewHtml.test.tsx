// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { HyperBotFileTarget } from '@shared/HyperBotFiles';
import { HYPER_HTML_PREVIEW_ORIGIN } from '@shared/HyperHtmlPreview';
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
  Object.defineProperty(window, 'hypertask', { configurable: true, value: { hyperApps: { openHtmlPreview } } });
  return openHtmlPreview;
}

let state: HyperFilePreviewPanelState = HYPER_FILE_PREVIEW_EMPTY;
async function mount(names: string[], api: HyperFilePreviewApi) {
  const initial = names.reduce<HyperFilePreviewPanelState>((panel, name) => A.open(panel, { botId: 'scout', name }), HYPER_FILE_PREVIEW_EMPTY);
  function Harness() {
    const [panel, setPanel] = useState(initial);
    state = panel;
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
  const open = bridge(async () => ({ ok: true, value: { url: HYPER_HTML_PREVIEW_ORIGIN + 'k1' } }));
  const root = await mount(['report.html'], fakeApi({ 'report.html': page }));
  expect(open).toHaveBeenCalledWith({ html: page });
  const frame = root.querySelector<HTMLIFrameElement>('iframe[data-hyper-html-preview]')!;
  expect(frame.getAttribute('src')).toBe(HYPER_HTML_PREVIEW_ORIGIN + 'k1');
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
  const open = bridge(async () => ({ ok: true, value: { url: HYPER_HTML_PREVIEW_ORIGIN + 'k2' } }));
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
  const open = bridge(async () => fail ? { ok: false, kind: 'state', message: 'x' } : { ok: true, value: { url: HYPER_HTML_PREVIEW_ORIGIN + 'k3' } });
  const root = await mount(['a.html'], fakeApi({ 'a.html': '<p>A</p>' }));
  expect(root.textContent).toContain('Could not show this page.');
  expect(root.querySelector('iframe')).toBeNull();
  fail = false;
  await act(async () => [...root.querySelectorAll('button')].find(button => button.textContent === 'Try again')!.click());
  await settle();
  expect(open).toHaveBeenCalledTimes(2);
  expect(root.querySelector('iframe')?.getAttribute('src')).toBe(HYPER_HTML_PREVIEW_ORIGIN + 'k3');
});
