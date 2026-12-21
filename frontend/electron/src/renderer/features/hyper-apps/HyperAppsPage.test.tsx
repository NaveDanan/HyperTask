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
  useHyperAppProjects: (id: string) => ({ projects: [sample], project: id === sample.id ? sample : undefined, tasks: [] }),
}));
const sample = { id: 'a', name: 'Release planning' };

const source = [
  'root = HyperApp("Water break","pulse","ocean","Take a break",[cups,steps])',
  'cups = HyperCounter("Hydration",2500,250,"ml",true)',
  'steps = HyperList("Stretch",["Walk"],true)',
].join('\n');

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

function mountBuilder() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  const userProfile = create(UserProfilePBSchema, { id: 1n });
  const workspace = (workspaceId: string) => act(() => {
    useHomeStore.setState({ workspaceSetting: create(WorkspaceLatestPBSchema, { workspaceId }) });
    root.render(<HyperAppsPage userProfile={userProfile} />);
  });
  let progress!: Parameters<HyperAppsApi['onProgress']>[0];
  let buildId!: string;
  let finish!: () => void;
  const api: HyperAppsApi = {
    build: ({ id }) => new Promise(resolve => {
      buildId = id;
      finish = () => resolve({ ok: true, value: source });
    }),
    cancel: async () => {},
    onProgress: callback => { progress = callback; return vi.fn(); },
  };
  const catalog = vi.fn(async () => ({ ok: true, value: [{ id: 'primary', defaultModel: 'test', models: [{ id: 'test' }] }] }));
  const listProjectFiles = vi.fn(async () => ({ ok: true, value: [{ name: 'project.txt', size: 120 }] }));
  const openProjectFile = vi.fn(async () => ({ ok: true, value: 'Project notes' }));
  vi.stubGlobal('hypertask', {
    hyperApps: api,
    aiEndpoint: { catalog }, hyperBots: { listProjectFiles, openProjectFile },
  });
  const click = async (name: string) => {
    const button = [...container.querySelectorAll('button')].find(b => b.textContent === name || b.getAttribute('aria-label') === name);
    expect(button?.disabled, name).toBe(false);
    await act(async () => button!.click());
  };
  const build = async (localRequest?: string) => {
    if (!localRequest) await click('Use a model');
    await act(async () => {
      const textarea = container.querySelector<HTMLTextAreaElement>('.ha-composer textarea')!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, localRequest ?? 'Make a hydration app');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('Build app');
  };
  const send = (text: string, repairing = false) => act(() => progress({ id: buildId, source: text, repairing }));
  const select = (selector: string, value: string) => act(async () => {
    const field = container.querySelector<HTMLSelectElement>(selector)!;
    field.value = value;
    field.dispatchEvent(new Event('change', { bubbles: true }));
  });
  return { root, container, workspace, click, build, send, select, catalog, listProjectFiles, openProjectFile,
    finish: () => act(async () => finish()) };
}

it('creates and customizes a Hebrew app offline, switches language and keeps the override across launches', async () => {
  const { root, container, workspace, click, build, select, catalog } = mountBuilder();
  try {
    workspace('A');
    await click('New app');
    await build('צור יישום למעקב שתייה של 8 כוסות');
    const preview = () => container.querySelector<HTMLElement>('.ha-preview')!;
    expect(preview().dir).toBe('rtl');
    expect(preview().lang).toBe('he');
    expect(preview().textContent).toContain('העלאת קבצים');
    await select('.ha-toolbar select', 'en-US');
    expect(preview().dir).toBe('ltr');
    expect(preview().textContent).toContain('Goal tracker');
    await click('Increase');
    await act(async () => container.querySelector('summary')!.click());
    await select('.ha-design select', 'HyperNote');
    await click('Add');
    expect(preview().querySelector('textarea')?.placeholder).toBe('Write a note…');
    await click('Save app');
    const name = preview().querySelector('h1')!.textContent!;
    workspace('B');
    workspace('A');
    await click(name);
    expect(preview().lang).toBe('en-US');
    expect(preview().querySelector('.ha-dial strong')?.textContent).toBe('1');
    expect(catalog).not.toHaveBeenCalled();
  } finally { act(() => root.unmount()); }
});

it('reads project files only on demand and can append selected content to a note without sending it to a model', async () => {
  const { root, container, workspace, click, build, select, catalog, listProjectFiles, openProjectFile } = mountBuilder();
  try {
    workspace('A');
    await click('New app');
    await build('Build a notes app');
    expect(container.textContent).not.toContain('Project files');
    await select('select[aria-label="Link a project"]', sample.id);
    expect(container.querySelector('.ha-resources')?.textContent).toContain('Knowledge');
    expect(listProjectFiles).not.toHaveBeenCalled();
    await click('Project files');
    expect(listProjectFiles).toHaveBeenCalledWith({ projectId: sample.id });
    await click('project.txt');
    expect(openProjectFile).toHaveBeenCalledWith({ projectId: sample.id, name: 'project.txt' });
    expect(container.querySelector('pre')?.textContent).toBe('Project notes');
    await click('Append to Notes');
    expect(container.querySelector<HTMLTextAreaElement>('.ha-preview textarea')?.value).toBe('Project notes');
    await select('select[aria-label="Link a project"]', '');
    expect(container.querySelector('pre')).toBeNull();
    expect(container.querySelector('.ha-resources')?.textContent).not.toContain('Knowledge');
    expect(container.textContent).not.toContain('project.txt');
    expect(catalog).not.toHaveBeenCalled();
  } finally { act(() => root.unmount()); }
});

it('restores a failed model request and builds the draft locally without issuing another request', async () => {
  const { root, container, workspace, click, build } = mountBuilder();
  try {
    workspace('A');
    await click('New app');
    const request = vi.spyOn(window.hypertask.hyperApps, 'build').mockResolvedValue({ ok: false, kind: 'other', message: 'offline' });
    await build();
    expect(container.querySelector<HTMLTextAreaElement>('.ha-composer textarea')?.value).toBe('Make a hydration app');
    await click('Build on device');
    expect(container.querySelector('.ha-preview')?.textContent).toContain('Goal tracker');
    expect(container.querySelector('[role=alert]')).toBeNull();
    expect(request).toHaveBeenCalledOnce();
  } finally { act(() => root.unmount()); }
});

it('keeps the build indicator until a widget is available and preserves the preview during repair', async () => {
  const { root, container, workspace, click, build, send, finish } = mountBuilder();
  try {
    workspace('A');
    await click('New app');
    await build();
    expect(container.querySelector('.ha-preview')?.getAttribute('aria-busy')).toBe('true');
    const loader = container.querySelector('.ha-placeholder .animate-spin');
    expect(loader).not.toBeNull();
    const header = source.slice(0, source.indexOf('cups ='));
    send(header);
    expect(container.querySelector('.ha-placeholder .animate-spin')).toBe(loader);
    send(source.slice(0, source.indexOf('steps =')));
    const first = container.querySelector('.ha-panel');
    expect(first).not.toBeNull();
    send(source);
    expect(container.querySelectorAll('.ha-panel')).toHaveLength(2);
    expect(container.querySelector('.ha-panel')).toBe(first);
    send(header, true);
    expect(container.querySelector('.ha-panel')).toBe(first);
    expect(container.querySelector('.ha-thread [role="status"]')?.textContent).toContain('Checking and repairing');
    await finish();
    expect(container.querySelector('.ha-thread [role="status"]')).toBeNull();
    expect(container.querySelector('.ha-preview')?.getAttribute('aria-busy')).toBe('false');
  } finally { act(() => root.unmount()); }
});

it('previews a stream, saves only on request, and restores independent app data after switching workspaces', async () => {
  const { root, container, workspace, click, build, send, finish } = mountBuilder();
  try {
    workspace('A');
    await click('Meeting minutes');
    expect(container.querySelectorAll('.ha-panel')).toHaveLength(4);
    expect(container.querySelector('textarea')?.value).toBe('');
    expect(localStorage.length).toBe(0);
    await build();
    send(source.slice(0, source.indexOf('steps =')));
    expect(container.querySelectorAll('.ha-panel')).toHaveLength(1);
    expect(container.querySelector('[data-hyper-app="native"]')?.hasAttribute('inert')).toBe(true);
    expect(localStorage.length).toBe(0);
    await finish();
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
