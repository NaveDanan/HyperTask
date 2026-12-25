import { memo, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { observeElementRect, useVirtualizer } from '@tanstack/react-virtual';
import type { BundledLanguage, ThemedToken } from 'shiki';
import { cn } from '@/lib/utils';
import { HyperFilePreviewFindBar, hyperFindMatches, hyperFirstMatchFrom, hyperIsFindShortcut, hyperPaintFind, hyperTextRange } from './HyperFilePreviewFind';
import { useHyperPreviewScroll } from './HyperFilePreviewScroll';
import { HyperFilePreviewSelection, hyperLineAt, hyperLineStarts } from './HyperFilePreviewSelection';

/** Tokenising more than this on the page's thread can stall the app; larger files show plain lines. */
export const HYPER_FILE_PREVIEW_HIGHLIGHT_BYTES = 200_000;
/** One line of 0.75rem text at a 1.25rem line height. */
const LINE_HEIGHT = 20;
/** Past this the row width stops growing with the longest line; longer lines still scroll. */
const MAX_LINE_CH = 20_000;
/** Wrapped rows measured on earlier visits, by tab: an estimate in their place would land a kept scroll position lines away. */
const measuredRows = new Map<string, Map<number, number>>();
const MAX_MEASURED = 20;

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
    return { tokens: (code: string) => shiki.codeToTokens(code, { lang: language as BundledLanguage, themes: { light: 'github-light', dark: 'github-dark' }, defaultColor: 'light' }).tokens };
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

const Line = memo(function Line({ number, text, tokens, prose }: { number: number; text: string; tokens?: ThemedToken[]; prose: boolean }) {
  return <>
    <span className="hfp-line__number" aria-hidden="true">{number}</span>
    {/* data-line marks the element holding exactly the line's text, which the selection and find read. */}
    <span className="hfp-line__text" data-line={number} dir={prose ? 'auto' : undefined}>
      {tokens ? tokens.map((token, index) => <span key={index} style={token.htmlStyle as CSSProperties | undefined}>{token.content}</span>) : text}
    </span>
  </>;
});

/**
 * Read-only source with line numbers and optional word wrap; code is highlighted with shiki when small enough.
 * Rows are virtualised, so a 16 MB log opens whole. Text can be selected and copied across rows that are not
 * mounted, and Ctrl+F finds in the whole file.
 */
export default function HyperFilePreviewSource({ name, text, wrap, label, positionKey }: { name: string; text: string; wrap: boolean; label: string; positionKey?: string }) {
  const { language, prose } = hyperFilePreviewLanguage(name);
  const [tokens, setTokens] = useState<{ text: string; lines: Tokens } | null>(null);
  useEffect(() => {
    if (prose || !language || text.length > HYPER_FILE_PREVIEW_HIGHLIGHT_BYTES) return;
    let cancelled = false;
    void highlighter(language).then(shiki => {
      if (cancelled || !shiki) return;
      try { setTokens({ text, lines: shiki.tokens(text) }); } catch { /* plain lines stay */ }
    });
    return () => { cancelled = true; };
  }, [language, prose, text]);
  const { starts, lines } = useMemo(() => hyperSourceLines(text), [text]);
  const longest = useMemo(() => wrap ? 0 : longestLine(lines), [lines, wrap]);
  // shiki splits lines its own way; tokens that do not line up with the rows are not used.
  const highlighted = tokens?.text === text && tokens.lines.length >= lines.length && tokens.lines.length <= lines.length + 1 ? tokens.lines : null;

  const scroll = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const sizesKey = wrap && positionKey ? `${positionKey}:source:${text.length}` : undefined;
  const [measured] = useState(() => sizesKey ? measuredRows.get(sizesKey) : undefined);
  // A screenful of rows shows before the scroller is laid out (the first frame, a panel still hidden), rather than nothing.
  const virtual = useVirtualizer({ count: lines.length, getScrollElement: () => scroll.current, estimateSize: line => (wrap && measured?.get(line)) || LINE_HEIGHT, overscan: 24,
    initialRect: { width: 0, height: 800 }, observeElementRect: (instance, report) => observeElementRect(instance, rect => { if (rect.height > 0) report(rect); }) });
  // A wrap toggle changes every row height; the first run keeps the heights from an earlier visit.
  const wrapped = useRef(wrap);
  useLayoutEffect(() => {
    if (wrapped.current === wrap) return;
    wrapped.current = wrap;
    virtual.measure();
  }, [virtual, wrap]);
  useEffect(() => () => {
    if (!sizesKey) return;
    measuredRows.delete(sizesKey);
    // Rows are keyed by their index (the virtualizer's default item key).
    measuredRows.set(sizesKey, new Map(virtual.itemSizeCache) as Map<number, number>);
    while (measuredRows.size > MAX_MEASURED) measuredRows.delete(measuredRows.keys().next().value!);
  }, [sizesKey, virtual]);
  useHyperPreviewScroll(scroll, positionKey && `${positionKey}:source`);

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
    const top = scroll.current ? virtual.getVirtualItemForOffset(scroll.current.scrollTop)?.index ?? 0 : 0;
    showMatch(matches.starts.length ? hyperFirstMatchFrom(matches.starts, starts[top] ?? 0) % matches.starts.length : -1);
  }
  /** The reveal last finished, and how many times the current one has scrolled. */
  const revealed = useRef({ done: 0, tries: 0 });

  const items = virtual.getVirtualItems();
  useLayoutEffect(() => {
    // The current match's line is scrolled to the middle unless it is already in view.
    let pending = revealed.current.done !== reveal && matches.starts[current] !== undefined;
    if (pending && revealed.current.tries < 3) {
      const line = hyperLineAt(starts, matches.starts[current]!);
      const item = virtual.getVirtualItems().find(candidate => candidate.index === line);
      const top = virtual.scrollOffset ?? 0;
      const height = scroll.current?.clientHeight ?? 0;
      if (!item || item.end + 8 <= top || item.start + 8 >= top + height) {
        revealed.current.tries++;
        virtual.scrollToIndex(line, { align: 'center' });
        pending = false;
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
        for (let index = hyperFirstMatchFrom(matches.starts, lineStart); index < matches.starts.length && matches.starts[index]! < lineEnd; index++) {
          const range = hyperTextRange(row, matches.starts[index]! - lineStart, Math.min(matches.ends[index]!, lineEnd) - lineStart);
          if (!range) continue;
          painted.push(range);
          if (index === current) currentRange = range;
        }
      }
    }
    hyperPaintFind(painted, currentRange);
    // The current match is brought into view across too, past the sticky line numbers.
    if (pending) {
      revealed.current = { done: reveal, tries: 0 };
      if (currentRange && scroll.current) {
        const view = scroll.current.getBoundingClientRect();
        const box = currentRange.getBoundingClientRect();
        const gutter = root.querySelector<HTMLElement>('.hfp-line__number')?.offsetWidth ?? 0;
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
    } else if ((event.ctrlKey || event.metaKey) && !event.altKey && (event.code === 'KeyA' || event.key.toLowerCase() === 'a') && event.target === scroll.current) {
      // The browser's Select All would take the page around the preview, and only the rows now mounted.
      event.preventDefault();
      if (rows.current) selection.selectAll(rows.current, text);
    } else if (event.key === 'Escape' && findOpen && event.target === scroll.current) {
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

  const gutter = String(lines.length).length + 1;
  return <div className="hfp-source-view" onKeyDown={onKeyDown}>
    {findOpen && <HyperFilePreviewFindBar inputRef={input} query={query} onQuery={setQuery} total={matches.starts.length} capped={matches.capped}
      current={current} onStep={step} onClose={closeFind} />}
    <div ref={scroll} className={cn('hfp-source', wrap && 'is-wrapped')} dir="ltr" role="region" aria-label={label} tabIndex={0}
      style={{ '--hfp-gutter': `${gutter}ch`, '--hfp-longest': `${longest}ch` } as CSSProperties}
      onCopy={onCopy}
      onPointerDown={event => selection.press(event.button !== 0 || event.shiftKey)}
      // Scrolling unmounts rows, and a selection made in the same task has not been reported yet.
      onScrollCapture={() => { if (rows.current) selection.sync(rows.current, text); }}>
      <div ref={rows} className="hfp-source__lines" style={{ height: virtual.getTotalSize() + 16 }}>
        {items.map(item => <div key={item.key} data-index={item.index} ref={wrap ? virtual.measureElement : undefined} className="hfp-line"
          style={{ transform: `translateY(${item.start + 8}px)` }}>
          <Line number={item.index + 1} text={lines[item.index]!} tokens={highlighted?.[item.index]} prose={prose} />
        </div>)}
      </div>
    </div>
  </div>;
}
