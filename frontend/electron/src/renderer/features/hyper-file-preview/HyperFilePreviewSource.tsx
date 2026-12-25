// Selection and copy across virtualised rows follow t3code (apps/web/src/components/files/ReadOnlySourcePreview.tsx), Copyright (c) 2026 T3 Tools Inc., MIT License. See NOTICE.md.
import { memo, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type CSSProperties, type DragEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { measureElement, observeElementRect, useVirtualizer } from '@tanstack/react-virtual';
import type { BundledLanguage, ThemedToken } from 'shiki';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useI18nStore, useTr } from '@/i18n';
import { cn } from '@/lib/utils';
import { HyperFilePreviewAction } from './HyperFilePreviewChrome';
import { HyperFilePreviewFindBar, hyperFindMatches, hyperFirstMatchFrom, hyperIsFindShortcut, hyperPaintFind, hyperTextRanges } from './HyperFilePreviewFind';
import { useHyperPreviewScroll } from './HyperFilePreviewScroll';
import { HyperFilePreviewSelection, hyperLineAt, hyperLineStarts } from './HyperFilePreviewSelection';

/** Tokenising more than this on the page's thread can stall the app; larger files show plain lines. */
export const HYPER_FILE_PREVIEW_HIGHLIGHT_BYTES = 200_000;
/** A longer line stays plain: tokenising one grows about quadratically (a 50,000-character base64 value in YAML took 8 s). */
export const HYPER_FILE_PREVIEW_HIGHLIGHT_LINE = 2_000;
/**
 * A row draws at most this much of its line, and is no wider. Laying out one line of a megabyte (minified JSON, a
 * one-line export) blocks the window for seconds, worse when wrapped or right to left. Copy and Save take the whole line.
 */
const MAX_LINE_CH = 10_000;

/** The start of a line a row draws, never splitting a surrogate pair. */
function cutLine(text: string) {
  return text.slice(0, MAX_LINE_CH - (/[\uD800-\uDBFF]/.test(text[MAX_LINE_CH - 1]!) ? 1 : 0));
}

/** The highlighted tokens of a cut line, ending where its drawn text ends. */
function cutTokens(tokens: readonly ThemedToken[], length: number) {
  const kept: ThemedToken[] = [];
  let seen = 0;
  for (const token of tokens) {
    if (seen >= length) break;
    kept.push(seen + token.content.length <= length ? token : { ...token, content: token.content.slice(0, length - seen) });
    seen += token.content.length;
  }
  return kept;
}
/** Rows measured on earlier visits, by tab and view: an estimate in their place would land a kept scroll position lines away. */
const measuredRows = new Map<string, Map<number, number>>();
const MAX_MEASURED = 20;

/** The virtualizer keeps only sizes that differ from the estimate, so the earlier ones are merged in. Rows are keyed by index. */
function keepMeasured(key: string, sizes: Map<number, number>) {
  const merged = new Map([...(measuredRows.get(key) ?? []), ...sizes]);
  measuredRows.delete(key);
  measuredRows.set(key, merged);
  while (measuredRows.size > MAX_MEASURED) measuredRows.delete(measuredRows.keys().next().value!);
}

const ALIASES: Record<string, string> = { h: 'c', cc: 'cpp', hpp: 'cpp', htm: 'html', mjs: 'js', cjs: 'js', mts: 'ts', cts: 'ts', jsonl: 'json', ndjson: 'json', jsonc: 'jsonc', conf: 'ini', config: 'ini', env: 'dotenv', kts: 'kotlin', pyi: 'python', gql: 'graphql', bat: 'batch', cmd: 'batch' };
/** Prose is shown per line in its own direction; code reads left to right. */
const PROSE = new Set(['', 'txt', 'log', 'md', 'markdown', 'mdown', 'mkd', 'mdx', 'csv', 'tsv', 'rtf']);

export function hyperFilePreviewLanguage(name: string) {
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  return { extension, language: ALIASES[extension] ?? extension, prose: PROSE.has(extension) };
}

type Tokens = ThemedToken[][];
const highlighters = new Map<string, Promise<{ tokens: (code: string) => Tokens } | null>>();

function highlighter(language: string) {
  let promise = highlighters.get(language);
  if (promise) return promise;
  promise = import('shiki').then(async ({ createHighlighter, bundledLanguages }) => {
    if (!Object.hasOwn(bundledLanguages, language)) return null;
    const { createJavaScriptRegexEngine } = await import('shiki/engine/javascript');
    const shiki = await createHighlighter({ themes: ['github-light', 'github-dark'], langs: [language as BundledLanguage], engine: createJavaScriptRegexEngine({ forgiving: true }) });
    return { tokens: (code: string) => shiki.codeToTokens(code, { lang: language as BundledLanguage, themes: { light: 'github-light', dark: 'github-dark' }, defaultColor: 'light', tokenizeMaxLineLength: HYPER_FILE_PREVIEW_HIGHLIGHT_LINE }).tokens };
  }).catch(() => null);
  highlighters.set(language, promise);
  return promise;
}

/** The file split at `\n`, `\r\n` and a lone `\r`; a final line break does not add an empty last line. */
export function hyperSourceLines(text: string) {
  const starts = hyperLineStarts(text);
  const lines = starts.map((start, index) => {
    const next = starts[index + 1];
    if (next === undefined) return text.slice(start);
    return text.slice(start, text.startsWith('\r\n', next - 2) ? next - 2 : next - 1);
  });
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  return { starts, lines };
}

/** How many character cells the longest line takes, tabs counted at their full width. */
function longestLine(lines: readonly string[]) {
  let longest = 0;
  for (const line of lines) {
    if (line.length <= longest) continue;
    let width = 0;
    for (let index = 0; index < line.length; index++) width += line.charCodeAt(index) === 9 ? 8 - (width % 8) : 1;
    longest = Math.max(longest, width);
  }
  return Math.min(longest, MAX_LINE_CH);
}

const Line = memo(function Line({ number, text, tokens, prose, cutNotice }: { number: number; text: string; tokens?: ThemedToken[]; prose: boolean; cutNotice: string }) {
  const cut = text.length > MAX_LINE_CH;
  const drawn = cut ? cutLine(text) : text;
  const drawnTokens = tokens && cut ? cutTokens(tokens, drawn.length) : tokens;
  return <>
    <span className="hfp-line__number" aria-hidden="true">{number}</span>
    {/* data-line marks the element holding exactly the line's drawn text, which the selection and find read; data-cut says more of the line follows. */}
    <span className="hfp-line__text" data-line={number} data-cut={cut ? '' : undefined} dir={prose ? 'auto' : undefined}>
      {drawnTokens ? drawnTokens.map((token, index) => <span key={index} style={token.htmlStyle as CSSProperties | undefined}>{token.content}</span>) : drawn}
    </span>
    {cut && <span className="hfp-line__cut" dir="auto">{cutNotice}</span>}
  </>;
});

/** The rows a part shows: Chromium cannot scroll past about 33 million pixels, so a file of very many lines comes in parts. */
export const HYPER_FILE_PREVIEW_PART_LINES = 500_000;
/** The part each tab was on. */
const parts = new Map<string, number>();

/**
 * Read-only source with line numbers and optional word wrap; code is highlighted with shiki when small enough.
 * Rows are virtualised, so a 16 MB log opens whole. Text can be selected and copied across rows that are not
 * mounted (as in t3code's ReadOnlySourcePreview), and Ctrl+F finds in the whole file.
 */
export default function HyperFilePreviewSource({ name, text, wrap, label, positionKey }: { name: string; text: string; wrap: boolean; label: string; positionKey?: string }) {
  const { tr } = useTr();
  const locale = useI18nStore(state => state.locale);
  const { language, prose } = hyperFilePreviewLanguage(name);
  const [tokens, setTokens] = useState<{ text: string; lines: Tokens } | null>(null);
  useEffect(() => {
    if (prose || !language || text.length > HYPER_FILE_PREVIEW_HIGHLIGHT_BYTES) return;
    let cancelled = false;
    void highlighter(language).then(shiki => {
      if (cancelled || !shiki) return;
      // shiki breaks lines at LF only; a lone CR would join two rows into one.
      try { setTokens({ text, lines: shiki.tokens(text.replace(/\r\n?/g, '\n')) }); } catch { /* plain lines stay */ }
    });
    return () => { cancelled = true; };
  }, [language, prose, text]);
  const { starts, lines } = useMemo(() => hyperSourceLines(text), [text]);
  const highlighted = tokens?.text === text && tokens.lines.length >= lines.length && tokens.lines.length <= lines.length + 1 ? tokens.lines : null;

  // A file of more lines than a part shows one part at a time.
  const partCount = Math.ceil(lines.length / HYPER_FILE_PREVIEW_PART_LINES);
  const [partState, setPartState] = useState(() => positionKey ? parts.get(positionKey) ?? 0 : 0);
  // A file rewritten shorter can have fewer parts than the one shown.
  const part = Math.min(partState, partCount - 1);
  const setPart = (next: number) => {
    setPartState(next);
    if (!positionKey) return;
    parts.delete(positionKey);
    parts.set(positionKey, next);
    if (parts.size > 200) parts.delete(parts.keys().next().value!);
  };
  // The kept part follows the clamp, so a file that grows again does not jump back to a part nobody chose.
  useEffect(() => { if (partState !== part) setPart(part); });
  const first = part * HYPER_FILE_PREVIEW_PART_LINES;
  const count = Math.max(0, Math.min(HYPER_FILE_PREVIEW_PART_LINES, lines.length - first));
  const shown = useMemo(() => first === 0 && count === lines.length ? lines : lines.slice(first, first + count), [lines, first, count]);
  const longest = useMemo(() => wrap ? 0 : longestLine(shown), [shown, wrap]);

  const scroll = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  // Rows are 1.25rem, and the Appearance settings change the rem.
  const [lineHeight] = useState(() => (Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) * 1.25);
  const sizesKey = positionKey ? `${positionKey}:source:${part}:${wrap}:${text.length}` : undefined;
  const [measured, setMeasured] = useState(() => sizesKey ? measuredRows.get(sizesKey) : undefined);
  // A screenful of rows shows before the scroller is laid out (the first frame, a panel still hidden), rather than nothing.
  const virtual = useVirtualizer({ count, getScrollElement: () => scroll.current, estimateSize: index => measured?.get(index) ?? lineHeight, overscan: 24,
    initialRect: { width: 0, height: 800 }, observeElementRect: (instance, report) => observeElementRect(instance, rect => { if (rect.height > 0) report(rect); }),
    // A row not laid out (a hidden panel) measures 0, which would mount every row; it keeps its estimate instead.
    measureElement: (element, entry, instance) => measureElement(element, entry, instance) || lineHeight });
  // A wrap toggle or another part changes every row; heights from an earlier visit of the same view are reused.
  const layout = useRef(sizesKey);
  useLayoutEffect(() => {
    if (layout.current === sizesKey) return;
    // The view being left keeps its heights for a return to it; measure() drops them.
    if (layout.current) keepMeasured(layout.current, virtual.itemSizeCache as Map<number, number>);
    layout.current = sizesKey;
    setMeasured(sizesKey ? measuredRows.get(sizesKey) : undefined);
    virtual.measure();
  }, [virtual, sizesKey]);
  useEffect(() => () => {
    if (sizesKey) keepMeasured(sizesKey, virtual.itemSizeCache as Map<number, number>);
  }, [sizesKey, virtual]);
  useHyperPreviewScroll(scroll, positionKey && `${positionKey}:source:${part}`);

  // Selection: kept as offsets, so a drag or Select All reaches rows that are not mounted.
  const [selection] = useState(() => new HyperFilePreviewSelection());
  useEffect(() => {
    const sync = () => { if (rows.current) selection.sync(rows.current, text); };
    // A drag that autoscrolls is usually released outside the preview.
    const release = () => { if (rows.current) selection.release(rows.current, text); };
    document.addEventListener('selectionchange', sync);
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    return () => {
      document.removeEventListener('selectionchange', sync);
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
    };
  }, [selection, text]);

  // Find: matches over the whole text; only the mounted ones are painted.
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(findOpen ? query : '');
  const matches = useMemo(() => hyperFindMatches(text, deferredQuery), [text, deferredQuery]);
  const [current, setCurrent] = useState(-1);
  const [reveal, setReveal] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  const showMatch = (index: number) => {
    setCurrent(index);
    setReveal(value => value + 1);
  };
  // A new query starts at the first match from the top of the view.
  const [matched, setMatched] = useState(matches);
  if (matched !== matches) {
    setMatched(matches);
    const top = first + (scroll.current ? virtual.getVirtualItemForOffset(scroll.current.scrollTop)?.index ?? 0 : 0);
    showMatch(matches.starts.length ? hyperFirstMatchFrom(matches.starts, starts[top] ?? 0) % matches.starts.length : -1);
  }
  /** The reveal last finished, and how many times the current one has scrolled. */
  const revealed = useRef({ done: 0, tries: 0 });

  const items = virtual.getVirtualItems();
  useLayoutEffect(() => {
    // The current match's line is scrolled to the middle unless it is already in view, in its own part.
    let pending = revealed.current.done !== reveal && matches.starts[current] !== undefined;
    if (pending) {
      const line = hyperLineAt(starts, matches.starts[current]!);
      const matchPart = Math.floor(line / HYPER_FILE_PREVIEW_PART_LINES);
      if (matchPart !== part) {
        revealed.current.tries = 0;
        setPart(matchPart);
        return;
      }
      if (revealed.current.tries < 3) {
        const item = virtual.getVirtualItems().find(candidate => candidate.index === line - first);
        const top = virtual.scrollOffset ?? 0;
        const height = scroll.current?.clientHeight ?? 0;
        if (!item || item.end + 8 <= top || item.start + 8 >= top + height) {
          revealed.current.tries++;
          virtual.scrollToIndex(line - first, { align: 'center' });
          pending = false;
        }
      }
    }
    const root = rows.current;
    if (!root) return;
    selection.render(root, text);
    const painted: Range[] = [];
    let currentRange: Range | null = null;
    if (matches.starts.length) {
      for (const row of root.querySelectorAll<HTMLElement>('[data-line]')) {
        const line = Number(row.dataset.line) - 1;
        const lineStart = starts[line]!;
        const lineEnd = starts[line + 1] ?? text.length;
        const from = hyperFirstMatchFrom(matches.starts, lineStart);
        let to = from;
        while (to < matches.starts.length && matches.starts[to]! < lineEnd) to++;
        // One walk of the row's text finds all its matches; a match past a cut line's drawn text has no range.
        const ranges = hyperTextRanges(row, matches.starts.slice(from, to).map((start, offset) => [start - lineStart, Math.min(matches.ends[from + offset]!, lineEnd) - lineStart]));
        for (const [offset, range] of ranges.entries()) {
          if (!range) continue;
          painted.push(range);
          if (from + offset === current) currentRange = range;
        }
      }
    }
    hyperPaintFind(painted, currentRange);
    // The match itself is brought into view: down a long wrapped line, and across past the sticky line numbers.
    // A match in the part of a cut line that is not drawn brings the line's cut note into view instead.
    if (pending) {
      revealed.current = { done: reveal, tries: 0 };
      const cutNote = () => root.querySelector(`[data-line="${hyperLineAt(starts, matches.starts[current]!) + 1}"]`)?.parentElement?.querySelector('.hfp-line__cut') ?? null;
      const target = currentRange ?? (matches.starts[current] === undefined ? null : cutNote());
      if (target && scroll.current) {
        // A scroll to the row still being reconciled would undo this one when the row's measured height arrives.
        virtual.cancelScroll();
        const view = scroll.current.getBoundingClientRect();
        const box = target.getBoundingClientRect();
        const gutter = root.querySelector<HTMLElement>('.hfp-line__number')?.offsetWidth ?? 0;
        if (box.top < view.top || box.bottom > view.bottom) scroll.current.scrollTop += box.top - view.top - view.height / 3;
        if (box.left < view.left + gutter || box.right > view.right) scroll.current.scrollLeft += box.left - view.left - gutter - (view.width - gutter) / 3;
      }
    }
  });
  useEffect(() => () => hyperPaintFind([], null), []);

  const step = (direction: 1 | -1) => {
    const total = matches.starts.length;
    if (!total) return;
    showMatch(((current < 0 ? (direction > 0 ? -1 : 0) : current) + direction + total) % total);
  };
  const openFind = () => {
    const chosen = document.getSelection()?.toString() ?? '';
    if (chosen && !/[\r\n]/.test(chosen) && chosen.length <= 200 && rows.current?.contains(document.getSelection()!.anchorNode)) setQuery(chosen);
    setFindOpen(true);
    // The field mounts with this render; focus it once it is there.
    requestAnimationFrame(() => { input.current?.focus(); input.current?.select(); });
  };
  const closeFind = () => {
    setFindOpen(false);
    setCurrent(-1);
    scroll.current?.focus({ preventScroll: true });
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (hyperIsFindShortcut(event)) {
      event.preventDefault();
      event.stopPropagation();
      if (findOpen) { input.current?.focus(); input.current?.select(); } else openFind();
    } else if (event.key === 'F3' && findOpen) {
      event.preventDefault();
      step(event.shiftKey ? -1 : 1);
    } else if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && (event.code === 'KeyA' || event.key.toLowerCase() === 'a') && event.target === scroll.current) {
      // The browser's Select All would take the page around the preview, and only the rows now mounted.
      event.preventDefault();
      if (rows.current) selection.selectAll(rows.current, text);
    } else if (event.key === 'Escape' && findOpen && !event.nativeEvent.isComposing) {
      // Wherever focus is in the preview (a find button too), Escape closes find, not the panel.
      event.stopPropagation();
      closeFind();
    }
  };
  const onCopy = (event: ClipboardEvent<HTMLDivElement>) => {
    const copied = rows.current ? selection.copy(rows.current, text) : undefined;
    if (copied === undefined) return;
    event.clipboardData.setData('text/plain', copied);
    event.preventDefault();
  };
  const onDragStart = (event: DragEvent<HTMLDivElement>) => {
    const dragged = rows.current ? selection.copy(rows.current, text) : undefined;
    if (dragged === undefined) return;
    event.dataTransfer.setData('text/plain', dragged);
    // The browser's HTML of the selection has only the mounted rows and the drawn part of cut lines.
    event.dataTransfer.clearData('text/html');
  };
  const cutNotice = tr('hyperBots.preview.lineCut', { namedArgs: { count: MAX_LINE_CH.toLocaleString(locale) } });

  const number = (value: number) => value.toLocaleString(locale);
  const gutter = String(first + count).length + 1;
  return <div className="hfp-source-view" onKeyDown={onKeyDown}>
    {findOpen && <HyperFilePreviewFindBar inputRef={input} query={query} onQuery={setQuery} total={matches.starts.length} capped={matches.capped}
      current={current} onStep={step} onClose={closeFind} />}
    {partCount > 1 && <div className="hfp-toolbar hfp-source-parts">
      <span role="status" className="flex-1 text-muted-foreground">
        {/* The range is isolated left to right, so in Hebrew it still reads from-to. */}
        {tr('hyperBots.preview.linesPart', { namedArgs: { range: `\u2066${number(first + 1)}–${number(first + count)}\u2069`, total: number(lines.length) } })}
      </span>
      <HyperFilePreviewAction label={tr('hyperBots.preview.previousPart')} disabled={part === 0} onPress={() => setPart(part - 1)}><ChevronUp className="size-3.5" /></HyperFilePreviewAction>
      <HyperFilePreviewAction label={tr('hyperBots.preview.nextPart')} disabled={part + 1 >= partCount} onPress={() => setPart(part + 1)}><ChevronDown className="size-3.5" /></HyperFilePreviewAction>
    </div>}
    <div ref={scroll} key={part} className={cn('hfp-source', wrap && 'is-wrapped')} dir="ltr" role="region" aria-label={label} tabIndex={0}
      style={{ '--hfp-gutter': `${gutter}ch`, '--hfp-longest': `${longest}ch` } as CSSProperties}
      onCopy={onCopy}
      onDragStart={onDragStart}
      onPointerDown={event => selection.press(event.button !== 0 || event.shiftKey)}
      // Scrolling unmounts rows, and a selection made in the same task has not been reported yet.
      onScrollCapture={() => { if (rows.current) selection.sync(rows.current, text); }}>
      <div ref={rows} className="hfp-source__lines" style={{ height: virtual.getTotalSize() + 16 }}>
        {items.map(item => <div key={item.key} data-index={item.index} ref={virtual.measureElement} className={cn('hfp-line', shown[item.index]!.length > MAX_LINE_CH && 'is-cut')}
          style={{ transform: `translateY(${item.start + 8}px)` }}>
          <Line number={first + item.index + 1} text={shown[item.index]!} tokens={highlighted?.[first + item.index]} prose={prose} cutNotice={cutNotice} />
        </div>)}
      </div>
    </div>
  </div>;
}
