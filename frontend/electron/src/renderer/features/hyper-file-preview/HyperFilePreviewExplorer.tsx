// The file list column of the preview panel. Layout, defaults and resizing follow t3code
// (apps/web/src/components/files/FileExplorerPane.tsx, FileBrowserPanel.tsx), Copyright (c) 2026 T3 Tools Inc., MIT License. See NOTICE.md.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ChevronRight, ChevronsDownUp, ChevronsUpDown, Folder, FolderOpen, RefreshCw, Search, X } from 'lucide-react';
import type { HyperBotFileTarget } from '@shared/HyperBotFiles';
import { useTr } from '@/i18n';
import { HyperFileTypeIcon } from '@/components/HyperFileTypeIcon';
import { HyperBotFileNameText } from '@/features/hyper-bots/HyperBotFileCard';
import { cn } from '@/lib/utils';
import { HyperFilePreviewAction } from './HyperFilePreviewChrome';
import {
  hyperFilePreviewAncestors, hyperFilePreviewFileKey, hyperFilePreviewFilter, hyperFilePreviewFolderKeys, hyperFilePreviewRows, hyperFilePreviewTree,
  type HyperFilePreviewEntry, type HyperFilePreviewFiles, type HyperFilePreviewTreeRow,
} from './HyperFilePreviewFiles';
import { HYPER_RESIZABLE_WIDTH_PROPERTY, useHyperResizableWidth } from './HyperFilePreviewResize';

export const HYPER_FILE_PREVIEW_EXPLORER_OPEN_KEY = 'hypertask.hyperFilePreview.explorerOpen';
export const HYPER_FILE_PREVIEW_EXPLORER_WIDTH_KEY = 'hypertask.hyperFilePreview.explorerWidth';
const DEFAULT_WIDTH = 256;
const MIN_WIDTH = 160;
const MAX_WIDTH = 560;
/** The file beside the list keeps at least this much. */
const FILE_CONTENT_MIN_WIDTH = 256;
/** Narrower than this, the list and a file do not fit side by side. */
export const HYPER_FILE_PREVIEW_EXPLORER_ROW_MIN = MIN_WIDTH + FILE_CONTENT_MIN_WIDTH;

/** Whether the file list shows beside a file; open unless the owner hid it, as in T3 Code. */
export function hyperFilePreviewExplorerOpen(): boolean {
  try { return globalThis.localStorage?.getItem(HYPER_FILE_PREVIEW_EXPLORER_OPEN_KEY) !== 'false'; } catch { return true; }
}
export function hyperFilePreviewSetExplorerOpen(open: boolean) {
  try { globalThis.localStorage?.setItem(HYPER_FILE_PREVIEW_EXPLORER_OPEN_KEY, String(open)); } catch { /* kept for this session */ }
}

export interface HyperFilePreviewExplorerProps {
  files: HyperFilePreviewFiles;
  /** The file on show, marked in the list and revealed in it. */
  selected: HyperBotFileTarget | null;
  /**
   * `column`: beside the file, resizable. `over`: over the file's body, where the panel is too narrow for both.
   * `fill`: the whole panel, while no file is open.
   */
  layout: 'column' | 'over' | 'fill';
  direction: 'ltr' | 'rtl';
  onOpen: (entry: HyperFilePreviewEntry) => void;
}

export function HyperFilePreviewExplorer({ files, selected, layout, direction, onOpen }: HyperFilePreviewExplorerProps) {
  const { tr } = useTr();
  const column = layout === 'column';
  const [maxWidth, setMaxWidth] = useState(MAX_WIDTH);
  // The handle sits on the list's inner edge: its left in English, its right in Hebrew.
  const { width, handlers } = useHyperResizableWidth({ storageKey: HYPER_FILE_PREVIEW_EXPLORER_WIDTH_KEY, defaultWidth: DEFAULT_WIDTH, minWidth: MIN_WIDTH, maxWidth, edge: direction === 'rtl' ? 'right' : 'left' });
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const rowsRef = useRef(new Map<string, HTMLElement>());
  const searchRef = useRef<HTMLInputElement>(null);

  const entries = files.entries;
  const searching = query.trim().length > 0;
  const matches = useMemo(() => entries ? hyperFilePreviewFilter(entries, query) : [], [entries, query]);
  const tree = useMemo(() => hyperFilePreviewTree(matches), [matches]);
  const folderKeys = useMemo(() => hyperFilePreviewFolderKeys(tree), [tree]);
  const rows = useMemo(() => hyperFilePreviewRows(tree, expanded, searching), [tree, expanded, searching]);
  const allExpanded = folderKeys.length > 0 && folderKeys.every(key => expanded.has(key));
  const selectedKey = selected ? hyperFilePreviewFileKey(selected) : null;
  const selectedEntry = useMemo(() => selectedKey ? entries?.find(entry => hyperFilePreviewFileKey(entry.target) === selectedKey) ?? null : null, [entries, selectedKey]);

  // A newly shown file is revealed once, as T3 Code follows the open file: its folders open and its row scrolls into
  // view. A refreshed list leaves folders the owner closed since then closed, and the scroll where it is.
  const revealed = useRef<string | null>(null);
  const [reveal, setReveal] = useState(0);
  useEffect(() => {
    if (!selectedKey) revealed.current = null;
    if (!selectedEntry || revealed.current === selectedKey) return;
    revealed.current = selectedKey;
    const ancestors = hyperFilePreviewAncestors(selectedEntry);
    setExpanded(current => ancestors.every(key => current.has(key)) ? current : new Set([...current, ...ancestors]));
    setReveal(value => value + 1);
  }, [selectedEntry, selectedKey]);
  useLayoutEffect(() => {
    if (reveal && selectedKey) rowsRef.current.get(selectedKey)?.scrollIntoView?.({ block: 'nearest' });
    // Only a reveal scrolls; selectedKey is read as it was then.
  }, [reveal]);

  // One row takes Tab: the focused one, else the file on show, else the first.
  const tabKey = rows.some(row => row.node.key === focusKey) ? focusKey : rows.some(row => row.node.key === selectedKey) ? selectedKey : rows[0]?.node.key ?? null;
  const focusRow = (key: string) => {
    setFocusKey(key);
    rowsRef.current.get(key)?.focus();
  };
  const toggle = (key: string, open?: boolean) => setExpanded(current => {
    const next = new Set(current);
    if (open ?? !next.has(key)) next.add(key);
    else next.delete(key);
    return next;
  });
  const isOpen = (row: HyperFilePreviewTreeRow) => row.node.kind === 'folder' && (searching || expanded.has(row.node.key));
  const activate = (row: HyperFilePreviewTreeRow) => {
    if (row.node.kind === 'file') onOpen(row.node.entry);
    else if (!searching) toggle(row.node.key);
  };

  // A tree's keys: up and down move, the arrow into the text opens a folder or enters it, the arrow back closes it or
  // goes to its folder (mirrored in Hebrew), Home and End go to the ends, and Enter or Space opens.
  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>, index: number) => {
    const row = rows[index]!;
    const inward = direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
    const outward = direction === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
    let target: string | null | undefined;
    if (event.key === 'ArrowDown') target = rows[index + 1]?.node.key;
    else if (event.key === 'ArrowUp') target = rows[index - 1]?.node.key;
    else if (event.key === 'Home') target = rows[0]?.node.key;
    else if (event.key === 'End') target = rows.at(-1)?.node.key;
    else if (event.key === inward) {
      if (row.node.kind === 'folder' && !isOpen(row)) toggle(row.node.key, true);
      else if (row.node.kind === 'folder') target = rows[index + 1]?.parentKey === row.node.key ? rows[index + 1]!.node.key : null;
    } else if (event.key === outward) {
      if (row.node.kind === 'folder' && isOpen(row) && !searching) toggle(row.node.key, false);
      else target = row.parentKey;
    } else if (event.key === 'Enter' || event.key === ' ') activate(row);
    else return;
    event.preventDefault();
    if (target) focusRow(target);
  };

  // The list keeps the file beside it at least its minimum width, and is never narrower than its own minimum.
  const measureRow = useCallback((host: HTMLElement | null) => {
    const row = host?.parentElement;
    if (!host || !row || !column) return;
    const measure = () => setMaxWidth(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, row.clientWidth - FILE_CONTENT_MIN_WIDTH)));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  }, [column]);

  const label = tr('hyperBots.preview.filesOf', { namedArgs: { name: files.label } });
  const empty = entries !== null && entries.length === 0;
  const noMatches = !empty && entries !== null && searching && matches.length === 0;

  return <aside
    ref={measureRow}
    aria-label={tr('hyperBots.preview.explorer')}
    className={cn('hfp-explorer', `is-${layout}`)}
    style={column ? { [HYPER_RESIZABLE_WIDTH_PROPERTY]: `${width}px` } as CSSProperties : undefined}
    onKeyDown={event => {
      // Ctrl+F searches the list, as in T3 Code.
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.code !== 'KeyF') return;
      event.preventDefault();
      searchRef.current?.focus();
    }}
  >
    {column && <div role="separator" aria-orientation="vertical" aria-label={tr('hyperBots.preview.resizeExplorer')}
      aria-valuenow={width} aria-valuemin={MIN_WIDTH} aria-valuemax={maxWidth} tabIndex={0} className="hfp-resize" {...handlers}>
      <span aria-hidden="true" className="hfp-resize__line" />
    </div>}
    <div className="hfp-explorer__header" data-surface-subheader>
      <HyperFilePreviewAction label={files.loading ? tr('hyperBots.preview.refreshingFiles') : tr('hyperBots.preview.refreshFiles')} disabled={files.loading} onPress={files.refresh}>
        <RefreshCw className={cn('size-3.5', files.loading && 'animate-spin')} />
      </HyperFilePreviewAction>
      <div className="hfp-explorer__search">
        <Search className="hfp-explorer__search-icon" aria-hidden="true" />
        <input ref={searchRef} type="text" name="hyper-file-preview-search" value={query} dir="auto" autoComplete="off" spellCheck={false}
          aria-label={tr('hyperBots.preview.searchFilesOf', { namedArgs: { name: files.label } })} placeholder={tr('hyperBots.preview.searchFiles')}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Escape' && query) { event.preventDefault(); event.stopPropagation(); setQuery(''); }
            else if (event.key === 'ArrowDown' && rows[0]) { event.preventDefault(); focusRow(rows[0].node.key); }
          }} />
        {query && <button type="button" className="hfp-explorer__clear" aria-label={tr('hyperBots.preview.clearSearch')} onClick={() => { setQuery(''); searchRef.current?.focus(); }}>
          <X className="size-3" aria-hidden="true" />
        </button>}
      </div>
      {folderKeys.length > 0 && !searching && <HyperFilePreviewAction label={allExpanded ? tr('hyperBots.preview.collapseFolders') : tr('hyperBots.preview.expandFolders')}
        onPress={() => setExpanded(allExpanded ? new Set() : new Set(folderKeys))}>
        {allExpanded ? <ChevronsDownUp className="size-3.5" /> : <ChevronsUpDown className="size-3.5" />}
      </HyperFilePreviewAction>}
    </div>
    {files.errorKey && <button type="button" className="hfp-explorer__error" onClick={files.refresh}>{tr('hyperBots.preview.filesErrorRetry', { namedArgs: { error: tr(files.errorKey) } })}</button>}
    {entries === null && files.loading && <div role="status" className="hfp-explorer__status">{tr('hyperBots.preview.loadingFiles')}</div>}
    {empty && !files.errorKey ? <div role="status" className="hfp-explorer__status">{tr('hyperBots.preview.noFiles')}</div>
      : noMatches ? <div role="status" className="hfp-explorer__status">{tr('hyperBots.preview.noMatchingFiles')}</div>
      : rows.length > 0 && <ul role="tree" aria-label={label} className="hfp-tree">
        {rows.map((row, index) => {
          const { node } = row;
          const open = isOpen(row);
          const current = node.kind === 'file' && node.key === selectedKey;
          const name = node.kind === 'file' ? node.entry.target.name : node.name;
          const path = node.kind === 'file' ? [...node.entry.folder, name].join(' / ') : undefined;
          return <li key={node.key} role="treeitem" aria-level={row.level} aria-posinset={row.position} aria-setsize={row.setSize}
            aria-expanded={node.kind === 'folder' ? open : undefined} aria-selected={node.kind === 'file' ? current : undefined}
            aria-current={current ? 'page' : undefined}
            tabIndex={node.key === tabKey ? 0 : -1}
            ref={element => { if (element) rowsRef.current.set(node.key, element); else rowsRef.current.delete(node.key); }}
            className={cn('hfp-tree__row', current && 'is-selected')}
            style={{ '--hfp-tree-level': row.level - 1 } as CSSProperties}
            title={path}
            onFocus={() => setFocusKey(node.key)}
            onClick={() => activate(row)}
            onKeyDown={event => onKeyDown(event, index)}>
            {node.kind === 'folder'
              ? <>
                <ChevronRight aria-hidden="true" className={cn('hfp-tree__chevron hyper-mirror-icon', open && 'is-open')} />
                {open ? <FolderOpen aria-hidden="true" className="hfp-tree__icon" /> : <Folder aria-hidden="true" className="hfp-tree__icon" />}
                <bdi dir="auto" className="hfp-tree__name">{node.name}</bdi>
              </>
              : <>
                <span aria-hidden="true" className="hfp-tree__chevron" />
                <span className="hfp-tree__icon"><HyperFileTypeIcon name={name} size={14} variant="inline" /></span>
                <span className="hfp-tree__name"><HyperBotFileNameText name={name} /></span>
              </>}
          </li>;
        })}
      </ul>}
  </aside>;
}
