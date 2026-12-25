/**
 * The body of a template letter: the paragraphs between its greeting ("Dear …,", "שלום …,") and its closing
 * ("Sincerely,", "בברכה,"), on every copy the template repeats. When the owner asks for a message, these paragraphs
 * carry it, and a paragraph that still says what the template's sample said is caught.
 */
import { hyperOfficeBlankSpans } from './HyperOfficeBlanks';

type Block = { id: string; text: string; body: boolean };

const GREETING = /^\s*(?:Dear|Hi|Hello|Greetings)\b|^\s*(?:שלום|לכבוד|היי|יקר\S*)(?=[\s,:]|$)/iu;
const CLOSING = /^\s*(?:Sincerely|Yours|Kind regards|Best regards|Warm regards|Regards|Best wishes|Respectfully|Cordially|With thanks)\b|^\s*(?:בברכה|בכבוד|בתודה|בהוקרה|בהערכה|שלך|שלכם)(?=[\s,]|$)/iu;
const short = (text: string, most: number) => text.trim().split(/\s+/).length <= most;

/** The ids of every paragraph between a greeting and the closing after it, all copies together, in order. */
export function hyperOfficeLetterBody(blocks: readonly Block[]): string[] {
  const ids: string[] = [];
  let open: string[] | undefined;
  for (const block of blocks) {
    if (!block.body || !/\p{L}/u.test(block.text)) continue;
    if (short(block.text, 8) && GREETING.test(block.text)) { open = []; continue; }
    if (!open) continue;
    if (short(block.text, 5) && CLOSING.test(block.text)) { ids.push(...open); open = undefined; continue; }
    // A blank line inside the body ("PHONE NUMBER") is filled, not written.
    if (!hyperOfficeBlankSpans(block.text).length) open.push(block.id);
  }
  return ids;
}

/**
 * Whether the owner asks the letter to say something ("thank him for visiting", "invite her back", "להודות לו"), as
 * opposed to reusing its standing text ("about the same partnership", "keep the text").
 */
export function hyperOfficeAsksForMessage(request: string): boolean {
  if (/\bsame\s+(?:text|body|wording|message|content|letter)\b|\bkeep\s+(?:the\s+)?(?:body|text|wording|message|content)\b|אותו\s+(?:טקסט|תוכן|נוסח)|(?:השאר|תשאיר|להשאיר)\s+את\s+(?:הטקסט|התוכן|הנוסח)/iu.test(request)) return false;
  return /\bthank(?!s\b|\s+you\b)\w*|\binvit\w*|\binform\w*|\blet\s+(?:him|her|them)\s+know\b|\bapologi[sz]\w*|\bcongratulat\w*|\bremind\w*|\bannounc\w*|\bwelcome\s+(?:him|her|them)\b|\btell\s+(?:him|her|them)\b|\bwrite\s+(?:about|that|to\s+say)\b|להודות|להזמין|הזמינו|תזמין|לספר\s+ל|להודיע|לברך|להזכיר|להתנצל|לכתוב\s+ש/iu.test(request);
}

const words = (text: string) => new Set((text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []));

/**
 * Whether a draft still says what the template's sample paragraph said: most of its words are the sample's words
 * ("כאן כותבים את גוף המכתב…" said again in other words is still the sample).
 */
export function hyperOfficeRepeatsSample(sample: string, draft: string): boolean {
  const own = words(sample), given = [...words(draft)];
  if (!given.length) return true;
  return given.filter(word => own.has(word)).length / given.length >= 0.5;
}
