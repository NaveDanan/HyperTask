// @vitest-environment happy-dom
import { create } from '@bufbuild/protobuf';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { HyperAppActivity, HyperAppsApi } from '@shared/HyperApps';
import type {HyperAgentEventPayload} from '@shared/HyperAgent';
import { hyperDecode, type HyperModelGroup } from '@shared/HyperModels';
import { openSettings } from '@/features/home/notifiers';
import { hyperModelsChanged } from '@/components/HyperModelPicker';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { useHomeStore } from '@/features/home/home-store';
import { HyperAppsPage } from './HyperAppsPage';
import { mockLibrary } from './HyperAppFileTestStore';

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

function mountBuilder(groups: HyperModelGroup[] = [{
  id: 'primary', name: 'Office LAN', defaultModel: 'test',
  models: [{ id: 'test', name: 'Studio', tools: true, efforts: ['low', 'high'], defaultEffort: 'high' }],
}]) {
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
  let finish!: (result?: Awaited<ReturnType<HyperAppsApi['build']>>) => void;
  const api: HyperAppsApi = {
    build: ({ id }) => new Promise(resolve => {
      buildId = id;
      finish = (result = { ok: true, value: source }) => resolve(result);
    }),
    cancel: async () => {},
    onProgress: callback => { progress = callback; return vi.fn(); },
  };
  const catalog = vi.fn(async () => ({ ok: true, value: groups }));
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
    await act(async () => {
      const textarea = container.querySelector<HTMLTextAreaElement>('.ha-composer textarea')!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, localRequest ?? 'Make a hydration app');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(localRequest ? groups.length ? 'Local draft' : 'Build on device' : 'Build app');
  };
  const send = (text: string, repairing = false, activity?: HyperAppActivity) =>
    act(() => progress({ id: buildId, source: text, repairing, activity }));
  const sendAgent=(event:HyperAgentEventPayload)=>act(()=>progress({id:buildId,source:'',repairing:false,event:{...event,scope:{kind:'app-build',id:buildId},seq:1,at:Date.now()}}));
  const select = (selector: string, value: string) => act(async () => {
    const field = container.querySelector<HTMLSelectElement>(selector)!;
    field.value = value;
    field.dispatchEvent(new Event('change', { bubbles: true }));
  });
  return { root, container, workspace, click, build, send, sendAgent, select, catalog, listProjectFiles, openProjectFile,
    finish: (result?: Awaited<ReturnType<HyperAppsApi['build']>>) => act(async () => finish(result)) };
}

it('shows the shared live build plan, ignores older plans and clears it for the next build',async()=>{
  const {root,container,workspace,click,build,sendAgent,finish}=mountBuilder();
  try{
    workspace('A');await click('New app');await build();
    const plan={updatedAt:'2026-12-21T12:00:00.000Z',plan:[{step:'Build the primary workflow',status:'in_progress' as const},{step:'Check the main interaction',status:'pending' as const}]};
    sendAgent({kind:'plan.updated',plan});
    const card=container.querySelector<HTMLDetailsElement>('.hyper-agent-plan')!;
    expect(card.open).toBe(true);expect(card.textContent).toContain('Build the primary workflow');expect(card.querySelectorAll('li')).toHaveLength(2);
    sendAgent({kind:'plan.updated',plan:{updatedAt:'2026-12-21T12:01:00.000Z',plan:plan.plan.map(item=>({...item,status:'completed' as const}))}});
    expect(card.open).toBe(false);
    sendAgent({kind:'plan.updated',plan});expect(card.open).toBe(false);
    await finish();await build();expect(container.querySelector('.hyper-agent-plan')).toBeNull();await finish();
  }finally{act(()=>root.unmount());container.remove();}
});

it('keeps the composer enabled and queues Enter as a revision after the active build', async () => {
  const {root,container,workspace,click,build,finish}=mountBuilder();
  try {
    workspace('A');await click('New app');
    const calls=vi.spyOn(window.hypertask.hyperApps,'build');
    await build();
    const textarea=container.querySelector<HTMLTextAreaElement>('.ha-composer textarea')!;
    expect(textarea.disabled).toBe(false);
    await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(textarea,'Add a weekly summary');
      textarea.dispatchEvent(new Event('input',{bubbles:true}));
    });
    await act(async()=>{textarea.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));});
    expect(calls).toHaveBeenCalledOnce();
    expect(container.querySelector<HTMLTextAreaElement>('.ha-queued textarea')?.value).toBe('Add a weekly summary');
    await finish();
    expect(calls).toHaveBeenCalledTimes(2);
    expect(calls.mock.calls[1][0]).toMatchObject({request:'Add a weekly summary',previous:source});
    await finish();
  } finally {act(()=>root.unmount());container.remove();}
});

it('keeps an incomplete draft private and continues through buildRun with its existing files', async()=>{
  const library = mockLibrary();
  const {root,container,workspace,click,build}=mountBuilder();
  const draft=JSON.stringify({format:'hyper-app-code',version:1,name:'Reading shelf',subtitle:'',files:{'index.html':'<main>Reading shelf</main>'}});
  const detailed=vi.fn<NonNullable<HyperAppsApi['buildRun']>>()
    .mockResolvedValueOnce({ok:true,value:{buildId:'first',app:null,draft,canContinue:true,incomplete:{reason:'steps'}}})
    .mockResolvedValueOnce({ok:true,value:{buildId:'second',app:draft,draft,canContinue:false}});
  window.hypertask.hyperApps.buildRun=detailed;
  window.hypertask.hyperApps.openSandbox=vi.fn(async()=>({ok:true as const,value:{channel:crypto.randomUUID(),url:'hyper-app://sandbox/reading'}}));
  const legacy=vi.spyOn(window.hypertask.hyperApps,'build');
  try {
    workspace('A');await click('New app');
    const file = new File(['reading list'], 'books.txt');
    await act(async () => {
      const event = new Event('drop', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files: [file] } });
      container.querySelector('[data-hyper-drop-zone]')!.dispatchEvent(event);
    });
    await build();
    expect(legacy).not.toHaveBeenCalled();
    expect(container.querySelector('.ha-code-app')).not.toBeNull();
    expect(container.querySelector('.ha-chat [role=alert]')?.textContent).toContain('last working preview');
    expect([...container.querySelectorAll('button')].find(b=>b.textContent==='Save app')?.disabled).toBe(true);
    await click('Continue building');
    expect(detailed).toHaveBeenCalledTimes(2);
    expect(detailed.mock.calls[1][0].previous).toBe(draft);
    const first = detailed.mock.calls[0][0];
    expect(first.uploads?.[0]?.name).toBe('books.txt');
    expect(first.assets?.[0]?.id).toBeTruthy();
    expect(detailed.mock.calls[1][0].uploads).toEqual(first.uploads);
    expect(detailed.mock.calls[1][0].assets).toEqual(first.assets);
    await click('Save app');
    expect(library.read()?.files.map(file => file.id)).toEqual([first.assets![0]!.id]);
    expect(localStorage.length).toBeGreaterThan(0);
  }finally{act(()=>root.unmount());container.remove();}
});

it.each(['success', 'stop', 'failure'] as const)('preserves saved album data and Undo through preview writes on %s', async outcome => {
  const albums = [{ id: 'a', name: 'North' }, { id: 'b', name: 'Coast' }, { id: 'c', name: 'Home' }];
  const data = { hyperCodeStorage: { albums, captions: { photo: 'Family trip' } } };
  const before = JSON.stringify(data), id = crypto.randomUUID();
  const code = JSON.stringify({ format: 'hyper-app-code', version: 1, name: 'Family albums', subtitle: '',
    files: { 'index.html': '<main>Family albums</main>' } });
  const profile = create(UserProfilePBSchema, { id: 1n });
  const key = 'hypertask.apps.v1.' + JSON.stringify([profile.userAuthType, '1', 'A']) + '.' + id;
  localStorage.setItem(key, JSON.stringify({ id, source: code, data, createdAt: Date.now(), history: [], locale: 'en-US' }));
  const { root, container, workspace, click, build, send, finish } = mountBuilder();
  const channel = crypto.randomUUID();
  window.hypertask.hyperApps.openSandbox = vi.fn(async () => ({ ok: true as const, value: { channel, url: 'hyper-app://sandbox/albums' } }));
  try {
    workspace('A'); await click('Family albums'); await click('Edit app');
    // A completed revision gives us an Undo snapshot before the next build.
    await build(); await finish({ ok: true, value: code });
    expect(container.querySelector('[aria-label="Undo last edit"]'), 'Undo exists before build').not.toBeNull();
    await build(); send(code, false, 'validate');
    const frame = container.querySelector('iframe')!, postMessage = vi.fn();
    Object.defineProperty(frame, 'contentWindow', { value: { postMessage }, configurable: true });
    const bridge = async (method: string, args: object) => act(async () => {
      dispatchEvent(new MessageEvent('message', { origin: 'null', source: frame.contentWindow,
        data: { version: 1, channel, id: crypto.randomUUID(), method, args } }));
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    await bridge('storage.get', { key: 'albums' });
    expect(postMessage.mock.calls.at(-1)?.[0]).toMatchObject({ ok: true, value: albums });
    await bridge('storage.set', { key: 'albums', value: [] });
    await bridge('storage.delete', { key: 'captions' });
    if (outcome === 'stop') { await click('Stop building'); await finish(); }
    else await finish(outcome === 'failure' ? { ok: false, kind: 'other', message: 'Build failed' } : { ok: true, value: code });
    expect(container.querySelector('[aria-label="Undo last edit"]')).not.toBeNull();
    expect(JSON.stringify(JSON.parse(localStorage.getItem(key)!).data)).toBe(before);
    await click('Save app');
    expect(JSON.stringify(JSON.parse(localStorage.getItem(key)!).data)).toBe(before);
    workspace('B'); workspace('A'); await click('Family albums');
    expect(JSON.stringify(JSON.parse(localStorage.getItem(key)!).data)).toBe(before);
  } finally { act(() => root.unmount()); container.remove(); }
});

it('starts with the configured LAN model, reports real activity and safely undoes draft changes', async () => {
  const { root, workspace, container, click, build, send, finish, catalog } = mountBuilder();
  try {
    workspace('A');
    await click('New app');
    const local = container.querySelector('.ha-context button:last-child')!;
    expect(local.textContent).toBe('Local draft');
    expect(local.hasAttribute('aria-label')).toBe(false);
    expect(container.querySelector('.ha-composer-footer')?.textContent).toContain('Studio');
    expect(container.querySelector('[aria-label="Reasoning effort"]')?.textContent).toContain('Default');
    expect(catalog).not.toHaveBeenCalledWith(true);
    await click('Refresh models');
    expect(catalog).toHaveBeenCalledWith(true);
    const request = vi.spyOn(window.hypertask.hyperApps, 'build');
    await build();
    const { transport } = request.mock.calls[0]![0];
    expect(transport.tools).toBe(true);
    expect(hyperDecode(transport.model)).toMatchObject({ id: 'test', effort: 'high' });
    send('', false, 'inspect');
    send(source, false, 'edit');
    send(source, false, 'edit');
    send('', false, 'validate');
    expect(container.querySelector('.ha-build')?.textContent).toContain('Office LAN · Studio · High');
    expect(container.querySelector('.ha-composer-footer')?.textContent).toContain('Studio');
    expect(container.querySelectorAll('.ha-build li')).toHaveLength(3);
    await finish();
    expect(container.querySelector('.ha-build')?.textContent).toContain('Preview ready');
    await click('Undo last edit');
    expect(container.querySelector('.ha-build')).toBeNull();
    expect(container.querySelector('textarea')?.value).toBe('Make a hydration app');
    expect(container.querySelector('.ha-product')).toBeNull();
    await build();
    await finish();
    await click('Increase');
    expect(container.querySelector('[aria-label="Undo last edit"]')).toBeNull();
    await click('Save app');
    workspace('B'); workspace('A'); await click('Water break'); await click('Edit app');
    expect(container.querySelector('.ha-build')?.textContent).toContain('Office LAN · Studio · High');
  } finally { act(() => root.unmount()); }
});

it('stages dropped files, passes bytes to the build and clears chips after success', async () => {
  const { root, container, workspace, click, build, finish } = mountBuilder();
  try {
    workspace('A'); await click('New app');
    const data = new TextEncoder().encode('project notes');
    const file = new File([data], 'brief.txt');
    await act(async () => {
      const event = new Event('drop', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files: [file] } });
      // Dropped anywhere on the Apps page, which is the marked drop zone.
      container.querySelector('[data-hyper-drop-zone]')!.dispatchEvent(event);
    });
    expect(container.querySelector('.hyper-upload-chip')?.textContent).toContain('brief.txt');
    const request = vi.spyOn(window.hypertask.hyperApps, 'build');
    await build();
    expect(request.mock.calls[0]![0].uploads).toEqual([{ name: 'brief.txt', data }]);
    expect(request.mock.calls[0]![0].assets).toEqual([{ id: expect.any(String), name: 'brief.txt', type: 'text/plain', size: data.byteLength }]);
    await finish();
    expect(container.querySelector('.hyper-upload-chip')).toBeNull();
  } finally { act(() => root.unmount()); }
});

it('opens model settings when no endpoint is configured and keeps local drafting separate', async () => {
  const { root, container, workspace, click, build } = mountBuilder([]);
  const open = vi.fn();
  const off = openSettings.on(open);
  try {
    workspace('A');
    await click('New app');
    expect(container.querySelector('.ha-unavailable')?.textContent).toContain('Settings');
    const local = container.querySelector('.ha-context button:last-child')!;
    expect(local.textContent).toBe('Build on device');
    expect(local.hasAttribute('aria-label')).toBe(false);
    await click('Model settings');
    expect(open).toHaveBeenCalledWith('connections/ai');
    const send = vi.spyOn(window.hypertask.hyperApps, 'build');
    await build('make a timer');
    expect(container.querySelector('.ha-time')?.textContent).toBe('25:00');
    expect(send).not.toHaveBeenCalled();
  } finally { off(); act(() => root.unmount()); }
});

it('keeps the submitted model visible through catalog changes, cancels and ignores late output', async () => {
  const { root, workspace, container, click, build, send, finish, catalog } = mountBuilder();
  try {
    workspace('A');
    await click('New app');
    const cancel = vi.spyOn(window.hypertask.hyperApps, 'cancel');
    await build();
    catalog.mockResolvedValue({ ok: true, value: [] });
    await act(async () => { window.dispatchEvent(new Event(hyperModelsChanged)); });
    expect(container.querySelector('.ha-composer-footer')?.textContent).toContain('Studio');
    expect(container.querySelector('.ha-composer-footer')?.textContent).toContain('Default');
    await click('Stop building');
    expect(cancel).toHaveBeenCalledOnce();
    send(source, false, 'finish');
    await finish();
    expect(container.querySelector('.ha-unavailable')).not.toBeNull();
    expect(container.querySelector('textarea')?.value).toBe('Make a hydration app');
    expect(container.querySelector('.ha-product')).toBeNull();
  } finally { act(() => root.unmount()); }
});

it('creates and customizes a Hebrew app offline, switches language and keeps the override across launches', async () => {
  const { root, container, workspace, click, build, select, catalog } = mountBuilder([]);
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
    await click('Customize components');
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
    expect(catalog).toHaveBeenCalledOnce();
    expect(catalog).not.toHaveBeenCalledWith(true);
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
    expect(catalog).not.toHaveBeenCalledWith(true);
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
    const retry = container.querySelector('.ha-context button:last-child')!;
    expect(retry.textContent).toBe('Build on device');
    expect(retry.hasAttribute('aria-label')).toBe(false);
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

it.each([{ offline: false, groups: undefined }, { offline: true, groups: [] as HyperModelGroup[] }])('never turns a saved code app into a widget app with local tools (offline: $offline)', async ({ offline, groups }) => {
  const code = JSON.stringify({ format: 'hyper-app-code', version: 1, name: 'Family albums', subtitle: '', files: { 'index.html': '<main>Albums</main>' } });
  const profile = create(UserProfilePBSchema, { id: 1n }), id = crypto.randomUUID();
  const key = 'hypertask.apps.v1.' + JSON.stringify([profile.userAuthType, '1', 'A']) + '.' + id;
  localStorage.setItem(key, JSON.stringify({ id, source: code, data: { hyperCodeStorage: { albums: [{ id: 'a' }] } }, createdAt: Date.now(), history: [], locale: 'en-US' }));
  const { root, container, workspace, click } = mountBuilder(groups);
  window.hypertask.hyperApps.openSandbox = vi.fn(async () => ({ ok: true as const, value: { channel: crypto.randomUUID(), url: 'hyper-app://sandbox/albums' } }));
  try {
    workspace('A'); await click('Family albums'); await click('Edit app');
    const textarea = container.querySelector<HTMLTextAreaElement>('.ha-composer textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'add a timer');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const local = container.querySelector<HTMLButtonElement>('.ha-context button:last-child')!;
    const components = container.querySelector<HTMLButtonElement>('[aria-label="Customize components"]')!;
    const reason = 'This app is built from code, so built-in components can’t change it. Describe the change to a model instead.';
    expect(local.textContent).toBe(offline ? 'Build on device' : 'Local draft');
    expect([local.disabled, components.disabled]).toEqual([true, true]);
    expect([local.title, components.title]).toEqual([reason, reason]);
    // With no model, the prompt's hint and Enter used to point at the local draft.
    if (offline) {
      expect(textarea.title).toBe(reason);
      const focus = vi.spyOn(local, 'focus');
      await act(async () => { textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
      expect(focus).not.toHaveBeenCalled();
    }
    await act(async () => { local.click(); components.click(); });
    expect(container.querySelector('.ha-customize')).toBeNull();
    expect(container.querySelector('.ha-thread [role=alert]')).toBeNull();
    expect(container.querySelector('.ha-code-app')).not.toBeNull();
    await click('Save app');
    expect(JSON.parse(localStorage.getItem(key)!).source).toBe(code);
  } finally { act(() => root.unmount()); }
});
