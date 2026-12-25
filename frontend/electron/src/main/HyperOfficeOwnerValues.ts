/**
 * Concrete values the owner wrote for a template fill (street addresses, postal codes, phone numbers, emails), and
 * whether the filled document holds each one. A value is found by its whole words and numbers, with any punctuation
 * between them, so "12 Pine Lane, Austin" in the request matches "12 Pine Lane | Austin" or a line split in the
 * document, but "8 Cedar Lane" is not in "18 Cedar Lane".
 */
export type HyperOfficeValueKind = 'street' | 'postal' | 'phone' | 'email';
export type HyperOfficeOwnerValue = { kind: HyperOfficeValueKind; text: string };

// A year is not a house number: "our 2026 Food Drive".
const STREET = /(?<![\p{L}\p{N}])(?!(?:19|20)\d\d\b)\d{1,6}[A-Za-z]?(?:[ \t]+\p{Lu}[\p{L}'.-]*){1,4}?[ \t]+(?:Street|St|Road|Rd|Lane|Ln|Avenue|Ave|Boulevard|Blvd|Drive|Dr|Way|Court|Ct|Place|Pl|Row|Terrace|Close|Crescent|Square|Sq|Parkway|Pkwy|Highway|Hwy)\b/gu;
/** A US ZIP after its state ("TX 78701"), or a UK postcode ("LS1 4AP"). */
const POSTAL = /(?<=\b[A-Z]{2}[ \t]+)\d{5}(?:-\d{4})?(?![\p{L}\p{N}])|\b[A-Z]{1,2}\d[A-Z\d]?[ \t]+\d[A-Z]{2}\b/gu;
/** A ZIP or postal code the owner labelled: "ZIP code 89501", "postal code: 89501", "מיקוד 6100001". */
const LABELLED_POSTAL = /(?<=(?:\b(?:zip|postal|post)(?:\s*code)?|מיקוד)\s*[:#]?\s*)\d{5}(?:\d{2}|-\d{4})?(?![\p{L}\p{N}])/giu;
/** A phone number: digits with "-", "(", ")" between them, or a space or dot followed by a digit, never ". " ending a sentence. */
const PHONE = /(?<![\p{L}\p{N}+(])(?:\(|\+)?\d(?:[\d()-]|[ .](?=[\d(]))+\d(?![\p{L}\p{N}])/gu;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gu;
/**
 * A file name ("letter-20261224-final.docx", or a quoted one with spaces: "Invite 20261224 final.docx") and a date
 * (2026-12-24, 2026.12.24, 24/12/2026) are blanked out before values are looked for.
 */
const EXTENSION = String.raw`\.(?:docx?|dotx?|pptx?|potx|xlsx?|pdf|txt|rtf|odt|csv|png|jpe?g)`;
const FILE_NAME = new RegExp(String.raw`["“'«][^"”'»\n]{1,160}?${EXTENSION}["”'»]|[^\s"'“”«»<>]+${EXTENSION}(?![\p{L}\p{N}])`, 'giu');
const DATE = /(?<!\d)(?:\d{4}[./-]\d{1,2}[./-]\d{1,2}|\d{1,2}[./-]\d{1,2}[./-]\d{2,4})(?!\d)/gu;
/**
 * A phone has a cue before it ("phone", "tel", "mobile", "טלפון") or a phone shape (+, a bracketed area code, 3-3-4 or
 * 3-4 groups, 0xx-xxxxxxx); an order number, ID or amount has neither.
 */
const PHONE_CUE = /(?:\b(?:phone|tel|telephone|mobile|cell|fax)\b|טלפון|טל|נייד|פקס)[^\p{L}\p{N}]{0,12}(?:\p{L}+[^\p{L}\p{N}]{1,3}){0,2}$/iu;
const PHONE_SHAPE = /^\+|^\(\d|^\d{3}[-. ]\d{3}[-. ]\d{4}$|^\d{3}-\d{4}$|^0\d{1,2}-\d{7}$/;
/** A sentence about reaching the owner ("call me on …", "if anything is unclear") is not letter content. */
const TO_THE_ASSISTANT = /\b(?:call|reach|contact|text|ring|email|e-mail|message)\s+me\b|\bsend\s+(?:it|this|the\s+\w+)\s+(?:back\s+)?to\s+me\b|\bif\s+anything\s+is\s+unclear\b|(?:תתקשר|התקשר|תתקשרי|התקשרי)\s+אליי|צור\s+איתי\s+קשר|אם\s+משהו\s+לא\s+ברור/iu;
/** A date or a span of years is not a phone number. */
const NOT_PHONE = /^\d{4}-\d{1,2}-\d{1,2}$|^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$|^\d{4}\s*-\s*\d{4}$/;
/**
 * "instead of 555-0100", "replace the old phone", "not 4 Elm Street": a value the owner does not want in the file. The
 * new value after "with" or "to" ("replace the old address 9 Oak Row with 8 Cedar Lane") is wanted.
 */
const UNWANTED = /(?<![\p{L}\p{N}])(?:instead\s+of|replac\w*|not|old|previous|former|used\s+to\s+be|leave\s+out|omit\w*|exclud\w*|without|remov\w*|delet\w*|במקום|הישן|הקודם|ישן|בלי|ללא)(?![\p{L}\p{N}])(?:(?!\b(?:with|to|by|for)\b|→)[^.;!?\n]){0,30}$/iu;
/**
 * "Change the address from 41 Birch Road, Salem, OR 97301 to 8 Cedar Lane…", "Change 775-555-0100 to 775-555-0177",
 * "Replace the address 41 Birch Road, … with 8 Cedar Lane": everything between the change word (and the thing it names)
 * and "to" or "with" is the old value. "Address the letter from ben@… to ada@…" is not a change.
 */
const REPLACED = /\b(?:change[sd]?|changing|update[sd]?|updating|move[sd]?|moving|switch(?:e[sd])?|switching|correct(?:s|ed|ing)?|fix(?:e[sd])?|swap(?:s|ped)?|replac(?:e[sd]?|ing))\b(?:\s+(?:the|my|our|his|her|their))?(?:\s+(?:old\s+)?(?:address|phone(?:\s+number)?|number|e-?mail|zip(?:\s+code)?|post(?:al\s+)?code|street))?\s+(?:from\s+)?((?:[^!?\n;.]|\.(?!\s)){1,120}?)\s+(?:to|into|with)\s/giu;

/** "Email the result to ben@…", "cc ada@…": where the file goes, not what it says. */
const DELIVERY = /(?:\b(?:e-?mail|send|mail|forward|share)\b[^.!?\n]{0,40}?\bto|\b(?:cc|bcc)\b:?)\s*$/iu;
/** A street suffix and its short form are the same: "8 Cedar Lane" is in "8 Cedar Ln.". */
const SUFFIX: Record<string, string> = { street: 'st', road: 'rd', lane: 'ln', avenue: 'ave', boulevard: 'blvd', drive: 'dr', court: 'ct', place: 'pl', square: 'sq', parkway: 'pkwy', highway: 'hwy' };
/** The words and numbers of a text, space-separated with a space at each end, so whole words match. */
const key = (text: string) => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').map(word => SUFFIX[word] ?? word).join(' ')} `;
const digits = (text: string) => text.replace(/\D+/g, '');
const valueKey = (value: HyperOfficeOwnerValue) => value.kind === 'phone' ? digits(value.text) : key(value.text);
/** A phone's digits in order, with at most a few separators (also a line break) between them and no digit around. */
const phonePattern = (phone: string) => new RegExp(`(?<!\\d)${digits(phone).split('').join('[^\\p{L}\\d]{0,3}')}(?!\\d)`, 'u');
const blankOut = (text: string, pattern: RegExp) => text.replace(pattern, match => ' '.repeat(match.length));
/** The text with file names replaced by spaces, so a name like "Invitation.docx" says nothing about the letter. */
export const hyperOfficeWithoutFileNames = (text: string) => blankOut(text, FILE_NAME);

/** The concrete values in the owner's request, without dates, file names or values the owner asked to replace. */
export function hyperOfficeOwnerValues(request: string): HyperOfficeOwnerValue[] {
  request = blankOut(blankOut(request, FILE_NAME), DATE);
  request = request.replace(/[^.!?\n]+[.!?]?/gu, sentence => TO_THE_ASSISTANT.test(sentence) ? ' '.repeat(sentence.length) : sentence);
  // The old value of a change is blanked out as a whole, however many parts it has.
  request = request.replace(REPLACED, (match, old: string) => match.replace(old, ' '.repeat(old.length)));
  const found: Array<HyperOfficeOwnerValue & { at: number }> = [];
  let rest = request;
  const take = (kind: HyperOfficeValueKind, pattern: RegExp, keep: (text: string, at: number) => boolean = () => true) => {
    for (const match of rest.matchAll(pattern)) {
      const text = match[0].trim(), at = match.index!;
      // "775-555-0100 -> 775-555-0177": the value before an arrow is the old one.
      if (!keep(text, at) || UNWANTED.test(request.slice(0, at)) || (kind === 'email' && DELIVERY.test(request.slice(0, at))) || /^\s*(?:→|->|=>)/.test(request.slice(at + match[0].length))) continue;
      found.push({ kind, text, at });
    }
    // A value found is blanked out, so a phone right after a ZIP ("NV 89501 (775) 555-0177") is read on its own.
    for (const value of found) rest = rest.slice(0, value.at) + ' '.repeat(value.text.length) + rest.slice(value.at + value.text.length);
  };
  take('email', EMAIL);
  take('street', STREET);
  take('postal', POSTAL);
  take('postal', LABELLED_POSTAL);
  take('phone', PHONE, (text, at) => !NOT_PHONE.test(text) && digits(text).length >= 7 && digits(text).length <= 15
    && (PHONE_SHAPE.test(text) || PHONE_CUE.test(request.slice(Math.max(0, at - 40), at))));
  const seen = new Set<string>();
  return found.sort((a, b) => a.at - b.at).filter(value => {
    const id = value.kind + ':' + valueKey(value);
    return !seen.has(id) && Boolean(seen.add(id));
  }).map(({ kind, text }) => ({ kind, text }));
}

/** The values none of the texts hold, read across line breaks and with any punctuation between their parts. */
export function hyperOfficeMissingValues(values: readonly HyperOfficeOwnerValue[], texts: readonly string[]): HyperOfficeOwnerValue[] {
  const joined = texts.join('\n'), all = key(joined);
  // An email is matched whole: "mia+sales@" is not "mia.sales@".
  const emails = new Set((joined.match(EMAIL) ?? []).map(email => email.toLowerCase()));
  return values.filter(value => value.kind === 'phone' ? !phonePattern(value.text).test(joined)
    : value.kind === 'email' ? !emails.has(value.text.toLowerCase())
    : !all.includes(key(value.text)) && !(value.kind === 'postal' && all.includes(key(value.text.replace(/\s+/g, '')))));
}

/** The kinds of value a template blank is for: "STREET ADDRESS" takes a street, "CITY, STATE AND ZIP CODE" a postcode. */
export function hyperOfficeBlankKinds(blank: string): HyperOfficeValueKind[] {
  const kinds: HyperOfficeValueKind[] = [];
  if (/PHONE|\bTEL|MOBILE|\bCELL|\bFAX|טלפון|נייד/i.test(blank)) kinds.push('phone');
  if (/MAIL|מייל|דוא"?ל/i.test(blank)) kinds.push('email');
  if (/STREET|ADDRESS|כתובת|רחוב/i.test(blank)) kinds.push('street');
  if (/\bZIP|POST|CITY|STATE|ADDRESS|מיקוד/i.test(blank)) kinds.push('postal');
  return kinds;
}
