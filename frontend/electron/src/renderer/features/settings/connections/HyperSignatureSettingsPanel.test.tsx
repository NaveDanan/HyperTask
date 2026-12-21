// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Editor } from '@tiptap/core';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { HyperSignatureChange, HyperSignatureSettings } from '@shared/HyperOutlookSignatures';
import { hyperEditSignature } from '@shared/HyperOutlookSignatures';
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
const editor = () => (container.querySelector('.ProseMirror') as HTMLElement & { editor: Editor }).editor;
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
  expect(editor().getText({ blockSeparator: '\n' })).toBe('תודה,\nדנה');
  await act(async () => { editor().commands.setContent('<p>Thanks again</p>'); });
  await act(async () => button('Save signature').click());
  expect(signatures).toHaveBeenLastCalledWith({ action: 'save', id: 'work', name: 'Work', text: 'Thanks again', images: [], styles: [], plain: false, revision: '1' });
  expect(editor().getText()).toBe('Thanks again');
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
  await act(async () => { editor().commands.setTextSelection(4); });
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
  expect(container.querySelectorAll('img')).toHaveLength(1);
  expect(container.querySelector('img')?.src).toBe('data:image/png;base64,' + image);
  expect(container.querySelectorAll('[data-signature-corner]')).toHaveLength(4);
  expect(container.querySelector('input[type=range]')).toBeNull();
  raster.mockReturnValue('data:image/png;base64,' + replacement);
  await upload('Replace');
  await act(async () => button('Save signature').click());
  expect(signatures).toHaveBeenLastCalledWith(expect.objectContaining({ images: [
    { offset: 3, logo: { mime: 'image/png', width: 220, data: replacement } },
  ] }));
  await act(async () => button('Remove image').click());
  expect(container.querySelectorAll('img')).toHaveLength(0);
  await act(async () => button('Save signature').click());
  expect(signatures).toHaveBeenLastCalledWith(expect.objectContaining({ images: [] }));
});

it('retains the name and contact link across separate edits in one save', async () => {
  const parts = [{ text: 'Hello\n' }, { text: 'Dana Lee', bold: true }, { text: '\n' },
    { text: 'Email', href: 'mailto:dana@example.com' }, { text: '\n123' }];
  const signatures = vi.fn(async (_change?: HyperSignatureChange) => ({ ok: true, value: { ...initial, items: [{ ...initial.items[0]!, parts }] } }));
  await mount(signatures);
  await act(async () => button('Edit Work').click());
  await act(async () => {
    const view = editor().view;
    view.dispatch(view.state.tr.insertText('Thanks', 1, 6));
    const end = view.state.doc.content.size - 1;
    view.dispatch(view.state.tr.insertText('456', end - 3, end));
  });
  expect(container.querySelector('[title="mailto:dana@example.com"]')?.textContent).toBe('Email');
  await act(async () => button('Save signature').click());
  const saved = signatures.mock.calls.at(-1)![0]!;
  if (saved.action !== 'save') throw Error('Did not save');
  expect(saved.text).toBe('Thanks\nDana Lee\nEmail\n456');
  const updated = hyperEditSignature(parts, saved.text, saved.plain, saved.images, saved.styles);
  expect(updated).toContainEqual({ text: 'Dana Lee', bold: true });
  expect(updated).toContainEqual({ text: 'Email', href: 'mailto:dana@example.com' });
});

it('resizes the inline object at every corner in RTL, supports keyboard changes and moves without deleting its neighbor', async () => {
  const logo = { mime: 'image/png', data: image, width: 200 } as const;
  const parts = [{ text: 'שלום' }, { text: '', logo }, { text: 'עולם' }];
  const signatures = vi.fn(async (_change?: HyperSignatureChange) => ({ ok: true, value: { ...initial, items: [{ ...initial.items[0]!, parts }] } }));
  await mount(signatures);
  await act(async () => button('Edit Work').click());
  const picture = () => container.querySelector<HTMLButtonElement>('.ProseMirror button[aria-pressed]')!;
  await act(async () => picture().click());
  expect(picture().getAttribute('aria-pressed')).toBe('true');
  expect(container.querySelectorAll('[data-signature-corner]')).toHaveLength(4);
  let width = 200;
  const readWidth = () => editor().state.doc.nodeAt(5)!.attrs.logo.width;
  for (const handle of container.querySelectorAll<HTMLElement>('[data-signature-corner]')) {
    const [x, y] = handle.dataset.signatureCorner!.split(',').map(Number);
    const pointer = (type: string, dx = 0, dy = 0) => handle.dispatchEvent(new PointerEvent(type,
      { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX: 100 + dx, clientY: 100 + dy }));
    await act(async () => { pointer('pointerdown'); pointer('pointermove', 20 * x!, 20 * y!); pointer('pointerup', 20 * x!, 20 * y!); });
    width += 20;
    expect(readWidth()).toBe(width);
  }
  await act(async () => { picture().dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowUp', shiftKey: true })); });
  expect(readWidth()).toBe(290);
  await act(async () => button('Move').click());
  await act(async () => { editor().commands.setTextSelection(1); });
  await act(async () => button('Place here').click());
  await act(async () => button('Save signature').click());
  expect(signatures).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'שלוםעולם', images: [{ offset: 0, original: 1, logo: { ...logo, width: 290 } }] }));
});

it('pastes local pictures at the caret and discards web markup and tracking URLs', async () => {
  const bitmap = { width: 120, height: 48, close: vi.fn() };
  vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,' + image);
  const signatures = vi.fn(async (_change?: HyperSignatureChange) => ({ ok: true, value: initial }));
  await mount(signatures);
  await act(async () => button('Edit Short').click());
  const paste = async (file?: File) => {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: {
      files: file ? [file] : [],
      getData: (type: string) => type === 'text/html' ? '<img src="https://tracker.invalid"><a href="https://tracker.invalid">Hello</a>' : 'Hello',
    } });
    await act(async () => { editor().view.dom.dispatchEvent(event); });
  };
  await act(async () => { editor().commands.setTextSelection(1); });
  await paste();
  expect(editor().getText()).toBe('HelloThanks!');
  expect(container.querySelector('.ProseMirror img, .ProseMirror a')).toBeNull();
  await paste(new File([Uint8Array.from(atob(image), c => c.charCodeAt(0))], 'paste.png', { type: 'image/png' }));
  expect(container.querySelector('.ProseMirror img')?.getAttribute('src')).toBe('data:image/png;base64,' + image);
  await act(async () => button('Save signature').click());
  expect(signatures).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'HelloThanks!', styles: [],
    images: [{ offset: 5, logo: { mime: 'image/png', width: 120, data: image } }] }));
});
