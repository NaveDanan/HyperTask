import { useMemo, useRef } from 'react';
import { HyperMarkdown } from '@/features/hyper-openbot/transcript/HyperMarkdown';
import { hyperMaskMarkdownFrontmatter } from './HyperMarkdownFrontmatter';
import { useHyperPreviewScroll } from './HyperFilePreviewScroll';

/**
 * A Markdown file rendered: a leading YAML frontmatter block is hidden, '#…' links scroll to their heading inside the
 * preview, text can be selected, and the scroll position is kept per tab.
 */
export default function HyperFilePreviewMarkdown({ text, label, positionKey }: { text: string; label: string; positionKey?: string }) {
  const scroll = useRef<HTMLDivElement>(null);
  const content = useMemo(() => hyperMaskMarkdownFrontmatter(text), [text]);
  useHyperPreviewScroll(scroll, positionKey && positionKey + ':markdown');
  return <div ref={scroll} className="hfp-scroll" role="region" aria-label={label} tabIndex={0}>
    <HyperMarkdown content={content} directional fragmentLinks className="hfp-markdown" />
  </div>;
}
