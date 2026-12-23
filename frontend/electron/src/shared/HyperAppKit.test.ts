// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { hyperAppClient } from './HyperAppKit';

it('validates parent replies and delivers local form actions without navigation', async () => {
  vi.useFakeTimers();
  const parentWindow = { postMessage: vi.fn() } as unknown as Window;
  vi.stubGlobal('parent', parentWindow);
  const channel = crypto.randomUUID();
  hyperAppClient(channel, 'null');
  try {
    const api = (window as unknown as { hyper: { context(): Promise<unknown> } }).hyper;
    // Versions 1 and 2 (no capabilities flag): no capability methods and no gesture port.
    const surface = api as unknown as { invoke?: unknown; files: Record<string, unknown>; vision?: unknown };
    expect(surface.invoke).toBeUndefined();
    expect(surface.vision).toBeUndefined();
    expect(Object.keys(surface.files).sort()).toEqual(['list', 'pick', 'read']);
    expect(vi.mocked(parentWindow.postMessage)).not.toHaveBeenCalled();
    let replied = false;
    const result = api.context().then(value => { replied = true; return value; });
    const request = vi.mocked(parentWindow.postMessage).mock.calls[0][0];
    const reply = { version: 1, channel, id: request.id, ok: true, value: { locale: 'he' } };
    dispatchEvent(new MessageEvent('message', { source: window, origin: 'null', data: reply }));
    dispatchEvent(new MessageEvent('message', { source: parentWindow, origin: 'https://example.invalid', data: reply }));
    await Promise.resolve(); expect(replied).toBe(false);
    dispatchEvent(new MessageEvent('message', { source: parentWindow, origin: 'null', data: reply }));
    expect(await result).toEqual({ locale: 'he' });

    const form = document.createElement('form');
    const input = document.createElement('input'); input.required = true; input.value = 'Family';
    const button = document.createElement('button'); button.type = 'submit'; button.textContent = 'Save';
    const textarea = document.createElement('textarea');
    form.append(input, button, textarea); document.body.append(form);
    const submit = vi.fn((event: Event) => event.preventDefault()); form.addEventListener('submit', submit);
    button.click(); expect(submit).toHaveBeenCalledTimes(1);
    input.value = ''; button.click(); expect(submit).toHaveBeenCalledTimes(1);
    input.value = 'Family'; input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(submit).toHaveBeenCalledTimes(2);
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(submit).toHaveBeenCalledTimes(2);
    form.remove();
  } finally { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); }
});
