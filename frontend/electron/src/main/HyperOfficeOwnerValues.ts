/**
 * Concrete values the owner wrote for a template fill (street addresses, postal codes, phone numbers, emails), and
 * whether the filled document holds each one. A value is found by its whole words and numbers, with any punctuation
 * between them, so "12 Pine Lane, Austin" in the request matches "12 Pine Lane | Austin" or a line split in the
 * document, but "8 Cedar Lane" is not in "18 Cedar Lane".
 */
export type HyperOfficeValueKind = 'street' | 'postal' | 'phone' | 'email';
export type HyperOfficeOwnerValue = { kind: HyperOfficeValueKind; text: string };

const STREET = /(?<![\p{L}\p{N}])\d{1,6}[A-Za-z]?(?:[ \t]+\p{Lu}[\p{L}'.-]*){1,4}?[ \t]+(?:Street|St|Road|Rd|Lane|Ln|Avenue|Ave|Boulevard|Blvd|Drive|Dr|Way|Court|Ct|Place|Pl|Row|Terrace|Close|Crescent|Square|Sq|Parkway|Pkwy|Highway|Hwy)\b/gu;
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
/** A date or a span of years is not a phone number. */
const NOT_PHONE = /^\d{4}-\d{1,2}-\d{1,2}$|^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$|^\d{4}\s*-\s*\d{4}$/;
/**
 * "instead of 555-0100", "replace the old phone", "not 4 Elm Street": a value the owner does not want in the file. The
 * new value after "with" or "to" ("replace the old address 9 Oak Row with 8 Cedar Lane") is wanted.
 */
const UNWANTED = /(?<![\p{L}\p{N}])(?:instead\s+of|replac\w*|not|old|previous|former|used\s+to\s+be|במקום|הישן|הקודם|ישן)(?![\p{L}\p{N}])(?:(?!\b(?:with|to|by|for)\b|→)[^.;!?\n]){0,30}$/iu;
/**
 * "Change the address from 41 Birch Road, Salem, OR 97301 to 8 Cedar Lane…", "Change 775-555-0100 to 775-555-0177",
 * "Replace the address 41 Birch Road, … with 8 Cedar Lane": everything between the change word (and the thing it names)
 * and "to" or "with" is the old value. "Address the letter from ben@… to ada@…" is not a change.
 */
const REPLACED = /\b(?:change[sd]?|changing|update[sd]?|updating|move[sd]?|moving|switch(?:e[sd])?|switching|correct(?:s|ed|ing)?|fix(?:e[sd])?|swap(?:s|ped)?|replac(?:e[sd]?|ing))\b(?:\s+(?:the|my|our|his|her|their))?(?:\s+(?:old\s+)?(?:address|phone(?:\s+number)?|number|e-?mail|zip(?:\s+code)?|post(?:al\s+)?code|street))?\s+(?:from\s+)?((?:[^!?\n;.]|\.(?!\s)){1,120}?)\s+(?:to|into|with)\s/giu;

/** The words and numbers of a text, space-separated with a space at each end, so whole words match. */
const key = (text: string) => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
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
  // The old value of a change is blanked out as a whole, however many parts it has.
  request = request.replace(REPLACED, (match, old: string) => match.replace(old, ' '.repeat(old.length)));
  const found: Array<HyperOfficeOwnerValue & { at: number }> = [];
  let rest = request;
  const take = (kind: HyperOfficeValueKind, pattern: RegExp, keep: (text: string) => boolean = () => true) => {
    for (const match of rest.matchAll(pattern)) {
      const text = match[0].trim(), at = match.index!;
      // "775-555-0100 -> 775-555-0177": the value before an arrow is the old one.
      if (!keep(text) || UNWANTED.test(request.slice(0, at)) || /^\s*(?:→|->|=>)/.test(request.slice(at + match[0].length))) continue;
      found.push({ kind, text, at });
    }
    // A value found is blanked out, so a phone right after a ZIP ("NV 89501 (775) 555-0177") is read on its own.
    for (const value of found) rest = rest.slice(0, value.at) + ' '.repeat(value.text.length) + rest.slice(value.at + value.text.length);
  };
  take('email', EMAIL);
  take('street', STREET);
  take('postal', POSTAL);
  take('postal', LABELLED_POSTAL);
  take('phone', PHONE, text => !NOT_PHONE.test(text) && digits(text).length >= 7 && digits(text).length <= 15);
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
    : value.kind === 'email' ? !emails.has(value.text.toLowerCase()) : !all.includes(key(value.text)));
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
