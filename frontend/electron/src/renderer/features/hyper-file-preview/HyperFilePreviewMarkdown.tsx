import { useMemo, useRef } from 'react';
import { useTr } from '@/i18n';
import { HyperMarkdown } from '@/features/hyper-openbot/transcript/HyperMarkdown';
import { HyperFilePreviewNotice } from './HyperFilePreviewChrome';
import { hyperMaskMarkdownFrontmatter } from './HyperMarkdownFrontmatter';
import { useHyperPreviewScroll } from './HyperFilePreviewScroll';

/** Rendered Markdown is not virtualised; past this much text the rendered view shows the start and the source view has the rest. */
export const HYPER_FILE_PREVIEW_MARKDOWN_CHARS = 1024 * 1024;

/** The rendered part of a Markdown file: at most `limit` characters, cut at the end of a line. */
export function hyperRenderedMarkdown(text: string, limit = HYPER_FILE_PREVIEW_MARKDOWN_CHARS) {
  if (text.length <= limit) return { text, truncated: false };
  const end = text.lastIndexOf('\n', limit);
  return { text: text.slice(0, end > 0 ? end : limit), truncated: true };
}

/**
 * A Markdown file rendered: a leading YAML frontmatter block is hidden, '#…' links scroll to their heading inside the
 * preview, text can be selected, and the scroll position is kept per tab.
 */
export default function HyperFilePreviewMarkdown({ text, label, positionKey }: { text: string; label: string; positionKey?: string }) {
  const { tr } = useTr();
  const scroll = useRef<HTMLDivElement>(null);
  const shown = useMemo(() => hyperRenderedMarkdown(text), [text]);
  const content = useMemo(() => hyperMaskMarkdownFrontmatter(shown.text), [shown]);
  useHyperPreviewScroll(scroll, positionKey && positionKey + ':markdown');
  return <>
    {shown.truncated && <HyperFilePreviewNotice>{tr('hyperBots.preview.markdownTruncated')}</HyperFilePreviewNotice>}
    <div ref={scroll} className="hfp-scroll" role="region" aria-label={label} tabIndex={0}>
      <HyperMarkdown content={content} directional fragmentLinks className="hfp-markdown" />
    </div>
  </>;
}
