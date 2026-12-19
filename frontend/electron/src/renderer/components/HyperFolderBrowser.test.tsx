import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { HyperBotFileCard } from '@/features/hyper-bots/HyperBotFileCard';
import { HyperBotsComposer } from '@/features/hyper-bots/HyperBotComposer';
import { HyperBotFilesView, hyperBotFilesViewKey } from '@/features/hyper-bots/HyperBotFilesView';
import {
  HyperFolderBrowser,
  HyperFolderDeleteConfirm,
  HyperFolderFileNameText,
  HyperFolderPreviewPane,
  hyperFilterFolderFiles,
  hyperFolderDescendants,
  hyperFolderItemPath,
  hyperFolderListing,
  hyperFolderSegments,
  hyperSortFolderEntries,
  hyperFormatFileDate,
  hyperFormatFileSize,
  hyperLoadFolderPrefs,
  hyperSaveFolderPrefs,
  hyperSortFolderFiles,
  type HyperFolderFileItem,
  type HyperFolderViewMode,
} from './HyperFolderBrowser';

const sampleFiles: HyperFolderFileItem[] = [
  { name: 'סיכום-ישיבה (2).docx', size: 9216, modifiedAt: '2026-12-03T10:15:00.000Z' },
  { name: 'budget-2027.xlsx', size: 7168, modifiedAt: '2026-12-01T08:30:00.000Z' },
  { name: 'inspection-report.pdf', size: 691, modifiedAt: '2026-12-04T06:00:00.000Z' },
  { name: 'kickoff-deck.pptx', size: 54272, modifiedAt: '2026-12-02T14:45:00.000Z' },
  { name: 'image.png', size: 15360, modifiedAt: '2026-12-02T12:00:00.000Z' },
  { name: 'README.md', size: 1536, modifiedAt: '2026-12-04T05:00:00.000Z' },
];

let store: Record<string, string>;

beforeEach(() => {
  store = {};
  const localStorageStub = {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => {
      store[key] = value;
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => {
      store = {};
    },
    key: (index: number) => Object.keys(store)[index] ?? null,
    get length() {
      return Object.keys(store).length;
    },
  };
  vi.stubGlobal('window', { localStorage: localStorageStub });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('HyperFolderBrowser helpers', () => {
  it('formats byte sizes cleanly across B, KB, and MB', () => {
    expect([-1, NaN, Infinity].map(hyperFormatFileSize)).toEqual(['0 B', '0 B', '0 B']);
    expect(hyperFormatFileSize(0)).toBe('0 B');
    expect(hyperFormatFileSize(691)).toBe('691 B');
    expect(hyperFormatFileSize(1023)).toBe('1023 B');
    expect(hyperFormatFileSize(1024)).toBe('1 KB');
    expect(hyperFormatFileSize(1536)).toBe('2 KB');
    expect(hyperFormatFileSize(9216)).toBe('9 KB');
    expect(hyperFormatFileSize(1024 * 1024)).toBe('1.0 MB');
    expect(hyperFormatFileSize(2 * 1024 * 1024 + 512 * 1024)).toBe('2.5 MB');
  });

  it('reuses number and date formatters across rows', () => {
    const numbers = vi.spyOn(Intl, 'NumberFormat');
    const dates = vi.spyOn(Intl, 'DateTimeFormat');
    try {
      for (const file of sampleFiles) {
        hyperFormatFileSize(file.size);
        hyperFormatFileSize(file.size + 1024 * 1024);
        hyperFormatFileDate(file.modifiedAt);
      }
      expect(numbers.mock.calls.length).toBeLessThanOrEqual(2);
      expect(dates.mock.calls.length).toBeLessThanOrEqual(1);
    } finally {
      numbers.mockRestore();
      dates.mockRestore();
    }
  });

  it('follows locale changes for numbers, units and dates', async () => {
    const iso = '2026-12-04T06:00:00.000Z';
    const date = (locale: string) => new Intl.DateTimeFormat(locale, {
      year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
    }).format(new Date(iso));
    const mb = 1024 * 1024;
    await withHyperTestLocale('de-DE', () => {
      expect(hyperFormatFileSize(2.5 * mb)).toBe('2,5 MB');
      expect(hyperFormatFileDate(iso)).toBe(date('de-DE'));
    });
    await withHyperTestLocale('he', () => {
      expect(hyperFormatFileSize(2.5 * mb)).toBe('2.5 מ״ב');
      expect(hyperFormatFileDate(iso)).toBe(date('he'));
    });
    expect(hyperFormatFileSize(2.5 * mb)).toBe('2.5 MB');
    expect(hyperFormatFileDate(iso)).toBe(date('en-US'));
  });

  it('formats valid ISO timestamps and degrades cleanly on missing/invalid dates', () => {
    expect(hyperFormatFileDate(undefined)).toBe('—');
    expect(hyperFormatFileDate('not-a-date')).toBe('—');
    expect(hyperFormatFileDate('2026-12-04T06:00:00.000Z')).not.toBe('—');
  });

  it('isolates RTL Hebrew stems so the extension remains at the end', () => {
    expect(renderToStaticMarkup(<HyperFolderFileNameText name="סיכום-ישיבה (2).docx" />)).toBe(
      '<bdi dir="ltr" title="סיכום-ישיבה (2).docx"><bdi dir="auto">סיכום-ישיבה (2)</bdi>.docx</bdi>',
    );
    expect(renderToStaticMarkup(<HyperFolderFileNameText name="README" />)).toBe(
      '<bdi dir="auto" title="README">README</bdi>',
    );
  });

  it('falls back to localStorage for view mode and sort preferences when KeyValueStorage is not loaded', () => {
    const key = 'hypertask.folder.test';
    expect(hyperLoadFolderPrefs(key)).toEqual({ viewMode: 'grid', sortKey: 'name', sortDirection: 'asc' });

    hyperSaveFolderPrefs(key, { viewMode: 'details', sortKey: 'modified', sortDirection: 'desc' });
    expect(hyperLoadFolderPrefs(key)).toEqual({ viewMode: 'details', sortKey: 'modified', sortDirection: 'desc' });

    // Invalid / corrupted payloads fall back cleanly.
    store[key] = '{"viewMode":"bogus","sortKey":"size","sortDirection":"invalid"}';
    expect(hyperLoadFolderPrefs(key, 'tiles')).toEqual({ viewMode: 'tiles', sortKey: 'size', sortDirection: 'asc' });

    store[key] = '{bad json';
    expect(hyperLoadFolderPrefs(key)).toEqual({ viewMode: 'grid', sortKey: 'name', sortDirection: 'asc' });
  });

  it('filters files by filename, type label, extension badge, and project name', () => {
    const withProject: HyperFolderFileItem[] = [
      ...sampleFiles,
      { name: 'notes.txt', size: 120, projectName: 'Apollo Launch' },
    ];
    expect(hyperFilterFolderFiles(withProject, '')).toHaveLength(withProject.length);
    expect(hyperFilterFolderFiles(withProject, 'budget').map(f => f.name)).toEqual(['budget-2027.xlsx']);
    expect(hyperFilterFolderFiles(withProject, 'presentation').map(f => f.name)).toEqual(['kickoff-deck.pptx']);
    expect(hyperFilterFolderFiles(withProject, 'pdf').map(f => f.name)).toEqual(['inspection-report.pdf']);
    expect(hyperFilterFolderFiles(withProject, 'apollo').map(f => f.name)).toEqual(['notes.txt']);
    expect(hyperFilterFolderFiles(withProject, 'nonexistent')).toEqual([]);
  });

  it('breaks numeric and case ties by name, keeping file and folder tie directions distinct', () => {
    const names = ['file-02.txt', 'file-2.txt', 'File-2.txt', 'file-10.txt'];
    const files = names.toReversed().map(name => ({ name, size: 1 }));
    const folders = files.map(file => ({ ...file, path: file.name, itemCount: 1 }));
    expect(hyperSortFolderFiles(files, 'name', 'asc').map(f => f.name)).toEqual(names);
    expect(hyperSortFolderFiles(files, 'size', 'desc').map(f => f.name)).toEqual(names);
    expect(hyperSortFolderEntries(folders, 'size', 'desc').map(f => f.name)).toEqual(names.toReversed());
  });

  it('compares extensions of the same type as text without numeric ordering', () => {
    const files = [{ name: 'a.x2', size: 1 }, { name: 'z.x10', size: 1 }];
    expect(hyperSortFolderFiles(files, 'type', 'asc')).toEqual(files.toReversed());
  });

  it('sorts files by name, size, modified date, and type in ascending and descending order', () => {
    const bySizeAsc = hyperSortFolderFiles(sampleFiles, 'size', 'asc');
    expect(bySizeAsc[0]?.name).toBe('inspection-report.pdf');
    expect(bySizeAsc.at(-1)?.name).toBe('kickoff-deck.pptx');

    const bySizeDesc = hyperSortFolderFiles(sampleFiles, 'size', 'desc');
    expect(bySizeDesc[0]?.name).toBe('kickoff-deck.pptx');
    expect(bySizeDesc.at(-1)?.name).toBe('inspection-report.pdf');

    const byModifiedDesc = hyperSortFolderFiles(sampleFiles, 'modified', 'desc');
    expect(byModifiedDesc[0]?.name).toBe('inspection-report.pdf');
    expect(byModifiedDesc[1]?.name).toBe('README.md');
    expect(byModifiedDesc.at(-1)?.name).toBe('budget-2027.xlsx');

    const byTypeAsc = hyperSortFolderFiles(sampleFiles, 'type', 'asc');
    expect(byTypeAsc[0]?.name).toBe('image.png'); // "Image"
    expect(byTypeAsc.at(-1)?.name).toBe('סיכום-ישיבה (2).docx'); // "Word document"

    const byNameAsc = hyperSortFolderFiles(
      [{ name: 'file-10.txt', size: 1 }, { name: 'file-2.txt', size: 1 }, { name: 'file-1.txt', size: 1 }],
      'name',
      'asc',
    );
    expect(byNameAsc.map(f => f.name)).toEqual(['file-1.txt', 'file-2.txt', 'file-10.txt']);
  });
});

describe('HyperFolderBrowser rendering', () => {
  const renderView = (mode: HyperFolderViewMode, extra?: Partial<Parameters<typeof HyperFolderBrowser>[0]>) => {
    const storageKey = `hypertask.folder.render.${mode}`;
    hyperSaveFolderPrefs(storageKey, { viewMode: mode, sortKey: 'name', sortDirection: 'asc' });
    return renderToStaticMarkup(
      <HyperFolderBrowser
        folderTitle="Files for Scout"
        folderPathLabel="Scout / files"
        files={sampleFiles}
        storageKey={storageKey}
        openFolderLabel="Open bot folder"
        onOpenFolder={vi.fn()}
        onRefresh={vi.fn()}
        onUpload={vi.fn()}
        onOpenFile={vi.fn(async () => ({ ok: true as const }))}
        onSaveFile={vi.fn(async () => {})}
        onDeleteFile={vi.fn(async () => {})}
        {...extra}
      />,
    );
  };

  it('renders header breadcrumb, item count summary, toolbar controls, and all 4 view modes with unique file icons', () => {
    const gridHtml = renderView('grid');
    expect(gridHtml).toContain('data-view-mode="grid"');
    expect(gridHtml).toContain('data-slot="folder-grid"');
    expect(gridHtml).toContain('Scout');
    expect(gridHtml).toContain('files');
    expect(gridHtml).toContain('6 items');
    expect(gridHtml).toContain('Open bot folder');
    expect(gridHtml).toContain('Upload');
    expect(gridHtml).toContain('Refresh');
    expect(gridHtml).toContain('aria-label="Filter files"');
    expect(gridHtml).toContain('aria-label="Large icons view"');
    expect(gridHtml).toContain('aria-label="Tiles view"');
    expect(gridHtml).toContain('aria-label="List view"');
    expect(gridHtml).toContain('aria-label="Details view"');
    // Unique badge icons per file type
    expect(gridHtml).toContain('data-file-badge="DOCX"');
    expect(gridHtml).toContain('data-file-badge="XLSX"');
    expect(gridHtml).toContain('data-file-badge="PDF"');
    expect(gridHtml).toContain('data-file-badge="PPTX"');
    expect(gridHtml).toContain('data-file-badge="PNG"');
    expect(gridHtml).toContain('data-file-badge="MD"');

    const tilesHtml = renderView('tiles');
    expect(tilesHtml).toContain('data-view-mode="tiles"');
    expect(tilesHtml).toContain('data-slot="folder-tiles"');
    expect(tilesHtml).toContain('Word document');
    expect(tilesHtml).toContain('Spreadsheet');

    const listHtml = renderView('list');
    expect(listHtml).toContain('data-view-mode="list"');
    expect(listHtml).toContain('data-slot="folder-list"');
    expect(listHtml).toContain('Download');
    expect(listHtml).toContain('Open');

    const detailsHtml = renderView('details');
    expect(detailsHtml).toContain('data-view-mode="details"');
    expect(detailsHtml).toContain('data-slot="folder-details"');
    expect(detailsHtml).toContain('aria-sort="ascending"');
    expect(detailsHtml).toContain('>Name');
    expect(detailsHtml).toContain('>Type');
    expect(detailsHtml).toContain('>Date modified');
    expect(detailsHtml).toContain('>Size');
    expect(detailsHtml).toContain('data-file-kind="pdf"');
    expect(detailsHtml).toContain('data-file-kind="spreadsheet"');
  });

  it('renders loading, empty, and error states cleanly', () => {
    const loadingHtml = renderView('grid', { files: [], loading: true });
    expect(loadingHtml).toContain('Loading files…');

    const emptyHtml = renderView('grid', {
      files: [],
      emptyTitle: 'No bot files yet',
      emptyDescription: 'Uploads and bot-created files appear here.',
    });
    expect(emptyHtml).toContain('No bot files yet');
    expect(emptyHtml).toContain('Uploads and bot-created files appear here.');

    const errorHtml = renderView('grid', { error: 'The bot folder is unavailable.' });
    expect(errorHtml).toContain('role="alert"');
    expect(errorHtml).toContain('The bot folder is unavailable.');
  });

  it('renders inline text preview pane and delete confirmation controls', () => {
    const previewHtml = renderToStaticMarkup(
      <HyperFolderPreviewPane
        file={{ name: 'README.md', size: 42 }}
        text="# Hello HyperTask"
        onClose={vi.fn()}
      />,
    );
    expect(previewHtml).toContain('data-slot="folder-preview"');
    expect(previewHtml).toContain('data-file-kind="markdown"');
    expect(previewHtml).toContain('# Hello HyperTask');
    expect(previewHtml).toContain('aria-label="Close preview of README.md"');

    const emptyPreviewHtml = renderToStaticMarkup(
      <HyperFolderPreviewPane file={{ name: 'empty.txt', size: 0 }} text="" onClose={vi.fn()} />,
    );
    expect(emptyPreviewHtml).toContain('(Empty file)');

    const confirmHtml = renderToStaticMarkup(
      <HyperFolderDeleteConfirm
        fileName="budget-2027.xlsx"
        busy={false}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    expect(confirmHtml).toContain('data-slot="folder-delete-confirm"');
    expect(confirmHtml).toContain('>Keep<');
    expect(confirmHtml).toContain('aria-label="Confirm delete budget-2027.xlsx"');
  });

  it('integrates with HyperBotFilesView, HyperBotFileCard, and HyperBotsComposer using unique file-type icons', () => {
    const botFilesHtml = renderToStaticMarkup(<HyperBotFilesView botId="scout" botName="Scout" />);
    expect(botFilesHtml).toContain('data-slot="hyper-folder-browser"');
    expect(botFilesHtml).toContain('aria-label="Files for Scout"');
    expect(botFilesHtml).toContain('Scout');
    expect(botFilesHtml).toContain('files');

    const cardHtml = renderToStaticMarkup(
      <HyperBotFileCard
        file={{ botId: 'scout', name: 'budget-2027.xlsx', size: 7168, projectName: 'Q4 Launch' }}
      />,
    );
    expect(cardHtml).toContain('data-file-kind="spreadsheet"');
    expect(cardHtml).toContain('Q4 Launch');

    const composerHtml = renderToStaticMarkup(
      <HyperBotsComposer
        text=""
        model=""
        models={[]}
        sending={false}
        hint=""
        onText={vi.fn()}
        onModel={vi.fn()}
        onSend={vi.fn()}
        uploads={[{ name: 'kickoff-deck.pptx', data: new Uint8Array([1, 2, 3]) }]}
      />,
    );
    expect(composerHtml).toContain('data-file-kind="presentation"');
    expect(composerHtml).toContain('kickoff-deck');
  });
});

describe('HyperFolderBrowser folders', () => {
  const nested: HyperFolderFileItem[] = [
    { name: 'root.txt', size: 10, modifiedAt: '2026-12-01T00:00:00.000Z' },
    { name: 'plan.docx', size: 100, folder: 'Projects/Apollo', modifiedAt: '2026-12-03T00:00:00.000Z' },
    { name: 'budget.xlsx', size: 200, folder: 'Projects/Apollo', modifiedAt: '2026-12-02T00:00:00.000Z' },
    { name: 'brief.pdf', size: 300, folder: 'Projects', modifiedAt: '2026-12-04T00:00:00.000Z' },
    { name: 'logo.png', size: 50, folder: 'Assets' },
  ];

  it('identifies files by folder path and normalizes separators', () => {
    expect(hyperFolderSegments(String.raw` Projects\Apollo// `)).toEqual(['Projects', 'Apollo']);
    expect(hyperFolderItemPath({ name: 'plan.docx', folder: 'Projects/Apollo' })).toBe('Projects/Apollo/plan.docx');
    expect(hyperFolderItemPath({ name: 'root.txt' })).toBe('root.txt');
  });

  it('lists the folders and files directly inside a path with aggregated counts, sizes and dates', () => {
    const root = hyperFolderListing(nested, []);
    expect(root.files.map(file => file.name)).toEqual(['root.txt']);
    const projects = root.folders.find(folder => folder.name === 'Projects')!;
    expect(projects).toMatchObject({ path: 'Projects', itemCount: 2, size: 600, modifiedAt: '2026-12-04T00:00:00.000Z' });
    expect(root.folders.find(folder => folder.name === 'Assets')).toMatchObject({ itemCount: 1, size: 50 });

    const apollo = hyperFolderListing(nested, ['Projects', 'Apollo']);
    expect(apollo.folders).toEqual([]);
    expect(apollo.files.map(file => file.name).sort()).toEqual(['budget.xlsx', 'plan.docx']);
    expect(hyperFolderDescendants(nested, ['Projects']).map(file => file.name).sort()).toEqual(['brief.pdf', 'budget.xlsx', 'plan.docx']);
  });

  it('sorts folders by name, size or date in either direction', () => {
    const { folders } = hyperFolderListing(nested, []);
    expect(hyperSortFolderEntries(folders, 'name', 'asc').map(folder => folder.name)).toEqual(['Assets', 'Projects']);
    expect(hyperSortFolderEntries(folders, 'name', 'desc').map(folder => folder.name)).toEqual(['Projects', 'Assets']);
    expect(hyperSortFolderEntries(folders, 'size', 'asc').map(folder => folder.name)).toEqual(['Assets', 'Projects']);
  });

  it('shows sub-folders before files at the root and a non-clickable root crumb', () => {
    hyperSaveFolderPrefs('folders.root', { viewMode: 'details', sortKey: 'name', sortDirection: 'asc' });
    const html = renderToStaticMarkup(
      <HyperFolderBrowser folderTitle="Files for Scout" folderPathLabel="Hyper-Bot / Scout / Files" files={nested}
        storageKey="folders.root" onOpenFile={vi.fn(async () => ({ ok: true as const }))} onSaveFile={vi.fn(async () => {})} />,
    );
    expect(html).toContain('3 items');
    expect(html).toContain('File folder');
    expect(html.indexOf('data-folder-item="folder"')).toBeLessThan(html.indexOf('data-folder-item="file"'));
    expect(html).toMatch(/aria-current="page"[^>]*>Files</);
    expect(html).toMatch(/aria-label="Up one level"[^>]*disabled|disabled[^>]*aria-label="Up one level"/);
    expect(html).not.toContain('plan.docx');
  });

  it('opens a sub-folder with a clickable breadcrumb back to its parents', () => {
    const html = renderToStaticMarkup(
      <HyperFolderBrowser folderTitle="Files for Scout" folderPathLabel="Hyper-Bot / Scout / Files" files={nested}
        storageKey="folders.nested" defaultViewMode="list" initialFolder="Projects/Apollo"
        onOpenFile={vi.fn(async () => ({ ok: true as const }))} onSaveFile={vi.fn(async () => {})} />,
    );
    expect(html).toContain('plan.docx');
    expect(html).toContain('budget.xlsx');
    expect(html).not.toContain('root.txt');
    expect(html).toContain('2 items');
    // Root and "Projects" are buttons; "Apollo" is the current page.
    expect(html).toMatch(/<button[^>]*><bdi dir="auto">Files<\/bdi><\/button>/);
    expect(html).toMatch(/<button[^>]*><bdi dir="auto">Projects<\/bdi><\/button>/);
    expect(html).toMatch(/aria-current="page"[^>]*>Apollo</);
    expect(html).toContain('placeholder="Search Apollo"');
  });
});

describe('HyperFolderBrowser preferences in KeyValueStorage', () => {
  it('persists the layout through the app KeyValueStorage under a per-user key once it is loaded', async () => {
    const prefs: Record<string, string> = {};
    const set = vi.fn(async (key: string, value: string) => { prefs[key] = value; });
    vi.stubGlobal('window', { localStorage: undefined, hypertask: { prefs: { getAll: async () => ({ ...prefs }), set, remove: vi.fn() } } });
    const { loadKeyValueStorage } = await import('@/startup/kv');
    await loadKeyValueStorage();

    const alice = hyperBotFilesViewKey('alice'), bob = hyperBotFilesViewKey('bob');
    expect(alice).not.toBe(bob);
    hyperSaveFolderPrefs(alice, { viewMode: 'details', sortKey: 'size', sortDirection: 'desc' });
    expect(set).toHaveBeenCalledWith(alice, JSON.stringify({ viewMode: 'details', sortKey: 'size', sortDirection: 'desc' }));
    expect(hyperLoadFolderPrefs(alice)).toEqual({ viewMode: 'details', sortKey: 'size', sortDirection: 'desc' });
    expect(hyperLoadFolderPrefs(bob, 'list')).toEqual({ viewMode: 'list', sortKey: 'name', sortDirection: 'asc' });
  });
});
