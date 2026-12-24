/**
 * What the owner asked for an attached Word file, read from their own words (English and Hebrew), without a model.
 *
 * A new document never has the attached file's pictures, frames, headers, footers, colours or styles. So when the owner
 * asks to keep the design, or to translate or change the attached file without asking for a new, separate document,
 * the file must be edited in place (bot_artifact_edit), and HyperBotsRuntime refuses a call that would build a new one.
 * The phrase test is a heuristic: it errs toward editing, and an explicit "new document" request always creates one.
 */

export type HyperBotWordLanguage = 'he' | 'en';

export interface HyperBotWordIntent {
  /** The language the owner asked the file to be in, when they asked for a translation. */
  translate?: HyperBotWordLanguage;
  /** Keep the design, layout, format or look. */
  keepDesign: boolean;
  /** Change, fix, update or fill the attached file itself. */
  change: boolean;
  /** A new, separate document, from scratch or with a new design. */
  newDocument: boolean;
  /** The attached file must be edited in place: a newly built document cannot be the answer. */
  editInPlace: boolean;
}

// "Into a formal Hebrew": up to two words between, never a language or "from" ("into Hebrew from English" is into Hebrew).
const INTO_HEBREW = /\b(?:into|to)\s+(?:a\s+|an\s+)?(?:(?!(?:english|hebrew|from)\b)[a-z]+\s+){0,2}?hebrew\b|\bhebrew\s+(?:version|translation|copy)\b|לעברית/i;
const INTO_ENGLISH = /\b(?:into|to)\s+(?:a\s+|an\s+)?(?:(?!(?:english|hebrew|from)\b)[a-z]+\s+){0,2}?english\b|\benglish\s+(?:version|translation|copy)\b|לאנגלית/i;
const IN_HEBREW = /\bin\s+hebrew\b|בעברית/i;
const IN_ENGLISH = /\bin\s+english\b|באנגלית/i;
const TRANSLATE = /\btranslat\w*|(?:^|[\s"'(])[ולש]?(?:תרגמ|תרגם|לתרגם|תרגום|תתרגמ)/i;

const KEEP_DESIGN = [
  /\b(?:keep|keeping|kept|preserve|preserving|retain|retaining|maintain|maintaining)\s+(?:all\s+)?(?:of\s+)?(?:the\s+|its\s+|their\s+|my\s+|our\s+|this\s+)?(?:original\s+|same\s+|existing\s+|current\s+)?(?:design|layout|format|formatting|look|style|styling|template|branding|logo)\b/i,
  /\b(?:same|identical|original|exact)\s+(?:design|layout|format|formatting|look|style|template)\b/i,
  /\b(?:don'?t|do\s+not|without)\s+(?:change|changing|touch|touching|losing|lose|break|breaking)\s+(?:the\s+|its\s+)?(?:design|layout|format|formatting|look|style)\b/i,
  /\b(?:use|using)\s+(?:the\s+|this\s+|my\s+|our\s+)?(?:attached\s+|enclosed\s+|uploaded\s+)?(?:[a-z]+\s+){0,2}?(?:as|like)\s+(?:a\s+|the\s+)?template\b/i,
  /כתבנית|בתבנית\s+(?:ה)?מצורפת/,
  /(?:שמור|שמרי|שמרו|לשמור|תשמור|תשמרי|שומר|שומרת|ישמור)\s+(?:על\s+)?(?:את\s+)?(?:ה)?(?:עיצוב|מבנה|פורמט|תבנית|מראה|סגנון|לוגו)/,
  /(?:אותו|באותו|אותה|באותה)\s+(?:ה)?(?:עיצוב|מבנה|פורמט|תבנית|מראה|סגנון)/,
  /(?:העיצוב|המבנה|הפורמט|המראה)\s+(?:ה)?(?:מקורי|נשאר|יישאר|זהה)/,
  /(?:בלי|מבלי|אל\s+ת)\s*(?:לשנות|תשנה|תשני)\s+(?:את\s+)?(?:ה)?(?:עיצוב|מבנה|פורמט)/,
];

const FILE_WORD = String.raw`(?:word\s+)?(?:file|document|doc|docx|letter|form|template|contract|memo|report|cv|resume)`;
const CHANGE = [
  new RegExp(String.raw`\b(?:edit|update|change|fix|correct|revise|modify|amend|proofread|fill\s+(?:in|out)|complete|adjust|rewrite|reword|turn)\b[^.?!\n]{0,80}\b(?:the\s+|this\s+|my\s+|our\s+)?(?:attached|enclosed|uploaded)\b`, 'i'),
  new RegExp(String.raw`\b(?:attached|enclosed|uploaded)\s+${FILE_WORD}\b[^.?!\n]{0,80}\b(?:edit|update|change|fix|correct|revise|modify|amend|proofread|fill|complete|adjust|rewrite|reword|replace)\b`, 'i'),
  /\bin\s+(?:the\s+|this\s+)?(?:attached|enclosed|uploaded)\s+(?:word\s+)?(?:file|document|doc|docx|letter)\b/i,
  /(?:ערוך|ערכי|לערוך|עדכן|עדכני|לעדכן|שנה|שני|לשנות|תקן|תקני|לתקן|מלא|מלאי|למלא|הפוך|הפכי|להפוך)[^.?!\n]{0,60}(?:המצורף|המצורפת|שצירפתי|שמצורף|שמצורפת)/,
  /(?:המצורף|המצורפת|שצירפתי)[^.?!\n]{0,60}(?:ערוך|ערכי|לערוך|עדכן|עדכני|לעדכן|שנה|שני|לשנות|תקן|תקני|לתקן|מלא|מלאי|למלא)/,
];

const NEW_DOCUMENT = [
  // "A new, separate Hebrew thank-you note": the words between describe the document; "a new closing to the letter"
  // is new content for the letter, so a linking word (to, for, of, in…) between them does not count.
  /\b(?:brand[-\s]new|new|separate|fresh|blank|different)\b(?:[\s,]+(?:and\s+)?(?!(?:to|for|of|in|on|into|from|at|by|with|about|the|this|that|my|our|your|its|their|his|her)\b)[\w-]+){0,3}?\s+(?:word\s+)?(?:file|document|doc|docx|letter|note|memo|email|message|reply|summary|design|layout)\b/i,
  /\bfrom\s+scratch\b/i,
  /\b(?:don'?t|do\s+not|no\s+need\s+to)\s+(?:keep|preserve|use)\s+(?:the\s+|its\s+)?(?:original\s+)?(?:design|layout|format|template)\b/i,
  /(?:מסמך|קובץ|מכתב)\s+(?:\S+\s+)?(?:חדש|נפרד|ריק)/,
  /מאפס|עיצוב\s+חדש|בעיצוב\s+אחר|מבנה\s+חדש/,
];

/**
 * A negated clause ("do not create a new document", "don't keep the design", "בלי מסמך חדש"): from the negation to the
 * end of its clause. Phrases asking for or against a new document or the design are read with these clauses removed,
 * so "Translate it. Do not create a new document." is not a request for one.
 */
const NEW_WORD = String.raw`(?:(?:and|or)\s+)?(?:a\s+|an\s+)?(?:brand[-\s]new|new|separate|fresh|blank|different)\b`;
const NEW_WORD_HE = String.raw`ו?(?:חדש|חדשה|נפרד|נפרדת|ריק|ריקה)`;
// A clause ends at a sentence sign, "but", "instead" or "rather"; a comma, "and" or ו ends it too, unless another
// word for a new document follows ("Do not create a new, separate document" stays negated to its end).
const NEGATED = new RegExp(String.raw`(?:\b(?:do\s+not|does\s+not|don['’]?t|doesn['’]?t|never|no\s+need\s+to|no|not|without)\b|(?:^|\s)(?:אל|לא|ללא|בלי|מבלי|אין\s+צורך)(?=\s))`
  + String.raw`(?:(?![.;:!?\n]|,(?!\s*(?:${NEW_WORD}|${NEW_WORD_HE}))|\b(?:but|instead|rather)\b|\band\b(?!\s+(?:a\s+|an\s+)?(?:brand[-\s]new|new|separate|fresh|blank|different)\b)|\s(?:אבל|אלא)\s|\sו(?!(?:חדש|חדשה|נפרד|נפרדת|ריק|ריקה)(?:\s|$|[.,;:!?]))).)*`, 'giu');
/** KEEP_DESIGN patterns that are themselves negations ("don't change the design"); they read the whole request. */
const KEEP_DESIGN_NEGATED = new Set([KEEP_DESIGN[2], KEEP_DESIGN[8]]);
/** NEW_DOCUMENT patterns that are themselves negations ("don't keep the design"). */
const NEW_DOCUMENT_NEGATED = new Set([NEW_DOCUMENT[2]]);

const SAVE_AS_NEW = /\b(?:save|saved|saving|store|export|return|give\s+(?:it\s+)?(?:back|to\s+me))\b(?:\s+(?:it|this|that|them|the\s+[\w-]+(?:\s+[\w-]+)?))?\s+(?:as|in|into|to)\s+(?:a\s+|an\s+)?(?:new|separate)\s+(?:word\s+)?(?:file|document|copy|doc|docx)\b|(?:שמור|שמרי|לשמור)\s+(?:את\s+זה\s+|אותו\s+)?(?:כ|ב)(?:קובץ|מסמך)\s+(?:חדש|נפרד)/gi;

/**
 * The owner's request for an attached Word file. `request` is the owner's own text for this run (never a tool result);
 * `names` are the attached files' names: a request naming one ("Update the address in letter.docx") is about the
 * attached file as much as one saying "the attached letter".
 */
export function hyperBotWordIntent(request: string, names: readonly string[] = []): HyperBotWordIntent {
  let text = request.normalize('NFC');
  // Longest first, so "Offer letter.docx" is not read as "letter.docx"; in both languages, so either's phrases match.
  // A name without its extension counts when it reads as a file name ("Offer-letter", "Letter-B", "Q3report"), not as
  // a plain word: with "letter.docx" attached, "Write a new letter" asks for a new letter, not about the file.
  const stems = names.map(name => name.normalize('NFC').replace(/\.[a-z0-9]+$/i, '')).filter(stem => stem.length >= 3 && /[\p{N}_.\-\s]|\p{Ll}\p{Lu}/u.test(stem));
  for (const name of [...names, ...stems].sort((a, b) => b.length - a.length)) text = text.replace(fileNamePattern(name), 'the attached file הקובץ המצורף');
  const translating = TRANSLATE.test(text);
  const intoHebrew = INTO_HEBREW.test(text), intoEnglish = INTO_ENGLISH.test(text);
  let translate: HyperBotWordLanguage | undefined;
  // "Turn this English letter into Hebrew": the target follows "into", "to" or ל. "In Hebrew" names it only beside "translate".
  if (intoHebrew !== intoEnglish) translate = intoHebrew ? 'he' : 'en';
  else if (translating && IN_HEBREW.test(text) !== IN_ENGLISH.test(text)) translate = IN_HEBREW.test(text) ? 'he' : 'en';
  const affirmed = text.replace(NEGATED, ' ');
  const keepDesign = KEEP_DESIGN.some(pattern => pattern.test(KEEP_DESIGN_NEGATED.has(pattern) ? text : affirmed));
  // A translation whose language is unclear still changes the attached file.
  const change = translating || CHANGE.some(pattern => pattern.test(text));
  // "Save it as a new file" names where the result goes, not a request to build a new document.
  const newDocument = NEW_DOCUMENT.some(pattern => pattern.test((NEW_DOCUMENT_NEGATED.has(pattern) ? text : affirmed).replace(SAVE_AS_NEW, ' ')));
  // Keeping the design always means editing: no new document has the original's design. Otherwise an explicit new,
  // separate document wins over a translation or change.
  const editInPlace = keepDesign || ((Boolean(translate) || change) && !newDocument);
  return { ...(translate && { translate }), keepDesign, change, newDocument, editInPlace };
}

/** A Word file by name (.docx). */
export const hyperBotIsWordName = (name: unknown) => typeof name === 'string' && /\.docx$/i.test(name.trim());

/**
 * The files a request is about: those whose name, or name without its extension (three characters or more), the
 * request mentions; every file when it mentions none.
 */
export function hyperBotNamedFiles<T extends { name: string }>(files: readonly T[], request: string): T[] {
  const named = namedOnly(files, request);
  return named.length ? named : [...files];
}

/**
 * The files a translation is asked for: those named in a sentence or clause that asks to translate ("Translate
 * letter.docx into Hebrew; also fix report.docx, keeping it in English" is about letter.docx), else every file the
 * request is about.
 */
export function hyperBotTranslationFiles<T extends { name: string }>(files: readonly T[], request: string): T[] {
  const clauses = request.normalize('NFC').split(/[.;!?]+(?=\s|$)|\n/).filter(clause => TRANSLATE.test(clause) || INTO_HEBREW.test(clause) || INTO_ENGLISH.test(clause));
  const named = new Set(clauses.flatMap(clause => namedOnly(files, clause)));
  return named.size ? files.filter(file => named.has(file)) : hyperBotNamedFiles(files, request);
}

/** The files `request` names by whole name, else by name without extension; none when it names none. */
function namedOnly<T extends { name: string }>(files: readonly T[], request: string): T[] {
  const text = request.normalize('NFC');
  // A whole file name wins over a name without its extension; each is matched as a whole word, so "letter.docx" is
  // not named by "newsletter.docx" and "letter" is not named by "letters".
  // Longest first, each found name taken out of the text: "Offer letter.docx" does not also name "letter.docx".
  const pick = (names: { file: T; name: string }[]) => {
    let rest = text;
    const found = new Set<T>();
    for (const { file, name } of [...names].sort((a, b) => b.name.length - a.name.length)) {
      if (!fileNamePattern(name).test(rest)) continue;
      found.add(file);
      rest = rest.replace(fileNamePattern(name), ' ');
    }
    return files.filter(file => found.has(file));
  };
  const named = pick(files.map(file => ({ file, name: file.name })));
  if (named.length) return named;
  return pick(files.map(file => ({ file, name: file.name.normalize('NFC').replace(/\.[a-z0-9]+$/i, '') })).filter(row => row.name.length >= 3));
}

/** Whether a request names a file by its whole name, as a whole word. */
export const hyperBotMentionsFile = (request: string, name: string) => fileNamePattern(name).test(request.normalize('NFC'));

/**
 * `name` as a whole word in a request, in any case. A Hebrew preposition joined with a hyphen ("ב-letter.docx") may come
 * before it, so may one joined directly to a name that starts in another script ("בletter.docx").
 */
function fileNamePattern(name: string) {
  const text = name.normalize('NFC');
  const prefix = /^[\u05D0-\u05EA]/.test(text) ? '[בהוכלמש]{1,3}-' : '[בהוכלמש]{1,3}-?';
  return new RegExp(String.raw`(?:(?<![\p{L}\p{N}_.-])|(?<=(?:^|[^\p{L}\p{N}_.-])${prefix}))${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\p{L}\p{N}_])`, 'giu');
}

const HEBREW_LETTER = /[\u05D0-\u05EA]/gu;
const LATIN_LETTER = /[A-Za-z\u00C0-\u024F]/gu;
const ADDRESS = /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b|\b(?:https?:\/\/|www\.)\S+/giu;
const ACRONYM = /^[A-Z0-9&.\-/]{2,6}$/u;
/**
 * A short code left as it is in a translation (VAT, Q3, HTML, B.SC): an uppercase token of up to six characters that
 * has a digit or a sign, at most three letters, or at most one vowel. An uppercase word (DATE, TOTAL, SENDER) is not one.
 */
const isAcronym = (word: string) => ACRONYM.test(word) &&
  (/[0-9&.\-/]/.test(word) || word.length <= 3 || (word.match(/[AEIOU]/g) ?? []).length <= 1);

/** Which language a line is mostly written in, by its letters; undefined for a line with no letters. */
export function hyperBotLineLanguage(text: string): HyperBotWordLanguage | undefined {
  const hebrew = (text.match(HEBREW_LETTER) ?? []).length, latin = (text.match(LATIN_LETTER) ?? []).length;
  if (!hebrew && !latin) return undefined;
  return hebrew >= latin ? 'he' : 'en';
}

/**
 * Lines of a translated file still in the other language: they were not translated. Words the owner typed in the
 * request (a brand or a name they gave), e-mail and web addresses and short codes (isAcronym) do not count, and neither does a
 * line whose letters are mostly in the requested language.
 */
export function hyperBotUntranslatedLines<T extends { id: string; text: string; backup?: boolean }>(
  lines: readonly T[], language: HyperBotWordLanguage, request: string,
): T[] {
  // Names and brands the owner typed stay as typed: a capitalized word inside a sentence, or a word with digits or inner
  // capitals. An ordinary word ("Translate the date too") is still checked, and so is every word in a script without
  // capitals (Hebrew): a request written in Hebrew names its words to translate, not to keep.
  const asked = request.normalize('NFC');
  const owner = new Set<string>();
  for (const match of asked.matchAll(/[\p{L}\p{N}]+/gu)) {
    const word = match[0], before = asked.slice(0, match.index).trimEnd();
    const name = /\p{N}/u.test(word) || /\p{Lu}/u.test(word.slice(1))
      || (/^\p{Lu}/u.test(word) && before !== '' && !/[.!?:\n]$/.test(before));
    if (name) owner.add(word.toLowerCase());
  }
  return lines.filter(line => {
    if (line.backup || !line.text.trim()) return false;
    const words = line.text.normalize('NFC').replace(ADDRESS, ' ').split(/[^\p{L}\p{N}&.\-/]+/u)
      .filter(word => word && !owner.has(word.toLowerCase().replace(/^[.\-/]+|[.\-/]+$/g, '')) && !isAcronym(word));
    const rest = words.join(' ');
    const hebrew = (rest.match(HEBREW_LETTER) ?? []).length, latin = (rest.match(LATIN_LETTER) ?? []).length;
    return language === 'he' ? latin >= 2 && latin > hebrew : hebrew >= 2 && hebrew > latin;
  });
}

/**
 * One line of a Word or PowerPoint file as the Artifact Runtime's `blocks` command numbers it; `apply-blocks` (line
 * edits) takes the same ids. `backup` marks Word's hidden copy of a text box (mc:Fallback); `backupId` is the hidden
 * copy of a shown line.
 */
export type HyperBotOfficeLine = { id: string; part: string; text: string; body: boolean; backup: boolean; backupId?: string };
/**
 * One part of a numbered line list: at most this many lines, or this much JSON. The budget leaves room for the file's
 * text beside the lines in one stored tool result (HyperAgentOutput MAX_RESULT), so no line is cut away unannounced.
 */
const LINE_PAGE_LINES = 300;
export const HYPER_BOT_LINE_PAGE_JSON = 8_000;

/** The shown lines (no empty lines, no hidden backup copies) from `offset`, one part at a time; `part` only off the main body. */
export function hyperBotLinePage(lines: readonly HyperBotOfficeLine[], offset = 0) {
  const shown = lines.filter(line => line.text.trim() && !line.backup);
  const page: { id: string; part?: string; text: string; more?: number }[] = [];
  let chars = 0, index = offset;
  for (; index < shown.length && page.length < LINE_PAGE_LINES; index++) {
    const line = shown[index]!;
    let entry: { id: string; part?: string; text: string; more?: number } = { id: line.id, ...(!line.body && { part: line.part }), text: line.text };
    const sizeOf = (row: typeof entry) => JSON.stringify(row).replace(/</g, '\\u003c').length + 1;
    let size = sizeOf(entry);
    if (page.length && chars + size > HYPER_BOT_LINE_PAGE_JSON) break;
    // A single line longer than a whole part: its start, and how many characters were left out (the text part has them).
    for (let keep = line.text.length; size > HYPER_BOT_LINE_PAGE_JSON && keep > 0;) {
      keep = Math.max(0, Math.floor(keep * HYPER_BOT_LINE_PAGE_JSON / size) - 32);
      if (/[\uD800-\uDBFF]/.test(line.text[keep - 1] ?? '')) keep -= 1;
      entry = { ...entry, text: line.text.slice(0, keep), more: line.text.length - keep };
      size = sizeOf(entry);
    }
    chars += size;
    page.push(entry);
  }
  return { lines: page, total: shown.length, nextLineOffset: index < shown.length ? index : null };
}
