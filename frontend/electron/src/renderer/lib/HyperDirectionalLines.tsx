import type { ReactNode } from 'react';
import { textLineDirections } from './HyperTextDirection';

/**
 * Plain text shown line by line, each line in its own direction (textLineDirections), so a Hebrew line that opens with
 * an English word still starts on the right and an English line in a Hebrew message stays left to right. Rendering
 * only: the text itself is never changed, and selecting it copies the same lines. `render` draws one line's content
 * (mention chips, for example).
 */
export function HyperDirectionalLines({ text, render }: { text: string; render?: (line: string) => ReactNode }) {
  return <>{textLineDirections(text).map(({ line, dir }, index) =>
    <span key={index} data-hyper-line="" dir={dir ?? 'auto'} style={{ display: 'block', textAlign: 'start', unicodeBidi: dir ? 'isolate' : 'plaintext' }}>
      {line ? render ? render(line) : line : <br />}
    </span>)}</>;
}
