/**
 * Blanks in a template line ("Dear RECIPIENT NAME,", "Sender’s Name", "STREET ADDRESS | CITY NAME") and filling them
 * without touching the text around them. The file review (hyper_word_review.py, `_blank_spans`) finds blanks by the
 * same rules, so what the rewrite fills is what the review checks.
 */

/** Capital words that only name a field to fill in, as in "PHONE NUMBER" or "SENDER’S FIRST AND LAST NAME". */
const HYPER_SLOT_WORDS = new Set('NAME NAMES FIRST LAST FULL PHONE NUMBER TEL TELEPHONE FAX MOBILE CELL EMAIL E-MAIL ADDRESS STREET CITY TOWN STATE ZIP CODE POSTCODE COUNTRY DATE DAY MONTH YEAR TITLE COMPANY ORGANIZATION ORGANISATION RECIPIENT SENDER POSITION JOB SIGNATURE WEBSITE'.split(' '));
const HYPER_SLOT_JOINERS = new Set(['AND', 'OR', 'OF', '&']);
/**
 * A capitalized word naming whose field it is. With one in front, field words count in any case ("Sender’s Name",
 * "Your Title"). Without one, a title-case "Phone Number" may be a table header and is not a blank.
 */
const HYPER_ROLE_WORDS = new Set('YOUR SENDER RECIPIENT CLIENT CUSTOMER OWNER CONTACT APPLICANT SIGNER'.split(' '));
const HYPER_SLOT_HINT = /\b(?:name|phone|number|e-?mail|address|street|city|town|zip|date|title|company|recipient|sender|signature|insert|enter|your)\b|שם|תאריך|טלפון|כתובת|נמען|שולח|חתימה|מיקוד|הכנס/i;
const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?|ב?(?:ינואר|פברואר|מרץ|אפריל|מאי|יוני|יולי|אוגוסט|ספטמבר|אוקטובר|נובמבר|דצמבר)';
/**
 * A sample date: up to three day or month words, then a sample year ("16, 20XX", "16 June 20XX"). It is one blank, so
 * the owner's date replaces the sample day too; the rest of the line ("Town, ", "Date: ") stays.
 */
const SAMPLE_DATE = new RegExp(`(?<![\\p{L}\\p{N}])(?:(?:${MONTH}|\\d{1,2}(?:st|nd|rd|th)?)(?![\\p{L}\\p{N}])[ \\t,./-]+){1,3}(?:\\d{2}XX|XXXX)(?![\\p{L}\\p{N}])`, 'giu');
/** A field name used as a label before its value ("Your Name: ____", "DATE: 3 May") is not a blank itself. */
const labelled = (text: string, end: number) => /^\s*:\s*\S/.test(text.slice(end));

/** A field-sized line such as a name, an address or a phone line. */
export const hyperOfficeShortLine = (text: string) => text.trim().split(/\s+/).length <= 6;
const bare = (word: string) => word.toUpperCase().replace(/[’']S?$/, '');

type Span = { start: number; end: number };

/** "Sender’s Name", "Your Title", "Recipient's first and last name": a capitalized role word and its field words. */
function roleSpans(text: string): Span[] {
  if (!hyperOfficeShortLine(text)) return [];
  const words = [...text.matchAll(/\p{L}[\p{L}’'-]*|&/gu)];
  const spans: Span[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i][0];
    if (!/^\p{Lu}/u.test(word) || !HYPER_ROLE_WORDS.has(bare(word))) continue;
    let end = -1;
    for (let j = i + 1; j < words.length; j++) {
      if (!/^[ \t]+$/.test(text.slice(words[j - 1].index! + words[j - 1][0].length, words[j].index))) break;
      const next = bare(words[j][0]);
      if (HYPER_SLOT_WORDS.has(next)) end = j;
      else if (!HYPER_SLOT_JOINERS.has(next)) break;
    }
    if (end > i && !labelled(text, words[end].index! + words[end][0].length)) {
      spans.push({ start: words[i].index!, end: words[end].index! + words[end][0].length });
      i = end;
    }
  }
  return spans;
}

/** The placeholder spans of a line in rule order: capital runs, XX numbers, bracketed and underlined blanks, role words. */
function placeholderSpans(text: string): Span[] {
  const spans: Span[] = [];
  for (const match of text.matchAll(/<<[^>\n]{1,80}>>|\{\{[^}\n]{1,80}\}\}/g)) spans.push({ start: match.index!, end: match.index! + match[0].length });
  for (const match of text.matchAll(/(?<![\p{L}\p{N}])[A-Z][A-Z’'&-]*(?:[ \t]+[A-Z][A-Z’'&-]*)*(?![\p{L}\p{N}])/gu)) {
    // Every word must name a field: "PVC CELL SAFETY REQUIREMENTS" is a heading, not a blank.
    const words = match[0].split(/\s+/).map(word => word.replace(/[’']S?$/, ''));
    // A lone field word ("the DATE column") is a blank only in a short line such as "Dear NAME,".
    if (words.some(word => HYPER_SLOT_WORDS.has(word)) && words.every(word => HYPER_SLOT_WORDS.has(word) || HYPER_SLOT_JOINERS.has(word))
      && (words.length > 1 || hyperOfficeShortLine(text)) && !labelled(text, match.index! + match[0].length)) spans.push({ start: match.index!, end: match.index! + match[0].length });
  }
  for (const match of text.matchAll(/(?<![\p{L}\p{N}])\p{N}*(?:X{2,}|x{2,})\p{N}*(?![\p{L}\p{N}])/gu)) spans.push({ start: match.index!, end: match.index! + match[0].length });
  for (const match of text.matchAll(/\[[^\]\n]{1,80}\]|<[^>\n]{1,80}>|\{[^}\n]{1,80}\}/g)) if (HYPER_SLOT_HINT.test(match[0])) spans.push({ start: match.index!, end: match.index! + match[0].length });
  for (const match of text.matchAll(/_{3,}/g)) spans.push({ start: match.index!, end: match.index! + match[0].length });
  spans.push(...roleSpans(text));
  // A span inside another is part of that blank: "NAME" in "Sender's NAME", "Your Name" in "[Your Name]", "{{Name}" in "{{Name}}".
  return spans.filter((span, i) => !spans.some((other, j) => j !== i && other.start <= span.start && span.end <= other.end
    && (other.end - other.start > span.end - span.start || j < i)));
}

/**
 * The placeholder parts of a paragraph: capital slot words, XX in numbers ("20XX"), bracketed or underlined blanks, and
 * a role word with its field in any case ("Sender’s Name"). Real capital words such as "PVC" are not placeholders.
 */
export function hyperOfficePlaceholders(text: string): string[] {
  return placeholderSpans(text).map(span => text.slice(span.start, span.end));
}

export type HyperOfficeBlank = { start: number; end: number; text: string };

/** Where a line's blanks are, in order, for filling. A sample date ("16, 20XX") is one blank with its day and month. */
export function hyperOfficeBlankSpans(text: string): HyperOfficeBlank[] {
  const spans = placeholderSpans(text);
  if (!spans.length) return [];
  for (const match of text.matchAll(SAMPLE_DATE)) spans.push({ start: match.index!, end: match.index! + match[0].length });
  const merged: Span[] = [];
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && span.start < last.end) last.end = Math.max(last.end, span.end);
    else merged.push({ ...span });
  }
  return merged.map(span => ({ ...span, text: text.slice(span.start, span.end) }));
}

/** The fixed text of a blank line: what comes before, between and after its blanks. */
export function hyperOfficeBlankFrame(text: string): string[] {
  const pieces: string[] = [];
  let at = 0;
  for (const span of hyperOfficeBlankSpans(text)) { pieces.push(text.slice(at, span.start)); at = span.end; }
  pieces.push(text.slice(at));
  return pieces;
}

/**
 * The line with each blank replaced by its value, everything around them kept: "Dear RECIPIENT NAME," and
 * ["Mia Stone"] give "Dear Mia Stone,". Undefined when the number of values does not match the blanks.
 */
export function hyperOfficeFillLine(text: string, values: readonly string[]): string | undefined {
  const spans = hyperOfficeBlankSpans(text);
  if (!spans.length || values.length !== spans.length || values.some(value => !value.trim())) return undefined;
  let out = '', at = 0;
  spans.forEach((span, index) => { out += text.slice(at, span.start) + values[index]; at = span.end; });
  return out + text.slice(at);
}

/**
 * The values a candidate line put in the blanks of `text`, when it keeps all of the line's fixed text in order
 * ("Dear Mia Stone," for "Dear CLIENT NAME," gives ["Mia Stone"]); undefined when any fixed text changed.
 */
export function hyperOfficeFrameMatch(text: string, candidate: string): string[] | undefined {
  return frameExec(text, candidate)?.slice(1);
}

const escape = (piece: string) => piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * The candidate matched against the line's fixed text in order, with a group per blank. Each group tries the blank's
 * own text first, so a blank still open keeps its whole text: "Dear [First Name] [Last Name]," does not split inside
 * "[First Name]". The first try keeps a blank's own text out of other values, so "Dear Mia Rose [Last Name]," leaves
 * "[Last Name]" open; a value that holds its blank's words ("NEW YORK CITY" for "CITY") then matches on the second.
 */
function frameExec(text: string, candidate: string): RegExpExecArray | undefined {
  const spans = hyperOfficeBlankSpans(text);
  if (!spans.length) return undefined;
  const frame = hyperOfficeBlankFrame(text).map(escape);
  const pattern = (strict: boolean) => new RegExp(`^${frame[0]}${spans.map((span, i) => {
    const own = escape(span.text);
    return `(${own}|${strict ? `(?:(?!${own})[\\s\\S])+?` : '[\\s\\S]+?'})${frame[i + 1]}`;
  }).join('')}$`, 'du');
  return pattern(true).exec(candidate) ?? pattern(false).exec(candidate) ?? undefined;
}

/**
 * Whether a value fills its blank rather than keeping part of it: "Sender's Noa Levin", "Noa Levin Name" and
 * "SENDER'S NAME" for "Sender’s Name", or "RECIPIENT Erin Watts" for "RECIPIENT NAME", fill nothing.
 */
export function hyperOfficeValueFills(blank: string, value: string): boolean {
  const words = (text: string) => (text.match(/\p{L}[\p{L}’'-]*/gu) ?? []).map(word => ({ word, key: bare(word) }));
  const own = words(blank), given = words(value);
  if (!value.trim() || (given.length && given.map(w => w.key).join(' ') === own.map(w => w.key).join(' '))) return false;
  const keys = new Set(own.map(w => w.key));
  if (given.some(({ word, key }) => keys.has(key) && (HYPER_ROLE_WORDS.has(key) || (word === word.toUpperCase() && HYPER_SLOT_WORDS.has(key))))) return false;
  // The blank's last field word left at the end of the value: only the words before it were replaced.
  return !(own.length > 1 && given.at(-1)?.key === own.at(-1)!.key && HYPER_SLOT_WORDS.has(own.at(-1)!.key));
}

/** A blank line that keeps its fixed text and has every blank filled. */
export function hyperOfficeBlankLineFilled(text: string, candidate: string): boolean {
  const spans = hyperOfficeBlankSpans(text);
  const values = hyperOfficeFrameMatch(text, candidate);
  return Boolean(values && values.every((value, i) => hyperOfficeValueFills(spans[i].text, value)));
}

/**
 * The blanks of a template line still open in its current text. They are placed by the line's fixed text, not by
 * reading the current text again: a quoted pair that filled "STREET ADDRESS" can make the line too long for "Recipient
 * Name" to be read as a blank on its own, and "CITY" in "123 CITY ROAD | CITY" is only the blank after the "|". When a
 * quoted pair changed fixed text, a blank is still open only where its words stand whole.
 */
export function hyperOfficeOpenBlanks(source: string, current: string): HyperOfficeBlank[] {
  const spans = hyperOfficeBlankSpans(source);
  if (current === source) return spans;
  const framed = frameExec(source, current);
  if (framed) return spans.flatMap((span, i) => {
    const [start, end] = framed.indices![i + 1]!;
    return framed[i + 1] === span.text ? [{ start, end, text: span.text }] : [];
  });
  const open: HyperOfficeBlank[] = [];
  let at = 0;
  for (const span of spans) {
    const whole = new RegExp(`(?<![\\p{L}\\p{N}])${escape(span.text)}(?![\\p{L}\\p{N}])`, 'gu');
    whole.lastIndex = at;
    const found = whole.exec(current);
    if (!found) continue;
    open.push({ start: found.index, end: found.index + span.text.length, text: span.text });
    at = found.index + span.text.length;
  }
  return open;
}

/** The line with the given blanks replaced by their values, in order. */
export function hyperOfficeFillSpans(text: string, spans: readonly HyperOfficeBlank[], values: readonly string[]): string {
  let out = '', at = 0;
  spans.forEach((span, index) => { out += text.slice(at, span.start) + values[index]; at = span.end; });
  return out + text.slice(at);
}

/**
 * A whole value given for a one-blank line, as the line it becomes. A value that already is the filled line (the owner
 * quoted "Dear Mia," for "Dear NAME,") stays; otherwise the value fills the blank. Undefined for a line with several
 * blanks: one value cannot say which part goes where.
 */
export function hyperOfficeFrameValue(text: string, value: string): string | undefined {
  const spans = hyperOfficeBlankSpans(text);
  if (!spans.length || hyperOfficeBlankLineFilled(text, value)) return value;
  return spans.length === 1 ? hyperOfficeFillLine(text, [value]) : undefined;
}

/** Owner requests that ask only for the blanks: "just fill in the names", "keep everything else as it is". */
export function hyperOfficeFillOnly(request: string): boolean {
  request = request.replace(/[’‘]/g, "'");
  // "Fill in the name and reword the opening" asks for new wording as well: that goes through the planner. "Do not
  // rewrite anything" does not.
  if (/(?<!\b(?:not|never|don't|without|no|no need to)\s+(?:\w+\s+)?)\b(?:re-?word|re-?write|rephrase|reformulate|translate|shorten|expand|improve|polish|make\s+[^.!?]{0,40}\b(?:more|less)\b|change\s+the\s+(?:wording|tone|style))|(?<!(?:אל|בלי|לא|ללא)\s+(?:\S+\s+)?)(?<!\S)\S*(?:נסח|שכתב|תרגמ|קצר|שפר)/i.test(request)) return false;
  return /\b(?:just|only)\s+(?:fill|put|insert|add)\b|\bfill\s+(?:in\s+)?only\b|\bonly\s+the\s+blanks\b|\bkeep\s+(?:everything|all|the\s+rest)\s+(?:else\s+)?(?:in\s+the\s+(?:template|letter|document)\s+)?(?:as\s+(?:it\s+)?is|the\s+same|unchanged)|\bchange\s+nothing\s+else\b|רק\s+(?:למלא|תמלא|מלא)|מלא\s+רק|(?:השאר|תשאיר|להשאיר)\s+(?:את\s+)?כל\s+(?:השאר|היתר)/i.test(request);
}
