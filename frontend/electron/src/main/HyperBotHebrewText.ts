/**
 * Hebrew in generated Word and PowerPoint files: which text is Hebrew, and which paragraphs are
 * right-to-left. Word proofs a run with its complex-script language only when the run is
 * right-to-left, so Hebrew gets its own runs; PowerPoint proofs by the run's lang. Mirrors the
 * Artifact Runtime's hyper_office_direction rules for newly written text.
 */

export const HYPER_HEBREW_LANGUAGE = 'he-IL';

export interface HyperDirectionSegment { text: string; hebrew: boolean }

const HEBREW = /[\u0590-\u05FF\uFB1D-\uFB4F]/u;
const RIGHT_TO_LEFT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/u;
const LETTER = /\p{L}/u;
const DIGIT = /\p{Nd}/u;

type Direction = 'r' | 'l';
const direction = (char: string): Direction | undefined =>
  RIGHT_TO_LEFT.test(char) ? 'r' : LETTER.test(char) ? 'l' : undefined;

/** More Hebrew letters than Latin (left-to-right) letters. */
export function hyperMostlyHebrew(text: string): boolean {
  let hebrew = 0;
  let latin = 0;
  for (const char of text) {
    if (HEBREW.test(char) && LETTER.test(char)) hebrew++;
    else if (direction(char) === 'l') latin++;
  }
  return hebrew > latin;
}

/**
 * Split text into Hebrew and other runs. Digits join the letters before them, as when typed.
 * Spaces and punctuation between text of one direction join it; between directions, and at
 * the edges, they follow the paragraph direction (`rtl`), as the bidirectional algorithm does.
 */
export function hyperDirectionSegments(text: string, rtl: boolean): HyperDirectionSegment[] {
  const chars = Array.from(text);
  const kind: (Direction | 'D' | undefined)[] = chars.map(char => direction(char) ?? (DIGIT.test(char) ? 'D' : undefined));
  const hebrew: (boolean | undefined)[] = chars.map((char, i) => kind[i] === 'r' || kind[i] === 'l' ? HEBREW.test(char) : undefined);
  for (let i = 1; i < chars.length - 1; i++) {
    if (kind[i] === undefined && '.,:/-'.includes(chars[i]!) && kind[i - 1] === 'D' && kind[i + 1] === 'D') kind[i] = 'D';
  }
  const strong = (i: number) => kind[i] === 'r' || kind[i] === 'l';
  for (let i = 0; i < chars.length; i++) {
    if (kind[i] !== 'D') continue;
    let source = -1;
    for (let k = i - 1; k >= 0 && source < 0; k--) if (strong(k)) source = k;
    for (let k = i + 1; k < chars.length && source < 0; k++) if (strong(k)) source = k;
    kind[i] = source < 0 ? undefined : kind[source];
    hebrew[i] = source < 0 ? undefined : hebrew[source];
  }
  const edge: Direction = rtl ? 'r' : 'l';
  for (let i = 0; i < chars.length;) {
    if (kind[i] !== undefined) { i++; continue; }
    let end = i;
    while (end < chars.length && kind[end] === undefined) end++;
    const before = i > 0 ? i - 1 : -1;
    const after = end < chars.length ? end : -1;
    const beforeDirection = before >= 0 ? kind[before] : edge;
    const afterDirection = after >= 0 ? kind[after] : edge;
    let source: number;
    if (beforeDirection === afterDirection) source = before >= 0 ? before : after;
    else if (before >= 0 && beforeDirection === edge) source = before;
    else if (after >= 0 && afterDirection === edge) source = after;
    else source = -1;
    for (let k = i; k < end; k++) {
      kind[k] = source >= 0 ? kind[source] : edge;
      hebrew[k] = source >= 0 ? hebrew[source] : rtl;
    }
    i = end;
  }
  const segments: HyperDirectionSegment[] = [];
  chars.forEach((char, i) => {
    const isHebrew = Boolean(hebrew[i]);
    const last = segments.at(-1);
    if (last && last.hebrew === isHebrew) last.text += char;
    else segments.push({ text: char, hebrew: isHebrew });
  });
  return segments;
}
