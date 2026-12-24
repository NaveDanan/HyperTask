import JSZip from 'jszip';
import type { HyperWordReviewFinding } from './HyperWordReview';

/**
 * The design of a Word file, counted from its package without a model: what a copy made from an attached original must
 * still have. A file built anew (bot_create_file, bot_artifact_create) has none of the original's pictures, frames,
 * headers or styles, and an edit must not lose them either. Counts, not positions: the visual page check is separate.
 */
export type HyperWordDesignItem = 'pictures' | 'shapes' | 'headers' | 'footers' | 'tables' | 'frames' | 'borders' | 'styles';
export const HYPER_WORD_DESIGN_ITEMS: readonly HyperWordDesignItem[] = ['pictures', 'shapes', 'headers', 'footers', 'tables', 'frames', 'borders', 'styles'];

export interface HyperWordDesign {
  pictures: number;
  shapes: number;
  /** Header and footer parts that show something (text, a picture or a shape). */
  headers: number;
  footers: number;
  tables: number;
  /** Framed paragraphs and text boxes. */
  frames: number;
  /** Page, paragraph, table and table-cell borders. */
  borders: number;
  /** Named styles the document's text uses, by id. */
  styles: string[];
}

const count = (xml: string, pattern: RegExp) => (xml.match(pattern) ?? []).length;
const PICTURE = /<(?:a:blip|v:imagedata)\b/g;
const SHAPE = /<(?:wps:wsp|v:(?:shape|rect|roundrect|oval|line|polyline|arc|curve))\b/g;
const TABLE = /<w:tbl[\s>]/g;
const FRAME = /<(?:w:framePr|w:txbxContent)\b/g;
const BORDER = /<(?:w:pgBorders|w:pBdr|w:tblBorders|w:tcBorders)\b/g;
const SHOWS = /<w:t[\s>][^<]*[^\s<]|<(?:a:blip|v:imagedata|wps:wsp|v:shape|v:rect|w:fldSimple|w:instrText)\b/;
const STYLE_USE = /<w:(?:pStyle|rStyle|tblStyle)\s+w:val="([^"]+)"/g;

/** The design counts of a Word package; null when it is not a readable Word file. */
export async function hyperWordDesign(bytes: Buffer): Promise<HyperWordDesign | null> {
  let zip: JSZip;
  try { zip = await JSZip.loadAsync(bytes); } catch { return null; }
  const document = zip.file('word/document.xml');
  if (!document) return null;
  const read = async (name: string) => (await zip.file(name)?.async('string')) ?? '';
  const main = await read('word/document.xml');
  const parts = Object.keys(zip.files).filter(name => /^word\/(?:header|footer)\d*\.xml$/i.test(name));
  const others = await Promise.all(parts.map(async name => ({ name, xml: await read(name) })));
  const all = [main, ...others.map(part => part.xml)].join('\n');
  const defined = new Set([...(await read('word/styles.xml')).matchAll(/<w:style\b[^>]*\bw:styleId="([^"]+)"/g)].map(match => match[1]!));
  const used = new Set([...all.matchAll(STYLE_USE)].map(match => match[1]!).filter(id => defined.has(id)));
  return {
    pictures: count(all, PICTURE),
    shapes: count(all, SHAPE),
    headers: others.filter(part => /header/i.test(part.name.slice(5)) && SHOWS.test(part.xml)).length,
    footers: others.filter(part => /footer/i.test(part.name.slice(5)) && SHOWS.test(part.xml)).length,
    tables: count(all, TABLE),
    frames: count(all, FRAME),
    borders: count(all, BORDER),
    styles: [...used].sort(),
  };
}

/** What `copy` lost of `original`'s design; empty when it kept every item (it may add more). */
export function hyperWordDesignLost(original: HyperWordDesign, copy: HyperWordDesign) {
  const lost: { item: HyperWordDesignItem; original: number; copy: number; missing?: string[] }[] = [];
  for (const item of HYPER_WORD_DESIGN_ITEMS) {
    if (item === 'styles') {
      const kept = new Set(copy.styles);
      const missing = original.styles.filter(style => !kept.has(style));
      if (missing.length) lost.push({ item, original: original.styles.length, copy: original.styles.length - missing.length, missing: missing.slice(0, 8) });
    } else if (copy[item] < original[item]) lost.push({ item, original: original[item], copy: copy[item] });
  }
  return lost;
}

const ITEM_WORDS: Record<HyperWordDesignItem, string> = {
  pictures: 'pictures (such as a logo)', shapes: 'shapes and lines', headers: 'page headers', footers: 'page footers',
  tables: 'tables', frames: 'frames and text boxes', borders: 'borders', styles: 'named text styles',
};

/**
 * Review findings (fault, code design_missing) for a Word file made from `sourceName`: one per lost item. `block` is
 * empty (the item is not one line) and `value` names the item for the owner's language.
 */
export function hyperWordDesignFindings(sourceName: string, lost: ReturnType<typeof hyperWordDesignLost>): HyperWordReviewFinding[] {
  return lost.map(row => ({
    level: 'fault' as const,
    code: 'design_missing',
    block: '',
    part: '',
    text: row.missing ? row.missing.join(', ') : `${row.original} → ${row.copy}`,
    value: row.item,
    message: `${sourceName} has ${row.original} ${ITEM_WORDS[row.item]}; this file has ${row.copy}. The design was not kept: edit the attached original with bot_artifact_edit instead of building a new file, and do not tell the owner the design was kept.`,
  }));
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const line = (text: string) => text.normalize().replace(/\s+/g, ' ').trim().toLowerCase();

/** The text lines of a Word file (body, headers and footers), one per paragraph, empty ones left out; [] when unreadable. */
export async function hyperWordTextLines(bytes: Buffer): Promise<string[]> {
  let zip: JSZip;
  try { zip = await JSZip.loadAsync(bytes); } catch { return []; }
  const parts = Object.keys(zip.files).filter(name => /^word\/(?:document|header\d*|footer\d*)\.xml$/i.test(name));
  const lines: string[] = [];
  for (const name of parts) {
    const xml = (await zip.file(name)?.async('string')) ?? '';
    for (const paragraph of xml.match(/<w:p[\s>][\s\S]*?<\/w:p>/g) ?? []) {
      const text = [...paragraph.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map(match => match[1]!).join('')
        .replace(/&(amp|lt|gt|quot|apos);/g, (_, entity: string) => ENTITIES[entity]!);
      if (line(text)) lines.push(text);
    }
  }
  return lines;
}

/**
 * Whether a new document copies the text of one of `originals` (the attached file or an edited copy of it): at least
 * two of its lines, and at least half of them, are lines of that original. A summary or a reply shares few whole lines.
 */
export function hyperWordCopiesText(copy: readonly string[], originals: readonly (readonly string[])[]): boolean {
  const mine = [...new Set(copy.map(line).filter(Boolean))];
  return mine.length > 0 && originals.some(original => {
    const theirs = new Set(original.map(line));
    const shared = mine.filter(row => theirs.has(row)).length;
    return shared >= 2 && 2 * shared >= mine.length;
  });
}
