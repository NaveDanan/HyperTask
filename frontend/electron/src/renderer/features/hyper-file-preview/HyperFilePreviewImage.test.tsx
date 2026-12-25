// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import HyperFilePreviewImage from './HyperFilePreviewImage';
import { hyperFilePreviewImagePng } from './HyperFilePreviewImageCopy';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

class FakeClipboardItem {
  constructor(readonly items: Record<string, Promise<Blob> | Blob>) {}
}
const write = vi.fn<(items: FakeClipboardItem[]) => Promise<void>>();
const originalComputedStyle = window.getComputedStyle.bind(window);

beforeAll(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
beforeEach(() => {
  write.mockReset().mockResolvedValue(undefined);
  vi.mocked(toast.error).mockClear();
  vi.stubGlobal('ClipboardItem', FakeClipboardItem);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write } });
  // The pane is 232×182: a 400×300 image fits at 50%.
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const style = originalComputedStyle(element, pseudo);
    if (!(element as Element).classList?.contains('hfp-image')) return style;
    return new Proxy(style, { get: (target, key) => key === 'width' ? '232px' : key === 'height' ? '182px' : Reflect.get(target, key, target) });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

function render(name = 'photo.png') {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(<HyperFilePreviewImage data={new Uint8Array([137, 80, 78, 71])} name={name} />));
  const pane = container.querySelector<HTMLDivElement>('.hfp-image')!;
  Object.defineProperty(pane, 'clientWidth', { configurable: true, value: 232 });
  Object.defineProperty(pane, 'clientHeight', { configurable: true, value: 182 });
  const image = container.querySelector('img')!;
  Object.defineProperty(image, 'naturalWidth', { configurable: true, value: 400 });
  Object.defineProperty(image, 'naturalHeight', { configurable: true, value: 300 });
  act(() => { image.dispatchEvent(new Event('load')); });
  const zoomText = () => [...container.querySelectorAll('span')].map(span => span.textContent ?? '').find(text => /^\d+%$/.test(text));
  const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  return { container, pane, zoomText, button, unmount: () => act(() => root.unmount()) };
}

function ctrlWheel(target: Element, deltaY: number) {
  const event = new WheelEvent('wheel', { deltaY, ctrlKey: true, clientX: 100, clientY: 80, bubbles: true, cancelable: true });
  // happy-dom's WheelEvent leaves out ctrlKey.
  Object.defineProperty(event, 'ctrlKey', { value: true });
  act(() => { target.dispatchEvent(event); });
  return event;
}

function pointer(target: Element, type: string, clientX: number) {
  act(() => { target.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', button: 0, clientX, clientY: 80, bubbles: true })); });
}

it('zooms with Ctrl+wheel or a pinch, within 5% to 800%, instead of zooming the window', () => {
  const { pane, zoomText, unmount } = render();
  expect(zoomText()).toBe('50%');
  const event = ctrlWheel(pane, -100);
  expect(event.defaultPrevented).toBe(true);
  expect(zoomText()).toBe('136%');
  for (let step = 0; step < 10; step += 1) ctrlWheel(pane, -100);
  expect(zoomText()).toBe('800%');
  for (let step = 0; step < 20; step += 1) ctrlWheel(pane, 100);
  expect(zoomText()).toBe('5%');
  // A plain wheel scrolls; it does not zoom.
  pane.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true }));
  expect(zoomText()).toBe('5%');
  unmount();
});

it('opens the image in a dialog on a click, and Escape closes it', async () => {
  const { container, button, unmount } = render();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  act(() => { container.querySelector<HTMLButtonElement>('.hfp-image__open')!.click(); });
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog).not.toBeNull();
  expect(dialog.getAttribute('aria-labelledby') && document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe('photo.png');
  expect(button('Close image preview')).not.toBeNull();
  // Ctrl+wheel zooms the enlarged image too.
  const region = dialog.querySelector('[role="region"]')!;
  ctrlWheel(region, -100);
  expect(dialog.querySelector('[aria-live="polite"]')!.textContent).toBe('272% zoom');
  await act(async () => {
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 50));
  });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  unmount();
});

it('pans the zoomed image with a mouse drag, and the drag does not open the dialog', () => {
  const { container, pane, unmount } = render();
  expect(pane.classList.contains('is-pannable')).toBe(false);
  ctrlWheel(pane, -100);
  expect(pane.classList.contains('is-pannable')).toBe(true);
  const left = pane.scrollLeft;
  const open = container.querySelector('.hfp-image__open')!;
  pointer(open, 'pointerdown', 100);
  pointer(open, 'pointermove', 60);
  expect(pane.classList.contains('is-dragging')).toBe(true);
  expect(pane.scrollLeft).toBe(left + 40);
  pointer(open, 'pointerup', 60);
  act(() => { (open as HTMLButtonElement).click(); });
  expect(pane.classList.contains('is-dragging')).toBe(false);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  unmount();
});

it('copies the image to the clipboard as PNG and says so', async () => {
  const { button, unmount } = render();
  await act(async () => { button('Copy image').click(); });
  expect(write).toHaveBeenCalledTimes(1);
  const [item] = write.mock.calls[0][0];
  expect(Object.keys(item.items)).toEqual(['image/png']);
  expect((await item.items['image/png']).type).toBe('image/png');
  expect(button('Copied')).not.toBeNull();
  unmount();
});

it('shows a toast when the clipboard refuses the image', async () => {
  write.mockRejectedValue(new Error('denied'));
  const { button, unmount } = render();
  await act(async () => { button('Copy image').click(); });
  expect(toast.error).toHaveBeenCalledWith('Could not copy the image.');
  expect(button('Copy image')).not.toBeNull();
  unmount();
});

it('draws an image that is not a PNG, such as an SVG, to a canvas to copy it', async () => {
  vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue(undefined);
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(40);
  vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(30);
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, done: BlobCallback) {
    expect([this.width, this.height]).toEqual([40, 30]);
    done(new Blob(['png'], { type: 'image/png' }));
  });
  const png = await hyperFilePreviewImagePng(new Blob(['<svg/>'], { type: 'image/svg+xml' }));
  expect(png.type).toBe('image/png');
  expect(drawImage).toHaveBeenCalledTimes(1);
});

it('loads a rewritten image afresh after the earlier one failed to load', () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(<HyperFilePreviewImage data={new Uint8Array([60, 115])} name="cut.svg" />));
  act(() => { container.querySelector('img')!.dispatchEvent(new Event('error')); });
  expect(container.querySelector('img')).toBeNull();
  expect(container.textContent).toContain('Unable to load image.');
  act(() => root.render(<HyperFilePreviewImage data={new Uint8Array([60, 115, 118, 103, 62])} name="cut.svg" />));
  expect(container.querySelector('img')).not.toBeNull();
  act(() => root.unmount());
});
