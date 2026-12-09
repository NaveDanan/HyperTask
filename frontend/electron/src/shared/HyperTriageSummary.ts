import { hyperHubAddressesOther, hyperHubAuthoredText, hyperHubIsRequest } from './HyperHubExtraction';
import type { HyperHubDate, HyperHubLanguageCohort } from './HyperTaskHub';

export interface HyperTriageSummaryInput {
  /** Extracted actionable sentence/excerpt from the source message. */
  excerpt?: string;
  /** Full original message/chat text (used for context/fallback). */
  originalText?: string;
  /** Source subject, thread title, or channel name. */
  subject?: string;
  /** Sender address or name. Used only in the description built on this device. */
  sender?: string;
  /** Extraction rule name (e.g. 'Request addressed to you', 'Promise in Sent', 'Unanswered direct question'). */
  rule?: string;
  /** Known owner aliases/names to strip when used as leading vocatives. */
  aliases?: readonly string[];
  /** Language cohort if known. */
  cohort?: HyperHubLanguageCohort;
  /** The extracted due date, written into the description. */
  resolvedDate?: HyperHubDate;
  /** The setup's time zone, used to write a due date that has a time of day. */
  zone?: string;
  /** Maximum character length of the summarized title (default 60). */
  maxLength?: number;
  /** Maximum number of words in the summarized title (default 8). */
  maxWords?: number;
}

/** A model's to-do after validation. A missing field falls back to the summary built on this device. */
export interface HyperTriageTodoDraft { title?: string; description?: string }
export interface HyperTriageTodo { title: string; description: string }

const DEFAULT_MAX_TITLE_LENGTH = 60;
const DEFAULT_MAX_TITLE_WORDS = 8;
const DEFAULT_ORIGINAL_TEXT_LIMIT = 2000;
/** A request is a sentence or two. A longer excerpt is cut before any pattern runs on it. */
const EXCERPT_LIMIT = 600;
/** Deadlines, filler and dangling words are looked for only in the last characters of a request, so each check stays linear. */
const TAIL_WINDOW = 160;
const BIDI_CONTROL_RE = /[؜‎‏‪-‮⁦-⁩]/gu;

const SUBJECT_PREFIX_RE = /^(?:(?:re|fwd?|aw|sv|tr|השב|העבר|הועבר|תשובה|תגובה)(?:\[\d+\])?\s*:\s*|\[(?:ext(?:ernal)?|urgent|action required|fyi)\]\s*)+/iu;
const GENERIC_SUBJECT_RE = /^(?:outlook mail|no subject|meeting|update|hi|hello|hey|question|quick question|follow[\s-]?up|fyi|היי|שלום|עדכון|שאלה)$/iu;

const ENGLISH_GREETING_RE = /^(?:(?:hi|hey|hello|dear|good\s+(?:morning|afternoon|evening)|morning|afternoon|evening)(?:\s+(?:all|everyone|team|folks|there|[\p{Lu}][\p{L}'’-]+(?:\s+[\p{Lu}][\p{L}'’-]+)?))?)\s*[,:!-]\s*/iu;
const ENGLISH_NO_COMMA_GREETING_RE = /^(?:hi|hey|hello|dear)\s+[\p{Lu}][\p{L}'’-]{1,24}\s+(?=(?:please|kindly|could\s+you|can\s+you|would\s+you|will\s+you|i(?:'ll|’ll|\s+will))\b)/iu;
const HEBREW_GREETING_RE = /^(?:(?:היי|הי|שלום|אהלן|בוקר\s+טוב|צהריים\s+טובים|ערב\s+טוב)(?:\s+(?:לכולם|חברים|צוות|[\p{Script=Hebrew}][\p{Script=Hebrew}"'׳״-]+(?:\s+[\p{Script=Hebrew}][\p{Script=Hebrew}"'׳״-]+)?))?)\s*[,:!-]\s*/u;
const HEBREW_NO_COMMA_GREETING_RE = /^(?:היי|הי|שלום|אהלן)(?:\s+[\p{Script=Hebrew}][\p{Script=Hebrew}"'׳״-]{1,20})?\s+(?=(?:נא|אנא|בבקשה|תוכל(?:י|ו)?|אפשר|האם|אשמח|אודה|צריך|צריכה)(?!\p{L}))/u;
const LEADING_THANKS_RE = /^(?:thanks?(?:\s+in\s+advance)?|thank\s+you|תודה(?:\s+(?:רבה|מראש))?)\s*[,:!-]\s*/iu;

const ENGLISH_REQUEST_RE = /^(?:(?:just\s+)?wanted\s+to\s+ask(?:\s+(?:if|whether)\s+you(?:\s+(?:could|can|would|might))?)?|quick\s+(?:ask|request|favor|question)\s*[:,-]?|would\s+you\s+mind(?:\s+if\s+you)?|do\s+you\s+mind|i(?:'d|’d|\s+would)\s+appreciate(?:\s+it)?\s+if\s+you\s+(?:could|can|would)|i(?:'d|’d|\s+would)\s+(?:like|love)\s+(?:for\s+)?you\s+to|(?:if|whether)\s+you\s+(?:could|can|would|might)(?:\s+(?:please|kindly))?|(?:could|can|would|will)\s+you\s+be\s+able\s+to|are\s+you\s+able\s+to|could\s+you(?:\s+(?:please|kindly))?|can\s+you(?:\s+(?:please|kindly))?|would\s+you(?:\s+(?:please|kindly))?|will\s+you(?:\s+(?:please|kindly))?|please(?:\s+(?:be\s+sure\s+to|make\s+sure\s+to|remember\s+to|don['’]t\s+forget\s+to|help(?:\s+me)?(?:\s+to)?))?|kindly|make\s+sure\s+to|remember\s+to|be\s+sure\s+to|(?:we\s+|i\s+)?need\s+you\s+to|you\s+need\s+to)\s+/iu;
const ENGLISH_PROMISE_RE = /^(?:i(?:'ll|’ll|\s+will|\s+promise\s+to|\s+am\s+going\s+to|'m\s+going\s+to|’m\s+going\s+to|\s+plan\s+to|\s+intend\s+to)|we(?:'ll|’ll|\s+will))\s+/iu;

const HEBREW_REQUEST_RE = /^(?:(?:אשמח|נשמח|אודה(?:\s+לך|\s+לכם|\s+לכן)?|מבקש(?:ת)?|רציתי\s+לבקש)\s+(?:מאוד\s+)?(?:אם\s+)?(?:האם\s+)?(?:ש(?=ת\p{L}))?|(?:האם\s+)?(?:תוכל(?:י|ו)?\s+|אפשר\s+ש(?=ת\p{L})|אפשר\s+|ניתן\s+)|(?:נא|אנא|בבקשה)\s+|(?:אני\s+)?(?:צריך|צריכה|צריכים)\s+(?:ממך\s+)?(?:ש(?=ת\p{L}))?|יש\s+)/u;

/** "Following up on our call, please send…", "As discussed, could you…", "בהמשך לשיחה, אשמח אם…": a short clause before the request. */
const OPENING_CLAUSE_RE = /^(?:[^\s,]+\s+){0,6}[^\s,]+\s*,\s+(?=(?:(?:please|kindly|(?:could|can|would|will)\s+you|i(?:'d|’d|\s+would)\s+(?:appreciate|like|love)|(?:we|i)\s+need\s+you|(?:just\s+)?wanted\s+to\s+ask|(?:if|whether)\s+you)\s+\p{L}|(?:נא|אנא|בבקשה|תוכל(?:י|ו)?|אפשר|האם|אשמח|נשמח|אודה|מבקש(?:ת)?|רציתי)\s+\p{L}))/iu;
/** "Could you also send…" -> "send…", "תוכל גם לשלוח…" -> "לשלוח…". */
const LEADING_ALSO_RE = /^(?:also|גם)\s+/iu;

/** Future, imperative and first-person forms of common request verbs, each with its infinitive. */
const HEBREW_VERBS: readonly [string, string][] = [
  ['אשלח|תשלח[יו]?|שלח[יו]?', 'לשלוח'],
  ['אבדוק|תבדק[יו]?|תבדוק|בדוק|בדק[יו]', 'לבדוק'],
  ['אעדכן|תעדכנ[יו]?|תעדכן|עדכן|עדכנ[יו]', 'לעדכן'],
  ['אכין|תכינ[יו]?|תכין|הכן|הכינ[יו]', 'להכין'],
  ['אאשר|תאשר[יו]?|אשר[יו]?', 'לאשר'],
  ['אטפל|תטפל[יו]?|טפל[יו]?', 'לטפל'],
  ['אסיים|תסיימ[יו]?|תסיים|סיים|סיימ[יו]', 'לסיים'],
  ['אעביר|תעביר[יו]?|העבר|העביר[יו]', 'להעביר'],
  ['אבצע|תבצע[יו]?|בצע[יו]?', 'לבצע'],
  ['אתעדף|תתעדפ[יו]?|תתעדף|תעדף|תעדפ[יו]', 'לתעדף'],
  ['אעבור|תעבר[יו]?|תעבור', 'לעבור'],
  ['אתאם|תתאמ[יו]?|תתאם|תאם|תאמ[יו]', 'לתאם'],
  ['אסגור|תסגר[יו]?|תסגור|סגור|סגר[יו]', 'לסגור'],
  ['אחזיר|תחזיר[יו]?|החזר|החזיר[יו]', 'להחזיר'],
  ['אענה|תענ[הוי]|ענ[הוי]', 'לענות'],
  ['אתקן|תתקנ[יו]?|תתקן|תקן|תקנ[יו]', 'לתקן'],
  ['אוסיף|תוסיפ[יו]?|תוסיף|הוסף|הוסיפ[יו]', 'להוסיף'],
  ['אחתום|תחתמ[יו]|תחתום|חתום|חתמ[יו]', 'לחתום'],
  ['אזמין|תזמינ[יו]?|תזמין|הזמן|הזמינ[יו]', 'להזמין'],
  ['אקבע|תקבע[יו]?|קבע[יו]?', 'לקבוע'],
  ['אשתף|תשתפ[יו]?|תשתף|שתף|שתפ[יו]', 'לשתף'],
  ['אסתכל|תסתכל[יו]?|הסתכל[יו]?', 'להסתכל'],
  ['אגיש|תגיש[יו]?|הגש|הגיש[יו]', 'להגיש'],
  ['אכתוב|תכתב[יו]|תכתוב|כתוב|כתב[יו]', 'לכתוב'],
  ['אצרף|תצרפ[יו]?|תצרף|צרף|צרפ[יו]', 'לצרף'],
  ['אתקשר|תתקשר[יו]?|התקשר[יו]?', 'להתקשר'],
  ['אסכם|תסכמ[יו]?|תסכם|סכם|סכמ[יו]', 'לסכם'],
  ['אוודא|תוודא[יו]?|וודא[יו]?|ודא[יו]?', 'לוודא'],
  ['אמלא|תמלא[יו]?', 'למלא'],
  ['אקרא|תקרא[יו]?', 'לקרוא'],
];
const HEBREW_VERB_INFINITIVES = HEBREW_VERBS.map(([forms, infinitive]) =>
  [new RegExp(`^(?:אני\\s+)?(?:${forms})(?=\\s|$)`, 'u'), infinitive] as const);
/** "ותחזיר לי" -> "ולהחזיר": a second action joined with ו. Only future forms, which are never nouns. */
const HEBREW_JOINED_VERBS = HEBREW_VERBS.map(([forms, infinitive]) =>
  [new RegExp(`(?<=\\s)ו(?:${forms.split('|').filter(form => form.startsWith('ת')).join('|')})(?=\\s|$)`, 'gu'), 'ו' + infinitive] as const);

const ENGLISH_GERUNDS: Record<string, string> = {
  reviewing: 'review', sending: 'send', checking: 'check', confirming: 'confirm', forwarding: 'forward', signing: 'sign',
  looking: 'look', finishing: 'finish', filling: 'fill', calling: 'call', reading: 'read', adding: 'add', fixing: 'fix',
  drafting: 'draft', approving: 'approve', updating: 'update', preparing: 'prepare', sharing: 'share', scheduling: 'schedule',
  completing: 'complete', taking: 'take', writing: 'write', making: 'make', providing: 'provide', submitting: 'submit',
  arranging: 'arrange', organizing: 'organize', changing: 'change', getting: 'get', setting: 'set',
};

const TRAILING_ENGLISH_FILLER_RE = /(?:[\s,;-]+|\s+)(?:please|kindly|thanks?(?:\s+(?:a\s+lot|so\s+much|in\s+advance|again))?|thank\s+you(?:\s+(?:very\s+much|so\s+much|in\s+advance))?|appreciate\s+it|when\s+you\s+(?:get|have)\s+a\s+(?:chance|moment|minute)|as\s+soon\s+as\s+possible|\basap\b|if\s+you\s+(?:can|could)|if\s+possible|at\s+your\s+earliest\s+convenience)[\s.!?]*$/iu;
const TRAILING_HEBREW_FILLER_RE = /(?:[\s,;-]+|\s+)(?:בבקשה|תודה(?:\s+(?:רבה|מראש|ענקית))?|אשמח(?:\s+לעדכון)?|אם\s+אפשר|כשיתאפשר(?:\s+לך)?|בהקדם(?:\s+האפשרי)?)[\s.!?]*$/u;

// A deadline at the end of a request moves from the title into the description.
const EN_WEEKDAY = '(?:mon|tues|wednes|thurs|fri|satur|sun)day';
const EN_MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
/** A day and month in either order, with an optional year. Only after "by", "עד" and the like: "Python 3.11" and "PR 12/13" are not dates. */
const NUMERIC_DATE = '(?:(?:0?[1-9]|[12]\\d|3[01])[./](?:0?[1-9]|1[0-2])|(?:0?[1-9]|1[0-2])[./](?:0?[1-9]|[12]\\d|3[01]))(?:[./](?:\\d{4}|\\d{2}))?(?![./]?\\d)';
const EN_DATE = `(?:today|tonight|tomorrow(?:\\s+(?:morning|afternoon|evening))?|(?:the\\s+)?day\\s+after\\s+tomorrow|(?:this|next|the\\s+coming)\\s+(?:week|month|quarter|${EN_WEEKDAY})|(?:the\\s+)?end\\s+of\\s+(?:the\\s+|this\\s+|next\\s+)?(?:day|week|month|quarter|year|sprint)|eod|eow|cob|${EN_WEEKDAY}(?:\\s+(?:morning|afternoon|evening|noon))?|\\d{4}-\\d{2}-\\d{2}|${EN_MONTH}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?|(?:the\\s+)?\\d{1,2}(?:st|nd|rd|th)?(?:\\s+of)?\\s+${EN_MONTH})`;
const EN_EVENT = `(?:the|our|your|tomorrow['’]s|today['’]s|${EN_WEEKDAY}['’]s)\\s+(?:[\\p{L}\\d-]+\\s+){0,2}(?:meeting|review|call|sync|deadline|release|demo|workshop|presentation|session)`;
const EN_DEADLINE_RE = new RegExp(`[\\s,;-]+((?:by|before|until|till|no\\s+later\\s+than|not\\s+later\\s+than|due)\\s+(?:${EN_DATE}|${NUMERIC_DATE}|${EN_EVENT})|on\\s+(?:${EN_DATE}|${NUMERIC_DATE})|${EN_DATE}|asap|as\\s+soon\\s+as\\s+possible)[\\s.!?]*$`, 'iu');
/** "שני" is also "second" and "ראשון" "first", so a bare weekday counts only after יום, עד, לפני and the like. */
const HE_WEEKDAY = '(?:ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת)';
const HE_DATE = `(?:היום|הערב|מחר(?:תיים)?(?:\\s+(?:בבוקר|בצהריים|בערב))?|השבוע|ב?ה?שבוע\\s+(?:הזה|הבא)|ב?ה?חודש\\s+(?:הזה|הבא)|סוף\\s+(?:ה)?(?:יום|שבוע|חודש|רבעון|שנה|ספרינט)|ב?יום\\s+${HE_WEEKDAY}(?:\\s+(?:הקרוב|הבא))?|${HE_WEEKDAY}\\s+(?:הקרוב|הבא)|\\d{4}-\\d{2}-\\d{2})`;
const HE_EVENT = 'ה(?:ישיבה|פגישה|דיון|סקירה|השקה|מסירה|הצגה|מצגת)(?:\\s+[\\p{L}\\d"\'׳״-]+){0,3}';
const HE_DEADLINE_RE = new RegExp(`[\\s,;-]+((?:עד|לפני|לא\\s+יאוחר\\s+מ-?|בתאריך)\\s*(?:ה-?)?(?:${HE_DATE}|${HE_WEEKDAY}|${NUMERIC_DATE}|${HE_EVENT})|ב-?${NUMERIC_DATE}|${HE_DATE}|בהקדם(?:\\s+האפשרי)?|בדחיפות)[\\s.!?]*$`, 'u');

// Reasons, examples and "let me know" tails explain a request; the description keeps them.
const EN_TRAILING_CLAUSE_RE = /(?:,\s*|\s+)(?:especially|particularly|in\s+particular|and\s+(?:then\s+)?(?:let\s+me\s+know|get\s+back\s+to\s+me|tell\s+me|update\s+me|keep\s+me\s+posted)|so\s+(?:that\s+)?(?:we|i|they|you|he|she|it)|because|as\s+(?:we\s+)?discussed|per\s+our)\b[\s\S]*$|,\s*(?:including|which|while|since|as|e\.g\.|i\.e\.|if\s+(?:possible|you\s+can)|when\s+you\s+(?:can|get|have))\b[\s\S]*$|\s+[—–-]\s+[\s\S]*$/iu;
const HE_TRAILING_CLAUSE_RE = /(?:,\s*|\s+)(?:(?:כי|שכן|במיוחד|בעיקר)(?!\p{L})|(?:מכיוון|כיוון|כדי|כך|בשביל)\s+ש|כ(?:פי|מו)\s+שסיכמנו|ו(?:ת|ל)(?:עדכן|עדכני|עדכנו|גיד|גידי|הגיד|ודיע|הודיע)\s+(?:אותי|לי|אותנו|לנו)(?!\p{L}))[\s\S]*$|,\s*(?:כולל|לרבות)(?!\p{L})[\s\S]*$/u;

/** A title never ends on a preposition, article or conjunction. */
const DANGLING_TAIL_RE = /\s+(?:the|an|of|to|for|and|or|with|about|on|in|at|by|from|into|regarding|that|this|our|your|my|before|after|until|whether|if|את|של|עם|על|או|גם|כי|אם|לפני|אחרי|עד|לגבי|בנושא|מול|ש|ו|ל|ב)$/iu;
/** The article "a" is lowercase only: "approve option A" keeps its letter. */
const DANGLING_ARTICLE_RE = /\s+a$/u;
/** Where a long title may end: before a preposition, a conjunction or a clause word. */
const TITLE_BREAK_RE = /^(?:for|to|with|on|in|at|about|from|by|into|regarding|of|and|or|&|whether|if|that|which|who|so|because|while|when|after|before|until|since|של|עם|על|עבור|לגבי|בנוגע|בנושא|כדי|כיצד|איך|האם|אשר|לפני|אחרי|עד|מול|בין|לצורך|ו(?:כיצד|איך|האם|אשר|עם|על|של|לגבי|כדי|לפני|אחרי|עד))$/iu;

/** Verbs that start a second action after "and": "…and share them with support". "Research and development" is not one. */
const ENGLISH_ACTION_VERBS = new Set([...Object.values(ENGLISH_GERUNDS), 'send', 'review', 'prepare', 'confirm', 'update', 'check', 'finish',
  'approve', 'submit', 'deliver', 'schedule', 'publish', 'share', 'provide', 'complete', 'forward', 'reply', 'respond', 'answer', 'book', 'create',
  'merge', 'deploy', 'test', 'run', 'upload', 'attach', 'print', 'coordinate', 'contact', 'ask', 'follow', 'pay', 'order', 'cancel', 'move',
  'remove', 'delete', 'close', 'open', 'give', 'bring', 'return', 'verify', 'validate', 'ensure', 'prioritize', 'discuss', 'present', 'plan',
  'tell', 'let', 'email', 'install', 'sign', 'fill', 'read', 'add', 'fix', 'draft', 'look', 'take', 'write', 'make', 'get', 'set']);
/** What follows a verb that starts a second action: an object, a pronoun or a particle. */
const ENGLISH_VERB_FOLLOWER_RE = /^(?:the|a|an|it|them|this|that|these|those|me|us|him|her|my|our|your|his|their|back|out|up|over|with|to|on|in|for|at|all|any|some)$/iu;
const HEBREW_INFINITIVES = new Set([...HEBREW_VERBS.map(([, infinitive]) => infinitive), 'להגיב', 'לדווח', 'לחזור', 'להעלות', 'לפרסם',
  'להתקין', 'למחוק', 'לתזמן', 'לארגן', 'לבקש', 'לברר', 'לשלם', 'להפיץ', 'לפנות', 'ליצור', 'לפרט', 'להציג']);

const VAGUE_ENGLISH_OBJECT_RE = /^(review|check|approve|send|handle|update|confirm|prioritize|look\s+(?:at|into)|take\s+a\s+look(?:\s+at)?|have\s+a\s+look(?:\s+at)?|go\s+over|deal\s+with|complete|finish|sign|fix)\s+(?:it|this|that|them)$|^(take|have)\s+a\s+look$/iu;
const VAGUE_HEBREW_OBJECT_RE = /^(לבדוק|לאשר|לשלוח|לטפל|לעדכן|לתעדף|לעבור\s+על|להסתכל\s+על|לסיים|לחתום\s+על|לתקן)\s+(?:את\s+זה|בזה|על\s+זה|זה|אותו|אותה|אותם|אותן)$/u;

const GREETING_START_RE = /^(?:hi|hello|hey|dear|שלום|היי|הי)(?!\p{L})/iu;
const GREETING_LINE_RE = /^(?:(?:hi|hey|hello|dear|good\s+(?:morning|afternoon|evening)|שלום|היי|הי|אהלן|בוקר\s+טוב|ערב\s+טוב)(?:\s+[\p{L}'’"׳״-]+){0,3}|[\p{L}'’-]+(?:\s+[\p{L}'’-]+)?)\s*[,:!-]?$/iu;

const DESCRIPTION_ABOUT_LIMIT = 400;
const DESCRIPTION_REQUEST_LIMIT = 360;
const DESCRIPTION_CONTEXT_LIMIT = 240;

const escapeRegExp = (value: string) => value.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');

/** The text up to a UTF-16 index, moved back by one when the index would split a surrogate pair (an emoji, say). */
export function hyperCutText(text: string, end: number): string {
  if (end >= text.length) return text;
  const at = Math.max(0, end);
  const before = text.charCodeAt(at - 1);
  return text.slice(0, before >= 0xd800 && before <= 0xdbff ? at - 1 : at);
}

/** Run an end-anchored pattern on the last TAIL_WINDOW characters only; the match index is in `text`. */
function tailMatch(pattern: RegExp, text: string): RegExpExecArray | null {
  let from = Math.max(0, text.length - TAIL_WINDOW);
  const code = text.charCodeAt(from);
  if (from > 0 && code >= 0xdc00 && code <= 0xdfff) from++;
  const match = pattern.exec(text.slice(from));
  if (match) match.index += from;
  return match;
}
const stripTail = (pattern: RegExp, text: string) => {
  const match = tailMatch(pattern, text);
  return match ? text.slice(0, match.index) : text;
};
const endsDangling = (text: string) => !!tailMatch(DANGLING_TAIL_RE, text) || DANGLING_ARTICLE_RE.test(text);

/** Strip repeated Re:/Fwd:/[External]/Hebrew reply prefixes from a subject or title. */
export function hyperStripSubjectPrefixes(subject: string): string {
  let text = subject.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  while (SUBJECT_PREFIX_RE.test(text)) {
    text = text.replace(SUBJECT_PREFIX_RE, '').trim();
  }
  return text.replace(/^[-–—:|]+\s*/, '').replace(/\s*[-–—:|]+$/, '').trim();
}

/**
 * Extract a clean, bounded plain-text original message excerpt while keeping the leading
 * UTF-16 prefix aligned so extraction offsets (`start`/`end`) stay valid inside it.
 */
export function hyperExtractOriginalMessageText(body: string, maxChars = DEFAULT_ORIGINAL_TEXT_LIMIT): string {
  const normalized = body.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (normalized.length <= maxChars) return normalized.trimEnd();
  const slice = hyperCutText(normalized, maxChars);
  const lastSpace = slice.search(/\s+\S*$/);
  const cut = lastSpace > Math.floor(maxChars * 0.75) ? slice.slice(0, lastSpace) : slice;
  return cut.trimEnd() + '…';
}

function firstNonEmptyLine(text?: string): string {
  if (!text) return '';
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed) return trimmed;
  }
  return '';
}

function stripLeadingVocative(text: string, aliases?: readonly string[]): string {
  let result = text;
  if (aliases?.length) {
    // Hebrew names are written with or without a doubled ו or י (נוה, נווה).
    const pattern = [...new Set(aliases.map(alias => alias.trim()).filter(Boolean))]
      .sort((a, b) => b.length - a.length)
      .map(alias => escapeRegExp(alias).replace(/ו+/gu, 'ו{1,2}').replace(/י+/gu, 'י{1,2}'))
      .join('|');
    if (pattern) {
      const aliasRe = new RegExp(`^(?:(?:hi|hey|hello|dear|good\\s+(?:morning|afternoon|evening)|היי|הי|שלום|אהלן|בוקר\\s+טוב|ערב\\s+טוב|צהריים\\s+טובים)\\s+)?(?:${pattern})(?:\\s*[,:!-]\\s*|\\s+(?=(?:(?:please|kindly|could|can|would|will)\\b|(?:נא|אנא|בבקשה|תוכל(?:י|ו)?|אפשר|האם|אשמח)(?!\\p{L}))))`, 'iu');
      result = result.replace(aliasRe, '').trim();
    }
  }
  let previous = '';
  while (result !== previous) {
    previous = result;
    result = result
      .replace(ENGLISH_GREETING_RE, '')
      .replace(ENGLISH_NO_COMMA_GREETING_RE, '')
      .replace(HEBREW_GREETING_RE, '')
      .replace(HEBREW_NO_COMMA_GREETING_RE, '')
      .replace(LEADING_THANKS_RE, '')
      .trim();
  }
  // Bare single-word name vocative before an explicit request marker (e.g. "Dan, please..." / "דן, תוכל...")
  result = result.replace(
    /^[\p{L}][\p{L}'’-]{1,24}\s*[,:]\s+(?=(?:(?:please|kindly|could\s+you|can\s+you|would\s+you)\b|(?:נא|אנא|בבקשה|תוכל(?:י|ו)?|אפשר|האם|אשמח)(?!\p{L})))/iu,
    '',
  ).trim();
  return result;
}

function stripUrlsWhenNotSoleContent(text: string): string {
  const withoutUrls = text.replace(/https?:\/\/\S+/gi, ' ').replace(/\s+/g, ' ').trim();
  return withoutUrls.length >= 6 ? withoutUrls : text;
}

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;
const fold = (text: string) => text.normalize('NFC').toLowerCase().replace(/[\s.!?,;:"'“”«»]+/gu, ' ').trim();

function trimDangling(text: string): string {
  let result = text.replace(/[\s,;:([–—-]+$/u, '').trim();
  let previous = '';
  while (result !== previous) {
    previous = result;
    result = stripTail(DANGLING_TAIL_RE, result).replace(DANGLING_ARTICLE_RE, '').replace(/[\s,;:([–—-]+$/u, '').trim();
  }
  return result;
}

/** Where a second action starts: "and" before an action verb and its object, or ו before an infinitive ("ולהחזיר"). */
function secondAction(text: string): number {
  const words = text.split(' ').map(word => word.replace(/[.,;:!?]+$/u, ''));
  let at = 0;
  for (let i = 1; i < words.length; i++) {
    at = text.indexOf(' ', at) + 1;
    const word = words[i];
    if (/^(?:and|&)$/iu.test(word) && ENGLISH_ACTION_VERBS.has(words[i + 1]?.toLowerCase() ?? '')
        && (i + 2 >= words.length || ENGLISH_VERB_FOLLOWER_RE.test(words[i + 2]))) return at - 1;
    if (word.startsWith('ו') && HEBREW_INFINITIVES.has(word.slice(1))) return at - 1;
  }
  return -1;
}

/**
 * Cap a title at a word boundary. A compound request keeps its first action; the description keeps the rest.
 * A long action ends before its last preposition or clause word that still leaves three words.
 */
function capTitle(text: string, maxLength: number, maxWords: number): string {
  const fits = (value: string) => value.length <= maxLength && wordCount(value) <= maxWords;
  if (fits(text)) return text;
  const joint = secondAction(text);
  if (joint > 0) {
    const first = trimDangling(text.slice(0, joint));
    if (wordCount(first) >= 2) {
      if (fits(first)) return first;
      text = first;
    }
  }
  const words = text.split(' ');
  let fit = 0, length = -1;
  while (fit < words.length && fit < maxWords && length + 1 + words[fit].length <= maxLength) length += 1 + words[fit++].length;
  if (!fit) return hyperCutText(text, maxLength).trim();
  for (let end = Math.min(fit, words.length - 1); end >= 3; end--) {
    if (!TITLE_BREAK_RE.test(words[end])) continue;
    const kept = trimDangling(words.slice(0, end).join(' '));
    if (wordCount(kept) >= 3) return kept;
  }
  const kept = words.slice(0, fit).join(' ');
  return trimDangling(kept) || kept;
}

/** Cut a trailing reason, example or "let me know" clause when at least two words of action remain. */
function cutTrailingClause(text: string): string {
  for (const pattern of [EN_TRAILING_CLAUSE_RE, HE_TRAILING_CLAUSE_RE]) {
    const match = pattern.exec(text);
    const rest = match ? trimDangling(text.slice(0, match.index)) : '';
    if (match && wordCount(rest) >= 2) text = rest;
  }
  return text;
}

/** Split a trailing deadline ("by Thursday", "עד יום חמישי") off a request. */
function splitTrailingDeadline(text: string): { text: string; deadline?: string } {
  for (const pattern of [EN_DEADLINE_RE, HE_DEADLINE_RE]) {
    const match = tailMatch(pattern, text);
    if (!match) continue;
    const rest = text.slice(0, match.index).trim();
    // "Prepare for Monday" keeps its date: what remains must still read as an action.
    if (wordCount(rest) < 2 || endsDangling(rest)) continue;
    return { text: rest, deadline: match[1].trim() };
  }
  return { text };
}

function clip(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const cut = hyperCutText(text, limit - 1);
  const space = cut.lastIndexOf(' ');
  return (space > limit * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:-]+$/, '') + '…';
}

/** Remove bidi control marks. Titles and descriptions are shown with dir="auto" instead. */
export function hyperStripBidiControls(text: string): string {
  return text.replace(BIDI_CONTROL_RE, '');
}

function capitalizeLeadingAscii(text: string): string {
  return /^[a-z]/.test(text) ? text[0].toUpperCase() + text.slice(1) : text;
}

function looksHebrew(text: string, cohort?: HyperHubLanguageCohort): boolean {
  if (cohort === 'he') return true;
  if (cohort === 'en') return false;
  return /[\u0590-\u05ff]/.test(text);
}

/** Post-process any title (including LLM output) so it is single-line, clean, and bounded. */
export function hyperNormalizeSummarizedTitle(raw: string, maxLength = DEFAULT_MAX_TITLE_LENGTH, maxWords = DEFAULT_MAX_TITLE_WORDS): string {
  let text = hyperStripBidiControls(raw).replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  text = text.replace(/^["'“”«»`]+|["'“”«»`]+$/g, '').trim();
  text = text.replace(/^(?:todo|to-do|task|action|משימה)\s*:\s*/iu, '').trim();
  text = hyperStripSubjectPrefixes(text);
  const keepQuestion = /^(?:answer|reply|לענות)\s*:/iu.test(text) && text.endsWith('?');
  if (!keepQuestion) {
    text = text.replace(/[.!?,;:]+$/g, '').trim();
  }
  text = capitalizeLeadingAscii(text);
  return capTitle(text, maxLength, maxWords);
}

interface HyperTriageAction {
  /** The request reduced to its action, before it is capped as a title. */
  text: string;
  /** A deadline phrase cut off the end of the request. */
  deadline?: string;
  usableSubject: string;
  rawSource: string;
}

function triageAction(input: HyperTriageSummaryInput): HyperTriageAction {
  const cleanSubject = input.subject ? hyperStripSubjectPrefixes(hyperStripBidiControls(input.subject)) : '';
  const usableSubject = cleanSubject && !GENERIC_SUBJECT_RE.test(cleanSubject) ? cleanSubject : '';

  const rawSource = hyperStripBidiControls(hyperCutText(input.excerpt?.trim() || firstNonEmptyLine(input.originalText) || usableSubject, EXCERPT_LIMIT)).trim();
  if (!rawSource) return { text: '', usableSubject, rawSource };

  let text = rawSource.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  text = text.replace(/^["'“”«»]+|["'“”«»]+$/g, '').trim();
  text = hyperStripSubjectPrefixes(text);
  text = stripUrlsWhenNotSoleContent(text);
  text = stripLeadingVocative(text, input.aliases);

  const isDirectQuestion = input.rule === 'Unanswered direct question';
  let deadline: string | undefined;

  if (!isDirectQuestion) {
    text = text.replace(OPENING_CLAUSE_RE, '');
    let strippedRequest = false;
    for (let pass = 0; pass < 8; pass++) {
      const next = text
        .replace(ENGLISH_REQUEST_RE, '')
        .replace(ENGLISH_PROMISE_RE, '')
        .replace(HEBREW_REQUEST_RE, '')
        .trim();
      if (next === text) break;
      strippedRequest = true;
      text = next.replace(LEADING_ALSO_RE, '');
    }
    // "Would you mind reviewing the plan" -> "review the plan".
    if (strippedRequest) text = text.replace(/^[a-z]+ing\b/iu, word => ENGLISH_GERUNDS[word.toLowerCase()] ?? word);

    for (const [pattern, infinitive] of HEBREW_VERB_INFINITIVES) {
      if (pattern.test(text)) {
        text = text.replace(pattern, infinitive);
        break;
      }
    }
    for (const [pattern, joined] of HEBREW_JOINED_VERBS) text = text.replace(pattern, joined);

    // Drop indirect objects and "attached" ("send me the attached deck" -> "send the deck", "לשלוח לי את הקובץ המצורף" -> "לשלוח את הקובץ").
    text = text
      .replace(/^(send|share|forward|email|give|show)\s+(?:me|us)\s+(?=\S)/iu, '$1 ')
      .replace(/^(send|share|forward|email|give|show)\s+you\s+(?=(?:the|a|an|that|this|those|these|our|my|your)\b)/iu, '$1 ')
      .replace(/^(לשלוח|להעביר|לתת|להראות|לשתף|להחזיר)\s+(?:לי|לנו|לך|לכם|לכן)\s+(?=\S)/u, '$1 ')
      .replace(/(\sול\p{Script=Hebrew}{2,})\s+(?:לי|לנו)(?=\s)/gu, '$1')
      .replace(/\b((?:the|this|these)\s+)?(?:attached|enclosed)\s+/giu, (_match: string, article?: string) => article ?? '')
      .replace(/\s+ה?מצור(?:ף|פת|פים|פות)(?!\p{L})/gu, '')
      // Asides such as "(cc'd)" or "(מכותב)" stay in the description.
      .replace(/\s*\([^()]{1,40}\)/gu, '');
    text = cutTrailingClause(text);
  }

  // Strip trailing polite closings and filler, and move a trailing deadline into the description.
  for (let pass = 0; pass < 8; pass++) {
    const previous = text;
    if (!isDirectQuestion) {
      const split = splitTrailingDeadline(text);
      if (split.deadline) {
        text = split.text;
        deadline ??= split.deadline;
      }
    }
    text = stripTail(TRAILING_HEBREW_FILLER_RE, stripTail(TRAILING_ENGLISH_FILLER_RE, text)).trim();
    if (text === previous) break;
  }
  return { text, deadline, usableSubject, rawSource };
}

/**
 * Deterministic multilingual (English / Hebrew / mixed) triage title summarizer.
 * Converts raw email/chat request sentences into short, verb-first to-do titles.
 */
export function hyperSummarizeTriageTitle(input: HyperTriageSummaryInput): string {
  const maxLength = input.maxLength ?? DEFAULT_MAX_TITLE_LENGTH;
  const maxWords = input.maxWords ?? DEFAULT_MAX_TITLE_WORDS;
  const { text: action, usableSubject, rawSource } = triageAction(input);
  if (!rawSource) return usableSubject || 'Review item';
  let text = action;

  if (input.rule === 'Unanswered direct question') {
    const cleanedQuestion = text.replace(/[.!]+$/g, '').replace(/\?+$/, '').trim();
    if (cleanedQuestion) {
      const prefix = looksHebrew(cleanedQuestion, input.cohort) ? 'לענות: ' : 'Answer: ';
      return hyperNormalizeSummarizedTitle(`${prefix}${capitalizeLeadingAscii(cleanedQuestion)}?`, maxLength, maxWords);
    }
  } else {
    text = text.replace(/[.!?,;:]+$/g, '').trim();
  }

  // Enrich vague pronoun-only actions (e.g. "Review it" / "לאשר את זה") using the clean subject when available.
  if (usableSubject && text) {
    const enVague = VAGUE_ENGLISH_OBJECT_RE.exec(text);
    const heVague = VAGUE_HEBREW_OBJECT_RE.exec(text);
    const enVerb = enVague && (enVague[2] || /^(?:take|have)\s+a\s+look/iu.test(enVague[1]) ? 'look at' : /^deal\s+with$/iu.test(enVague[1]) ? 'handle' : enVague[1]);
    if (enVerb && !usableSubject.toLowerCase().includes(enVerb.toLowerCase())) {
      text = `${enVerb} ${usableSubject}`;
    } else if (heVague && !usableSubject.includes(heVague[1])) {
      text = `${heVague[1]}: ${usableSubject}`;
    }
  }

  if (text.length < 2) text = usableSubject || rawSource;

  return hyperNormalizeSummarizedTitle(text, maxLength, maxWords);
}

/** The language a to-do is written in: the script with the most letters, ignoring links and addresses. */
export function hyperTriageTodoLanguage(text: string, cohort?: HyperHubLanguageCohort): 'he' | 'en' {
  const letters = text.replace(/https?:\/\/\S+|\S+@\S+/giu, ' ');
  const he = letters.match(/\p{Script=Hebrew}/gu)?.length ?? 0;
  const en = letters.match(/[a-z]/giu)?.length ?? 0;
  if (!he && !en) return cohort === 'he' ? 'he' : 'en';
  return he >= en ? 'he' : 'en';
}

const DESCRIPTION_LABELS = {
  en: {
    /** Where the request came from. It closes the description, so a card clamped to its first lines shows the request. */
    source(rule: string | undefined, sender: string, subject: string) {
      if (rule === 'Promise in Sent') return subject ? `You promised this in your sent email "${subject}"` : 'You promised this in a sent email';
      const kind = rule === 'Unanswered direct question' ? 'Unanswered question' : 'Request';
      return [kind, sender && `from ${sender}`, subject ? `in the email "${subject}"` : 'by email'].filter(Boolean).join(' ');
    },
    due: 'Due',
    deadline: 'Deadline mentioned',
    locale: 'en-US',
  },
  he: {
    source(rule: string | undefined, sender: string, subject: string) {
      if (rule === 'Promise in Sent') return subject ? `התחייבת לכך במייל ששלחת בנושא "${subject}"` : 'התחייבת לכך במייל ששלחת';
      const kind = rule === 'Unanswered direct question' ? 'שאלה שלא ענית עליה' : 'בקשה';
      return [kind, sender && `מאת ${sender}`, subject ? `במייל בנושא "${subject}"` : 'במייל'].filter(Boolean).join(' ');
    },
    due: 'תאריך יעד',
    deadline: 'מועד שצוין',
    locale: 'he-IL',
  },
} as const;

function formatDue(date: HyperHubDate, locale: string, zone?: string): string | undefined {
  try {
    if (date.kind === 'civil-date') {
      const noon = Date.parse(date.date + 'T12:00:00Z');
      if (!Number.isFinite(noon)) return date.date;
      return hyperStripBidiControls(new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(noon));
    }
    const at = Date.parse(date.iso);
    if (!Number.isFinite(at)) return undefined;
    // An exact time is written in the setup's zone, not this computer's. An unknown zone falls back to the computer's.
    const options = { dateStyle: 'medium', timeStyle: 'short' } as const;
    let format: Intl.DateTimeFormat;
    try { format = new Intl.DateTimeFormat(locale, zone ? { ...options, timeZone: zone } : options); }
    catch { format = new Intl.DateTimeFormat(locale, options); }
    return hyperStripBidiControls(format.format(at));
  } catch {
    return date.kind === 'civil-date' ? date.date : undefined;
  }
}

/** Context sentences are looked for in at most this much of the message. */
const CONTEXT_SOURCE_LIMIT = 4000;
const SENTENCE_RE = /(?:[^\n.!?]|[.!?](?!\s|$))+(?:[.!?]+(?=\s|$))?/gu;

/**
 * Up to two sentences the sender wrote next to the request (the one after it first), from the request's own paragraph
 * when it has one there. Greetings and fragments are skipped. Another request, or a sentence that opens with someone
 * else's name, ends the search in that direction: it and what follows it belong to that other request.
 */
function requestContext(originalText: string | undefined, excerpt: string | undefined, aliases: readonly string[] | undefined, limit: number): { before: string; after: string } {
  const request = excerpt?.trim();
  if (!originalText || !request) return { before: '', after: '' };
  const authored = hyperHubAuthoredText(hyperCutText(originalText, CONTEXT_SOURCE_LIMIT).replace(/\r\n?/g, '\n'));
  const at = authored.indexOf(request);
  if (at < 0) return { before: '', after: '' };
  const end = at + request.length;
  const sentences = [...authored.matchAll(SENTENCE_RE)]
    .map(match => ({ text: hyperStripBidiControls(match[0]).replace(/\s+/g, ' ').trim(), start: match.index, end: match.index + match[0].length }))
    .filter(sentence => sentence.end <= at || sentence.start >= end);
  const nearest = (candidates: typeof sentences) => {
    for (const sentence of candidates) {
      if (sentence.text.length < 12 || GREETING_LINE_RE.test(sentence.text)) continue;
      return hyperHubIsRequest(sentence.text) || hyperHubAddressesOther(sentence.text, aliases) ? undefined : sentence;
    }
  };
  let next = nearest(sentences.filter(sentence => sentence.start >= end));
  let previous = nearest(sentences.filter(sentence => sentence.end <= at).reverse());
  const sameParagraph = (from: number, to: number) => !/\n[^\S\n]*\n/u.test(authored.slice(from, to));
  const nextSame = !!next && sameParagraph(end, next.start);
  const previousSame = !!previous && sameParagraph(previous.end, at);
  if (nextSame && !previousSame) previous = undefined;
  if (previousSame && !nextSame) next = undefined;
  const after = next && next.text.length <= limit ? next.text : '';
  const before = previous && after.length + previous.text.length < limit ? previous.text : '';
  return { before, after };
}

/**
 * Describe what a triage to-do is about, in the language of the request: the request itself with the sentences
 * around it, the due date or the deadline the sender mentioned, and last who asked and in which email.
 * The request comes first so a card clamped to its first lines always shows it.
 * `about` is a validated model summary; it replaces the surrounding sentences, never the facts.
 */
export function hyperSummarizeTriageDescription(input: HyperTriageSummaryInput, about?: string): string {
  const excerpt = hyperStripBidiControls(hyperCutText(input.excerpt ?? '', EXCERPT_LIMIT)).replace(/\s+/g, ' ').trim();
  const request = capitalizeLeadingAscii(stripLeadingVocative(excerpt, input.aliases)) || excerpt;
  const subjectText = input.subject ? hyperStripSubjectPrefixes(hyperStripBidiControls(input.subject)) : '';
  const labels = DESCRIPTION_LABELS[hyperTriageTodoLanguage(request || subjectText, input.cohort)];
  const sender = clip(hyperStripBidiControls(input.sender ?? '').replace(/\s+/g, ' ').trim(), 120);
  const summary = about?.trim() ? clip(hyperStripBidiControls(about).replace(/\s+/g, ' ').trim(), DESCRIPTION_ABOUT_LIMIT) : '';
  const lines: string[] = [];
  // The request and the sentence after it lead, so a card clamped to its first lines shows the request.
  // The sentence the sender wrote before it follows; with a model summary, the summary replaces both.
  const context = summary ? { before: '', after: '' }
    : requestContext(input.originalText, input.excerpt, input.aliases, Math.min(DESCRIPTION_CONTEXT_LIMIT, DESCRIPTION_REQUEST_LIMIT - request.length - 2));
  if (request) lines.push(clip([request, context.after].filter(Boolean).join(' '), DESCRIPTION_REQUEST_LIMIT));
  if (context.before) lines.push(context.before);
  if (summary) lines.push(summary);
  const due = input.resolvedDate && formatDue(input.resolvedDate, labels.locale, input.zone);
  const deadline = due ? undefined : triageAction(input).deadline;
  if (due) lines.push(`${labels.due}: ${due}`);
  else if (deadline) lines.push(`${labels.deadline}: ${deadline}`);
  lines.push(labels.source(input.rule, sender, clip(subjectText, 120)));
  return lines.join('\n');
}

/** Title and description for a triage to-do. A validated model draft wins field by field. */
export function hyperSummarizeTriageTodo(input: HyperTriageSummaryInput, draft?: HyperTriageTodoDraft | null): HyperTriageTodo {
  return {
    title: draft?.title || hyperSummarizeTriageTitle(input),
    description: hyperSummarizeTriageDescription(input, draft?.description),
  };
}

function keepsLanguage(text: string, expected?: 'he' | 'en'): boolean {
  const letters = text.replace(/https?:\/\/\S+|\S+@\S+/giu, ' ');
  const he = letters.match(/\p{Script=Hebrew}/gu)?.length ?? 0;
  const en = letters.match(/[a-z]/giu)?.length ?? 0;
  if (!expected) return he + en > 0;
  return expected === 'he' ? he > 0 && he * 2 >= en : en > 0 && en * 2 >= he;
}

const LINK_RE = /https?:\/\/[^\s<>"'()[\]]+|www\.[^\s<>"'()[\]]+|[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/giu;
/** A link or email address in a model's text that the source never mentions. */
function inventsLink(text: string, source: string): boolean {
  const known = source.toLowerCase();
  return (text.match(LINK_RE) ?? []).some(link => !known.includes(link.replace(/[.,;:!?]+$/u, '').toLowerCase()));
}

const STOP_WORDS = new Set(('the a an to for of and or with on in at by from this that these those it its me you your our my we us i is are be ' +
  'please את של עם על או גם כי אם זה זו זאת לי לך לנו אותו אותה אותם בבקשה נא').split(' '));
/** Words that carry meaning, each with its form without a plural "s" or a one-letter Hebrew prefix (הדוח -> דוח). */
function contentWords(text: string): Set<string> {
  const words = new Set<string>();
  const tokens = hyperStripBidiControls(text).normalize('NFC').toLowerCase().replace(/[֑-ׇ]/gu, '').match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? [];
  for (const word of tokens) {
    if (word.length < 2 || STOP_WORDS.has(word)) continue;
    words.add(word);
    if (/^[a-z]{4,}s$/u.test(word)) words.add(word.slice(0, -1));
    if (/^[ובלמהשכ]\p{Script=Hebrew}{2,}$/u.test(word)) words.add(word.slice(1));
  }
  return words;
}

/**
 * A model's title must share a word with the request, its subject or the local title: "Buy groceries" is not about
 * a budget request. A mixed-language request may be translated, so a title in its other language is not compared.
 */
function aboutTheRequest(title: string, source: HyperTriageSummaryInput): boolean {
  if (source.cohort === 'mixed' && hyperTriageTodoLanguage(title) !== hyperTriageTodoLanguage(source.excerpt ?? '')) return true;
  const known = contentWords([source.excerpt, source.subject, hyperSummarizeTriageTitle(source)].filter(Boolean).join(' '));
  return [...contentWords(title)].some(word => known.has(word));
}

/**
 * Check a model's to-do against the source request. A title must be short, in the request's language
 * (either language for mixed text), not a greeting, not just the subject and about the request; the owner's
 * name in front of it is dropped. A description must be a few sentences in the same language. Neither may
 * carry a link or an address the source does not have. Anything else is dropped so the local summary is used.
 */
export function hyperValidateTriageTodo(
  raw: { title?: unknown; description?: unknown } | null | undefined,
  source: Pick<HyperTriageSummaryInput, 'excerpt' | 'cohort' | 'subject' | 'aliases' | 'rule' | 'originalText'>,
): HyperTriageTodoDraft {
  const expected = source.cohort === 'mixed' ? undefined : hyperTriageTodoLanguage(source.excerpt ?? '', source.cohort);
  const subject = source.subject ? fold(hyperStripSubjectPrefixes(source.subject)) : '';
  const known = [source.excerpt, source.subject, source.originalText].filter(Boolean).join('\n');
  const draft: HyperTriageTodoDraft = {};
  if (typeof raw?.title === 'string') {
    const flat = hyperStripBidiControls(raw.title).replace(/\s+/g, ' ').trim();
    if (flat.length <= 100 && wordCount(flat) <= 14 && !GREETING_START_RE.test(flat) && keepsLanguage(flat, expected) && !inventsLink(flat, known)) {
      // "Nave: send the Q4 budget" -> "Send the Q4 budget".
      const bare = hyperNormalizeSummarizedTitle(stripLeadingVocative(flat, source.aliases), Infinity, Infinity);
      const title = hyperNormalizeSummarizedTitle(/^(?:answer|לענות)\s*:/iu.test(bare) ? bare : splitTrailingDeadline(bare).text);
      if (title.length >= 2 && fold(title) !== subject && aboutTheRequest(title, source)) draft.title = title;
    }
  }
  if (typeof raw?.description === 'string') {
    const text = hyperStripBidiControls(raw.description).replace(/\s+/g, ' ').trim();
    if (text.length >= 12 && text.length <= 800 && keepsLanguage(text, expected) && fold(text) !== fold(draft.title ?? '') && !inventsLink(text, known)) {
      draft.description = clip(text, DESCRIPTION_ABOUT_LIMIT);
    }
  }
  return draft;
}
