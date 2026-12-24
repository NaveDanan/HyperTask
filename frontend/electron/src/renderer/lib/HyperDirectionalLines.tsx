import { Fragment, type ReactNode } from 'react';
import { textDirection, textIsolatedSpans, textLineDirections } from './HyperTextDirection';

/**
 * Text with each quoted value, code span and side of an arrow in its own bidi isolate (textIsolatedSpans) when it mixes
 * Hebrew or Arabic with numbers or English, so a value keeps the order it was written in. The isolates add no
 * characters: selecting the text copies it unchanged. `context` is the line or block the text sits in; `render` draws
 * one piece's content (mention chips, for example).
 */
export function HyperIsolatedText({ text, context, render }: { text: string; context?: string; render?: (text: string) => ReactNode }) {
  return <>{textIsolatedSpans(text, context).map((span, index) => span.isolate
    ? <bdi key={index} data-hyper-isolate="" dir={textDirection(span.text) ?? 'auto'}>{render ? render(span.text) : span.text}</bdi>
    : <Fragment key={index}>{render ? render(span.text) : span.text}</Fragment>)}</>;
}

/**
 * Plain text shown line by line, each line in its own direction (textLineDirections), so a Hebrew line that opens with
 * an English word still starts on the right and an English line in a Hebrew message stays left to right. Rendering
 * only: the text itself is never changed, and selecting it copies the same lines. Each line keeps its quoted values in
 * their own order (HyperIsolatedText) unless `isolate` is false; `render` draws one piece of a line, or the whole line
 * without isolation.
 */
export function HyperDirectionalLines({ text, render, isolate = true }: { text: string; render?: (line: string) => ReactNode; isolate?: boolean }) {
  return <>{textLineDirections(text).map(({ line, dir }, index) =>
    <span key={index} data-hyper-line="" dir={dir ?? 'auto'} style={{ display: 'block', textAlign: 'start', unicodeBidi: dir ? 'isolate' : 'plaintext' }}>
      {line ? isolate ? <HyperIsolatedText text={line} render={render} /> : render ? render(line) : line : <br />}
    </span>)}</>;
}
