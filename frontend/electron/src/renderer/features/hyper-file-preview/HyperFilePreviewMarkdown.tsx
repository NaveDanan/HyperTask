import { memo, useMemo, useRef } from 'react';
import { useTr } from '@/i18n';
import { HyperMarkdown } from '@/features/hyper-openbot/transcript/HyperMarkdown';
import { HyperFilePreviewNotice } from './HyperFilePreviewChrome';
import { hyperMaskMarkdownFrontmatter } from './HyperMarkdownFrontmatter';
import { useHyperPreviewScroll } from './HyperFilePreviewScroll';

/** Rendered Markdown is not virtualised; past this many bytes (as UTF-8, like the file) the rendered view shows the start and the source view has the rest. */
export const HYPER_FILE_PREVIEW_MARKDOWN_BYTES = 1024 * 1024;

/** The length of the longest start of `text` that is at most `limit` bytes in UTF-8, never splitting a surrogate pair. */
function utf8Prefix(text: string, limit: number) {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    const pair = code >= 0xd800 && code <= 0xdbff && index + 1 < text.length;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : pair ? 4 : 3;
    if (bytes > limit) return index;
    if (pair) index++;
  }
  return text.length;
}

/** The rendered part of a Markdown file: at most `limit` UTF-8 bytes, cut at the end of a line. */
export function hyperRenderedMarkdown(text: string, limit = HYPER_FILE_PREVIEW_MARKDOWN_BYTES) {
  // A UTF-16 unit is at most 3 bytes, so a short text needs no count.
  const fits = text.length * 3 <= limit ? text.length : utf8Prefix(text, limit);
  if (fits === text.length) return { text, truncated: false };
  const end = text.lastIndexOf('\n', fits);
  return { text: text.slice(0, end > 0 ? end : fits), truncated: true };
}

/**
 * A Markdown file rendered: a leading YAML frontmatter block is hidden, '#…' links scroll to their heading inside the
 * preview, text can be selected, and the scroll position is kept per tab.
 */
// Memoised: parsing a large file takes seconds, and the panel re-renders on every chat update.
export default memo(function HyperFilePreviewMarkdown({ text, label, positionKey }: { text: string; label: string; positionKey?: string }) {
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
});
