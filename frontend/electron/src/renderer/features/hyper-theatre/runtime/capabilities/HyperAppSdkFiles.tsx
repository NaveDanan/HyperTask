import { hyperReadBlob, hyperToBlob } from '../HyperTheatreFiles';
import { hyperToast } from '../HyperTheatreOverlayStore';
import { hyperHebrew } from '../HyperTheatreState';
import { hyperErrorCode, hyperInvoke, hyperInvokeToast } from './HyperAppInvoke';

/** SDK of the files capability (docs/HYPER_CAPABILITIES.md). */

/** A file the app keeps or one attached in the composer (`attached`). */
export interface HyperFile { id: string; name: string; type: string; size: number; modifiedAt?: number; attached?: boolean }
const isHyperFile = (value: unknown): value is HyperFile =>
  !!value && typeof value === 'object' && !(value instanceof Blob) && typeof (value as { id?: unknown }).id === 'string' && typeof (value as { name?: unknown }).name === 'string';

/**
 * The bytes of any file-like value as a Blob: a Blob or File, a `HyperFile` (one the app keeps, or a composer
 * attachment), a canvas, a Uint8Array, a data: or blob: URL, or text. Other capabilities use it to accept
 * the same sources as `saveFile`.
 */
export async function hyperFileBlob(source: unknown, name = ''): Promise<Blob> {
  if (isHyperFile(source)) {
    if (source.attached === false) {
      const result = await hyperInvoke<{ data?: unknown }>('library.get', { id: source.id });
      if (!(result?.data instanceof Blob)) throw Object.assign(new Error('notFound'), { code: 'notFound' });
      return result.data;
    }
    return hyperReadBlob(source.id);
  }
  return hyperToBlob(source, name);
}

const STRINGS = {
  en: {
    saved: 'Saved', unavailable: 'Saving files is not available here yet.', failed: 'Could not save the file.',
    unsupportedType: 'This kind of file cannot be saved. Use a name ending in .pdf, .xlsx, .csv, .png or another common type.',
    notHere: 'Choose another folder: this one belongs to HyperTask.', fileTooLarge: 'This file is too large to save.',
    needsClick: 'Click the save button again to choose where to save.', busy: 'A save window is already open.',
  },
  he: {
    saved: 'נשמר:', unavailable: 'שמירת קבצים עדיין לא זמינה כאן.', failed: 'לא ניתן לשמור את הקובץ.',
    unsupportedType: 'אי אפשר לשמור קובץ מהסוג הזה. אפשר להשתמש בשם שמסתיים ב-.pdf, .xlsx, .csv, .png או בסוג נפוץ אחר.',
    notHere: 'צריך לבחור תיקייה אחרת: התיקייה הזו שייכת ל-HyperTask.', fileTooLarge: 'הקובץ גדול מדי לשמירה.',
    needsClick: 'צריך ללחוץ שוב על כפתור השמירה כדי לבחור איפה לשמור.', busy: 'חלון שמירה כבר פתוח.',
  },
} as const;
const text = (key: keyof typeof STRINGS.en) => STRINGS[hyperHebrew() ? 'he' : 'en'][key];
const cleanName = (name: unknown) => String(name ?? '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '-').replace(/^[\s.]+|[\s.]+$/g, '').slice(0, 120) || 'file';

/** Opens the system Save dialog. Resolves false when the person cancels or saving is not possible (after a message). */
export async function hyperSaveFile(name: unknown, data: unknown): Promise<boolean> {
  const fileName = cleanName(name);
  try {
    const blob = await hyperFileBlob(data, fileName);
    const result = await hyperInvoke<{ saved?: unknown; name?: unknown } | null>('files.save', { name: fileName, data: blob });
    if (!result?.saved) return false;
    hyperToast(`${text('saved')} ${typeof result.name === 'string' && result.name ? result.name : fileName}`);
    return true;
  } catch (error) {
    const code = hyperErrorCode(error);
    if (code === 'cancelled') return false;
    if (code === 'tooLarge') hyperToast(text('fileTooLarge'), { tone: 'danger' });
    else if (code in STRINGS.en && code !== 'saved') hyperToast(text(code as keyof typeof STRINGS.en), { tone: code === 'failed' ? 'danger' : undefined });
    else if (!hyperInvokeToast(error)) hyperToast(text('failed'), { tone: 'danger' });
    return false;
  }
}

export const sdk: Record<string, unknown> = {
  saveFile: (name: string, data: unknown) => hyperSaveFile(name, data),
};
