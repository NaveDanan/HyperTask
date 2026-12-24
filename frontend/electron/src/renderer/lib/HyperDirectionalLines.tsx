import { Fragment, type ReactNode } from 'react';
import { textDirection, textIsolatedRanges, textLineDirections } from './HyperTextDirection';

/**
 * Text in styled segments (bold, for example) with each quoted value, code span and side of an arrow in its own bidi
 * isolate (textIsolatedRanges) when it mixes Hebrew or Arabic with numbers or English, so a value keeps the order it was
 * written in, also when styling starts or ends inside the quotes. The isolates add no characters: selecting the text
 * copies it unchanged. `draw` shows one piece of a segment.
 */
export function hyperIsolatedSegments<Style>(segments: { text: string; style: Style }[], draw: (text: string, style: Style) => ReactNode): ReactNode[] {
  const text = segments.map(segment => segment.text).join('');
  const ranges = textIsolatedRanges(text);
  const pieces: { text: string; style: Style; start: number; end: number }[] = [];
  let offset = 0;
  for (const segment of segments) {
    const start = offset, end = offset + segment.text.length;
    const cuts = [start, ...ranges.flat().filter(at => at > start && at < end), end];
    for (let cut = 0; cut + 1 < cuts.length; cut += 1)
      if (cuts[cut + 1]! > cuts[cut]!) pieces.push({ text: text.slice(cuts[cut], cuts[cut + 1]), style: segment.style, start: cuts[cut]!, end: cuts[cut + 1]! });
    offset = end;
  }
  const out: ReactNode[] = [];
  let next = 0;
  for (let index = 0; index < pieces.length;) {
    while (next < ranges.length && ranges[next]![1] <= pieces[index]!.start) next += 1;
    const range = ranges[next];
    if (range && pieces[index]!.start >= range[0]) {
      const group: ReactNode[] = [];
      for (; index < pieces.length && pieces[index]!.end <= range[1]; index += 1) group.push(<Fragment key={index}>{draw(pieces[index]!.text, pieces[index]!.style)}</Fragment>);
      out.push(<bdi key={'i' + range[0]} data-hyper-isolate="" dir={textDirection(text.slice(range[0], range[1])) ?? 'auto'}>{group}</bdi>);
    } else {
      out.push(<Fragment key={index}>{draw(pieces[index]!.text, pieces[index]!.style)}</Fragment>);
      index += 1;
    }
  }
  return out;
}

/** One line of plain text with its quoted values isolated (hyperIsolatedSegments); `render` draws one piece (mention chips, for example). */
export function HyperIsolatedText({ text, render }: { text: string; render?: (text: string) => ReactNode }) {
  return <>{hyperIsolatedSegments([{ text, style: null }], piece => render ? render(piece) : piece)}</>;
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
