// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { HYPER_FIND_HIGHLIGHT, HYPER_FIND_HIGHLIGHT_CURRENT, hyperFindMatches, hyperIsFindShortcut } from './HyperFilePreviewFind';
import HyperFilePreviewSource, { HYPER_FILE_PREVIEW_PART_LINES, hyperSourceLines } from './HyperFilePreviewSource';

const css = readFileSync('src/renderer/features/hyper-file-preview/HyperFilePreview.css', 'utf8');
const highlights = new Map<string, { ranges: Range[] }>();
const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
const scrollHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight');

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // happy-dom lays nothing out: the source scroller is 400px tall, so about 20 rows are in view.
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get(this: HTMLElement) { return this.classList.contains('hfp-source') ? 400 : 0; } });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get(this: HTMLElement) { return this.classList.contains('hfp-source') ? 600 : 0; } });
  Object.defineProperty(Element.prototype, 'scrollHeight', { configurable: true, get(this: Element) { return Number.parseFloat((this.querySelector('.hfp-source__lines') as HTMLElement | null)?.style.height ?? '0') || 0; } });
  (globalThis as { Highlight?: unknown }).Highlight = class { ranges: Range[]; constructor(...ranges: Range[]) { this.ranges = ranges; } };
  // happy-dom hands out a new CSS object on every read, so the registry is stubbed whole.
  vi.stubGlobal('CSS', { highlights });
});
afterAll(() => {
  vi.unstubAllGlobals();
  if (height) Object.defineProperty(HTMLElement.prototype, 'clientHeight', height);
  if (width) Object.defineProperty(HTMLElement.prototype, 'clientWidth', width);
  if (scrollHeight) Object.defineProperty(Element.prototype, 'scrollHeight', scrollHeight);
});
afterEach(() => { document.body.innerHTML = ''; highlights.clear(); });

let renders = 0;
async function render(text: string, name = 'big.log', wrap = false) {
  // Each view is its own tab: scroll positions and parts are kept per tab.
  const key = `tab${++renders}`;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<HyperFilePreviewSource name={name} text={text} wrap={wrap} label={name} positionKey={key} />));
  const region = container.querySelector<HTMLElement>('.hfp-source')!;
  return {
    container,
    region,
    lines: () => [...container.querySelectorAll<HTMLElement>('[data-line]')].map(line => Number(line.dataset.line)),
    count: () => container.querySelector('.hfp-find__count')?.textContent,
    input: () => container.querySelector<HTMLInputElement>('.hfp-find__input'),
    key: async (target: Element, init: KeyboardEventInit) => act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })); }),
    type: async (value: string) => act(async () => {
      const input = container.querySelector<HTMLInputElement>('.hfp-find__input')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }),
    rerender: (next: string) => act(async () => root.render(<HyperFilePreviewSource name={name} text={next} wrap={wrap} label={name} positionKey={key} />)),
    unmount: () => act(() => root.unmount()),
  };
}

const numbered = (count: number, line = (index: number) => `line ${index + 1}`) => Array.from({ length: count }, (_, index) => line(index)).join('\n') + '\n';

it('opens a file with very many lines whole, mounting only the rows near the view', async () => {
  const view = await render(numbered(50_000));
  const mounted = view.lines();
  expect(mounted[0]).toBe(1);
  expect(mounted.length).toBeGreaterThan(10);
  expect(mounted.length).toBeLessThan(200);
  // Every line has its place: the rows box is as tall as the whole file.
  expect(Number.parseFloat(view.container.querySelector<HTMLElement>('.hfp-source__lines')!.style.height)).toBeGreaterThanOrEqual(50_000 * 20);
  expect(view.container.querySelector('.hfp-notice')).toBeNull();
  view.unmount();
});

it('splits lines at LF, CRLF and a lone CR, without an empty last line for a final break', () => {
  expect(hyperSourceLines('a\r\nb\rc\nd\n').lines).toEqual(['a', 'b', 'c', 'd']);
  expect(hyperSourceLines('').lines).toEqual(['']);
});

it('finds with Ctrl+F on a Hebrew keyboard layout, steps with Enter and closes with Escape', async () => {
  await withHyperTestLocale('en-US', async () => {
    const view = await render(numbered(30, index => index % 10 === 3 ? `has Needle ${index}` : `plain ${index}`), 'notes.txt');
    // With the Hebrew layout the F key types "כ"; the physical key is still KeyF.
    await view.key(view.region, { key: 'כ', code: 'KeyF', ctrlKey: true });
    expect(view.input()).not.toBeNull();
    await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });
    expect(document.activeElement).toBe(view.input());

    await view.type('needle');
    expect(view.count()).toBe('1/3');
    expect(highlights.get(HYPER_FIND_HIGHLIGHT)?.ranges.map(String)).toEqual(['Needle', 'Needle', 'Needle']);
    expect(highlights.get(HYPER_FIND_HIGHLIGHT_CURRENT)?.ranges.map(range => range.startContainer.parentElement?.closest('[data-line]')?.getAttribute('data-line'))).toEqual(['4']);

    await view.key(view.input()!, { key: 'Enter' });
    expect(view.count()).toBe('2/3');
    await view.key(view.input()!, { key: 'Enter', shiftKey: true });
    await view.key(view.input()!, { key: 'Enter', shiftKey: true });
    expect(view.count()).toBe('3/3');

    const outer = vi.fn();
    // The panel listens on the document; Escape in the find field must not reach it.
    document.addEventListener('keydown', outer);
    await view.key(view.input()!, { key: 'Escape' });
    expect(view.input()).toBeNull();
    document.removeEventListener('keydown', outer);
    expect(outer).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(view.region);
    expect(highlights.has(HYPER_FIND_HIGHLIGHT)).toBe(false);
    view.unmount();
  });
});

it('scrolls a match far down the file into view', async () => {
  const view = await render(numbered(5_000, index => index === 4_000 ? 'the needle' : `line ${index}`));
  await view.key(view.region, { key: 'f', code: 'KeyF', ctrlKey: true });
  await view.type('needle');
  expect(view.count()).toBe('1/1');
  // happy-dom scrolls without a scroll event; the browser sends one.
  await act(async () => { view.region.dispatchEvent(new Event('scroll')); });
  expect(view.lines()).toContain(4_001);
  view.unmount();
});

it('copies the whole file after Select All, although only some rows are mounted', async () => {
  const text = numbered(3_000);
  const view = await render(text);
  view.region.focus();
  await view.key(view.region, { key: 'a', code: 'KeyA', ctrlKey: true });
  let copied: string | undefined;
  const event = new Event('copy', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { setData: (_type: string, value: string) => { copied = value; } } });
  await act(async () => { view.container.querySelector('[data-line]')!.dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(true);
  expect(copied).toBe(text);
  view.unmount();
});

it('matches find case-insensitively with exact offsets, and caps the count', () => {
  expect(hyperFindMatches('aXa xa', 'xa')).toEqual({ starts: [1, 4], ends: [3, 6], capped: false });
  expect(hyperFindMatches('a.b a+b', '.')).toEqual({ starts: [1], ends: [2], capped: false });
  expect(hyperFindMatches('aaaa', 'a', 2).capped).toBe(true);
  expect(hyperIsFindShortcut({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: 'כ', code: 'KeyF' })).toBe(true);
  expect(hyperIsFindShortcut({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: true, key: 'F', code: 'KeyF' })).toBe(false);
  expect(hyperIsFindShortcut({ ctrlKey: true, metaKey: false, altKey: true, shiftKey: false, key: 'f', code: 'KeyF' })).toBe(false);
});

it('lets source text be selected although the app body is unselectable, but not the line numbers', () => {
  expect(css).toMatch(/\.hfp-source__lines \{[^}]*user-select: text;/);
  expect(css).toMatch(/\.hfp-line__number \{[^}]*user-select: none;/);
  expect(css).toMatch(/::highlight\(hyper-preview-find-current\)/);
});

it('comes back to the same place after switching to another tab and back', async () => {
  const text = numbered(5_000);
  const mount = async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<HyperFilePreviewSource name="big.log" text={text} wrap={false} label="big.log" positionKey="tab-1" />));
    return { container, unmount: () => act(() => root.unmount()) };
  };
  const first = await mount();
  const scroller = first.container.querySelector<HTMLElement>('.hfp-source')!;
  scroller.scrollTop = 40_000;
  await act(async () => { scroller.dispatchEvent(new Event('scroll')); });
  first.unmount();

  const again = await mount();
  expect(again.container.querySelector<HTMLElement>('.hfp-source')!.scrollTop).toBe(40_000);
  // The rows at the kept place are the ones mounted, not the first lines.
  expect(Number(again.container.querySelector<HTMLElement>('[data-line]')!.dataset.line)).toBeGreaterThan(1_900);
  again.unmount();
});

it('shows a file of more lines than the browser can scroll in parts, and find moves to the part of its match', async () => {
  const total = HYPER_FILE_PREVIEW_PART_LINES + 10;
  const view = await render('x\n'.repeat(total - 1) + 'needle\n');
  expect(view.container.querySelector('.hfp-source-parts')?.textContent?.replace(/[\u2066\u2069]/g, '')).toContain(`Lines 1–${HYPER_FILE_PREVIEW_PART_LINES.toLocaleString('en-US')} of ${total.toLocaleString('en-US')}`);
  await view.key(view.region, { key: 'f', code: 'KeyF', ctrlKey: true });
  await view.type('needle');
  await act(async () => { view.container.querySelector('.hfp-source')!.dispatchEvent(new Event('scroll')); });
  expect(view.count()).toBe('1/1');
  expect(view.container.querySelector('.hfp-source-parts')?.textContent?.replace(/[\u2066\u2069]/g, '')).toContain(`${(HYPER_FILE_PREVIEW_PART_LINES + 1).toLocaleString('en-US')}–${total.toLocaleString('en-US')}`);
  expect(view.lines()).toContain(total);
  view.unmount();
});

it('closes find, not the panel, on Escape after a click on a find button', async () => {
  const view = await render(numbered(10));
  await view.key(view.region, { key: 'f', code: 'KeyF', ctrlKey: true });
  const next = view.container.querySelector<HTMLButtonElement>('.hfp-find button')!;
  next.focus();
  const outer = vi.fn();
  document.addEventListener('keydown', outer);
  await view.key(next, { key: 'Escape' });
  document.removeEventListener('keydown', outer);
  expect(outer).not.toHaveBeenCalled();
  expect(view.input()).toBeNull();
  view.unmount();
});

it('keeps highlighted code on its own lines when a line ends in a lone carriage return', async () => {
  const view = await render('const a = 1;\rconst b = 2;\n', 'mixed.js');
  // shiki loads on first use.
  for (let tries = 0; tries < 100 && !view.container.querySelector('.hfp-line__text span[style]'); tries++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(view.container.querySelector('.hfp-line__text span[style]')).not.toBeNull();
  expect([...view.container.querySelectorAll('[data-line]')].map(line => line.textContent)).toEqual(['const a = 1;', 'const b = 2;']);
  view.unmount();
});

/** A copy or dragstart event whose data the test can read. */
function transferEvent(type: 'copy' | 'dragstart') {
  const data: Record<string, string> = {};
  const event = new Event(type, { bubbles: true, cancelable: true });
  data['text/html'] = '<p>the browser\'s own</p>';
  Object.defineProperty(event, type === 'copy' ? 'clipboardData' : 'dataTransfer', { value: { setData: (kind: string, value: string) => { data[kind] = value; }, clearData: (kind: string) => { delete data[kind]; } } });
  return { event, data };
}

it('draws at most 10,000 characters of one line, so a one-line 1 MB file does not freeze the window, and copies it whole', async () => {
  const long = '{"key":"value"},'.repeat(65_536);
  const text = long + '\nshort\n';
  const view = await render(text, 'min.json', true);
  const first = view.container.querySelector<HTMLElement>('[data-line="1"]')!;
  expect(first.textContent!.length).toBe(10_000);
  expect(first.parentElement!.querySelector('.hfp-line__cut')?.textContent).toContain('10,000');
  view.region.focus();
  await view.key(view.region, { key: 'a', code: 'KeyA', ctrlKey: true });
  // A render after Select All reads the selection back from the cut row; it still reaches the line's end.
  await act(async () => { view.region.dispatchEvent(new Event('scroll')); document.dispatchEvent(new Event('selectionchange')); });
  const copy = transferEvent('copy');
  await act(async () => { first.dispatchEvent(copy.event); });
  expect(copy.data['text/plain']).toBe(text);
  view.unmount();
});

it('copies and drags a selection inside the mounted rows with its blank lines', async () => {
  const text = 'function a() {\n\n  if (x) {\n\n\n    return 1;\n  }\n  return 2;\n}\n';
  const view = await render(text, 'a.ts');
  const row = (line: number) => view.container.querySelector<HTMLElement>(`[data-line="${line}"]`)!;
  await act(async () => {
    document.getSelection()!.setBaseAndExtent(row(1).firstChild!, 0, row(9).firstChild!, row(9).textContent!.length);
    document.dispatchEvent(new Event('selectionchange'));
  });
  const expected = text.slice(0, -1);
  const copy = transferEvent('copy');
  await act(async () => { row(2).closest('.hfp-line')!.dispatchEvent(copy.event); });
  expect(copy.event.defaultPrevented).toBe(true);
  expect(copy.data['text/plain']).toBe(expected);
  const drag = transferEvent('dragstart');
  await act(async () => { row(1).dispatchEvent(drag.event); });
  expect(drag.data['text/plain']).toBe(expected);
  expect(drag.data['text/html']).toBeUndefined();
  view.unmount();
});

it('shows the file again when a long file on a later part is rewritten shorter', async () => {
  const total = HYPER_FILE_PREVIEW_PART_LINES + 10;
  const view = await render('x\n'.repeat(total));
  await act(async () => { view.container.querySelector<HTMLElement>('[aria-label="Next lines"]')!.click(); });
  expect(view.lines()).toContain(total);
  await view.rerender(numbered(20));
  expect(view.lines().slice(0, 3)).toEqual([1, 2, 3]);
  // Grown past a part again, it stays on the first part.
  await view.rerender('x\n'.repeat(total));
  expect(view.lines()[0]).toBe(1);
  view.unmount();
});

it('keeps Hebrew lines at the start of the view with word wrap off, not at the end of the longest line', () => {
  expect(css).toMatch(/\.hfp-source:not\(\.is-wrapped\) \.hfp-line__text \{[^}]*flex: 0 0 auto;/);
});

it('leaves a line too long to highlight quickly as plain text, and highlights the rest', async () => {
  const value = Array.from({ length: 8_000 }, (_, index) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'[(index * 37) % 64]).join('');
  const view = await render(`apiVersion: v1\nkind: Secret\ndata:\n  keystore.jks: ${value}\n`, 'secret.yaml');
  const tokens = (line: number) => view.container.querySelectorAll(`[data-line="${line}"] span`).length;
  for (let tries = 0; tries < 200 && tokens(1) < 2; tries++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(tokens(1)).toBeGreaterThan(1);
  expect(tokens(4)).toBeLessThanOrEqual(1);
  expect(view.container.querySelector('[data-line="4"]')!.textContent).toBe(`  keystore.jks: ${value}`);
  view.unmount();
}, 30_000);

it('copies only the drawn characters selected at the end of a cut line, and the whole line when the selection covers it', async () => {
  const line = 'alpha '.repeat(3_001);
  const view = await render(line + '\nnext\n', 'cut.txt');
  const row = view.container.querySelector<HTMLElement>('[data-line="1"]')!;
  const node = row.firstChild!;
  const copied = async (from: number, to: number) => {
    await act(async () => {
      document.getSelection()!.setBaseAndExtent(node, from, node, to);
      document.dispatchEvent(new Event('selectionchange'));
    });
    const copy = transferEvent('copy');
    await act(async () => { row.dispatchEvent(copy.event); });
    return copy.data['text/plain'];
  };
  expect(await copied(9_996, 10_000)).toBe(line.slice(9_996, 10_000));
  expect(await copied(0, 10_000)).toBe(line);
  view.unmount();
});
