/**
 * The sample body of a template letter: the paragraphs between its greeting ("Dear …,", "שלום …,") and its closing
 * ("Sincerely,", "בברכה,"), on every copy the template repeats, that are the template's own sample text (how to type
 * the letter, change fonts or colours) rather than standing text of a finished letter. When the owner asks for a
 * message, these paragraphs carry it, and a paragraph that still says what the sample said is caught. Standing text is
 * never taken: a request that adds or changes one thing in a finished letter goes to the planner as before.
 */

import { hyperOfficeWithoutFileNames } from './HyperOfficeOwnerValues';

type Block = { id: string; text: string; body: boolean };

// "לכבוד" heads the recipient's address block, not the letter body.
const GREETING = /^\s*(?:Dear|Hi|Hello|Greetings)\b|^\s*(?:שלום|היי|יקר\S*)(?=[\s,:]|$)/iu;
const CLOSING = /^\s*(?:Sincerely|Yours|Kind regards|Best regards|Warm regards|Regards|Best wishes|All the best|Respectfully|Cordially|With thanks|Many thanks|Thanks|Thank you|Warmly)\b|^\s*(?:בברכה|בכבוד|בתודה|בהוקרה|בהערכה|תודה|שלך|שלכם)(?=[\s,!.]|$)/iu;
const short = (text: string, most: number) => text.trim().split(/\s+/).length <= most;

/** Words of a template's how-to text: where to type, what to click, which tab or menu. */
const HOW_TO = /lorem\s+ipsum|this\s+is\s+where|goes\s+here|placeholder|start\s+typing|\btyp(?:e|ing)\b|select\s+(?:the\s+|this\s+|any\s+)?text|\bclick\b|\btap\b|\btab\b|\bribbon\b|\bmenu\b|this\s+(?:template|document)|כאן\s+כותבים|הקלי?ד|לחצ|הקיש|כרטיסי|תפריט|התבנית|המסמך|מציין\s+מיקום/giu;
/** Words about the look of a document, which a how-to sample pairs with the how-to words. */
const LOOK = /\bfonts?\b|\bcolou?rs?\b|\btheme\b|\bstyles?\b|\bformat(?:ting)?\b|\btemplate\b|\binsert\b|your\s+(?:letter|message|text)|גופן|גופנים|צבע|עיצוב|ערכת|סגנון|תבנית/giu;
const distinct = (text: string, pattern: RegExp) => new Set((text.match(pattern) ?? []).map(word => word.toLowerCase().replace(/\s+/g, ' ')));

/**
 * Whether a body paragraph is the template's instruction text: how-to text with at least two such words ("select the
 * text and start typing", "open the Design tab and pick a colour theme"), or lorem ipsum. Standing text of a finished
 * letter ("Thank you for choosing our garden service", a price, a list item, a subject line) never is.
 */
export function hyperOfficeSampleText(text: string): boolean {
  if (/lorem\s+ipsum/iu.test(text)) return true;
  const howTo = distinct(text, HOW_TO);
  return howTo.size > 0 && howTo.size + distinct(text, LOOK).size >= 2;
}

/** The ids of the sample paragraphs between a greeting and the closing after it, all copies together, in order. */
export function hyperOfficeLetterBody(blocks: readonly Block[]): string[] {
  const ids: string[] = [];
  let open: string[] | undefined;
  for (const block of blocks) {
    if (!block.body || !/\p{L}/u.test(block.text)) continue;
    if (short(block.text, 8) && GREETING.test(block.text)) { open = []; continue; }
    if (!open) continue;
    if (short(block.text, 4) && CLOSING.test(block.text)) { ids.push(...open); open = undefined; continue; }
    // A blank line inside the body ("PHONE NUMBER") is filled, not written; standing text is left to the planner.
    if (hyperOfficeSampleText(block.text)) open.push(block.id);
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
