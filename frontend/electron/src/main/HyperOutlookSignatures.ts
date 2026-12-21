import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { HYPER_SIGNATURE_CAPACITY, HYPER_SIGNATURE_IMAGES, HYPER_SIGNATURE_LENGTH, HYPER_SIGNATURE_PICTURE_BYTES, hyperEditSignature, hyperSignatureText, type HyperSignature, type HyperSignatureSettings } from '@shared/HyperOutlookSignatures';
import { hyperBotDiskRead, hyperBotDiskWrite } from './HyperBotDisk';
import { hyperBotIdentifyDocument } from './HyperBotDocuments';
import type { HyperOutlookBridge } from './HyperOutlookBridge';
import { hyperImportSignatures, hyperSignatureLink } from './HyperOutlookSignatureImport';
import { SettingsError } from './settings-error';

const visible = (s: string) => !/(?![\t\n\u200c\u200d])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u034f\u{e0100}-\u{e01ef}]/u.test(s);
const name = z.string().trim().min(1).max(100).refine(s => visible(s) && !/[\t\n]/.test(s));
const text = z.string().max(HYPER_SIGNATURE_LENGTH).refine(visible);
const logo = z.strictObject({
  mime: z.enum(['image/png', 'image/jpeg']), data: z.base64().max(350000), width: z.int().min(1).max(600).optional(),
}).refine(value => {
  try {
    const bytes = Buffer.from(value.data, 'base64');
    return bytes.length <= HYPER_SIGNATURE_PICTURE_BYTES && hyperBotIdentifyDocument(value.mime === 'image/png' ? 'logo.png' : 'logo.jpg', bytes) === value.mime;
  } catch { return false; }
});
const image = z.strictObject({ offset: z.int().min(0).max(HYPER_SIGNATURE_LENGTH), original: z.int().min(0).max(511).optional(), logo });
const style = z.strictObject({ from: z.int().min(0), to: z.int().min(1), original: z.int().min(0).max(511) });
const part = z.strictObject({
  text, bold: z.boolean().optional(), italic: z.boolean().optional(), underline: z.boolean().optional(),
  color: z.string().regex(/^#[\da-f]{6}$/i).optional(), href: z.string().refine(value => hyperSignatureLink(value) === value).optional(),
  logo: logo.optional(),
});
const item = z.strictObject({ id: z.uuid(), name, parts: z.array(part).min(1).max(512) }).refine(s =>
  hyperSignatureText(s.parts).length <= HYPER_SIGNATURE_LENGTH && s.parts.filter(p => p.logo).length <= 4);
const settings = z.strictObject({
  account: z.email().max(320), revision: z.uuid(), enabled: z.boolean(), defaultId: z.uuid().nullable(),
  items: z.array(item).max(HYPER_SIGNATURE_CAPACITY),
}).refine(s => !s.defaultId || s.items.some(item => item.id === s.defaultId));

const revision = z.uuid();
export const HyperSignatureChangeSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('enable'), enabled: z.boolean(), revision }),
  z.strictObject({ action: z.literal('select'), id: z.uuid(), revision }),
  z.strictObject({ action: z.literal('delete'), id: z.uuid(), revision }),
  z.strictObject({ action: z.literal('save'), id: z.uuid().optional(), name, text, plain: z.boolean().optional(), revision,
    images: z.array(image).max(HYPER_SIGNATURE_IMAGES).optional(), styles: z.array(style).max(512).optional() }).refine(update => {
    const boundary = (position: number) => position <= update.text.length && !/[\uDC00-\uDFFF]/.test(update.text.charAt(position));
    return (update.images ?? []).every(({ offset }) => boundary(offset)) && (update.styles ?? []).every(({ from, to }, i, list) =>
      from >= (list[i - 1]?.to ?? 0) && to > from && boundary(from) && boundary(to));
  }),
]);
const conflict = () => new SettingsError('state', 'The mailbox or signatures changed. Reload before editing.');
const MAX_BYTES = 16 * 1024 * 1024;

export class HyperOutlookSignatures {
  private readonly imports = new Map<string, Promise<HyperSignatureSettings>>();
  constructor(
    private readonly directory: string,
    private readonly source: string,
    private readonly bridge: Pick<HyperOutlookBridge, 'request'>,
  ) {}

  private file(owner: string, address: string) {
    const partition = createHash('sha256').update(JSON.stringify([owner, address.toLowerCase()])).digest('hex');
    return path.join(this.directory, partition + '.json');
  }

  private persist(file: string, next: HyperSignatureSettings) {
    const checked = settings.parse(next);
    const content = JSON.stringify(checked);
    if (Buffer.byteLength(content) > MAX_BYTES) throw new SettingsError('format', 'Signature storage is full.');
    hyperBotDiskWrite(file, content, true);
    return checked;
  }

  private async load(file: string, account: string) {
    const stored = hyperBotDiskRead(file, MAX_BYTES);
    if (stored) {
      const state = settings.parse(JSON.parse(stored.toString('utf8')));
      if (state.account.toLowerCase() !== account.toLowerCase()) throw conflict();
      return state;
    }
    const current = await this.bridge.request('mail.signatureDefault', { account });
    const imported = await hyperImportSignatures(this.source, account, current);
    return this.persist(file, { account, revision: randomUUID(), enabled: true, ...imported });
  }

  read(owner: string, account: string) {
    const file = this.file(owner, account);
    const pending = this.imports.get(file);
    if (pending) return pending;
    const result = this.load(file, account).finally(() => this.imports.delete(file));
    this.imports.set(file, result);
    return result;
  }

  async selected(owner: string, address: string) {
    const state = await this.read(owner, address);
    return state.enabled ? state.items.find(item => item.id === state.defaultId) : undefined;
  }

  // The renderer supplies text and bounded raster images. HTML, links and paths are never accepted.
  change(owner: string, address: string, update: z.output<typeof HyperSignatureChangeSchema>) {
    const file = this.file(owner, address);
    const raw = hyperBotDiskRead(file, MAX_BYTES);
    if (!raw) throw conflict();
    const state = settings.parse(JSON.parse(raw.toString('utf8')));
    if (state.account.toLowerCase() !== address.toLowerCase() || state.revision !== update.revision) throw conflict();
    if (update.action === 'enable') state.enabled = update.enabled;
    else {
      const current = state.items.find(item => item.id === update.id);
      if (update.id && !current) throw conflict();
      if (update.action === 'select') state.defaultId = update.id;
      if (update.action === 'delete') {
        state.items = state.items.filter(item => item.id !== update.id);
        if (state.defaultId === update.id) state.defaultId = null;
      }
      if (update.action === 'save') {
        if (state.items.some(item => item.id !== update.id && item.name.toLowerCase() === update.name.toLowerCase())) {
          throw new SettingsError('format', 'This signature name is already in use.');
        }
        const parts = hyperEditSignature(current?.parts ?? [], update.text, update.plain, update.images, update.styles);
        if (!hyperSignatureText(parts).trim() && !parts.some(p => p.logo)) throw new SettingsError('format', 'Empty signature.');
        if (current) Object.assign(current, { name: update.name, parts });
        else {
          const id = randomUUID();
          state.items.push({ id, name: update.name, parts });
          state.defaultId ??= id;
        }
      }
    }
    return this.persist(file, { ...state, revision: randomUUID() });
  }
}

export function hyperSignaturePreview(signature: HyperSignature) {
  const links = [...new Set(signature.parts.flatMap(part => part.href ? [part.href] : []))];
  const logos = signature.parts.filter(part => part.logo).length;
  return [signature.name, hyperSignatureText(signature.parts), ...links, ...(logos ? ['🖼 × ' + logos] : [])].filter(Boolean).join('\n');
}

// Generate only fixed HTML with validated CSS, encoded text and local cid references.
// The same deterministically generated payload is hashed at approval and immediately before delivery.
export function hyperSignaturePayload(signature: HyperSignature) {
  const encode = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  const images: { cid: string; mime: 'image/png' | 'image/jpeg'; data: string }[] = [];
  const lines = [''];
  for (const part of signature.parts) {
    const style = [part.bold && 'font-weight:bold', part.italic && 'font-style:italic', part.underline && 'text-decoration:underline',
      part.color && 'color:' + part.color].filter(Boolean).join(';');
    const append = (html: string) => {
      if (style) html = '<span style="' + style + '">' + html + '</span>';
      if (part.href) html = '<a href="' + encode(part.href) + '">' + html + '</a>';
      lines[lines.length - 1] += html;
    };
    if (part.logo) {
      const cid = 'hyper-' + signature.id + '-' + images.length + '@signature';
      images.push({ cid, mime: part.logo.mime, data: part.logo.data });
      append('<img src="cid:' + cid + '"' + (part.logo.width ? ' width="' + part.logo.width + '"' : '') + '>');
    }
    part.text.split('\n').forEach((line, index) => {
      if (index) lines.push('');
      if (line) append(encode(line));
    });
  }
  const text = hyperSignatureText(signature.parts);
  const plainLines = text.split('\n');
  const html = lines.map((line, index) => {
    const rtl = /^[^a-zA-Z\p{Script=Hebrew}\p{Script=Arabic}]*[\p{Script=Hebrew}\p{Script=Arabic}]/u.test(plainLines[index] ?? '');
    return '<p style="margin:0" dir="' + (rtl ? 'rtl' : 'ltr') + '">' + (line || '&nbsp;') + '</p>';
  }).join('');
  return { text, html, images };
}
