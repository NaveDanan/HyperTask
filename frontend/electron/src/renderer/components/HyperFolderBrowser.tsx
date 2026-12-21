// HyperFolderBrowser: a file-explorer style folder view (large icons / tiles / list / details,
// sort, filter, folder navigation with a clickable breadcrumb). The chosen layout and sort are
// persisted per storage key through the app's KeyValueStorage, like other UI preferences.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowDownUp,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  Folder,
  FolderOpen,
  FolderUp,
  Grid2x2,
  LayoutGrid,
  List,
  LoaderCircle,
  RotateCw,
  Search,
  TableProperties,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { hyperMirrorIcon } from '@/components/HyperDirectionalIcon';
import { cn } from '@/lib/utils';
import { tr, useI18nStore, useTr } from '@/i18n';
import { KeyValueStorage } from '@/startup/kv';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { HyperFileTypeIcon, hyperFileTypeMeta } from './HyperFileTypeIcon';

export interface HyperFolderFileItem {
  name: string;
  size: number;
  modifiedAt?: string;
  /** Sub-folder path relative to the browser root, separated by "/" ("" or undefined = root). */
  folder?: string;
  /** A managed reference may be opened or downloaded, but never deleted via file actions. */
  readOnly?: boolean;
  projectId?: string;
  projectName?: string;
}

export interface HyperFolderEntry {
  name: string;
  /** Full path of the folder relative to the browser root, joined by "/". */
  path: string;
  /** Direct children: files and sub-folders immediately inside the folder. */
  itemCount: number;
  /** Total bytes of every file below the folder. */
  size: number;
  /** Latest modification time of any file below the folder. */
  modifiedAt?: string;
}

export type HyperFolderViewMode = 'grid' | 'tiles' | 'list' | 'details';
export type HyperFolderSortKey = 'name' | 'modified' | 'type' | 'size';
export type HyperFolderSortDirection = 'asc' | 'desc';

export interface HyperFolderPrefs {
  viewMode: HyperFolderViewMode;
  sortKey: HyperFolderSortKey;
  sortDirection: HyperFolderSortDirection;
}

export interface HyperFolderOpenResult {
  ok: boolean;
  kind?: 'text' | 'os';
  text?: string;
  error?: string;
}

export interface HyperFolderBrowserProps {
  folderTitle: string;
  folderPathLabel: string;
  files: readonly HyperFolderFileItem[];
  loading?: boolean;
  error?: string | null;
  storageKey: string;
  defaultViewMode?: HyperFolderViewMode;
  /** Sub-folder to open first ("a/b"); the root when omitted. */
  initialFolder?: string;
  /** A fixed label, or one for the open sub-folder (e.g. a project folder opens a different place). */
  openFolderLabel?: string | ((path: readonly string[]) => string | null);
  /** Opens the folder in the OS file manager; receives the sub-folder currently shown. */
  onOpenFolder?: (path: readonly string[]) => void | Promise<void>;
  onRefresh?: () => void | Promise<void>;
  onUpload?: () => void | Promise<void>;
  uploading?: boolean;
  onOpenFile: (file: HyperFolderFileItem) => Promise<HyperFolderOpenResult | void>;
  /** Resolves false when the user cancelled (e.g. the native save dialog), so no "Saved" is shown. */
  onSaveFile: (file: HyperFolderFileItem) => Promise<boolean | void>;
  onDeleteFile?: (file: HyperFolderFileItem) => Promise<void>;
  emptyTitle?: string;
  emptyDescription?: string;
  className?: string;
}

const VALID_VIEWS = new Set<HyperFolderViewMode>(['grid', 'tiles', 'list', 'details']);
const VALID_SORT_KEYS = new Set<HyperFolderSortKey>(['name', 'modified', 'type', 'size']);
const VALID_DIRECTIONS = new Set<HyperFolderSortDirection>(['asc', 'desc']);

// Labels come from the translations (hyperFolderBrowser.sort.* and hyperFolderBrowser.view.*).
const SORT_OPTIONS: ReadonlyArray<{ value: HyperFolderSortKey }> = [
  { value: 'name' },
  { value: 'modified' },
  { value: 'type' },
  { value: 'size' },
];

const VIEW_OPTIONS: ReadonlyArray<{ value: HyperFolderViewMode; icon: typeof LayoutGrid }> = [
  { value: 'grid', icon: LayoutGrid },
  { value: 'tiles', icon: Grid2x2 },
  { value: 'list', icon: hyperMirrorIcon(List) },
  { value: 'details', icon: TableProperties },
];

/** Splits a translated template around one `{placeholder}` so a component (e.g. an isolated name) can go in its place. */
function hyperFillTemplate(template: string, placeholder: string, value: ReactNode): ReactNode {
  const at = template.indexOf(`{${placeholder}}`);
  if (at < 0) return template;
  return <>{template.slice(0, at)}{value}{template.slice(at + placeholder.length + 2)}</>;
}

const DATE_FORMAT_OPTIONS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
};

let fileFormatters: {
  locale: string;
  rounded: Intl.NumberFormat;
  precise: Intl.NumberFormat;
  date?: Intl.DateTimeFormat;
} | undefined;

function getFileFormatters() {
  const locale = useI18nStore.getState().locale;
  if (fileFormatters?.locale !== locale) {
    fileFormatters = {
      locale,
      rounded: new Intl.NumberFormat(locale, { maximumFractionDigits: 0, useGrouping: false }),
      precise: new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false }),
    };
  }
  return fileFormatters;
}

export function hyperFormatFileSize(size: number): string {
  const validSize = Number.isFinite(size) ? Math.max(0, size) : 0;
  const { rounded, precise } = getFileFormatters();
  if (validSize < 1024) return tr('hyperWorkspace.files.bytes', { namedArgs: { size: rounded.format(validSize) } });
  if (validSize < 1024 * 1024) return tr('hyperWorkspace.files.kilobytes', { namedArgs: { size: rounded.format(validSize / 1024) } });
  return tr('hyperWorkspace.files.megabytes', { namedArgs: { size: precise.format(validSize / (1024 * 1024)) } });
}

export function hyperFormatFileDate(iso?: string): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '—';
  const formatters = getFileFormatters();
  if (!formatters.date) {
    formatters.date = new Intl.DateTimeFormat(formatters.locale, DATE_FORMAT_OPTIONS);
    // Share across rows, then pick up any system time zone change on the next render.
    queueMicrotask(() => { formatters.date = undefined; });
  }
  return formatters.date.format(parsed);
}

/** Isolates a right-to-left stem so the file extension stays at the end, as OS file managers display it. */
export function HyperFolderFileNameText({ name, className }: { name: string; className?: string }) {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) {
    return (
      <bdi dir="auto" title={name} className={className}>
        {name}
      </bdi>
    );
  }
  return (
    <bdi dir="ltr" title={name} className={className}>
      <bdi dir="auto">{name.slice(0, dot)}</bdi>
      {name.slice(dot)}
    </bdi>
  );
}

// ---------------------------------------------------------------------------------------------
// Preferences: KeyValueStorage (shared_preferences.json) once the app has loaded it; plain
// localStorage only where KeyValueStorage is unavailable (isolated renders and tests).

function keyValueStorageReady(): boolean {
  try {
    KeyValueStorage.get('');
    return true;
  } catch {
    return false;
  }
}

function getLocalStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

function readPref(key: string): string | null {
  if (keyValueStorageReady()) return KeyValueStorage.get(key);
  try {
    return getLocalStorage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writePref(key: string, value: string): void {
  if (keyValueStorageReady()) {
    void KeyValueStorage.set(key, value).catch(() => {});
    return;
  }
  try {
    getLocalStorage()?.setItem(key, value);
  } catch {
    // Ignore restricted/quota-exceeded storage.
  }
}

export function hyperLoadFolderPrefs(
  storageKey: string,
  defaultViewMode: HyperFolderViewMode = 'grid',
): HyperFolderPrefs {
  const fallback: HyperFolderPrefs = { viewMode: defaultViewMode, sortKey: 'name', sortDirection: 'asc' };
  try {
    const raw = readPref(storageKey);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<Record<keyof HyperFolderPrefs, unknown>> | null;
    if (!parsed || typeof parsed !== 'object') return fallback;
    return {
      viewMode: VALID_VIEWS.has(parsed.viewMode as HyperFolderViewMode)
        ? (parsed.viewMode as HyperFolderViewMode)
        : fallback.viewMode,
      sortKey: VALID_SORT_KEYS.has(parsed.sortKey as HyperFolderSortKey)
        ? (parsed.sortKey as HyperFolderSortKey)
        : fallback.sortKey,
      sortDirection: VALID_DIRECTIONS.has(parsed.sortDirection as HyperFolderSortDirection)
        ? (parsed.sortDirection as HyperFolderSortDirection)
        : fallback.sortDirection,
    };
  } catch {
    return fallback;
  }
}

export function hyperSaveFolderPrefs(storageKey: string, prefs: HyperFolderPrefs): void {
  writePref(storageKey, JSON.stringify(prefs));
}

// ---------------------------------------------------------------------------------------------
// Folder tree helpers

export function hyperFolderSegments(folder?: string): string[] {
  return (folder ?? '').split(/[\\/]+/).map(segment => segment.trim()).filter(Boolean);
}

/** Stable identity of a file inside the browser: its folder path plus its name. */
export function hyperFolderItemPath(file: Pick<HyperFolderFileItem, 'name' | 'folder'>): string {
  return [...hyperFolderSegments(file.folder), file.name].join('/');
}

function isUnder(segments: readonly string[], path: readonly string[]): boolean {
  return segments.length >= path.length && path.every((segment, index) => segments[index] === segment);
}

function laterDate(a?: string, b?: string): string | undefined {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(b) > Date.parse(a) ? b : a;
}

/** The folders and files directly inside `path`. */
export function hyperFolderListing<T extends HyperFolderFileItem>(
  files: readonly T[],
  path: readonly string[],
): { folders: HyperFolderEntry[]; files: T[] } {
  const folders = new Map<string, HyperFolderEntry & { subfolders: Set<string> }>();
  const direct: T[] = [];
  for (const file of files) {
    const segments = hyperFolderSegments(file.folder);
    if (!isUnder(segments, path)) continue;
    if (segments.length === path.length) {
      direct.push(file);
      continue;
    }
    const name = segments[path.length]!;
    const entry = folders.get(name) ?? {
      name,
      path: [...path, name].join('/'),
      itemCount: 0,
      size: 0,
      subfolders: new Set<string>(),
    };
    if (segments.length === path.length + 1) entry.itemCount += 1;
    else entry.subfolders.add(segments[path.length + 1]!);
    entry.size += Math.max(0, file.size);
    entry.modifiedAt = laterDate(entry.modifiedAt, file.modifiedAt);
    folders.set(name, entry);
  }
  return {
    folders: [...folders.values()].map(({ subfolders, ...entry }) => ({ ...entry, itemCount: entry.itemCount + subfolders.size })),
    files: direct,
  };
}

/** Every file at or below `path` (used for search, like a file manager's search in the current folder). */
export function hyperFolderDescendants<T extends HyperFolderFileItem>(files: readonly T[], path: readonly string[]): T[] {
  return files.filter(file => isUnder(hyperFolderSegments(file.folder), path));
}

export function hyperFilterFolderFiles<T extends HyperFolderFileItem>(files: readonly T[], query: string): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...files];
  return files.filter(file => {
    const meta = hyperFileTypeMeta(file.name);
    return (
      file.name.toLowerCase().includes(needle) ||
      meta.label.toLowerCase().includes(needle) ||
      meta.badge.toLowerCase().includes(needle) ||
      (file.projectName?.toLowerCase().includes(needle) ?? false)
    );
  });
}

const nameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const nameTieBreaker = new Intl.Collator('en', { sensitivity: 'variant' });
const typeCollator = new Intl.Collator(undefined, { sensitivity: 'base' });

const compareText = (a: string, b: string) => nameCollator.compare(a, b) || nameTieBreaker.compare(a, b);

const timeOf = (iso?: string) => {
  const parsed = iso ? Date.parse(iso) : Number.NaN;
  return Number.isNaN(parsed) ? -1 : parsed;
};

export function hyperSortFolderFiles<T extends HyperFolderFileItem>(
  files: readonly T[],
  sortKey: HyperFolderSortKey,
  sortDirection: HyperFolderSortDirection,
): T[] {
  const factor = sortDirection === 'asc' ? 1 : -1;
  return [...files].sort((a, b) => {
    let diff = 0;
    switch (sortKey) {
      case 'size':
        diff = a.size - b.size;
        break;
      case 'modified':
        diff = timeOf(a.modifiedAt) - timeOf(b.modifiedAt);
        break;
      case 'type': {
        const metaA = hyperFileTypeMeta(a.name);
        const metaB = hyperFileTypeMeta(b.name);
        diff =
          typeCollator.compare(metaA.label, metaB.label) ||
          typeCollator.compare(metaA.extension, metaB.extension);
        break;
      }
      case 'name':
      default:
        diff = compareText(a.name, b.name);
        break;
    }
    if (diff !== 0) return diff * factor;
    return compareText(a.name, b.name);
  });
}

/** Folders sort among themselves (they are always listed before files, as in OS file managers). */
export function hyperSortFolderEntries(
  folders: readonly HyperFolderEntry[],
  sortKey: HyperFolderSortKey,
  sortDirection: HyperFolderSortDirection,
): HyperFolderEntry[] {
  const factor = sortDirection === 'asc' ? 1 : -1;
  return [...folders].sort((a, b) => {
    const diff =
      sortKey === 'size' ? a.size - b.size
        : sortKey === 'modified' ? timeOf(a.modifiedAt) - timeOf(b.modifiedAt)
          : compareText(a.name, b.name);
    return (diff || compareText(a.name, b.name)) * factor;
  });
}

// ---------------------------------------------------------------------------------------------

export function HyperFolderPreviewPane({
  file,
  text,
  onClose,
}: {
  file: HyperFolderFileItem;
  text: string;
  onClose: () => void;
}) {
  const meta = hyperFileTypeMeta(file.name);
  const { tr } = useTr();
  return (
    <section
      aria-label={tr('hyperFolderBrowser.previewOf', { namedArgs: { name: file.name } })}
      data-slot="folder-preview"
      className="flex flex-col overflow-hidden rounded-lg border border-border bg-muted/25"
    >
      <div className="flex items-center gap-2 border-b border-border bg-muted/40 px-3 py-1.5 text-xs">
        <HyperFileTypeIcon name={file.name} size={15} />
        <HyperFolderFileNameText name={file.name} className="min-w-0 truncate font-medium text-foreground" />
        <span className="shrink-0 text-muted-foreground">
          {meta.label} · {hyperFormatFileSize(file.size)}
        </span>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          className="ms-auto"
          aria-label={tr('hyperFolderBrowser.closePreviewOf', { namedArgs: { name: file.name } })}
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      <pre
        tabIndex={0}
        dir="auto"
        className="max-h-60 overflow-auto p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground [unicode-bidi:plaintext]"
      >
        {text || tr('hyperFolderBrowser.emptyFile')}
      </pre>
    </section>
  );
}

export function HyperFolderDeleteConfirm({
  fileName,
  busy,
  onCancel,
  onConfirm,
}: {
  fileName: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { tr } = useTr();
  return (
    <div
      className="inline-flex items-center gap-1"
      data-slot="folder-delete-confirm"
      onClick={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}
    >
      <Button type="button" size="xs" variant="ghost" data-folder-action="keep" disabled={busy} onClick={onCancel}>
        {tr('hyperFolderBrowser.keep')}
      </Button>
      <Button
        type="button"
        size="xs"
        variant="destructive"
        disabled={busy}
        aria-label={tr('hyperFolderBrowser.confirmDelete', { namedArgs: { name: fileName } })}
        onClick={onConfirm}
      >
        {tr('hyperFolderBrowser.delete')}
      </Button>
    </div>
  );
}

function HyperFolderGlyph({ size }: { size: number }) {
  return (
    <Folder
      aria-hidden="true"
      data-file-kind="folder"
      size={size}
      strokeWidth={size > 24 ? 1.4 : 2}
      className="shrink-0 fill-amber-300/80 text-amber-500 dark:fill-amber-400/40 dark:text-amber-400"
    />
  );
}

/** The row (file or folder) with this browser id inside the surface. */
function hyperFolderFocusTarget(surface: HTMLElement, id: string): HTMLElement | undefined {
  return [...surface.querySelectorAll<HTMLElement>('[data-folder-id]')].find(row => row.dataset.folderId === id);
}


export function HyperFolderBrowser({
  folderTitle,
  folderPathLabel,
  files,
  loading = false,
  error = null,
  storageKey,
  defaultViewMode = 'grid',
  initialFolder,
  openFolderLabel,
  onOpenFolder,
  onRefresh,
  onUpload,
  uploading = false,
  onOpenFile,
  onSaveFile,
  onDeleteFile,
  emptyTitle,
  emptyDescription,
  className,
}: HyperFolderBrowserProps) {
  const { tr, plural } = useTr();
  const named = (key: string, args: Record<string, string>) => tr(`hyperFolderBrowser.${key}`, { namedArgs: args });
  const itemCountLabel = (count: number) => plural('hyperFolderBrowser.items', count);
  const [prefs, setPrefs] = useState<HyperFolderPrefs>(() => hyperLoadFolderPrefs(storageKey, defaultViewMode));
  const [currentPath, setCurrentPath] = useState<string[]>(() => hyperFolderSegments(initialFolder));
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [openingFolder, setOpeningFolder] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [actionError, setActionError] = useState('');
  const [savedFileName, setSavedFileName] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ id: string; file: HyperFolderFileItem; text: string } | null>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  // Focus to restore after the next render, when the focused element is replaced (a folder opened,
  // a delete confirmation shown or dismissed, a row deleted). Falls back to the folder surface.
  const pendingFocus = useRef<((surface: HTMLElement) => HTMLElement | null | undefined) | null>(null);
  // Bumped on every navigation and open, so a slow open result for another folder or file is ignored.
  const openRequest = useRef(0);

  useLayoutEffect(() => {
    const resolve = pendingFocus.current, surface = surfaceRef.current;
    if (!resolve || !surface) return;
    pendingFocus.current = null;
    (resolve(surface) ?? surface).focus();
  });

  useEffect(() => {
    setPrefs(hyperLoadFolderPrefs(storageKey, defaultViewMode));
  }, [storageKey, defaultViewMode]);

  const updatePrefs = useCallback(
    (updater: (current: HyperFolderPrefs) => HyperFolderPrefs) => {
      setPrefs(current => {
        const next = updater(current);
        hyperSaveFolderPrefs(storageKey, next);
        return next;
      });
    },
    [storageKey],
  );

  useEffect(() => {
    if (!savedFileName) return;
    const timer = setTimeout(() => setSavedFileName(null), 3500);
    return () => clearTimeout(timer);
  }, [savedFileName]);

  const fileIds = useMemo(() => new Set(files.map(hyperFolderItemPath)), [files]);

  useEffect(() => {
    if (preview && !fileIds.has(preview.id)) setPreview(null);
    if (confirmDeleteId && !fileIds.has(confirmDeleteId)) setConfirmDeleteId(null);
  }, [fileIds, preview, confirmDeleteId]);

  // When the open folder disappears (deleted or renamed outside the app), climb to the nearest folder that still exists.
  useEffect(() => {
    if (loading || currentPath.length === 0) return;
    let depth = currentPath.length;
    while (depth > 0 && !files.some(file => isUnder(hyperFolderSegments(file.folder), currentPath.slice(0, depth)))) depth -= 1;
    if (depth !== currentPath.length) {
      openRequest.current += 1;
      setCurrentPath(currentPath.slice(0, depth));
    }
  }, [files, currentPath, loading]);

  const isFiltered = query.trim().length > 0;
  const listing = useMemo(() => hyperFolderListing(files, currentPath), [files, currentPath]);
  const visibleFolders = useMemo(
    () => (isFiltered ? [] : hyperSortFolderEntries(listing.folders, prefs.sortKey, prefs.sortDirection)),
    [isFiltered, listing.folders, prefs.sortKey, prefs.sortDirection],
  );
  const visibleFiles = useMemo(() => {
    const pool = isFiltered ? hyperFilterFolderFiles(hyperFolderDescendants(files, currentPath), query) : listing.files;
    return hyperSortFolderFiles(pool, prefs.sortKey, prefs.sortDirection);
  }, [isFiltered, files, currentPath, query, listing.files, prefs.sortKey, prefs.sortDirection]);

  const levelItemCount = listing.folders.length + listing.files.length;
  const levelBytes = useMemo(
    () => listing.files.reduce((sum, file) => sum + Math.max(0, file.size), 0) + listing.folders.reduce((sum, folder) => sum + folder.size, 0),
    [listing],
  );
  const visibleBytes = useMemo(() => visibleFiles.reduce((sum, file) => sum + Math.max(0, file.size), 0), [visibleFiles]);
  const contextSegments = useMemo(() => folderPathLabel.split(/\s*\/\s*/).filter(Boolean), [folderPathLabel]);
  const rootLabel = contextSegments.at(-1) ?? folderTitle;
  const openLabel = typeof openFolderLabel === 'function' ? openFolderLabel(currentPath) : openFolderLabel;
  const parentSegments = contextSegments.slice(0, -1);
  const relativeFolder = (file: HyperFolderFileItem) => hyperFolderSegments(file.folder).slice(currentPath.length).join(' / ');

  const navigate = (path: string[]) => {
    openRequest.current += 1;
    // The focused row or crumb is replaced by the new listing: focus the folder we came out of, or the first item.
    if (sectionRef.current?.contains(document.activeElement)) {
      const cameFrom = currentPath.length > path.length && isUnder(currentPath, path) ? `folder:${currentPath.slice(0, path.length + 1).join('/')}` : null;
      pendingFocus.current = surface => (cameFrom && hyperFolderFocusTarget(surface, cameFrom)) || surface.querySelector<HTMLElement>('[data-folder-id]');
    }
    setCurrentPath(path);
    setQuery('');
    setSelectedId(null);
    setConfirmDeleteId(null);
    setPreview(null);
  };
  const goUp = () => {
    if (currentPath.length) navigate(currentPath.slice(0, -1));
  };
  const openFolderEntry = (folder: HyperFolderEntry) => navigate(hyperFolderSegments(folder.path));

  const toggleSortColumn = (key: HyperFolderSortKey) => {
    updatePrefs(current => ({
      ...current,
      sortKey: key,
      sortDirection: current.sortKey === key && current.sortDirection === 'asc' ? 'desc' : 'asc',
    }));
  };

  const runGuarded = async (run: () => void | Promise<void>, setBusy: (busy: boolean) => void, fallback: string) => {
    setBusy(true);
    setActionError('');
    try {
      await run();
    } catch (err) {
      setActionError(err instanceof Error && err.message ? err.message : fallback);
    } finally {
      setBusy(false);
    }
  };

  const handleOpenFolder = () => {
    if (onOpenFolder && !openingFolder) void runGuarded(() => onOpenFolder(currentPath), setOpeningFolder, tr('hyperFolderBrowser.errors.openFolder'));
  };
  const handleRefresh = () => {
    if (onRefresh && !refreshing) void runGuarded(onRefresh, setRefreshing, tr('hyperFolderBrowser.errors.refresh'));
  };

  const handleOpenFile = async (file: HyperFolderFileItem) => {
    if (busyId) return;
    const id = hyperFolderItemPath(file);
    if (preview?.id === id) {
      setPreview(null);
      return;
    }
    setSelectedId(id);
    setBusyId(id);
    setActionError('');
    setSavedFileName(null);
    const request = ++openRequest.current;
    try {
      const result = await onOpenFile(file);
      if (request !== openRequest.current) return;
      if (result && !result.ok) {
        setActionError(result.error || named('errors.openFile', { name: file.name }));
      } else if (result?.ok && result.kind === 'text') {
        setPreview({ id, file, text: result.text ?? '' });
      }
    } catch (err) {
      if (request === openRequest.current) setActionError(err instanceof Error && err.message ? err.message : named('errors.openFile', { name: file.name }));
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveFile = async (file: HyperFolderFileItem) => {
    if (busyId) return;
    setBusyId(hyperFolderItemPath(file));
    setActionError('');
    setSavedFileName(null);
    try {
      // false = the user cancelled the save dialog: neither "Saved" nor an error.
      if ((await onSaveFile(file)) !== false) setSavedFileName(file.name);
    } catch (err) {
      setActionError(err instanceof Error && err.message ? err.message : named('errors.saveFile', { name: file.name }));
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteFile = async (file: HyperFolderFileItem) => {
    if (!onDeleteFile || file.readOnly || busyId) return;
    const id = hyperFolderItemPath(file);
    setBusyId(id);
    setActionError('');
    setSavedFileName(null);
    const rows = surfaceRef.current ? [...surfaceRef.current.querySelectorAll<HTMLElement>('[data-folder-id]')] : [];
    const index = rows.findIndex(row => row.dataset.folderId === id);
    try {
      await onDeleteFile(file);
      // The row goes away: focus the item that takes its place (the row itself may still be listed until the parent refreshes).
      pendingFocus.current = surface => {
        const rest = [...surface.querySelectorAll<HTMLElement>('[data-folder-id]')].filter(row => row.dataset.folderId !== id);
        return rest[Math.min(Math.max(index, 0), rest.length - 1)];
      };
      setConfirmDeleteId(null);
      if (preview?.id === id) setPreview(null);
      if (selectedId === id) setSelectedId(null);
    } catch (err) {
      setActionError(err instanceof Error && err.message ? err.message : named('errors.deleteFile', { name: file.name }));
    } finally {
      setBusyId(null);
    }
  };

  const handleFileKeyDown = (event: KeyboardEvent, file: HyperFolderFileItem) => {
    if (event.key === 'Enter' && event.target === event.currentTarget) {
      event.preventDefault();
      void handleOpenFile(file);
    }
  };
  const handleFolderKeyDown = (event: KeyboardEvent, folder: HyperFolderEntry) => {
    if (event.key === 'Enter' && event.target === event.currentTarget) {
      event.preventDefault();
      openFolderEntry(folder);
    }
  };
  /** Backspace and Alt+Up go to the parent folder, as in OS file managers. */
  const handleSurfaceKeyDown = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (target.closest('input, textarea, [contenteditable="true"]')) return;
    if (event.key === 'Backspace' || (event.altKey && event.key === 'ArrowUp')) {
      if (!currentPath.length) return;
      event.preventDefault();
      goUp();
    }
  };

  const renderActions = (file: HyperFolderFileItem, compact: boolean) => {
    const id = hyperFolderItemPath(file);
    const busy = busyId === id;
    const isPreviewing = preview?.id === id;
    if (confirmDeleteId === id && onDeleteFile && !file.readOnly) {
      return (
        <HyperFolderDeleteConfirm
          fileName={file.name}
          busy={busy}
          onCancel={() => {
            pendingFocus.current = surface => hyperFolderFocusTarget(surface, id)?.querySelector<HTMLElement>('[data-folder-action="delete"]');
            setConfirmDeleteId(null);
          }}
          onConfirm={() => void handleDeleteFile(file)}
        />
      );
    }
    return (
      <div
        className="inline-flex shrink-0 items-center gap-0.5"
        onClick={event => event.stopPropagation()}
        onDoubleClick={event => event.stopPropagation()}
      >
        <Button
          type="button"
          size={compact ? 'icon-xs' : 'xs'}
          variant="ghost"
          disabled={Boolean(busyId)}
          title={named('downloadFile', { name: file.name })}
          aria-label={named('downloadFile', { name: file.name })}
          onClick={() => void handleSaveFile(file)}
        >
          <Download aria-hidden="true" />
          {!compact && <span>{tr('hyperFolderBrowser.download')}</span>}
        </Button>
        <Button
          type="button"
          size={compact ? 'icon-xs' : 'xs'}
          variant={isPreviewing ? 'secondary' : 'ghost'}
          disabled={Boolean(busyId)}
          title={named(isPreviewing ? 'closePreviewOf' : 'openFile', { name: file.name })}
          aria-label={named(isPreviewing ? 'closePreviewOf' : 'openFile', { name: file.name })}
          onClick={() => void handleOpenFile(file)}
        >
          {busy ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <ExternalLink aria-hidden="true" />}
          {!compact && <span>{tr(isPreviewing ? 'hyperFolderBrowser.close' : 'hyperFolderBrowser.open')}</span>}
        </Button>
        {onDeleteFile && !file.readOnly && (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            disabled={Boolean(busyId)}
            title={named('deleteFile', { name: file.name })}
            aria-label={named('deleteFile', { name: file.name })}
            className="text-muted-foreground hover:text-destructive"
            data-folder-action="delete"
            onClick={() => {
              pendingFocus.current = surface => hyperFolderFocusTarget(surface, id)?.querySelector<HTMLElement>('[data-folder-action="keep"]');
              setConfirmDeleteId(id);
            }}
          >
            <Trash2 aria-hidden="true" />
          </Button>
        )}
      </div>
    );
  };

  const renderFolderOpen = (folder: HyperFolderEntry, compact: boolean) => (
    <div className="inline-flex shrink-0 items-center" onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
      <Button
        type="button"
        size={compact ? 'icon-xs' : 'xs'}
        variant="ghost"
        title={named('openFolderNamed', { name: folder.name })}
        aria-label={named('openFolderNamed', { name: folder.name })}
        onClick={() => openFolderEntry(folder)}
      >
        <FolderOpen aria-hidden="true" />
        {!compact && <span>{tr('hyperFolderBrowser.open')}</span>}
      </Button>
    </div>
  );

  /** On icon views the per-file buttons appear on hover, keyboard focus or selection, like an OS file manager. */
  const revealClass = (id: string) =>
    cn(
      'transition-opacity motion-reduce:transition-none',
      confirmDeleteId === id || busyId === id || preview?.id === id
        ? 'opacity-100'
        : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 group-data-[selected=true]:opacity-100 [@media(hover:none)]:opacity-100',
    );

  const itemBaseClass = 'group outline-none cursor-default transition-colors focus-visible:ring-2 focus-visible:ring-ring';

  const countLabel = isFiltered
    ? `${plural('hyperFolderBrowser.results', visibleFiles.length)} · ${hyperFormatFileSize(visibleBytes)}`
    : `${itemCountLabel(levelItemCount)} · ${hyperFormatFileSize(levelBytes)}`;

  const sortHeaderIcon = (key: HyperFolderSortKey) => {
    if (prefs.sortKey !== key) return null;
    return prefs.sortDirection === 'asc'
      ? <ArrowUp className="size-3 shrink-0" aria-hidden="true" />
      : <ArrowDown className="size-3 shrink-0" aria-hidden="true" />;
  };

  const ariaSortFor = (key: HyperFolderSortKey): 'ascending' | 'descending' | 'none' =>
    prefs.sortKey !== key ? 'none' : prefs.sortDirection === 'asc' ? 'ascending' : 'descending';

  const currentFolderName = currentPath.at(-1) ?? rootLabel;
  const sortLabel = tr(`hyperFolderBrowser.sort.${prefs.sortKey}`);
  const currentView = VIEW_OPTIONS.find(option => option.value === prefs.viewMode) ?? VIEW_OPTIONS[0]!;
  const CurrentViewIcon = currentView.icon;

  const crumbButton = (label: string, path: string[], key: string): ReactNode => (
    <button
      key={key}
      type="button"
      onClick={() => navigate(path)}
      className="min-w-0 truncate rounded-sm px-1 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <bdi dir="auto">{label}</bdi>
    </button>
  );
  const crumbSeparator = (key: string) => (
    <ChevronRight key={key} className="size-3 shrink-0 text-muted-foreground hyper-mirror-icon" aria-hidden="true" />
  );

  const content = (() => {
    if (loading && files.length === 0) {
      return (
        <div role="status" className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          {tr('hyperFolderBrowser.loading')}
        </div>
      );
    }
    if (files.length === 0 || (!isFiltered && levelItemCount === 0)) {
      return (
        <div className="flex flex-col items-center justify-center gap-1.5 px-6 py-12 text-center">
          <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <FolderOpen className="size-5" aria-hidden="true" />
          </div>
          <p className="text-sm font-medium text-foreground">{emptyTitle ?? tr('hyperFolderBrowser.emptyTitle')}</p>
          <p className="max-w-sm text-xs text-muted-foreground">{emptyDescription ?? tr('hyperFolderBrowser.emptyDescription')}</p>
        </div>
      );
    }
    if (isFiltered && visibleFiles.length === 0) {
      return (
        <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
          <p className="text-sm font-medium text-foreground">
            {hyperFillTemplate(tr('hyperFolderBrowser.noMatch'), 'query', <bdi dir="auto">{query.trim()}</bdi>)}
          </p>
          <Button type="button" size="sm" variant="outline" onClick={() => setQuery('')}>
            {tr('hyperFolderBrowser.clearFilter')}
          </Button>
        </div>
      );
    }

    if (prefs.viewMode === 'grid') {
      return (
        <ul data-slot="folder-grid" className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-1.5 p-2.5">
          {visibleFolders.map(folder => {
            const id = `folder:${folder.path}`;
            const selected = selectedId === id;
            return (
              <li
                key={id}
                tabIndex={0}
                data-folder-item="folder"
                data-folder-id={id}
                data-selected={selected ? 'true' : undefined}
                aria-label={named('folderAria', { name: folder.name, items: itemCountLabel(folder.itemCount) })}
                onClick={() => setSelectedId(id)}
                onDoubleClick={() => openFolderEntry(folder)}
                onKeyDown={event => handleFolderKeyDown(event, folder)}
                className={cn(
                  itemBaseClass,
                  'flex min-w-0 flex-col items-center gap-1 rounded-md border p-2 text-center hover:bg-accent/50',
                  selected ? 'border-primary/40 bg-accent/70' : 'border-transparent',
                )}
              >
                <HyperFolderGlyph size={56} />
                <bdi dir="auto" title={folder.name} className="block w-full truncate text-xs font-medium text-foreground">
                  {folder.name}
                </bdi>
                <span className="truncate text-[11px] text-muted-foreground tabular-nums">{itemCountLabel(folder.itemCount)}</span>
              </li>
            );
          })}
          {visibleFiles.map(file => {
            const id = hyperFolderItemPath(file);
            const meta = hyperFileTypeMeta(file.name);
            const selected = selectedId === id;
            const location = relativeFolder(file);
            return (
              <li
                key={id}
                tabIndex={0}
                data-folder-item="file"
                data-folder-id={id}
                data-selected={selected ? 'true' : undefined}
                onClick={() => setSelectedId(id)}
                onDoubleClick={() => void handleOpenFile(file)}
                onKeyDown={event => handleFileKeyDown(event, file)}
                className={cn(
                  itemBaseClass,
                  'flex min-w-0 flex-col items-center gap-1 rounded-md border p-2 pb-1 text-center hover:bg-accent/50',
                  selected ? 'border-primary/40 bg-accent/70' : 'border-transparent',
                )}
              >
                <HyperFileTypeIcon name={file.name} variant="badge" size={56} />
                <HyperFolderFileNameText name={file.name} className="block w-full truncate text-xs font-medium text-foreground" />
                <span className="w-full truncate text-[11px] text-muted-foreground tabular-nums">
                  {hyperFormatFileSize(file.size)} · {meta.badge}
                </span>
                {(location || file.projectName) && (
                  <bdi dir="auto" className="w-full truncate text-[10px] text-muted-foreground" title={location || file.projectName}>
                    {location || file.projectName}
                  </bdi>
                )}
                <div className={cn('flex w-full justify-center', revealClass(id))}>{renderActions(file, true)}</div>
              </li>
            );
          })}
        </ul>
      );
    }

    if (prefs.viewMode === 'tiles') {
      return (
        <ul data-slot="folder-tiles" className="grid grid-cols-1 gap-1.5 p-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {visibleFolders.map(folder => {
            const id = `folder:${folder.path}`;
            const selected = selectedId === id;
            return (
              <li
                key={id}
                tabIndex={0}
                data-folder-item="folder"
                data-folder-id={id}
                data-selected={selected ? 'true' : undefined}
                onClick={() => setSelectedId(id)}
                onDoubleClick={() => openFolderEntry(folder)}
                onKeyDown={event => handleFolderKeyDown(event, folder)}
                className={cn(
                  itemBaseClass,
                  'flex min-w-0 items-center gap-2.5 rounded-md border p-2 hover:bg-accent/50',
                  selected ? 'border-primary/40 bg-accent/70' : 'border-transparent',
                )}
              >
                <HyperFolderGlyph size={38} />
                <div className="flex min-w-0 flex-1 flex-col">
                  <bdi dir="auto" title={folder.name} className="block truncate text-xs font-medium text-foreground">{folder.name}</bdi>
                  <span className="truncate text-[11px] text-muted-foreground">{named('fileFolderItems', { items: itemCountLabel(folder.itemCount) })}</span>
                </div>
              </li>
            );
          })}
          {visibleFiles.map(file => {
            const id = hyperFolderItemPath(file);
            const meta = hyperFileTypeMeta(file.name);
            const selected = selectedId === id;
            const location = relativeFolder(file);
            return (
              <li
                key={id}
                tabIndex={0}
                data-folder-item="file"
                data-folder-id={id}
                data-selected={selected ? 'true' : undefined}
                onClick={() => setSelectedId(id)}
                onDoubleClick={() => void handleOpenFile(file)}
                onKeyDown={event => handleFileKeyDown(event, file)}
                className={cn(
                  itemBaseClass,
                  'flex min-w-0 items-center gap-2.5 rounded-md border p-2 hover:bg-accent/50',
                  selected ? 'border-primary/40 bg-accent/70' : 'border-transparent',
                )}
              >
                <HyperFileTypeIcon name={file.name} variant="badge" size={38} />
                <div className="flex min-w-0 flex-1 flex-col">
                  <HyperFolderFileNameText name={file.name} className="block truncate text-xs font-medium text-foreground" />
                  <span className="truncate text-[11px] text-muted-foreground tabular-nums">
                    {meta.label} · {hyperFormatFileSize(file.size)}
                  </span>
                  {(location || file.modifiedAt) && (
                    <span className="truncate text-[10px] text-muted-foreground">
                      {location ? <bdi dir="auto">{location}</bdi> : hyperFormatFileDate(file.modifiedAt)}
                    </span>
                  )}
                </div>
                <div className={revealClass(id)}>{renderActions(file, true)}</div>
              </li>
            );
          })}
        </ul>
      );
    }

    if (prefs.viewMode === 'list') {
      return (
        <ul data-slot="folder-list" className="divide-y divide-border/60">
          {visibleFolders.map(folder => {
            const id = `folder:${folder.path}`;
            const selected = selectedId === id;
            return (
              <li
                key={id}
                tabIndex={0}
                data-folder-item="folder"
                data-folder-id={id}
                data-selected={selected ? 'true' : undefined}
                onClick={() => setSelectedId(id)}
                onDoubleClick={() => openFolderEntry(folder)}
                onKeyDown={event => handleFolderKeyDown(event, folder)}
                className={cn(
                  itemBaseClass,
                  'flex min-w-0 items-center gap-2.5 px-3 py-1.5 hover:bg-accent/50 focus-visible:ring-inset',
                  selected && 'bg-accent/60',
                )}
              >
                <HyperFolderGlyph size={16} />
                <bdi dir="auto" title={folder.name} className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{folder.name}</bdi>
                <span className="shrink-0 text-[11px] text-muted-foreground">{itemCountLabel(folder.itemCount)}</span>
                {renderFolderOpen(folder, false)}
              </li>
            );
          })}
          {visibleFiles.map(file => {
            const id = hyperFolderItemPath(file);
            const meta = hyperFileTypeMeta(file.name);
            const selected = selectedId === id;
            const location = relativeFolder(file);
            return (
              <li
                key={id}
                tabIndex={0}
                data-folder-item="file"
                data-folder-id={id}
                data-selected={selected ? 'true' : undefined}
                onClick={() => setSelectedId(id)}
                onDoubleClick={() => void handleOpenFile(file)}
                onKeyDown={event => handleFileKeyDown(event, file)}
                className={cn(
                  itemBaseClass,
                  'flex min-w-0 items-center gap-2.5 px-3 py-1.5 hover:bg-accent/50 focus-visible:ring-inset',
                  selected && 'bg-accent/60',
                )}
              >
                <HyperFileTypeIcon name={file.name} variant="inline" size={16} />
                <div className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-2">
                  <HyperFolderFileNameText name={file.name} className="min-w-0 truncate text-xs font-medium text-foreground" />
                  <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                    {meta.label} · {hyperFormatFileSize(file.size)}
                    {file.modifiedAt ? ` · ${hyperFormatFileDate(file.modifiedAt)}` : ''}
                    {location ? <> · <bdi dir="auto">{location}</bdi></> : null}
                  </span>
                </div>
                {renderActions(file, false)}
              </li>
            );
          })}
        </ul>
      );
    }

    const sortableHead = (key: HyperFolderSortKey, label: string, headClass: string, buttonClass = '') => (
      <TableHead aria-sort={ariaSortFor(key)} className={headClass}>
        <button
          type="button"
          className={cn('inline-flex items-center gap-1 font-medium text-muted-foreground hover:text-foreground', buttonClass)}
          onClick={() => toggleSortColumn(key)}
        >
          {label}
          {sortHeaderIcon(key)}
        </button>
      </TableHead>
    );

    return (
      <div data-slot="folder-details">
        <Table className="text-xs">
          <TableHeader>
            <TableRow className="bg-muted/35 hover:bg-muted/35">
              {sortableHead('name', tr('hyperFolderBrowser.sort.name'), 'h-8 px-3')}
              {sortableHead('modified', tr('hyperFolderBrowser.sort.modified'), 'h-8 px-2')}
              {sortableHead('type', tr('hyperFolderBrowser.sort.type'), 'h-8 px-2')}
              {sortableHead('size', tr('hyperFolderBrowser.sort.size'), 'h-8 px-2 text-end', 'ms-auto')}
              <TableHead className="h-8 px-3 text-end text-muted-foreground">{tr('hyperFolderBrowser.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visibleFolders.map(folder => {
              const id = `folder:${folder.path}`;
              const selected = selectedId === id;
              return (
                <TableRow
                  key={id}
                  tabIndex={0}
                  data-folder-item="folder"
                  data-folder-id={id}
                  data-state={selected ? 'selected' : undefined}
                  onClick={() => setSelectedId(id)}
                  onDoubleClick={() => openFolderEntry(folder)}
                  onKeyDown={event => handleFolderKeyDown(event, folder)}
                  className="cursor-default focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
                >
                  <TableCell className="max-w-[240px] px-3 py-1.5">
                    <span className="flex min-w-0 items-center gap-2">
                      <HyperFolderGlyph size={16} />
                      <bdi dir="auto" title={folder.name} className="min-w-0 truncate font-medium text-foreground">{folder.name}</bdi>
                    </span>
                  </TableCell>
                  <TableCell className="px-2 py-1.5 text-muted-foreground tabular-nums">{hyperFormatFileDate(folder.modifiedAt)}</TableCell>
                  <TableCell className="px-2 py-1.5 text-muted-foreground">{tr('hyperFolderBrowser.fileFolder')}</TableCell>
                  <TableCell className="px-2 py-1.5 text-end text-muted-foreground tabular-nums">{itemCountLabel(folder.itemCount)}</TableCell>
                  <TableCell className="px-3 py-1.5 text-end">{renderFolderOpen(folder, true)}</TableCell>
                </TableRow>
              );
            })}
            {visibleFiles.map(file => {
              const id = hyperFolderItemPath(file);
              const meta = hyperFileTypeMeta(file.name);
              const selected = selectedId === id;
              const location = relativeFolder(file);
              return (
                <TableRow
                  key={id}
                  tabIndex={0}
                  data-folder-item="file"
                  data-folder-id={id}
                  data-state={selected ? 'selected' : undefined}
                  onClick={() => setSelectedId(id)}
                  onDoubleClick={() => void handleOpenFile(file)}
                  onKeyDown={event => handleFileKeyDown(event, file)}
                  className="cursor-default focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
                >
                  <TableCell className="max-w-[240px] px-3 py-1.5">
                    <span className="flex min-w-0 items-center gap-2">
                      <HyperFileTypeIcon name={file.name} variant="inline" size={16} />
                      <span className="flex min-w-0 flex-col">
                        <HyperFolderFileNameText name={file.name} className="min-w-0 truncate font-medium text-foreground" />
                        {location && <bdi dir="auto" className="truncate text-[10px] text-muted-foreground">{location}</bdi>}
                      </span>
                    </span>
                  </TableCell>
                  <TableCell className="px-2 py-1.5 text-muted-foreground tabular-nums">{hyperFormatFileDate(file.modifiedAt)}</TableCell>
                  <TableCell className="px-2 py-1.5 text-muted-foreground">{meta.label}</TableCell>
                  <TableCell className="px-2 py-1.5 text-end text-muted-foreground tabular-nums">{hyperFormatFileSize(file.size)}</TableCell>
                  <TableCell className="px-3 py-1.5 text-end">{renderActions(file, true)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    );
  })();

  return (
    <section
      ref={sectionRef}
      aria-label={folderTitle}
      data-slot="hyper-folder-browser"
      data-view-mode={prefs.viewMode}
      className={cn('flex min-w-0 flex-col gap-2 text-foreground', className)}
    >
      {/* Address bar: up one level + clickable breadcrumb */}
      <div className="flex min-w-0 items-center gap-1.5 rounded-lg border border-border bg-muted/35 px-1.5 py-1">
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          disabled={currentPath.length === 0}
          aria-label={tr('hyperFolderBrowser.upOneLevel')}
          title={tr('hyperFolderBrowser.upOneLevelHint')}
          onClick={goUp}
        >
          <FolderUp aria-hidden="true" />
        </Button>
        <nav aria-label={tr('hyperFolderBrowser.folderPath')} className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden text-xs font-medium">
          <FolderOpen className="me-1 size-4 shrink-0 text-primary" aria-hidden="true" />
          {parentSegments.flatMap((segment, index) => [
            <bdi key={`ctx-${index}`} dir="auto" className="min-w-0 truncate px-1 text-muted-foreground">{segment}</bdi>,
            crumbSeparator(`ctx-sep-${index}`),
          ])}
          {currentPath.length === 0 ? (
            <bdi dir="auto" aria-current="page" className="min-w-0 truncate px-1 text-foreground">{rootLabel}</bdi>
          ) : (
            crumbButton(rootLabel, [], 'root')
          )}
          {currentPath.flatMap((segment, index) => {
            const isLast = index === currentPath.length - 1;
            return [
              crumbSeparator(`sep-${index}`),
              isLast ? (
                <bdi key={`seg-${index}`} dir="auto" aria-current="page" className="min-w-0 truncate px-1 text-foreground">{segment}</bdi>
              ) : (
                crumbButton(segment, currentPath.slice(0, index + 1), `seg-${index}`)
              ),
            ];
          })}
        </nav>
      </div>

      {/* Command bar */}
      <div className="flex flex-wrap items-center gap-1.5">
        {onOpenFolder && openLabel !== null && (
          <Button type="button" size="sm" variant="outline" disabled={openingFolder} onClick={handleOpenFolder}>
            <FolderOpen aria-hidden="true" />
            {openLabel ?? tr('hyperFolderBrowser.openFolder')}
          </Button>
        )}
        {onUpload && (
          <Button type="button" size="sm" variant="outline" disabled={uploading} onClick={() => void onUpload()}>
            {uploading ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Upload aria-hidden="true" />}
            {tr(uploading ? 'hyperFolderBrowser.uploading' : 'hyperFolderBrowser.upload')}
          </Button>
        )}
        {onRefresh && (
          <Button type="button" size="sm" variant="ghost" disabled={refreshing} onClick={handleRefresh}>
            <RotateCw className={cn(refreshing && 'animate-spin motion-reduce:animate-none')} aria-hidden="true" />
            {tr('hyperFolderBrowser.refresh')}
          </Button>
        )}

        <div className="ms-auto flex min-w-0 flex-1 flex-wrap items-center justify-end gap-1.5 sm:flex-initial">
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger
              render={<Button type="button" size="sm" variant="ghost" aria-label={named('sortMenu', { key: sortLabel, direction: tr(prefs.sortDirection === 'asc' ? 'hyperFolderBrowser.ascendingState' : 'hyperFolderBrowser.descendingState') })} />}
            >
              <ArrowDownUp aria-hidden="true" />
              {tr('hyperFolderBrowser.sortButton')}
              <ChevronDown className="size-3 opacity-60" aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-44">
              <DropdownMenuGroup>
                <DropdownMenuLabel>{tr('hyperFolderBrowser.sortBy')}</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={prefs.sortKey}
                  onValueChange={value => {
                    if (VALID_SORT_KEYS.has(value as HyperFolderSortKey)) updatePrefs(current => ({ ...current, sortKey: value as HyperFolderSortKey }));
                  }}
                >
                  {SORT_OPTIONS.map(option => (
                    <DropdownMenuRadioItem key={option.value} value={option.value} closeOnClick>
                      {tr(`hyperFolderBrowser.sort.${option.value}`)}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuRadioGroup
                  value={prefs.sortDirection}
                  onValueChange={value => {
                    if (VALID_DIRECTIONS.has(value as HyperFolderSortDirection)) updatePrefs(current => ({ ...current, sortDirection: value as HyperFolderSortDirection }));
                  }}
                >
                  <DropdownMenuRadioItem value="asc" closeOnClick>{tr('hyperFolderBrowser.ascending')}</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="desc" closeOnClick>{tr('hyperFolderBrowser.descending')}</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>

          <DropdownMenu modal={false}>
            <DropdownMenuTrigger render={<Button type="button" size="sm" variant="ghost" aria-label={named('viewMenu', { view: tr(`hyperFolderBrowser.view.${currentView.value}`) })} />}>
              <CurrentViewIcon aria-hidden="true" />
              {tr('hyperFolderBrowser.viewButton')}
              <ChevronDown className="size-3 opacity-60" aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-44">
              <DropdownMenuGroup>
                <DropdownMenuLabel>{tr('hyperFolderBrowser.layout')}</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={prefs.viewMode}
                  onValueChange={value => {
                    if (VALID_VIEWS.has(value as HyperFolderViewMode)) updatePrefs(current => ({ ...current, viewMode: value as HyperFolderViewMode }));
                  }}
                >
                  {VIEW_OPTIONS.map(option => {
                    const Icon = option.icon;
                    return (
                      <DropdownMenuRadioItem key={option.value} value={option.value} closeOnClick>
                        <Icon aria-hidden="true" />
                        {tr(`hyperFolderBrowser.view.${option.value}`)}
                      </DropdownMenuRadioItem>
                    );
                  })}
                </DropdownMenuRadioGroup>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>

          <div className="relative flex min-w-[140px] flex-1 items-center sm:w-48 sm:flex-initial">
            <Search className="pointer-events-none absolute start-2.5 size-3.5 text-muted-foreground" aria-hidden="true" />
            <Input
              type="text"
              value={query}
              onChange={event => setQuery(event.target.value)}
              aria-label={tr('hyperFolderBrowser.filterFiles')}
              placeholder={named('search', { folder: currentFolderName })}
              className="h-7 ps-7 pe-7 text-xs"
            />
            {query && (
              <button
                type="button"
                aria-label={tr('hyperFolderBrowser.clearFilter')}
                onClick={() => setQuery('')}
                className="absolute end-1.5 inline-flex size-4 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Error & status banners */}
      {error && (
        <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      )}
      {actionError && (
        <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {actionError}
        </p>
      )}
      {savedFileName && (
        <p role="status" className="text-xs text-muted-foreground">
          {hyperFillTemplate(tr('hyperFolderBrowser.saved'), 'name', <HyperFolderFileNameText name={savedFileName} className="font-medium text-foreground" />)}
        </p>
      )}

      {/* Folder content */}
      <div
        ref={surfaceRef}
        tabIndex={-1}
        className="min-h-[200px] overflow-hidden rounded-lg border border-border bg-background/60 outline-none"
        data-slot="folder-surface"
        onKeyDown={handleSurfaceKeyDown}
      >
        {content}
      </div>

      {/* Status bar: item count + quick layout switch, as in OS file managers */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <span className="text-xs text-muted-foreground tabular-nums" data-slot="folder-summary" aria-live="polite">
          {countLabel}
        </span>
        <ToggleGroup
          aria-label={tr('hyperFolderBrowser.viewModeGroup')}
          variant="outline"
          size="sm"
          spacing={0}
          value={[prefs.viewMode]}
          onValueChange={values => {
            const next = values[0] as HyperFolderViewMode | undefined;
            if (next && VALID_VIEWS.has(next)) updatePrefs(current => ({ ...current, viewMode: next }));
          }}
        >
          {VIEW_OPTIONS.map(option => {
            const Icon = option.icon;
            return (
              <ToggleGroupItem key={option.value} value={option.value} aria-label={named('viewToggle', { view: tr(`hyperFolderBrowser.view.${option.value}`) })} title={tr(`hyperFolderBrowser.view.${option.value}`)}>
                <Icon className="size-3.5" aria-hidden="true" />
              </ToggleGroupItem>
            );
          })}
        </ToggleGroup>
      </div>

      {preview && <HyperFolderPreviewPane file={preview.file} text={preview.text} onClose={() => setPreview(null)} />}
    </section>
  );
}
