// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { useI18nStore, useTr } from '@/i18n';
import { useEffect, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { TaskItem } from '@tiptap/extension-task-item';
import { TaskList } from '@tiptap/extension-task-list';
import {
  AlertTriangle,
  Bold,
  Code,
  FileCode2,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  List,
  Minus,
  Pilcrow,
  Quote,
  Redo2,
  Strikethrough,
  Undo2,
} from 'lucide-react';
import { HyperListChecksIcon, HyperListOrderedIcon } from '@/components/HyperDirectionalIcon';
import { hyperHtmlToMarkdown, hyperMarkdownToHtml, hyperRichTextUnsupported } from '@shared/HyperDocumentModel';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { cn } from '@/lib/utils';
import { hyperPromptCodeHighlight } from '@/features/hyper-bots/prompt/HyperPromptCodeHighlight';
import { HyperDocumentListDirection } from './HyperDocumentListDirection';

export interface HyperDocumentRichEditorProps {
  /** Canonical Markdown content synced with the Rich Text WYSIWYG surface. */
  value: string;
  onChange: (markdown: string) => void;
  readOnly?: boolean;
  className?: string;
  /** Switches the page back to the Markdown editor (offered when Rich Text cannot hold the page). */
  onEditAsMarkdown?: () => void;
}

export function HyperDocumentRichEditor({
  value,
  onChange,
  readOnly: locked = false,
  className,
  onEditAsMarkdown,
}: HyperDocumentRichEditorProps) {
  const { tr } = useTr();
  // Content Rich Text would drop opens read-only, so viewing never changes the page; the owner can edit it as
  // Markdown, or choose to edit here and accept losing those parts.
  const locale = useI18nStore(state => state.locale);
  const unsupported = hyperRichTextUnsupported(value);
  const features = unsupported.map(feature => {
    const key = 'hyperDocument.unsupportedFeatures.' + feature;
    const label = tr(key);
    return label === key ? feature : label;
  });
  const unsupportedLabel = locale === 'he' ? new Intl.ListFormat(locale).format(features) : unsupported.join(', ');
  const [acceptedLoss, setAcceptedLoss] = useState(false);
  const guarded = unsupported.length > 0 && !acceptedLoss;
  const readOnly = locked || guarded;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const lastEmittedRef = useRef(value);
  const applyingRef = useRef(false);

  const editor = useEditor({
    immediatelyRender: false,
    editable: !readOnly,
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3, 4] },
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      HyperDocumentListDirection,
      hyperPromptCodeHighlight({
        resolveTheme: () =>
          typeof document !== 'undefined' &&
          (document.documentElement.dataset.theme === 'dark' ||
            document.documentElement.classList.contains('dark'))
            ? 'github-dark'
            : 'github-light',
      }),
    ],
    content: hyperMarkdownToHtml(value),
    editorProps: {
      attributes: {
        'aria-label': tr('hyperDocument.richTextEditor'),
        'data-testid': 'hyper-doc-rich-editor',
        dir: 'auto',
        class:
          'hyper-doc-rich-content [&_p]:[unicode-bidi:plaintext] [&_li]:[unicode-bidi:plaintext] [&_h1]:[unicode-bidi:plaintext] [&_h2]:[unicode-bidi:plaintext] [&_h3]:[unicode-bidi:plaintext] [&_h4]:[unicode-bidi:plaintext] mx-auto min-h-[320px] max-w-3xl outline-none text-foreground leading-relaxed ' +
          '[&_h1]:mb-4 [&_h1]:mt-2 [&_h1]:text-3xl [&_h1]:font-semibold [&_h1]:tracking-tight ' +
          '[&_h2]:mb-3 [&_h2]:mt-6 [&_h2]:text-2xl [&_h2]:font-semibold ' +
          '[&_h3]:mb-2 [&_h3]:mt-4 [&_h3]:text-lg [&_h3]:font-semibold ' +
          '[&_p]:my-2.5 [&_p]:min-h-[1.25em] ' +
          '[&_ul]:my-3 [&_ul]:list-disc [&_ul]:ps-6 ' +
          '[&_ol]:my-3 [&_ol]:list-decimal [&_ol]:ps-6 ' +
          '[&_ul[data-type="taskList"]]:list-none [&_ul[data-type="taskList"]]:ps-1 ' +
          '[&_li[data-type="taskItem"]]:flex [&_li[data-type="taskItem"]]:items-start [&_li[data-type="taskItem"]]:gap-2 ' +
          '[&_li[data-type="taskItem"]_label]:mt-1 [&_li[data-type="taskItem"]_div]:flex-1 [&_li[data-type="taskItem"]_p]:my-0.5 ' +
          '[&_blockquote]:my-3 [&_blockquote]:border-s-2 [&_blockquote]:border-border [&_blockquote]:ps-4 [&_blockquote]:italic [&_blockquote]:text-muted-foreground ' +
          '[&_code]:rounded [&_code]:bg-muted [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.875em] ' +
          '[&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-muted [&_pre]:p-3.5 [&_pre_code]:bg-transparent [&_pre_code]:p-0 ' +
          '[&_hr]:my-5 [&_hr]:border-border ' +
          '[&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2',
      },
    },
    onUpdate({ editor: instance }) {
      if (applyingRef.current) return;
      const markdown = hyperHtmlToMarkdown(instance.getHTML());
      if (markdown === lastEmittedRef.current) return;
      lastEmittedRef.current = markdown;
      onChangeRef.current(markdown);
    },
  });

  const editorLabel = tr('hyperDocument.richTextEditor');
  useEffect(() => {
    if (editor && !editor.isDestroyed) editor.view.dom.setAttribute('aria-label', editorLabel);
  }, [editor, editorLabel]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.setEditable(!readOnly);
  }, [editor, readOnly]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (value === lastEmittedRef.current) return;
    lastEmittedRef.current = value;
    applyingRef.current = true;
    try {
      editor.commands.setContent(hyperMarkdownToHtml(value), { emitUpdate: false });
    } finally {
      applyingRef.current = false;
    }
  }, [editor, value]);

  return (
    <div className={cn('flex h-full min-h-0 flex-col', className)}>
      {guarded && !locked && (
        <div role="status" data-testid="hyper-doc-rich-unsupported" className="flex flex-wrap items-center gap-2 border-b border-border bg-muted/40 px-3 py-2 text-xs">
          <AlertTriangle className="size-3.5 shrink-0 text-amber-600" aria-hidden />
          <span className="min-w-0 flex-1">
            {tr('hyperDocument.unsupportedRichText', { namedArgs: { features: unsupportedLabel } })}
          </span>
          {onEditAsMarkdown && (
            <Button type="button" size="xs" variant="outline" onClick={onEditAsMarkdown}>{tr('hyperDocument.editAsMarkdown')}</Button>
          )}
          <Button type="button" size="xs" variant="ghost" onClick={() => setAcceptedLoss(true)} title={tr('hyperDocument.editRemovesFeatures', { namedArgs: { features: unsupportedLabel } })}>
            {tr('hyperDocument.editAnyway')}
          </Button>
        </div>
      )}
      {!readOnly && (
        <div
          role="toolbar"
          aria-label={tr('hyperDocument.richTextFormatting')}
          className="flex flex-wrap items-center gap-0.5 border-b border-border bg-muted/20 px-3 py-1.5"
        >
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title={tr('hyperDocument.undo')}
            aria-label={tr('hyperDocument.undo')}
            disabled={!editor?.can().undo()}
            onClick={() => editor?.chain().focus().undo().run()}
          >
            <Undo2 className="hyper-mirror-icon size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title={tr('hyperDocument.redo')}
            aria-label={tr('hyperDocument.redo')}
            disabled={!editor?.can().redo()}
            onClick={() => editor?.chain().focus().redo().run()}
          >
            <Redo2 className="hyper-mirror-icon size-3.5" />
          </Button>
          <Separator orientation="vertical" className="mx-1 h-4" />
          <Button
            type="button"
            variant={editor?.isActive('paragraph') ? 'secondary' : 'ghost'}
            size="icon-xs"
            title={tr('hyperDocument.paragraph')}
            aria-label={tr('hyperDocument.paragraph')}
            aria-pressed={editor?.isActive('paragraph') ?? false}
            onClick={() => editor?.chain().focus().setParagraph().run()}
          >
            <Pilcrow className="hyper-mirror-icon size-3.5" />
          </Button>
          <Button
            type="button"
            variant={editor?.isActive('heading', { level: 1 }) ? 'secondary' : 'ghost'}
            size="icon-xs"
            title={tr('hyperDocument.heading1')}
            aria-label={tr('hyperDocument.heading1')}
            aria-pressed={editor?.isActive('heading', { level: 1 }) ?? false}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}
          >
            <Heading1 className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant={editor?.isActive('heading', { level: 2 }) ? 'secondary' : 'ghost'}
            size="icon-xs"
            title={tr('hyperDocument.heading2')}
            aria-label={tr('hyperDocument.heading2')}
            aria-pressed={editor?.isActive('heading', { level: 2 }) ?? false}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
          >
            <Heading2 className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant={editor?.isActive('heading', { level: 3 }) ? 'secondary' : 'ghost'}
            size="icon-xs"
            title={tr('hyperDocument.heading3')}
            aria-label={tr('hyperDocument.heading3')}
            aria-pressed={editor?.isActive('heading', { level: 3 }) ?? false}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
          >
            <Heading3 className="size-3.5" />
          </Button>
          <Separator orientation="vertical" className="mx-1 h-4" />
          <Button
            type="button"
            variant={editor?.isActive('bold') ? 'secondary' : 'ghost'}
            size="icon-xs"
            title={tr('hyperDocument.bold')}
            aria-label={tr('hyperDocument.bold')}
            aria-pressed={editor?.isActive('bold') ?? false}
            onClick={() => editor?.chain().focus().toggleBold().run()}
          >
            <Bold className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant={editor?.isActive('italic') ? 'secondary' : 'ghost'}
            size="icon-xs"
            title={tr('hyperDocument.italic')}
            aria-label={tr('hyperDocument.italic')}
            aria-pressed={editor?.isActive('italic') ?? false}
            onClick={() => editor?.chain().focus().toggleItalic().run()}
          >
            <Italic className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant={editor?.isActive('strike') ? 'secondary' : 'ghost'}
            size="icon-xs"
            title={tr('hyperDocument.strikethrough')}
            aria-label={tr('hyperDocument.strikethrough')}
            aria-pressed={editor?.isActive('strike') ?? false}
            onClick={() => editor?.chain().focus().toggleStrike().run()}
          >
            <Strikethrough className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant={editor?.isActive('code') ? 'secondary' : 'ghost'}
            size="icon-xs"
            title={tr('hyperDocument.inlineCode')}
            aria-label={tr('hyperDocument.inlineCode')}
            aria-pressed={editor?.isActive('code') ?? false}
            onClick={() => editor?.chain().focus().toggleCode().run()}
          >
            <Code className="size-3.5" />
          </Button>
          <Separator orientation="vertical" className="mx-1 h-4" />
          <Button
            type="button"
            variant={editor?.isActive('bulletList') ? 'secondary' : 'ghost'}
            size="icon-xs"
            title={tr('hyperDocument.bulletList')}
            aria-label={tr('hyperDocument.bulletList')}
            aria-pressed={editor?.isActive('bulletList') ?? false}
            onClick={() => editor?.chain().focus().toggleBulletList().run()}
          >
            <List className="hyper-mirror-icon size-3.5" />
          </Button>
          <Button
            type="button"
            variant={editor?.isActive('orderedList') ? 'secondary' : 'ghost'}
            size="icon-xs"
            title={tr('hyperDocument.numberedList')}
            aria-label={tr('hyperDocument.numberedList')}
            aria-pressed={editor?.isActive('orderedList') ?? false}
            onClick={() => editor?.chain().focus().toggleOrderedList().run()}
          >
            <HyperListOrderedIcon className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant={editor?.isActive('taskList') ? 'secondary' : 'ghost'}
            size="icon-xs"
            title={tr('hyperDocument.checklist')}
            aria-label={tr('hyperDocument.checklist')}
            aria-pressed={editor?.isActive('taskList') ?? false}
            onClick={() => editor?.chain().focus().toggleTaskList().run()}
          >
            <HyperListChecksIcon className="size-3.5" />
          </Button>
          <Separator orientation="vertical" className="mx-1 h-4" />
          <Button
            type="button"
            variant={editor?.isActive('blockquote') ? 'secondary' : 'ghost'}
            size="icon-xs"
            title={tr('hyperDocument.blockquote')}
            aria-label={tr('hyperDocument.blockquote')}
            aria-pressed={editor?.isActive('blockquote') ?? false}
            onClick={() => editor?.chain().focus().toggleBlockquote().run()}
          >
            <Quote className="hyper-mirror-icon size-3.5" />
          </Button>
          <Button
            type="button"
            variant={editor?.isActive('codeBlock') ? 'secondary' : 'ghost'}
            size="icon-xs"
            title={tr('hyperDocument.codeBlock')}
            aria-label={tr('hyperDocument.codeBlock')}
            aria-pressed={editor?.isActive('codeBlock') ?? false}
            onClick={() => editor?.chain().focus().toggleCodeBlock().run()}
          >
            <FileCode2 className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title={tr('hyperDocument.divider')}
            aria-label={tr('hyperDocument.horizontalRule')}
            onClick={() => editor?.chain().focus().setHorizontalRule().run()}
          >
            <Minus className="size-3.5" />
          </Button>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}
