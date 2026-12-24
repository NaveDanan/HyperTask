// Adapted from t3code (packages/shared/src/textDirection.ts), Copyright (c) 2026 T3 Tools Inc., MIT License. See features/hyper-bots/prompt/LICENSE.t3code.
export type TextDirection = "ltr" | "rtl";

// Hebrew through Arabic Extended-A, their presentation forms, and the
// supplementary right-to-left blocks.
const RTL_LETTER =
  /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;
const LETTER = /\p{L}/u;
const SENTENCE_END = /(?<=[.!?؟])(?<!\b(?:e\.g|i\.e)\.)\s+|\n+/i;

function majority(
  units: Iterable<TextDirection | undefined>,
  tieDirection?: () => TextDirection | undefined,
): TextDirection | undefined {
  let rtl = 0;
  let ltr = 0;
  let first: TextDirection | undefined;
  for (const direction of units) {
    if (!direction) continue;
    first ??= direction;
    if (direction === "rtl") rtl += 1;
    else ltr += 1;
  }
  if (rtl === ltr) return tieDirection ? tieDirection() : first;
  return rtl > ltr ? "rtl" : "ltr";
}

function wordDirection(word: string): TextDirection | undefined {
  const letter = LETTER.exec(word)?.[0];
  if (!letter) return undefined;
  return RTL_LETTER.test(letter) ? "rtl" : "ltr";
}

/**
 * `dir="auto"` starts Hebrew or Arabic prose on the left if it opens with an English term.
 * Each sentence follows its main language by word count, and the text follows most of its
 * sentences, so one long English sentence cannot outvote the Hebrew or Arabic ones around it.
 * Sentence ties use the whole-text word majority, then the first word.
 */
export function textDirection(text: string): TextDirection | undefined {
  if (!RTL_LETTER.test(text)) return LETTER.test(text) ? "ltr" : undefined;
  return majority(
    text.split(SENTENCE_END).map((sentence) => majority(sentence.split(/\s+/).map(wordDirection))),
    () => majority(text.split(/\s+/).map(wordDirection)),
  );
}

/**
 * Plain text split into its lines, each with its own direction the way the composer lays out its blocks
 * (HyperPromptDirection): a line follows its own main language, and a line without letters continues the one above.
 * The lines joined with "\n" are the text unchanged.
 */
export function textLineDirections(text: string): { line: string; dir: TextDirection | undefined }[] {
  let previous: TextDirection | undefined;
  return text.split("\n").map((line) => {
    const dir = textDirection(line) ?? previous;
    previous = dir;
    return { line, dir };
  });
}

const LTR_LETTER =
  /(?![\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}])\p{L}/u;
const DIGIT = /\p{Nd}/u;
const LETTER_AT = /^\p{L}$/u;
/** Each opening quote and the marks that close it. */
const QUOTES: Record<string, string> = { '"': '"', '“': '”', '”': '”', '„': '“”', '«': '»', '`': '`' };
const ARROW = /→|←|⇒|⇐|⟶|⟵|->|=>|<-/g;
/** Where the text beside an arrow stops: a list marker, a dash between words, a colon, a semicolon or brackets. */
const SIDE_END = /^\s*(?:[-*•]|\d+[.)])\s|\s[—–-]\s|[—–]|:\s|[;()[\]{}]/g;

const isLetter = (character: string | undefined) => !!character && LETTER_AT.test(character);
/** A straight double quote inside a Hebrew acronym (דו"ח, ש"ח) is a gershayim, not a quote mark. */
const isGershayim = (text: string, index: number) =>
  text[index] === '"' && isLetter(text[index - 1]) && isLetter(text[index + 1]) && !isLetter(text[index + 2]);

/** Right-to-left letters together with numbers or left-to-right letters, where the bidi algorithm can reorder a value. */
export function hasMixedDirection(text: string): boolean {
  return RTL_LETTER.test(text) && (DIGIT.test(text) || LTR_LETTER.test(text));
}

function quotedRanges(text: string): [number, number][] {
  const ranges: [number, number][] = [];
  for (let start = 0; start < text.length; start += 1) {
    const closers = QUOTES[text[start]!];
    if (!closers || isGershayim(text, start)) continue;
    let end = start + 1;
    while (end < text.length && text[end] !== '\n' && !(closers.includes(text[end]!) && !isGershayim(text, end))) end += 1;
    if (end < text.length && text[end] !== '\n' && end > start + 1) {
      ranges.push([start, end + 1]);
      start = end;
    }
  }
  return ranges;
}

function arrowSideRanges(text: string, quoted: [number, number][]): [number, number][] {
  const arrows = [...text.matchAll(ARROW)].map(match => [match.index, match.index + match[0].length] as [number, number])
    .filter(([start]) => !quoted.some(([from, to]) => start >= from && start < to));
  if (!arrows.length) return [];
  const stops = [...quoted, ...arrows, ...[...text.matchAll(SIDE_END)].map(match => [match.index, match.index + match[0].length] as [number, number])];
  const sides: [number, number][] = [];
  const side = (from: number, to: number) => {
    while (from < to && /\s/.test(text[from]!)) from += 1;
    while (to > from && /\s/.test(text[to - 1]!)) to -= 1;
    if (to > from && !quoted.some(([start, end]) => from >= start && to <= end)) sides.push([from, to]);
  };
  for (const [arrowStart, arrowEnd] of arrows) {
    side(Math.max(0, ...stops.filter(([, end]) => end <= arrowStart).map(([, end]) => end)), arrowStart);
    side(arrowEnd, Math.min(text.length, ...stops.filter(([start]) => start >= arrowEnd).map(([start]) => start)));
  }
  return sides;
}

/**
 * Text cut where a value has to keep its own reading order: in a line that mixes right-to-left letters with numbers or
 * left-to-right letters, each quoted value (quote marks included), each `code` span and each side of an arrow is
 * marked to be shown in its own bidi isolate, so "16 בספטמבר 20XX" never reads as "16 בספטמבר 24". `context` is the
 * whole line or block the text belongs to (the text itself by default). The pieces joined are the text unchanged.
 */
export function textIsolatedSpans(text: string, context = text): { text: string; isolate: boolean }[] {
  if (!hasMixedDirection(context)) return [{ text, isolate: false }];
  const quoted = quotedRanges(text);
  const ranges = [...quoted, ...arrowSideRanges(text, quoted)].sort((a, b) => a[0] - b[0]);
  const spans: { text: string; isolate: boolean }[] = [];
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start < cursor) continue;
    if (start > cursor) spans.push({ text: text.slice(cursor, start), isolate: false });
    spans.push({ text: text.slice(start, end), isolate: true });
    cursor = end;
  }
  if (cursor < text.length || !spans.length) spans.push({ text: text.slice(cursor), isolate: false });
  return spans;
}
