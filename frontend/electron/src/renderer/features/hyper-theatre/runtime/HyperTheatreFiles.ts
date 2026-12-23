import { hyperText } from './HyperTheatreState';
import { hyperToast } from './HyperTheatreOverlayStore';

/**
 * File helpers over the bridge: `saveFile`, `removeBackground` and `useAttachments().blob`.
 * The host methods (`hyper.files.save`, `hyper.vision.cutout`) may be absent; then the helpers
 * show a calm toast and resolve false / reject, and the app keeps working.
 * connect-src is 'none', so data: and blob: URLs are decoded here instead of fetched.
 */
interface FilesBridge {
  files?: { read?(id: string, options?: { maxSize?: number }): Promise<unknown>; save?(args: { name: string; data: Blob }): Promise<unknown> };
  vision?: { cutout?(args: { data: Blob }): Promise<unknown> };
}
const bridge = () => (window as unknown as { hyper?: FilesBridge }).hyper;

const TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml',
  pdf: 'application/pdf', csv: 'text/csv', txt: 'text/plain', md: 'text/markdown', json: 'application/json', html: 'text/html',
};
/**
 * What this HyperTask can do right now, read from the bridge on every access. Apps show a
 * control only when its ability is true, so it appears by itself once the host serves it.
 */
export const hyperCan = Object.freeze({
  get saveFile() { return typeof bridge()?.files?.save === 'function'; },
  get removeBackground() { return typeof bridge()?.vision?.cutout === 'function'; },
});

/** MIME type from a file name's extension, or '' when unknown. */
export const hyperTypeOf = (name: string) => TYPES[/\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? ''] ?? '';

/** Blobs behind `URL.createObjectURL`, so a blob: URL string can be turned back into its Blob. */
const objectUrls = new Map<string, Blob>();
export function installObjectUrlRegistry(signal: AbortSignal) {
  const create = URL.createObjectURL, revoke = URL.revokeObjectURL;
  if (typeof create !== 'function') return;
  URL.createObjectURL = function (object: Blob | MediaSource) {
    const url = create.call(URL, object);
    if (object instanceof Blob) objectUrls.set(url, object);
    return url;
  };
  URL.revokeObjectURL = function (url: string) { objectUrls.delete(url); revoke.call(URL, url); };
  signal.addEventListener('abort', () => { URL.createObjectURL = create; URL.revokeObjectURL = revoke; objectUrls.clear(); });
}

/** Decodes a data: URL without fetch (blocked by connect-src 'none'). */
export function hyperDataUrlToBlob(url: string): Blob {
  const match = /^data:([^,]*?),(.*)$/s.exec(url);
  if (!match) throw new Error('Not a data: URL.');
  const meta = match[1], base64 = /;base64$/i.test(meta), type = meta.replace(/;base64$/i, '').split(';')[0] || 'text/plain';
  if (!base64) return new Blob([decodeURIComponent(match[2])], { type });
  const text = atob(match[2].replace(/\s/g, ''));
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return new Blob([bytes], { type });
}

function canvasBlob(canvas: HTMLCanvasElement, type: string): Promise<Blob> {
  const format = type === 'image/jpeg' || type === 'image/webp' ? type : 'image/png';
  return new Promise((resolve, reject) => {
    try { canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('The canvas could not be encoded.'))), format, 0.92); } catch (error) { reject(error); }
  });
}

/** Any supported value as a Blob. Strings are data:/blob: URLs, or text saved as is. */
export async function hyperToBlob(data: unknown, name = ''): Promise<Blob> {
  const type = hyperTypeOf(name);
  if (data instanceof Blob) return data;
  if (typeof HTMLCanvasElement !== 'undefined' && data instanceof HTMLCanvasElement) return canvasBlob(data, type);
  if (data instanceof Uint8Array || data instanceof ArrayBuffer) return new Blob([data as BlobPart], { type: type || 'application/octet-stream' });
  if (typeof data === 'string') {
    if (data.startsWith('data:')) return hyperDataUrlToBlob(data);
    if (data.startsWith('blob:')) {
      const blob = objectUrls.get(data);
      if (!blob) throw new Error('This blob: URL is unknown or was revoked.');
      return blob;
    }
    return new Blob([data], { type: type || 'text/plain' });
  }
  throw new Error('Use a Blob, a canvas, a Uint8Array or a string.');
}

const cleanName = (name: unknown) => String(name ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').trim().slice(0, 120) || 'file';

/** Opens the system Save dialog. Resolves false when the person cancels or saving is unavailable. */
export async function hyperSaveFile(name: unknown, data: unknown): Promise<boolean> {
  const fileName = cleanName(name);
  const save = bridge()?.files?.save;
  if (typeof save !== 'function') { hyperToast(hyperText('saveUnavailable')); return false; }
  try {
    const blob = await hyperToBlob(data, fileName);
    const result = await save.call(bridge()!.files, { name: fileName, data: blob }) as { saved?: unknown; name?: unknown } | null;
    if (!result?.saved) return false;
    hyperToast(`${hyperText('savedFile')} ${typeof result.name === 'string' && result.name ? result.name : fileName}`);
    return true;
  } catch {
    hyperToast(hyperText('saveFileFailed'), { tone: 'danger' });
    return false;
  }
}

/** Background removal on this device. Resolves a PNG with a transparent background, or rejects after a toast. */
export async function hyperRemoveBackground(source: unknown): Promise<Blob> {
  const cutout = bridge()?.vision?.cutout;
  if (typeof cutout !== 'function') {
    hyperToast(hyperText('cutoutUnavailable'));
    throw new Error('Background removal is not available here.');
  }
  try {
    const blob = await hyperToBlob(source, 'image.png');
    const result = await cutout.call(bridge()!.vision, { data: blob }) as { data?: unknown } | null;
    if (!(result?.data instanceof Blob)) throw new Error('No image came back.');
    return result.data;
  } catch (error) {
    hyperToast(hyperText('cutoutFailed'));
    throw error instanceof Error ? error : new Error('Background removal failed.');
  }
}

/** An attached file's full content as a Blob (decoded from the bridge's data: URL). */
export async function hyperReadBlob(id: unknown): Promise<Blob> {
  const read = bridge()?.files?.read;
  if (typeof read !== 'function') throw new Error('Files are not available here.');
  const value = await read.call(bridge()!.files, String(id)) as { dataUrl?: unknown; type?: unknown } | null;
  if (typeof value?.dataUrl !== 'string') throw new Error('This file could not be read.');
  const blob = hyperDataUrlToBlob(value.dataUrl);
  return typeof value.type === 'string' && value.type && value.type !== blob.type ? new Blob([blob], { type: value.type }) : blob;
}
