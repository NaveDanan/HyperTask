import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { DefaultTreeAdapterTypes } from 'parse5';
import { HYPER_SIGNATURE_CAPACITY, HYPER_SIGNATURE_LENGTH, HYPER_SIGNATURE_PICTURE_BYTES, hyperSignatureText, type HyperSignature, type HyperSignaturePart } from '@shared/HyperOutlookSignatures';
import { hyperBotDiskRead } from './HyperBotDisk';
import { hyperBotIdentifyDocument } from './HyperBotDocuments';

type Logo = NonNullable<HyperSignaturePart['logo']>;
type Style = Omit<HyperSignaturePart, 'text' | 'logo'>;
export type HyperOutlookDefaultSignature = { name: string; text: string; html: string; images: { cid: string; data: string }[] };
const clean = (s: string) => s.replace(/\r\n?/g, '\n').replace(/(?![\t\n\u200c\u200d])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u034f\u{e0100}-\u{e01ef}]/gu, '');
const comparable = (s: string) => clean(s).replace(/\s/g, '').toLowerCase();
const mailboxSuffix = /\s*\(([^()]+@[^()]+)\)$/;
const cleanName = (s: string) => clean(s).replace(/[\n\t]/g, ' ').trim().slice(0, 100);

export function hyperSignatureLink(link: string) {
  try {
    const target = new URL(link);
    if (!/^(https?:|mailto:|tel:)$/.test(target.protocol) || target.username || target.password || target.href.length > 1024) return;
    if (target.protocol === 'mailto:' && !/^mailto:[\w.+-]+@[\w.-]+$/i.test(target.href)) return;
    if (target.protocol === 'tel:' && !/^tel:[\d()+.-]+$/i.test(target.href)) return;
    return target.href;
  } catch { return; }
}

function logo(data: Buffer, width: string): Logo | undefined {
  if (data.length > HYPER_SIGNATURE_PICTURE_BYTES) return;
  const mime = hyperBotIdentifyDocument(data[0] === 137 ? 'logo.png' : 'logo.jpg', data);
  if (mime !== 'image/png' && mime !== 'image/jpeg') return;
  const pixels = Number.parseInt(width, 10);
  return { mime, data: data.toString('base64'), ...(pixels > 0 && { width: Math.min(pixels, 600) }) };
}

function readLogo(src: string, width: string, local?: string, inline?: HyperOutlookDefaultSignature['images']) {
  try {
    if (src.startsWith('cid:')) {
      const entry = inline?.find(item => item.cid === src.slice(4));
      return entry && logo(Buffer.from(entry.data, 'base64'), width);
    }
    // Outlook uses a sibling "<signature>_files" folder. Never dereference URLs, arbitrary paths or links.
    if (!local) return;
    const [folder, name, ...extra] = decodeURIComponent(src).replaceAll('\\', '/').split('/');
    if (extra.length || !name || !folder || /[:<>?"*|\0]/.test(folder) || !/^[^:<>?"*|\0]+\.(png|jpe?g)$/i.test(name)) return;
    const stem = path.parse(local).name.toLowerCase();
    if (![stem + '_files', stem + '.files'].includes(folder.toLowerCase())) return;
    const bytes = hyperBotDiskRead(path.join(path.dirname(local), folder, name), HYPER_SIGNATURE_PICTURE_BYTES);
    return bytes && logo(bytes, width);
  } catch { return; }
}

function readLocal(file: string) {
  const bytes = hyperBotDiskRead(file, 512 * 1024);
  if (!bytes) return '';
  if (bytes[0] === 255 && bytes[1] === 254) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 254 && bytes[1] === 255) return new TextDecoder('utf-16be').decode(bytes);
  const declared = bytes.toString('ascii', 0, 2048).match(/charset\s*=\s*["']?([\w-]+)/i)?.[1];
  try { return new TextDecoder(declared || 'utf-8', { fatal: true }).decode(bytes); }
  catch { return new TextDecoder('windows-1252').decode(bytes); }
}

// Extract an allowlist of visible content, never keep or render Office HTML. No document, script or network access.
async function fromHtml(html: string, local?: string, inline?: HyperOutlookDefaultSignature['images']) {
  const { parse } = await import('parse5');
  const parts: HyperSignaturePart[] = [];
  let length = 0, images = 0, links = 0;
  const newline = () => {
    if (parts.length && !parts.at(-1)?.text.endsWith('\n')) parts.push({ text: '\n' });
  };
  function visit(node: DefaultTreeAdapterTypes.Node, style: Style, depth: number) {
    if (depth > 60 || parts.length > 480 || length > HYPER_SIGNATURE_LENGTH) throw Error('Signature too complex');
    if ('value' in node) {
      const text = clean(node.value).replace(/\s+/gu, ' ');
      if (!text.trim() && (!parts.length || parts.at(-1)?.text.endsWith('\n'))) return;
      length += text.length;
      parts.push({ text, ...style });
      return;
    }
    if (!('childNodes' in node)) return;
    const tag = 'tagName' in node ? node.tagName : '';
    const attr = (key: string) => ('attrs' in node && node.attrs.find(a => a.name === key)?.value) || '';
    const css = attr('style').toLowerCase();
    if (/^(head|script|style|template|iframe|object|svg|math|canvas|form|noscript|title|xml|video|audio)$/.test(tag)
      || /(?:display\s*:\s*none|visibility\s*:\s*hidden|mso-hide\s*:\s*all)/.test(css)
      || ('attrs' in node && node.attrs.some(a => a.name === 'hidden'))) return;
    if (tag === 'br') { parts.push({ text: '\n' }); return; }
    const next = { ...style };
    if (tag === 'a') {
      const href = hyperSignatureLink(attr('href'));
      if (href && ++links <= 12) next.href = href;
    }
    if (tag === 'img') {
      if (images >= 4) return;
      const image = readLogo(attr('src'), attr('width'), local, inline);
      if (image) { parts.push({ text: '', logo: image, ...next }); images++; }
      return;
    }
    const block = /^(p|li|tr|div|h[1-6])$/.test(tag);
    if (block) newline();
    if (tag === 'b' || tag === 'strong' || /font-weight:\s*(bold|[7-9]00)/.test(css)) next.bold = true;
    if (tag === 'i' || tag === 'em' || /font-style:\s*italic/.test(css)) next.italic = true;
    if (tag === 'u' || /text-decoration:\s*underline/.test(css)) next.underline = true;
    const color = css.match(/(?:^|;)\s*color:\s*(#[\da-f]{6})\b/)?.[1] || attr('color');
    if (/^#[\da-f]{6}$/i.test(color)) next.color = color;
    for (const child of node.childNodes) visit(child, next, depth + 1);
    if (block) newline();
    else if (tag === 'td') parts.push({ text: ' ' });
  }
  visit(parse(html), {}, 0);
  while (parts.length && !parts.at(-1)?.logo && !parts.at(-1)?.text.trim()) parts.pop();
  const text = hyperSignatureText(parts);
  if (text.length > HYPER_SIGNATURE_LENGTH) return [];
  // An overlong link repeated on hundreds of styled spans can outweigh the entire message.
  if (parts.reduce((sum, p) => sum + (p.href?.length ?? 0), 0) > 32 * 1024) return plain(text);
  return parts;
}

function plain(text: string) {
  text = clean(text).trim();
  return text && text.length <= HYPER_SIGNATURE_LENGTH ? [{ text }] : [];
}

export async function hyperImportSignatures(folder: string, account: string, current: HyperOutlookDefaultSignature) {
  const files = new Map<string, { name: string; html?: string; txt?: string; scoped: boolean }>();
  const entries = await fs.readdir(folder, { withFileTypes: true }).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  });
  for (const entry of entries) {
    if (!entry.isFile() || !/\.(htm|html|txt)$/i.test(entry.name)) continue;
    const base = path.parse(entry.name).name;
    const suffix = base.match(mailboxSuffix);
    if (suffix && suffix[1]!.trim().toLowerCase() !== account.toLowerCase()) continue;
    const name = cleanName(base.slice(0, suffix?.index));
    if (!name) continue;
    const key = name.toLowerCase(), previous = files.get(key);
    if (previous?.scoped && !suffix) continue;
    const record = previous && previous.scoped === !!suffix ? previous : { name, scoped: !!suffix };
    files.set(key, { ...record, [entry.name.toLowerCase().endsWith('.txt') ? 'txt' : 'html']: path.join(folder, entry.name) });
  }
  // A Word profile can still name a default from another mailbox. Never apply it here.
  const currentSuffix = current.name.match(mailboxSuffix);
  const usable = !currentSuffix || currentSuffix[1]!.trim().toLowerCase() === account.toLowerCase();
  const currentName = usable ? cleanName(current.name.slice(0, currentSuffix?.index)) : '';
  let active: HyperSignaturePart[] = [];
  if (usable && current.html) {
    try { active = await fromHtml(current.html, undefined, current.images); } catch { /* use visible text */ }
  }
  if (usable && !active.length) active = plain(current.text);
  const items: HyperSignature[] = [];
  const scoped = new Set<string>();
  const sorted = [...files.values()].sort((a, b) => Number(b.name === currentName) - Number(a.name === currentName) || a.name.localeCompare(b.name));
  for (const file of sorted) {
    if (items.length >= HYPER_SIGNATURE_CAPACITY) break;
    let parts: HyperSignaturePart[] = [];
    if (file.html) {
      try { parts = await fromHtml(readLocal(file.html), file.html); } catch { /* try the text companion */ }
    }
    if (!parts.length && file.txt) {
      try { parts = plain(readLocal(file.txt)); } catch { /* one damaged signature cannot block the rest */ }
    }
    if (!parts.length) continue;
    const item = { id: randomUUID(), name: file.name, parts };
    items.push(item);
    if (file.scoped) scoped.add(item.id);
  }
  const target = comparable(hyperSignatureText(active));
  const same = target ? items.filter(item => comparable(hyperSignatureText(item.parts)) === target) : [];
  const named = items.find(item => item.name.toLowerCase() === currentName.toLowerCase());
  let selected = named && (!target || same.includes(named)) ? named : same.length === 1 ? same[0] : undefined;
  if (active.length) {
    if (!selected) {
      const base = currentName.slice(0, 90) || 'Outlook';
      let name = base, i = 1;
      while (items.some(item => item.name.toLowerCase() === name.toLowerCase())) name = base + ' ' + ++i;
      selected = { id: randomUUID(), name, parts: active };
      if (items.length === HYPER_SIGNATURE_CAPACITY) items.pop();
      items.push(selected);
    } else if (active.some(p => p.logo) || !selected.parts.some(p => p.logo || p.href || p.bold || p.italic || p.underline || p.color)) {
      selected.parts = active;
    }
  } else if (!selected && usable && !currentName && items.length === 1 && scoped.has(items[0]!.id)) {
    selected = items[0];
  }
  // Bound the aggregate cache as well as each logo. Preserve the default first and
  // keep readable text from the remaining signatures if their images exceed the budget.
  let remaining = 12 * 1024 * 1024;
  for (const item of [...(selected ? [selected] : []), ...items.filter(i => i !== selected)]) {
    let bytes = Buffer.byteLength(JSON.stringify(item));
    if (bytes > remaining) {
      item.parts = plain(hyperSignatureText(item.parts));
      if (!item.parts.length) { items.splice(items.indexOf(item), 1); continue; }
      bytes = Buffer.byteLength(JSON.stringify(item));
    }
    remaining -= bytes;
  }
  items.sort((a, b) => a.name.localeCompare(b.name));
  return { items, defaultId: selected?.id ?? null };
}
