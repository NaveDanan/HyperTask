export type HyperSignatureLogo = { mime: 'image/png' | 'image/jpeg'; data: string; width?: number };
export type HyperSignatureImage = { offset: number; logo: HyperSignatureLogo; original?: number };
/** A range may reuse an imported style. No HTML, URLs or CSS cross the editor boundary. */
export type HyperSignatureStyle = { from: number; to: number; original: number };
/** Only inert, bounded formatting can travel from a classic Outlook file to a preview or message. */
export type HyperSignaturePart = {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  color?: string;
  href?: string;
  logo?: HyperSignatureLogo;
};
export type HyperSignature = { id: string; name: string; parts: HyperSignaturePart[] };
export type HyperSignatureSettings = {
  account: string;
  revision: string;
  enabled: boolean;
  defaultId: string | null;
  items: HyperSignature[];
};
export type HyperSignatureChange = { revision: string } & (
  | { action: 'enable'; enabled: boolean }
  | { action: 'select' | 'delete'; id: string }
  | { action: 'save'; id?: string; name: string; text: string; plain?: boolean; images?: HyperSignatureImage[]; styles?: HyperSignatureStyle[] }
);
export const HYPER_SIGNATURE_LENGTH = 5000;
export const HYPER_SIGNATURE_CAPACITY = 50;
export const HYPER_SIGNATURE_IMAGES = 4;
export const HYPER_SIGNATURE_PICTURE_BYTES = 256 * 1024;
export const hyperSignatureText = (parts: HyperSignaturePart[]) => parts.map(p => p.text).join('');

export function hyperSignatureImages(parts: HyperSignaturePart[]): HyperSignatureImage[] {
  const images: HyperSignatureImage[] = [];
  let offset = 0;
  parts.forEach(({ text, logo }, original) => {
    if (logo) images.push({ offset, original, logo });
    offset += text.length;
  });
  return images;
}

function editRange(current: string, text: string) {
  let start = 0, suffix = 0;
  while (start < Math.min(current.length, text.length) && current[start] === text[start]) start++;
  while (suffix < Math.min(current.length, text.length) - start && current[current.length - suffix - 1] === text[text.length - suffix - 1]) suffix++;
  return { start, suffix, end: current.length - suffix };
}

/** Offsets refer to positions in the plain text, with no image placeholders in the user's copy. */
export function hyperShiftSignatureImages(images: HyperSignatureImage[], current: string, text: string) {
  const { start, end, suffix } = editRange(current, text);
  return images.map(image => {
    if (image.offset <= start) return image;
    const offset = image.offset < end ? text.length - suffix : image.offset + text.length - current.length;
    return { ...image, offset };
  });
}

export const hyperSignatureStyled = (part: HyperSignaturePart) => !!(part.bold || part.italic || part.underline || part.color || part.href);

// Older callers send the finished text only. Match intact runs independently so separate edits on either
// side of a contact block do not flatten its name and links into a single replacement.
function matchedStyles(original: HyperSignaturePart[], text: string): HyperSignatureStyle[] {
  const styles: HyperSignatureStyle[] = [];
  let cursor = 0;
  original.forEach((part, index) => {
    if (!part.text.trim() || !hyperSignatureStyled(part)) return;
    const from = text.indexOf(part.text, cursor);
    if (from < 0) return;
    cursor = from + part.text.length;
    styles.push({ from, to: cursor, original: index });
  });
  return styles;
}

function editText(original: HyperSignaturePart[], text: string, styles: HyperSignatureStyle[]): HyperSignaturePart[] {
  let cursor = 0;
  const result: HyperSignaturePart[] = [];
  for (const { from, to, original: index } of styles) {
    const source = original[index];
    if (!source || source.logo || !hyperSignatureStyled(source) || from < cursor || to > text.length || to <= from) continue;
    if (cursor < from) result.push({ text: text.slice(cursor, from) });
    const value = text.slice(from, to);
    // A changed caption must never keep an invisible mailto or web target.
    result.push({ ...source, text: value, href: source.text === value ? source.href : undefined });
    cursor = to;
  }
  if (cursor < text.length) result.push({ text: text.slice(cursor) });
  return result;
}

/** Main and the live preview use the same text and image layout. Links only come from the original signature. */
export function hyperEditSignature(original: HyperSignaturePart[], text: string, plain = false, images?: HyperSignatureImage[], styles?: HyperSignatureStyle[]): HyperSignaturePart[] {
  const parts = plain || !original.length ? [{ text }] :
    !styles && hyperSignatureText(original) === text ? original.filter(part => !part.logo) :
      editText(original, text, styles ?? matchedStyles(original, text));
  const placements = images ?? hyperShiftSignatureImages(hyperSignatureImages(original), hyperSignatureText(original), text);
  if (!placements.length) return parts;
  if (!parts.length) parts.push({ text: '' });
  const result: HyperSignaturePart[] = [];
  const ordered = [...placements].sort((a, b) => a.offset - b.offset);
  let position = 0;
  for (const part of parts) {
    let start = 0;
    while (ordered.length && ordered[0]!.offset <= position + part.text.length) {
      const { offset, logo, original: index } = ordered.shift()!;
      const end = offset - position;
      if (start < end) result.push({ ...part, text: part.text.slice(start, end) });
      const source = index !== undefined && !plain ? original[index] : undefined;
      result.push({ ...(source?.logo?.data === logo.data ? source : {}), text: '', logo });
      start = end;
    }
    if (start < part.text.length) result.push({ ...part, text: part.text.slice(start) });
    position += part.text.length;
  }
  return result;
}
