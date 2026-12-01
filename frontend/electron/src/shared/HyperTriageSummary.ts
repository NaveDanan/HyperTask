import type { HyperHubLanguageCohort } from './HyperTaskHub';

export interface HyperTriageSummaryInput {
  /** Extracted actionable sentence/excerpt from the source message. */
  excerpt?: string;
  /** Full original message/chat text (used for context/fallback). */
  originalText?: string;
  /** Source subject, thread title, or channel name. */
  subject?: string;
  /** Extraction rule name (e.g. 'Request addressed to you', 'Promise in Sent', 'Unanswered direct question'). */
  rule?: string;
  /** Known owner aliases/names to strip when used as leading vocatives. */
  aliases?: readonly string[];
  /** Language cohort if known. */
  cohort?: HyperHubLanguageCohort;
  /** True when a due date was already extracted into a structured due field. */
  hasResolvedDate?: boolean;
  /** Maximum character length of the summarized title (default 72). */
  maxLength?: number;
}

const DEFAULT_MAX_TITLE_LENGTH = 72;
const DEFAULT_ORIGINAL_TEXT_LIMIT = 2000;

const SUBJECT_PREFIX_RE = /^(?:(?:re|fwd?|aw|sv|tr|השב|העבר|תשובה)\s*:\s*|\[(?:ext(?:ernal)?|urgent|action required|fyi)\]\s*)+/iu;
const GENERIC_SUBJECT_RE = /^(?:outlook mail|no subject|meeting|update|hi|hello|hey|question|quick question|follow[\s-]?up|fyi|היי|שלום|עדכון|שאלה)$/iu;

const ENGLISH_GREETING_RE = /^(?:(?:hi|hey|hello|dear|good\s+(?:morning|afternoon|evening)|morning|afternoon|evening)(?:\s+(?:all|everyone|team|folks|there|[\p{Lu}][\p{L}'’-]+(?:\s+[\p{Lu}][\p{L}'’-]+)?))?)\s*[,:!-]\s*/iu;
const ENGLISH_NO_COMMA_GREETING_RE = /^(?:hi|hey|hello|dear)\s+[\p{Lu}][\p{L}'’-]{1,24}\s+(?=(?:please|kindly|could\s+you|can\s+you|would\s+you|will\s+you|i(?:'ll|’ll|\s+will))\b)/iu;
const HEBREW_GREETING_RE = /^(?:(?:היי|הי|שלום|אהלן|בוקר\s+טוב|צהריים\s+טובים|ערב\s+טוב)(?:\s+(?:לכולם|חברים|צוות|[\p{Script=Hebrew}][\p{Script=Hebrew}"'׳״-]+(?:\s+[\p{Script=Hebrew}][\p{Script=Hebrew}"'׳״-]+)?))?)\s*[,:!-]\s*/u;
const HEBREW_NO_COMMA_GREETING_RE = /^(?:היי|הי|שלום|אהלן)(?:\s+[\p{Script=Hebrew}][\p{Script=Hebrew}"'׳״-]{1,20})?\s+(?=(?:נא|אנא|בבקשה|תוכל(?:י|ו)?|אפשר|האם|אשמח|אודה|צריך|צריכה)(?!\p{L}))/u;
const LEADING_THANKS_RE = /^(?:thanks?(?:\s+in\s+advance)?|thank\s+you|תודה(?:\s+(?:רבה|מראש))?)\s*[,:!-]\s*/iu;

const ENGLISH_REQUEST_RE = /^(?:just\s+wanted\s+to\s+ask(?:\s+if\s+you)?|quick\s+(?:ask|request|favor|question)\s*[:,-]?|would\s+you\s+mind(?:\s+if\s+you)?|do\s+you\s+mind|i(?:'d|’d|\s+would)\s+appreciate(?:\s+it)?\s+if\s+you\s+(?:could|can|would)|could\s+you(?:\s+(?:please|kindly))?|can\s+you(?:\s+(?:please|kindly))?|would\s+you(?:\s+(?:please|kindly))?|will\s+you(?:\s+(?:please|kindly))?|please(?:\s+(?:be\s+sure\s+to|make\s+sure\s+to|remember\s+to|don['’]t\s+forget\s+to|help(?:\s+me)?(?:\s+to)?))?|kindly|make\s+sure\s+to|remember\s+to|be\s+sure\s+to|(?:we\s+|i\s+)?need\s+you\s+to|you\s+need\s+to)\s+/iu;
const ENGLISH_PROMISE_RE = /^(?:i(?:'ll|’ll|\s+will|\s+promise\s+to|\s+am\s+going\s+to|'m\s+going\s+to|’m\s+going\s+to|\s+plan\s+to|\s+intend\s+to)|we(?:'ll|’ll|\s+will))\s+/iu;

const HEBREW_REQUEST_RE = /^(?:(?:אשמח|אודה(?:\s+לך|\s+לכם|\s+לכן)?|מבקש(?:ת)?|רציתי\s+לבקש)\s+(?:מאוד\s+)?(?:אם\s+)?(?:האם\s+)?(?:ש(?=ת\p{L}))?|(?:האם\s+)?(?:תוכל(?:י|ו)?\s+|אפשר\s+ש(?=ת\p{L})|אפשר\s+|ניתן\s+)|(?:נא|אנא|בבקשה)\s+|(?:צריך|צריכה|יש)\s+)/u;

const HEBREW_VERB_INFINITIVES: readonly [RegExp, string][] = [
  [/^(?:אני\s+)?(?:אשלח|תשלח[יו]?|שלח[יו]?)(?=\s)/u, 'לשלוח'],
  [/^(?:אני\s+)?(?:אבדוק|תבדק[יו]?|תבדוק|בדוק|בדק[יו])(?=\s)/u, 'לבדוק'],
  [/^(?:אני\s+)?(?:אעדכן|תעדכנ[יו]?|תעדכן|עדכן|עדכנ[יו])(?=\s)/u, 'לעדכן'],
  [/^(?:אני\s+)?(?:אכין|תכינ[יו]?|תכין|הכן|הכינ[יו])(?=\s)/u, 'להכין'],
  [/^(?:אני\s+)?(?:אאשר|תאשר[יו]?|תאשר|אשר[יו]?)(?=\s)/u, 'לאשר'],
  [/^(?:אני\s+)?(?:אטפל|תטפל[יו]?|תטפל|טפל[יו]?)(?=\s)/u, 'לטפל'],
  [/^(?:אני\s+)?(?:אסיים|תסיימ[יו]?|תסיים|סיים|סיימ[יו])(?=\s)/u, 'לסיים'],
  [/^(?:אני\s+)?(?:אעביר|תעביר[יו]?|תעביר|העבר|העביר[יו])(?=\s)/u, 'להעביר'],
  [/^(?:אני\s+)?(?:אבצע|תבצע[יו]?|תבצע|בצע[יו]?)(?=\s)/u, 'לבצע'],
  [/^(?:אני\s+)?(?:אתעדף|תתעדפ[יו]?|תתעדף|תעדף|תעדפ[יו])(?=\s)/u, 'לתעדף'],
  [/^(?:אני\s+)?(?:אעבור|תעבר[יו]?|תעבור)(?=\s)/u, 'לעבור'],
  [/^(?:אני\s+)?(?:אתאם|תתאמ[יו]?|תתאם|תאם|תאמ[יו])(?=\s)/u, 'לתאם'],
  [/^(?:אני\s+)?(?:אסגור|תסגר[יו]?|תסגור|סגור|סגר[יו])(?=\s)/u, 'לסגור'],
];

const TRAILING_ENGLISH_FILLER_RE = /(?:[\s,;-]+|\s+)(?:please|kindly|thanks?(?:\s+(?:a\s+lot|so\s+much|in\s+advance|again))?|thank\s+you(?:\s+(?:very\s+much|so\s+much|in\s+advance))?|appreciate\s+it|when\s+you\s+(?:get|have)\s+a\s+(?:chance|moment|minute)|as\s+soon\s+as\s+possible|\basap\b|if\s+you\s+(?:can|could)|if\s+possible|at\s+your\s+earliest\s+convenience)[\s.!?]*$/iu;
const TRAILING_HEBREW_FILLER_RE = /(?:[\s,;-]+|\s+)(?:בבקשה|תודה(?:\s+(?:רבה|מראש|ענקית))?|אשמח(?:\s+לעדכון)?|אם\s+אפשר|כשיתאפשר(?:\s+לך)?|בהקדם(?:\s+האפשרי)?)[\s.!?]*$/u;

const TRAILING_RESOLVED_DATE_RE = /(?:[\s,;-]+|\s+)(?:(?:by\s+|before\s+|until\s+|on\s+)?(?:today|tonight|tomorrow|day\s+after\s+tomorrow|sunday|monday|tuesday|wednesday|thursday|friday|saturday|\d{4}-\d{2}-\d{2})|(?:עד\s+|ל?יום\s+)?(?:היום|הערב|מחרתיים|מחר|ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת))[\s.!?]*$/iu;

const VAGUE_ENGLISH_OBJECT_RE = /^(review|check|approve|send|handle|update|confirm|prioritize|look\s+at|complete|finish)\s+(?:it|this|that|them)$/iu;
const VAGUE_HEBREW_OBJECT_RE = /^(לבדוק|לאשר|לשלוח|לטפל|לעדכן|לתעדף|לעבור\s+על|לסיים)\s+(?:את\s+זה|בזה|אותו|אותה|אותם|אותן)$/u;

const CLAUSE_SPLIT_RE = /\s+(?:—|–|-)\s+|;\s+|,\s+(?:because|which|since|so\s+that|although|however|while|כי|שכן|מכיוון|אבל|אולם)\s+/iu;

const escapeRegExp = (value: string) => value.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');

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
  const slice = normalized.slice(0, maxChars);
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
    const pattern = aliases
      .map(alias => alias.trim())
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)
      .map(escapeRegExp)
      .join('|');
    if (pattern) {
      const aliasRe = new RegExp(`^(?:(?:hi|hey|hello|dear|היי|הי|שלום)\\s+)?(?:${pattern})(?:\\s*[,:!-]\\s*|\\s+(?=(?:(?:please|kindly|could|can|would|will)\\b|(?:נא|אנא|בבקשה|תוכל(?:י|ו)?|אפשר|האם|אשמח)(?!\\p{L}))))`, 'iu');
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

function truncateSmart(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const splitMatch = CLAUSE_SPLIT_RE.exec(text);
  if (splitMatch && splitMatch.index >= 18 && splitMatch.index <= maxLength) {
    return text.slice(0, splitMatch.index).replace(/[\s,;:-]+$/, '').trim();
  }
  const budget = Math.max(12, maxLength - 1);
  const candidate = text.slice(0, budget);
  const lastSpace = candidate.lastIndexOf(' ');
  const cut = lastSpace >= Math.floor(budget * 0.5) ? candidate.slice(0, lastSpace) : candidate;
  return cut.replace(/[\s,;:-]+$/, '').trim() + '…';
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
export function hyperNormalizeSummarizedTitle(raw: string, maxLength = DEFAULT_MAX_TITLE_LENGTH): string {
  let text = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  text = text.replace(/^["'“”«»`]+|["'“”«»`]+$/g, '').trim();
  text = text.replace(/^(?:todo|to-do|task|action|משימה)\s*:\s*/iu, '').trim();
  text = hyperStripSubjectPrefixes(text);
  const keepQuestion = /^(?:answer|reply|לענות)\s*:/iu.test(text) && text.endsWith('?');
  if (!keepQuestion) {
    text = text.replace(/[.!?,;:]+$/g, '').trim();
  }
  text = capitalizeLeadingAscii(text);
  return truncateSmart(text, maxLength);
}

/**
 * Deterministic multilingual (English / Hebrew / mixed) triage title summarizer.
 * Converts raw email/chat request sentences into concise, actionable todo titles.
 */
export function hyperSummarizeTriageTitle(input: HyperTriageSummaryInput): string {
  const maxLength = input.maxLength ?? DEFAULT_MAX_TITLE_LENGTH;
  const cleanSubject = input.subject ? hyperStripSubjectPrefixes(input.subject) : '';
  const usableSubject = cleanSubject && !GENERIC_SUBJECT_RE.test(cleanSubject) ? cleanSubject : '';

  const rawSource = (input.excerpt?.trim() || firstNonEmptyLine(input.originalText) || usableSubject).trim();
  if (!rawSource) return usableSubject || 'Review item';

  let text = rawSource.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  text = text.replace(/^["'“”«»]+|["'“”«»]+$/g, '').trim();
  text = hyperStripSubjectPrefixes(text);
  text = stripUrlsWhenNotSoleContent(text);
  text = stripLeadingVocative(text, input.aliases);

  const isDirectQuestion = input.rule === 'Unanswered direct question';
  let strippedRequestOrPromise = false;

  if (!isDirectQuestion) {
    let previous = '';
    while (text !== previous) {
      previous = text;
      const next = text
        .replace(ENGLISH_REQUEST_RE, '')
        .replace(ENGLISH_PROMISE_RE, '')
        .replace(HEBREW_REQUEST_RE, '')
        .trim();
      if (next !== text) {
        strippedRequestOrPromise = true;
        text = next;
      }
    }

    for (const [pattern, infinitive] of HEBREW_VERB_INFINITIVES) {
      if (pattern.test(text)) {
        text = text.replace(pattern, infinitive);
        strippedRequestOrPromise = true;
        break;
      }
    }

    // Simplify indirect object pronouns ("send me the deck" -> "send the deck", "לשלוח לי את הקובץ" -> "לשלוח את הקובץ").
    text = text
      .replace(/^(send|share|forward|email)\s+(?:me|us)\s+(?=(?:the|a|an|that|this|those|these)\b)/iu, '$1 ')
      .replace(/^(לשלוח|להעביר)\s+(?:לי|לנו)\s+(?=את(?!\p{L}))/u, '$1 ');
  }

  // Strip trailing polite closings and filler.
  let prevTail = '';
  while (text !== prevTail) {
    prevTail = text;
    text = text
      .replace(TRAILING_ENGLISH_FILLER_RE, '')
      .replace(TRAILING_HEBREW_FILLER_RE, '')
      .trim();
  }

  // Strip redundant trailing date phrase when a structured due date is already extracted.
  if (input.hasResolvedDate) {
    const withoutDate = text.replace(TRAILING_RESOLVED_DATE_RE, '').trim();
    if (withoutDate.length >= 6) text = withoutDate;
  }

  if (isDirectQuestion) {
    const cleanedQuestion = text.replace(/[.!]+$/g, '').replace(/\?+$/, '').trim();
    if (cleanedQuestion) {
      const prefix = looksHebrew(cleanedQuestion, input.cohort) ? 'לענות: ' : 'Answer: ';
      return truncateSmart(`${prefix}${capitalizeLeadingAscii(cleanedQuestion)}?`, maxLength);
    }
  } else {
    text = text.replace(/[.!?,;:]+$/g, '').trim();
  }

  // Enrich vague pronoun-only actions (e.g. "Review it" / "לאשר את זה") using the clean subject when available.
  if (usableSubject && text) {
    const enVague = VAGUE_ENGLISH_OBJECT_RE.exec(text);
    const heVague = VAGUE_HEBREW_OBJECT_RE.exec(text);
    if (enVague && !usableSubject.toLowerCase().includes(enVague[1].toLowerCase())) {
      text = `${enVague[1]} ${usableSubject}`;
    } else if (heVague && !usableSubject.includes(heVague[1])) {
      text = `${heVague[1]}: ${usableSubject}`;
    }
  }

  if (text.length < 2) {
    text = usableSubject || (strippedRequestOrPromise ? rawSource : rawSource);
  }

  return hyperNormalizeSummarizedTitle(text, maxLength);
}
