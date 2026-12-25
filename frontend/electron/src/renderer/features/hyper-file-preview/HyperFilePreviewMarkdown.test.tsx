// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { code, type HighlightOptions } from '@streamdown/code';
import { HyperMarkdown, hyperMarkdownCode } from '@/features/hyper-openbot/transcript/HyperMarkdown';
import { hyperHeadingSlug } from '@/features/hyper-openbot/transcript/HyperMarkdownFragments';
import HyperFilePreviewMarkdown, { hyperRenderedMarkdown } from './HyperFilePreviewMarkdown';
import { hyperMaskMarkdownFrontmatter } from './HyperMarkdownFrontmatter';

const css = readFileSync('src/renderer/features/hyper-file-preview/HyperFilePreview.css', 'utf8');

beforeAll(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });

async function mount(element: React.ReactElement) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(element));
  return { container, unmount: () => act(() => root.unmount()) };
}

const DOC = [
  '---',
  'title: Release notes',
  'tags: [a, b]',
  '---',
  '# Overview',
  '',
  'Jump to [the details](#details) or [פרטים](#פרטים-נוספים).',
  '',
  '> Quoted line',
  '',
  '## Details',
  '',
  'Body.',
  '',
  '## פרטים נוספים',
  '',
  'גוף.',
].join('\n');

it('hides a leading YAML frontmatter block without moving lines', async () => {
  expect(hyperMaskMarkdownFrontmatter('---\na: 1\n---\n# Hi')).toBe('   \n    \n   \n# Hi');
  expect(hyperMaskMarkdownFrontmatter('Intro\n---\na: 1\n---\n')).toBe('Intro\n---\na: 1\n---\n');
  const view = await mount(<HyperFilePreviewMarkdown text={DOC} label="notes.md" />);
  expect(view.container.textContent).not.toContain('title: Release notes');
  expect(view.container.querySelector('hr')).toBeNull();
  expect(view.container.querySelector('h1')?.textContent).toBe('Overview');
  view.unmount();
});

it('scrolls to a heading for a #anchor link inside the preview, leaving the location hash alone', async () => {
  const scrolled: string[] = [];
  vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (this: HTMLElement) { scrolled.push(this.id); });
  const hash = location.hash;
  const view = await mount(<HyperFilePreviewMarkdown text={DOC} label="notes.md" />);
  expect([...view.container.querySelectorAll('h1, h2')].map(heading => heading.id)).toEqual(['user-content-overview', 'user-content-details', 'user-content-פרטים-נוספים']);
  const links = [...view.container.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')];
  expect(links).toHaveLength(2);
  await act(async () => { links[0]!.click(); });
  await act(async () => { links[1]!.click(); });
  expect(scrolled).toEqual(['user-content-details', 'user-content-פרטים-נוספים']);
  expect(location.hash).toBe(hash);
  view.unmount();
});

it('slugs headings as GitHub does, keeping Hebrew letters', () => {
  expect(hyperHeadingSlug('  Hello, World! v2.0 ')).toBe('hello-world-v20');
  expect(hyperHeadingSlug('מה חדש? גרסה 2')).toBe('מה-חדש-גרסה-2');
});

it('keeps #anchor links as plain text in chat', async () => {
  const view = await mount(createElement(HyperMarkdown, { content: '# Details\n\nSee [the details](#details).' }));
  expect(view.container.querySelector('a')).toBeNull();
  expect(view.container.textContent).toContain('the details');
  expect(view.container.querySelector('h1')?.id || '').toBe('');
  view.unmount();
});

it('gives preview quotes a start-side bar and muted text, and makes preview text selectable', () => {
  expect(css).toMatch(/\.hfp-markdown blockquote \{[^}]*border-inline-start: 2px solid[^}]*color: var\(--muted-foreground\);/);
  expect(css).toMatch(/\.hfp-markdown \{[^}]*user-select: text;/);
});

it('shows the Excel sheet scrollbars with the sheet’s own light thumb, over the chat’s thin scrollbars', () => {
  // [data-hyper-bot] * has one class-level selector; this rule has two.
  expect(css).toMatch(/\[data-hyper-bot\] \.hfp-office-sheet \{ scrollbar-color: var\(--app-scrollbar-thumb\) transparent; \}/);
  const sheet = readFileSync('src/renderer/features/hyper-file-preview/office/HyperOfficeSpreadsheet.tsx', 'utf8');
  expect(sheet).toMatch(/className="hfp-office-sheet [^"]*\[--app-scrollbar-thumb:/);
});

it('renders only the first 1 MB of a very large Markdown file, and says so', async () => {
  const text = '# Top\n\n' + 'word '.repeat(300_000) + '\n\n# Beyond the cut\n';
  const view = await mount(createElement(HyperFilePreviewMarkdown, { text, label: 'big.md' }));
  expect(view.container.querySelector('.hfp-notice')).not.toBeNull();
  expect(view.container.textContent).toContain('Top');
  expect(view.container.textContent).not.toContain('Beyond the cut');
  view.unmount();
});

it('counts the 1 MB as UTF-8 bytes, so a Hebrew file is cut at the same size as an English one', () => {
  const line = 'שלום עולם '.repeat(10) + '\n'; // 101 characters, 181 bytes
  const text = line.repeat(6_000); // 606,000 characters, 1,086,000 bytes
  const shown = hyperRenderedMarkdown(text);
  expect(shown.truncated).toBe(true);
  expect(new TextEncoder().encode(shown.text).length).toBeLessThanOrEqual(1024 * 1024);
  expect(shown.text.endsWith('עולם ')).toBe(true);
  expect(hyperRenderedMarkdown('a😀b\nc', 6)).toEqual({ text: 'a😀b', truncated: true });
  expect(hyperRenderedMarkdown('ab😀', 4)).toEqual({ text: 'ab', truncated: true });
  expect(hyperRenderedMarkdown(line, 1024)).toEqual({ text: line, truncated: false });
});

it('gives repeated headings their own ids, so a link to the second one works', async () => {
  const view = await mount(createElement(HyperFilePreviewMarkdown, { text: '## Intro\n\none\n\n## Intro\n\ntwo\n', label: 'twice.md' }));
  expect([...view.container.querySelectorAll('h2')].map(heading => heading.id)).toEqual(['user-content-intro', 'user-content-intro-1']);
  view.unmount();
});

it('shows a code block with a very long line plain, without highlighting it', () => {
  const highlight = vi.spyOn(code, 'highlight').mockReturnValue(null);
  const options = { language: 'yaml', themes: ['github-light', 'github-dark'] } as const satisfies Omit<HighlightOptions, 'code'>;
  expect(hyperMarkdownCode.highlight({ ...options, code: `tls.crt: ${'QUJD'.repeat(1_000)}\nkind: Secret` })).toBeNull();
  expect(highlight).not.toHaveBeenCalled();
  hyperMarkdownCode.highlight({ ...options, code: 'kind: Secret' });
  expect(highlight).toHaveBeenCalledTimes(1);
  highlight.mockRestore();
});
