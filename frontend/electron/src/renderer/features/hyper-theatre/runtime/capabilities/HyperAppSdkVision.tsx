import { hyperToast } from '../HyperTheatreOverlayStore';
import { hyperHebrew } from '../HyperTheatreState';
import { hyperErrorCode, hyperInvoke, hyperInvokeToast, hyperQuietCode } from './HyperAppInvoke';
import { hyperFileBlob } from './HyperAppSdkFiles';

/**
 * SDK of the vision capability (docs/HYPER_CAPABILITIES.md): `removeBackground`, which replaces the runtime's placeholder
 * of the same name. A stop, or a question closed without an answer, says nothing; other failures say why, then reject.
 */
const STRINGS = {
  en: {
    unavailable: 'Background removal is not available here yet.',
    unsupportedImage: 'Background removal works on PNG and JPEG images.',
    imageTooLarge: 'This image is too large. Use one of at most 4096 pixels on each side.',
    tooLarge: 'This image is too large. Use one of at most 32 MB.',
    modelUnavailable: 'The background removal model is missing. Try again to get it.',
    modelDownloadFailed: 'The background removal model could not be downloaded. Check the connection and try again.',
    modelMismatch: 'This is not the background removal model HyperTask expects. Download it, or choose the same file.',
    modelUnreadable: 'The chosen model file could not be read.',
    denied: 'Background removal needs its model first.',
    failed: 'Could not remove the background.',
  },
  he: {
    unavailable: 'הסרת רקע עדיין לא זמינה כאן.',
    unsupportedImage: 'הסרת רקע עובדת על תמונות PNG ו-JPEG.',
    imageTooLarge: 'התמונה גדולה מדי. אפשר להשתמש בתמונה של עד 4096 פיקסלים בכל צד.',
    tooLarge: 'התמונה גדולה מדי. אפשר להשתמש בתמונה של עד 32MB.',
    modelUnavailable: 'מודל הסרת הרקע חסר. אפשר לנסות שוב כדי לקבל אותו.',
    modelDownloadFailed: 'לא ניתן היה להוריד את מודל הסרת הרקע. כדאי לבדוק את החיבור ולנסות שוב.',
    modelMismatch: 'זה לא מודל הסרת הרקע ש-HyperTask מצפה לו. אפשר להוריד אותו או לבחור את אותו קובץ.',
    modelUnreadable: 'לא ניתן היה לקרוא את קובץ המודל שנבחר.',
    denied: 'הסרת רקע צריכה קודם את המודל שלה.',
    failed: 'לא ניתן להסיר את הרקע.',
  },
} as const;
type Key = keyof typeof STRINGS.en;
const failure = (code: string) => Object.assign(new Error(code), { code });

function report(error: unknown) {
  const code = hyperErrorCode(error);
  if (hyperQuietCode(code)) return;
  const strings = STRINGS[hyperHebrew() ? 'he' : 'en'];
  if (Object.hasOwn(strings, code)) hyperToast(strings[code as Key], { tone: code === 'failed' ? 'danger' : undefined });
  else if (!hyperInvokeToast(error)) hyperToast(strings.failed, { tone: 'danger' });
}

/** Background removal on this computer: a PNG of the same size with a transparent background. Rejects after a message. */
export async function hyperRemoveBackground(source: unknown): Promise<Blob> {
  try {
    // A coded refusal (for example a kept file that is gone) keeps its code; anything else was not an image.
    const data = await hyperFileBlob(source, 'image.png').catch(error => {
      throw typeof (error as { code?: unknown } | null)?.code === 'string' ? error : failure('unsupportedImage');
    });
    const result = await hyperInvoke<{ data?: unknown } | null>('vision.cutout', { data });
    if (!(result?.data instanceof Blob)) throw failure('failed');
    return result.data;
  } catch (error) {
    report(error);
    throw error instanceof Error ? error : failure(hyperErrorCode(error));
  }
}

export const sdk: Record<string, unknown> = {
  removeBackground: (source: Blob | HTMLCanvasElement | string) => hyperRemoveBackground(source),
};
