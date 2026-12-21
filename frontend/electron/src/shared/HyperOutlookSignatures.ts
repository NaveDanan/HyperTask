export type HyperSignatureLogo = { mime: 'image/png' | 'image/jpeg'; data: string; width?: number };
export type HyperSignatureImage = { offset: number; logo: HyperSignatureLogo; original?: number };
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
  | { action: 'save'; id?: string; name: string; text: string; plain?: boolean; images?: HyperSignatureImage[] }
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

/** Keep imported styles on either side of an edit. Changing link text drops its target. */
function editText(parts: HyperSignaturePart[], text: string): HyperSignaturePart[] {
  const current = hyperSignatureText(parts);
  if (current === text) return parts;
  const { start, suffix, end } = editRange(current, text);
  const before: HyperSignaturePart[] = [], after: HyperSignaturePart[] = [];
  let offset = 0, style: HyperSignaturePart | undefined;
  for (const part of parts) {
    const next = offset + part.text.length;
    if (next <= start) before.push(part);
    else if (offset >= end) after.push(part);
    else {
      const changed = { ...part, href: undefined };
      style ??= changed;
      if (offset < start) before.push({ ...changed, text: part.text.slice(0, start - offset) });
      if (next > end) after.push({ ...changed, text: part.text.slice(end - offset) });
    }
    offset = next;
  }
  if (text.length - suffix > start) before.push({ ...style, text: text.slice(start, text.length - suffix) });
  return [...before, ...after];
}

/** Main and the live preview use the same text and image layout. Links only come from the original signature. */
export function hyperEditSignature(original: HyperSignaturePart[], text: string, plain = false, images?: HyperSignatureImage[]): HyperSignaturePart[] {
  const parts = plain || !original.length ? [{ text }] : editText(original.filter(p => !p.logo), text);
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
