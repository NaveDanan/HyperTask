// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { tr } from '@/i18n';
import { withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { HyperMarkdown, HyperToolMessage, HyperTranscript, hyperDocumentChipKind, hyperSafeHref } from './index';
import { hyperMarkdownTranslations } from './HyperMarkdown';
import { nextReveal } from './paced-reveal';

describe('Hyper transcript', () => {
  it('recognises only exact document hosts over HTTPS', () => {
    expect(hyperDocumentChipKind('https://docs.google.com/document/d/123')?.label).toBe('Doc');
    expect(hyperDocumentChipKind('https://docs.google.com.evil.test/document/d/123')).toBeNull();
    expect(hyperDocumentChipKind('http://docs.google.com/document/d/123')).toBeNull();
    expect(hyperSafeHref(['javascript', ':', 'alert(1)'].join(''))).toBeUndefined();
    expect(hyperSafeHref('/relative')).toBeUndefined();
  });
  it('escapes remote HTML and makes recognised links into document citations', () => {
    const html = renderToStaticMarkup(createElement(HyperMarkdown, { content: ['<', 'script', '>alert(1)</script>\n\n[Spec](https://docs.google.com/document/d/123)\n\n[Bad](', 'javascript', ':', 'alert)'].join('') }));
    expect(html).not.toContain(['<', 'script', '>'].join(''));
    expect(html).not.toContain(['href="', 'javascript', ':'].join(''));
    expect(html).toContain('Doc');
    expect(html).toContain('noreferrer noopener');
  });
  it('renders code, tables, tasks and incomplete streaming fences', () => {
    const html = renderToStaticMarkup(createElement(HyperMarkdown, { content: '| Name | Value |\n| --- | --- |\n| a | b |\n\n- [x] Done\n\n```ts\nconst x = 1;' }));
    expect(html).toContain('<table');
    expect(html).toContain('checked');
    expect(html).toContain('const x = 1;');
    expect(html).toContain('<pre');
  });
  it('renders Markdown images inert, including remote, loopback, relative and data sources', () => {
    for (const source of ['https://tracker.example/pixel?private=context', 'http://127.0.0.1:3010/private', '//tracker.example/pixel', '/private-image', 'data:image/png;base64,aGVsbG8=']) {
      const html = renderToStaticMarkup(createElement(HyperMarkdown, { content: `![Untrusted image](${source})` }));
      expect(html).not.toMatch(/<(?:img|source|video|iframe)\b/i);
      expect(html).not.toContain('as="image"');
      expect(html).not.toContain(source);
      expect(html).toContain('Untrusted image');
    }
  });
  it('blocks passive raw HTML and images inside tool results while keeping explicit citations', () => {
    const content = '<img src="https://tracker.example/html" srcset="https://tracker.example/set 1x">\n\n<video poster="http://127.0.0.1/private"></video>\n\n![Tool image](https://tracker.example/tool)\n\n[Read source](https://example.com/source)';
    const html = renderToStaticMarkup(createElement(HyperToolMessage, { id: 't', label: 'Result', status: 'complete', result: content }));
    expect(html).not.toMatch(/<(?:img|source|video|iframe)\b/i);
    expect(html).not.toContain('tracker.example');
    expect(html).toContain('href="https://example.com/source"');
    expect(html).toContain('Tool image');
  });
  it('keeps refused attempts distinct from completed actions and exposes tool details', () => {
    const html = renderToStaticMarkup(createElement(HyperToolMessage, { id: 'tool-1', label: 'Saved file', attempted: 'Save file', status: 'refused', arguments: '{"path":"a"}', result: 'Access denied' }));
    expect(html).toContain('Blocked: Save file');
    expect(html).toContain('<details');
    expect(html).toContain('Access denied');
    expect(html).toContain('data-tool-call-id="tool-1"');
  });
  it('holds a partial trailing word and finishes the complete response', () => {
    expect(nextReveal({ text: 'Hello wor', shown: 0, elapsedMs: 100, streaming: true, finishInMs: 300 })).toBe(5);
    expect(nextReveal({ text: 'Hello world', shown: 5, elapsedMs: 100, streaming: false, finishInMs: 1 })).toBe(11);
    expect(nextReveal({ text: 'short', shown: 100, elapsedMs: 16, streaming: false, finishInMs: 1 })).toBe(5);
  });
});

describe('Hyper transcript direction and language', () => {
  const transcript = (content: string, role: 'user' | 'assistant' = 'user') => {
    const container = document.createElement('div');
    container.innerHTML = renderToStaticMarkup(createElement(HyperTranscript, { messages: [{ id: 'm1', role, content }] }));
    return container;
  };
  it('gives the owner’s text its own direction line by line, so English stays left to right in a Hebrew window', async () => {
    await withHyperTestLocale('he', () => {
      const english = transcript('Build complete?');
      expect(english.querySelector('article p')?.getAttribute('dir')).toBe('ltr');
      const mixed = transcript('GitHub מותקן כאן עכשיו?\nnpm run build');
      expect([...mixed.querySelectorAll('[data-hyper-line]')].map(line => [line.textContent, line.getAttribute('dir')]))
        .toEqual([['GitHub מותקן כאן עכשיו?', 'rtl'], ['npm run build', 'ltr']]);
      expect(mixed.querySelector('article p')?.textContent).toBe('GitHub מותקן כאן עכשיו?npm run build');
    });
  });
  it('renders assistant replies and expanded tool results with directional Markdown and isolated link labels', () => {
    const reply = transcript('שלום עולם, הכול מוכן.\n\nRelease notes are ready.', 'assistant');
    expect([...reply.querySelectorAll('.hyper-markdown p')].map(block => block.getAttribute('dir'))).toEqual(['auto', 'auto']);
    const tool = document.createElement('div');
    tool.innerHTML = renderToStaticMarkup(createElement(HyperToolMessage, { id: 't', label: 'Result', status: 'complete', result: 'הדוח מוכן: [https://example.test/report?](https://example.test/report?)' }));
    expect(tool.querySelector('.hyper-markdown p')?.getAttribute('dir')).toBe('auto');
    expect(tool.querySelector('a bdi')?.textContent).toBe('https://example.test/report?');
  });
  it('shows Streamdown controls, tool outcomes and access answers in Hebrew', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    await withHyperTestLocale('he', () => {
      const labels = hyperMarkdownTranslations(tr);
      expect(labels.copyCode).toBe('העתקת הקוד');
      expect(labels.downloadTable).toBe('הורדת הטבלה');
      // Rendered live: a server render reads the store's initial (English) state.
      const container = document.createElement('div');
      const root = createRoot(container);
      act(() => root.render(createElement(HyperToolMessage, { id: 't', label: 'חיפוש', status: 'failed' })));
      expect(container.textContent).toBe('חיפוש: לא הצליח');
      act(() => root.unmount());
      expect(tr('hyperOpenBot.grants.yes')).toBe('כן');
      expect(tr('hyperOpenBot.grants.no')).toBe('לא');
    });
    expect(hyperMarkdownTranslations(tr).copyCode).toBe('Copy code');
  });
});
