// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HyperBotFileInfo } from '@shared/HyperBotFiles';

vi.mock('@/features/view/view-service', () => ({ ViewBackendService: { getView: async () => ({ ok: false, error: { msg: 'unused' } }) } }));

import { HyperProjectFilesSection } from './HyperProjectFilesSection';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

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

const ok = <T,>(value: T) => ({ ok: true as const, value });
let projectFiles: Record<string, HyperBotFileInfo[]>;
let listeners: Array<(event: { type: string; status?: string }) => void>;
const api = {
  // The bot-scoped API must not be needed: the project folder is addressed by the project alone.
  open: vi.fn(async () => { throw new Error('the project page must not depend on a bot'); }),
  listFiles: vi.fn(async () => { throw new Error('the project page must not depend on a bot'); }),
  listProjectFolders: vi.fn(async () => ok(Object.entries(projectFiles).map(([projectId, files]) => ({ projectId, files: files.length, size: 1 })))),
  // IPC answers with a fresh array each time.
  listProjectFiles: vi.fn(async ({ projectId }: { projectId: string }) => ok([...(projectFiles[projectId] ?? [])])),
  openProjectFolder: vi.fn(async (_: unknown) => ok(undefined)),
  openProjectFile: vi.fn(async (_: unknown) => ok<string | null>('text')),
  saveProjectFile: vi.fn(async (_: unknown) => ok(true)),
  deleteProjectFile: vi.fn(async ({ name, projectId }: { name: string; projectId: string }) => {
    projectFiles[projectId] = projectFiles[projectId]!.filter(file => file.name !== name);
    return ok(projectFiles[projectId]!);
  }),
  onEvent: vi.fn((listener: (event: { type: string; status?: string }) => void) => { listeners.push(listener); return () => { listeners = listeners.filter(l => l !== listener); }; }),
};

beforeEach(() => {
  vi.clearAllMocks();
  listeners = [];
  projectFiles = { [PROJECT]: [{ name: 'report.docx', size: 2048 }], [OTHER]: [{ name: 'elsewhere.txt', size: 1 }] };
  (window as unknown as { hypertask: unknown }).hypertask = { hyperBots: api };
  window.localStorage.setItem('hyperProjectFilesView', JSON.stringify({ viewMode: 'list' }));
});

async function mount(projectId = PROJECT) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => { root.render(<HyperProjectFilesSection projectId={projectId} projectName="Website redesign" />); });
  await act(async () => {});
  return container;
}

describe('HyperProjectFilesSection', () => {
  it("shows only this project's bot-created files, from the project folder, without going through any bot", async () => {
    const container = await mount();
    expect(api.listProjectFiles).toHaveBeenCalledWith({ projectId: PROJECT });
    expect(container.textContent).toContain('report.docx');
    expect(container.textContent).toContain('1 file');
    expect(container.textContent).not.toContain('elsewhere.txt');
    expect(api.open).not.toHaveBeenCalled();
    expect(api.listFiles).not.toHaveBeenCalled();
  });

  it('acts on files in the project scope', async () => {
    const container = await mount();
    await act(async () => { (container.querySelector('[aria-label="Download report.docx"]') as HTMLElement).click(); });
    expect(api.saveProjectFile).toHaveBeenCalledWith({ name: 'report.docx', projectId: PROJECT });
    await act(async () => { (container.querySelector('[aria-label="Delete report.docx"]') as HTMLElement).click(); });
    await act(async () => { (container.querySelector('[aria-label="Confirm delete report.docx"]') as HTMLElement).click(); });
    expect(api.deleteProjectFile).toHaveBeenCalledWith({ name: 'report.docx', projectId: PROJECT });
    expect(container.textContent).toContain('0 files');
  });

  it('renders nothing for a page without a project files folder', async () => {
    const container = await mount('33333333-3333-4333-8333-333333333333');
    expect(container.textContent).toBe('');
    expect(api.listProjectFiles).not.toHaveBeenCalled();
  });

  it('refreshes when a bot run finishes', async () => {
    const container = await mount();
    projectFiles[PROJECT]!.push({ name: 'summary.md', size: 10 });
    await act(async () => { for (const listener of listeners) listener({ type: 'run', status: 'done' }); });
    await act(async () => {});
    expect(container.textContent).toContain('summary.md');
    expect(container.textContent).toContain('2 files');
  });

  it('shows the error main reports, e.g. when the project is no longer accessible', async () => {
    api.listProjectFiles.mockResolvedValueOnce({ ok: false, message: 'This project is unavailable, or you no longer have access to it.' } as never);
    const container = await mount();
    expect(container.textContent).toContain('no longer have access');
  });
});

describe('HyperProjectFilesSection translations', () => {
  it('labels the section through the translation layer', async () => {
    const { useI18nStore } = await import('@/i18n');
    const { Translator } = await import('@/i18n/translator');
    const en = (await import('@resources/translations/en-US.json')).default as Record<string, unknown>;
    const before = useI18nStore.getState();
    useI18nStore.setState({ locale: 'fr-FR', translator: new Translator({ hyperProjectFiles: { title: 'Fichiers du projet', fileCount: { one: '{} fichier', other: '{} fichiers' }, openFolder: 'Ouvrir le dossier du projet' } }, en) });
    try {
      const container = await mount();
      expect(container.textContent).toContain('Fichiers du projet');
      expect(container.textContent).toContain('1 fichier');
      expect(container.textContent).toContain('Ouvrir le dossier du projet');
      expect(container.innerHTML).toContain('aria-label="Files for Website redesign"');
    } finally {
      useI18nStore.setState(before);
    }
  });
});
