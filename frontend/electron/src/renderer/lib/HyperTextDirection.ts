// Adapted from t3code (packages/shared/src/textDirection.ts), Copyright (c) 2026 T3 Tools Inc., MIT License. See features/hyper-bots/prompt/LICENSE.t3code.
import { hyperParseMentions } from '@shared/HyperPeopleMentions';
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
/** Where the text beside an arrow stops: a line end, a list marker, a dash between words, a colon, a semicolon or brackets. */
const SIDE_END = /\n|^\s*(?:[-*•]|\d+[.)])\s|\s[—–-]\s|[—–]|:\s|[;()[\]{}]/g;

const isRtlLetter = (character: string | undefined) => !!character && LETTER_AT.test(character) && RTL_LETTER.test(character);
const isSpace = (character: string | undefined) => character === undefined || /\s/.test(character);
const isWordCharacter = (character: string | undefined) => !!character && /[\p{L}\p{Nd}]/u.test(character);
/**
 * A straight double quote between two Hebrew letters: an acronym mark (gershayim: דו"ח, צה"ל) after a word that is not
 * only prefix letters, and either an acronym mark (ש"ח, לו"ז) or an opening quote (ב"קובץ") after 1–3 prefix letters.
 */
function hebrewMark(text: string, index: number): 'acronym' | 'prefix' | undefined {
  if (text[index] !== '"' || !isRtlLetter(text[index - 1]) || !isRtlLetter(text[index + 1])) return undefined;
  let before = index;
  while (isRtlLetter(text[before - 1])) before -= 1;
  return /^[בוהשכלמ]{1,3}$/.test(text.slice(before, index)) ? 'prefix' : 'acronym';
}

/** Right-to-left letters together with numbers or left-to-right letters, where the bidi algorithm can reorder a value. */
export function hasMixedDirection(text: string): boolean {
  return RTL_LETTER.test(text) && (DIGIT.test(text) || LTR_LETTER.test(text));
}

/**
 * Quoted values on one line. A closing quote follows a character and ends a word. A quote after a prefix opens a value
 * only if its closing quote comes before any other opening quote; otherwise it is an acronym mark.
 */
function quotedRanges(text: string): [number, number][] {
  const ranges: [number, number][] = [];
  for (let start = 0; start < text.length; start += 1) {
    const closers = QUOTES[text[start]!];
    if (!closers || hebrewMark(text, start) === 'acronym') continue;
    const prefixed = hebrewMark(text, start) === 'prefix';
    let end = -1;
    for (let at = start + 1; at < text.length && text[at] !== '\n'; at += 1) {
      if (!closers.includes(text[at]!) || hebrewMark(text, at) === 'acronym') continue;
      if (!isSpace(text[at - 1]) && !isWordCharacter(text[at + 1])) { end = at; break; }
      if (prefixed || isSpace(text[at - 1])) break;
    }
    if (end > start + 1) {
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
 * Where a value has to keep its own reading order, as [start, end) ranges in order and without overlap: in text that
 * mixes right-to-left letters with numbers or left-to-right letters, each quoted value (quote marks included), each
 * `code` span and each side of an arrow, to be shown in its own bidi isolate, so "16 בספטמבר 20XX" never reads as
 * "16 בספטמבר 24". `context` is the whole line or block the text belongs to (the text itself by default). A range never
 * cuts through a person mention (@[name](mailto:…)), so the mention still shows as a chip.
 */
export function textIsolatedRanges(text: string, context = text): [number, number][] {
  if (!hasMixedDirection(context)) return [];
  const quoted = quotedRanges(text);
  const mentions = text.includes('@[') ? hyperParseMentions(text).filter(part => part.kind === 'mention') : [];
  const inMention = (at: number) => mentions.some(({ start, end }) => at > start && at < end);
  const ranges: [number, number][] = [];
  for (const range of [...quoted, ...arrowSideRanges(text, quoted)].sort((a, b) => a[0] - b[0]))
    if (range[0] >= (ranges.at(-1)?.[1] ?? 0) && !inMention(range[0]) && !inMention(range[1])) ranges.push(range);
  return ranges;
}
