/**
 * The body of a template letter: the paragraphs between its greeting ("Dear …,", "שלום …,") and its closing
 * ("Sincerely,", "בברכה,"), on every copy the template repeats. When the owner asks for a message, these paragraphs
 * carry it, and a paragraph that still says what the template's sample said is caught.
 */
import { hyperOfficeBlankSpans } from './HyperOfficeBlanks';
import { hyperOfficeWithoutFileNames } from './HyperOfficeOwnerValues';

type Block = { id: string; text: string; body: boolean };

const GREETING = /^\s*(?:Dear|Hi|Hello|Greetings)\b|^\s*(?:שלום|לכבוד|היי|יקר\S*)(?=[\s,:]|$)/iu;
const CLOSING = /^\s*(?:Sincerely|Yours|Kind regards|Best regards|Warm regards|Regards|Best wishes|Respectfully|Cordially|With thanks)\b|^\s*(?:בברכה|בכבוד|בתודה|בהוקרה|בהערכה|שלך|שלכם)(?=[\s,]|$)/iu;
const short = (text: string, most: number) => text.trim().split(/\s+/).length <= most;

/** The ids of every paragraph between a greeting and the closing after it, all copies together, in order. */
/** A sentence of more than six words, not a field line ("STREET ADDRESS | CITY NAME, STATE NAME ZIP CODE"). */
export const hyperOfficeNarrative = (text: string) => !short(text, 6) && /[.!?:]\s*$/u.test(text.trim());

export function hyperOfficeLetterBody(blocks: readonly Block[]): string[] {
  const ids: string[] = [];
  let open: string[] | undefined;
  for (const block of blocks) {
    if (!block.body || !/\p{L}/u.test(block.text)) continue;
    if (short(block.text, 8) && GREETING.test(block.text)) { open = []; continue; }
    if (!open) continue;
    if (short(block.text, 5) && CLOSING.test(block.text)) { ids.push(...open); open = undefined; continue; }
    // A blank line inside the body ("PHONE NUMBER") is filled, not written; a sentence with a field in it ("Tell us about
    // your visit to [Company Name] here.") is sample text like any other.
    if (!hyperOfficeBlankSpans(block.text).length || hyperOfficeNarrative(block.text)) open.push(block.id);
  }
  return ids;
}

/**
 * Whether the owner asks the letter to say something ("thank him for visiting", "invite her back", "להודות לו"), as
 * opposed to reusing its standing text ("about the same partnership", "keep the text").
 */
export function hyperOfficeAsksForMessage(request: string): boolean {
  // A file name ("Invitation.docx") says nothing about the message.
  request = hyperOfficeWithoutFileNames(request);
  // "Keep the body font" or "keep the same text formatting" is about the look, not the wording; "the same letter
  // template" or "the same invitation template" reuses the design.
  const look = String.raw`(?!\s+(?:font|fonts|formatting|format|style|styles|size|colou?rs?|margins?|layout|alignment|direction|spacing|template|design))`;
  if (new RegExp(String.raw`\bsame\s+(?:text|body|wording|message|content|invitation|letter)\b${look}|\b(?:keep|leave)\s+(?:the\s+)?(?:body|text|wording|message|content)\b${look}|\b(?:do\s+not|don't|dont|never)\s+(?:change|rewrite|reword|touch|edit)\s+(?:the\s+)?(?:body|text|wording|message|content)\b${look}|`
    + String.raw`אותו\s+(?:טקסט|תוכן|נוסח)|(?:השאר|תשאיר|להשאיר)\s+את\s+(?:הטקסט|התוכן|הנוסח)`, 'iu').test(request.replace(/[’‘]/g, "'"))) return false;
  // Verbs only: "information", "invitation" or "reminder" alone do not ask for a message; "a thank-you letter" does.
  return /\bthank(?:ed|ing)?\s+(?!you\b|u\b)\p{L}|\bthank(?:s|[\s-]+you)\s+(?:letter|note|card|message|e-?mail)\b|\b(?:write|send|draft|make|create)\s+(?:an?\s+|the\s+)?(?:\p{L}+\s+)?(?:invitation|thank[\s-]+you)\b|\binvit(?:e|es|ed|ing)\b|\binform(?:s|ed|ing)?\b(?!\s+(?:me|us)\b)|\blet\s+(?:him|her|them)\s+know\b|\bsay(?:ing)?\s+(?:thanks|thank[\s-]+you|that|how)\b|\bapologi[sz](?:e|es|ed|ing)\b|\bcongratulat(?:e|es|ed|ing)\b|\bremind(?:s|ed|ing)?\b(?!\s+(?:me|us)\b)|\bannounc(?:e|es|ed|ing)\b|\bwelcome\s+(?:him|her|them)\b|\btell\s+(?:him|her|them)\b|\bwrite\s+(?:about|that|to\s+say)\b|מכתב\s+(?:תודה|הזמנה|ברכה|התנצלות)|להודות|להזמין|הזמינו|תזמין|לספר\s+ל|להודיע|לברך|להזכיר|להתנצל|לכתוב\s+ש/iu.test(request);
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
