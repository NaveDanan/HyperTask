// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { HyperFileDropOverlay, hyperDropZone } from './HyperFileDropOverlay';
import { HyperTabKeyContext } from '@/features/tabs/HyperTabGuards';

it('tracks nested native drags, attaches once on drop and ignores element drags', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  host.setAttribute(hyperDropZone, '');
  const root = createRoot(host);
  const onFiles = vi.fn();
  const drag = async (name: string, types = ['Files'], files: File[] = []) => act(() => {
    const event = new Event(name, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { types, files } });
    host.dispatchEvent(event);
  });
  const visible = () => !!document.querySelector('[data-hyper-file-drop-overlay]');
  try {
    await act(() => root.render(<HyperFileDropOverlay onFiles={onFiles} />));
    await drag('dragenter', ['text/html']); expect(visible()).toBe(false);
    await drag('dragenter'); await drag('dragenter');
    await drag('dragleave'); expect(visible()).toBe(true);
    const file = new File(['hello'], 'note.txt');
    await drag('drop', ['Files'], [file]);
    expect(visible()).toBe(false); expect(onFiles).toHaveBeenCalledExactlyOnceWith([file]);
    await drag('dragenter'); await drag('dragend'); expect(visible()).toBe(false);
    await drag('dragenter'); await drag('dragleave'); expect(visible()).toBe(false);
    // A native drag may begin with dragover rather than dragenter.
    await drag('dragover'); expect(visible()).toBe(true);
    await drag('dragend'); expect(visible()).toBe(false);
    await act(() => root.render(<HyperTabKeyContext.Provider value={999}><HyperFileDropOverlay onFiles={onFiles} /></HyperTabKeyContext.Provider>));
    await drag('dragenter'); await drag('drop', ['Files'], [file]);
    expect(visible()).toBe(false); expect(onFiles).toHaveBeenCalledTimes(1);
    await act(() => root.render(<HyperFileDropOverlay onFiles={onFiles} enabled={false} />));
    await drag('dragenter'); expect(visible()).toBe(false);
  } finally { await act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});

it('never falls back to capturing the whole window without a marked page', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const onFiles = vi.fn();
  try {
    await act(() => root.render(<HyperFileDropOverlay onFiles={onFiles} />));
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files: [new File(['{}'], 'theme.json')] } });
    await act(() => { document.body.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(false);
    expect(onFiles).not.toHaveBeenCalled();
  } finally { await act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});

it('covers the marked page content area with a hint instead of the whole window', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const zone = document.body.appendChild(document.createElement('main'));
  zone.setAttribute(hyperDropZone, '');
  zone.getBoundingClientRect = () => ({ top: 50, left: 490, width: 1400, height: 940 }) as DOMRect;
  const host = zone.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(() => root.render(<HyperFileDropOverlay onFiles={vi.fn()} />));
    await act(() => {
      const event = new Event('dragenter', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files: [] } });
      host.dispatchEvent(event);
    });
    const overlay = document.querySelector<HTMLElement>('[data-hyper-file-drop-overlay]')!;
    expect(overlay.dataset.scoped).toBe('true');
    expect([overlay.style.top, overlay.style.left, overlay.style.width, overlay.style.height]).toEqual(['50px', '490px', '1400px', '940px']);
    expect(overlay.textContent).toBe('Drop files to attach' + 'Images and documents, up to 16 MB each');
  } finally { await act(() => root.unmount()); zone.remove(); vi.unstubAllGlobals(); }
});

it('leaves file drags outside the marked page alone', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const zone = document.body.appendChild(document.createElement('main'));
  zone.setAttribute(hyperDropZone, '');
  const host = zone.appendChild(document.createElement('div'));
  const inside = zone.appendChild(document.createElement('textarea'));
  // For example Settings' theme import, rendered outside this page.
  const outside = document.body.appendChild(document.createElement('section'));
  const outsideDrops = vi.fn();
  outside.addEventListener('drop', outsideDrops);
  const root = createRoot(host);
  const onFiles = vi.fn();
  const drag = async (target: HTMLElement, name: string, files: File[] = []) => act(() => {
    const event = new Event(name, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files } });
    target.dispatchEvent(event);
    return event;
  });
  const visible = () => !!document.querySelector('[data-hyper-file-drop-overlay]');
  const theme = new File(['{}'], 'theme.json');
  try {
    await act(() => root.render(<HyperFileDropOverlay onFiles={onFiles} />));
    for (const name of ['dragenter', 'dragover']) {
      const event = await drag(outside, name);
      expect(event.defaultPrevented).toBe(false);
      expect(visible()).toBe(false);
    }
    const dropped = await drag(outside, 'drop', [theme]);
    expect(dropped.defaultPrevented).toBe(false);
    expect(outsideDrops).toHaveBeenCalledOnce();
    expect(onFiles).not.toHaveBeenCalled();
    // Inside the page the overlay still takes the drop.
    await drag(inside, 'dragenter'); expect(visible()).toBe(true);
    await drag(inside, 'dragleave'); expect(visible()).toBe(false);
    await drag(inside, 'dragover'); expect(visible()).toBe(true);
    const attached = await drag(inside, 'drop', [theme]);
    expect(attached.defaultPrevented).toBe(true);
    expect(visible()).toBe(false); expect(onFiles).toHaveBeenCalledExactlyOnceWith([theme]);
  } finally { await act(() => root.unmount()); zone.remove(); outside.remove(); vi.unstubAllGlobals(); }
});
