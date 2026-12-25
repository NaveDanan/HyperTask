/**
 * Concrete values the owner wrote for a template fill (street addresses, postal codes, phone numbers, emails), and
 * whether the filled document holds each one. A value is found by its letters and digits only, so "12 Pine Lane,
 * Austin" in the request matches "12 Pine Lane | Austin" or a line split in the document.
 */
export type HyperOfficeValueKind = 'street' | 'postal' | 'phone' | 'email';
export type HyperOfficeOwnerValue = { kind: HyperOfficeValueKind; text: string };

const STREET = /(?<![\p{L}\p{N}])\d{1,6}[A-Za-z]?(?:[ \t]+\p{Lu}[\p{L}'.-]*){1,4}?[ \t]+(?:Street|St|Road|Rd|Lane|Ln|Avenue|Ave|Boulevard|Blvd|Drive|Dr|Way|Court|Ct|Place|Pl|Row|Terrace|Close|Crescent|Square|Sq|Parkway|Pkwy|Highway|Hwy)\b/gu;
/** A US ZIP after its state ("TX 78701"), or a UK postcode ("LS1 4AP"). */
const POSTAL = /(?<=\b[A-Z]{2}[ \t]+)\d{5}(?:-\d{4})?(?![\p{L}\p{N}])|\b[A-Z]{1,2}\d[A-Z\d]?[ \t]+\d[A-Z]{2}\b/gu;
const PHONE = /(?<![\p{L}\p{N}+])\+?\d[\d ().-]{5,}\d(?![\p{L}\p{N}])/gu;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gu;
/** A date or a span of years is not a phone number. */
const NOT_PHONE = /^\d{4}-\d{1,2}-\d{1,2}$|^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$|^\d{4}\s*-\s*\d{4}$/;
/**
 * "instead of 555-0100", "replace the old phone", "not 4 Elm Street": a value the owner does not want in the file. The
 * new value after "with" or "to" ("replace the old address 9 Oak Row with 8 Cedar Lane") is wanted.
 */
const UNWANTED = /(?:\binstead\s+of|\breplac\w*|\bnot|\bold|\bprevious|\bformer|\bused\s+to\s+be|במקום|הישן|הקודם|ישן)\b(?:(?!\b(?:with|to|by|for)\b|→)[^.;!?\n]){0,30}$/iu;

const key = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const digits = (text: string) => text.replace(/\D+/g, '');
const valueKey = (value: HyperOfficeOwnerValue) => value.kind === 'phone' ? digits(value.text) : key(value.text);

/** The concrete values in the owner's request, without dates, file names or values the owner asked to replace. */
export function hyperOfficeOwnerValues(request: string): HyperOfficeOwnerValue[] {
  const found: Array<HyperOfficeOwnerValue & { at: number }> = [];
  const take = (kind: HyperOfficeValueKind, pattern: RegExp, keep: (text: string) => boolean = () => true) => {
    for (const match of request.matchAll(pattern)) {
      const text = match[0].trim(), at = match.index!;
      if (!keep(text) || UNWANTED.test(request.slice(0, at)) || /^\.[a-z0-9]{2,5}\b/i.test(request.slice(at + match[0].length))) continue;
      // A postcode or phone inside a street or email already found is part of that value.
      if (found.some(other => at >= other.at && at < other.at + other.text.length)) continue;
      found.push({ kind, text, at });
    }
  };
  take('email', EMAIL);
  take('street', STREET);
  take('postal', POSTAL);
  take('phone', PHONE, text => !NOT_PHONE.test(text) && digits(text).length >= 7 && digits(text).length <= 15);
  const seen = new Set<string>();
  return found.sort((a, b) => a.at - b.at).filter(value => {
    const id = value.kind + ':' + valueKey(value);
    return !seen.has(id) && Boolean(seen.add(id));
  }).map(({ kind, text }) => ({ kind, text }));
}

/** The values none of the texts hold, read across line breaks and with any punctuation between their parts. */
export function hyperOfficeMissingValues(values: readonly HyperOfficeOwnerValue[], texts: readonly string[]): HyperOfficeOwnerValue[] {
  const all = key(texts.join('\n')), numbers = texts.map(digits);
  return values.filter(value => value.kind === 'phone' ? !numbers.some(text => text.includes(digits(value.text))) : !all.includes(key(value.text)));
}

/** Whether a text holds a value by its letters and digits: "77 Grove Road | Boston" holds "77 Grove Road". */
export function hyperOfficeHoldsValue(text: string, value: string): boolean {
  return Boolean(key(value)) && key(text).includes(key(value));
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
