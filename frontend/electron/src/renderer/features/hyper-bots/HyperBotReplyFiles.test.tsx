// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { HYPER_BOTS_DEFAULT_SETTINGS, type HyperBotsEvent, type HyperBotsMessage, type HyperBotsSnapshot } from '@shared/HyperBots';
import type { HyperBotAttachment, HyperBotFileInfo } from '@shared/HyperBotFiles';
import { HyperBotPreviewContext, hyperBotFilesChanged } from './HyperBotPreview';
import { HyperBotTranscript } from './HyperBotTranscript';
import {
  HYPER_BOT_REPLY_PROJECTS, hyperBotMessageFileRecords, hyperBotReplyFileReference, hyperBotReplyScopes, hyperBotResolveReplyFile,
  type HyperBotReplyFileIndex, type HyperBotReplyFileRecord,
} from './HyperBotReplyFiles';

vi.mock('./HyperBotProjectFiles', async original => ({
  ...await original<typeof import('./HyperBotProjectFiles')>(),
  hyperBotProjectName: async (projectId: string) => projectId === PROJECT_B ? 'Launch' : null,
}));

const PROJECT_A = '11111111-1111-4111-8111-111111111111';
const PROJECT_B = '22222222-2222-4222-8222-222222222222';
const OLD_SCOUT = '33333333-3333-4333-8333-333333333333';
const NEW_SCOUT = '44444444-4444-4444-8444-444444444444';
const DIGEST = 'a'.repeat(64);

const at = '2026-12-24T10:00:00.000Z';
function message(n: number, patch: Partial<HyperBotsMessage>): HyperBotsMessage {
  return { id: `00000000-0000-4000-8000-00000000000${n}`, roomId: 'ops', clientMessageId: `00000000-0000-4000-8000-00000000010${n}`, author: { kind: 'user' }, text: '', model: null, runId: null, hop: 0, createdAt: at, ...patch };
}

describe('reply file references', () => {
  it('takes a bare name, ./name or files/name with a line suffix, and never a folder, absolute path or scheme', () => {
    expect(hyperBotReplyFileReference('report.md', 'code')).toEqual(['report.md']);
    expect(hyperBotReplyFileReference(' ./report.md ', 'code')).toEqual(['report.md']);
    expect(hyperBotReplyFileReference('files/report.md:12', 'code')).toEqual(['report.md']);
    expect(hyperBotReplyFileReference('report.md#L3-L9', 'code')).toEqual(['report.md#L3-L9', 'report.md']);
    expect(hyperBotReplyFileReference('plan%20v2.docx#intro', 'link')).toEqual(['plan v2.docx']);
    expect(hyperBotReplyFileReference('./דוח.xlsx', 'link')).toEqual(['דוח.xlsx']);
    // A link's fragment is its line suffix; an encoded '#' is part of the name, never a suffix to drop.
    expect(hyperBotReplyFileReference('report.md%23L1', 'link')).toEqual(['report.md#L1']);
    expect(hyperBotReplyFileReference('report.md%23L1#L3', 'link')).toEqual(['report.md#L1']);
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
  const inBot = (name: string, botInstance = NEW_SCOUT, botId = 'scout'): HyperBotReplyFileRecord => ({ botId, name, botInstance, digest: DIGEST });
  const inProject = (name: string, projectId: string): HyperBotReplyFileRecord => ({ botId: 'scout', name, projectId, digest: DIGEST });
  const chat = [
    inBot('report.md'), inBot('Notes.txt'), inBot('report.md#L1'), inBot('scribe-only.md', OLD_SCOUT, 'scribe'),
    inProject('roadmap.docx', PROJECT_A), inProject('launch.md', PROJECT_B), inProject('gone.md', PROJECT_A),
  ];
  const scout = { botId: 'scout', botInstance: NEW_SCOUT, earlier: [chat] };
  const bot = (name: string) => ({ botId: 'scout', name, digest: DIGEST, botInstance: NEW_SCOUT });

  it('finds a file only where a message of the chat carried it, and only while its folder still lists it', () => {
    expect(hyperBotResolveReplyFile(index, scout, ['report.md'])).toEqual(bot('report.md'));
    expect(hyperBotResolveReplyFile(index, scout, ['roadmap.docx'])).toEqual({ botId: 'scout', name: 'roadmap.docx', digest: DIGEST, projectId: PROJECT_A, projectName: 'Ops' });
    // Listed, in the bot's folder and a project alike, but no message carried it: which one is meant is unknown.
    expect(hyperBotResolveReplyFile(index, scout, ['shared.csv'])).toBeNull();
    expect(hyperBotResolveReplyFile(index, scout, ['plan.md'])).toBeNull();
    // Carried, but no longer listed in its folder.
    expect(hyperBotResolveReplyFile(index, scout, ['gone.md'])).toBeNull();
    expect(hyperBotResolveReplyFile(index, scout, ['missing.md'])).toBeNull();
    // Letter case is forgiven in the name written; the carried name is what opens.
    expect(hyperBotResolveReplyFile(index, scout, ['notes.txt'])).toEqual(bot('Notes.txt'));
    // Another bot's folder is not the reply's, and that bot's own reply finds it.
    expect(hyperBotResolveReplyFile(index, scout, ['scribe-only.md'])).toBeNull();
    expect(hyperBotResolveReplyFile(index, { botId: 'scribe', botInstance: OLD_SCOUT, earlier: [chat] }, ['scribe-only.md'])).toEqual({ botId: 'scribe', name: 'scribe-only.md', digest: DIGEST, botInstance: OLD_SCOUT });
    expect(hyperBotResolveReplyFile(index, { botId: 'scribe', botInstance: OLD_SCOUT, earlier: [chat] }, ['report.md'])).toBeNull();
    // A reply whose writing bot instance is unknown never takes files from the bot's folder; projects stay.
    expect(hyperBotResolveReplyFile(index, { botId: 'scout', earlier: [chat] }, ['report.md'])).toBeNull();
    expect(hyperBotResolveReplyFile(index, { botId: 'scout', earlier: [chat] }, ['launch.md'])).toEqual({ botId: 'scout', name: 'launch.md', digest: DIGEST, projectId: PROJECT_B });
    // A project file opens through the bot that listed it, also for a reply of a bot deleted since.
    expect(hyperBotResolveReplyFile(index, { botId: 'gone', earlier: [chat] }, ['launch.md'])).toEqual({ botId: 'scout', name: 'launch.md', digest: DIGEST, projectId: PROJECT_B });
    // The name as written is tried before its shorter form.
    expect(hyperBotResolveReplyFile(index, scout, ['report.md#L1', 'report.md'])).toEqual(bot('report.md#L1'));
    expect(hyperBotResolveReplyFile(index, scout, ['launch.md#L1', 'launch.md'])).toEqual({ botId: 'scout', name: 'launch.md', digest: DIGEST, projectId: PROJECT_B });
    // Nothing carried at all: nothing links.
    expect(hyperBotResolveReplyFile(index, { botId: 'scout', botInstance: NEW_SCOUT }, ['report.md'])).toBeNull();
  });

  it('never guesses: files of the name in two folders, two names apart only in case, or a folder not known give no link', () => {
    const both = [inProject('both.md', PROJECT_A), inProject('both.md', PROJECT_B)];
    expect(hyperBotResolveReplyFile(index, { ...scout, earlier: [both] }, ['both.md'])).toBeNull();
    expect(hyperBotResolveReplyFile(index, { ...scout, earlier: [[...both].reverse()] }, ['both.md'])).toBeNull();
    expect(hyperBotResolveReplyFile(index, { ...scout, earlier: [[inProject('both.md', PROJECT_B)]] }, ['both.md'])).toEqual({ botId: 'scout', name: 'both.md', digest: DIGEST, projectId: PROJECT_B });
    // The bot's folder and a project: two folders as well.
    expect(hyperBotResolveReplyFile(index, { ...scout, earlier: [[inBot('shared.csv'), inProject('shared.csv', PROJECT_A)]] }, ['shared.csv'])).toBeNull();
    expect(hyperBotResolveReplyFile(index, { ...scout, earlier: [[inProject('Case.md', PROJECT_A), inProject('case.MD', PROJECT_A)]] }, ['case.md'])).toBeNull();
    expect(hyperBotResolveReplyFile(index, { ...scout, earlier: [[inProject('Case.md', PROJECT_A)]] }, ['CASE.md'])).toEqual({ botId: 'scout', name: 'Case.md', digest: DIGEST, projectId: PROJECT_A, projectName: 'Ops' });
    // A project not listed (one too many for the list), or a folder whose listing failed, may hold anything.
    const unlisted = '66666666-6666-4666-8666-666666666666';
    expect(hyperBotResolveReplyFile(index, { ...scout, earlier: [[inProject('launch.md', unlisted)]] }, ['launch.md'])).toBeNull();
    const failed: HyperBotReplyFileIndex = { folders: index.folders.map(folder => ({ ...folder, names: [], failed: true as const })) };
    expect(hyperBotResolveReplyFile(failed, scout, ['roadmap.docx'])).toBeNull();
    expect(hyperBotResolveReplyFile(failed, scout, ['report.md'])).toBeNull();
  });

  it('decides by the reply\'s own files first, with their version, and never opens another folder\'s copy once one is gone', () => {
    expect(hyperBotResolveReplyFile(index, { ...scout, own: [inBot('plan.md')] }, ['plan.md'])).toEqual(bot('plan.md'));
    // Its own project file, though the chat also carried a bot folder file of the name.
    expect(hyperBotResolveReplyFile(index, { ...scout, own: [inProject('shared.csv', PROJECT_A)], earlier: [[...chat, inBot('shared.csv')]] }, ['shared.csv']))
      .toEqual({ botId: 'scout', name: 'shared.csv', digest: DIGEST, projectId: PROJECT_A, projectName: 'Ops' });
    // Its project no longer has plan.md: the bot folder's plan.md is another file.
    expect(hyperBotResolveReplyFile(index, { ...scout, own: [inProject('plan.md', PROJECT_A)], earlier: [[...chat, inBot('plan.md')]] }, ['plan.md'])).toBeNull();
    // Two of its own files of the name, in two projects.
    expect(hyperBotResolveReplyFile(index, { ...scout, own: [inProject('both.md', PROJECT_A), inProject('both.md', PROJECT_B)] }, ['both.md'])).toBeNull();
  });

  it('takes a reply\'s bot folder files only from the bot instance that wrote it', () => {
    const recreated: HyperBotReplyFileIndex = { folders: [{ botId: 'scout', botInstance: NEW_SCOUT, names: ['report.md'] }, { botId: 'scout', botInstance: OLD_SCOUT, names: [] }] };
    expect(hyperBotResolveReplyFile(recreated, { botId: 'scout', botInstance: OLD_SCOUT, earlier: [[inBot('report.md', OLD_SCOUT)]] }, ['report.md'])).toBeNull();
    expect(hyperBotResolveReplyFile(recreated, { botId: 'scout', botInstance: OLD_SCOUT, earlier: [[inBot('report.md')]] }, ['report.md'])).toBeNull();
    expect(hyperBotResolveReplyFile(recreated, { botId: 'scout', botInstance: NEW_SCOUT, earlier: [[inBot('report.md')]] }, ['report.md'])).toEqual(bot('report.md'));
    expect(hyperBotResolveReplyFile(recreated, { botId: 'scout', botInstance: NEW_SCOUT, own: [inBot('report.md', OLD_SCOUT)] }, ['report.md'])).toBeNull();
  });

  it('lets the nearest earlier message decide, among files the reply\'s bot can reach, whatever came after', () => {
    // Nearest first: the project B copy was handed over last before the reply.
    expect(hyperBotResolveReplyFile(index, { ...scout, earlier: [[inProject('both.md', PROJECT_B)], [inProject('both.md', PROJECT_A)]] }, ['both.md']))
      .toEqual({ botId: 'scout', name: 'both.md', digest: DIGEST, projectId: PROJECT_B });
    // A file sent to two bots at once: only the reply's own bot's copy is its own.
    expect(hyperBotResolveReplyFile(index, { ...scout, earlier: [[inBot('report.md'), inBot('report.md', OLD_SCOUT, 'scribe')]] }, ['report.md'])).toEqual(bot('report.md'));
    // Another bot's file of the name, nearer, is passed over for one the reply's bot can reach.
    expect(hyperBotResolveReplyFile(index, { ...scout, earlier: [[inBot('roadmap.docx', OLD_SCOUT, 'scribe')], [inProject('roadmap.docx', PROJECT_A)]] }, ['roadmap.docx']))
      .toEqual({ botId: 'scout', name: 'roadmap.docx', digest: DIGEST, projectId: PROJECT_A, projectName: 'Ops' });
    // The reply's own files of the name decide, also when none is the reply's bot's: no earlier file stands in.
    expect(hyperBotResolveReplyFile(index, { ...scout, own: [inBot('report.md', OLD_SCOUT, 'scribe')], earlier: [chat] }, ['report.md'])).toBeNull();
  });

  it('opens a file as the version a message carried, so a file put in its place shows as changed', () => {
    const before = 'b'.repeat(64);
    expect(hyperBotResolveReplyFile(index, { ...scout, earlier: [[{ ...inBot('report.md'), digest: before }]] }, ['report.md'])).toEqual({ ...bot('report.md'), digest: before });
    // A record without a version opens the file as listed.
    expect(hyperBotResolveReplyFile(index, { ...scout, earlier: [[{ botId: 'scout', name: 'report.md', botInstance: NEW_SCOUT }]] }, ['report.md'])).toEqual({ botId: 'scout', name: 'report.md', botInstance: NEW_SCOUT });
  });

  const file = (name: string, patch: Partial<HyperBotAttachment> = {}): HyperBotAttachment => ({ botId: 'scout', name, size: 1, digest: DIGEST, type: 'text', ...patch });

  it('records a bot reply\'s own bot folder files as of the instance that wrote it, and others as they were carried', () => {
    expect(hyperBotMessageFileRecords(message(1, { author: { kind: 'bot', botId: 'scout' }, botInstance: NEW_SCOUT,
      artifacts: [file('a.md'), file('b.md', { projectId: PROJECT_A, projectName: 'Ops', botInstance: OLD_SCOUT }), file('c.md', { botId: 'scribe' })] }))).toEqual([
      { botId: 'scout', name: 'a.md', digest: DIGEST, botInstance: NEW_SCOUT },
      { botId: 'scout', name: 'b.md', digest: DIGEST, projectId: PROJECT_A },
      { botId: 'scribe', name: 'c.md', digest: DIGEST },
    ]);
    // A user's message keeps the instance each file came with, and has no writer.
    expect(hyperBotMessageFileRecords(message(2, { attachments: [file('a.md', { botInstance: OLD_SCOUT }), file('b.md')] }))).toEqual([
      { botId: 'scout', name: 'a.md', digest: DIGEST, botInstance: OLD_SCOUT }, { botId: 'scout', name: 'b.md', digest: DIGEST },
    ]);
  });

  it('lists the bot folders and projects the chat\'s files are in, newest first, with a configured bot', () => {
    const scopes = hyperBotReplyScopes({
      settings: HYPER_BOTS_DEFAULT_SETTINGS, roomId: 'ops',
      messages: [
        message(1, { author: { kind: 'bot', botId: 'gone' }, botInstance: OLD_SCOUT, artifacts: [file('x.md', { botId: 'gone' })] }),
        message(2, { author: { kind: 'bot', botId: 'scribe' }, text: 'written before replies named their writer', artifacts: [file('y.md', { botId: 'scribe' })] }),
        message(3, { author: { kind: 'bot', botId: 'scout' }, botInstance: NEW_SCOUT, artifacts: [file('a.md', { projectId: PROJECT_A, projectName: 'Ops' }), file('b.md')] }),
        message(4, { attachments: [file('c.md', { projectId: PROJECT_B })] }),
      ],
    });
    expect(scopes.bots).toEqual([{ botId: 'scout', botInstance: NEW_SCOUT }]);
    expect(scopes.lister).toBe('scout');
    expect(scopes.projectIds).toEqual([PROJECT_B, PROJECT_A]);
    expect(scopes.names.get(PROJECT_A)).toBe('Ops');
    expect(scopes.records.map(record => record.name)).toEqual(['x.md', 'y.md', 'a.md', 'b.md', 'c.md']);
    expect(scopes.messages.map(entry => entry.files.length)).toEqual([1, 1, 2, 1]);
  });

  it('lists every project one reply handed over, and no more than the chat\'s newest ones up to the limit', () => {
    const project = (n: number) => `99999999-9999-4999-8999-${String(n).padStart(12, '0')}`;
    const reply = (count: number) => hyperBotReplyScopes({ settings: HYPER_BOTS_DEFAULT_SETTINGS, roomId: 'ops', messages: [message(1, { author: { kind: 'bot', botId: 'scout' }, botInstance: NEW_SCOUT,
      artifacts: Array.from({ length: count }, (_, i) => file(`x${i}.md`, { projectId: project(i) })) })] });
    expect(reply(12).projectIds).toHaveLength(12);
    expect(reply(HYPER_BOT_REPLY_PROJECTS + 5).projectIds).toEqual(Array.from({ length: HYPER_BOT_REPLY_PROJECTS }, (_, i) => project(HYPER_BOT_REPLY_PROJECTS + 4 - i)));
  });
});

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
  const attached = (name: string, patch: Partial<HyperBotAttachment> = {}): HyperBotAttachment => ({ botId: 'scout', name, size: 10, digest: DIGEST, type: 'text', botInstance: NEW_SCOUT, ...patch });
  /** What the user attached earlier in the chat: files of Scout's folder and one of project B. */
  const shared = () => [...['report.md', 'plan v2.docx', 'דוח.xlsx', 'later.md'].map(name => attached(name)), attached('roadmap.docx', { botInstance: undefined, projectId: PROJECT_B })];
  type Listing = (input: { botId: string; projectId?: string; botInstance?: string }) => Promise<{ ok: true; value: HyperBotFileInfo[] }>;
  function setup(text: string, { preview = true, folders, reply = {}, listing, extra = [], attachments = shared() }: {
    preview?: boolean; folders?: Record<string, HyperBotFileInfo[]>; reply?: Partial<HyperBotsMessage>; listing?: (listed: Record<string, HyperBotFileInfo[]>) => Listing;
    extra?: HyperBotsMessage[]; attachments?: HyperBotAttachment[];
  } = {}) {
    const listed: Record<string, HyperBotFileInfo[]> = folders ?? {
      scout: files('report.md', 'plan v2.docx', 'דוח.xlsx'),
      [PROJECT_B]: files('roadmap.docx'),
    };
    const listeners = new Set<(event: HyperBotsEvent) => void>();
    const listFiles = vi.fn(listing?.(listed) ?? (async ({ botId, projectId }) => ({ ok: true as const, value: listed[projectId ?? botId] ?? [] })));
    (window as { hypertask?: unknown }).hypertask = { hyperBots: { listFiles, onEvent: (listener: (event: HyperBotsEvent) => void) => { listeners.add(listener); return () => listeners.delete(listener); } } };
    const snapshot = (patch: Partial<HyperBotsMessage> = {}): HyperBotsSnapshot => ({
      settings: HYPER_BOTS_DEFAULT_SETTINGS, roomId: 'ops', approvals: [], runs: [],
      messages: [message(1, { text: 'What did you save?', attachments }), message(2, { author: { kind: 'bot', botId: 'scout' }, botInstance: NEW_SCOUT, text, ...reply, ...patch }), ...extra],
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
  const reply = (container: HTMLElement) => container.querySelector(`[data-message-id="${message(2, {}).id}"]`)!;
  const stepDone = { type: 'agent', event: { kind: 'tool.completed' } } as unknown as HyperBotsEvent;
  const later = async (step: () => void) => { act(step); await act(async () => { vi.advanceTimersByTime(300); }); await settle(); };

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
    expect(open).toHaveBeenLastCalledWith({ botId: 'scout', name: 'plan v2.docx', digest: DIGEST, botInstance: NEW_SCOUT });
    act(() => links(container)[3]!.click());
    expect(open).toHaveBeenLastCalledWith({ botId: 'scout', name: 'roadmap.docx', digest: DIGEST, projectId: PROJECT_B, projectName: 'Launch' });
  });

  it('draws text that names no listed file exactly as a reply without file links', async () => {
    const text = [
      'Not stored: `missing.md`, [notes](notes.md), `../report.md`, `C:\\temp\\report.md`, [site](https://example.com/report.md).',
      'A blocked link keeps its code label as code: [`report.md`](missing.md), and so does a web link: [`report.md`](https://example.com).',
      'אבג "12 [ABC](missing.md) 2020" ו-[דוח](missing.md) נשמר.',
      '- רשימה "12 [ABC](missing.md) 2020"\n- [read](./missing.md) and [gone](file:///temp/report.md)',
      'Looks blocked: <span title="Blocked URL: report.md">Plain [blocked]</span>.',
      'Listed and carried, but more than a name: <code>report.md<strong>.bak</strong></code>.',
      '<pre><a href="missing.md">plain</a></pre>',
    ].join('\n\n');
    const attachments = [attached('report.md'), attached('undefined')];
    const plain = setup(text, { preview: false, attachments });
    await settle();
    const expected = reply(plain.container).innerHTML;
    act(() => mounted!.root.unmount());
    plain.container.remove();
    const linked = setup(text, { folders: { scout: files('report.md', 'undefined') }, attachments });
    await settle();
    expect(linked.listFiles).toHaveBeenCalled();
    expect(links(linked.container)).toHaveLength(0);
    expect(reply(linked.container).innerHTML).toBe(expected);
    expect([...reply(linked.container).querySelectorAll('code')].map(code => code.textContent))
      .toEqual(['missing.md', '../report.md', 'C:\\temp\\report.md', 'report.md', 'report.md', 'report.md.bak']);
  });

  it('shows a link\'s whole label, formatting and all, never cut to the file name', async () => {
    const { container } = setup('[report.md`.bak`](report.md), [read [blocked]](./report.md "Blocked URL: x") and [**report**.md](report.md)');
    await settle();
    expect(links(container).map(link => [link.dataset.fileName, link.textContent])).toEqual([
      ['report.md', 'report.md.bak'], ['report.md', 'read [blocked]'], ['report.md', 'report.md'],
    ]);
    expect(links(container)[0]!.querySelector('code')?.textContent).toBe('.bak');
    expect(links(container)[2]!.querySelector('bdi[dir="auto"] > [data-streamdown="strong"]')?.textContent).toBe('report');
  });

  it('keeps a reply\'s link to what was handed over before it, whatever a later message carries', async () => {
    const later = message(3, { text: 'Here is another one.', attachments: [attached('roadmap.docx')] });
    const { container, open } = setup('Read `roadmap.docx`.', { folders: { scout: files('roadmap.docx'), [PROJECT_B]: files('roadmap.docx') }, extra: [later] });
    await settle();
    act(() => links(container)[0]!.click());
    expect(open).toHaveBeenLastCalledWith({ botId: 'scout', name: 'roadmap.docx', digest: DIGEST, projectId: PROJECT_B, projectName: 'Launch' });
  });

  it('links nothing a later message carries, as when the earlier messages are not loaded', async () => {
    const later = message(3, { text: 'Here it is.', attachments: [attached('roadmap.docx')] });
    const { container } = setup('Read `roadmap.docx`.', { folders: { scout: files('roadmap.docx'), [PROJECT_B]: files('roadmap.docx') }, extra: [later], attachments: [] });
    await settle();
    expect(links(container)).toHaveLength(0);
  });

  it('keeps drawn file links when a snapshot brings new copies of the same reply and files', async () => {
    const artifacts = [attached('report.md', { botInstance: undefined })];
    const { container, rerender } = setup('Saved `report.md`.', { reply: { artifacts }, attachments: [] });
    await settle();
    const [link] = links(container);
    expect(link?.dataset.fileName).toBe('report.md');
    link!.focus();
    rerender({ artifacts: artifacts.map(file => ({ ...file })) });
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
      await later(() => emit(stepDone));
      expect(links(container)[0]).toBe(link);
      expect(document.activeElement).toBe(link);
      expect(links(container).map(item => item.dataset.fileName)).toEqual(['report.md', 'later.md']);
    } finally { vi.useRealTimers(); }
  });

  it('links shortcut reference links and links in lists once the listing arrives', async () => {
    // (Streamdown reads each block on its own, so a definition counts within its block.)
    const { container } = setup('> [read]: report.md\n> [read]\n\n- [the plan](plan%20v2.docx)\n- `דוח.xlsx`');
    await settle();
    expect(links(container).map(link => [link.dataset.fileName, link.textContent])).toEqual([['report.md', 'read'], ['plan v2.docx', 'the plan'], ['דוח.xlsx', 'דוח.xlsx']]);
    expect(links(container)[1]!.closest('li')).not.toBeNull();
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
      await later(() => emit(stepDone));
      expect(links(container).map(link => link.dataset.fileName)).toEqual(['later.md']);
    } finally { vi.useRealTimers(); }
  });

  it('links a listed name once a message carries its file, and lists the folder that file is in', async () => {
    const { container, rerender, listFiles, open } = setup('Saved `new.md` to project A.', { folders: { scout: files('report.md', 'new.md'), [PROJECT_A]: files('new.md') } });
    await settle();
    // Listed in Scout's folder, but no message carried it.
    expect(links(container)).toHaveLength(0);
    rerender({ artifacts: [attached('new.md', { botInstance: undefined, projectId: PROJECT_A })] });
    await settle();
    expect(listFiles).toHaveBeenCalledWith({ botId: 'scout', projectId: PROJECT_A });
    expect(links(container).map(link => link.dataset.fileName)).toEqual(['new.md']);
    act(() => links(container)[0]!.click());
    expect(open).toHaveBeenLastCalledWith({ botId: 'scout', name: 'new.md', digest: DIGEST, projectId: PROJECT_A });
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
      const step = () => later(() => emit(stepDone));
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
      await later(() => hyperBotFilesChanged());
      expect(links(container)).toHaveLength(0);
    } finally { vi.useRealTimers(); }
  });

  it('drops a project file\'s link once it is deleted, never opening the bot folder\'s file of the name', async () => {
    vi.useFakeTimers();
    try {
      const { container, listed } = setup('Read `roadmap.docx`.', { folders: { scout: files('roadmap.docx'), [PROJECT_B]: files('roadmap.docx') } });
      await settle();
      expect(links(container)).toHaveLength(1);
      listed[PROJECT_B] = files();
      await later(() => hyperBotFilesChanged());
      expect(links(container)).toHaveLength(0);
    } finally { vi.useRealTimers(); }
  });

  it('links nothing from a folder whose listing failed, nor the bot folder\'s file of the name', async () => {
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
      reply: { botInstance: OLD_SCOUT, artifacts: [attached('report.md', { botInstance: undefined })] },
      listing: names => async ({ botId, botInstance, projectId }) => ({ ok: true as const, value: botInstance === OLD_SCOUT ? [] : names[projectId ?? botId] ?? [] }),
    });
    await settle();
    expect(listFiles).toHaveBeenCalledWith({ botId: 'scout', botInstance: OLD_SCOUT });
    expect(links(container)).toHaveLength(0);
  });

  it('answers each reply with its own lookup, also where two replies hold the same link', async () => {
    const { container } = setup('Scout saved [the report](report.md).', {
      extra: [message(3, { author: { kind: 'bot', botId: 'scribe' }, botInstance: OLD_SCOUT, text: 'Scribe has no [the report](report.md).' })],
    });
    await settle();
    const replies = [...container.querySelectorAll('[data-message-id]')].slice(1);
    expect(replies[0]!.querySelectorAll('.hb-reply-file-link')).toHaveLength(1);
    expect(replies[1]!.querySelectorAll('.hb-reply-file-link')).toHaveLength(0);
    expect(replies[1]!.textContent).toContain('the report [blocked]');
  });

  it('links a link whose target Markdown reads differently from the text once the listing arrives', async () => {
    const { container } = setup('[read](report\\(1\\).md), [this](report(1).md) and [that](report&#46;md)', {
      folders: { scout: files('report(1).md', 'report.md') }, attachments: [attached('report(1).md'), attached('report.md')],
    });
    await settle();
    expect(links(container).map(link => link.dataset.fileName)).toEqual(['report(1).md', 'report(1).md', 'report.md']);
  });

  it('lists nothing and links nothing outside a Hyper-Bot screen with a preview panel', async () => {
    const { container, listFiles } = setup('Saved `report.md`.', { preview: false });
    await settle();
    expect(listFiles).not.toHaveBeenCalled();
    expect(links(container)).toHaveLength(0);
    expect(reply(container).querySelector('code[data-streamdown="inline-code"]')?.textContent).toBe('report.md');
  });
});
