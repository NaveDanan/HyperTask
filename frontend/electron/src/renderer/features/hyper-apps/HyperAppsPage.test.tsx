// @vitest-environment happy-dom
import { create } from '@bufbuild/protobuf';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { HyperAppsApi } from '@shared/HyperApps';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { useHomeStore } from '@/features/home/home-store';
import { HyperAppsPage } from './HyperAppsPage';

vi.mock('./useHyperAppProjects', () => ({
  useHyperAppProjects: () => ({ projects: [], tasks: [] }),
}));

const source = [
  'root = HyperApp("Water break","pulse","ocean","Take a break",[cups,steps])',
  'cups = HyperCounter("Hydration",2500,250,"ml",true)',
  'steps = HyperList("Stretch",["Walk"],true)',
].join('\n');

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

it('previews a stream, saves only on request, and restores independent app data after switching workspaces', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  const userProfile = create(UserProfilePBSchema, { id: 1n });
  const workspace = (workspaceId: string) => act(() => {
    useHomeStore.setState({ workspaceSetting: create(WorkspaceLatestPBSchema, { workspaceId }) });
    root.render(<HyperAppsPage userProfile={userProfile} />);
  });
  let progress!: Parameters<HyperAppsApi['onProgress']>[0];
  let finish!: () => void;
  const api: HyperAppsApi = {
    build: ({ id }) => new Promise(resolve => {
      progress({ id, source: source.slice(0, source.indexOf('steps =')), repairing: false });
      finish = () => resolve({ ok: true, value: source });
    }),
    cancel: vi.fn(),
    onProgress: callback => { progress = callback; return vi.fn(); },
  };
  vi.stubGlobal('hypertask', { hyperApps: api });
  const click = async (name: string) => {
    const button = [...container.querySelectorAll('button')].find(b => b.textContent === name || b.getAttribute('aria-label') === name);
    expect(button?.disabled, name).toBe(false);
    await act(async () => button!.click());
  };
  try {
    workspace('A');
    await click('Meeting minutes');
    expect(container.querySelectorAll('.ha-panel')).toHaveLength(4);
    expect(container.querySelector('textarea')?.value).toBe('');
    expect(localStorage.length).toBe(0);
    await act(async () => {
      const textarea = container.querySelector('textarea')!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'Make a hydration app');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('Build app');
    expect(container.querySelectorAll('.ha-panel')).toHaveLength(1);
    expect(container.querySelector('[data-hyper-openui="apps"]')?.hasAttribute('inert')).toBe(true);
    expect(localStorage.length).toBe(0);
    await act(async () => finish());
    expect(container.querySelectorAll('.ha-panel')).toHaveLength(2);
    await click('Save app');
    await click('Increase');
    await act(async () => container.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
    workspace('B');
    expect(container.textContent).not.toContain('Water break');
    workspace('A');
    await click('Water break');
    expect(container.querySelector('.ha-dial strong')?.textContent).toBe('250');
    expect(container.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked).toBe(true);
    await click('Delete app');
    await click('Cancel');
    await click('Delete app');
    await click('Delete app');
    expect(container.textContent).not.toContain('Water break');
  } finally { act(() => root.unmount()); }
});
