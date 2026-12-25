// Ported from t3code (apps/web/src/components/files/sourceSelection.ts), Copyright (c) 2026 T3 Tools Inc., MIT License. See NOTICE.md.
// HyperTask's source rows live in the page, not in a shadow root, so the browser's selection is read with getRangeAt.

interface Point {
  readonly node: Node;
  readonly offset: number;
}

interface Ends {
  readonly anchor: number;
  readonly focus: number;
}

/** A selection range as last seen; a live Range would change under us. */
interface Snapshot {
  readonly startContainer: Node;
  readonly startOffset: number;
  readonly endContainer: Node;
  readonly endOffset: number;
}

/** The rows the virtualizer has mounted, as offsets into the file's text. */
interface Mounted {
  readonly rows: NodeListOf<HTMLElement>;
  readonly firstLine: number;
  readonly start: number;
  readonly end: number;
}

/** Lines break where the preview breaks them: at `\n`, `\r\n`, and a lone `\r`. */
export function hyperLineStarts(text: string) {
  const starts = [0];
  for (const match of text.matchAll(/\r\n|\r|\n/g)) starts.push(match.index + match[0].length);
  return starts;
}

/** The index of the line holding `offset`, by binary search over the line starts. */
export function hyperLineAt(starts: readonly number[], offset: number) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle]! <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
}

function snapshot(selection: Selection | null): Snapshot | undefined {
  if (!selection || selection.rangeCount === 0) return undefined;
  const range = selection.getRangeAt(0);
  return { startContainer: range.startContainer, startOffset: range.startOffset, endContainer: range.endContainer, endOffset: range.endOffset };
}

function sameRange(a: Snapshot | undefined, b: Snapshot | undefined) {
  if (!a || !b) return a === b;
  return a.startContainer === b.startContainer && a.startOffset === b.startOffset && a.endContainer === b.endContainer && a.endOffset === b.endOffset;
}

function rowOf(node: Node) {
  const element = node instanceof Element ? node : node.parentElement;
  return element?.closest<HTMLElement>('[data-line]') ?? null;
}

/**
 * A text selection in a virtualized file, kept as offsets into the file's text.
 * The browser's own selection can only reach mounted rows: an end whose row unmounts
 * collapses onto whatever is still there, so the offsets outlive it and are drawn back
 * onto the rows after every render. Rows carry `data-line` (1-based) on the element that
 * holds exactly the line's text.
 */
export class HyperFilePreviewSelection {
  #text = '';
  #lineStarts: number[] | undefined;
  #ends: Ends | undefined;
  #pressed = false;
  /** A press that places a caret, where a collapsed selection is the click's and never a kept one. */
  #clicking = false;
  /**
   * The browser's selection as last left: by a render during a press when nothing was drawn over it,
   * or (`clippedByRender`) as drawn clipped to the mounted rows, which must not be read back as the ends.
   */
  #parked: { readonly range: Snapshot | undefined; readonly clippedByRender: boolean } | undefined;

  #use(text: string) {
    if (text === this.#text) return;
    this.#text = text;
    this.#lineStarts = undefined;
    this.#ends = undefined;
    this.#parked = undefined;
  }

  get #starts() {
    return (this.#lineStarts ??= hyperLineStarts(this.#text));
  }

  #lineEnd(line: number) {
    const next = this.#starts[line + 1];
    if (next === undefined) return this.#text.length;
    return this.#text.startsWith('\r\n', next - 2) ? next - 2 : next - 1;
  }

  #mounted(root: HTMLElement): Mounted | undefined {
    const rows = root.querySelectorAll<HTMLElement>('[data-line]');
    const first = rows[0];
    const last = rows[rows.length - 1];
    if (!first || !last) return undefined;
    const firstLine = Number(first.dataset.line) - 1;
    const start = this.#starts[firstLine];
    if (start === undefined) return undefined;
    return { rows, firstLine, start, end: this.#lineEnd(Number(last.dataset.line) - 1) };
  }

  /**
   * `inRow` is false for a point between rows, which is where an unmounted row leaves one. A point at the drawn end
   * of a cut row stands for the line's end, with `drawn` the offset of the drawn end itself.
   */
  #offsetOf(point: Point, side: 'start' | 'end', mounted: Mounted): { inRow: boolean; offset: number; drawn?: number; lineStart?: number } {
    const row = rowOf(point.node);
    const range = document.createRange();
    if (row) {
      const line = Number(row.dataset.line) - 1;
      range.setStart(row, 0);
      range.setEnd(point.node, point.offset);
      const start = this.#starts[line] ?? this.#text.length;
      const column = range.toString().length;
      // A cut row draws only the start of its line, so its drawn end may stand for the line's end (#read decides).
      if (row.dataset.cut !== undefined && column >= (row.textContent?.length ?? 0)) return { inRow: true, offset: this.#lineEnd(line), drawn: start + column, lineStart: start };
      return { inRow: true, offset: Math.min(start + column, this.#lineEnd(line)) };
    }
    range.setStart(point.node, point.offset);
    const rows = [...mounted.rows];
    const near = side === 'start'
      ? rows.find(candidate => range.comparePoint(candidate, 0) >= 0)
      : rows.findLast(candidate => range.comparePoint(candidate, candidate.childNodes.length) <= 0);
    const offset = near
      ? side === 'start' ? this.#starts[Number(near.dataset.line) - 1]! : this.#lineEnd(Number(near.dataset.line) - 1)
      : side === 'start' ? mounted.end : mounted.start;
    return { inRow: false, offset };
  }

  #pointAt(offset: number, mounted: Mounted): Point {
    const clamped = Math.max(mounted.start, Math.min(offset, mounted.end));
    const line = hyperLineAt(this.#starts, clamped);
    const row = mounted.rows[line - mounted.firstLine];
    if (!row) return { node: mounted.rows[0]!, offset: 0 };
    let column = clamped - this.#starts[line]!;
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = node.nodeValue?.length ?? 0;
      if (column <= length) return { node, offset: column };
      column -= length;
    }
    return { node: row, offset: row.childNodes.length };
  }

  /**
   * Reads the browser's selection into the offsets. An end resting on the edge of the
   * mounted rows keeps its offset when that offset lies past the edge, and a render
   * (`afterRender`) keeps every end its unmounted row left between rows.
   */
  #read(root: HTMLElement, afterRender: boolean) {
    const selection = document.getSelection();
    const range = snapshot(selection);
    const parked = this.#parked;
    if (parked?.clippedByRender && (sameRange(range, parked.range) || (afterRender && !this.#pressed))) return this.#mounted(root);
    if (parked?.clippedByRender) this.#parked = undefined;
    if (range && !(root.contains(range.startContainer) && root.contains(range.endContainer))) {
      this.#ends = undefined;
      return undefined;
    }
    const mounted = this.#mounted(root);
    if (!mounted) return undefined;
    if (!afterRender && this.#parked && sameRange(range, this.#parked.range)) return mounted;
    if (!selection || !range) {
      if (!afterRender) this.#ends = undefined;
      return mounted;
    }
    let start = this.#offsetOf({ node: range.startContainer, offset: range.startOffset }, 'start', mounted);
    let end = this.#offsetOf({ node: range.endContainer, offset: range.endOffset }, 'end', mounted);
    // The undrawn rest of a cut line is taken only by a selection that covers the line from its start, or goes on
    // past it; selecting the last drawn characters takes just those.
    if (start.drawn !== undefined && end.offset <= start.offset) start = { inRow: true, offset: start.drawn };
    if (end.drawn !== undefined && start.offset > end.lineStart!) end = { inRow: true, offset: end.drawn };
    const backward = selection.direction === 'backward';
    const previous = this.#ends;
    const keeps = (now: typeof start, was: number | undefined) =>
      was !== undefined && (now.inRow
        ? (now.offset === mounted.start && was < mounted.start) || (now.offset === mounted.end && was > mounted.end)
        : afterRender);
    const anchor = backward ? end : start;
    const focus = backward ? start : end;
    const keepsAnchor = keeps(anchor, previous?.anchor);
    const keepsFocus = keeps(focus, previous?.focus);
    // A click collapses the selection, and it is a new one unless both ends were already there.
    const collapsed = start.offset === end.offset && start.inRow && end.inRow;
    if (collapsed && (this.#clicking || !(keepsAnchor && keepsFocus))) {
      this.#ends = { anchor: start.offset, focus: start.offset };
      return mounted;
    }
    this.#ends = { anchor: keepsAnchor ? previous!.anchor : anchor.offset, focus: keepsFocus ? previous!.focus : focus.offset };
    return mounted;
  }

  /** Call when the browser's selection changes. */
  sync(root: HTMLElement, text: string) {
    this.#use(text);
    this.#read(root, false);
  }

  #draw(mounted: Mounted | undefined) {
    this.#parked = undefined;
    if (!mounted || !this.#ends) return;
    const anchor = this.#pointAt(this.#ends.anchor, mounted);
    const focus = this.#pointAt(this.#ends.focus, mounted);
    const selection = document.getSelection();
    const range = snapshot(selection);
    const { anchor: anchorOffset, focus: focusOffset } = this.#ends;
    const clipped = Math.min(anchorOffset, focusOffset) < mounted.start || Math.max(anchorOffset, focusOffset) > mounted.end;
    if (this.#pressed && anchor.node === focus.node && anchor.offset === focus.offset) {
      // Chromium stops extending a drag once a script collapses its selection, so a drag whose
      // ends are both unmounted keeps what the browser has left of it.
      this.#parked = { range, clippedByRender: false };
      return;
    }
    const [start, end] = selection?.direction === 'backward' ? [focus, anchor] : [anchor, focus];
    if (range?.startContainer === start.node && range.startOffset === start.offset && range.endContainer === end.node && range.endOffset === end.offset) {
      if (clipped) this.#parked = { range, clippedByRender: true };
      return;
    }
    selection?.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
    // A projected endpoint can become an interior point when its row survives the next render.
    if (clipped) this.#parked = { range: snapshot(selection), clippedByRender: true };
  }

  /** Call after rows mount or unmount, to draw the selection onto the rows now there. */
  render(root: HTMLElement, text: string) {
    this.#use(text);
    if (this.#ends) this.#draw(this.#read(root, true));
  }

  /** Selects the whole file: the browser's Select All would take the page around the preview too. */
  selectAll(root: HTMLElement, text: string) {
    this.#use(text);
    this.#ends = { anchor: 0, focus: text.length };
    this.#draw(this.#mounted(root));
  }

  press(extending: boolean) {
    this.#pressed = true;
    this.#clicking = !extending;
    if (!extending) this.#parked = undefined;
  }

  release(root: HTMLElement, text: string) {
    if (!this.#pressed) return;
    this.#use(text);
    const mounted = this.#read(root, false);
    this.#pressed = false;
    this.#clicking = false;
    this.#draw(mounted);
  }

  /**
   * The selected text, for copy and drag, else `undefined`. It is always taken from the file: the browser's own
   * copy misses rows that are not mounted and the blank lines between rows, and a cut line's tail.
   */
  copy(root: HTMLElement, text: string) {
    this.#use(text);
    const mounted = this.#read(root, false);
    if (!mounted || !this.#ends) return undefined;
    const start = Math.min(this.#ends.anchor, this.#ends.focus);
    const end = Math.max(this.#ends.anchor, this.#ends.focus);
    return start === end ? undefined : text.slice(start, end);
  }
}
