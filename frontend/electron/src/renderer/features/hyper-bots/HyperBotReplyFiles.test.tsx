// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { HYPER_BOTS_DEFAULT_SETTINGS, type HyperBotsEvent, type HyperBotsMessage, type HyperBotsSnapshot } from '@shared/HyperBots';
import type { HyperBotFileInfo } from '@shared/HyperBotFiles';
import { HyperBotPreviewContext, hyperBotFilesChanged } from './HyperBotPreview';
import { HyperBotTranscript } from './HyperBotTranscript';
import { hyperBotReplyFileReference, hyperBotReplyScopes, hyperBotResolveReplyFile, type HyperBotReplyFileIndex } from './HyperBotReplyFiles';

vi.mock('./HyperBotProjectFiles', async original => ({
  ...await original<typeof import('./HyperBotProjectFiles')>(),
  hyperBotProjectName: async (projectId: string) => projectId === PROJECT_B ? 'Launch' : null,
}));

const PROJECT_A = '11111111-1111-4111-8111-111111111111';
const PROJECT_B = '22222222-2222-4222-8222-222222222222';
const OLD_SCOUT = '33333333-3333-4333-8333-333333333333';
const NEW_SCOUT = '44444444-4444-4444-8444-444444444444';
const DIGEST = 'a'.repeat(64);

describe('reply file references', () => {
  it('takes a bare name, ./name or files/name with a line suffix, and never a folder, absolute path or scheme', () => {
    expect(hyperBotReplyFileReference('report.md', 'code')).toEqual(['report.md']);
    expect(hyperBotReplyFileReference(' ./report.md ', 'code')).toEqual(['report.md']);
    expect(hyperBotReplyFileReference('files/report.md:12', 'code')).toEqual(['report.md']);
    expect(hyperBotReplyFileReference('report.md#L3-L9', 'code')).toEqual(['report.md#L3-L9', 'report.md']);
    expect(hyperBotReplyFileReference('plan%20v2.docx#intro', 'link')).toEqual(['plan v2.docx']);
    expect(hyperBotReplyFileReference('./דוח.xlsx', 'link')).toEqual(['דוח.xlsx']);
    // A literal '#' in a stored name is tried as written before the line suffix is dropped.
    expect(hyperBotReplyFileReference('report.md%23L1', 'link')).toEqual(['report.md#L1', 'report.md']);
    // The length limit is the stored name's, not that of its percent-encoded form.
    const hebrew = 'ש'.repeat(70) + '.md';
    expect(hyperBotReplyFileReference(encodeURIComponent(hebrew), 'link')).toEqual([hebrew]);
    for (const [text, kind] of [
      ['../report.md', 'code'], ['C:\\Users\\me\\report.md', 'code'], ['/etc/report.md', 'code'], ['docs/report.md', 'code'],
      ['memory/notes.md', 'code'], ['report.md\nnext', 'code'], ['', 'code'], ['.env', 'code'],
      ['file:///C:/report.md', 'link'], ['javascript:alert(1)', 'link'], ['/report.md', 'link'], ['//host/report.md', 'link'],
      ['..%2Freport.md', 'link'], ['%E0%A4%A', 'link'], ['C:report.md', 'link'], ['x'.repeat(401) + '.md', 'code'],
    ] as const) expect(hyperBotReplyFileReference(text, kind), text).toBeNull();
  });

  const index: HyperBotReplyFileIndex = { folders: [
    { botId: 'scout', botInstance: NEW_SCOUT, names: ['report.md', 'Notes.txt', 'shared.csv', 'plan.md', 'report.md#L1'] },
    { botId: 'scribe', botInstance: OLD_SCOUT, names: ['scribe-only.md'] },
    { botId: 'scout', projectId: PROJECT_A, projectName: 'Ops', names: ['shared.csv', 'roadmap.docx', 'Case.md', 'case.MD', 'both.md'] },
    { botId: 'scout', projectId: PROJECT_B, names: ['both.md', 'launch.md'] },
  ] };
  const scout = { botId: 'scout', botInstance: NEW_SCOUT, runKnown: true };
  const bot = (name: string) => ({ botId: 'scout', name, botInstance: NEW_SCOUT });

  it('finds only listed files, in folders the reply used: its bot instance\'s folder and its run\'s projects', () => {
    expect(hyperBotResolveReplyFile(index, scout, ['report.md'])).toEqual(bot('report.md'));
    expect(hyperBotResolveReplyFile(index, scout, ['shared.csv'])).toEqual(bot('shared.csv'));
    // A project's file is linked for a reply whose run used that project, never guessed from the chat's other projects.
    expect(hyperBotResolveReplyFile(index, scout, ['roadmap.docx'])).toBeNull();
    expect(hyperBotResolveReplyFile(index, { ...scout, runProjects: [PROJECT_A] }, ['roadmap.docx'])).toEqual({ botId: 'scout', name: 'roadmap.docx', projectId: PROJECT_A, projectName: 'Ops' });
    // Letter case is forgiven only when one file matches; the listed name is what opens.
    expect(hyperBotResolveReplyFile(index, scout, ['notes.txt'])).toEqual(bot('Notes.txt'));
    expect(hyperBotResolveReplyFile(index, { ...scout, runProjects: [PROJECT_A] }, ['CASE.md'])).toBeNull();
    expect(hyperBotResolveReplyFile(index, { ...scout, runProjects: [PROJECT_A] }, ['case.md'])).toBeNull();
    // Another bot's folder and unlisted names stay plain.
    expect(hyperBotResolveReplyFile(index, scout, ['scribe-only.md'])).toBeNull();
    expect(hyperBotResolveReplyFile(index, scout, ['missing.md'])).toBeNull();
    expect(hyperBotResolveReplyFile(index, { botId: 'scribe', botInstance: OLD_SCOUT }, ['report.md'])).toBeNull();
    // A reply whose writing bot instance is unknown never takes files from the bot's folder; projects stay.
    expect(hyperBotResolveReplyFile(index, { botId: 'scout' }, ['report.md'])).toBeNull();
    expect(hyperBotResolveReplyFile({ folders: [{ botId: 'scout', names: ['report.md'] }] }, { botId: 'scout' }, ['report.md'])).toBeNull();
    expect(hyperBotResolveReplyFile(index, { botId: 'scout', runKnown: true, runProjects: [PROJECT_A] }, ['roadmap.docx'])).toEqual({ botId: 'scout', name: 'roadmap.docx', projectId: PROJECT_A, projectName: 'Ops' });
    // A project file opens through the bot that listed it, also for a reply of a bot deleted since.
    expect(hyperBotResolveReplyFile(index, { botId: 'gone', runKnown: true, runProjects: [PROJECT_B] }, ['launch.md'])).toEqual({ botId: 'scout', name: 'launch.md', projectId: PROJECT_B });
    // The name as written is tried before its shorter form.
    expect(hyperBotResolveReplyFile(index, scout, ['report.md#L1', 'report.md'])).toEqual(bot('report.md#L1'));
    expect(hyperBotResolveReplyFile(index, { ...scout, runProjects: [PROJECT_B] }, ['launch.md#L1', 'launch.md'])).toEqual({ botId: 'scout', name: 'launch.md', projectId: PROJECT_B });
  });

  it('never guesses: two projects of the run with the name, or a project of the run that is not known, give no link', () => {
    expect(hyperBotResolveReplyFile(index, scout, ['both.md'])).toBeNull();
    expect(hyperBotResolveReplyFile(index, { ...scout, runProjects: [PROJECT_A, PROJECT_B] }, ['both.md'])).toBeNull();
    expect(hyperBotResolveReplyFile(index, { ...scout, runProjects: [PROJECT_B] }, ['both.md'])).toEqual({ botId: 'scout', name: 'both.md', projectId: PROJECT_B });
    // A project the run used comes before the bot's folder.
    expect(hyperBotResolveReplyFile(index, { ...scout, runProjects: [PROJECT_A] }, ['shared.csv'])).toEqual({ botId: 'scout', name: 'shared.csv', projectId: PROJECT_A, projectName: 'Ops' });
    // A project the run used that is not listed (one too many for the list), or whose listing failed, may hold the name.
    const unlisted = '66666666-6666-4666-8666-666666666666';
    expect(hyperBotResolveReplyFile(index, { ...scout, runProjects: [unlisted, PROJECT_B] }, ['launch.md'])).toBeNull();
    expect(hyperBotResolveReplyFile(index, { ...scout, runProjects: [unlisted] }, ['report.md'])).toBeNull();
    const failed: HyperBotReplyFileIndex = { folders: [...index.folders.filter(folder => folder.projectId !== PROJECT_A), { botId: 'scout', projectId: PROJECT_A, names: [], failed: true }] };
    expect(hyperBotResolveReplyFile(failed, { ...scout, runProjects: [PROJECT_A, PROJECT_B] }, ['launch.md'])).toBeNull();
    expect(hyperBotResolveReplyFile(failed, { ...scout, own: [{ botId: 'scout', name: 'roadmap.docx', digest: DIGEST, projectId: PROJECT_A }] }, ['roadmap.docx'])).toBeNull();
    // A bot folder whose listing failed links nothing either.
    expect(hyperBotResolveReplyFile({ folders: [{ ...index.folders[0]!, failed: true }] }, scout, ['report.md'])).toBeNull();
  });

  it('opens a file the reply handed over only from its own folder and version, and nothing once it is gone', () => {
    const own = (projectId?: string) => [{ botId: 'scout', name: 'plan.md', digest: DIGEST, ...(projectId && { projectId }) }];
    expect(hyperBotResolveReplyFile(index, { ...scout, own: own() }, ['plan.md'])).toEqual({ ...bot('plan.md'), digest: DIGEST });
    expect(hyperBotResolveReplyFile(index, { ...scout, own: [{ botId: 'scout', name: 'shared.csv', digest: DIGEST, projectId: PROJECT_A }] }, ['shared.csv']))
      .toEqual({ botId: 'scout', name: 'shared.csv', digest: DIGEST, projectId: PROJECT_A, projectName: 'Ops' });
    // Its project no longer has plan.md (or was not listed): the bot folder's plan.md is another file.
    expect(hyperBotResolveReplyFile(index, { ...scout, own: own(PROJECT_A) }, ['plan.md'])).toBeNull();
    expect(hyperBotResolveReplyFile({ folders: index.folders.filter(folder => folder.projectId !== PROJECT_A) }, { ...scout, own: own(PROJECT_A) }, ['plan.md'])).toBeNull();
    // Two handed-over files of the name, in two projects: which one the text means is unknown, in either order.
    const both = [{ botId: 'scout', name: 'both.md', digest: DIGEST, projectId: PROJECT_A }, { botId: 'scout', name: 'both.md', digest: DIGEST, projectId: PROJECT_B }];
    expect(hyperBotResolveReplyFile(index, { ...scout, own: both }, ['both.md'])).toBeNull();
    expect(hyperBotResolveReplyFile(index, { ...scout, own: [...both].reverse() }, ['both.md'])).toBeNull();
  });

  it('takes nothing but the reply\'s own files while its run is not wholly known (old runs lose their steps)', () => {
    const { runKnown: _known, ...unknown } = scout;
    expect(hyperBotResolveReplyFile(index, unknown, ['report.md'])).toBeNull();
    expect(hyperBotResolveReplyFile(index, { ...unknown, runProjects: [PROJECT_B] }, ['launch.md'])).toBeNull();
    expect(hyperBotResolveReplyFile(index, { ...unknown, own: [{ botId: 'scout', name: 'plan.md', digest: DIGEST }] }, ['plan.md'])).toEqual({ ...bot('plan.md'), digest: DIGEST });
  });

  it('takes a reply\'s bot folder files only from the bot instance that wrote it', () => {
    const recreated: HyperBotReplyFileIndex = { folders: [{ botId: 'scout', botInstance: NEW_SCOUT, names: ['report.md'] }, { botId: 'scout', botInstance: OLD_SCOUT, names: [] }] };
    expect(hyperBotResolveReplyFile(recreated, { botId: 'scout', botInstance: OLD_SCOUT, runKnown: true }, ['report.md'])).toBeNull();
    expect(hyperBotResolveReplyFile(recreated, { botId: 'scout', botInstance: NEW_SCOUT, runKnown: true }, ['report.md'])).toEqual({ botId: 'scout', name: 'report.md', botInstance: NEW_SCOUT });
    expect(hyperBotResolveReplyFile(recreated, { botId: 'scout', botInstance: NEW_SCOUT, own: [{ botId: 'scout', name: 'report.md', digest: DIGEST, botInstance: OLD_SCOUT }] }, ['report.md'])).toBeNull();
  });

  it('takes the chat\'s projects from its file steps and files, newest first, and lists them with a configured bot', () => {
    const scopes = hyperBotReplyScopes({
      settings: HYPER_BOTS_DEFAULT_SETTINGS, roomId: 'ops',
      messages: [
        message(1, { author: { kind: 'bot', botId: 'gone' }, text: 'old' }),
        message(3, { author: { kind: 'bot', botId: 'scribe' }, text: 'written before replies named their writer' }),
        message(2, { author: { kind: 'bot', botId: 'scout' }, botInstance: NEW_SCOUT, createdAt: '2026-12-24T09:00:00.000Z',
          artifacts: [{ botId: 'scout', name: 'a.md', size: 1, digest: DIGEST, projectId: PROJECT_A, projectName: 'Ops' }] }),
      ],
      runs: [{ ...run, trace: [
        { kind: 'tool', id: 't', step: 1, tool: 'bot_read_file', args: { name: 'x.md', projectId: PROJECT_B }, status: 'done', startedAt: Date.parse('2026-12-24T11:00:00.000Z') },
        { kind: 'tool', id: 'u', step: 2, tool: 'bot_read_file', args: { name: 'y.md', projectId: '../elsewhere' }, status: 'done', startedAt: 1 },
        // A step that was denied or failed used nothing.
        { kind: 'tool', id: 'w', step: 4, tool: 'bot_create_file', args: { name: 'z.md', projectId: '77777777-7777-4777-8777-777777777777' }, status: 'denied', startedAt: Date.now() },
        // Not a file step: listing a project's members says nothing about its files.
        { kind: 'tool', id: 'v', step: 3, tool: 'hypertask_list_project_members', args: { projectId: '55555555-5555-4555-8555-555555555555' }, status: 'done', startedAt: Date.now() },
      ] }, { ...run, id: 'run-old', steps: 4 }, { ...run, id: 'run-long', trace: Array.from({ length: 120 }, (_, i) => ({ kind: 'thought' as const, id: 'k' + i, step: i, text: '', startedAt: 1 })) },
        { ...run, id: 'run-quiet', steps: 0 }],
      approvals: [{ id: 'a', runId: 'run-1', roomId: 'ops', botId: 'scout', toolCallId: 'c', tool: 'bot_create_file', access: 'write', args: { name: 'q.md', projectId: '88888888-8888-4888-8888-888888888888' },
        summary: '', destination: null, card: null, delivery: null, status: 'pending', decidedBy: null, result: null, error: null, createdAt: at, updatedAt: at }],
    });
    expect(scopes.bots).toEqual([{ botId: 'scout', botInstance: NEW_SCOUT }]);
    expect(scopes.lister).toBe('scout');
    expect(scopes.projectIds).toEqual([PROJECT_B, PROJECT_A]);
    expect(scopes.names.get(PROJECT_A)).toBe('Ops');
    expect(scopes.runs.get('run-1')).toEqual({ projects: [PROJECT_B], complete: true });
    // A run whose trace was dropped, or kept only in part, is not wholly known; one without steps is.
    expect(scopes.runs.get('run-old')?.complete).toBe(false);
    expect(scopes.runs.get('run-long')?.complete).toBe(false);
    expect(scopes.runs.get('run-quiet')).toEqual({ projects: [], complete: true });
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
  type Listing = (input: { botId: string; projectId?: string; botInstance?: string }) => Promise<{ ok: true; value: HyperBotFileInfo[] }>;
  function setup(text: string, { preview = true, folders, reply = {}, listing, extra = [] }: { preview?: boolean; folders?: Record<string, HyperBotFileInfo[]>; reply?: Partial<HyperBotsMessage>; listing?: (listed: Record<string, HyperBotFileInfo[]>) => Listing; extra?: HyperBotsMessage[] } = {}) {
    const listed: Record<string, HyperBotFileInfo[]> = folders ?? {
      scout: files('report.md', 'plan v2.docx', 'דוח.xlsx'),
      [PROJECT_B]: files('roadmap.docx'),
    };
    const listeners = new Set<(event: HyperBotsEvent) => void>();
    const listFiles = vi.fn(listing?.(listed) ?? (async ({ botId, projectId }) => ({ ok: true as const, value: listed[projectId ?? botId] ?? [] })));
    (window as { hypertask?: unknown }).hypertask = { hyperBots: { listFiles, onEvent: (listener: (event: HyperBotsEvent) => void) => { listeners.add(listener); return () => listeners.delete(listener); } } };
    const snapshot = (patch: Partial<HyperBotsMessage> = {}): HyperBotsSnapshot => ({
      settings: HYPER_BOTS_DEFAULT_SETTINGS, roomId: 'ops', approvals: [],
      runs: [{ ...run, trace: [{ kind: 'tool', id: 't', step: 1, tool: 'bot_list_files', args: { projectId: PROJECT_B }, status: 'done', startedAt: 1, finishedAt: 2 }] }],
      messages: [message(1, { text: 'What did you save?' }), message(2, { author: { kind: 'bot', botId: 'scout' }, runId: 'run-1', botInstance: NEW_SCOUT, text, ...reply, ...patch }), ...extra],
      connections: { model: { ready: true, detail: 'gpt-x' }, outlook: { ready: false, problem: 'x' }, jira: { ready: false, problem: 'x' } },
    });
    const open = vi.fn();
    const container = document.createElement('div');
    container.setAttribute('data-hyper-bot', '');
    document.body.append(container);
    const root = createRoot(container);
    const render = (value: HyperBotsSnapshot) => {
      const transcript = <HyperBotTranscript snapshot={value} name="Scout" members={[]} deciding={[]} onDecide={() => {}} />;
      act(() => root.render(preview ? <HyperBotPreviewContext.Provider value={open}>{transcript}</HyperBotPreviewContext.Provider> : transcript));
    };
    render(snapshot());
    mounted = { root, container };
    return { container, open, listFiles, listed, rerender: (patch?: Partial<HyperBotsMessage>) => render(snapshot(patch)),
      emit: (event: HyperBotsEvent) => { for (const listener of listeners) listener(event); } };
  }
  const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); });
  const links = (container: HTMLElement) => [...container.querySelectorAll<HTMLButtonElement>('.hb-reply-file-link')];
  const stepDone = { type: 'agent', event: { kind: 'tool.completed' } } as unknown as HyperBotsEvent;

  it('opens inline code and relative links that name a stored file in the preview panel, and leaves everything else as it was', async () => {
    const { container, open, listFiles } = setup([
      'Saved `report.md` and [the plan](plan%20v2.docx), with `./דוח.xlsx` and `roadmap.docx` from the project.',
      'A link label keeps its code: [`report.md`](report.md), and [this one](./report.md) too.',
    ].join('\n\n'));
    await settle();
    expect(listFiles).toHaveBeenCalledWith({ botId: 'scout', botInstance: NEW_SCOUT });
    expect(listFiles).toHaveBeenCalledWith({ botId: 'scout', projectId: PROJECT_B });
    expect(links(container).map(link => [link.dataset.fileName, link.textContent])).toEqual([
      ['report.md', 'report.md'], ['plan v2.docx', 'the plan'], ['דוח.xlsx', 'דוח.xlsx'], ['roadmap.docx', 'roadmap.docx'], ['report.md', 'report.md'], ['report.md', 'this one'],
    ]);
    // A link never holds another control.
    expect(container.querySelector('.hb-reply-file-link .hb-reply-file-link, .hb-reply-file-link button')).toBeNull();
    act(() => links(container)[1]!.click());
    expect(open).toHaveBeenLastCalledWith({ botId: 'scout', name: 'plan v2.docx', botInstance: NEW_SCOUT });
    act(() => links(container)[3]!.click());
    expect(open).toHaveBeenLastCalledWith({ botId: 'scout', name: 'roadmap.docx', projectId: PROJECT_B, projectName: 'Launch' });
  });

  it('draws text that names no listed file exactly as a reply without file links', async () => {
    const text = [
      'Not stored: `missing.md`, [notes](notes.md), `../report.md`, `C:\\temp\\report.md`, [site](https://example.com/report.md).',
      'A blocked link keeps its code label as code: [`report.md`](missing.md), and so does a web link: [`report.md`](https://example.com).',
      'אבג "12 [ABC](missing.md) 2020" ו-[דוח](missing.md) נשמר.',
      '- רשימה "12 [ABC](missing.md) 2020"\n- [read](./missing.md) and [gone](file:///temp/report.md)',
      'Looks blocked: <span title="Blocked URL: report.md">Plain [blocked]</span>.',
    ].join('\n\n');
    const plain = setup(text, { preview: false });
    await settle();
    const expected = plain.container.innerHTML;
    act(() => mounted!.root.unmount());
    plain.container.remove();
    const linked = setup(text, { folders: { scout: files('report.md', 'undefined') } });
    await settle();
    expect(linked.listFiles).toHaveBeenCalled();
    expect(links(linked.container)).toHaveLength(0);
    expect(linked.container.innerHTML).toBe(expected);
    expect([...linked.container.querySelectorAll('code[data-streamdown="inline-code"]')].map(code => code.textContent))
      .toEqual(['missing.md', '../report.md', 'C:\\temp\\report.md', 'report.md', 'report.md']);
  });

  it('keeps drawn file links when a snapshot brings new copies of the same reply and files', async () => {
    const attachments = [{ botId: 'scout', name: 'report.md', size: 10, digest: DIGEST, type: 'text' as const }];
    const { container, rerender } = setup('Saved `report.md`.', { reply: { attachments } });
    await settle();
    const [link] = links(container);
    expect(link?.dataset.fileName).toBe('report.md');
    link!.focus();
    rerender({ attachments: attachments.map(file => ({ ...file })) });
    await settle();
    expect(links(container)[0]).toBe(link);
    expect(document.activeElement).toBe(link);
  });

  it('keeps a focused file link in place when an unrelated file comes, and links what came', async () => {
    vi.useFakeTimers();
    try {
      const { container, listed, emit } = setup('Saved [the report](report.md); `later.md` follows.');
      await settle();
      const [link] = links(container);
      link!.focus();
      listed.scout = [...listed.scout!, ...files('unrelated.md', 'later.md')];
      act(() => emit(stepDone));
      await act(async () => { vi.advanceTimersByTime(300); });
      await settle();
      expect(links(container)[0]).toBe(link);
      expect(document.activeElement).toBe(link);
      expect(links(container).map(item => item.dataset.fileName)).toEqual(['report.md', 'later.md']);
    } finally { vi.useRealTimers(); }
  });

  it('links shortcut reference links and links in lists once the listing arrives', async () => {
    // (Streamdown reads each block on its own, so a definition counts within its block.)
    const { container } = setup('> [read]: report.md\n> [read]');
    await settle();
    expect(links(container).map(link => [link.dataset.fileName, link.textContent])).toEqual([['report.md', 'read']]);
  });

  it('shows a right-to-left file name labelling its link with the extension at its end', async () => {
    const { container } = setup('[דוח.xlsx](דוח.xlsx) and [the sheet](דוח.xlsx)');
    await settle();
    const [named, labelled] = links(container);
    expect(named?.querySelector(':scope > bdi[dir="ltr"] > bdi[dir="auto"]')?.textContent).toBe('דוח');
    expect(labelled?.querySelector(':scope > bdi[dir="auto"]')?.textContent).toBe('the sheet');
  });

  it('links a file the bot saves after the reply was drawn, once the bot reports a finished step', async () => {
    vi.useFakeTimers();
    try {
      const { container, listed, emit } = setup('Saving `later.md` now.');
      await settle();
      expect(links(container)).toHaveLength(0);
      listed.scout = files('report.md', 'later.md');
      act(() => emit(stepDone));
      await act(async () => { vi.advanceTimersByTime(300); });
      await settle();
      expect(links(container).map(link => link.dataset.fileName)).toEqual(['later.md']);
    } finally { vi.useRealTimers(); }
  });

  it('shows each finished listing while a bot keeps reporting steps, with one listing at a time', async () => {
    vi.useFakeTimers();
    try {
      const pending: (() => void)[] = [];
      let inFlight = 0, most = 0;
      const { container, listed, emit, listFiles } = setup('Saving `later.md` now.', {
        listing: names => async ({ botId, projectId }) => {
          inFlight += 1; most = Math.max(most, inFlight);
          await new Promise<void>(resolve => pending.push(resolve));
          inFlight -= 1;
          return { ok: true as const, value: names[projectId ?? botId] ?? [] };
        },
      });
      const finish = async () => { for (const resolve of pending.splice(0)) resolve(); await settle(); };
      const step = async () => { act(() => emit(stepDone)); await act(async () => { vi.advanceTimersByTime(300); }); await settle(); };
      await finish();
      listed.scout = files('later.md');
      await step();
      const first = pending.splice(0);
      expect(first).toHaveLength(2);
      // More steps while that listing runs: it is still shown when it ends, and one more listing follows, not one per step.
      for (let i = 0; i < 3; i += 1) await step();
      expect(pending).toHaveLength(0);
      for (const resolve of first) resolve();
      await settle();
      expect(links(container).map(link => link.dataset.fileName)).toEqual(['later.md']);
      expect(pending).toHaveLength(2);
      await finish();
      expect(pending).toHaveLength(0);
      // Bot folder and project folder per listing, never two listings at once.
      expect(most).toBe(2);
      expect(listFiles).toHaveBeenCalledTimes(2 * 3);
    } finally { vi.useRealTimers(); }
  });

  it('drops a link once the owner deletes its file in the Files view', async () => {
    vi.useFakeTimers();
    try {
      const { container, listed } = setup('Saved `report.md`.');
      await settle();
      expect(links(container)).toHaveLength(1);
      listed.scout = files();
      act(() => hyperBotFilesChanged());
      await act(async () => { vi.advanceTimersByTime(300); });
      await settle();
      expect(links(container)).toHaveLength(0);
    } finally { vi.useRealTimers(); }
  });

  it('links nothing from a folder whose listing failed, nor another project\'s file of the name', async () => {
    const { container } = setup('Read [the roadmap](roadmap.docx).', {
      folders: { scout: files('roadmap.docx'), [PROJECT_B]: files('roadmap.docx') },
      listing: names => async ({ botId, projectId }) => projectId ? { ok: false, kind: 'state', message: 'unavailable' } as never : { ok: true as const, value: names[botId] ?? [] },
    });
    await settle();
    expect(links(container)).toHaveLength(0);
    expect(container.textContent).toContain('the roadmap [blocked]');
  });

  it('lists a reply\'s bot folder for the bot instance that wrote it', async () => {
    const { container, listFiles } = setup('Saved `report.md`.', {
      reply: { botInstance: OLD_SCOUT },
      listing: names => async ({ botId, botInstance, projectId }) => ({ ok: true as const, value: botInstance === OLD_SCOUT ? [] : names[projectId ?? botId] ?? [] }),
    });
    await settle();
    expect(listFiles).toHaveBeenCalledWith({ botId: 'scout', botInstance: OLD_SCOUT });
    expect(links(container)).toHaveLength(0);
  });

  it('answers each reply with its own lookup, also where two replies hold the same link', async () => {
    const { container } = setup('Scout saved [the report](report.md).', {
      extra: [message(3, { author: { kind: 'bot', botId: 'scribe' }, runId: 'run-2', botInstance: OLD_SCOUT, text: 'Scribe has no [the report](report.md).' })],
    });
    await settle();
    const replies = [...container.querySelectorAll('[data-message-id]')].slice(1);
    expect(replies[0]!.querySelectorAll('.hb-reply-file-link')).toHaveLength(1);
    expect(replies[1]!.querySelectorAll('.hb-reply-file-link')).toHaveLength(0);
    expect(replies[1]!.textContent).toContain('the report [blocked]');
  });

  it('links a link whose target Markdown reads differently from the text once the listing arrives', async () => {
    const { container } = setup('[read](report\\(1\\).md), [this](report(1).md) and [that](report&#46;md)', { folders: { scout: files('report(1).md', 'report.md') } });
    await settle();
    expect(links(container).map(link => link.dataset.fileName)).toEqual(['report(1).md', 'report(1).md', 'report.md']);
  });

  it('lists nothing and links nothing outside a Hyper-Bot screen with a preview panel', async () => {
    const { container, listFiles } = setup('Saved `report.md`.', { preview: false });
    await settle();
    expect(listFiles).not.toHaveBeenCalled();
    expect(links(container)).toHaveLength(0);
    expect(container.querySelector('code[data-streamdown="inline-code"]')?.textContent).toBe('report.md');
  });
});
