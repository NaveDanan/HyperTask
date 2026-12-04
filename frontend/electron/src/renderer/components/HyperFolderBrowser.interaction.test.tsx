// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HyperFolderBrowser, type HyperFolderBrowserProps, type HyperFolderFileItem, type HyperFolderOpenResult } from './HyperFolderBrowser';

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

const files: HyperFolderFileItem[] = [
  { name: 'notes.txt', size: 10 },
  { name: 'plan.md', size: 20, folder: 'Docs' },
  { name: 'deep.md', size: 30, folder: 'Docs/Inner' },
];

function mount(props: Partial<HyperFolderBrowserProps> = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted = { root, container };
  const all: HyperFolderBrowserProps = {
    folderTitle: 'Files',
    folderPathLabel: 'Hyper-Bot / Files',
    files,
    storageKey: `test-${Math.random()}`,
    defaultViewMode: 'list',
    onOpenFile: async () => ({ ok: true, kind: 'os' }),
    onSaveFile: async () => true,
    onDeleteFile: async () => {},
    ...props,
  };
  act(() => root.render(<HyperFolderBrowser {...all} />));
  return { container, rerender: (next: Partial<HyperFolderBrowserProps>) => act(() => root.render(<HyperFolderBrowser {...all} {...next} />)) };
}

const key = (target: Element, keyName: string) =>
  act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true })); });
const click = async (target: Element) => {
  await act(async () => { (target as HTMLElement).click(); });
};
const byLabel = (container: HTMLElement, label: string) => {
  const found = container.querySelector(`[aria-label="${label}"]`);
  if (!found) throw new Error(`No element labelled ${label}`);
  return found as HTMLElement;
};
const folderRow = (container: HTMLElement, name: string) =>
  [...container.querySelectorAll<HTMLElement>('[data-folder-item="folder"]')].find(row => row.textContent?.includes(name))!;

describe('HyperFolderBrowser save', () => {
  it('shows nothing when the native save dialog is cancelled', async () => {
    const { container } = mount({ onSaveFile: async () => false });
    await click(byLabel(container, 'Download notes.txt'));
    expect(container.textContent).not.toContain('Saved');
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('confirms a completed save', async () => {
    const { container } = mount({ onSaveFile: async () => true });
    await click(byLabel(container, 'Download notes.txt'));
    expect(container.querySelector('[role="status"]')?.textContent).toContain('Saved');
  });
});

describe('HyperFolderBrowser keyboard focus', () => {
  it('moves focus into the opened folder on Enter, and Backspace returns focus to that folder', async () => {
    const { container } = mount();
    const docs = folderRow(container, 'Docs');
    docs.focus();
    key(docs, 'Enter');
    const active = document.activeElement as HTMLElement;
    expect(container.contains(active)).toBe(true);
    expect(active.closest('[data-slot="folder-surface"]')).not.toBeNull();
    expect(active.textContent).toContain('Inner');

    key(active, 'Backspace');
    const back = document.activeElement as HTMLElement;
    expect(back.getAttribute('data-folder-item')).toBe('folder');
    expect(back.textContent).toContain('Docs');
  });

  it('keeps focus on the surface when the opened folder has no items to focus', async () => {
    const { container } = mount({ files: [{ name: 'a.txt', size: 1, folder: 'Only' }] });
    const only = folderRow(container, 'Only');
    only.focus();
    key(only, 'Enter');
    const active = document.activeElement as HTMLElement;
    expect(active.closest('[data-slot="folder-surface"]')).not.toBeNull();
    key(active, 'Backspace');
    expect((document.activeElement as HTMLElement).textContent).toContain('Only');
  });

  it('moves focus to Keep when Delete asks for confirmation, and back to Delete on Keep', async () => {
    const { container } = mount();
    const del = byLabel(container, 'Delete notes.txt');
    del.focus();
    await click(del);
    expect(document.activeElement?.textContent).toBe('Keep');
    await click(document.activeElement!);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Delete notes.txt');
  });

  it('keeps focus in the folder after a confirmed delete removes the row', async () => {
    let current = files;
    const view = mount({ onDeleteFile: async file => { current = current.filter(item => item.name !== file.name); } });
    await click(byLabel(view.container, 'Delete notes.txt'));
    await act(async () => {
      byLabel(view.container, 'Confirm delete notes.txt').click();
    });
    view.rerender({ files: current });
    const active = document.activeElement as HTMLElement;
    expect(active.closest('[data-slot="folder-surface"]')).not.toBeNull();
  });
});

describe('HyperFolderBrowser previews', () => {
  it('ignores a slow text preview that resolves after navigating to another folder', async () => {
    let resolve!: (value: HyperFolderOpenResult) => void;
    const { container } = mount({ onOpenFile: () => new Promise(r => { resolve = r; }) });
    await click(byLabel(container, 'Open notes.txt'));
    await click(byLabel(container, 'Open folder Docs'));
    await act(async () => { resolve({ ok: true, kind: 'text', text: 'stale text' }); });
    expect(container.querySelector('[data-slot="folder-preview"]')).toBeNull();
    expect(container.textContent).not.toContain('stale text');
  });

  it('still shows a preview that resolves in the same folder', async () => {
    const { container } = mount({ onOpenFile: async () => ({ ok: true, kind: 'text', text: 'fresh text' }) });
    await click(byLabel(container, 'Open notes.txt'));
    expect(container.querySelector('[data-slot="folder-preview"]')?.textContent).toContain('fresh text');
  });
});

describe('HyperFolderBrowser translations', () => {
  it('takes its labels from the active locale, falling back to English for keys the locale lacks', async () => {
    const { useI18nStore } = await import('@/i18n');
    const { Translator } = await import('@/i18n/translator');
    const en = (await import('@resources/translations/en-US.json')).default as Record<string, unknown>;
    const before = useI18nStore.getState();
    act(() => useI18nStore.setState({
      locale: 'de-DE',
      translator: new Translator({
        hyperFolderBrowser: {
          view: { details: 'Details-Ansicht' },
          sort: { size: 'Größe' },
          items: { one: '{} Element', other: '{} Elemente' },
          downloadFile: '{name} herunterladen',
          emptyTitle: 'Dieser Ordner ist leer',
          refresh: 'Aktualisieren',
          saved: '{name} gespeichert.',
        },
      }, en),
    }));
    try {
      const { container, rerender } = mount({ defaultViewMode: 'details', onRefresh: () => {} });
      expect(container.innerHTML).toContain('Details-Ansicht');
      expect(container.textContent).toContain('Größe');
      expect(container.textContent).toContain('2 Elemente');
      expect(container.textContent).toContain('Aktualisieren');
      // Keys this locale does not translate yet stay English.
      expect(container.textContent).toContain('Date modified');
      await click(byLabel(container, 'notes.txt herunterladen'));
      expect(container.querySelector('[role="status"]')?.textContent).toBe('notes.txt gespeichert.');
      rerender({ files: [] });
      expect(container.textContent).toContain('Dieser Ordner ist leer');
    } finally {
      act(() => useI18nStore.setState(before));
    }
  });
});
