// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { HyperAppConsent } from './HyperAppConsent';

vi.mock('@/i18n', () => ({
  useTr: () => ({ tr: (key: string) => '«' + key + '»' }),
  useI18nStore: (pick: (state: { locale: string }) => unknown) => pick({ locale: 'en-US' }),
}));
afterEach(() => vi.unstubAllGlobals());

it('offers Cancel for a call in progress and stops that call', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const cancel = vi.fn();
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<HyperAppConsent appName="Cutouts" answer={() => {}} cancel={cancel}
      state={{ progress: { id: 'call-1', label: { key: 'hyperApps.access.receiving' }, fraction: 0.4 } }} />));
    const button = [...container.querySelectorAll('button')].find(item => item.textContent === '«hyperApps.cancel»')!;
    await act(async () => { button.click(); });
    expect(cancel).toHaveBeenCalledWith('call-1');
    // When the bar moves to another call, the button under a press is not reused for it.
    await act(async () => root.render(<HyperAppConsent appName="Cutouts" answer={() => {}} cancel={cancel}
      state={{ progress: { id: 'call-2', label: { key: 'hyperApps.access.receiving' } } }} />));
    expect(button.isConnected).toBe(false);
  } finally { await act(async () => root.unmount()); container.remove(); }
});
