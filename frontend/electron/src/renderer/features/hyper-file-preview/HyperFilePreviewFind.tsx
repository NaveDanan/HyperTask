import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { useI18nStore, useTr } from '@/i18n';
import { HyperFilePreviewAction } from './HyperFilePreviewChrome';

/** At most this many matches are found; the count then reads "10,000+". */
export const HYPER_FIND_MAX_MATCHES = 10_000;

/** The CSS highlight names (see HyperFilePreview.css). Only one preview shows at a time, so they are shared. */
export const HYPER_FIND_HIGHLIGHT = 'hyper-preview-find';
export const HYPER_FIND_HIGHLIGHT_CURRENT = 'hyper-preview-find-current';

/**
 * Ctrl+F (Cmd+F on macOS). Matched by the physical key as well as the character, so it also works
 * with a Hebrew layout, where the F key types "כ".
 */
export function hyperIsFindShortcut(event: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'key' | 'code'>) {
  return (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && (event.code === 'KeyF' || event.key.toLowerCase() === 'f');
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Where `query` occurs in `text`, ignoring case, as [start, end) offsets in order. */
export function hyperFindMatches(text: string, query: string, limit = HYPER_FIND_MAX_MATCHES) {
  const starts: number[] = [];
  const ends: number[] = [];
  if (!query) return { starts, ends, capped: false };
  const pattern = new RegExp(escapeRegExp(query), 'giu');
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (starts.length === limit) return { starts, ends, capped: true };
    starts.push(match.index);
    ends.push(match.index + match[0].length);
    if (match[0].length === 0) pattern.lastIndex++;
  }
  return { starts, ends, capped: false };
}

/** The first match index whose start is at or after `offset`. */
export function hyperFirstMatchFrom(starts: readonly number[], offset: number) {
  let low = 0;
  let high = starts.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (starts[middle]! < offset) low = middle + 1;
    else high = middle;
  }
  return low;
}

type HighlightRegistry = { set(name: string, value: unknown): void; delete(name: string): void };
type HighlightConstructor = new (...ranges: Range[]) => unknown;

/** Paints the matches with the CSS Custom Highlight API, which leaves the DOM (and the selection) alone. */
export function hyperPaintFind(all: readonly Range[], current: Range | null) {
  const registry = (globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined)?.highlights;
  const Highlight = (globalThis as { Highlight?: HighlightConstructor }).Highlight;
  if (!registry || !Highlight) return;
  if (all.length) registry.set(HYPER_FIND_HIGHLIGHT, new Highlight(...all));
  else registry.delete(HYPER_FIND_HIGHLIGHT);
  if (current) registry.set(HYPER_FIND_HIGHLIGHT_CURRENT, new Highlight(current));
  else registry.delete(HYPER_FIND_HIGHLIGHT_CURRENT);
}

/** A DOM range over [start, end) of the text inside `element`, walking its text nodes. */
export function hyperTextRanges(element: Node, spans: readonly (readonly [number, number])[]) {
  const ranges: (Range | null)[] = spans.map(() => null);
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let seen = 0;
  let index = 0;
  let range: Range | null = null;
  for (let node = walker.nextNode(); node && index < spans.length; node = walker.nextNode()) {
    const length = node.nodeValue?.length ?? 0;
    // A node can start and end several spans; each span starts no earlier than the one before.
    while (index < spans.length) {
      const [start, end] = spans[index]!;
      if (!range) {
        if (start > seen + length) break;
        range = document.createRange();
        range.setStart(node, start - seen);
      }
      if (end > seen + length) break;
      range.setEnd(node, end - seen);
      ranges[index++] = range;
      range = null;
    }
    seen += length;
  }
  return ranges;
}

/** The find field above a preview: the query, "3/12", previous, next and close. */
export function HyperFilePreviewFindBar(props: {
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly query: string;
  readonly onQuery: (query: string) => void;
  readonly total: number;
  readonly capped: boolean;
  /** The current match, or -1 before one is chosen. */
  readonly current: number;
  readonly onStep: (direction: 1 | -1) => void;
  readonly onClose: () => void;
}) {
  const { tr } = useTr();
  const locale = useI18nStore(state => state.locale);
  const count = (value: number) => value.toLocaleString(locale);
  const total = props.capped ? tr('hyperBots.preview.findMany', { namedArgs: { count: count(props.total) } }) : count(props.total);
  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      props.onStep(event.shiftKey ? -1 : 1);
    } else if (event.key === 'Escape') {
      // Closing the find field is all Escape does here; the panel stays.
      event.preventDefault();
      event.stopPropagation();
      props.onClose();
    }
  };
  return <div className="hfp-find" role="search">
    <input
      ref={props.inputRef}
      type="text"
      role="searchbox"
      dir="auto"
      aria-label={tr('hyperBots.preview.findInFile')}
      placeholder={tr('hyperBots.preview.findInFile')}
      className="hfp-find__input"
      value={props.query}
      onChange={event => props.onQuery(event.target.value)}
      onKeyDown={onKeyDown}
    />
    {props.query && <span role="status" className="hfp-find__count">
      {props.total ? <bdi dir="ltr">{`${count(props.current + 1)}/${total}`}</bdi> : tr('hyperBots.preview.findNone')}
    </span>}
    <HyperFilePreviewAction label={tr('hyperBots.preview.findPrevious')} disabled={!props.total} onPress={() => props.onStep(-1)}><ChevronUp className="size-3.5" /></HyperFilePreviewAction>
    <HyperFilePreviewAction label={tr('hyperBots.preview.findNext')} disabled={!props.total} onPress={() => props.onStep(1)}><ChevronDown className="size-3.5" /></HyperFilePreviewAction>
    <HyperFilePreviewAction label={tr('hyperBots.preview.findClose')} onPress={props.onClose}><X className="size-3.5" /></HyperFilePreviewAction>
  </div>;
}
