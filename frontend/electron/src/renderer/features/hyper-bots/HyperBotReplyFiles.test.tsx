// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { HYPER_BOTS_DEFAULT_SETTINGS, type HyperBotsEvent, type HyperBotsMessage, type HyperBotsSnapshot } from '@shared/HyperBots';
import type { HyperBotFileInfo } from '@shared/HyperBotFiles';
import { HyperBotPreviewContext } from './HyperBotPreview';
import { HyperBotTranscript } from './HyperBotTranscript';
import { hyperBotReplyFileReference, hyperBotReplyScopes, hyperBotResolveReplyFile, type HyperBotReplyFileIndex } from './HyperBotReplyFiles';

vi.mock('./HyperBotProjectFiles', async original => ({
  ...await original<typeof import('./HyperBotProjectFiles')>(),
  hyperBotProjectName: async (projectId: string) => projectId === PROJECT_B ? 'Launch' : null,
}));

const PROJECT_A = '11111111-1111-4111-8111-111111111111';
const PROJECT_B = '22222222-2222-4222-8222-222222222222';
const DIGEST = 'a'.repeat(64);

describe('reply file references', () => {
  it('takes a bare name, ./name or files/name with a line suffix, and never a folder, absolute path or scheme', () => {
    expect(hyperBotReplyFileReference('report.md', 'code')).toBe('report.md');
    expect(hyperBotReplyFileReference(' ./report.md ', 'code')).toBe('report.md');
    expect(hyperBotReplyFileReference('files/report.md:12', 'code')).toBe('report.md');
    expect(hyperBotReplyFileReference('report.md#L3-L9', 'code')).toBe('report.md');
    expect(hyperBotReplyFileReference('plan%20v2.docx#intro', 'link')).toBe('plan v2.docx');
    expect(hyperBotReplyFileReference('./דוח.xlsx', 'link')).toBe('דוח.xlsx');
    for (const [text, kind] of [
      ['../report.md', 'code'], ['C:\\Users\\me\\report.md', 'code'], ['/etc/report.md', 'code'], ['docs/report.md', 'code'],
      ['memory/notes.md', 'code'], ['report.md\nnext', 'code'], ['', 'code'], ['.env', 'code'],
      ['file:///C:/report.md', 'link'], ['javascript:alert(1)', 'link'], ['/report.md', 'link'], ['//host/report.md', 'link'],
      ['..%2Freport.md', 'link'], ['%E0%A4%A', 'link'], ['C:report.md', 'link'],
    ] as const) expect(hyperBotReplyFileReference(text, kind), text).toBeNull();
  });

  const index: HyperBotReplyFileIndex = { folders: [
    { botId: 'scout', names: ['report.md', 'Notes.txt', 'shared.csv'] },
    { botId: 'scribe', names: ['scribe-only.md'] },
    { botId: 'scout', projectId: PROJECT_A, projectName: 'Ops', names: ['shared.csv', 'roadmap.docx', 'Case.md', 'case.MD'] },
  ] };

  it('finds only listed files: the reply\'s own folder first, then the bot\'s folder, then the chat\'s projects', () => {
    expect(hyperBotResolveReplyFile(index, 'scout', 'report.md')).toEqual({ botId: 'scout', name: 'report.md' });
    // A name in both folders opens from the bot folder, unless this reply saved its file in the project.
    expect(hyperBotResolveReplyFile(index, 'scout', 'shared.csv')).toEqual({ botId: 'scout', name: 'shared.csv' });
    expect(hyperBotResolveReplyFile(index, 'scout', 'shared.csv', [{ botId: 'scout', name: 'shared.csv', projectId: PROJECT_A }]))
      .toEqual({ botId: 'scout', name: 'shared.csv', projectId: PROJECT_A, projectName: 'Ops' });
    expect(hyperBotResolveReplyFile(index, 'scout', 'roadmap.docx')).toEqual({ botId: 'scout', name: 'roadmap.docx', projectId: PROJECT_A, projectName: 'Ops' });
    // Letter case is forgiven only when one file matches; the listed name is what opens.
    expect(hyperBotResolveReplyFile(index, 'scout', 'notes.txt')).toEqual({ botId: 'scout', name: 'Notes.txt' });
    expect(hyperBotResolveReplyFile(index, 'scout', 'CASE.md')).toBeNull();
    // Another bot's folder and unlisted names stay plain.
    expect(hyperBotResolveReplyFile(index, 'scout', 'scribe-only.md')).toBeNull();
    expect(hyperBotResolveReplyFile(index, 'scout', 'missing.md')).toBeNull();
    expect(hyperBotResolveReplyFile(index, 'scribe', 'report.md')).toBeNull();
  });

  it('takes the chat\'s projects from its files, steps and requests, skipping ids that are not project ids', () => {
    const scopes = hyperBotReplyScopes({
      messages: [message(1, { author: { kind: 'bot', botId: 'scout' }, artifacts: [{ botId: 'scout', name: 'a.md', size: 1, digest: DIGEST, projectId: PROJECT_A, projectName: 'Ops' }] })],
      runs: [{ ...run, trace: [{ kind: 'tool', id: 't', step: 1, tool: 'bot_read_file', args: { name: 'x.md', projectId: PROJECT_B }, status: 'done', startedAt: 1 },
        { kind: 'tool', id: 'u', step: 2, tool: 'bot_read_file', args: { name: 'y.md', projectId: '../elsewhere' }, status: 'done', startedAt: 1 }] }],
      approvals: [],
    });
    expect(scopes.botIds).toEqual(['scout']);
    expect(scopes.projectIds.sort()).toEqual([PROJECT_A, PROJECT_B].sort());
    expect(scopes.names.get(PROJECT_A)).toBe('Ops');
  });
});

const at = '2026-12-24T10:00:00.000Z';
function message(n: number, patch: Partial<HyperBotsMessage>): HyperBotsMessage {
  return { id: `00000000-0000-4000-8000-00000000000${n}`, roomId: 'ops', clientMessageId: `00000000-0000-4000-8000-00000000010${n}`, author: { kind: 'user' }, text: '', model: null, runId: null, hop: 0, createdAt: at, ...patch };
}
const run = { id: 'run-1', roomId: 'ops', botId: 'scout', triggerMessageId: message(1, {}).id, model: 'm', status: 'done' as const, steps: 1, error: null, createdAt: at, updatedAt: at };

describe('file names in a bot reply', () => {
  let mounted: { root: Root; container: HTMLElement } | null = null;
  beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  });
  afterEach(() => {
    if (mounted) act(() => mounted!.root.unmount());
    mounted?.container.remove();
    mounted = null;
    delete (window as { hypertask?: unknown }).hypertask;
  });

  const files = (...names: string[]): HyperBotFileInfo[] => names.map(name => ({ name, size: 10 }));
  function setup(text: string, { preview = true, folders }: { preview?: boolean; folders?: Record<string, HyperBotFileInfo[]> } = {}) {
    const listed: Record<string, HyperBotFileInfo[]> = folders ?? {
      scout: files('report.md', 'plan v2.docx', 'דוח.xlsx'),
      [PROJECT_B]: files('roadmap.docx'),
    };
    let emit: ((event: HyperBotsEvent) => void) | undefined;
    const listFiles = vi.fn(async ({ botId, projectId }: { botId: string; projectId?: string }) => ({ ok: true as const, value: listed[projectId ?? botId] ?? [] }));
    (window as { hypertask?: unknown }).hypertask = { hyperBots: { listFiles, onEvent: (listener: (event: HyperBotsEvent) => void) => { emit = listener; return () => {}; } } };
    const snapshot: HyperBotsSnapshot = {
      settings: HYPER_BOTS_DEFAULT_SETTINGS, roomId: 'ops', approvals: [],
      runs: [{ ...run, trace: [{ kind: 'tool', id: 't', step: 1, tool: 'bot_list_files', args: { projectId: PROJECT_B }, status: 'done', startedAt: 1, finishedAt: 2 }] }],
      messages: [message(1, { text: 'What did you save?' }), message(2, { author: { kind: 'bot', botId: 'scout' }, runId: 'run-1', text })],
      connections: { model: { ready: true, detail: 'gpt-x' }, outlook: { ready: false, problem: 'x' }, jira: { ready: false, problem: 'x' } },
    };
    const open = vi.fn();
    const container = document.createElement('div');
    container.setAttribute('data-hyper-bot', '');
    document.body.append(container);
    const root = createRoot(container);
    const transcript = <HyperBotTranscript snapshot={snapshot} name="Scout" members={[]} deciding={[]} onDecide={() => {}} />;
    act(() => root.render(preview ? <HyperBotPreviewContext.Provider value={open}>{transcript}</HyperBotPreviewContext.Provider> : transcript));
    mounted = { root, container };
    return { container, open, listFiles, listed, emit: (event: HyperBotsEvent) => emit?.(event) };
  }
  const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); });
  const links = (container: HTMLElement) => [...container.querySelectorAll<HTMLButtonElement>('.hb-reply-file-link')];

  it('opens inline code and relative links that name a stored file in the preview panel, and leaves everything else as it was', async () => {
    const { container, open, listFiles } = setup([
      'Saved `report.md` and [the plan](plan%20v2.docx), with `./דוח.xlsx` and `roadmap.docx` from the project.',
      'Not stored: `missing.md`, [notes](notes.md), `../report.md`, `C:\\temp\\report.md`, [site](https://example.com/report.md).',
      'A link label keeps its code: [`report.md`](report.md).',
    ].join('\n\n'));
    await settle();
    expect(listFiles).toHaveBeenCalledWith({ botId: 'scout' });
    expect(listFiles).toHaveBeenCalledWith({ botId: 'scout', projectId: PROJECT_B });
    expect(links(container).map(link => [link.dataset.fileName, link.textContent])).toEqual([
      ['report.md', 'report.md'], ['plan v2.docx', 'the plan'], ['דוח.xlsx', 'דוח.xlsx'], ['roadmap.docx', 'roadmap.docx'], ['report.md', 'report.md'],
    ]);
    // A link never holds another control.
    expect(container.querySelector('.hb-reply-file-link .hb-reply-file-link, .hb-reply-file-link button')).toBeNull();
    const codes = [...container.querySelectorAll('code[data-streamdown="inline-code"]')].map(code => code.textContent);
    expect(codes).toEqual(['missing.md', '../report.md', 'C:\\temp\\report.md', 'report.md']);
    expect(container.querySelector('a[href="https://example.com/report.md"]')).not.toBeNull();
    expect(container.textContent).toContain('notes');
    act(() => links(container)[1]!.click());
    expect(open).toHaveBeenLastCalledWith({ botId: 'scout', name: 'plan v2.docx' });
    act(() => links(container)[3]!.click());
    expect(open).toHaveBeenLastCalledWith({ botId: 'scout', name: 'roadmap.docx', projectId: PROJECT_B, projectName: 'Launch' });
  });

  it('links a file the bot saves after the reply was drawn, once the bot reports a finished step', async () => {
    vi.useFakeTimers();
    try {
      const { container, listed, emit } = setup('Saving `later.md` now.');
      await settle();
      expect(links(container)).toHaveLength(0);
      listed.scout = files('report.md', 'later.md');
      act(() => emit({ type: 'agent', event: { kind: 'tool.completed' } } as unknown as HyperBotsEvent));
      await act(async () => { vi.advanceTimersByTime(300); });
      await settle();
      expect(links(container).map(link => link.dataset.fileName)).toEqual(['later.md']);
    } finally { vi.useRealTimers(); }
  });

  it('lists nothing and links nothing outside a Hyper-Bot screen with a preview panel', async () => {
    const { container, listFiles } = setup('Saved `report.md`.', { preview: false });
    await settle();
    expect(listFiles).not.toHaveBeenCalled();
    expect(links(container)).toHaveLength(0);
    expect(container.querySelector('code[data-streamdown="inline-code"]')?.textContent).toBe('report.md');
  });
});
