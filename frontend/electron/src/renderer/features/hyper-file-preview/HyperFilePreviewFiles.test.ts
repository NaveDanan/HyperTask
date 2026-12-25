import { expect, it } from 'vitest';
import type { HyperBotFileTarget } from '@shared/HyperBotFiles';
import {
  hyperFilePreviewAncestors, hyperFilePreviewFileKey, hyperFilePreviewFilter, hyperFilePreviewFolderPathKey, hyperFilePreviewRows, hyperFilePreviewSiblings, hyperFilePreviewTree,
  type HyperFilePreviewEntry,
} from './HyperFilePreviewFiles';

const project = '44444444-4444-4444-8444-444444444444';
const entry = (folder: string[], target: HyperBotFileTarget): HyperFilePreviewEntry => ({ folder, target });
const entries = [
  entry([], { botId: 'scout', name: 'b.txt' }),
  entry([], { botId: 'scout', name: 'a10.txt' }),
  entry([], { botId: 'scout', name: 'a2.txt' }),
  entry(['Memory'], { botId: 'scout', name: 'people.md', folder: 'memory' }),
  entry(['Launch'], { botId: 'scout', name: 'plan.md', projectId: project }),
  entry(['Launch'], { botId: 'scout', name: 'budget.xlsx', projectId: project }),
];
const labels = (rows: ReturnType<typeof hyperFilePreviewRows>) => rows.map(row => '  '.repeat(row.level - 1) + (row.node.kind === 'file' ? row.node.entry.target.name : row.node.name + '/'));

it('lists folders first, then files, each in natural name order, and opens only expanded folders', () => {
  const tree = hyperFilePreviewTree(entries);
  expect(labels(hyperFilePreviewRows(tree, new Set()))).toEqual(['Launch/', 'Memory/', 'a2.txt', 'a10.txt', 'b.txt']);
  expect(labels(hyperFilePreviewRows(tree, new Set([hyperFilePreviewFolderPathKey(['Launch'])])))).toEqual(['Launch/', '  budget.xlsx', '  plan.md', 'Memory/', 'a2.txt', 'a10.txt', 'b.txt']);
  const rows = hyperFilePreviewRows(tree, new Set(), true);
  expect(rows.find(row => row.node.kind === 'file' && row.node.entry.target.name === 'plan.md')).toMatchObject({ level: 2, position: 2, setSize: 2, parentKey: hyperFilePreviewFolderPathKey(['Launch']) });
  expect(hyperFilePreviewAncestors({ folder: ['Ops', 'Memory'] })).toEqual([hyperFilePreviewFolderPathKey(['Ops']), hyperFilePreviewFolderPathKey(['Ops', 'Memory'])]);
});

it('searches names and folders, ignoring case', () => {
  expect(hyperFilePreviewFilter(entries, ' PLAN ').map(row => row.target.name)).toEqual(['plan.md']);
  expect(hyperFilePreviewFilter(entries, 'launch').map(row => row.target.name)).toEqual(['plan.md', 'budget.xlsx']);
  expect(hyperFilePreviewFilter(entries, '')).toHaveLength(entries.length);
});

it('lists the files beside a file in its own folder only, and nothing for a folder the list does not cover', () => {
  const files = { entries, covers: (target: HyperBotFileTarget) => !!target.projectId || target.botId === 'scout' };
  expect(hyperFilePreviewSiblings(files, { botId: 'scout', name: 'b.txt' })!.map(row => row.target.name)).toEqual(['a2.txt', 'a10.txt', 'b.txt']);
  // A project file opened by another bot's reply is the same file in the same folder.
  expect(hyperFilePreviewSiblings(files, { botId: 'scribe', name: 'plan.md', projectId: project, digest: 'f'.repeat(64) })!.map(row => row.target.name)).toEqual(['budget.xlsx', 'plan.md']);
  expect(hyperFilePreviewSiblings(files, { botId: 'scout', name: 'people.md', folder: 'memory' })!.map(row => row.target.name)).toEqual(['people.md']);
  expect(hyperFilePreviewSiblings(files, { botId: 'other', name: 'x.txt' })).toBeNull();
  expect(hyperFilePreviewSiblings({ ...files, entries: null }, { botId: 'scout', name: 'b.txt' })).toBeNull();
  expect(hyperFilePreviewFileKey({ botId: 'scribe', name: 'plan.md', projectId: project })).toBe(hyperFilePreviewFileKey({ botId: 'scout', name: 'plan.md', projectId: project }));
  expect(hyperFilePreviewFileKey({ botId: 'scribe', name: 'a.txt' })).not.toBe(hyperFilePreviewFileKey({ botId: 'scout', name: 'a.txt' }));
});
