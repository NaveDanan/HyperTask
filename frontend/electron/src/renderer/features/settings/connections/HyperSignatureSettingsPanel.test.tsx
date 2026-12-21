// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { HyperSignatureChange, HyperSignatureSettings } from '@shared/HyperOutlookSignatures';
import { HyperSignatureSettingsPanel } from './HyperSignatureSettingsPanel';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
let root: Root;
const container = document.createElement('div');
const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2f8AAAAASUVORK5CYII=';
const replacement = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const initial: HyperSignatureSettings = {
  enabled: true, account: 'owner@example.com', revision: '1', defaultId: 'work',
  items: [
    { id: 'work', name: 'Work', parts: [{ text: 'תודה,\nדנה', bold: true }] },
    { id: 'short', name: 'Short', parts: [{ text: 'Thanks!' }] },
  ],
};
const button = (name: string) => [...container.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.textContent) === name)!;
async function mount(signatures: (change?: HyperSignatureChange) => Promise<unknown>, connected = true) {
  Object.assign(window, { hypertask: { outlook: { signatures } } });
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<HyperSignatureSettingsPanel connected={connected} checking={false} />));
}
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  Reflect.deleteProperty(window, 'hypertask');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('previews imported content and lets an owner change defaults and hide the list without losing signatures', async () => {
  const signatures = vi.fn(async (change?: HyperSignatureChange) => ({ ok: true, value: {
    ...initial, defaultId: change ? 'short' : 'work', revision: change ? '2' : '1', enabled: change?.action !== 'enable',
  } }));
  await mount(signatures);
  const toggle = () => container.querySelector<HTMLButtonElement>('[role=switch]')!;
  expect(toggle().getAttribute('aria-checked')).toBe('true');
  expect(container.textContent).toContain('תודה,\nדנה');
  expect(container.textContent).toContain('owner@example.com');
  await act(async () => button('Set as default').click());
  expect(signatures).toHaveBeenLastCalledWith({ action: 'select', id: 'short', revision: '1' });
  await act(async () => toggle().click());
  expect(signatures).toHaveBeenLastCalledWith({ action: 'enable', enabled: false, revision: '2' });
  expect(container.textContent).not.toContain('Thanks!');
});

it('keeps the edit and reports stale saves, and asks for confirmation before removing a signature', async () => {
  const signatures = vi.fn(async (change?: HyperSignatureChange) => change ? { ok: false, kind: 'state' } : { ok: true, value: initial });
  await mount(signatures);
  await act(async () => button('Delete Work').click());
  expect(signatures).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain('Delete this signature');
  await act(async () => button('Cancel').click());
  await act(async () => button('Edit Work').click());
  const text = container.querySelector('textarea')!;
  expect(text.value).toBe('תודה,\nדנה');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, 'Thanks again');
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => button('Save signature').click());
  expect(signatures).toHaveBeenLastCalledWith({ action: 'save', id: 'work', name: 'Work', text: 'Thanks again', images: [], plain: false, revision: '1' });
  expect(container.querySelector('textarea')?.value).toBe('Thanks again');
  expect(container.querySelector('[role=alert]')?.textContent).toContain('Reload');
});

it('offers a disconnected explanation without reading another mailbox', async () => {
  const signatures = vi.fn();
  await mount(signatures, false);
  expect(signatures).not.toHaveBeenCalled();
  expect(container.textContent).toContain('Open classic Outlook');
});

it('creates an image-only signature and warns before decoding a disguised file', async () => {
  const bitmap = { width: 640, height: 120, close: vi.fn() };
  const decode = vi.fn(async () => bitmap);
  vi.stubGlobal('createImageBitmap', decode);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,' + image);
  const signatures = vi.fn(async (_change?: HyperSignatureChange) => ({ ok: true, value: { ...initial, defaultId: null, items: [] } }));
  await mount(signatures);
  await act(async () => button('New signature').click());
  const name = container.querySelector<HTMLInputElement>('input[required]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Brand');
    name.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const input = container.querySelector<HTMLInputElement>('input[type=file]')!;
  const upload = async (content: Uint8Array<ArrayBuffer>) => {
    const file = new File([content], 'logo.png', { type: 'image/png' });
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  };
  await upload(new TextEncoder().encode('<svg/>'));
  expect(container.querySelector('[role=alert]')?.textContent).toContain('Could not read');
  expect(decode).not.toHaveBeenCalled();
  expect(button('Save signature').disabled).toBe(true);
  await upload(Uint8Array.from(atob(image), c => c.charCodeAt(0)));
  expect(container.querySelector('[role=alert]')).toBeNull();
  await act(async () => button('Save signature').click());
  expect(signatures).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'save', name: 'Brand', text: '',
    images: [{ offset: 0, logo: { mime: 'image/png', data: image, width: 320 } }] }));
});

it('adds a local image at the caret, previews it, replaces it in place and supports removing it', async () => {
  const bitmap = { width: 220, height: 100, close: vi.fn() };
  vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap));
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as never);
  const raster = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,' + image);
  const signatures = vi.fn(async (change?: HyperSignatureChange) => change ? { ok: false, kind: 'format' } : { ok: true, value: initial });
  await mount(signatures);
  await act(async () => button('Edit Work').click());
  const textarea = container.querySelector('textarea')!;
  textarea.setSelectionRange(3, 3);
  const upload = async (name: string) => {
    await act(async () => button(name).click());
    const file = new File([Uint8Array.from(atob(image), c => c.charCodeAt(0))], 'local.png', { type: 'image/png' });
    const input = container.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  };
  await upload('Add image');
  expect(drawImage).toHaveBeenCalledOnce();
  expect(bitmap.close).toHaveBeenCalledOnce();
  expect(container.querySelectorAll('img')).toHaveLength(2);
  expect(container.querySelector('img')?.src).toBe('data:image/png;base64,' + image);
  textarea.setSelectionRange(1, 1);
  raster.mockReturnValue('data:image/png;base64,' + replacement);
  await upload('Replace');
  await act(async () => button('Save signature').click());
  expect(signatures).toHaveBeenLastCalledWith(expect.objectContaining({ images: [
    { offset: 3, logo: { mime: 'image/png', width: 220, data: replacement } },
  ] }));
  await act(async () => button('Remove image 1').click());
  expect(container.querySelectorAll('img')).toHaveLength(0);
  await act(async () => button('Save signature').click());
  expect(signatures).toHaveBeenLastCalledWith(expect.objectContaining({ images: [] }));
});
