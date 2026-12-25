/**
 * The template's own instruction text in the body of a letter: paragraphs between its greeting ("Dear …,", "שלום …,")
 * and its closing ("Sincerely,", "בברכה,"), on every copy the template repeats, that hold a distinctive phrase of a Word
 * template's editing instructions ("select the text", "start typing", "כאן כותבים"). A style tip ("to change the fonts")
 * counts only in a body that also holds such a phrase. Only those are replaced with the owner's message; standing text is
 * never judged by words, so a miss leaves the letter as it was.
 */
type Block = { id: string; text: string; body: boolean };

// "לכבוד" heads the recipient's address block, not the letter body.
const GREETING = /^\s*(?:Dear|Hi|Hello|Greetings)\b|^\s*(?:שלום|היי|יקר\S*)(?=[\s,:]|$)/iu;
const CLOSING = /^\s*(?:Sincerely|Yours|Kind regards|Best regards|Warm regards|Regards|Best wishes|Respectfully|Cordially|With thanks)\b|^\s*(?:בברכה|בכבוד|בתודה|בהוקרה|בהערכה|שלך|שלכם)(?=[\s,]|$)/iu;
const short = (text: string, most: number) => text.trim().split(/\s+/).length <= most;

/** Distinctive phrases of a Word template's editing instructions, matched as whole phrases, never as single words. */
const CORE = /(?<![\p{L}\p{N}])(?:type\s+the\s+body|select\s+the\s+text|start\s+typing|this\s+is\s+where\s+the\s+body|lorem\s+ipsum|כאן\s+כותבים|בוחרים\s+את\s+הטקסט\s+ומתחילים\s+להקליד)(?![\p{L}\p{N}])/giu;
/** Style tips of a Word template: instruction text only next to a CORE phrase in the same letter body. */
const STYLE = /(?<![\p{L}\p{N}])(?:(?:to\s+change\s+the\s+fonts|לשנות\s+גופנים)(?![\p{L}\p{N}])|לכרטיסייה\s+[„"“])/giu;

/** The phrases of one list a text holds, lower case with single spaces. */
const found = (list: RegExp, text: string) => (text.match(list) ?? []).map(phrase => phrase.toLowerCase().replace(/\s+/g, ' '));
const phrases = (text: string) => [...found(CORE, text), ...found(STYLE, text)];

/** Whether a paragraph holds an editing instruction that is the template's instruction text on its own. */
export const hyperOfficeInstructionText = (text: string) => found(CORE, text).length > 0;

/** Whether a line is a letter's closing ("Sincerely,", "בברכה,"). */
export const hyperOfficeClosingLine = (text: string) => short(text, 5) && CLOSING.test(text);

/** The ids of the instruction paragraphs between a greeting and the closing after it, all copies together, in order. */
export function hyperOfficeLetterBody(blocks: readonly Block[]): string[] {
  const ids: string[] = [];
  let open: Array<{ id: string; core: boolean; style: boolean }> | undefined;
  for (const block of blocks) {
    if (!block.body || !/\p{L}/u.test(block.text)) continue;
    if (short(block.text, 8) && GREETING.test(block.text)) { open = []; continue; }
    if (!open) continue;
    if (hyperOfficeClosingLine(block.text)) {
      // A style tip counts only in a body that also holds a core editing phrase.
      const core = open.some(paragraph => paragraph.core);
      ids.push(...open.filter(paragraph => paragraph.core || (core && paragraph.style)).map(paragraph => paragraph.id));
      open = undefined; continue;
    }
    const core = hyperOfficeInstructionText(block.text), style = found(STYLE, block.text).length > 0;
    if (core || style) open.push({ id: block.id, core, style });
  }
  return ids;
}

const words = (text: string) => new Set((text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []));

/**
 * Whether the new text of an instruction paragraph still holds the instructions: one of its own distinctive phrases, or
 * most of its wording. New text is never judged by the phrase list itself.
 */
export function hyperOfficeInstructionLeft(source: string, text: string): boolean {
  const own = phrases(source), now = new Set(phrases(text));
  if (own.some(phrase => now.has(phrase))) return true;
  const before = [...words(source)], after = words(text);
  return before.length > 0 && before.filter(word => after.has(word)).length / before.length >= 0.8;
}

/**
 * Whether the owner asks the letter to say something ("thank him for visiting", "invite her back", "להודות לו"), as
 * opposed to reusing its standing text ("about the same partnership", "keep the text").
 */
export function hyperOfficeAsksForMessage(request: string): boolean {
  // A file name ("Invitation.docx") says nothing about the message.
  request = request.replace(/[^\s"'“”«»<>]+\.(?:docx?|dotx?)(?![\p{L}\p{N}])/giu, ' ');
  if (/\bsame\s+(?:text|body|wording|message|content|letter)\b|\bkeep\s+(?:the\s+)?(?:body|text|wording|message|content)\b|אותו\s+(?:טקסט|תוכן|נוסח)|(?:השאר|תשאיר|להשאיר)\s+את\s+(?:הטקסט|התוכן|הנוסח)/iu.test(request)) return false;
  // Hebrew imperatives need their object ("הודה לו", "הזמן אותו"): a bare "הזמן" is also "the time".
  return /\bthank(?:ed|ing)?\s+(?!you\b|u\b)\p{L}|\binvit(?:e|es|ed|ing)\b|להודות|להזמין|הזמינו|תזמין|(?<!\S)(?:הודה|הודי|הודו)\s+(?:לו|לה|להם|להן)(?![\p{L}])|(?<!\S)(?:הזמן|הזמיני)\s+(?:אותו|אותה|אותם|אותן)(?![\p{L}])/iu.test(request);
}
