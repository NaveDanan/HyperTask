import { expect, it } from 'vitest';
import { HYPER_FILE_PREVIEW_EMPTY, hyperFilePreviewActions as A, hyperFilePreviewTabId, type HyperFilePreviewPanelState } from './HyperFilePreviewStore';
import { hyperCsvDelimiter, hyperDecodePreviewText, hyperFilePreviewDelimiter, hyperFilePreviewKind, hyperParseDelimited } from './HyperFilePreviewKind';
import { HYPER_FILE_PREVIEW_MIN_WIDTH, hyperFilePreviewMaxWidth } from './HyperFilePreviewResize';

const target = (name: string, extra: object = {}) => ({ botId: 'scout', name, ...extra });
const opened = (...names: string[]) => names.reduce<HyperFilePreviewPanelState>((panel, name) => A.open(panel, target(name)), HYPER_FILE_PREVIEW_EMPTY);
const ids = (panel: HyperFilePreviewPanelState) => panel.tabs.map(tab => tab.target.name);
const active = (panel: HyperFilePreviewPanelState) => panel.tabs.find(tab => tab.id === panel.activeId)?.target.name;

it('opens a file in a new tab, or reuses its tab and reloads it, and shows the panel', () => {
  const panel = opened('a.md', 'b.csv');
  expect(ids(panel)).toEqual(['a.md', 'b.csv']);
  expect(panel).toMatchObject({ open: true });
  expect(active(panel)).toBe('b.csv');
  const again = A.open(A.setOpen(panel, false), target('a.md', { digest: 'f'.repeat(64) }), { size: 9 });
  expect(ids(again)).toEqual(['a.md', 'b.csv']);
  expect(again.open).toBe(true);
  expect(active(again)).toBe('a.md');
  expect(again.tabs[0]).toMatchObject({ revision: 1, size: 9, target: { digest: 'f'.repeat(64) } });
  // A project file of the same name is another file.
  expect(hyperFilePreviewTabId(target('a.md'))).not.toBe(hyperFilePreviewTabId(target('a.md', { projectId: '44444444-4444-4444-8444-444444444444' })));
});

it('closing activates the next tab at the same place, else the last; closing the last tab closes the panel', () => {
  let panel = A.activate(opened('a', 'b', 'c'), hyperFilePreviewTabId(target('b')));
  panel = A.close(panel, hyperFilePreviewTabId(target('b')));
  expect(ids(panel)).toEqual(['a', 'c']);
  expect(active(panel)).toBe('c');
  panel = A.close(panel, hyperFilePreviewTabId(target('c')));
  expect(active(panel)).toBe('a');
  // Closing a tab that is not active keeps the active one.
  expect(active(A.close(opened('a', 'b', 'c'), hyperFilePreviewTabId(target('a'))))).toBe('c');
  panel = A.close(panel, hyperFilePreviewTabId(target('a')));
  expect(panel).toMatchObject({ open: false, tabs: [], activeId: null });
});

it('closes others, the tabs after one, and all; moves a tab; opens with no tab to list the files', () => {
  const panel = opened('a', 'b', 'c', 'd');
  const b = hyperFilePreviewTabId(target('b'));
  expect(ids(A.closeOthers(panel, b))).toEqual(['b']);
  expect(active(A.closeOthers(panel, b))).toBe('b');
  const after = A.closeAfter(panel, b);
  expect(ids(after)).toEqual(['a', 'b']);
  expect(active(after)).toBe('b');
  expect(A.closeAll(panel).tabs).toEqual([]);
  expect(ids(A.move(panel, hyperFilePreviewTabId(target('d')), 0))).toEqual(['d', 'a', 'b', 'c']);
  expect(A.move(panel, b, 9)).toBe(panel);
  expect(A.setOpen(HYPER_FILE_PREVIEW_EMPTY, true)).toEqual({ ...HYPER_FILE_PREVIEW_EMPTY, open: true });
  expect(A.patchTab(panel, b, { rendered: false, wrap: true }).tabs[1]).toMatchObject({ rendered: false, wrap: true });
});

it('hiding the panel or closing its last tab restores it from maximised, so the next file opens beside the chat', () => {
  const maximized = A.setMaximized(opened('a', 'b'), true);
  expect(A.setOpen(maximized, false)).toMatchObject({ open: false, maximized: false });
  expect(A.setOpen(A.setOpen(maximized, false), true)).toMatchObject({ open: true, maximized: false });
  // Showing it again does not change a maximised panel that is open.
  expect(A.setOpen(maximized, true)).toBe(maximized);
  expect(A.closeAll(maximized)).toMatchObject({ open: false, maximized: false, tabs: [] });
});

it('opens a file from the file list in the tab that shows it, as the current file', () => {
  const project = '44444444-4444-4444-8444-444444444444';
  const digest = 'f'.repeat(64);
  // From a reply: one version of a project file, written by scribe.
  const panel = A.open(opened('a.md'), { botId: 'scribe', name: 'plan.md', projectId: project, digest });
  const [, card] = panel.tabs;
  // The list reads project files through a bot of the conversation (scribe may since have left it): the same tab now
  // shows the current file, read through that bot.
  const browsed = A.browse(A.activate(panel, panel.tabs[0]!.id), { botId: 'scout', name: 'plan.md', projectId: project }, { size: 4 });
  expect(ids(browsed)).toEqual(['a.md', 'plan.md']);
  expect(browsed.activeId).toBe(card!.id);
  expect(browsed.tabs[1]).toMatchObject({ target: { botId: 'scout', name: 'plan.md', projectId: project }, revision: 1, size: 4 });
  // Its card, from scribe's reply, opens in the same tab again.
  expect(ids(A.open(browsed, { botId: 'scribe', name: 'plan.md', projectId: project, digest }))).toEqual(['a.md', 'plan.md']);
  expect(browsed.tabs[1]!.target.digest).toBeUndefined();
  // A tab of the current file only activates, and the one on show stays as it is.
  const again = A.browse(A.setOpen(browsed, false), target('a.md'));
  expect(again).toMatchObject({ open: true, activeId: browsed.tabs[0]!.id });
  expect(again.tabs[0]!.revision).toBe(0);
  expect(A.browse(again, target('a.md'))).toBe(again);
  // A file with no tab opens in a new one.
  expect(ids(A.browse(again, target('b.txt')))).toEqual(['a.md', 'plan.md', 'b.txt']);
});

it('reopens the most recently closed tab with its view choices, once', () => {
  const b = hyperFilePreviewTabId(target('b.md'));
  let panel = A.patchTab(opened('a.md', 'b.md', 'c.md'), b, { rendered: false });
  expect(A.reopen(panel)).toBeNull();
  panel = A.close(A.close(panel, b), hyperFilePreviewTabId(target('c.md')));
  panel = A.reopen(panel)!;
  expect(ids(panel)).toEqual(['a.md', 'c.md']);
  expect(active(panel)).toBe('c.md');
  panel = A.reopen(panel)!;
  expect(ids(panel)).toEqual(['a.md', 'c.md', 'b.md']);
  expect(panel.tabs[2]).toMatchObject({ rendered: false });
  expect(A.reopen(panel)).toBeNull();
  // Closing every tab keeps them for reopening, and opens the panel again.
  panel = A.reopen(A.closeAll(panel))!;
  expect(panel.open).toBe(true);
  expect(ids(panel)).toHaveLength(1);
});

it('keeps at most 30 tabs, closing the first other tab', () => {
  const names = Array.from({ length: 31 }, (_, index) => `f${index}.txt`);
  const panel = opened(...names);
  expect(panel.tabs).toHaveLength(30);
  expect(ids(panel)[0]).toBe('f1.txt');
  expect(active(panel)).toBe('f30.txt');
  // The tab closed to make room can be reopened.
  expect(ids(A.reopen(panel)!)).toContain('f0.txt');
});

it('detects the preview kind from the file extension', () => {
  expect(hyperFilePreviewKind({ name: 'notes.MD' })).toBe('markdown');
  expect(hyperFilePreviewKind({ name: 'report.pdf' })).toBe('pdf');
  expect(hyperFilePreviewKind({ name: 'photo.JPG' })).toBe('image');
  expect(hyperFilePreviewKind({ name: 'logo.svg' })).toBe('image');
  expect(hyperFilePreviewKind({ name: 'data.csv' })).toBe('text');
  expect(hyperFilePreviewKind({ name: 'main.ts' })).toBe('text');
  expect(hyperFilePreviewKind({ name: 'README' })).toBe('text');
  expect(hyperFilePreviewKind({ name: 'deck.pptx' })).toBe('pptx');
  expect(hyperFilePreviewKind({ name: 'sheet.xlsx' })).toBe('xlsx');
  expect(hyperFilePreviewKind({ name: 'letter.docx' })).toBe('docx');
  expect(hyperFilePreviewKind({ name: 'archive.zip' })).toBe('unsupported');
  expect(hyperFilePreviewDelimiter({ name: 'a.TSV' })).toBe('\t');
  expect(hyperFilePreviewDelimiter({ name: 'a.txt' })).toBeNull();
});

it('parses quoted, multi-line and semicolon CSV, and reports what the limits cut', () => {
  expect(hyperParseDelimited('\ufeffname,note\r\n"Dana","said ""hi""\nthen left"\r\n', ',').rows).toEqual([['name', 'note'], ['Dana', 'said "hi"\nthen left']]);
  expect(hyperCsvDelimiter('a;b;c\n1;2;3\n')).toBe(';');
  expect(hyperParseDelimited('a;b\n1;2', ',').rows).toEqual([['a', 'b'], ['1', '2']]);
  expect(hyperParseDelimited('שם,עיר\nדנה,חיפה', ',').rows[1]).toEqual(['דנה', 'חיפה']);
  const cut = hyperParseDelimited('a,b,c\n1,2,3\n4,5,6\n', ',', { maxRows: 2, maxColumns: 2, maxCellLength: 10 });
  expect(cut).toEqual({ rows: [['a', 'b'], ['1', '2']], truncated: true });
});

it('cuts preview text at the byte limit without splitting a character', () => {
  const data = new TextEncoder().encode('שלום world');
  const { text, truncated } = hyperDecodePreviewText(data, 3);
  expect(truncated).toBe(true);
  expect(text).toBe('ש');
  expect(hyperDecodePreviewText(data, 100)).toEqual({ text: 'שלום world', truncated: false });
});

it('bounds the panel width by 70% of the window and the row less the chat minimum, never below the minimum', () => {
  expect(hyperFilePreviewMaxWidth(2000)).toBe(1400);
  expect(hyperFilePreviewMaxWidth(2000, 1200)).toBe(840);
  expect(hyperFilePreviewMaxWidth(900, 500)).toBe(HYPER_FILE_PREVIEW_MIN_WIDTH);
});
