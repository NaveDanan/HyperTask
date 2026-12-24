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
const PAIRS: Record<string, string> = { '(': ')', '[': ']', '{': '}', '<': '>' };

type Direction = 'r' | 'l';
const direction = (char: string): Direction | undefined =>
  RIGHT_TO_LEFT.test(char) ? 'r' : LETTER.test(char) ? 'l' : undefined;

export const hyperHasHebrew = (text: string) => HEBREW.test(text);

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

/** Right-to-left letters (of any script) and Latin (left-to-right) letters. */
function letterCounts(text: string) {
  let rtl = 0;
  let latin = 0;
  for (const char of text) {
    if (!LETTER.test(char)) continue;
    if (direction(char) === 'r') rtl++;
    else latin++;
  }
  return { rtl, latin };
}

/**
 * Paragraph direction for the newly written lines of one document or slide (`texts`): a mostly Hebrew
 * line is right-to-left. A mixed line, whose first letter is in one direction and most letters in the
 * other ("Dear <Hebrew name>,", "Microsoft <Hebrew sentence>"), takes the direction of the rest of the
 * text when that has more letters of one direction, and a line with no letters takes the direction of
 * the document's letters. So an English greeting stays left-to-right with
 * its Hebrew name in right-to-left runs, and a Hebrew sentence stays right-to-left. Mirrors the
 * Artifact Runtime's hyper_office_direction.
 */
export function hyperLineDirection(texts: readonly string[]): (line: string) => boolean {
  const total = letterCounts(texts.join('\n'));
  return line => {
    const own = letterCounts(line);
    const mostly = hyperMostlyHebrew(line) ? 'r' : own.latin > own.rtl ? 'l' : undefined;
    // A line without letters (a phone number, a date, a total) follows the document: it sits on the same side as the
    // text around it, so the phone line of a Hebrew letter is not left on the left.
    if (!mostly) return !own.rtl && !own.latin && total.rtl > total.latin;
    // Direction marks count as the Artifact Runtime counts them (Unicode bidi classes R and L).
    const first = Array.from(line).map(char => char === '\u200F' ? 'r' : char === '\u200E' ? 'l' : direction(char)).find(Boolean);
    if (!first || first === mostly) return mostly === 'r';
    const rtl = total.rtl - own.rtl;
    const latin = total.latin - own.latin;
    return rtl === latin ? mostly === 'r' : rtl > latin;
  };
}

/**
 * Split text into Hebrew and other runs. Digits join the letters before them, as when typed;
 * a signed or percent number (+972-3-555-1234, 12.5%) stays left to right, because Word moves
 * its sign or percent in a right-to-left run. Brackets pair up. Spaces and punctuation between
 * text of one direction join it; between directions, and at the edges, they follow the
 * paragraph direction (`rtl`), as the bidirectional algorithm does.
 */
export function hyperDirectionSegments(text: string, rtl: boolean): HyperDirectionSegment[] {
  const chars = Array.from(text);
  const count = chars.length;
  const kind: (Direction | 'D' | undefined)[] = chars.map(char => direction(char));
  const hebrew: (boolean | undefined)[] = chars.map((char, i) => kind[i] ? HEBREW.test(char) : undefined);
  const isDigit = (i: number) => i < count && DIGIT.test(chars[i]!);
  for (let i = 0; i < count;) {
    const signed = '+-\u2212'.includes(chars[i]!) && isDigit(i + 1) && (i === 0 || !(kind[i - 1] || isDigit(i - 1)));
    if (!signed && !isDigit(i)) { i++; continue; }
    let end = i + 1;
    while (end < count && (isDigit(end) || ('.,:/-'.includes(chars[end]!) && isDigit(end + 1)))) end++;
    const percent = end < count && '%\u066A\u2030'.includes(chars[end]!);
    if (percent) end++;
    for (let k = i; k < end; k++) {
      kind[k] = signed || percent ? 'l' : 'D';
      hebrew[k] = signed || percent ? false : undefined;
    }
    i = end;
  }
  const strong = (i: number) => kind[i] === 'r' || kind[i] === 'l';
  for (let i = 0; i < count; i++) {
    if (kind[i] !== 'D') continue;
    let source = -1;
    for (let k = i - 1; k >= 0 && source < 0; k--) if (strong(k)) source = k;
    for (let k = i + 1; k < count && source < 0; k++) if (strong(k)) source = k;
    kind[i] = source < 0 ? undefined : kind[source];
    hebrew[i] = source < 0 ? undefined : hebrew[source];
  }
  const edge: Direction = rtl ? 'r' : 'l';
  // Bracket pairs take one direction: the paragraph's when it occurs inside, else the other one
  // when the text inside and before the pair both have it.
  const open: number[] = [];
  for (let i = 0; i < count; i++) {
    if (kind[i] !== undefined) continue;
    if (PAIRS[chars[i]!]) { open.push(i); continue; }
    const start = open.at(-1);
    if (start === undefined || PAIRS[chars[start]!] !== chars[i]) continue;
    open.pop();
    const inside = new Set(kind.slice(start + 1, i).filter(Boolean));
    if (!inside.size) continue;
    let before: Direction | 'D' | undefined;
    for (let k = start - 1; k >= 0 && !before; k--) before = kind[k];
    const pair: Direction = inside.has(edge) ? edge : before && inside.has(before) ? before as Direction : edge;
    for (const k of [start, i]) { kind[k] = pair; hebrew[k] = pair === 'r'; }
  }
  for (let i = 0; i < count;) {
    if (kind[i] !== undefined) { i++; continue; }
    let end = i;
    while (end < count && kind[end] === undefined) end++;
    const before = i > 0 ? i - 1 : -1;
    const after = end < count ? end : -1;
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
