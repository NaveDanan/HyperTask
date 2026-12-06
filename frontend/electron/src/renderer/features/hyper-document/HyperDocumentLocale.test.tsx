// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { setLocale } from '@/i18n';
import { missingHyperTranslationKeys, withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { HyperRendererDirectionProvider } from '@/i18n/HyperRendererLocale';
import { HyperDocumentMarkdownEditor } from './HyperDocumentMarkdownEditor';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TaskItem } from '@tiptap/extension-task-item';
import { TaskList } from '@tiptap/extension-task-list';
import { hyperOpenUiValidate } from '@shared/HyperOpenUiSpec';
import { hyperHtmlToMarkdown, hyperMarkdownToHtml } from '@shared/HyperDocumentModel';
import { HYPER_DOCUMENT_INTERACTIVE_STARTERS } from './HyperDocumentInteractiveEditor';
import { HyperDocumentListDirection } from './HyperDocumentListDirection';
import { HyperDocumentRichEditor } from './HyperDocumentRichEditor';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

it('switches the open Markdown editor to Hebrew while keeping the draft and its own text direction', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  const draft = 'Release Notes\n\nמשימות לגרסה הקרובה';
  const onChange = vi.fn();

  await withHyperTestLocale('en-US', async () => {
    try {
      await act(async () => root.render(
        <HyperRendererDirectionProvider>
          <HyperDocumentMarkdownEditor value={draft} viewMode="split" onChange={onChange} onViewModeChange={vi.fn()} />
        </HyperRendererDirectionProvider>,
      ));
      expect(container.querySelector('textarea')?.getAttribute('aria-label')).toBe('Markdown source editor');
      await act(async () => { await setLocale('he'); });
      expect(missingHyperTranslationKeys(['hyperDocument.markdownEditor', 'hyperDocument.preview'])).toEqual([]);
      expect(document.documentElement.dir).toBe('rtl');
      expect(container.querySelector('textarea')?.getAttribute('aria-label')).toBe('עורך קוד המקור של Markdown');
      expect(container.querySelector('textarea')?.getAttribute('dir')).toBe('auto');
      expect(container.querySelector('textarea')?.value).toBe(draft);
      expect(container.textContent).toContain('תצוגה מפוצלת');
      expect(onChange).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
    }
  });
});

it('keeps the Homepage starter Mission as separate Markdown lines in both languages', async () => {
  const homepage = HYPER_DOCUMENT_INTERACTIVE_STARTERS.find(starter => starter.id === 'homepage')!;
  await withHyperTestLocale('en-US', () => {
    const code = homepage.buildCode('Apollo');
    // Exactly the statement the English starter produced before translation.
    expect(code).toContain('introMd = Markdown("### Mission\\nAlign the team around clear deliverables, shared docs, and transparent milestones.\\n\\n- Review the **Kanban Board** for active sprint tasks\\n- Check **Timeline** for upcoming deadlines")');
    expect(hyperOpenUiValidate(code, 'document').valid).toBe(true);
  });
  await withHyperTestLocale('he', () => {
    const code = homepage.buildCode('Apollo\nNext');
    expect(code).toContain('introMd = Markdown("### מטרת הפרויקט\\n');
    expect(code).toContain('\\n\\n- ');
    expect(code).toContain('Apollo Next');
    expect(hyperOpenUiValidate(code, 'document').valid).toBe(true);
  });
});

it('gives each list its own direction in the Rich Text editor without changing the page', async () => {
  const markdown = '# Release Plan\n\n1. לבדוק את הגרסה\n2. לפרסם\n\n- [ ] לעדכן את הצוות\n- [x] לסגור משימות\n\n- Ship the build';
  const onChange = vi.fn();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await withHyperTestLocale('he', async () => {
    try {
      await act(async () => root.render(<HyperDocumentRichEditor value={markdown} onChange={onChange} />));
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      const content = container.querySelector('[data-testid="hyper-doc-rich-editor"]')!;
      expect(content.querySelector('ol')?.getAttribute('dir')).toBe('rtl');
      expect(content.querySelector('ul[data-type="taskList"]')?.getAttribute('dir')).toBe('rtl');
      expect(content.querySelector('ul:not([data-type="taskList"])')?.getAttribute('dir')).toBe('ltr');
      expect(onChange).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
  const editor = new Editor({ extensions: [StarterKit, TaskList, TaskItem.configure({ nested: true }), HyperDocumentListDirection], content: hyperMarkdownToHtml(markdown) });
  try {
    expect(editor.getHTML()).not.toContain('dir=');
    expect(hyperHtmlToMarkdown(editor.getHTML())).toBe(hyperHtmlToMarkdown(hyperMarkdownToHtml(markdown)));
  } finally { editor.destroy(); }
});

it('gives each list its own direction in the Markdown preview and labels the read-only view', async () => {
  const markdown = '# Release Plan\n\n1. לבדוק את הגרסה\n2. לפרסם\n\n- [ ] לעדכן את הצוות';
  const container = document.createElement('div');
  const root = createRoot(container);
  await withHyperTestLocale('he', async () => {
    try {
      await act(async () => root.render(<HyperDocumentMarkdownEditor value={markdown} viewMode="rendered" readOnly onChange={vi.fn()} onViewModeChange={vi.fn()} />));
      const preview = container.querySelector('[data-testid="hyper-doc-markdown-preview"]')!;
      expect(preview.querySelector('ol')?.getAttribute('dir')).toBe('rtl');
      expect(preview.querySelector('ul')?.getAttribute('dir')).toBe('rtl');
      expect(missingHyperTranslationKeys(['hyperDocument.readOnlyMarkdown'])).toEqual([]);
      expect(container.textContent).toContain('תצוגת Markdown לקריאה בלבד');
    } finally {
      await act(async () => root.unmount());
    }
  });
});
