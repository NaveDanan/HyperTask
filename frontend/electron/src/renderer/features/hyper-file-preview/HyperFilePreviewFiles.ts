// The file list beside the preview. Tree order and search follow t3code (apps/web/src/components/files/FileBrowserPanel.tsx,
// FileBreadcrumbs.tsx), Copyright (c) 2026 T3 Tools Inc., MIT License. See NOTICE.md.
import type { HyperBotFileTarget } from '@shared/HyperBotFiles';

/** A stored file in the panel's file list. */
export interface HyperFilePreviewEntry {
  /** Folders from the list's root, outermost first; empty at the root. */
  readonly folder: readonly string[];
  /** Addresses the current file, never a version of it (no digest). */
  readonly target: HyperBotFileTarget;
  readonly size?: number;
  readonly modifiedAt?: string;
}

/** The files a conversation can browse in its preview panel. */
export interface HyperFilePreviewFiles {
  /** The list's name: the bot's, or the group's. */
  readonly label: string;
  /** Null until the first listing arrives. */
  readonly entries: readonly HyperFilePreviewEntry[] | null;
  readonly loading: boolean;
  /** The i18n key of a listing that failed; the entries that did load still show. */
  readonly errorKey: string | null;
  /** Whether the list covers the folder of this file, so its siblings can be listed. */
  covers(target: HyperBotFileTarget): boolean;
  refresh(): void;
}

/** A folder of stored files: a project's (shared by the account's bots), or a bot's own, memory or soul folder. */
export const hyperFilePreviewFolderKey = (target: HyperBotFileTarget) =>
  target.projectId ? `project:${target.projectId}` : `bot:${target.botId}:${target.folder ?? ''}`;

/** One stored file, whichever bot or reply opened it. */
export const hyperFilePreviewFileKey = (target: HyperBotFileTarget) => hyperFilePreviewFolderKey(target) + ':' + target.name;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const byName = (a: string, b: string) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);

/** The other files in this file's folder and the file itself, by name; null when the list does not cover the folder. */
export function hyperFilePreviewSiblings(files: Pick<HyperFilePreviewFiles, 'entries' | 'covers'>, target: HyperBotFileTarget): HyperFilePreviewEntry[] | null {
  if (!files.entries || !files.covers(target)) return null;
  const folder = hyperFilePreviewFolderKey(target);
  return files.entries.filter(entry => hyperFilePreviewFolderKey(entry.target) === folder).sort((a, b) => byName(a.target.name, b.target.name));
}

export type HyperFilePreviewTreeNode =
  | { readonly kind: 'folder'; readonly key: string; readonly name: string; readonly children: HyperFilePreviewTreeNode[] }
  | { readonly kind: 'file'; readonly key: string; readonly entry: HyperFilePreviewEntry };

/** A folder's key in the tree: its path from the root. */
export const hyperFilePreviewFolderPathKey = (path: readonly string[]) => 'dir:' + JSON.stringify(path);

/** Files whose name or a folder above them contains the query, ignoring case; all files for an empty query. */
export function hyperFilePreviewFilter(entries: readonly HyperFilePreviewEntry[], query: string): HyperFilePreviewEntry[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [...entries];
  return entries.filter(entry => [entry.target.name, ...entry.folder].some(part => part.toLocaleLowerCase().includes(needle)));
}

/** Folders first, then files, each by name, as in T3 Code's explorer. */
export function hyperFilePreviewTree(entries: readonly HyperFilePreviewEntry[]): HyperFilePreviewTreeNode[] {
  type Draft = { folders: Map<string, Draft>; files: HyperFilePreviewEntry[] };
  const root: Draft = { folders: new Map(), files: [] };
  for (const entry of entries) {
    let at = root;
    for (const name of entry.folder) {
      let next = at.folders.get(name);
      if (!next) at.folders.set(name, next = { folders: new Map(), files: [] });
      at = next;
    }
    at.files.push(entry);
  }
  const build = (draft: Draft, path: readonly string[]): HyperFilePreviewTreeNode[] => [
    ...[...draft.folders].sort(([a], [b]) => byName(a, b)).map(([name, child]): HyperFilePreviewTreeNode => {
      const childPath = [...path, name];
      return { kind: 'folder', key: hyperFilePreviewFolderPathKey(childPath), name, children: build(child, childPath) };
    }),
    ...[...draft.files].sort((a, b) => byName(a.target.name, b.target.name))
      .map((entry): HyperFilePreviewTreeNode => ({ kind: 'file', key: hyperFilePreviewFileKey(entry.target), entry })),
  ];
  return build(root, []);
}

/** A row of the tree as shown: its node, depth from 1, place among its siblings, and its parent folder's key. */
export interface HyperFilePreviewTreeRow {
  readonly node: HyperFilePreviewTreeNode;
  readonly level: number;
  readonly position: number;
  readonly setSize: number;
  readonly parentKey: string | null;
}

/** The rows on show: the children of expanded folders only, unless every folder is open (a search). */
export function hyperFilePreviewRows(tree: readonly HyperFilePreviewTreeNode[], expanded: ReadonlySet<string>, allOpen = false): HyperFilePreviewTreeRow[] {
  const rows: HyperFilePreviewTreeRow[] = [];
  const walk = (nodes: readonly HyperFilePreviewTreeNode[], level: number, parentKey: string | null) => nodes.forEach((node, index) => {
    rows.push({ node, level, position: index + 1, setSize: nodes.length, parentKey });
    if (node.kind === 'folder' && (allOpen || expanded.has(node.key))) walk(node.children, level + 1, node.key);
  });
  walk(tree, 1, null);
  return rows;
}

/** The keys of the folders that hold this file, outermost first. */
export function hyperFilePreviewAncestors(entry: Pick<HyperFilePreviewEntry, 'folder'>): string[] {
  return entry.folder.map((_name, index) => hyperFilePreviewFolderPathKey(entry.folder.slice(0, index + 1)));
}

/** Every folder key of the tree. */
export function hyperFilePreviewFolderKeys(tree: readonly HyperFilePreviewTreeNode[]): string[] {
  return tree.flatMap(node => node.kind === 'folder' ? [node.key, ...hyperFilePreviewFolderKeys(node.children)] : []);
}
