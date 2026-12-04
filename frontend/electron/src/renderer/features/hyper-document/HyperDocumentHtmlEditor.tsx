// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Code2, Columns2, Eye, LayoutGrid, Plus, ShieldCheck, Table2 } from 'lucide-react';
import { hyperSanitizeHtmlForPreview } from '@shared/HyperDocumentModel';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export type HyperDocumentHtmlView = 'edit' | 'preview' | 'split';

export interface HyperDocumentHtmlEditorProps {
  value: string;
  onChange: (html: string) => void;
  readOnly?: boolean;
  defaultViewMode?: HyperDocumentHtmlView;
  className?: string;
}

function isDarkTheme(): boolean {
  if (typeof document === 'undefined') return false;
  return (
    document.documentElement.dataset.theme === 'dark' ||
    document.documentElement.classList.contains('dark')
  );
}

/**
 * The preview's own policy: no network at all. A page (often written by Hyper-Bot) must not be able to beacon
 * out through <img>, CSS url(), fonts, media or forms when the owner opens it; images can still be inlined as
 * data: URLs. It is the first element of the document, so it applies before anything the page loads, and a
 * policy the page declares itself can only restrict further.
 */
export const HYPER_HTML_PREVIEW_CSP =
  "default-src 'none'; img-src data: blob:; media-src data: blob:; font-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'";
const CSP_META = `<meta http-equiv="Content-Security-Policy" content="${HYPER_HTML_PREVIEW_CSP}" />`;

/** Wraps sanitized HTML in a self-contained, CSP-restricted preview document with readable light/dark defaults. */
export function buildHyperHtmlPreviewSrcDoc(rawHtml: string, dark = false): string {
  const sanitized = hyperSanitizeHtmlForPreview(rawHtml);
  const trimmed = sanitized.trim();
  if (/^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)) {
    // A complete document keeps its own structure; the policy comes right after the doctype, so the parser
    // puts it in <head> ahead of every element of the page.
    const doctype = /^<!doctype[^>]*>/i.exec(trimmed)?.[0];
    return `${doctype ?? '<!doctype html>'}${CSP_META}${doctype ? trimmed.slice(doctype.length) : trimmed}`;
  }
  const bg = dark ? '#0f1117' : '#ffffff';
  const fg = dark ? '#f1f5f9' : '#0f172a';
  const muted = dark ? '#94a3b8' : '#475569';
  const border = dark ? '#273042' : '#e2e8f0';
  const surface = dark ? '#171c26' : '#f8fafc';
  const body =
    trimmed ||
    '<p style="color:var(--hyper-muted);font-size:14px;">Write HTML &amp; CSS to preview your page here.</p>';

  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    CSP_META,
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    '<style>',
    `:root { --hyper-bg: ${bg}; --hyper-fg: ${fg}; --hyper-muted: ${muted}; --hyper-border: ${border}; --hyper-surface: ${surface}; color-scheme: ${dark ? 'dark' : 'light'}; }`,
    '* { box-sizing: border-box; }',
    'body { margin: 0; padding: 24px; background: var(--hyper-bg); color: var(--hyper-fg); font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 14px; line-height: 1.6; }',
    'h1, h2, h3, h4 { margin-top: 0; line-height: 1.25; }',
    'a { color: #2563eb; }',
    'table { width: 100%; border-collapse: collapse; margin: 12px 0; }',
    'th, td { border: 1px solid var(--hyper-border); padding: 8px 10px; text-align: left; }',
    'th { background: var(--hyper-surface); font-weight: 600; }',
    'pre, code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; background: var(--hyper-surface); border-radius: 6px; }',
    'code { padding: 2px 5px; }',
    'pre { padding: 12px; overflow-x: auto; }',
    'img { max-width: 100%; height: auto; border-radius: 8px; }',
    '</style>',
    '</head>',
    `<body dir="auto">${body}</body>`,
    '</html>',
  ].join('\n');
}

const HTML_SNIPPETS = {
  section: '<section style="padding:20px;border:1px solid var(--hyper-border);border-radius:12px;">\n  <h2>Section Title</h2>\n  <p>Describe this part of the project.</p>\n</section>\n',
  cards:
    '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;">\n' +
    '  <div style="padding:16px;border:1px solid var(--hyper-border);border-radius:10px;background:var(--hyper-surface);">\n    <strong>Metric 1</strong>\n    <div style="font-size:24px;font-weight:600;margin-top:4px;">42</div>\n  </div>\n' +
    '  <div style="padding:16px;border:1px solid var(--hyper-border);border-radius:10px;background:var(--hyper-surface);">\n    <strong>Metric 2</strong>\n    <div style="font-size:24px;font-weight:600;margin-top:4px;">94%</div>\n  </div>\n' +
    '</div>\n',
  table:
    '<table>\n  <thead>\n    <tr><th>Milestone</th><th>Owner</th><th>Status</th></tr>\n  </thead>\n  <tbody>\n    <tr><td>Kickoff</td><td>Team</td><td>Done</td></tr>\n    <tr><td>Delivery</td><td>Team</td><td>In Progress</td></tr>\n  </tbody>\n</table>\n',
} as const;

export function HyperDocumentHtmlEditor({
  value,
  onChange,
  readOnly = false,
  defaultViewMode,
  className,
}: HyperDocumentHtmlEditorProps) {
  const [viewMode, setViewMode] = useState<HyperDocumentHtmlView>(
    defaultViewMode ?? (readOnly ? 'preview' : 'split'),
  );
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const effectiveView: HyperDocumentHtmlView = readOnly ? 'preview' : viewMode;
  const dark = isDarkTheme();
  const srcDoc = useMemo(() => buildHyperHtmlPreviewSrcDoc(value, dark), [value, dark]);

  const insertSnippet = (snippet: string) => {
    if (readOnly) return;
    const el = textareaRef.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    const prefix = start > 0 && value[start - 1] !== '\n' ? '\n' : '';
    const next = value.slice(0, start) + prefix + snippet + value.slice(end);
    onChange(next);
    const caret = start + prefix.length + snippet.length;
    requestAnimationFrame(() => {
      const node = textareaRef.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(caret, caret);
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (readOnly || event.key !== 'Tab') return;
    event.preventDefault();
    const el = event.currentTarget;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const next = value.slice(0, start) + '  ' + value.slice(end);
    onChange(next);
    requestAnimationFrame(() => {
      el.setSelectionRange(start + 2, start + 2);
    });
  };

  return (
    <div className={cn('flex h-full min-h-0 flex-col', className)}>
      <div
        role="toolbar"
        aria-label="HTML editor controls"
        className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-3 py-1.5"
      >
        <div className="flex flex-wrap items-center gap-1">
          {!readOnly && effectiveView !== 'preview' ? (
            <>
              <Button type="button" variant="ghost" size="xs" className="h-6 gap-1 px-2 text-xs" onClick={() => insertSnippet(HTML_SNIPPETS.section)}>
                <Plus className="size-3" />
                Section
              </Button>
              <Button type="button" variant="ghost" size="xs" className="h-6 gap-1 px-2 text-xs" onClick={() => insertSnippet(HTML_SNIPPETS.cards)}>
                <LayoutGrid className="size-3" />
                Card Grid
              </Button>
              <Button type="button" variant="ghost" size="xs" className="h-6 gap-1 px-2 text-xs" onClick={() => insertSnippet(HTML_SNIPPETS.table)}>
                <Table2 className="size-3" />
                Table
              </Button>
            </>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
              <ShieldCheck className="size-3.5" />
              Sandboxed HTML preview (scripts disabled)
            </span>
          )}
        </div>

        {!readOnly && (
          <div className="inline-flex items-center gap-0.5 rounded-md border border-border bg-background p-0.5" role="group" aria-label="HTML view mode">
            <Button
              type="button"
              size="xs"
              variant={effectiveView === 'edit' ? 'secondary' : 'ghost'}
              aria-pressed={effectiveView === 'edit'}
              onClick={() => setViewMode('edit')}
              className="h-6 gap-1 px-2 text-xs"
            >
              <Code2 className="size-3" />
              HTML
            </Button>
            <Button
              type="button"
              size="xs"
              variant={effectiveView === 'preview' ? 'secondary' : 'ghost'}
              aria-pressed={effectiveView === 'preview'}
              onClick={() => setViewMode('preview')}
              className="h-6 gap-1 px-2 text-xs"
            >
              <Eye className="size-3" />
              Preview
            </Button>
            <Button
              type="button"
              size="xs"
              variant={effectiveView === 'split' ? 'secondary' : 'ghost'}
              aria-pressed={effectiveView === 'split'}
              onClick={() => setViewMode('split')}
              className="h-6 gap-1 px-2 text-xs"
            >
              <Columns2 className="size-3" />
              Split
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
        {(effectiveView === 'edit' || effectiveView === 'split') && (
          <div className="flex min-h-0 flex-1 flex-col">
            <textarea
              ref={textareaRef}
              value={value}
              dir="ltr"
              readOnly={readOnly}
              spellCheck={false}
              aria-label="HTML source editor"
              placeholder="<section><h1>Project Page</h1><p>Write semantic HTML &amp; CSS…</p></section>"
              onChange={(event) => onChange(event.target.value)}
              onKeyDown={handleKeyDown}
              className="h-full min-h-[280px] w-full flex-1 resize-none bg-transparent p-5 font-mono text-xs leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/60"
            />
          </div>
        )}

        {(effectiveView === 'preview' || effectiveView === 'split') && (
          <div className="flex min-h-[280px] flex-1 flex-col bg-background">
            <iframe
              title="HTML document preview"
              data-testid="hyper-doc-html-preview"
              sandbox=""
              srcDoc={srcDoc}
              className="h-full min-h-[280px] w-full flex-1 border-0 bg-background"
            />
          </div>
        )}
      </div>
    </div>
  );
}
