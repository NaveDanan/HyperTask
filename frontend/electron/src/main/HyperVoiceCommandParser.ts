import { z } from 'zod';
import { HYPER_ASSISTANT_MAX_PEOPLE, hyperAssistantMissingTools, type HyperAssistantBotCandidate,
  type HyperAssistantIntent,
  type HyperAssistantLanguage,
  type HyperAssistantPersonSlot,
  type HyperVoiceCommandPlan,
} from '@shared/HyperAssistant';
import { hyperBotFindGroup, type HyperBotConfig, type HyperBotsRoom, type HyperBotsSettings } from '@shared/HyperBots';
import {
  extractVoiceBotConversation,
  extractVoiceBotGroupTask,
  extractVoiceBotMention,
  hyperBotDisplayHandle,
  hyperStripDiacritics,
} from '@shared/HyperBotResolver';
import { hyperFindPlainPersonSpan, hyperParseMentions, hyperSerializeMention } from '@shared/HyperPeopleMentions';
import { HYPER_PERSON_SEPARATOR } from '@shared/HyperAssistantPeople';
import { hyperApplyVoiceReplacements, type HyperVoiceReplacementRules } from '@shared/HyperVoiceReplacements';
import { SettingsError } from './settings-error';
import { HYPER_PERSON_NAME_WORD_LIMIT, hyperCleanPersonQuery, hyperMatchesNamePair, type HyperPeopleResolver } from './HyperPeopleResolver';

// Hybrid bilingual (English + Hebrew + mixed) voice command parser.
// Deterministic-first extraction of bot triggers, intent, and co-worker spans,
// backed by HyperPeopleResolver (AD + Outlook Contacts/GAL/recent correspondents),
// with optional bounded LLM structured refinement when deterministic extraction is incomplete.

export interface HyperCommandParserOptions {
  peopleResolver: HyperPeopleResolver;
  /** Optional fast LLM refinement callback (must honor AbortSignal). Never blocks if absent or failing. */
  refineWithLlm?: (prompt: string, signal: AbortSignal) => Promise<string | null>;
  llmTimeoutMs?: number;
}

interface ExtractedSpan {
  rawName: string;
  query: string;
  start: number;
  end: number;
  role: HyperAssistantPersonSlot['role'];
  /** Present when the user already supplied a verified @[Name](mailto:email) token. */
  presetEmail?: string;
  /** True when a plain @ starts a person span that can be shortened against the directory. */
  explicitMention?: boolean;
  /** True when a Hebrew proclitic like `ל` was glued to the start of rawName (e.g. `לישראל ישראלי`). */
  hadGluedPrefix?: string;
  /** Alternative reading of an attached ו, considered only after a complete name misses. */
  possibleList?: [ExtractedSpan, ExtractedSpan];
  /** A bare weekday before a time of day could also be a surname. */
  possibleWeekday?: string;
}

const HEBREW_RE = /[\u0590-\u05FF]/g;
const LATIN_RE = /[A-Za-z]/g;
const EMAIL_RE = /^[^\s@<>()[\]\\]+@[^\s@<>()[\]\\]+\.[^\s@<>()[\]\\]+$/u;

export function detectCommandLanguage(text: string): HyperAssistantLanguage {
  const heCount = (text.match(HEBREW_RE) ?? []).length;
  const enCount = (text.match(LATIN_RE) ?? []).length;
  if (heCount > 0 && enCount > 0) {
    // Require meaningful presence of both scripts (not just a single "PM" or "CC")
    if (heCount >= 2 && enCount >= 3) return 'mixed';
    return heCount >= enCount ? 'he' : 'en';
  }
  return heCount > 0 ? 'he' : 'en';
}

const EN_MEETING_CREATE =
  /\b(?:(?:set(?:\s+up)?|schedule|book|create|arrange|organize|plan|add|put)\b[^.!?\n]*\b(?:meeting|event|call|sync|appointment|session|catch[\s-]?up|1:1|invite|invitation|calendar)\b|invite\s+\S+|meet(?:ing)?\s+with\b)/iu;
const HE_MEETING_CREATE =
  /(?:(?:תקבע|תקבעי|לקבוע|קבע|קבעי|תזמן|תזמני|לזמן|זמן|זמני|תתאם|תתאמי|לתאם|תאם|תאמי|תוסיף|להוסיף|צור|ליצור|תארגן|לארגן|שיקבע|שתקבע|שיתאם|שיזמן)[^.!?\n]*(?:פגישה|ישיבה|שיחה|אירוע|זימון|יומן)|(?:פגישה|ישיבה|שיחה)\s+עם\b|(?:תזמין|להזמין|הזמן)\s+(?:את\s+)?\S+)/u;

const EN_EMAIL_SEND =
  /\b(?:(?:send|write|compose|draft|shoot)\s+(?:an?\s+)?(?:e-?mail|mail|message|note)|e-?mail\s+(?!list|inbox|unread|messages\b)\S+|mail\s+(?:to\s+)?\S+|reply(?:\s+all)?\s+to\b|forward\s+(?:this|that|the|an?\s+\w+)?\s*(?:e-?mail|mail|message|invite)?\s*to\b)/iu;
const HE_EMAIL_SEND =
  /(?:(?:תשלח|תשלחי|לשלוח|שלח|שלחי|תכתוב|תכתבי|לכתוב|כתוב|תנסח|לנסח|שישלח|שתשלח|תעביר|להעביר|העבר|תענה|לענות|תשיב|להשיב)[^.!?\n]*(?:מייל|אימייל|דוא"ל|דואל|דואר|הודעה)|(?:מייל|אימייל|דוא"ל|דואל)\s+(?:ל|אל\s))/u;

// A read-state modifier can precede the sender or follow the name. Keep the same
// grammar for finding the sender boundary and applying the Outlook filter.
const HE_UNREAD = String.raw`ו?ש?(?:(?:עדיין|עוד|רק)\s+)?(?:(?:טרם|לא)\s+(?:נקרא(?:ו|ה|ות|ים)?|קראתי|קראנו)|(?:לא|בלתי)\s+קרוא(?:ים|ות|ה)?)(?:\s+עדיין)?`;
const UNREAD_PATTERN = String.raw`(?:${HE_UNREAD}|unread|(?:that\s+)?I\s+haven['’]?t\s+read)(?=$|[\s,;.!?])`;
const STARTS_UNREAD = new RegExp('^' + UNREAD_PATTERN, 'iu');
const UNREAD_MODIFIER = new RegExp(String.raw`(?:^|[\s,])${UNREAD_PATTERN}`, 'iu');

// Match a sender only after a mail noun. In particular the first mem of a standalone
// name such as משה is never treated as the Hebrew preposition "from".
const SENDER_CUE = new RegExp(String.raw`(?:\b(?:unread\s+)?(?:e-?mails?|mail|messages?)\s+from\s+|(?:א?י?מייל(?:ים)?|דוא["״]?ל|דואר|הודעות|הודעה)(?:\s+(?:חדשים|אחרונים|חדשות|אחרונות|שקיבלתי|שהגיעו|שהגיע|${HE_UNREAD})){0,3}\s+(?:מאת\s+|מ[-־–—]?\s+|(מ)[-־–—]?(?!חר(?:תיים)?(?:\s|$)|אתמול|השבוע|החודש|שבוע|חודש|היום|שלי|מנ[וה](?!\p{L}))(?=[\p{L}@])))`, 'iu');
const MAIL_WRITE_VERB = /(?:\b(?:send|compose|forward|write|draft|reply)\b|(?:^|\s)(?:שלח|שלחי|תשלח|תשלחי|לשלוח|כתוב|העבר|השב|הגב)(?=\s|$))/iu;

export function detectCommandIntent(text: string): HyperAssistantIntent {
  const clean = hyperStripDiacritics(text);
  const sender = SENDER_CUE.exec(clean);
  if (sender && !MAIL_WRITE_VERB.test(clean.slice(0, sender.index))) return 'mail-search';
  if (EN_MEETING_CREATE.test(clean) || HE_MEETING_CREATE.test(clean)) return 'meeting';
  if (EN_EMAIL_SEND.test(clean) || HE_EMAIL_SEND.test(clean)) return 'email';
  return 'general';
}

const EN_STOP_WORDS = new Set([
  'tomorrow', 'today', 'tonight', 'yesterday', 'morning', 'afternoon', 'evening', 'night',
  'next', 'this', 'last', 'on', 'at', 'in', 'by', 'until', 'till', 'from', 'for', 'around',
  'between', 'about', 'regarding', 'concerning', 're', 'subject', 'title', 'titled', 'called',
  'named', 'saying', 'asking', 'telling', 'that', 'which', 'because', 'please', 'thanks',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'mon', 'tue', 'tues', 'wed', 'thu', 'thur', 'thurs', 'fri', 'sat', 'sun',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
  'am', 'pm', 'noon', 'midnight', 'hour', 'hours', 'minutes', 'mins',
  'teams', 'skype', 'zoom', 'online', 'link', 'room', 'location', 'office',
  'cc', 'bcc', 'to', 'with', 'send', 'set', 'schedule', 'create', 'book', 'email', 'mail', 'meeting',
]);

const HE_STOP_WORDS = new Set([
  'מחר', 'היום', 'מחרתיים', 'אתמול', 'הערב', 'הבוקר', 'השבוע', 'בשבוע', 'בחודש',
  'ביום', 'יום', 'בשעה', 'שעה', 'בבוקר', 'בצהריים', 'אחר', 'בערב', 'בלילה',
  'על', 'לגבי', 'בנושא', 'אודות', 'בנוגע', 'בשם', 'שכותרתו', 'שכותרתה', 'שיאמר', 'שאומר',
  'כדי', 'בבקשה', 'תודה', 'ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת',
  'בזום', 'בטימס', 'אונליין', 'במשרד', 'בחדר', 'עותק', 'עם', 'אל', 'את', 'עבור', 'בשביל',
  'לקבוע', 'לשלוח', 'לכתוב', 'לדבר', 'לתאם', 'לזמן', 'להזמין', 'לבדוק', 'לעבור', 'להעביר',
  'מייל', 'אימייל', 'דואל', 'פגישה', 'ישיבה', 'שיחה', 'אירוע', 'יומן', 'הודעה',
  'בשש', 'בשבע', 'בשמונה', 'בתשע', 'בעשר', 'באחת', 'בשתיים', 'בשלוש', 'בארבע', 'בחמש',
  'שש', 'שבע', 'שמונה', 'תשע', 'עשר', 'אחת', 'שתיים', 'שלוש', 'ארבע', 'חמש', 'וחצי', 'ורבע',
]);

const NON_PERSON_SINGLE = new Set([
  'me', 'myself', 'us', 'him', 'her', 'them', 'you', 'everyone', 'everybody', 'anyone', 'someone',
  'team', 'group', 'all', 'staff', 'company', 'my', 'the', 'a', 'an', 'it', 'this', 'that',
  'calendar', 'inbox', 'draft', 'drafts', 'mail', 'email', 'meeting', 'event', 'call', 'note', 'message',
  'איתי', 'אותי', 'איתנו', 'אותנו', 'כולם', 'מישהו', 'משהו', 'הצוות', 'צוות', 'הקבוצה', 'עצמי',
  'פגישה', 'מייל', 'אימייל', 'הודעה', 'יומן', 'טיוטה', 'שיחה', 'ישיבה', 'דוח', 'הדוח',
]);

const PERSON_CLAUSE = /^(?:ו?(?:תראה|תראי|בדוק|תבדוק|תבדקי|תגיד|תגידי|תמצא|תמצאי|תסכם|תסכמי|הצג|אם|האם|יש|לגבי|תכתוב|תכתבי|תעדכן|תעדכני)|שהוא|שהיא|שצריך|שאני|שעליו|שעליה|שיש|שיביא|שישלח|שתשלח|שיזכור|שיזכיר|שהם|בעניין|בנדון|בקשר|ביחס|מתאריך|מאז|מהשבוע|מהחודש|משבוע|מיום|עכשיו|find|check|show|since|where|whose|who|ask|then)$/iu;

const HE_TIME_UNIT = /^(?:דקה|דקות|שעה|שעתיים|שעות|יום|יומיים|ימים|שבוע(?:יים|ות)?|חודש(?:יים|ים)?|רבעון|רבעונים|שנה|שנתיים|שנים)$/u;
const HE_TIME_COUNT = /^(?:[במל][-־–—]?)?(?:חצי|רבע|שני|שתי|שלו?ש|ארבע|חמי?ש|שי?ש|שבע|שמונ|תשע|עשר|עשרים|שלושים|ארבעים|חמישים|שישים|שבעים|שמונים|תשעים|מאה|כמה|מספר)(?:ה|ת)?$/u;
const HE_TIME_CUE = /^(?:במהלך|במשך|בעוד|מלפני|לפני|החל|עד|בתאריך|מתחילת|מסוף|מ?אתמול|מ?שלשום|מ?אמש|מהבוקר|מהערב|לאחרונה)$/u;
const HE_WEEKDAY = /^(?:ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת)$/u;
// Recognize a second instruction before interpreting a prefixed ו as a list separator.
// Keep this lexical so actual names such as ותיק or ותד are not treated as commands.
const HE_FOLLOW_UP = /^ו?(?:ת(?:זכיר|אמר|וודא|סביר|ודיע|ציע|וסיף|אשר|שלח|צרף)|ת?(?:בקש|שאל|מסור|ציין|פרט|ברר|דרוש|כתוב)|הזכר|הודע|הוסף|הצע|ודא)(?:י|ו)?$/u;

const HE_SURNAME_PREFIX = /^(?:בי?ן|בת|בר|אבן)$/u;
const HE_TIME_OF_DAY = /^(?:בבוקר|בצהריים|בערב|בלילה)$/u;

function isHebrewNamePart(previous: string, word: string): boolean {
  // שבת can also be a standalone surname, as in דנה שבת.
  return word === 'שני' || (word === 'שבע' && previous === 'בת') ||
    (word === 'שבת' && /[א-ת]/u.test(previous));
}

function startsHebrewTime(word: string, following: string): boolean {
  // Count words can be names too (שני כהן). Require the unit in שני השבועות, בשלושת הימים, etc.
  const token = word.replace(/^ו/u, '');
  return HE_TIME_CUE.test(token) || HE_TIME_UNIT.test(token.replace(/^[במל]?ה?/u, '')) ||
    (token.startsWith('ב') && HE_WEEKDAY.test(token.slice(1))) ||
    (HE_WEEKDAY.test(token) && /^(?:הבאה?|הקרובה?|האחרונה?|שעברה?|ה[-־]?\d+)$/u.test(following)) ||
    (HE_TIME_COUNT.test(token) && HE_TIME_UNIT.test(following.replace(/^ה/u, '')));
}

function isStopToken(token: string): boolean {
  const clean = hyperStripDiacritics(token).toLowerCase().replace(/^['".,!?;:()[\]-]+|['".,!?;:()[\]-]+$/g, '');
  if (!clean) return true;
  if (/\d/.test(clean)) return true;
  if (EN_STOP_WORDS.has(clean) || HE_STOP_WORDS.has(clean)) return true;
  if (/^ב[-–—]?\d/.test(clean)) return true;
  if (/^(?:ב|ל)(?:יום|שעה|בוקר|ערב|צהריים|שבוע|חודש|זום|טימס)/.test(clean)) return true;
  return false;
}

function isValidPersonCandidate(phrase: string, explicitMention = false): boolean {
  const q = hyperCleanPersonQuery(phrase);
  if (q.length < 2) return false;
  if (EMAIL_RE.test(q)) return true;
  const words = q.split(/\s+/u).filter(Boolean);
  if (!words.length || words.length > HYPER_PERSON_NAME_WORD_LIMIT) return false;
  if (explicitMention) return /\p{L}/u.test(q);
  if (q === 'שני') return true;
  if (words.length === 1 && NON_PERSON_SINGLE.has(words[0]!.toLowerCase())) return false;
  if (words.every((w) => isStopToken(w) || NON_PERSON_SINGLE.has(w.toLowerCase()))) return false;
  return true;
}

/**
 * Given a slice starting right after a cue preposition/verb, extracts 1+ person spans up to
 * the first temporal/topic/clause stop word, splitting multi-person lists on `,`, `and`, `&`, or Hebrew `ו`.
 */
function extractPeopleFromPhrase(
  fullText: string,
  phraseStart: number,
  role: HyperAssistantPersonSlot['role'],
  gluedPrefixChar?: string,
  explicitMention = false,
): ExtractedSpan[] {
  const tail = fullText.slice(phraseStart);
  // Match a complete email first so its dots and digits stay inside the recipient.
  const tokenRe = /[A-Za-z0-9_+%'!-]+(?:\.[A-Za-z0-9_+%'!-]+)*@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+|[.!?\n\r;:()[\]{}<>]|[^\s,.!?;:()[\]{}<>]+|,/gu;
  type PersonToken = { text: string; start: number; end: number; possibleWeekday?: string };
  const rawTokens: PersonToken[] = [];
  for (const m of tail.matchAll(tokenRe)) {
    if (/^[.!?\n\r;:()[\]{}<>]$/u.test(m[0])) break;
    rawTokens.push({ text: m[0], start: m.index, end: m.index + m[0].length });
  }

  // Group into segments separated by commas, "and", "&", or Hebrew "ו"
  const segments: Array<{ tokens: PersonToken[]; gluedPrefix?: string }> = [];
  let current: PersonToken[] = [];
  let currentGlued = gluedPrefixChar;

  const flush = () => {
    if (current.length) {
      segments.push({ tokens: current, gluedPrefix: currentGlued });
      current = [];
      currentGlued = undefined;
    }
  };

  for (let i = 0; i < rawTokens.length; i++) {
    const tok = rawTokens[i]!;
    const stripped = hyperStripDiacritics(tok.text);
    const lower = stripped.toLowerCase();
    if (role === 'from' && STARTS_UNREAD.test(hyperStripDiacritics(tail.slice(tok.start, tok.start + 80)))) break;
    if (role === 'from' && /^(?:ו?רק|ו?שלא|שטרם|שעדיין)$/u.test(stripped)) break;
    // Bare imperatives (בקשי, מסורי) are surnames too. Inside an uninterrupted
    // name require a conjunction or future-tense verb before ending the phrase.
    if ((current.length ? /^[ות]/u.test(stripped) : segments.length) && HE_FOLLOW_UP.test(stripped)) break;
    const next = hyperStripDiacritics(rawTokens[i + 1]?.text ?? '');
    const previous = hyperStripDiacritics(current.at(-1)?.text ?? '');
    if (PERSON_CLAUSE.test(stripped) || startsHebrewTime(stripped, next)) break;
    if (HE_WEEKDAY.test(stripped) && HE_TIME_OF_DAY.test(next)) {
      // A second date clarifies שבת בבוקר של יום ראשון. Without that context,
      // דנה שבת בבוקר needs a choice, while יעל בן שבת is a compound name.
      const compound = stripped === 'שבת' && HE_SURNAME_PREFIX.test(previous);
      const dateIndex = i + (hyperStripDiacritics(rawTokens[i + 2]?.text ?? '') === 'של' ? 3 : 2);
      const separateDate = /^(?:ביום|יום|מחר|מחרתיים|היום|אתמול)$/u.test(hyperStripDiacritics(rawTokens[dateIndex]?.text ?? ''));
      if (!isHebrewNamePart(previous, stripped) || (!compound && !separateDate && current.length !== 1)) break;
      if (!compound && !separateDate) tok.possibleWeekday = next;
    }
    const afterVav = /^ו[א-ת]{2,}$/u.test(stripped) ? stripped.slice(1) : '';
    if (afterVav && afterVav !== 'שני' && (HE_STOP_WORDS.has(stripped) || isStopToken(afterVav) || PERSON_CLAUSE.test(afterVav))) break;
    // A following explicit address owns its own span, even with an attached
    // Hebrew conjunction or repeated preposition (ו@ or ול @).
    if (current.length && (/^(?:ו(?:גם|[למב])?)?@/u.test(stripped) ||
        (/^ו(?:גם|[למב])?$/u.test(stripped) && next.startsWith('@')))) break;
    if (current.length && EMAIL_RE.test(current[0]!.text.replace(/^@/u, ''))) {
      flush();
      if (tok.text !== ',' && lower !== 'and' && tok.text !== '&' && stripped !== 'ו') break;
    }

    // Comma / conjunction separators between multiple people
    if (tok.text === ',' || lower === 'and' || tok.text === '&' || stripped === 'ו' ||
      (role === 'from' && (lower === 'or' || stripped === 'או'))) {
      flush();
      continue;
    }

    // Keep a possible boundary even for two single names. A ו can also
    // belong to the surname, so both readings will be considered together.
    if (afterVav && current.length && (current.length > 1 || isValidPersonCandidate(current[0]!.text, explicitMention))) {
      flush();
      const repeatedPrefix = role === 'to' ? 'ל' : role === 'from' ? 'מ' : '';
      const repeated = repeatedPrefix && afterVav.startsWith(repeatedPrefix) && afterVav.length >= 3;
      // Preserve the original offset through any niqqud on ו, ול or ומ.
      const prefix = repeated ? /^ו\p{M}*[למ]\p{M}*/u : /^ו\p{M}*/u;
      currentGlued = prefix.exec(tok.text)?.[0] ?? stripped.slice(0, repeated ? 2 : 1);
      const start = tok.start + currentGlued.length;
      current.push({ text: tok.text.slice(currentGlued.length), start, end: tok.end });
      continue;
    }

    // Check stop word (e.g. "tomorrow", "at", "about", "מחר", "בשש", "על", "לגבי")
    const possibleName = (current.length === 0 && (explicitMention || lower === 'may' ||
      (stripped === 'שבת' && /^[א-ת]{2,}$/u.test(next) && !isStopToken(next)))) ||
      isHebrewNamePart(previous, stripped);
    if (!possibleName && !EMAIL_RE.test(tok.text) && isStopToken(tok.text)) {
      break;
    }

    if (current.length >= HYPER_PERSON_NAME_WORD_LIMIT) {
      break;
    }

    // Skip filler article "the" / "a" only at start of a person phrase — if first word is article + non-person, abort
    if (current.length === 0 && (lower === 'the' || lower === 'a' || lower === 'an' || lower === 'my' || lower === 'our')) {
      break;
    }

    current.push(tok);
  }
  flush();

  const spans: ExtractedSpan[] = [];
  for (const seg of segments) {
    if (!seg.tokens.length) continue;
    const first = seg.tokens[0]!;
    const last = seg.tokens[seg.tokens.length - 1]!;
    const start = phraseStart + first.start;
    const end = phraseStart + last.end;
    const rawName = fullText.slice(start, end);
    const query = hyperCleanPersonQuery(rawName);
    if (!isValidPersonCandidate(rawName, explicitMention)) continue;
    spans.push({
      rawName,
      query,
      start,
      end,
      role,
      ...(last.possibleWeekday && { possibleWeekday: last.possibleWeekday }),
      ...(seg.gluedPrefix ? { hadGluedPrefix: seg.gluedPrefix } : {}),
    });
  }
  return spans;
}

function hasListCue(left: ExtractedSpan, right: ExtractedSpan): boolean {
  return hyperStripDiacritics(right.hadGluedPrefix ?? '').length > 1 || (left.query.includes(' ') && right.query.includes(' '));
}

// A fragment left after removing ו can fuzzy-match an unrelated name. For a
// weak list cue, accept only confirmed aliases or words actually in a name.
function hasNameEvidence(slot: HyperAssistantPersonSlot): boolean {
  if (slot.cutShort || slot.error || slot.status === 'unresolved') return false;
  if (slot.status === 'exact') return true;
  const candidates = slot.selected ? [slot.selected] : slot.candidates;
  const words = slot.query.toLowerCase().split(' ');
  return candidates.some(person => {
    const tokens = hyperCleanPersonQuery(person.name).toLowerCase().split(' ');
    return words.every(word => tokens.includes(word));
  });
}

/** Preserve possible surnames first, then let voice lookup also try the complete
 * phrase across stronger list cues. Typed calls have no directory to disambiguate them. */
function joinAttachedNames(text: string, parts: ExtractedSpan[], includeLists = false): ExtractedSpan[] {
  const spans: ExtractedSpan[] = [];
  for (const right of parts) {
    const left = spans.at(-1);
    const prefix = right.hadGluedPrefix;
    if (left && !left.presetEmail && left.role === right.role && prefix?.startsWith('ו') &&
      text.slice(left.end, right.start).trim() === prefix && (includeLists || !hasListCue(left, right))) {
      // Retain the original spelling and offsets, including the ו but excluding a leading @.
      const rawName = text.slice(left.end - left.rawName.length, right.end);
      if (isValidPersonCandidate(rawName, left.explicitMention)) {
        spans[spans.length - 1] = {
          ...left, rawName, query: hyperCleanPersonQuery(rawName), end: right.end, possibleList: [left, right],
        };
        continue;
      }
    }
    spans.push(right);
  }
  return spans;
}

type ResolvedSpan = { span: ExtractedSpan; slot: HyperAssistantPersonSlot };

/** Dictation sometimes inserts a comma at a surname-first pause. Only combine two
 * bare Hebrew tokens if both independent lookups identify the same full name.
 * Never join mentions, repeated recipient cues, conjunctions or longer lists. */
function reconcileSpokenComma(text: string, resolved: ResolvedSpan[]): ResolvedSpan[] {
  if (resolved.length !== 2) return resolved;
  const [first, second] = resolved as [ResolvedSpan, ResolvedSpan];
  const { span: left } = first, { span: right } = second;
  if (left.role !== right.role || right.hadGluedPrefix || !/^\s*,\s*$/u.test(text.slice(left.end, right.start)) ||
      resolved.some(({ span }) => span.presetEmail || span.explicitMention || span.possibleList || !/^[א-ת]{2,}$/u.test(span.query))) return resolved;
  const email = (address: string) => address.trim().toLowerCase();
  const rightAddresses = new Set(second.slot.candidates.map(person => email(person.email)));
  const common = first.slot.candidates.filter(person => rightAddresses.has(email(person.email)) &&
    hyperMatchesNamePair(left.query, right.query, person));
  if (!common.length) return resolved;
  const onlyShared = resolved.every(({ slot }) => slot.candidates.every(person => common.some(candidate => email(candidate.email) === email(person.email))));
  if (!onlyShared) return resolved;
  const rawName = text.slice(left.start, right.end);
  const query = left.query + ' ' + right.query;
  const span = { ...left, rawName, query, end: right.end };
  const cutShort = resolved.some(({ slot }) => slot.cutShort);
  const error = first.slot.error || second.slot.error;
  const selected = common.length === 1 && !cutShort && !error && first.slot.selected && second.slot.selected ? common[0]! : null;
  return [{ span, slot: { id: first.slot.id, role: left.role, query, rawName, selected, candidates: common,
    status: selected ? 'fuzzy' : 'ambiguous', ...(cutShort && { cutShort }), ...(error && { error }) } }];
}

interface CueRule {
  pattern: RegExp;
  role: HyperAssistantPersonSlot['role'];
  /** When true, the cue regex captured a glued Hebrew prefix like `ל` in group 1 right before the name. */
  gluedPrefixGroup?: number;
  intentOnly?: HyperAssistantIntent;
}

const CUE_RULES: CueRule[] = [
  { pattern: new RegExp(SENDER_CUE.source, 'giu'), role: 'from', intentOnly: 'mail-search', gluedPrefixGroup: 1 },
  // English meeting & invite cues
  { pattern: /\b(?:meeting|meet|sync|call|chat|appointment|session|catch[\s-]?up|1:1|one[\s-]on[\s-]one)\s+with\s+/giu, role: 'attendee' },
  { pattern: /\b(?:invite|inviting)\s+/giu, role: 'attendee' },
  // English email cues
  { pattern: /\b(?:send(?:\s+an?)?\s+(?:e-?mail|mail|message|note|invite|invitation)|write(?:\s+an?)?\s+(?:e-?mail|mail|message|note)|reply(?:\s+all)?|forward(?:\s+(?:this|that|the|it|an?\s+\w+))?)\s+to\s+/giu, role: 'to' },
  { pattern: /\b(?:e-?mail|mail)\s+(?:to\s+)?/giu, role: 'to' },
  { pattern: /\b(?:cc|bcc|copy)\s+/giu, role: 'cc' },
  // Generic English "with" when intent is meeting
  { pattern: /\bwith\s+/giu, role: 'attendee', intentOnly: 'meeting' },

  // Hebrew meeting & invite cues
  { pattern: /(?:פגישה|ישיבה|שיחה|אירוע|זימון|להיפגש|ניפגש)\s+עם\s+/gu, role: 'attendee' },
  { pattern: /(?:להזמין|תזמין|תזמיני|הזמן|הזמיני|לזמן|תזמן|תזמני|זמן)\s+(?:את\s+)?/gu, role: 'attendee' },
  // Hebrew email cues: standalone "אל " / "ל- " / attached "ל" (e.g. "מייל לישראל ישראלי" or "מייל ל-Aaron")
  { pattern: /(?:מייל|אימייל|דוא["״]?ל|הודעה|דואר|תזכורת)(?:\s+(?:תזכורת|קצרה?|עדכון|דחופה?|בקשה|תודה|מעקב|נוסף|אישית?)){0,3}\s+(?:אל\s+|ל[-־–—]\s*|ל\s+|(ל)(?!גבי|שלוח|בקש|הזכיר|עדכן)(?=[\p{L}]{2,}|@))/gu, role: 'to', gluedPrefixGroup: 1 },
  { pattern: /(?:^|\s)(?:שלח|שלחי|תשלח|תשלחי|לשלוח|כתוב|כתבי|תכתוב|תכתבי)\s+(?:אל\s+|ל[-־–—]\s*|ל\s+|(ל)(?!י(?:\s|$)|נו(?:\s|$))(?=[\p{L}]{2,}|@))/gu, role: 'to', gluedPrefixGroup: 1, intentOnly: 'email' },
  // Hebrew send/forward/reply cues with "אל " / "ל- " / attached "ל"
  { pattern: /(?:להעביר|תעביר|תעבירי|העבר|לענות|תענה|תעני|ענה|להשיב|תשיב)\s+(?:אל\s+|ל[-–—]\s*)/gu, role: 'to' },
  { pattern: /(?:להעביר|תעביר|תעבירי|העבר|לענות|תענה|תעני|ענה|להשיב|תשיב)\s+(ל)(?=[\u0590-\u05FFA-Za-z]{2,})/gu, role: 'to', gluedPrefixGroup: 1 },
  // Hebrew CC
  { pattern: /(?:בעותק|עותק)\s+(?:אל\s+|ל[-–—]\s*)?/gu, role: 'cc' },
  // Generic Hebrew "עם" when intent is meeting
  { pattern: /(?:^|\s)עם\s+/gu, role: 'attendee', intentOnly: 'meeting' },
];

/** Extracts deterministic person spans (already-serialized mentions, explicit `@Name`, and EN/HE preposition cues). */
export function extractPersonSpans(
  commandText: string,
  intent: HyperAssistantIntent,
  excludeBotHandles: ReadonlySet<string>,
  peopleMentions?: ReadonlySet<number>,
): ExtractedSpan[] {
  const spans: ExtractedSpan[] = [];
  const overlaps = (start: number, end: number) => spans.some((s) => start < s.end && end > s.start);

  const defaultRole = intent === 'mail-search' ? 'from' : intent === 'email' ? 'to' : 'attendee';
  // 1. Existing serialized @[Name](mailto:email) tokens
  for (const part of hyperParseMentions(commandText)) {
    if (part.kind !== 'mention') continue;
    const { name, email } = part.person;
    spans.push({ rawName: name, query: name, start: part.start, end: part.end, role: defaultRole, presetEmail: email });
    if (spans.length > HYPER_ASSISTANT_MAX_PEOPLE) return spans;
  }

  // 2. Explicit `@Name` mentions in commandText (skipping emails and bot handles)
  for (let i = 0; i < commandText.length; i++) {
    if (commandText[i] !== '@') continue;
    if (i > 0 && !/[\s([{"'׳״,;:]/.test(commandText[i - 1]!) && !peopleMentions?.has(i)) continue;
    if (overlaps(i, i + 1)) continue;
    const extracted = extractPeopleFromPhrase(commandText, i + 1, defaultRole, undefined, true);
    const first = extracted[0];
    if (!first) continue;
    const fullStart = i;
    const fullEnd = first.end;
    const handleLower = ('@' + first.query).toLowerCase();
    if (excludeBotHandles.has(handleLower) && !peopleMentions?.has(i)) continue;
    if (!overlaps(fullStart, fullEnd)) {
      spans.push({ ...first, start: fullStart, end: fullEnd, explicitMention: true });
      if (spans.length > HYPER_ASSISTANT_MAX_PEOPLE) return spans;
      for (const part of extracted.slice(1)) {
        if (!part.hadGluedPrefix?.startsWith('ו') || overlaps(part.start, part.end) ||
          excludeBotHandles.has(('@' + part.query).toLowerCase())) break;
        spans.push(part);
        if (spans.length > HYPER_ASSISTANT_MAX_PEOPLE) return spans;
      }
    }
  }

  // 3. Conversational EN & HE preposition / verb cues
  for (const rule of CUE_RULES) {
    if (intent === 'mail-search' && rule.role !== 'from') continue;
    if (rule.intentOnly && rule.intentOnly !== intent) continue;
    rule.pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.pattern.exec(commandText)) !== null) {
      const phraseStart = m.index + m[0].length;
      if (overlaps(phraseStart, phraseStart + 1) && commandText[phraseStart] !== '@') continue;
      const glued = rule.gluedPrefixGroup ? m[rule.gluedPrefixGroup] : undefined;
      const found = extractPeopleFromPhrase(commandText, phraseStart, rule.role, glued);
      for (const span of found) {
        // Avoid re-extracting a bot handle or overlapping span
        if (excludeBotHandles.has(('@' + span.query).toLowerCase())) continue;
        if (!overlaps(span.start, span.end)) {
          spans.push(span);
          if (spans.length > HYPER_ASSISTANT_MAX_PEOPLE) return spans;
        }
      }
    }
  }

  return joinAttachedNames(commandText, spans.sort((a, b) => a.start - b.start));
}

/** Use the same person boundaries in typed chat and confirmed voice commands.
 * A resolved directory address and unrelated filters from the model remain intact. */
export function hyperOutlookPersonArguments(tool: 'outlook_list_messages' | 'outlook_search_people', args: unknown, text: string): unknown {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args;
  const input = args as Record<string, unknown>;
  const listing = tool === 'outlook_list_messages';
  if (listing && (input.folder === 'sent' || input.folder === 'drafts')) return args;
  const key = listing ? 'from' : 'query';
  const supplied = input[key];
  if (supplied != null && typeof supplied !== 'string') return args;
  const requested = typeof supplied === 'string' ? supplied.trim() : '';
  const intent = detectCommandIntent(text);
  if (intent !== 'mail-search' && (listing || intent !== 'email')) return args;
  const cue = intent === 'mail-search' ? SENDER_CUE.exec(text) : null;
  const command = cue ? text.slice(cue.index) : text.replace(/^@\S+\s+/u, '');
  const spans = extractPersonSpans(command, intent, new Set());
  if (spans.length !== 1) return args;
  const person = spans[0]!;
  if (cue && person.start !== cue[0].length) return args;
  // Without a directory choice, treat a bare weekday before a time as a date.
  // Keep explicit full filters and confirmed email addresses intact.
  const nameOnly = person.possibleWeekday ? person.query.split(' ')[0]! : person.query;
  const value = person.presetEmail || nameOnly;
  if (!value || value.length > (listing ? 100 : 128)) return args;
  // Do not take words from a subject, quoted message or follow-up task as read-state instructions.
  const tail = command.slice(person.end).split(/(?:^|[\s,])(?:ו?(?:על|בנושא|לגבי|תראה|תראי|תבדוק|תבדקי|בדוק)|subject|about|regarding|and\s+check)(?=\s|$)|[.!?;\n]/iu, 1)[0]!;
  const unread = listing && cue && (UNREAD_MODIFIER.test(hyperStripDiacritics(cue[0])) || UNREAD_MODIFIER.test(hyperStripDiacritics(tail)));
  const filters = unread && (input.unreadOnly === false || input.unreadOnly === undefined) ? { ...input, unreadOnly: true } : input;
  if (listing && EMAIL_RE.test(value)) return { ...filters, from: value };
  if (listing && EMAIL_RE.test(requested)) return filters;
  if (requested) {
    // Repair a copied prefix or trailing clause only when it came from this exact request.
    const words = (value: string) => hyperCleanPersonQuery(value).toLowerCase().replace(/\s*,\s*/gu, ' ');
    const normalized = words(requested);
    const name = nameOnly.toLowerCase();
    const stripped = person.hadGluedPrefix && normalized.startsWith(person.hadGluedPrefix)
      ? normalized.slice(person.hadGluedPrefix.length) : normalized;
    if (person.possibleWeekday && [normalized, stripped].includes(person.query.toLowerCase())) {
      return { ...filters, [key]: person.query };
    }
    const samePerson = [normalized, stripped].some(q => {
      if (q === name || (q.startsWith(name + ' ') && words(command.slice(person.start)).startsWith(q))) return true;
      // Restore whole missing name tokens from one clear Hebrew addressee only.
      // A partial word, a possible list or a weekday reading isn't enough evidence.
      return !person.possibleList && !person.possibleWeekday && name.startsWith(q + ' ') &&
        /^[א-ת][א-ת'’״׳]*(?: [א-ת][א-ת'’״׳]*)+$/u.test(name);
    });
    if (!samePerson) return args;
  }
  return { ...filters, [key]: value };
}

const LlmRefinementSchema = z.object({
  intent: z.enum(['meeting', 'email', 'general']).optional(),
  people: z.array(z.string().trim().min(2).max(80)).max(10).optional(),
});

function buildLlmRefinementPrompt(commandText: string): string {
  return [
    'Extract the communication intent and any person/co-worker names mentioned in this voice command (English or Hebrew).',
    'Strip Hebrew grammatical prefixes (ל/מ/ב/את/ו) from person names. Do NOT include bot names, dates, times, or topics.',
    'Return ONLY valid JSON: {"intent":"meeting"|"email"|"general","people":["Full Name"]}',
    `Command: ${JSON.stringify(commandText)}`,
  ].join('\n');
}

function findSpanForLlmName(commandText: string, name: string): { start: number; end: number; rawName: string } | null {
  const clean = hyperCleanPersonQuery(name);
  if (!clean) return null;
  const span = hyperFindPlainPersonSpan(commandText, clean);
  return span ? { start: span.start, end: span.end, rawName: span.text } : null;
}

export function buildBotCandidate(
  bot: HyperBotConfig,
  rooms: readonly HyperBotsRoom[],
  extra?: { confidence?: 'exact' | 'fuzzy' | 'default'; matchedText?: string },
): HyperAssistantBotCandidate {
  const direct = rooms.find((r) => r.kind === 'direct' && r.botIds.length === 1 && r.botIds[0] === bot.id);
  const fallbackRoom = rooms.find((r) => r.botIds.includes(bot.id));
  return {
    id: bot.id,
    name: bot.name,
    handle: hyperBotDisplayHandle(bot),
    roomId: direct?.id ?? fallbackRoom?.id ?? null,
    mode: bot.mode ?? 'personal',
    avatar: bot.avatar,
    tools: [...bot.tools],
    ...(extra?.confidence ? { confidence: extra.confidence } : {}),
    ...(extra?.matchedText ? { matchedText: extra.matchedText } : {}),
  };
}

export const computeMissingTools = hyperAssistantMissingTools;

export class HyperVoiceCommandParser {
  private readonly peopleResolver: HyperPeopleResolver;
  private readonly refineWithLlm?: (prompt: string, signal: AbortSignal) => Promise<string | null>;
  private readonly llmTimeoutMs: number;

  constructor(options: HyperCommandParserOptions) {
    this.peopleResolver = options.peopleResolver;
    this.refineWithLlm = options.refineWithLlm;
    this.llmTimeoutMs = options.llmTimeoutMs ?? 2500;
  }

  async parse(input: {
    text: string;
    voiceReplacements?: HyperVoiceReplacementRules;
    settings: HyperBotsSettings | null;
    activeRoomId?: string | null;
    signedIn: boolean;
    aliases?: readonly import('@shared/HyperVoiceNameAliases').HyperVoiceNameAlias[];
  }): Promise<HyperVoiceCommandPlan> {
    // Keep replacement mentions marked while bot routing trims or rewrites the command.
    const { text, voiceReplacements } = input;
    let peopleMentionMarker: string | undefined;
    if (voiceReplacements?.length || text.includes('@')) {
      const literals = [text, ...(voiceReplacements ?? []).flatMap(rule => rule.kind === 'text' ? [rule.text] : [])];
      peopleMentionMarker = '\uE000';
      while (literals.some(literal => literal.includes(peopleMentionMarker!))) peopleMentionMarker += '\uE001';
    }
    const restoreMentions = (value: string) => peopleMentionMarker ? value.replaceAll(peopleMentionMarker, '@') : value;
    const command = voiceReplacements ? hyperApplyVoiceReplacements(text, voiceReplacements, peopleMentionMarker) : text;
    const restoredCommand = restoreMentions(command);
    if (restoredCommand.length > 20000) throw new SettingsError('format', 'The voice command is too long after replacements.');
    let routingText = command.trim();
    // After an explicit address cue ("email to @Name"), even a near match to a
    // bot handle belongs to the directory. Keep it out of fuzzy bot routing.
    if (peopleMentionMarker && routingText.includes('@')) {
      const intent = detectCommandIntent(routingText);
      const positions = new Set<number>();
      // Scan one bounded name at a time, using the same list separators as the editor.
      const word = String.raw`[\p{L}\p{M}'’״׳־-]+`;
      const list = new RegExp('@?' + word + '(?:\\s+' + word + '){0,' + (HYPER_PERSON_NAME_WORD_LIMIT - 1) +
        '}?' + HYPER_PERSON_SEPARATOR + '(?=@)', 'iuy');
      for (const rule of CUE_RULES) {
        if (rule.intentOnly && rule.intentOnly !== intent) continue;
        rule.pattern.lastIndex = 0;
        for (const cue of routingText.matchAll(rule.pattern)) {
          const start = cue.index + cue[0].length;
          if (routingText[start] === '@') positions.add(start);
          list.lastIndex = start;
          while (list.test(routingText)) positions.add(list.lastIndex);
        }
      }
      const marker = peopleMentionMarker;
      routingText = routingText.replace(/@/gu, (sign, offset: number) => positions.has(offset) ? marker : sign);
    }
    const rawText = restoredCommand.trim();
    const language = detectCommandLanguage(rawText);
    const warnings: string[] = [];

    if (!input.signedIn || !input.settings) {
      warnings.push('Sign in to HyperTask to send commands to Hyper-Bot.');
    }

    const bots = input.settings?.bots ?? [];
    const rooms = input.settings?.rooms ?? [];
    const availableBots = bots.map((b) => buildBotCandidate(b, rooms));

    const conversation = extractVoiceBotConversation(routingText, bots, peopleMentionMarker);
    if (conversation) {
      const { botIds, unresolved } = conversation;
      const normalizedText = restoreMentions(conversation.normalizedText);
      if (input.signedIn && unresolved.length) {
        warnings.push('Could not find a configured bot for ' + unresolved.map(name => '"' + name + '"').join(', ') + '.');
      } else if (input.signedIn && botIds.length < 2) {
        warnings.push('Name at least two different bots to open a group chat.');
      }
      const groupBotIds = unresolved.length || botIds.length < 2 ? [] : botIds;
      const room = groupBotIds.length ? hyperBotFindGroup(rooms, groupBotIds) : undefined;
      return {
        rawText,
        cleanedCommand: rawText,
        normalizedText,
        canonicalText: normalizedText,
        language,
        intent: 'general',
        resolvedBot: null,
        groupBotIds,
        targetRoomId: room?.id ?? null,
        availableBots,
        people: [],
        missingTools: [],
        requiresConfirmation: true,
        warnings,
        signedIn: input.signedIn,
      };
    }

    // 1. Resolve target bot (explicit @mention or spoken EN/HE trigger; fallback to active room bot or first personal bot)
    const groupTask = extractVoiceBotGroupTask(routingText, bots, peopleMentionMarker);
    const groupBotIds = groupTask ? groupTask.unresolved.length || groupTask.botIds.length < 2 ? [] : groupTask.botIds : undefined;
    if (groupTask?.unresolved.length) {
      warnings.push('Could not find a configured bot for ' + groupTask.unresolved.map(name => '"' + name + '"').join(', ') + '.');
    } else if (groupBotIds?.length === 0) {
      warnings.push('Name at least two different bots for the group task.');
    }
    const matched = groupTask ? null : extractVoiceBotMention(routingText, bots, peopleMentionMarker);

    let resolvedBot: HyperAssistantBotCandidate | null = null;
    let routedCommand = groupTask?.commandText ?? routingText;

    if (matched) {
      resolvedBot = buildBotCandidate(matched.bot, rooms, {
        confidence: matched.confidence,
        matchedText: matched.matchedText,
      });
      if (matched.source === 'spoken-trigger' && matched.commandText !== undefined) {
        routedCommand = matched.commandText;
      } else if (matched.source === 'at-mention') {
        // Remove the leading @bot mention from cleanedCommand so normalizedText prepends the canonical handle once
        const before = routingText.slice(0, matched.start).trim();
        const after = routingText.slice(matched.end).replace(/^[\s,:-]+/, '').trim();
        routedCommand = [before, after].filter(Boolean).join(' ');
      }
    } else if (!groupTask && bots.length) {
      const activeRoom = input.activeRoomId ? rooms.find((r) => r.id === input.activeRoomId) : undefined;
      const activeBot = activeRoom?.kind === 'direct' ? bots.find((b) => b.id === activeRoom.botIds[0]) : undefined;
      const defaultBot = activeBot ?? bots.find((b) => (b.mode ?? 'personal') === 'personal') ?? bots[0]!;
      resolvedBot = buildBotCandidate(defaultBot, rooms, { confidence: 'default' });
    }

    const targetRoomId = groupBotIds
      ? hyperBotFindGroup(rooms, groupBotIds)?.id ?? null
      : resolvedBot?.roomId ?? input.activeRoomId ?? rooms[0]?.id ?? null;

    const peopleMentions = new Set<number>();
    let removed = 0;
    const cleanedCommand = peopleMentionMarker
      ? routedCommand.replaceAll(peopleMentionMarker, (marker, offset: number) => {
        peopleMentions.add(offset - removed);
        removed += marker.length - 1;
        return '@';
      })
      : routedCommand;

    // 2. Detect intent on the cleaned command (fallback to rawText if cleanedCommand is empty)
    let intent = detectCommandIntent(cleanedCommand || rawText);

    // 3. Deterministic person extraction
    const botHandleSet = new Set<string>();
    for (const b of bots) {
      botHandleSet.add('@' + b.id.toLowerCase());
      botHandleSet.add('@' + b.name.trim().toLowerCase());
      botHandleSet.add(hyperBotDisplayHandle(b).toLowerCase());
    }

    let spans = extractPersonSpans(cleanedCommand, intent, botHandleSet, peopleMentions);

    // 4. Optional fast LLM refinement when deterministic extraction found no people on an action command
    //    or when the phrasing is complex and non-standard. Strictly bounded & failure-isolated.
    if (
      this.refineWithLlm && intent !== 'mail-search' &&
      cleanedCommand.length >= 6 &&
      spans.length === 0 &&
      (intent === 'meeting' || intent === 'email' || cleanedCommand.split(/\s+/u).length >= 5)
    ) {
      try {
        const rawJson = await this.refineWithLlm(buildLlmRefinementPrompt(cleanedCommand), AbortSignal.timeout(this.llmTimeoutMs));
        if (rawJson) {
          const jsonText = rawJson.trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
          const parsed = LlmRefinementSchema.safeParse(JSON.parse(jsonText));
          if (parsed.success) {
            if (intent === 'general' && parsed.data.intent && parsed.data.intent !== 'general') {
              intent = parsed.data.intent;
            }
            for (const llmName of parsed.data.people ?? []) {
              if (botHandleSet.has(('@' + llmName).toLowerCase())) continue;
              const loc = findSpanForLlmName(cleanedCommand, llmName);
              const query = hyperCleanPersonQuery(llmName);
              // Never add a recipient unless the user actually spoke that name.
              if (!loc || !query || !isValidPersonCandidate(query)) continue;
              const { start, end } = loc;
              if (spans.some((s) => start < s.end && end > s.start)) continue;
              spans.push({
                rawName: loc.rawName,
                query,
                start,
                end,
                role: intent === 'email' ? 'to' : 'attendee',
              });
            }
            spans = spans.sort((a, b) => a.start - b.start);
          }
        }
      } catch {
        // LLM refinement is strictly optional; deterministic results remain authoritative.
      }
    }

    // 5. Resolve each extracted person against AD + Outlook directory via HyperPeopleResolver
    if (spans.length > HYPER_ASSISTANT_MAX_PEOPLE) {
      throw new SettingsError('format', 'A voice command can contain at most ' + HYPER_ASSISTANT_MAX_PEOPLE + ' recipients.');
    }
    const directoryDeadline = this.peopleResolver.commandDirectoryDeadline(spans.length);
    const resolve = async (span: ExtractedSpan): Promise<ResolvedSpan[]> => {
      const budget = this.peopleResolver.directoryBudget(directoryDeadline);
      const id = `person-${span.start}`;
      if (span.presetEmail) {
        const person = await this.peopleResolver.lookupEmail(span.presetEmail, budget) ?? {
          name: span.rawName, email: span.presetEmail, title: '', department: '', phone: '', office: '', company: '',
          source: 'ad' as const,
        };
        return [{ span, slot: {
          id, rawName: span.rawName, query: span.query, role: span.role,
          status: 'exact', selected: person, candidates: [person],
        } }];
      }

      // resolveMention can shorten a name. Never let it select just the first
      // person before checking the complete candidate, including any learned alias.
      // A general lookup can fall back to a given name. Never shorten an
      // addressed Hebrew recipient to a different contact on a mail action.
      const protectedName = span.possibleWeekday || (intent !== 'general' && /[א-ת]/u.test(span.query));
      const slot = span.explicitMention && !span.possibleList && !protectedName
        ? await this.peopleResolver.resolveMention(id, span.rawName, span.role, input.aliases, budget)
        : await this.peopleResolver.resolveSlot(id, span.rawName, span.role, input.aliases, budget);
      if (span.possibleWeekday) {
        // Both readings share the original lookup deadline. Never preselect a
        // different person just because only the shorter name was found.
        const shortName = span.rawName.replace(/\s+\S+$/u, '');
        const short = await this.peopleResolver.resolveSlot(id, shortName, span.role, input.aliases, budget);
        if (!slot.candidates.length) {
          return [{ span, slot: {
            ...short, selected: null, status: short.candidates.length ? 'ambiguous' : 'unresolved',
            cutShort: slot.cutShort || short.cutShort, error: slot.error || short.error,
          } }];
        }
        // A prefix hit such as שניר for שני can suggest a person, but cannot
        // consume the day. Deduplicate addresses separately from name evidence.
        const day = span.query.split(' ').at(-1)!;
        const surnameEmails = slot.candidates.filter(person => hyperMatchesNamePair(short.query, day, person))
          .map(person => person.email.toLowerCase());
        const shown = new Set(slot.candidates.map(person => person.email.toLowerCase()));
        const others = short.candidates.filter(person => !shown.has(person.email.toLowerCase()));
        return [{ span, slot: {
          ...slot, status: 'ambiguous', selected: null, candidates: [...slot.candidates, ...others],
          weekday: { suffix: span.rawName.slice(shortName.length), time: span.possibleWeekday, surnameEmails },
          cutShort: slot.cutShort || short.cutShort, error: slot.error || short.error,
        } }];
      }
      if (slot.cutShort && slot.status === 'fuzzy') {
        return [{ span, slot: { ...slot, status: 'ambiguous', selected: null } }];
      }
      if (span.possibleList && slot.status === 'unresolved' && !slot.error && !slot.cutShort) {
        const [left, right] = span.possibleList;
        const parts = (await Promise.all([resolve(left), resolve(right)])).flat();
        if (hasListCue(left, right) || parts.every(part => hasNameEvidence(part.slot))) return parts;
      }
      return [{ span, slot }];
    };
    const resolved = reconcileSpokenComma(cleanedCommand, (await Promise.all(joinAttachedNames(cleanedCommand, spans, true).map(resolve))).flat());
    // Assign stable IDs and offsets only after deciding how many people were spoken.
    const positioned = resolved.map(({ span, slot }, index) => {
      const end = span.end - span.rawName.length + slot.rawName.length;
      const sourceSpan = { start: span.start, end, text: cleanedCommand.slice(span.start, end) };
      return { span: { ...span, end }, slot: { ...slot, id: `person-${index + 1}`, sourceSpan } };
    });
    const people = positioned.map(({ slot }) => slot);

    const directoryErrors = [...new Set(people.map((p) => p.error).filter((e): e is string => Boolean(e)))];
    warnings.push(...directoryErrors);

    // 6. Construct normalizedText (human-readable @bot + @Person) and canonicalText (@[Name](mailto:email))
    let normalizedBody = cleanedCommand;
    let canonicalBody = cleanedCommand;
    for (const { span, slot } of positioned.reverse()) {
      const displayName = slot.selected?.name ?? slot.query;
      const needsLeadingSpace = Boolean(span.hadGluedPrefix) && span.start > 0 && !/\s/.test(cleanedCommand[span.start - 1]!);
      const pad = needsLeadingSpace ? ' ' : '';
      const normReplacement = `${pad}@${displayName}`;
      const canonReplacement = slot.selected
        ? `${pad}${hyperSerializeMention(slot.selected)}`
        : normReplacement;
      normalizedBody = normalizedBody.slice(0, span.start) + normReplacement + normalizedBody.slice(span.end);
      canonicalBody = canonicalBody.slice(0, span.start) + canonReplacement + canonicalBody.slice(span.end);
    }

    const handles = groupTask
      ? groupTask.botIds.map(id => availableBots.find(bot => bot.id === id)!.handle)
      : resolvedBot ? [resolvedBot.handle] : [];
    const normalizedText = [...handles, normalizedBody].join(' ').trim();
    const canonicalText = [...handles, canonicalBody].join(' ').trim();

    // 7. Missing tools & confirmation requirement (User Decision A1: confirm people/bot/tools before dispatching)
    const missingTools = computeMissingTools(resolvedBot, intent, people.length > 0, cleanedCommand);
    const requiresConfirmation =
      groupTask !== null ||
      people.length > 0 ||
      resolvedBot !== null ||
      missingTools.length > 0 ||
      intent !== 'general';

    return {
      rawText,
      cleanedCommand,
      normalizedText,
      canonicalText,
      language,
      intent,
      resolvedBot,
      ...(groupBotIds ? { groupBotIds, groupAction: 'send' as const } : {}),
      targetRoomId,
      availableBots,
      people,
      missingTools,
      requiresConfirmation,
      warnings,
      signedIn: input.signedIn,
    };
  }
}
