// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { HyperFileDropOverlay, hyperDropZone } from './HyperFileDropOverlay';
import { HyperTabKeyContext } from '@/features/tabs/HyperTabGuards';

it('tracks nested native drags, attaches once on drop and ignores element drags', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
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
