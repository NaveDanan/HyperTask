// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { HyperAppAccessPanel } from './HyperAppAccessPanel';

vi.mock('@/i18n', () => ({
  useTr: () => ({ tr: (key: string, options?: { namedArgs?: Record<string, string> }) => '«' + key + (options?.namedArgs ? JSON.stringify(options.namedArgs) : '') + '»' }),
  useI18nStore: (pick: (state: { locale: string }) => unknown) => pick({ locale: 'en-US' }),
}));
afterEach(() => vi.unstubAllGlobals());

it('lists stored answers, removes one through main, and follows any close of the dialog', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let grants = [{ grant: 'ai', state: 'allow', at: 1, label: { key: 'hyperApps.cap.ai.name' } }];
  const capability = vi.fn(async (op: { op: string; grant?: string }) => {
    if (op.op === 'revoke') grants = grants.filter(grant => grant.grant !== op.grant);
    return { ok: true, value: op.op === 'panel' ? { usage: 2048, grants, sections: [] } : true };
  });
  vi.stubGlobal('hypertask', { hyperApps: { capability } });
  const close = vi.fn();
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<HyperAppAccessPanel appId="app" workspaceId="ws" appName="Budget" linked={false} close={close} />));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    const dialog = container.querySelector('dialog')!;
    expect(dialog.textContent).toContain('hyperApps.cap.ai.name');
    expect(dialog.textContent).toContain('hyperApps.access.offline');
    const revoke = [...dialog.querySelectorAll('button')].find(button => button.textContent === '«hyperApps.access.revoke»')!;
    await act(async () => { revoke.click(); });
    expect(capability).toHaveBeenCalledWith({ op: 'revoke', appId: 'app', workspaceId: 'ws', grant: 'ai' });
    expect(dialog.textContent).toContain('hyperApps.access.noAnswers');
    // Closed without a cancel event (for example a repeated Escape): the page must still learn it is closed.
    await act(async () => { dialog.dispatchEvent(new Event('close')); });
    expect(close).toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); container.remove(); }
});
