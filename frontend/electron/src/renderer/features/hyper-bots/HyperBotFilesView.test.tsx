// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HyperBotFileInfo } from '@shared/HyperBotFiles';
import type { HyperBotBrainFile } from '@shared/HyperBotNotes';

const projectNames = vi.hoisted(() => new Map<string, string>());
vi.mock('@/features/view/view-service', () => ({
  ViewBackendService: {
    getView: async (id: string) => projectNames.has(id)
      ? { ok: true, value: { id, name: projectNames.get(id) } }
      : { ok: false, error: { msg: 'not found' } },
  },
}));

import { HyperBotFilesView } from './HyperBotFilesView';
import { hyperBotOnFilesChanged } from './HyperBotPreview';
import { hyperBotProjectFolderNames } from './HyperBotProjectFiles';

const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const P3 = '33333333-3333-4333-8333-333333333333';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) act(() => mounted!.root.unmount());
  mounted?.container.remove();
  mounted = null;
});

let botFiles: HyperBotFileInfo[];
let brainFiles: HyperBotBrainFile[];
let projectFiles: Record<string, HyperBotFileInfo[]>;
const ok = <T,>(value: T) => ({ ok: true as const, value });
const api = {
  listTemplates: vi.fn(async () => ok<import('@shared/HyperBotTemplates').HyperBotTemplateItem[]>([])),
  openTemplate: vi.fn(async () => ok(null)),
  exportTemplate: vi.fn(async () => ok(true)),
  listFiles: vi.fn(async ({ projectId }: { botId: string; projectId?: string }) => ok(projectId ? projectFiles[projectId] ?? [] : botFiles)),
  listProjectFolders: vi.fn(async () => ok(Object.entries(projectFiles).map(([projectId, files]) => ({ projectId, files: files.length, size: 1 })))),
  openFolder: vi.fn(async (_: { botId: string; projectId?: string }) => ok(undefined)),
  openFile: vi.fn(async (_: { botId: string; name: string; projectId?: string }) => ok<string | null>(null)),
  saveFile: vi.fn(async (_: { botId: string; name: string; projectId?: string }) => ok(true)),
  notes: vi.fn(async (_: { botId: string }) => ok({ files: brainFiles, revision: 'r', canUndo: false })),
  deleteFile: vi.fn(async ({ name, projectId, folder }: { botId: string; name: string; projectId?: string; folder?: string }) => {
    if (folder) brainFiles = brainFiles.filter(file => file.path !== folder + '/' + name);
    else if (projectId) projectFiles[projectId] = (projectFiles[projectId] ?? []).filter(file => file.name !== name);
    else botFiles = botFiles.filter(file => file.name !== name);
    return ok(projectId ? projectFiles[projectId]! : botFiles);
  }),
};

beforeEach(() => {
  vi.clearAllMocks();
  projectNames.clear();
  projectNames.set(P1, 'Website redesign');
  botFiles = [{ name: 'own.txt', size: 3 }];
  brainFiles = [];
  projectFiles = { [P1]: [{ name: 'brief.md', size: 5 }] };
  vi.stubGlobal('hypertask', { hyperBots: api });
  (window as unknown as { hypertask: unknown }).hypertask = { hyperBots: api };
  // The list layout shows per-row Open buttons (the default grid opens folders on double-click).
  window.localStorage.setItem('hyperBotFilesView:u1', JSON.stringify({ viewMode: 'list' }));
});

async function mount() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => { root.render(<HyperBotFilesView botId="scout" botName="Scout" userId="u1" />); });
  await act(async () => {});
  return container;
}
const byLabel = (container: HTMLElement, label: string) => {
  const found = container.querySelector(`[aria-label="${label}"]`);
  if (!found) throw new Error(`No element labelled ${label}: ${container.textContent}`);
  return found as HTMLElement;
};
const byText = (container: HTMLElement, text: string) => {
  const found = [...container.querySelectorAll('button')].find(button => button.textContent?.trim() === text);
  if (!found) throw new Error(`No button ${text}`);
  return found;
};
const click = (target: HTMLElement) => act(async () => { target.click(); });

describe('HyperBotFilesView project folders', () => {
  it('lists each project folder by project name next to the bot files', async () => {
    const container = await mount();
    expect(api.listFiles).toHaveBeenCalledWith({ botId: 'scout' });
    expect(api.listFiles).toHaveBeenCalledWith({ botId: 'scout', projectId: P1 });
    expect(container.textContent).toContain('own.txt');
    expect(byLabel(container, 'Open folder Website redesign')).toBeTruthy();
    expect(container.textContent).not.toContain('brief.md');
  });

  it('opens, downloads and deletes a project file in the project scope', async () => {
    const container = await mount();
    await click(byLabel(container, 'Open folder Website redesign'));
    expect(container.textContent).toContain('brief.md');
    expect(container.textContent).not.toContain('own.txt');

    await click(byLabel(container, 'Open brief.md'));
    expect(api.openFile).toHaveBeenCalledWith({ botId: 'scout', name: 'brief.md', projectId: P1 });
    await click(byLabel(container, 'Download brief.md'));
    expect(api.saveFile).toHaveBeenCalledWith({ botId: 'scout', name: 'brief.md', projectId: P1 });

    await click(byText(container, 'Open project folder'));
    expect(api.openFolder).toHaveBeenCalledWith({ botId: 'scout', projectId: P1 });

    // Listings kept elsewhere (file links in replies) hear of the deletion.
    const changed = vi.fn();
    const off = hyperBotOnFilesChanged(changed);
    await click(byLabel(container, 'Delete brief.md'));
    await click(byLabel(container, 'Confirm delete brief.md'));
    expect(api.deleteFile).toHaveBeenCalledWith({ botId: 'scout', name: 'brief.md', projectId: P1 });
    expect(container.textContent).not.toContain('brief.md');
    expect(changed).toHaveBeenCalledOnce();
    off();
  });

  it('shows account templates as read-only copies and keeps a project named Templates separate', async () => {
    projectNames.set(P2, 'Templates');
    projectFiles[P2] = [{ name: 'Brief.docx', size: 25 }];
    api.listTemplates.mockResolvedValueOnce(ok([{ templateId: 'artifact-template-brief', name: 'Brief', description: 'Sales', extension: 'docx', size: 90 }]));
    const container = await mount();
    expect(byLabel(container, 'Open folder Templates (' + P2.slice(0, 8) + ')')).toBeTruthy();
    await click(byLabel(container, 'Open folder Templates'));
    expect(container.textContent).not.toContain('Open bot folder');
    expect(container.querySelector('[data-folder-action="delete"]')).toBeNull();
    await click(byLabel(container, 'Open Brief.docx'));
    await click(byLabel(container, 'Download Brief.docx'));
    for (const action of [api.openTemplate, api.exportTemplate]) {
      expect(action).toHaveBeenCalledWith({ botId: 'scout', templateId: 'artifact-template-brief' });
    }
    expect(api.openFile).not.toHaveBeenCalled();
    expect(api.saveFile).not.toHaveBeenCalled();
  });

  it('keeps bot-file actions in the bot scope', async () => {
    const container = await mount();
    await click(byLabel(container, 'Download own.txt'));
    expect(api.saveFile).toHaveBeenCalledWith({ botId: 'scout', name: 'own.txt' });
    await click(byText(container, 'Open bot folder'));
    expect(api.openFolder).toHaveBeenCalledWith({ botId: 'scout' });
  });

  it('does not report "Saved" when the save dialog is cancelled', async () => {
    api.saveFile.mockResolvedValueOnce(ok(false));
    const container = await mount();
    await click(byLabel(container, 'Download own.txt'));
    expect(container.textContent).not.toContain('Saved');
  });

  it('shows the brain areas in the memory and soul folders, keeps project folders apart, and routes their actions to the brain', async () => {
    brainFiles = [{ path: 'MEMORY.md', content: '# Memory\n' }, { path: 'memory/work.md', content: '# Work\n- Apollo.\n', modifiedAt: '2026-12-08T10:00:00.000Z' },
      { path: 'soul/tone.md', content: '# Tone\n' }];
    projectNames.set(P2, 'Memory');
    projectFiles[P2] = [{ name: 'x.md', size: 1 }];
    const container = await mount();
    expect(api.notes).toHaveBeenCalledWith({ botId: 'scout' });
    expect(byLabel(container, 'Open folder soul')).toBeTruthy();
    expect(byLabel(container, 'Open folder Memory (' + P2.slice(0, 8) + ')')).toBeTruthy();
    await click(byLabel(container, 'Open folder memory'));
    expect(container.textContent).toContain('work.md');
    expect(container.textContent).not.toContain('x.md');
    await click(byLabel(container, 'Download work.md'));
    expect(api.saveFile).toHaveBeenCalledWith({ botId: 'scout', name: 'work.md', folder: 'memory' });
    await click(byLabel(container, 'Delete work.md'));
    await click(byLabel(container, 'Confirm delete work.md'));
    expect(api.deleteFile).toHaveBeenCalledWith({ botId: 'scout', name: 'work.md', folder: 'memory' });
    await act(async () => {});
    expect(container.textContent).not.toContain('work.md');
  });

  it('still lists bot files when the project folders cannot be read', async () => {
    api.listProjectFolders.mockResolvedValueOnce({ ok: false, message: 'offline' } as never);
    const container = await mount();
    expect(container.textContent).toContain('own.txt');
  });

  it('names folders safely: unknown projects, duplicate names and path separators', () => {
    projectNames.clear();
    const names = hyperBotProjectFolderNames([
      { projectId: P1, name: 'Plans/2027' },
      { projectId: P2, name: 'Plans/2027' },
      { projectId: P3, name: null },
    ]);
    expect(names.get(P1)).not.toContain('/');
    expect(new Set(names.values()).size).toBe(3);
    expect(names.get(P3)).toContain('33333333');
  });
});

describe('HyperBotToolsForm file tools note', () => {
  it('says project files go to the project folder, not only the bot folder', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { HYPER_BOTS_DEFAULT_SETTINGS: settings } = await import('@shared/HyperBots');
    const { HyperBotToolsForm } = await import('./HyperBotTools');
    const html = renderToStaticMarkup(<HyperBotToolsForm settings={settings} bot={settings.bots[0]!} onChange={() => {}} />);
    expect(html).not.toContain('run inside this bot’s folder.');
    expect(html).toMatch(/project’s folder/);
  });
});

describe('HyperBotToolsForm template saving', () => {
  it('offers an Ask switch for saving a template, on by default, so the owner can allow it explicitly', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { HYPER_BOTS_DEFAULT_SETTINGS } = await import('@shared/HyperBots');
    const { HyperBotToolsForm } = await import('./HyperBotTools');
    const base = structuredClone(HYPER_BOTS_DEFAULT_SETTINGS);
    const bot = { ...base.bots[0]!, tools: [...base.bots[0]!.tools, 'bot_artifact_template_create' as const] };
    const html = renderToStaticMarkup(<HyperBotToolsForm settings={{ ...base, bots: [bot, ...base.bots.slice(1)] }} bot={bot} onChange={() => {}} />);
    expect(html).toMatch(/aria-checked="true" aria-label="Ask before saving a template"/);
    // Its two switches carry visible captions, so Ask is not mistaken for Enable.
    const at = html.indexOf('aria-label="Ask before saving a template"');
    // The Ask caption sits right before that switch (no other switch in between), the Enable caption right after it.
    expect(html.lastIndexOf('>Ask</span>', at)).toBeGreaterThan(html.lastIndexOf('</button>', at));
    const rest = html.slice(at);
    expect(rest.indexOf('>Enable</span>')).toBeGreaterThan(0);
    expect(rest.indexOf('>Enable</span>')).toBeLessThan(rest.indexOf('aria-label="Enable '));
    const allowed = { ...bot, toolPolicies: { bot_artifact_template_create: 'allow' as const } };
    const after = renderToStaticMarkup(<HyperBotToolsForm settings={{ ...base, bots: [allowed, ...base.bots.slice(1)] }} bot={allowed} onChange={() => {}} />);
    expect(after).toMatch(/aria-checked="false" aria-label="Ask before saving a template"/);
  });
});

describe('HyperBotFilesView in bot settings', () => {
  it('opens a file in the preview, but keeps the dialog and opens as before while settings have unsaved edits', async () => {
    const { HyperBotSettingsDialog } = await import('./HyperBotSettingsDialog');
    const { HyperBotPreviewContext } = await import('./HyperBotPreview');
    const { HYPER_BOTS_DEFAULT_SETTINGS, hyperBotsWithDirectRooms } = await import('@shared/HyperBots');
    const settings = hyperBotsWithDirectRooms(structuredClone(HYPER_BOTS_DEFAULT_SETTINGS));
    const bot = settings.bots[0]!;
    const room = settings.rooms.find(row => row.kind === 'direct' && row.botIds[0] === bot.id)!;
    const connections = { model: { ready: true, detail: 'gpt-x' }, outlook: { ready: false, problem: 'x' }, jira: { ready: false, problem: 'x' } } as const;
    for (const edited of [false, true]) {
      const preview = vi.fn();
      api.openFile.mockClear();
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);
      mounted = { root, container };
      await act(async () => { root.render(<HyperBotPreviewContext.Provider value={preview}>
        <HyperBotSettingsDialog settings={settings} bot={bot} room={room} connections={connections} onSave={async () => true} onClose={() => {}} userId="u1" />
      </HyperBotPreviewContext.Provider>); });
      if (edited) {
        const name = [...document.querySelectorAll<HTMLInputElement>('input')].find(input => input.value === bot.name)!;
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, bot.name + ' 2');
          name.dispatchEvent(new Event('input', { bubbles: true }));
        });
      }
      await click([...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === 'Files')!);
      await act(async () => {});
      await click(byLabel(document.body, 'Open own.txt'));
      if (edited) {
        expect(preview).not.toHaveBeenCalled();
        expect(api.openFile).toHaveBeenCalledWith(expect.objectContaining({ botId: bot.id, name: 'own.txt' }));
      } else {
        expect(preview).toHaveBeenCalledWith(expect.objectContaining({ botId: bot.id, name: 'own.txt' }), { size: 3 });
      }
      act(() => root.unmount());
      container.remove();
      mounted = null;
    }
  });
});
