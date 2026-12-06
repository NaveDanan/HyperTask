// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { tr as translate, useTr } from '@/i18n';
import { useRef, type KeyboardEvent } from 'react';
import {
  Bold,
  Code,
  Code2,
  Columns2,
  Eye,
  FileCode2,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link2,
  List,
  Minus,
  Quote,
  Strikethrough,
  Table2,
} from 'lucide-react';
import { HyperListChecksIcon, HyperListOrderedIcon } from '@/components/HyperDirectionalIcon';
import type { HyperDocumentMarkdownView } from '@shared/HyperDocumentModel';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { cn } from '@/lib/utils';
import { HyperMarkdown } from '@/features/hyper-openbot/transcript/HyperMarkdown';

export interface HyperDocumentMarkdownEditorProps {
  value: string;
  viewMode: HyperDocumentMarkdownView;
  onChange: (value: string) => void;
  onViewModeChange: (mode: HyperDocumentMarkdownView) => void;
  readOnly?: boolean;
  placeholder?: string;
  className?: string;
}

interface SelectionEdit {
  next: string;
  start: number;
  end: number;
}

function wrapSelection(
  value: string,
  selStart: number,
  selEnd: number,
  before: string,
  after: string,
  fallback: string,
): SelectionEdit {
  const selected = value.slice(selStart, selEnd) || fallback;
  const next = value.slice(0, selStart) + before + selected + after + value.slice(selEnd);
  return {
    next,
    start: selStart + before.length,
    end: selStart + before.length + selected.length,
  };
}

function prefixLine(value: string, selStart: number, selEnd: number, prefix: string): SelectionEdit {
  const lineStart = value.lastIndexOf('\n', Math.max(0, selStart - 1)) + 1;
  const block = value.slice(lineStart, selEnd);
  const lines = block.split('\n');
  const prefixed = lines.map((line) => `${prefix}${line}`).join('\n');
  const next = value.slice(0, lineStart) + prefixed + value.slice(selEnd);
  return {
    next,
    start: selStart + prefix.length,
    end: lineStart + prefixed.length,
  };
}

function insertBlock(value: string, selStart: number, selEnd: number, snippet: string): SelectionEdit {
  const needsLeadingNewline = selStart > 0 && value[selStart - 1] !== '\n';
  const lead = needsLeadingNewline ? '\n\n' : '';
  const tail = selEnd < value.length && value[selEnd] !== '\n' ? '\n\n' : '';
  const inserted = lead + snippet + tail;
  const next = value.slice(0, selStart) + inserted + value.slice(selEnd);
  const caret = selStart + lead.length + snippet.length;
  return { next, start: caret, end: caret };
}

export function HyperDocumentMarkdownEditor({
  value,
  viewMode,
  onChange,
  onViewModeChange,
  readOnly = false,
  placeholder = translate('hyperDocument.markdownPlaceholder'),
  className,
}: HyperDocumentMarkdownEditorProps) {
  const { tr } = useTr();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const effectiveView: HyperDocumentMarkdownView = readOnly ? 'rendered' : viewMode;

  const applyEdit = (compute: (start: number, end: number) => SelectionEdit) => {
    if (readOnly) return;
    const el = textareaRef.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    const edit = compute(start, end);
    onChange(edit.next);
    requestAnimationFrame(() => {
      const node = textareaRef.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(edit.start, edit.end);
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (readOnly) return;
    if (event.key === 'Tab') {
      event.preventDefault();
      applyEdit((start, end) => {
        const next = value.slice(0, start) + '  ' + value.slice(end);
        return { next, start: start + 2, end: start + 2 };
      });
      return;
    }
    const mod = event.ctrlKey || event.metaKey;
    if (!mod) return;
    const key = event.key.toLowerCase();
    if (key === 'b') {
      event.preventDefault();
      applyEdit((s, e) => wrapSelection(value, s, e, '**', '**', tr('hyperDocument.snippets.boldText')));
    } else if (key === 'i') {
      event.preventDefault();
      applyEdit((s, e) => wrapSelection(value, s, e, '*', '*', tr('hyperDocument.snippets.italicText')));
    } else if (key === 'k') {
      event.preventDefault();
      applyEdit((s, e) => wrapSelection(value, s, e, '[', '](https://)', tr('hyperDocument.snippets.linkText')));
    }
  };

  const handleOpenLink = (href: string) => {
    if (/^https?:/i.test(href)) {
      void window.hypertask?.shell?.openExternal?.(href).catch(() => undefined);
    }
  };

  const showFormatting = !readOnly && effectiveView !== 'rendered';

  return (
    <div className={cn('flex h-full min-h-0 flex-col', className)}>
      <div
        role="toolbar"
        aria-label={tr('hyperDocument.markdownToolbar')}
        className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-3 py-1.5"
      >
        <div className="flex flex-wrap items-center gap-0.5">
          {showFormatting ? (
            <>
              <Button type="button" variant="ghost" size="icon-xs" title={tr('hyperDocument.heading1')} aria-label={tr('hyperDocument.heading1')} onClick={() => applyEdit((s, e) => prefixLine(value, s, e, '# '))}>
                <Heading1 className="size-3.5" />
              </Button>
              <Button type="button" variant="ghost" size="icon-xs" title={tr('hyperDocument.heading2')} aria-label={tr('hyperDocument.heading2')} onClick={() => applyEdit((s, e) => prefixLine(value, s, e, '## '))}>
                <Heading2 className="size-3.5" />
              </Button>
              <Button type="button" variant="ghost" size="icon-xs" title={tr('hyperDocument.heading3')} aria-label={tr('hyperDocument.heading3')} onClick={() => applyEdit((s, e) => prefixLine(value, s, e, '### '))}>
                <Heading3 className="size-3.5" />
              </Button>
              <Separator orientation="vertical" className="mx-1 h-4" />
              <Button type="button" variant="ghost" size="icon-xs" title={tr('hyperDocument.boldShortcut')} aria-label={tr('hyperDocument.bold')} onClick={() => applyEdit((s, e) => wrapSelection(value, s, e, '**', '**', tr('hyperDocument.snippets.bold')))}>
                <Bold className="size-3.5" />
              </Button>
              <Button type="button" variant="ghost" size="icon-xs" title={tr('hyperDocument.italicShortcut')} aria-label={tr('hyperDocument.italic')} onClick={() => applyEdit((s, e) => wrapSelection(value, s, e, '*', '*', tr('hyperDocument.snippets.italic')))}>
                <Italic className="size-3.5" />
              </Button>
              <Button type="button" variant="ghost" size="icon-xs" title={tr('hyperDocument.strikethrough')} aria-label={tr('hyperDocument.strikethrough')} onClick={() => applyEdit((s, e) => wrapSelection(value, s, e, '~~', '~~', tr('hyperDocument.snippets.text')))}>
                <Strikethrough className="size-3.5" />
              </Button>
              <Button type="button" variant="ghost" size="icon-xs" title={tr('hyperDocument.inlineCode')} aria-label={tr('hyperDocument.inlineCode')} onClick={() => applyEdit((s, e) => wrapSelection(value, s, e, '`', '`', tr('hyperDocument.snippets.code')))}>
                <Code className="size-3.5" />
              </Button>
              <Separator orientation="vertical" className="mx-1 h-4" />
              <Button type="button" variant="ghost" size="icon-xs" title={tr('hyperDocument.bulletList')} aria-label={tr('hyperDocument.bulletList')} onClick={() => applyEdit((s, e) => prefixLine(value, s, e, '- '))}>
                <List className="hyper-mirror-icon size-3.5" />
              </Button>
              <Button type="button" variant="ghost" size="icon-xs" title={tr('hyperDocument.numberedList')} aria-label={tr('hyperDocument.numberedList')} onClick={() => applyEdit((s, e) => prefixLine(value, s, e, '1. '))}>
                <HyperListOrderedIcon className="size-3.5" />
              </Button>
              <Button type="button" variant="ghost" size="icon-xs" title={tr('hyperDocument.checklist')} aria-label={tr('hyperDocument.checklist')} onClick={() => applyEdit((s, e) => prefixLine(value, s, e, '- [ ] '))}>
                <HyperListChecksIcon className="size-3.5" />
              </Button>
              <Button type="button" variant="ghost" size="icon-xs" title={tr('hyperDocument.quote')} aria-label={tr('hyperDocument.quote')} onClick={() => applyEdit((s, e) => prefixLine(value, s, e, '> '))}>
                <Quote className="hyper-mirror-icon size-3.5" />
              </Button>
              <Separator orientation="vertical" className="mx-1 h-4" />
              <Button type="button" variant="ghost" size="icon-xs" title={tr('hyperDocument.linkShortcut')} aria-label={tr('hyperDocument.insertLink')} onClick={() => applyEdit((s, e) => wrapSelection(value, s, e, '[', '](https://)', tr('hyperDocument.snippets.linkText')))}>
                <Link2 className="size-3.5" />
              </Button>
              <Button type="button" variant="ghost" size="icon-xs" title={tr('hyperDocument.codeBlock')} aria-label={tr('hyperDocument.codeBlock')} onClick={() => applyEdit((s, e) => insertBlock(value, s, e, tr('hyperDocument.snippets.codeBlock')))}>
                <FileCode2 className="size-3.5" />
              </Button>
              <Button type="button" variant="ghost" size="icon-xs" title={tr('hyperDocument.table')} aria-label={tr('hyperDocument.insertTable')} onClick={() => applyEdit((s, e) => insertBlock(value, s, e, tr('hyperDocument.snippets.table')))}>
                <Table2 className="size-3.5" />
              </Button>
              <Button type="button" variant="ghost" size="icon-xs" title={tr('hyperDocument.divider')} aria-label={tr('hyperDocument.horizontalRule')} onClick={() => applyEdit((s, e) => insertBlock(value, s, e, '---'))}>
                <Minus className="size-3.5" />
              </Button>
            </>
          ) : (
            <span className="px-1 text-xs text-muted-foreground">
              {readOnly ? tr('hyperDocument.readOnlyMarkdown') : tr('hyperDocument.renderedMarkdown')}
            </span>
          )}
        </div>

        {!readOnly && (
          <div className="inline-flex items-center gap-0.5 rounded-md border border-border bg-background p-0.5" role="group" aria-label={tr('hyperDocument.markdownViewMode')}>
            <Button
              type="button"
              size="xs"
              variant={effectiveView === 'plain' ? 'secondary' : 'ghost'}
              aria-pressed={effectiveView === 'plain'}
              onClick={() => onViewModeChange('plain')}
              className="h-6 gap-1 px-2 text-xs"
            >
              <Code2 className="size-3" />
              {tr('hyperDocument.plainView')}
            </Button>
            <Button
              type="button"
              size="xs"
              variant={effectiveView === 'rendered' ? 'secondary' : 'ghost'}
              aria-pressed={effectiveView === 'rendered'}
              onClick={() => onViewModeChange('rendered')}
              className="h-6 gap-1 px-2 text-xs"
            >
              <Eye className="size-3" />
              {tr('hyperDocument.markdownView')}
            </Button>
            <Button
              type="button"
              size="xs"
              variant={effectiveView === 'split' ? 'secondary' : 'ghost'}
              aria-pressed={effectiveView === 'split'}
              onClick={() => onViewModeChange('split')}
              className="h-6 gap-1 px-2 text-xs"
            >
              <Columns2 className="size-3" />
              {tr('hyperDocument.split')}
            </Button>
          </div>
        )}
      </div>

      <div
        className={cn(
          'min-h-0 flex-1 overflow-hidden',
          effectiveView === 'split' ? 'grid grid-cols-1 divide-y divide-border lg:grid-cols-2 lg:divide-x lg:divide-y-0' : 'flex flex-col',
        )}
      >
        {(effectiveView === 'plain' || effectiveView === 'split') && (
          <div className="flex min-h-0 flex-1 flex-col">
            <textarea
              ref={textareaRef}
              value={value}
              dir="auto"
              readOnly={readOnly}
              placeholder={placeholder}
              aria-label={tr('hyperDocument.markdownEditor')}
              spellCheck
              onChange={(event) => onChange(event.target.value)}
              onKeyDown={handleKeyDown}
              className="h-full min-h-[280px] w-full flex-1 resize-none bg-transparent p-6 font-mono text-sm leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/60"
            />
          </div>
        )}

        {(effectiveView === 'rendered' || effectiveView === 'split') && (
          <div
            data-testid="hyper-doc-markdown-preview"
            className="h-full min-h-[280px] flex-1 overflow-y-auto p-6"
          >
            {value.trim() ? (
              <div dir="auto" className="mx-auto max-w-3xl [&_p]:[unicode-bidi:plaintext] [&_li]:[unicode-bidi:plaintext] [&_h1]:[unicode-bidi:plaintext] [&_h2]:[unicode-bidi:plaintext] [&_h3]:[unicode-bidi:plaintext]">
                <HyperMarkdown
                  content={value}
                  directional
                  onOpenLink={handleOpenLink}
                  className="text-[length:inherit] leading-relaxed [&_h1]:mb-4 [&_h1]:text-2xl [&_h1]:font-semibold [&_h2]:mt-6 [&_h2]:mb-3 [&_h2]:text-xl [&_h2]:font-semibold [&_h3]:mt-4 [&_h3]:mb-2 [&_h3]:text-base [&_h3]:font-semibold [&_li]:my-1 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:ps-6 [&_p]:my-3 [&_ul]:my-3 [&_ul]:list-disc [&_ul]:ps-6"
                />
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                {tr('hyperDocument.emptyMarkdown')}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
