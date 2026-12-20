// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { HyperDocumentMarkdownEditor } from './HyperDocumentMarkdownEditor';
import { HyperDocumentRichEditor } from './HyperDocumentRichEditor';
import { buildHyperHtmlPreviewSrcDoc, HyperDocumentHtmlEditor } from './HyperDocumentHtmlEditor';

describe('HyperDocument editors (Wave 1)', () => {
  it('renders HyperDocumentMarkdownEditor in plain, rendered, and split views', () => {
    const plain = renderToStaticMarkup(
      <HyperDocumentMarkdownEditor
        value="# Project Plan"
        viewMode="plain"
        onChange={vi.fn()}
        onViewModeChange={vi.fn()}
      />,
    );
    expect(plain).toContain('Plain view');
    expect(plain).toContain('Markdown view');
    expect(plain).toContain('# Project Plan');
    expect(plain).not.toContain('data-testid="hyper-doc-markdown-preview"');

    const rendered = renderToStaticMarkup(
      <HyperDocumentMarkdownEditor
        value="# Project Plan"
        viewMode="rendered"
        onChange={vi.fn()}
        onViewModeChange={vi.fn()}
      />,
    );
    expect(rendered).toContain('data-testid="hyper-doc-markdown-preview"');
    expect(rendered).toContain('Project Plan');

    const split = renderToStaticMarkup(
      <HyperDocumentMarkdownEditor
        value="# Split Mode"
        viewMode="split"
        onChange={vi.fn()}
        onViewModeChange={vi.fn()}
      />,
    );
    expect(split).toContain('aria-label="Markdown source editor"');
    expect(split).toContain('data-testid="hyper-doc-markdown-preview"');
  });

  it('renders HyperDocumentRichEditor with formatting toolbar and hides toolbar in readOnly mode', () => {
    const editable = renderToStaticMarkup(
      <HyperDocumentRichEditor value="# Rich Heading" onChange={vi.fn()} />,
    );
    expect(editable).toContain('aria-label="Rich text formatting"');
    expect(editable).toContain('aria-label="Heading 1"');
    expect(editable).toContain('aria-label="Checklist"');

    const readonly = renderToStaticMarkup(
      <HyperDocumentRichEditor value="# Rich Heading" onChange={vi.fn()} readOnly />,
    );
    expect(readonly).not.toContain('aria-label="Rich text formatting"');
  });

  it('opens a page Rich Text cannot hold read-only instead of saving over its tables', () => {
    const table = ['# Plan', '', '| Owner | Task |', '| --- | --- |', '| Ana | Ship |'].join('\n');
    const guarded = renderToStaticMarkup(<HyperDocumentRichEditor value={table} onChange={vi.fn()} onEditAsMarkdown={vi.fn()} />);
    expect(guarded).toContain('data-testid="hyper-doc-rich-unsupported"');
    expect(guarded).toContain('tables');
    expect(guarded).toContain('Edit as Markdown');
    expect(guarded).toContain('Edit here anyway');
    expect(guarded).not.toContain('aria-label="Rich text formatting"');
    const plain = renderToStaticMarkup(<HyperDocumentRichEditor value={['# Plan', '', '- [ ] Task', '', '```ts', 'const a = 1;', '```'].join('\n')} onChange={vi.fn()} />);
    expect(plain).not.toContain('hyper-doc-rich-unsupported');
    expect(plain).toContain('aria-label="Rich text formatting"');
  });

  it('renders HyperDocumentHtmlEditor with strict sandboxed iframe preview and strips scripts', () => {
    const srcDoc = buildHyperHtmlPreviewSrcDoc(['<h1>Safe</h1>', '<', 'script', '>alert(1)</script><p ', 'onclick', '="bad()">Body</p>'].join(''));
    expect(srcDoc).toContain('<h1>Safe</h1>');
    expect(srcDoc).not.toMatch(/<script/i);
    expect(srcDoc).not.toMatch(/onclick/i);

    const split = renderToStaticMarkup(
      <HyperDocumentHtmlEditor value="<h1>Hello HTML</h1>" onChange={vi.fn()} />,
    );
    expect(split).toContain('aria-label="HTML source editor"');
    expect(split).toContain('data-testid="hyper-doc-html-preview"');
    expect(split).toContain('sandbox=""');

    const readonly = renderToStaticMarkup(
      <HyperDocumentHtmlEditor value="<h1>Read Only</h1>" onChange={vi.fn()} readOnly />,
    );
    expect(readonly).not.toContain('aria-label="HTML source editor"');
    expect(readonly).toContain('data-testid="hyper-doc-html-preview"');
  });

  it('puts a no-network policy first in every HTML preview, including complete documents', () => {
    const policy = /^<!doctype html>\s*<meta http-equiv="Content-Security-Policy" content="([^"]+)"/i;
    const wrapped = buildHyperHtmlPreviewSrcDoc('<h1>Hi</h1><img src="https://tracker.example/p.gif">');
    const csp = policy.exec(wrapped.replace('<html lang="en">\n<head>\n', ''))?.[1] ?? '';
    expect(wrapped.indexOf('Content-Security-Policy')).toBeLessThan(wrapped.indexOf('<h1>'));
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain('img-src data: blob:');
    expect(csp).toContain("style-src 'unsafe-inline'");
    expect(csp).not.toMatch(/https?:|\*/);

    const full = buildHyperHtmlPreviewSrcDoc('<!DOCTYPE html><html><head><link rel="stylesheet" href="https://x.example/a.css"></head><body>B</body></html>');
    expect(full).toMatch(/^<!DOCTYPE html><meta http-equiv="Content-Security-Policy"/);
    expect(full.indexOf('Content-Security-Policy')).toBeLessThan(full.indexOf('<link'));
    const bare = buildHyperHtmlPreviewSrcDoc('<html><body>B</body></html>');
    expect(bare).toMatch(/^<!doctype html><meta http-equiv="Content-Security-Policy"[^>]*\/><html>/);
  });
});
