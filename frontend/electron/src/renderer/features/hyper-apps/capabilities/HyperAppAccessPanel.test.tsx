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

it('says an app with an AI model off this computer reaches the internet, and where', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  for (const [grant, online] of [['ai:api.example.com', true], ['ai:localhost:11434', false], ['ai:[::1]:8080', false]] as const) {
    const panel = { usage: 0, grants: [{ grant, state: 'allow', at: 1, label: { key: 'hyperApps.cap.ai.name' } }], sections: [] };
    vi.stubGlobal('hypertask', { hyperApps: { capability: vi.fn(async () => ({ ok: true, value: panel })) } });
    const container = document.createElement('div'); document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<HyperAppAccessPanel appId="app" workspaceId="ws" appName="Bills" linked={false} close={() => {}} />));
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      const text = container.querySelector('dialog')!.textContent;
      if (online) {
        expect(text).toContain('hyperApps.access.aiOnline{"host":"api.example.com"}');
        expect(text).not.toContain('hyperApps.access.offline');
      } else expect(text).toContain('hyperApps.access.offline');
    } finally { await act(async () => root.unmount()); container.remove(); }
  }
});

it('keeps the separator before a row detail on the panel’s side, whatever the detail’s direction', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const panel = { usage: 0, grants: [], sections: [{ capability: 'files', rows: [{ id: 'r', label: { key: 'hyperApps.test.row' }, detail: 'report.pdf · 2 KB' }] }] };
  vi.stubGlobal('hypertask', { hyperApps: { capability: vi.fn(async () => ({ ok: true, value: panel })) } });
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<HyperAppAccessPanel appId="app" workspaceId="ws" appName="Files" linked={false} close={() => {}} />));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    const small = [...container.querySelectorAll('small')].find(item => item.textContent?.includes('report.pdf'))!;
    expect(small.hasAttribute('dir')).toBe(false);
    expect(small.querySelector('bdi')?.textContent).toBe('report.pdf · 2 KB');
  } finally { await act(async () => root.unmount()); container.remove(); }
});

it('says nothing about the internet until the answers are read', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('hypertask', { hyperApps: { capability: vi.fn(() => new Promise(() => {})) } });
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<HyperAppAccessPanel appId="app" workspaceId="ws" appName="Bills" linked={false} close={() => {}} />));
    expect(container.querySelector('dialog')!.textContent).not.toContain('hyperApps.access.offline');
  } finally { await act(async () => root.unmount()); container.remove(); }
});

it('keeps a failed action in view after the reload, marks answers not saved yet, and asks in its language', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const panel = { usage: 0, grants: [{ grant: 'ai', state: 'deny', at: 1, label: { key: 'hyperApps.cap.ai.name' }, draft: true }],
    sections: [{ capability: 'files', rows: [{ id: 'r', label: { key: 'hyperApps.test.row' }, actions: [{ id: 'go', label: { key: 'hyperApps.test.go' } }] }] }] };
  const capability = vi.fn(async (op: { op: string }) => op.op === 'panel' ? { ok: true, value: panel } : { ok: false, error: 'unsupportedType' });
  vi.stubGlobal('hypertask', { hyperApps: { capability } });
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<HyperAppAccessPanel appId="app" workspaceId="ws" appName="Budget" linked={false} close={() => {}} />));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(capability).toHaveBeenCalledWith({ op: 'panel', appId: 'app', workspaceId: 'ws', locale: 'en-US' });
    const dialog = container.querySelector('dialog')!;
    expect(dialog.textContent).toContain('hyperApps.access.unsaved');
    const go = [...dialog.querySelectorAll('button')].find(button => button.textContent?.includes('hyperApps.test.go'))!;
    await act(async () => { go.click(); await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(capability.mock.calls.filter(([op]) => op.op === 'panel')).toHaveLength(2);
    expect(dialog.querySelector('[role=alert]')?.textContent).toBe('«hyperApps.access.actionFailed»');
  } finally { await act(async () => root.unmount()); container.remove(); }
});

it('says Save all left some files behind, instead of asking to try again', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const panel = { usage: 0, grants: [], sections: [{ capability: 'files', rows: [{ id: '*', label: { key: 'hyperApps.test.row' }, actions: [{ id: 'saveAll', label: { key: 'hyperApps.test.go' } }] }] }] };
  const capability = vi.fn(async (op: { op: string }) => op.op === 'panel' ? { ok: true, value: panel } : { ok: false, error: 'notAllSaved' });
  vi.stubGlobal('hypertask', { hyperApps: { capability } });
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<HyperAppAccessPanel appId="app" workspaceId="ws" appName="Files" linked={false} close={() => {}} />));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    const go = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('hyperApps.test.go'))!;
    await act(async () => { go.click(); await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(container.querySelector('[role=alert]')?.textContent).toBe('«hyperApps.access.notAllSaved»');
  } finally { await act(async () => root.unmount()); container.remove(); }
});
