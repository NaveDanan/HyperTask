// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { z } from 'zod';
import {
  BlockActionPBSchema,
  BlockActionTypePB,
  BlockPBSchema,
  DocumentDataPBSchema,
  type BlockActionPB,
  type BlockPB,
  type DocumentDataPB,
} from './protobuf/hyper-document/entities_pb';
import type { ViewPB } from './protobuf/hyper-folder/view_pb';

export const HYPER_DOCUMENT_MODES = ['markdown', 'richtext', 'html', 'interactive'] as const;
export type HyperDocumentMode = (typeof HYPER_DOCUMENT_MODES)[number];
export const HyperDocumentModeSchema = z.enum(HYPER_DOCUMENT_MODES);

export const HYPER_DOCUMENT_MARKDOWN_VIEWS = ['plain', 'rendered', 'split'] as const;
export type HyperDocumentMarkdownView = (typeof HYPER_DOCUMENT_MARKDOWN_VIEWS)[number];
export const HyperDocumentMarkdownViewSchema = z.enum(HYPER_DOCUMENT_MARKDOWN_VIEWS);

export const HYPER_DOCUMENT_STATE_BLOCK_TYPE = 'hyper_document_state';
export const HYPER_DOCUMENT_MAX_CONTENT = 200_000;
export const HYPER_DOCUMENT_EXTRA_MODE_KEY = 'hyper_doc_mode';
export const HYPER_DOCUMENT_EXTRA_MARKDOWN_VIEW_KEY = 'hyper_doc_markdown_view';
export const HYPER_DOCUMENT_EXTRA_VERSION_KEY = 'hyper_doc_version';

export const HyperDocumentPayloadSchema = z.object({
  version: z.literal(1).default(1),
  mode: HyperDocumentModeSchema.default('markdown'),
  markdownView: HyperDocumentMarkdownViewSchema.default('plain'),
  markdown: z.string().max(HYPER_DOCUMENT_MAX_CONTENT).default(''),
  html: z.string().max(HYPER_DOCUMENT_MAX_CONTENT).default(''),
  openui: z.string().max(HYPER_DOCUMENT_MAX_CONTENT).default(''),
});

export type HyperDocumentPayload = z.output<typeof HyperDocumentPayloadSchema>;
export type HyperDocumentPayloadInput = Partial<Omit<HyperDocumentPayload, 'version'>>;

export interface HyperDocumentModeMeta {
  id: HyperDocumentMode;
  label: string;
  shortLabel: string;
  description: string;
}

export const HYPER_DOCUMENT_MODE_META: Record<HyperDocumentMode, HyperDocumentModeMeta> = {
  markdown: {
    id: 'markdown',
    label: 'Markdown',
    shortLabel: 'Markdown',
    description: 'Write in plain Markdown with live rendered and split preview.',
  },
  richtext: {
    id: 'richtext',
    label: 'Rich Text',
    shortLabel: 'Rich Text',
    description: 'Edit visually with a WYSIWYG formatting toolbar.',
  },
  html: {
    id: 'html',
    label: 'HTML',
    shortLabel: 'HTML',
    description: 'Author semantic HTML and CSS with a sandboxed live preview.',
  },
  interactive: {
    id: 'interactive',
    label: 'Interactive Page',
    shortLabel: 'Interactive',
    description: 'Build interactive dashboards, homepages, and forms with OpenUI Lang.',
  },
};

export interface HyperDocumentTemplate {
  id: string;
  name: string;
  description: string;
  mode: HyperDocumentMode;
  payload: HyperDocumentPayload;
}

export function hyperDocumentDefaultPayload(
  mode: HyperDocumentMode = 'markdown',
  overrides: HyperDocumentPayloadInput = {},
): HyperDocumentPayload {
  return HyperDocumentPayloadSchema.parse({
    version: 1,
    mode,
    markdownView: overrides.markdownView ?? 'plain',
    markdown: overrides.markdown ?? '',
    html: overrides.html ?? '',
    openui: overrides.openui ?? '',
  });
}

export const HYPER_DOCUMENT_TEMPLATES: readonly HyperDocumentTemplate[] = [
  {
    id: 'blank',
    name: 'Blank Page',
    description: 'Start with a clean Markdown page.',
    mode: 'markdown',
    payload: hyperDocumentDefaultPayload('markdown'),
  },
  {
    id: 'project-homepage',
    name: 'Project Homepage',
    description: 'Structured project overview with goals, milestones, and links.',
    mode: 'markdown',
    payload: hyperDocumentDefaultPayload('markdown', {
      markdownView: 'rendered',
      markdown: [
        '# Project Homepage',
        '',
        '## Overview',
        'Summarize the project mission, scope, and key deliverables here.',
        '',
        '## Key Milestones',
        '- [ ] Kickoff & requirements alignment',
        '- [ ] Architecture & implementation',
        '- [ ] Review & launch',
        '',
        '## Team & Resources',
        '- **Owner:** TBD',
        '- **Status:** In Progress',
      ].join('\n'),
    }),
  },
  {
    id: 'project-dashboard',
    name: 'Interactive Dashboard',
    description: 'OpenUI Lang dashboard with KPI metrics, progress, and tabs.',
    mode: 'interactive',
    payload: hyperDocumentDefaultPayload('interactive', {
      openui: [
        'root = Root([header, metrics, details])',
        'header = Stack([title, subtitle])',
        'title = Heading("Project Dashboard", "h1")',
        'subtitle = Text("Interactive project snapshot. Ask Hyper-Bot to update this page with live tasks, milestones, and charts.")',
        'metrics = Grid([m1, m2, m3], 3)',
        'm1 = Card([Metric("Status", "Active")])',
        'm2 = Card([Metric("Completion", "60%")])',
        'm3 = Card([Metric("Open Milestones", "3")])',
        'details = Card([detailsHeading, progress, callout])',
        'detailsHeading = Heading("Delivery Progress", "h2")',
        'progress = Progress(60, 100, "Overall milestone completion")',
        'callout = Callout("Tip", "Switch to Source or ask Hyper-Bot to expand this dashboard with live project tables and charts.")',
      ].join('\n'),
    }),
  },
  {
    id: 'meeting-notes',
    name: 'Meeting Notes',
    description: 'Agenda, attendees, decisions, and action items.',
    mode: 'richtext',
    payload: hyperDocumentDefaultPayload('richtext', {
      markdown: [
        '# Meeting Notes',
        '',
        '## Agenda',
        '1. Status updates',
        '2. Blockers & risks',
        '3. Next steps',
        '',
        '## Decisions',
        '- Record key decisions here.',
        '',
        '## Action Items',
        '- [ ] Follow up with stakeholders',
      ].join('\n'),
    }),
  },
  {
    id: 'html-overview',
    name: 'HTML Page',
    description: 'Custom-styled semantic HTML & CSS layout.',
    mode: 'html',
    payload: hyperDocumentDefaultPayload('html', {
      html: [
        '<style>',
        '  .hero { padding: 24px; border-radius: 12px; border: 1px solid #e2e8f0; }',
        '  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin-top: 16px; }',
        '  .tile { padding: 16px; border-radius: 10px; border: 1px solid #e2e8f0; }',
        '</style>',
        '<section class="hero">',
        '  <h1>Project Overview</h1>',
        '  <p>Customize this HTML layout freely. Preview runs in a strict sandbox.</p>',
        '  <div class="grid">',
        '    <div class="tile"><strong>Phase</strong><div>Execution</div></div>',
        '    <div class="tile"><strong>Health</strong><div>On Track</div></div>',
        '  </div>',
        '</section>',
      ].join('\n'),
    }),
  },
];

export function hyperDocumentModeContent(
  payload: HyperDocumentPayload,
  mode: HyperDocumentMode = payload.mode,
): string {
  switch (mode) {
    case 'html':
      return payload.html;
    case 'interactive':
      return payload.openui;
    case 'markdown':
    case 'richtext':
      return payload.markdown;
  }
}

export function hyperDocumentSetModeContent(
  payload: HyperDocumentPayload,
  mode: HyperDocumentMode,
  content: string,
): HyperDocumentPayload {
  const bounded = content.slice(0, HYPER_DOCUMENT_MAX_CONTENT);
  switch (mode) {
    case 'html':
      return { ...payload, mode, html: bounded };
    case 'interactive':
      return { ...payload, mode, openui: bounded };
    case 'markdown':
    case 'richtext':
      return { ...payload, mode, markdown: bounded };
  }
}

function openUiString(value: string): string {
  return JSON.stringify(value);
}

/** A starter interactive page that shows existing Markdown content, so switching never shows a blank page. */
export function hyperDocumentOpenUiFromMarkdown(markdown: string): string {
  return ['root = Root([body])', `body = Markdown(${openUiString(markdown)})`].join('\n');
}

/**
 * Switches the active editor mode. Each mode keeps its own source (Markdown is shared by the Markdown and
 * Rich Text modes), so nothing is lost by switching back and forth. When the target mode has no content yet
 * it is seeded by converting the page's current content: Markdown ⇄ HTML, and Markdown into an interactive
 * page's Markdown block.
 */
export function hyperDocumentSwitchMode(payload: HyperDocumentPayload, mode: HyperDocumentMode): HyperDocumentPayload {
  if (payload.mode === mode) return payload;
  const next: HyperDocumentPayload = { ...payload, mode };
  const markdown = payload.markdown.trim()
    ? payload.markdown
    : payload.html.trim() ? hyperHtmlToMarkdown(payload.html) : '';
  switch (mode) {
    case 'markdown':
    case 'richtext':
      if (!payload.markdown.trim() && markdown) next.markdown = markdown.slice(0, HYPER_DOCUMENT_MAX_CONTENT);
      break;
    case 'html':
      if (!payload.html.trim() && markdown.trim()) next.html = hyperMarkdownToHtml(markdown).slice(0, HYPER_DOCUMENT_MAX_CONTENT);
      break;
    case 'interactive':
      if (!payload.openui.trim() && markdown.trim()) {
        const seeded = hyperDocumentOpenUiFromMarkdown(markdown);
        if (seeded.length <= HYPER_DOCUMENT_MAX_CONTENT) next.openui = seeded;
      }
      break;
  }
  return next;
}

/**
 * Markdown constructs the Rich Text editor cannot hold (it has no table or image nodes, flattens nested lists,
 * stops at heading level 4 and drops raw HTML). Editing such a page in Rich Text would save it without them, so
 * the editor opens it read-only until the owner chooses. Code blocks, task lists, links, quotes and flat lists
 * round-trip. Fenced code is ignored.
 */
export function hyperRichTextUnsupported(markdown: string): string[] {
  const prose = markdown.replace(/\r\n?/g, '\n').replace(/^(```|~~~)[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))/gm, '').replace(/`[^`\n]*`/g, '');
  const found: string[] = [];
  if (/^\s*\|?.*\|.*\n\s*\|?[\s:-]+\|[\s|:-]*$/m.test(prose)) found.push('tables');
  if (/!\[[^\]]*\]\([^)]*\)/.test(prose)) found.push('images');
  if (/^(?: {2,}|\t)(?:[-*+]|\d+[.)])\s/m.test(prose)) found.push('nested lists');
  if (/^\s{0,3}#{5,6}\s/m.test(prose)) found.push('level 5 and 6 headings');
  if (/<\/?[a-z][a-z0-9-]*(?:\s[^>]*)?>/i.test(prose)) found.push('HTML');
  return found;
}

/** True when the page has no content in any mode (a freshly added document). */
export function hyperDocumentIsEmpty(payload: HyperDocumentPayload): boolean {
  return !payload.markdown.trim() && !payload.html.trim() && !payload.openui.trim();
}

export function hyperDocumentPayloadsEqual(a: HyperDocumentPayload, b: HyperDocumentPayload): boolean {
  return (
    a.version === b.version &&
    a.mode === b.mode &&
    a.markdownView === b.markdownView &&
    a.markdown === b.markdown &&
    a.html === b.html &&
    a.openui === b.openui
  );
}

// ---- View extra helpers ----------------------------------------------------------------

function parseExtraRecord(extra: string): Record<string, unknown> {
  if (!extra) return {};
  try {
    const parsed: unknown = JSON.parse(extra);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function hyperDocumentViewExtra(view: Pick<ViewPB, 'oneOfExtra'>): {
  mode?: HyperDocumentMode;
  markdownView?: HyperDocumentMarkdownView;
} {
  if (view.oneOfExtra.case !== 'extra') return {};
  const record = parseExtraRecord(view.oneOfExtra.value);
  const mode = HyperDocumentModeSchema.safeParse(record[HYPER_DOCUMENT_EXTRA_MODE_KEY]).data;
  const markdownView = HyperDocumentMarkdownViewSchema.safeParse(
    record[HYPER_DOCUMENT_EXTRA_MARKDOWN_VIEW_KEY],
  ).data;
  return { ...(mode ? { mode } : {}), ...(markdownView ? { markdownView } : {}) };
}

export function hyperMergeDocumentViewExtra(
  view: Pick<ViewPB, 'oneOfExtra'>,
  patch: { mode?: HyperDocumentMode; markdownView?: HyperDocumentMarkdownView },
): string {
  const current = view.oneOfExtra.case === 'extra' ? parseExtraRecord(view.oneOfExtra.value) : {};
  const next: Record<string, unknown> = { ...current, [HYPER_DOCUMENT_EXTRA_VERSION_KEY]: 1 };
  if (patch.mode !== undefined) next[HYPER_DOCUMENT_EXTRA_MODE_KEY] = patch.mode;
  if (patch.markdownView !== undefined) next[HYPER_DOCUMENT_EXTRA_MARKDOWN_VIEW_KEY] = patch.markdownView;
  return JSON.stringify(next);
}

// ---- HTML sanitization & text extraction -----------------------------------------------

export function hyperSanitizeHtmlForPreview(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<script\b[^>]*\/?>/gi, '')
    .replace(/<(?:iframe|object|embed|applet|base)\b[^>]*>[\s\S]*?<\/(?:iframe|object|embed|applet|base)>/gi, '')
    .replace(/<(?:iframe|object|embed|applet|base)\b[^>]*\/?>/gi, '')
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src|action|formaction)\s*=\s*(["'])\s*(?:javascript|vbscript|data\s*:\s*text\/html):[^"']*\2/gi, '$1=$2#$2')
    .replace(/(href|src|action|formaction)\s*=\s*(?:javascript|vbscript):[^\s>]+/gi, '$1="#"');
}

function stripMarkdownSyntax(markdown: string): string {
  return markdown
    .replace(/```[^\n]*\n([\s\S]*?)```/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gm, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/gm, '')
    .replace(/(\*\*|__|~~|`|\*|_)/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function stripHtmlToPlainText(html: string): string {
  return html
    .replace(/<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>/gi, ' ')
    .replace(/<\/(?:p|div|h[1-6]|li|tr|section|article|header|footer|blockquote)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractOpenUiPlainText(openui: string): string {
  const strings: string[] = [];
  const seen = new Set<string>();
  for (const match of openui.matchAll(/"((?:\\.|[^"\\])*)"/g)) {
    const raw = match[1];
    if (!raw) continue;
    let decoded = raw;
    try {
      decoded = JSON.parse(`"${raw}"`) as string;
    } catch {
      decoded = raw.replace(/\\"/g, '"').replace(/\\n/g, ' ');
    }
    const trimmed = decoded.trim();
    if (!trimmed || trimmed.length < 2 || /^https?:\/\//i.test(trimmed)) continue;
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      strings.push(trimmed);
    }
    if (strings.length >= 60) break;
  }
  return strings.join('\n').trim();
}

/**
 * Searchable, readable plain-text projection of the page, cut at `max` characters (default 16,000, for display; pass
 * Infinity to search the whole page).
 */
export function hyperDocumentPlainText(payload: HyperDocumentPayload, max = 16_000): string {
  const fromMode = (mode: HyperDocumentMode): string => {
    switch (mode) {
      case 'markdown':
      case 'richtext':
        return stripMarkdownSyntax(payload.markdown);
      case 'html':
        return stripHtmlToPlainText(payload.html);
      case 'interactive':
        return extractOpenUiPlainText(payload.openui);
    }
  };
  const primary = fromMode(payload.mode);
  if (primary) return primary.slice(0, max);
  for (const fallback of HYPER_DOCUMENT_MODES) {
    if (fallback === payload.mode) continue;
    const text = fromMode(fallback);
    if (text) return text.slice(0, max);
  }
  return '';
}

// ---- Markdown <-> HTML conversion (for TipTap Rich Text & HTML switching) --------------

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^(?:https?:|mailto:|#|\/)/i.test(trimmed)) return trimmed;
  return null;
}

function renderInlineMarkdown(text: string): string {
  const pattern = /`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|(\*\*|__)(.+?)\4|~~(.+?)~~|(\*|_)(?!\s)(.+?)(?<!\s)\7/g;
  let out = '';
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    out += escapeHtml(text.slice(last, index));
    if (match[1] !== undefined) {
      out += `<code>${escapeHtml(match[1])}</code>`;
    } else if (match[2] !== undefined && match[3] !== undefined) {
      const href = safeHref(match[3]);
      const label = renderInlineMarkdown(match[2]);
      out += href ? `<a href="${escapeHtml(href)}">${label}</a>` : label;
    } else if (match[5] !== undefined) {
      out += `<strong>${renderInlineMarkdown(match[5])}</strong>`;
    } else if (match[6] !== undefined) {
      out += `<s>${renderInlineMarkdown(match[6])}</s>`;
    } else if (match[8] !== undefined) {
      out += `<em>${renderInlineMarkdown(match[8])}</em>`;
    }
    last = index + match[0].length;
  }
  out += escapeHtml(text.slice(last));
  return out;
}

/** Converts Markdown into TipTap-compatible semantic HTML (headings, lists, task lists, code blocks, quotes, tables). */
export function hyperMarkdownToHtml(markdown: string): string {
  const normalized = markdown.replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return '<p></p>';
  const lines = normalized.split('\n');
  const html: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    const fence = /^(```|~~~)\s*([\w+-]*)\s*$/.exec(trimmed);
    if (fence) {
      const marker = fence[1]!;
      const lang = fence[2] ?? '';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith(marker)) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++;
      const cls = lang ? ` class="language-${escapeHtml(lang)}"` : '';
      html.push(`<pre><code${cls}>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    // Heading
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      const level = heading[1]!.length;
      html.push(`<h${level}>${renderInlineMarkdown(heading[2]!.trim())}</h${level}>`);
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      html.push('<hr />');
      i++;
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i]!)) {
        quoteLines.push(lines[i]!.replace(/^\s*>\s?/, ''));
        i++;
      }
      html.push(`<blockquote><p>${quoteLines.map(renderInlineMarkdown).join('<br />')}</p></blockquote>`);
      continue;
    }

    // Task list
    if (/^\s*[-*+]\s+\[([ xX])\]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(lines[i]!);
        if (!m) break;
        const checked = m[1]!.toLowerCase() === 'x';
        items.push(`<li data-type="taskItem" data-checked="${checked ? 'true' : 'false'}"><p>${renderInlineMarkdown(m[2]!)}</p></li>`);
        i++;
      }
      html.push(`<ul data-type="taskList">${items.join('')}</ul>`);
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        if (/^\s*[-*+]\s+\[([ xX])\]\s+/.test(lines[i]!)) break;
        const m = /^\s*[-*+]\s+(.*)$/.exec(lines[i]!);
        if (!m) break;
        items.push(`<li><p>${renderInlineMarkdown(m[1]!)}</p></li>`);
        i++;
      }
      html.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = /^\s*\d+[.)]\s+(.*)$/.exec(lines[i]!);
        if (!m) break;
        items.push(`<li><p>${renderInlineMarkdown(m[1]!)}</p></li>`);
        i++;
      }
      html.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    // Pipe table
    if (trimmed.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1]!)) {
      const splitRow = (row: string) =>
        row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
      const headers = splitRow(line);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i]!.includes('|') && lines[i]!.trim()) {
        bodyRows.push(splitRow(lines[i]!));
        i++;
      }
      const headHtml = `<thead><tr>${headers.map((h) => `<th>${renderInlineMarkdown(h)}</th>`).join('')}</tr></thead>`;
      const bodyHtml = bodyRows.length
        ? `<tbody>${bodyRows.map((row) => `<tr>${row.map((c) => `<td>${renderInlineMarkdown(c)}</td>`).join('')}</tr>`).join('')}</tbody>`
        : '';
      html.push(`<table>${headHtml}${bodyHtml}</table>`);
      continue;
    }

    // Paragraph (collect consecutive plain lines)
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() !== '' &&
      !/^(?:```|~~~|#{1,6}\s|>\s?|(?:-{3,}|\*{3,}|_{3,})$|\s*[-*+]\s+|\s*\d+[.)]\s+)/.test(lines[i]!.trim())
    ) {
      para.push(lines[i]!.trim());
      i++;
    }
    html.push(`<p>${para.map(renderInlineMarkdown).join('<br />')}</p>`);
  }

  return html.join('') || '<p></p>';
}

function unescapeHtml(value: string): string {
  return value
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&');
}

function inlineHtmlToMarkdown(fragment: string): string {
  let text = fragment
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner: string) => `\`${unescapeHtml(inner)}\``)
    .replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, (_, inner: string) => `**${inlineHtmlToMarkdown(inner)}**`)
    .replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, (_, inner: string) => `*${inlineHtmlToMarkdown(inner)}*`)
    .replace(/<(?:s|del|strike)\b[^>]*>([\s\S]*?)<\/(?:s|del|strike)>/gi, (_, inner: string) => `~~${inlineHtmlToMarkdown(inner)}~~`)
    .replace(
      /<a\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi,
      (_, d: string | undefined, s: string | undefined, inner: string) => {
        const href = d ?? s ?? '';
        const label = inlineHtmlToMarkdown(inner);
        return href ? `[${label}](${href})` : label;
      },
    )
    .replace(/<[^>]+>/g, '');
  text = unescapeHtml(text);
  return text;
}

/** Converts TipTap/semantic HTML back into clean Markdown. */
export function hyperHtmlToMarkdown(html: string): string {
  if (!html.trim()) return '';
  let source = html.replace(/\r\n?/g, '\n');

  // Preserve fenced code blocks with tokens so inline regexes don't mangle code
  const tokens: string[] = [];
  const hold = (md: string) => {
    const id = `\u0000HYPER_BLOCK_${tokens.length}\u0000`;
    tokens.push(md);
    return `\n\n${id}\n\n`;
  };

  source = source.replace(/<pre\b[^>]*>\s*<code\b([^>]*)>([\s\S]*?)<\/code>\s*<\/pre>/gi, (_, attrs: string, body: string) => {
    const langMatch = /class\s*=\s*["'][^"']*language-([\w+-]+)/i.exec(attrs);
    const lang = langMatch?.[1] ?? '';
    return hold(`\`\`\`${lang}\n${unescapeHtml(body).replace(/\n$/, '')}\n\`\`\``);
  });

  // Task lists (TipTap format)
  source = source.replace(/<ul\b[^>]*data-type\s*=\s*["']taskList["'][^>]*>([\s\S]*?)<\/ul>/gi, (_, inner: string) => {
    const rows: string[] = [];
    for (const m of inner.matchAll(/<li\b([^>]*)>([\s\S]*?)<\/li>/gi)) {
      const checked = /data-checked\s*=\s*["']true["']/i.test(m[1] ?? '');
      const content = inlineHtmlToMarkdown(m[2]!.replace(/<label\b[^>]*>[\s\S]*?<\/label>/gi, '')).trim();
      rows.push(`- [${checked ? 'x' : ' '}] ${content}`);
    }
    return hold(rows.join('\n'));
  });

  // Ordered lists
  source = source.replace(/<ol\b[^>]*>([\s\S]*?)<\/ol>/gi, (_, inner: string) => {
    const rows: string[] = [];
    let n = 1;
    for (const m of inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
      rows.push(`${n++}. ${inlineHtmlToMarkdown(m[1]!).trim()}`);
    }
    return hold(rows.join('\n'));
  });

  // Unordered lists
  source = source.replace(/<ul\b[^>]*>([\s\S]*?)<\/ul>/gi, (_, inner: string) => {
    const rows: string[] = [];
    for (const m of inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
      rows.push(`- ${inlineHtmlToMarkdown(m[1]!).trim()}`);
    }
    return hold(rows.join('\n'));
  });

  // Blockquotes
  source = source.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner: string) => {
    const lines = inlineHtmlToMarkdown(inner.replace(/<\/p>\s*<p[^>]*>/gi, '\n')).trim().split('\n');
    return hold(lines.map((l) => `> ${l}`).join('\n'));
  });

  // Headings
  source = source.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level: string, inner: string) => {
    return hold(`${'#'.repeat(Number(level))} ${inlineHtmlToMarkdown(inner).trim()}`);
  });

  // Horizontal rules
  source = source.replace(/<hr\b[^>]*\/?>/gi, () => hold('---'));

  // Tables
  source = source.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_, inner: string) => {
    const rows: string[][] = [];
    for (const tr of inner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells: string[] = [];
      for (const cell of tr[1]!.matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)) {
        cells.push(inlineHtmlToMarkdown(cell[1]!).trim().replace(/\n+/g, ' '));
      }
      if (cells.length) rows.push(cells);
    }
    if (!rows.length) return '';
    const head = `| ${rows[0]!.join(' | ')} |`;
    const sep = `| ${rows[0]!.map(() => '---').join(' | ')} |`;
    const rest = rows.slice(1).map((r) => `| ${r.join(' | ')} |`);
    return hold([head, sep, ...rest].join('\n'));
  });

  // Paragraphs & divs
  source = source.replace(/<(?:p|div)\b[^>]*>([\s\S]*?)<\/(?:p|div)>/gi, (_, inner: string) => {
    const md = inlineHtmlToMarkdown(inner).trim();
    return md ? `\n\n${md}\n\n` : '\n\n';
  });

  // Remaining inline text
  source = inlineHtmlToMarkdown(source);

  // Restore tokens
  source = source.replace(/\u0000HYPER_BLOCK_(\d+)\u0000/g, (_, idx: string) => tokens[Number(idx)] ?? '');

  return source
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---- Fingerprints & the plain-text mirror ----------------------------------------------

/** Fast, stable 53-bit string hash (cyrb53) for change detection. Not for security. */
export function hyperDocumentHash(value: string): string {
  let h1 = 0xdeadbeef ^ value.length;
  let h2 = 0x41c6ce57 ^ value.length;
  for (let i = 0; i < value.length; i++) {
    const ch = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${value.length.toString(36)}.${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}`;
}

/** Identifies one stored version of a page's content; equal payloads always share a fingerprint. */
export function hyperDocumentFingerprint(payload: HyperDocumentPayload): string {
  return hyperDocumentHash(
    JSON.stringify([payload.version, payload.mode, payload.markdownView, payload.markdown, payload.html, payload.openui]),
  );
}

export const HYPER_DOCUMENT_MIRROR_MAX = 16_000;

/**
 * The text kept in the document's mirror paragraph, which GetDocumentText, search, native export and
 * other clients read. It keeps the page's structure as Markdown: a Markdown page's mirror is its source
 * (cut at HYPER_DOCUMENT_MIRROR_MAX, so it is always a prefix of the source and an edit made to it in
 * another editor maps straight back); an HTML page's mirror is its Markdown conversion; an interactive
 * page's mirror is the text it shows. Exporting a page as HTML or Markdown through the native document
 * conversion therefore exports this projection, not the page's own HTML or OpenUI source; the export
 * menu does not offer a HyperDocument-specific export yet.
 */
export function hyperDocumentMirrorText(payload: HyperDocumentPayload): string {
  const fromMode = (mode: HyperDocumentMode): string => {
    switch (mode) {
      case 'markdown':
      case 'richtext':
        return payload.markdown.trim() ? payload.markdown : '';
      case 'html':
        return hyperHtmlToMarkdown(
          payload.html.replace(/<(script|style|head|template)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ''),
        );
      case 'interactive':
        return extractOpenUiPlainText(payload.openui);
    }
  };
  const primary = fromMode(payload.mode);
  if (primary) return primary.slice(0, HYPER_DOCUMENT_MIRROR_MAX);
  for (const fallback of HYPER_DOCUMENT_MODES) {
    if (fallback === payload.mode) continue;
    const text = fromMode(fallback);
    if (text) return text.slice(0, HYPER_DOCUMENT_MIRROR_MAX);
  }
  return '';
}

// ---- CRDT DocumentDataPB reading & writing ---------------------------------------------

interface DeltaOp {
  insert?: unknown;
  attributes?: Record<string, unknown>;
}

function readBlockDelta(doc: DocumentDataPB, block: BlockPB): DeltaOp[] {
  const externalId = block.oneOfExternalId.case === 'externalId' ? block.oneOfExternalId.value : '';
  const textRaw = externalId ? doc.meta?.textMap[externalId] : undefined;
  try {
    if (textRaw) {
      const parsed: unknown = JSON.parse(textRaw);
      if (Array.isArray(parsed)) return parsed as DeltaOp[];
    }
    if (block.data) {
      const data = JSON.parse(block.data) as { delta?: unknown };
      if (Array.isArray(data?.delta)) return data.delta as DeltaOp[];
    }
  } catch {
    // ignore malformed delta
  }
  return [];
}

function deltaPlainText(ops: DeltaOp[]): string {
  return ops.map((op) => (typeof op.insert === 'string' ? op.insert : '')).join('');
}

function deltaToMarkdown(ops: DeltaOp[]): string {
  return ops
    .map((op) => {
      if (typeof op.insert !== 'string') return '';
      let chunk = op.insert;
      const attrs = op.attributes;
      if (!attrs || !chunk) return chunk;
      if (attrs.code === true) chunk = `\`${chunk}\``;
      if (attrs.bold === true) chunk = `**${chunk}**`;
      if (attrs.italic === true) chunk = `*${chunk}*`;
      if (attrs.strikethrough === true) chunk = `~~${chunk}~~`;
      if (typeof attrs.href === 'string' && attrs.href) chunk = `[${chunk}](${attrs.href})`;
      return chunk;
    })
    .join('');
}

function parseBlockData(block: BlockPB): Record<string, unknown> {
  if (!block.data) return {};
  try {
    const parsed: unknown = JSON.parse(block.data);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

const childIds = (doc: DocumentDataPB, block: BlockPB) => doc.meta?.childrenMap[block.childrenId]?.children ?? [];
const LIST_BLOCKS = ['bulleted_list', 'numbered_list', 'todo_list'];

function blockMarkdownLines(doc: DocumentDataPB, blockId: string, depth: number, visited: Set<string>, lines: string[]) {
  if (visited.has(blockId)) return;
  visited.add(blockId);
  const block = doc.blocks[blockId];
  if (!block || block.ty === HYPER_DOCUMENT_STATE_BLOCK_TYPE) return;

  const data = parseBlockData(block);
  const text = deltaToMarkdown(readBlockDelta(doc, block));
  const indent = '  '.repeat(Math.max(0, depth));

  switch (block.ty) {
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(data.level) || 1));
      lines.push(`${'#'.repeat(level)} ${text}`);
      break;
    }
    case 'bulleted_list':
      lines.push(`${indent}- ${text}`);
      break;
    case 'numbered_list':
      lines.push(`${indent}1. ${text}`);
      break;
    case 'todo_list':
      lines.push(`${indent}- [${data.checked === true ? 'x' : ' '}] ${text}`);
      break;
    case 'quote':
      lines.push(`> ${text}`);
      break;
    case 'code': {
      const lang = typeof data.language === 'string' ? data.language : '';
      lines.push(`\`\`\`${lang}\n${text}\n\`\`\``);
      break;
    }
    case 'divider':
      lines.push('---');
      break;
    case 'image': {
      const url = typeof data.url === 'string' ? data.url : '';
      if (url) lines.push(`![](${url})`);
      break;
    }
    default:
      if (text) lines.push(text);
      break;
  }

  const nextDepth = LIST_BLOCKS.includes(block.ty) ? depth + 1 : depth;
  for (const childId of childIds(doc, block)) blockMarkdownLines(doc, childId, nextDepth, visited, lines);
}

/** Reconstructs Markdown from a legacy/standard Rust DocumentDataPB block tree (all top-level blocks, or `topLevelIds`). */
export function hyperDocumentBlocksToMarkdown(doc: DocumentDataPB, topLevelIds?: readonly string[]): string {
  const page = doc.blocks[doc.pageId];
  if (!page) return '';
  const lines: string[] = [];
  const visited = new Set<string>();
  for (const childId of topLevelIds ?? childIds(doc, page)) blockMarkdownLines(doc, childId, 0, visited, lines);
  return lines.join('\n\n').trim();
}

const REPRESENTABLE_BLOCKS = new Set(['paragraph', 'heading', 'bulleted_list', 'numbered_list', 'todo_list', 'quote', 'code', 'divider', 'image']);
const REPRESENTABLE_MARKS = new Set(['bold', 'italic', 'strikethrough', 'code', 'href']);

/** True when a block (and everything nested in it) converts to Markdown without losing content or meaning. */
function blockIsRepresentable(doc: DocumentDataPB, block: BlockPB, seen = new Set<string>()): boolean {
  if (seen.has(block.id)) return false;
  seen.add(block.id);
  if (!REPRESENTABLE_BLOCKS.has(block.ty)) return false;
  const data = parseBlockData(block);
  if (block.ty === 'image' && !(typeof data.url === 'string' && data.url)) return false;
  for (const op of readBlockDelta(doc, block)) {
    if (typeof op.insert !== 'string') return false;
    for (const [mark, value] of Object.entries(op.attributes ?? {})) {
      if (value !== null && value !== false && value !== undefined && !REPRESENTABLE_MARKS.has(mark)) return false;
    }
  }
  return childIds(doc, block).every((id) => {
    const child = doc.blocks[id];
    return Boolean(child) && blockIsRepresentable(doc, child!, seen);
  });
}

function blockPlainText(doc: DocumentDataPB, block: BlockPB, seen = new Set<string>()): string {
  if (seen.has(block.id)) return '';
  seen.add(block.id);
  const own = deltaPlainText(readBlockDelta(doc, block));
  const nested = childIds(doc, block)
    .map((id) => (doc.blocks[id] ? blockPlainText(doc, doc.blocks[id]!, seen) : ''))
    .filter(Boolean);
  return [own, ...nested].filter(Boolean).join('\n');
}

/** The canonical state block id for a page: every writer that adds HyperDocument state uses the same id. */
export function hyperDocumentStateBlockId(pageId: string): string {
  return `hdoc_${pageId}`;
}

/** The canonical mirror paragraph id for a page. */
export function hyperDocumentMirrorBlockId(pageId: string): string {
  return `hmirror_${pageId}`;
}

const isMirrorBlock = (block: BlockPB) => block.ty === 'paragraph' && parseBlockData(block).hyper_text_mirror === true;

interface HyperDocumentLayout {
  page: BlockPB | undefined;
  /** Every state block; duplicates come from older clients racing. The first one is the canonical one. */
  states: BlockPB[];
  mirrors: BlockPB[];
  /** Top-level blocks written by other editors (or a standard document's own blocks). */
  foreign: BlockPB[];
}

function documentLayout(doc: DocumentDataPB): HyperDocumentLayout {
  const page = doc.blocks[doc.pageId];
  const topLevel = page ? childIds(doc, page) : [];
  const order = new Map(topLevel.map((id, index) => [id, index]));
  const canonical = hyperDocumentStateBlockId(doc.pageId);
  const states = Object.values(doc.blocks)
    .filter((block) => block.ty === HYPER_DOCUMENT_STATE_BLOCK_TYPE)
    .sort((a, b) =>
      Number(b.id === canonical) - Number(a.id === canonical) ||
      (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  const mirrors: BlockPB[] = [];
  const foreign: BlockPB[] = [];
  for (const id of topLevel) {
    const block = doc.blocks[id];
    if (!block || block.ty === HYPER_DOCUMENT_STATE_BLOCK_TYPE) continue;
    if (isMirrorBlock(block)) mirrors.push(block);
    else foreign.push(block);
  }
  const canonicalMirror = hyperDocumentMirrorBlockId(doc.pageId);
  mirrors.sort((a, b) => Number(b.id === canonicalMirror) - Number(a.id === canonicalMirror));
  return { page, states, mirrors, foreign };
}

/** The state block a reader uses: the canonical id first, then the first in page order. */
export function findHyperDocumentStateBlock(doc: DocumentDataPB): BlockPB | undefined {
  return documentLayout(doc).states[0];
}

export interface HyperDocumentPreservedBlock {
  id: string;
  type: string;
  /** The block's text, for showing what is kept. */
  text: string;
}

export interface HyperDocumentRead {
  payload: HyperDocumentPayload;
  /**
   * hyperDocumentFingerprint(full): the version a draft is based on. It covers the complete content, so a change past
   * the HYPER_DOCUMENT_MAX_CONTENT cut of `payload` is a new version too.
   */
  fingerprint: string;
  /**
   * The complete content: equal to `payload` unless `clipped`. A standard page (or text other editors added) can
   * convert to more than HYPER_DOCUMENT_MAX_CONTENT characters; `payload` is cut there, `full` is not.
   */
  full: HyperDocumentPayload;
  /** `payload` holds only the first HYPER_DOCUMENT_MAX_CONTENT characters of a field of `full`. */
  clipped: boolean;
  /** The page has no HyperDocument state yet (a standard document); its blocks were converted. */
  legacy: boolean;
  /** The page's state was written by a newer or unknown HyperDocument version; it must not be overwritten. */
  unsupported: boolean;
  /** Another editor changed the mirror paragraph; its text was merged into `payload`. */
  importedMirrorEdit: boolean;
  /** Blocks another editor added (or a standard document's blocks) whose content is in `payload`. They are replaced on the next save. */
  importedBlockIds: string[];
  /** Blocks this editor cannot represent; every save keeps them untouched for the editors that can. */
  preservedBlocks: HyperDocumentPreservedBlock[];
}

/** Merges text another editor wrote into the mirror paragraph back into the page (uncut; readHyperDocument cuts). */
function importMirrorEdit(payload: HyperDocumentPayload, edited: string): HyperDocumentPayload {
  const expected = hyperDocumentMirrorText(payload);
  if (payload.mode === 'markdown' || payload.mode === 'richtext') {
    // A Markdown page's mirror is a prefix of its source, so the edit maps back exactly.
    const markdown = payload.markdown.startsWith(expected) ? edited + payload.markdown.slice(expected.length) : edited;
    return { ...payload, markdown };
  }
  // HTML and interactive sources cannot be rebuilt from text: show the edited text as Markdown and keep
  // the HTML/OpenUI source untouched in its own mode.
  return { ...payload, mode: 'markdown', markdownView: 'rendered', markdown: edited };
}

/** The payload cut to what one page holds. */
function clipPayload(payload: HyperDocumentPayload): HyperDocumentPayload {
  const cut = (text: string) => text.slice(0, HYPER_DOCUMENT_MAX_CONTENT);
  return { ...payload, markdown: cut(payload.markdown), html: cut(payload.html), openui: cut(payload.openui) };
}

/** The complete plain text of a block and everything nested in it (preservedBlocks hold a short excerpt). */
export function hyperDocumentBlockText(doc: DocumentDataPB, blockId: string): string {
  const block = doc.blocks[blockId];
  return block ? blockPlainText(doc, block) : '';
}

/**
 * Reads a page from a Rust CRDT DocumentDataPB. Standard documents are converted to Markdown; blocks that
 * cannot be represented are reported as preserved; edits other editors made to the mirror paragraph or
 * blocks they added are merged in, so no writer ever saves over them unseen.
 */
export function readHyperDocument(
  doc: DocumentDataPB,
  viewExtra?: { mode?: HyperDocumentMode; markdownView?: HyperDocumentMarkdownView } | null,
): HyperDocumentRead {
  const layout = documentLayout(doc);
  let stored: HyperDocumentPayload | null = null;
  for (const state of layout.states) {
    const parsed = HyperDocumentPayloadSchema.safeParse(parseBlockData(state));
    if (parsed.success) {
      stored = parsed.data;
      break;
    }
  }
  const unsupported = !stored && layout.states.length > 0;
  const preservedBlocks: HyperDocumentPreservedBlock[] = [];
  const importable: BlockPB[] = [];
  // Without valid state, the mirror paragraphs are ordinary text of the page.
  const candidates = stored ? layout.foreign : [...layout.mirrors, ...layout.foreign];
  const ordered = layout.page ? childIds(doc, layout.page).map((id) => candidates.find((block) => block.id === id)).filter((block): block is BlockPB => Boolean(block)) : [];
  for (const block of ordered) {
    // Interactive pages have no place for loose blocks, so they are kept as they are.
    if (blockIsRepresentable(doc, block) && !(stored && stored.mode === 'interactive')) importable.push(block);
    else preservedBlocks.push({ id: block.id, type: block.ty, text: blockPlainText(doc, block).slice(0, 500) });
  }
  const importedMarkdown = hyperDocumentBlocksToMarkdown(doc, importable.map((block) => block.id));

  let payload: HyperDocumentPayload;
  let importedMirrorEdit = false;
  if (stored) {
    payload = stored;
    const mirror = layout.mirrors[0];
    if (mirror) {
      const storedHash = parseBlockData(mirror).hyper_mirror_hash;
      const actual = deltaPlainText(readBlockDelta(doc, mirror));
      if (typeof storedHash === 'string' && storedHash !== hyperDocumentHash(actual)) {
        payload = importMirrorEdit(payload, actual);
        importedMirrorEdit = true;
      }
    }
    if (importedMarkdown) {
      payload =
        payload.mode === 'html'
          ? { ...payload, html: `${payload.html.trimEnd()}\n${hyperMarkdownToHtml(importedMarkdown)}` }
          : { ...payload, markdown: [payload.markdown.trimEnd(), importedMarkdown].filter(Boolean).join('\n\n') };
    }
  } else {
    // Existing pages open as readable text; a new empty page starts in the plain editor. The conversion is set after
    // parsing, so a standard page longer than one HyperDocument page is kept whole in `full`.
    payload = {
      ...hyperDocumentDefaultPayload(viewExtra?.mode ?? 'markdown', {
        markdownView: viewExtra?.markdownView ?? (importedMarkdown ? 'rendered' : 'plain'),
      }),
      markdown: importedMarkdown,
    };
  }

  const shown = clipPayload(payload);
  const clipped = !hyperDocumentPayloadsEqual(shown, payload);
  return {
    payload: shown,
    fingerprint: hyperDocumentFingerprint(payload),
    full: clipped ? payload : shown,
    clipped,
    legacy: !stored && !unsupported,
    unsupported,
    importedMirrorEdit,
    importedBlockIds: importable.map((block) => block.id),
    preservedBlocks,
  };
}

/** Reads HyperDocumentPayload from a Rust CRDT DocumentDataPB (with automatic migration of legacy docs). */
export function readHyperDocumentFromData(
  doc: DocumentDataPB,
  viewExtra?: { mode?: HyperDocumentMode; markdownView?: HyperDocumentMarkdownView } | null,
): HyperDocumentPayload {
  return readHyperDocument(doc, viewExtra).payload;
}

let fallbackCounter = 0;
function makeId(prefix: string): string {
  const uuid = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID?.();
  if (uuid) return `${prefix}_${uuid.replace(/-/g, '').slice(0, 12)}`;
  fallbackCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${fallbackCounter.toString(36)}`;
}

const mirrorData = (text: string) => JSON.stringify({ hyper_text_mirror: true, hyper_mirror_hash: hyperDocumentHash(text) });

/** Builds a complete initial DocumentDataPB for CreateView / CreateDocument (zero Rust schema changes). */
export function buildHyperDocumentInitialData(
  payload: HyperDocumentPayload,
  genId: (prefix: string) => string = makeId,
): DocumentDataPB {
  const clean = HyperDocumentPayloadSchema.parse(payload);
  const pageId = genId('page');
  const pageChildrenId = genId('children');
  const stateId = hyperDocumentStateBlockId(pageId);
  const stateChildrenId = `${stateId}_children`;
  const mirrorId = hyperDocumentMirrorBlockId(pageId);
  const mirrorChildrenId = `${mirrorId}_children`;
  const textId = genId('text');
  const mirrorText = hyperDocumentMirrorText(clean);

  return create(DocumentDataPBSchema, {
    pageId,
    blocks: {
      [pageId]: {
        id: pageId,
        ty: 'page',
        data: '{}',
        parentId: '',
        childrenId: pageChildrenId,
      },
      [stateId]: {
        id: stateId,
        ty: HYPER_DOCUMENT_STATE_BLOCK_TYPE,
        data: JSON.stringify(clean),
        parentId: pageId,
        childrenId: stateChildrenId,
      },
      [mirrorId]: {
        id: mirrorId,
        ty: 'paragraph',
        data: mirrorData(mirrorText),
        parentId: pageId,
        childrenId: mirrorChildrenId,
        oneOfExternalId: { case: 'externalId', value: textId },
        oneOfExternalType: { case: 'externalType', value: 'text' },
      },
    },
    meta: {
      childrenMap: {
        [pageChildrenId]: { children: [stateId, mirrorId] },
        [stateChildrenId]: { children: [] },
        [mirrorChildrenId]: { children: [] },
      },
      textMap: {
        [textId]: JSON.stringify([{ insert: mirrorText }]),
      },
    },
  });
}

export interface HyperDocumentTextCreation {
  textId: string;
  delta: string;
}

export interface HyperDocumentWritePlan {
  textsToCreate: HyperDocumentTextCreation[];
  actions: BlockActionPB[];
  stateBlockId: string;
  mirrorBlockId: string | null;
  hasChanges: boolean;
}

function blockAction(
  action: BlockActionTypePB,
  block: MessageInitShape<typeof BlockPBSchema>,
  parentId: string,
  prevId?: string,
): BlockActionPB {
  return create(BlockActionPBSchema, {
    action,
    payload: {
      oneOfBlock: { case: 'block', value: create(BlockPBSchema, block) },
      oneOfParentId: { case: 'parentId', value: parentId },
      ...(prevId ? { oneOfPrevId: { case: 'prevId' as const, value: prevId } } : {}),
    },
  });
}

/**
 * Computes the Rust CRDT operations (`CreateText` + one `ApplyAction`) that persist `nextPayload` onto
 * `currentDoc` with a searchable mirror paragraph.
 *
 * The core applies the actions in one transaction but keeps the ones before a failing action, so the plan is
 * ordered to be safe for a writer working from a stale snapshot: the actions that fail when another writer got
 * there first (inserting the canonical state block, deleting blocks that were already replaced) come before
 * anything else, so a stale plan fails without committing. Block ids are canonical per page, so two writers
 * converge on one state block and one mirror. Blocks the editor cannot represent are never touched.
 */
export function buildHyperDocumentWritePlan(
  currentDoc: DocumentDataPB,
  nextPayload: HyperDocumentPayload,
  genId: (prefix: string) => string = makeId,
): HyperDocumentWritePlan {
  const clean = HyperDocumentPayloadSchema.parse(nextPayload);
  const read = readHyperDocument(currentDoc);
  const layout = documentLayout(currentDoc);
  const pageId = currentDoc.pageId;

  if (!layout.page) {
    throw new Error('Document has no root page block.');
  }
  if (read.unsupported) {
    throw new Error('This page was saved by a newer version of HyperTask. Update HyperTask to edit it.');
  }

  const actions: BlockActionPB[] = [];
  const textsToCreate: HyperDocumentTextCreation[] = [];
  const serializedState = JSON.stringify(clean);
  const existingState = layout.states[0];
  const stateBlockId = existingState?.id ?? hyperDocumentStateBlockId(pageId);

  // 1. A page without state gains the canonical state block; a second writer's insert fails here, before any change.
  if (!existingState) {
    actions.push(
      blockAction(BlockActionTypePB.Insert, {
        id: stateBlockId,
        ty: HYPER_DOCUMENT_STATE_BLOCK_TYPE,
        data: serializedState,
        parentId: pageId,
        childrenId: `${stateBlockId}_children`,
      }, pageId),
    );
  }

  // 2. Blocks whose content was read into the page are replaced by it.
  const imported = new Set(read.importedBlockIds);
  for (const block of [...layout.mirrors, ...layout.foreign]) {
    if (!imported.has(block.id)) continue;
    actions.push(blockAction(BlockActionTypePB.Delete, block, block.parentId || pageId));
  }

  // 3. One mirror paragraph with the page's text and the hash of what was written, so an edit made by another editor is detectable.
  const nextMirrorText = hyperDocumentMirrorText(clean);
  const currentMirror = existingState ? layout.mirrors[0] : undefined;
  const mirrorCurrent =
    existingState !== undefined &&
    layout.mirrors.length === 1 &&
    currentMirror !== undefined &&
    deltaPlainText(readBlockDelta(currentDoc, currentMirror)) === nextMirrorText &&
    parseBlockData(currentMirror).hyper_mirror_hash === hyperDocumentHash(nextMirrorText);
  let mirrorBlockId: string | null = currentMirror?.id ?? null;
  if (!mirrorCurrent) {
    if (existingState) {
      for (const mirror of layout.mirrors) {
        actions.push(blockAction(BlockActionTypePB.Delete, mirror, mirror.parentId || pageId));
      }
    }
    mirrorBlockId = hyperDocumentMirrorBlockId(pageId);
    const textId = genId('text');
    textsToCreate.push({ textId, delta: JSON.stringify([{ insert: nextMirrorText }]) });
    actions.push(
      blockAction(BlockActionTypePB.Insert, {
        id: mirrorBlockId,
        ty: 'paragraph',
        data: mirrorData(nextMirrorText),
        parentId: pageId,
        childrenId: `${mirrorBlockId}_children`,
        oneOfExternalId: { case: 'externalId', value: textId },
        oneOfExternalType: { case: 'externalType', value: 'text' },
      }, pageId, stateBlockId),
    );
  }

  // 4. The page's state.
  if (existingState && existingState.data !== serializedState) {
    actions.push(
      blockAction(BlockActionTypePB.Update, {
        id: existingState.id,
        ty: HYPER_DOCUMENT_STATE_BLOCK_TYPE,
        data: serializedState,
        parentId: existingState.parentId || pageId,
        childrenId: existingState.childrenId,
        oneOfExternalId: existingState.oneOfExternalId,
        oneOfExternalType: existingState.oneOfExternalType,
      }, existingState.parentId || pageId),
    );
  }

  // 5. Duplicate state blocks left by older clients are cleaned up last; failing here leaves the page consistent.
  for (const duplicate of layout.states.slice(1)) {
    actions.push(blockAction(BlockActionTypePB.Delete, duplicate, duplicate.parentId || pageId));
  }

  return {
    textsToCreate,
    actions,
    stateBlockId,
    mirrorBlockId,
    hasChanges: actions.length > 0,
  };
}
