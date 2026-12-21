// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { HyperFileDropOverlay } from './HyperFileDropOverlay';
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
