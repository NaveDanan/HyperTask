/**
 * What the owner asked for an attached Word file, read from their own words (English and Hebrew), without a model.
 *
 * A new document never has the attached file's pictures, frames, headers, footers, colours or styles. So when the owner
 * unmistakably asks for the attached file itself, to keep its design or to translate it, the file must be edited in
 * place (bot_artifact_edit), and HyperBotsRuntime refuses a call that would build a new one. The phrase test is a
 * heuristic that errs toward allowing: a misread request is not refused, and HyperTask still says under the reply when a
 * new document does not carry an attached file's logo or layout (HyperBotsRuntime newDocumentNotes).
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
  /**
   * The owner unmistakably asked for the attached file itself, to keep its design or to translate it, and not for a
   * different kind of document made from it: a newly built document cannot be the answer. A change alone (fix, update,
   * fill) does not set it.
   */
  editInPlace: boolean;
}

// "Into a formal Hebrew": up to two words between, never a language or "from" ("into Hebrew from English" is into Hebrew).
const INTO_HEBREW = /\b(?:into|to)\s+(?:a\s+|an\s+)?(?:(?!(?:english|hebrew|from)\b)[a-z]+\s+){0,2}?hebrew\b|\bhebrew\s+(?:version|translation|copy)\b|לעברית|(?:גרסה|גירסה|תרגום|עותק)\s+בעברית/i;
const INTO_ENGLISH = /\b(?:into|to)\s+(?:a\s+|an\s+)?(?:(?!(?:english|hebrew|from)\b)[a-z]+\s+){0,2}?english\b|\benglish\s+(?:version|translation|copy)\b|לאנגלית|(?:גרסה|גירסה|תרגום|עותק)\s+באנגלית/i;
const IN_HEBREW = /\bin\s+hebrew\b|בעברית/i;
const IN_ENGLISH = /\bin\s+english\b|באנגלית/i;
// "I need this letter in Hebrew", "Can you make this letter Hebrew?", "make it Hebrew", "המכתב הזה בעברית": the file
// itself in the other language, without the word translate.
const FILE_NOUN = String.raw`(?:letter|document|doc|docx|file|form|contract|memo|cv|resume|text|page|template)`;
const fileIn = (language: string, hebrew: string) => new RegExp(
  String.raw`\b(?:the|this|that|my|our)\s+(?:attached\s+|enclosed\s+|uploaded\s+)?(?:(?:english|hebrew)\s+)?(?:word\s+)?${FILE_NOUN}\s+(?:in|into)\s+${language}\b`
  + String.raw`|\b(?:make|put|turn|get|have)\s+(?:it|this|that|(?:the|this|that)\s+(?:[a-z]+\s+){0,2}?${FILE_NOUN})\s+(?:in\s+|into\s+)?${language}\b`
  + String.raw`|(?:המכתב|המסמך|הקובץ|הטקסט|הטופס)(?:\s+(?:הזה|המצורף|המצורפת|שצירפתי))?\s+(?:ב|ל)${hebrew}`, 'i');
const FILE_IN_HEBREW = fileIn('hebrew', 'עברית');
const FILE_IN_ENGLISH = fileIn('english', 'אנגלית');
const TRANSLATE = /\btranslat\w*|(?:^|[\s"'(])[ולש]?(?:תרגמ|תרגם|לתרגם|תרגום|תתרגמ)/i;
// The file itself as the object: "it", "this", or "the whole attached English Word letter" (no "of" between, so "the
// main points of the letter" is not the letter).
const FILE_OBJECT = String.raw`(?:it\b|(?:this|that)\b(?=\s+(?:in|into|to)\b|\s*[.,;:!?]|\s*$)|(?:the|this|that|my|our|your)\s+(?:(?!(?:of|from|in|into|to|for|about|on|with)\b)[\w'’-]+\s+){0,4}?${FILE_NOUN}\b)`;
/**
 * A translation of the attached file itself: "Translate this letter", "Turn the attached letter into Hebrew", "a Hebrew
 * version of the letter", "תרגם את המכתב". It stays a request for the file whatever else the request asks for beside it
 * ("and a short note on what you changed", "including the table").
 */
const FILE_TRANSLATE = [
  new RegExp(String.raw`\btranslat\w*\s+(?:all\s+of\s+)?${FILE_OBJECT}`, 'i'),
  new RegExp(String.raw`\b(?:turn|convert|put|make|render|change|switch|get|have)\s+${FILE_OBJECT}\s+(?:in|into|to)\s+(?:a\s+|an\s+)?(?:[a-z]+\s+){0,2}?(?:hebrew|english)\b`, 'i'),
  /\b(?:hebrew|english)\s+(?:version|translation|copy)\s+of\s+(?:the|this|that|my|our|your|it)\b/i,
  /(?:תרגם|תרגמי|תתרגם|תתרגמי|לתרגם|תרגמו)\s+(?:לי\s+)?(?:(?:את\s+)?(?:כל\s+)?(?:ה)(?:מכתב|מסמך|קובץ|טקסט|טופס|חוזה)|אותו|אותה)/,
  /(?:גרסה|גירסה|תרגום|עותק)\s+(?:ב|ל)(?:עברית|אנגלית)\s+של\s+(?:ה)(?:מכתב|מסמך|קובץ)/,
];
/**
 * A part the owner keeps in its language ("Leave the rest of the letter in English", "keeping the names in English",
 * "שמור את שאר הטקסט באנגלית"): it names no translation, so it is taken out before the target language is read.
 */
const LEAVE_IN_LANGUAGE = /\b(?:leave|leaving|keep|keeping|let)\s+(?:all\s+(?:of\s+)?)?(?:the\s+rest|everything\s+else|all\s+else|the\s+(?:other|remaining)\s+[\w-]+|(?:the|its|their)\s+[\w-]+(?:\s+[\w-]+)?|[\w.-]+\.docx|it|them)\b(?:(?!translat|turn\b|convert)[^.;!?\n]){0,60}?\b(?:in|as)\s+(?:english|hebrew)\b|(?:השאר|השאירי|תשאיר|תשאירי|להשאיר|שמור|שמרי|תשמור|תשמרי|לשמור)\s+(?:את\s+)?(?:(?!תרגמ|תרגם|הפוך|תהפוך)[^.;!?\n]){0,40}?(?:ב|כ)(?:אנגלית|עברית)/gi;
/** The name the owner gives the result ("call it Yael.docx", "save it as Yael.docx", "בשם yael.docx"): not another file. */
const OUTPUT_NAME = /\b(?:call(?:ed)?(?:\s+(?:it|the\s+file|the\s+copy))?|name(?:d)?(?:\s+(?:it|the\s+file|the\s+copy))?|titled|save(?:d)?\s+(?:it\s+|this\s+|the\s+[\w-]+\s+)?as)\s+["'“”‘’]?[\p{L}\p{N}_ .-]*?\.docx\b|בשם\s+["'“”]?[\p{L}\p{N}_ .-]*?\.docx\b/giu;
/** "This letter", "המכתב הזה": the request points at the attached file, not at another one it names. */
const THIS_FILE = /\b(?:this|that)\s+(?:[\w-]+\s+){0,2}?(?:letter|document|doc|file|form|contract|template)\b|(?:המכתב|המסמך|הקובץ|הטופס)\s+(?:הזה|הזאת|שלי)/i;

const KEEP_DESIGN = [
  // "Keep the design", and "preserving the text, logo, borders and formatting".
  /\b(?:keep|keeping|kept|preserve|preserving|retain|retaining|maintain|maintaining)\s+(?:all\s+)?(?:of\s+)?(?:the\s+|its\s+|their\s+|my\s+|our\s+|this\s+)?(?:original\s+|same\s+|existing\s+|current\s+)?(?:[\w-]+,?\s+(?:and\s+)?){0,4}?(?:design|layout|format|formatting|look|style|styling|template|branding|logos?|borders?|fonts?|colou?rs?|headers?|footers?|frames?)\b/i,
  /\b(?:same|identical|original|exact)\s+(?:design|layout|format|formatting|look|style|template)\b/i,
  /\b(?:don'?t|do\s+not|without)\s+(?:change|changing|touch|touching|losing|lose|break|breaking)\s+(?:the\s+|its\s+)?(?:design|layout|format|formatting|look|style)\b/i,
  /\b(?:use|using)\s+(?:the\s+|this\s+|my\s+|our\s+)?(?:attached\s+|enclosed\s+|uploaded\s+)?(?:[a-z]+\s+){0,2}?(?:as|like)\s+(?:a\s+|the\s+)?template\b/i,
  /כתבנית|בתבנית\s+(?:ה)?מצורפת/,
  /(?:שמור|שמרי|שמרו|לשמור|תשמור|תשמרי|שומר|שומרת|ישמור)\s+(?:על\s+)?(?:את\s+)?(?:ה)?(?:עיצוב|מבנה|פורמט|תבנית|מראה|סגנון|לוגו)/,
  /(?:אותו|באותו|אותה|באותה)\s+(?:ה)?(?:עיצוב|מבנה|פורמט|תבנית|מראה|סגנון)/,
  /(?:העיצוב|המבנה|הפורמט|המראה)\s+(?:ה)?(?:מקורי|נשאר|יישאר|זהה)/,
  /(?:בלי|מבלי|אל\s+ת)\s*(?:לשנות|תשנה|תשני)\s+(?:את\s+)?(?:ה)?(?:עיצוב|מבנה|פורמט)/,
];

const CHANGE_VERB = String.raw`(?:edit|update|change|fix|correct|revise|modify|amend|proofread|fill\s+(?:in|out)|fill|complete|adjust|rewrite|reword|replace|add|insert|remove|delete|shorten|lengthen|polish|tidy\s+up|clean\s+up)`;
// Words that end a change verb's object: the verb acts on something else ("update my manager about the attached letter",
// "what we need to change before we sign the attached contract").
const NOT_OBJECT = String.raw`(?:about|regarding|from|with|using|based|before|after|when|while|that|which|who|we|i|you|they|need|needs|sign|signing|via|against|compar\w*|send|sending|go|going)`;
const HEBREW_CHANGE = String.raw`(?:שנה|שני|תשנה|תשני|לשנות|עדכן|עדכני|תעדכן|לעדכן|ערוך|ערכי|תערוך|לערוך|תקן|תקני|תתקן|לתקן|קצר|קצרי|תקצר|תקצרי|לקצר|מלא|מלאי|תמלא|תמלאי|למלא|הוסף|הוסיפי|תוסיף|תוסיפי|להוסיף|החלף|החליפי|תחליף|תחליפי|להחליף|הסר|הסירי|תסיר|להסיר|מחק|מחקי|תמחק|למחוק)`;
/**
 * A change of the attached file itself. Read on the request with its negated clauses removed ("Do not change the
 * attached letter" is no change): a change verb whose object is the attached file, or a sentence that starts with a
 * change verb ("Change the date to 24 December", "Add a paragraph to this letter", "Make it shorter", "תקצר את המכתב").
 */
const CHANGE = [
  new RegExp(String.raw`\b${CHANGE_VERB}\b(?:\s+(?!${NOT_OBJECT}\b)[\w'’-]+){0,6}?\s+(?:the\s+|this\s+|my\s+|our\s+)?(?:attached|enclosed|uploaded)\b`, 'i'),
  new RegExp(String.raw`(?:^|[.!?;:\n]\s*|\b(?:please|pls|kindly|can\s+you|could\s+you|would\s+you|will\s+you)\s+)${CHANGE_VERB}\b`, 'i'),
  /\bmake\s+(?:it|this|that|(?:the|this)\s+(?:letter|document|file|text))\s+(?:a\s+bit\s+|much\s+|more\s+|less\s+)?(?:shorter|longer|clearer|simpler|friendlier|warmer|nicer|more\s+\w+|less\s+\w+|formal|informal|polite)\b/i,
  new RegExp(String.raw`${HEBREW_CHANGE}[^.?!\n]{0,60}(?:המצורף|המצורפת|שצירפתי|שמצורף|שמצורפת|הזה|הזאת)`),
  new RegExp(String.raw`(?:^|[.!?;:\n]\s*)(?:אנא\s+|בבקשה\s+|תוכל\s+|תוכלי\s+)?${HEBREW_CHANGE}(?=\s)`),
];

/**
 * A different kind of document made from the attached file: a summary, memo, table, checklist, minutes, reply, report,
 * invoice or cover note ("Write a reply to the attached letter", "Summarize it in a Word document", "Turn the attached
 * contract into a checklist", "סכם את המכתב המצורף"). Such a request never edits the attached file, even when it asks
 * for "the same style".
 */
const OUTPUT_NOUN = String.raw`(?:summary|summaries|abstract|digest|memo|memorandum|table|checklist|list|minutes|reply|response|answer|report|invoice|quote|quotation|cover\s+(?:note|letter|page)|note|notes|e-?mail|message|outline|agenda|presentation|slides?|deck|spreadsheet|briefing|overview|faq|timeline|schedule|explanation|analysis|opinion|comments|critique|assessment|evaluation)`;
const HEBREW_OUTPUT = String.raw`(?:סיכום|תקציר|מזכר|טבלה|טבלת|רשימה|רשימת|צ'קליסט|תשובה|מענה|דוח|דו"ח|פרוטוקול|חשבונית|הצעת\s+מחיר|מייל|הודעה|מצגת|סקירה|הסבר|ניתוח|חוות\s+דעת|הערות)`;
const NEW_OUTPUT = [
  new RegExp(String.raw`\b(?:write|create|make|prepare|draft|compose|produce|generate|build|draw\s+up|put\s+together|give\s+me|send\s+me|turn|convert)\b[^.?!\n]{0,60}?\b${OUTPUT_NOUN}\b`, 'i'),
  new RegExp(String.raw`\b(?:in|into|as)\s+(?:a|an)\s+(?:[\w'’-]+\s+){0,3}?(?:word\s+)?${OUTPUT_NOUN}\b`, 'i'),
  /\b(?:summari[sz]e|summari[sz]ing|recap|tabulate|list(?:ing)?\s+(?:the|all|every|each)|(?:main|key)\s+points|explain|explaining|analy[sz]e|analy[sz]ing|describe|describing|critique|assess|evaluate|comment\s+on)\b/i,
  new RegExp(String.raw`(?:כתוב|כתבי|תכתוב|תכתבי|לכתוב|צור|צרי|תיצור|ליצור|הכן|הכיני|תכין|תכיני|להכין|נסח|נסחי|תנסח|לנסח|הפק|תפיק|בנה|תבנה)[^.?!\n]{0,40}${HEBREW_OUTPUT}`),
  /(?:^|\s)(?:סכם|סכמי|תסכם|תסכמי|לסכם|סכמו|הסבר|הסבירי|תסביר|תסבירי|להסביר|נתח|נתחי|תנתח|תנתחי|לנתח)(?=\s)/,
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
/** "A new design", "a different, cleaner layout": a new look, which NEW_DOCUMENT[0] matches beside new files. */
const NEW_LOOK = /\b(?:brand[-\s]new|new|fresh|different)\b(?:[\s,]+(?:and\s+)?[\w-]+){0,3}?\s+(?:design|layout|look)\b/i;
/** NEW_DOCUMENT patterns that name a new or separate file (which may be another deliverable), not a new look. */
const NEW_FILE = new Set([NEW_DOCUMENT[0], NEW_DOCUMENT[3]]);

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
  // A part kept in its language ("Leave the rest of the letter in English") names no translation.
  const told = text.replace(LEAVE_IN_LANGUAGE, ' ');
  const translating = TRANSLATE.test(told);
  const intoHebrew = INTO_HEBREW.test(told) || FILE_IN_HEBREW.test(told), intoEnglish = INTO_ENGLISH.test(told) || FILE_IN_ENGLISH.test(told);
  let translate: HyperBotWordLanguage | undefined;
  // "Turn this English letter into Hebrew": the target follows "into", "to" or ל. "In Hebrew" names it only beside "translate".
  if (intoHebrew !== intoEnglish) translate = intoHebrew ? 'he' : 'en';
  else if (translating && IN_HEBREW.test(told) !== IN_ENGLISH.test(told)) translate = IN_HEBREW.test(told) ? 'he' : 'en';
  const affirmed = text.replace(NEGATED, ' ');
  const keepDesign = KEEP_DESIGN.some(pattern => pattern.test(KEEP_DESIGN_NEGATED.has(pattern) ? text : affirmed));
  // A translation whose language is unclear still changes the attached file.
  const change = TRANSLATE.test(affirmed) || CHANGE.some(pattern => pattern.test(affirmed));
  // A summary, reply, memo or other kind of document made from the attached file is a new document.
  const newOutput = NEW_OUTPUT.some(pattern => pattern.test(affirmed));
  // "Save it as a new file" names where the result goes, not a request to build a new document.
  const asksNew = (pattern: RegExp) => pattern.test((NEW_DOCUMENT_NEGATED.has(pattern) ? text : affirmed).replace(SAVE_AS_NEW, ' '));
  const separate = NEW_DOCUMENT.some(asksNew);
  // "From scratch", "don't keep the design", "a new design": the owner gave up the file's look, whatever else they ask.
  const newLook = NEW_DOCUMENT.some(pattern => !NEW_FILE.has(pattern) && asksNew(pattern)) || NEW_LOOK.test(affirmed);
  const newDocument = newOutput || separate;
  // A request that names another Word file and never the attached one ("Update the address in newsletter.docx") is
  // about that file. Not when the name is the one the owner gives the result ("call it Yael.docx"), nor when the request
  // says "this letter" or "the attached file" ("Make a copy of the attached file named Maya.docx").
  const otherFile = !/\b(?:attached|enclosed|uploaded)\b|המצורף|המצורפת|שצירפתי/.test(text) && !THIS_FILE.test(text)
    && /[\p{L}\p{N}_-]\.docx\b/iu.test(text.replace(OUTPUT_NAME, ' '));
  // A translation of the file itself stays one whatever else is asked beside it ("and list the changes you made").
  const fileTranslate = Boolean(translate) && FILE_TRANSLATE.some(pattern => pattern.test(affirmed));
  // Another kind of document made from the attached file ("Write a reply to the attached letter. Keep it in the same
  // style.") never edits it. Otherwise keeping the design means editing it (no new document has the original's design),
  // and so does a translation, unless the owner asked for a new, separate document. A change alone does not count: a
  // misread one is not refused, and HyperTask says under the reply when a new document lacks the attached file's design.
  const making = newOutput && !fileTranslate;
  // Beside a translation of the file itself and another deliverable, "separate" is that deliverable's ("and give me a
  // separate note about your edits"): the translation still edits the file (into a new copy, keeping its design).
  const editInPlace = !otherFile && !making && (keepDesign || (Boolean(translate) && (!separate || (fileTranslate && newOutput && !newLook))));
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
  // Sentences, and the parts of one that keep or leave a file as it is ("…, keeping report.docx in English").
  const clauses = request.normalize('NFC').split(/[.;!?]+(?=\s|$)|\n|,\s*(?=(?:and\s+)?(?:keep|keeping|leave|leaving|but)\b)/i);
  const translates = (clause: string) => TRANSLATE.test(clause) || INTO_HEBREW.test(clause) || INTO_ENGLISH.test(clause)
    || FILE_IN_HEBREW.test(clause) || FILE_IN_ENGLISH.test(clause);
  const translating = clauses.filter(translates);
  const named = new Set(translating.flatMap(clause => namedOnly(files, clause)));
  if (named.size) return files.filter(file => named.has(file));
  if (!translating.length) return hyperBotNamedFiles(files, request);
  // "Translate the attached letter…; also fix report.docx": a translation that names no file is about the files not
  // named elsewhere (a file named to be kept, fixed or quoted from is not the one to translate); all when none is left.
  const elsewhere = new Set(clauses.filter(clause => !translates(clause)).flatMap(clause => namedOnly(files, clause)));
  const rest = files.filter(file => !elsewhere.has(file));
  return rest.length ? rest : [...files];
}

/** The files `request` names, by whole name or by name without its extension (three characters or more); none if none. */
export const hyperBotNamedOnly = <T extends { name: string }>(files: readonly T[], request: string): T[] => namedOnly(files, request);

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
// E-mail and web addresses, bare domains ("nodpublishers.com") included.
const ADDRESS = /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b|\b(?:https?:\/\/|www\.)\S+|\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.[a-z]{2,6}\b/gu;
/** A part Word never shows on a page: building blocks of the glossary (word/glossary/document.xml in letter templates). */
const hidden = (part: string | undefined) => /^word\/glossary\//i.test(part ?? '');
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
export function hyperBotUntranslatedLines<T extends { id: string; text: string; backup?: boolean; part?: string }>(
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
    if (line.backup || hidden(line.part) || !line.text.trim()) return false;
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
  const shown = lines.filter(line => line.text.trim() && !line.backup && !hidden(line.part));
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

/**
 * A request that changes only what it names and leaves the rest as it is ("Leave the rest of the letter in English",
 * "change only the date", "השאר את השאר כמו שהוא"): the template blanks it did not name are not faults of the file.
 */
export const HYPER_BOT_LEAVE_THE_REST = /\b(?:leave|keep)\s+(?:all\s+)?(?:of\s+)?the\s+rest\b|\b(?:leave|keep)\s+(?:everything|all)\s+else\b|\bonly\s+(?:change|replace|update|fill|edit)\b|\b(?:change|replace|update|fill|edit)\s+only\b|\bnothing\s+else\b|(?:השאר|השאירי|תשאיר|תשאירי|שמור|שמרי|תשמור|תשמרי)\s+את\s+(?:כל\s+)?(?:השאר|היתר|שאר|יתר)(?=\s|$|[.,;:!?])|(?:שנה|החלף|עדכן|מלא|תשנה|תחליף|תעדכן|תמלא)\s+רק(?=\s|$|[.,;:!?])/i;

/** A placeholder text copied from a refusal's nextCall ("<Hebrew text of line b4>") instead of the line's new text. */
export const HYPER_BOT_EDIT_PLACEHOLDER = /^\s*<\s*(?:[\p{L}]+\s+)?(?:new\s+)?text\s+of\s+line\s+[\w-]+\s*>\s*$/iu;
