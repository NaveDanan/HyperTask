import * as React from 'react';
import { hyperToast } from '../HyperTheatreOverlayStore';
import { hyperHebrew } from '../HyperTheatreState';
import { hyperErrorCode, hyperInvoke, hyperInvokeToast } from './HyperAppInvoke';
import { hyperFileBlob } from './HyperAppSdkFiles';

/**
 * SDK of the ai capability (docs/HYPER_CAPABILITIES.md): `useAI`, requests to the AI model the person set up in
 * HyperTask. Nothing here throws to the app: a request that is stopped, refused or fails resolves null after a message.
 * Limits match HYPER_APP_AI_LIMITS in the contract (not imported: the frame bundle carries no zod).
 */
const LIMITS = { prompt: 20_000, input: 200_000, images: 4, side: 1024 };

const STRINGS = {
  en: {
    unavailable: 'AI is not available in this version of HyperTask.',
    modelUnavailable: 'No AI model is set up in HyperTask. Set one up under Settings → Connections → AI endpoint, then try again.',
    budget: 'This app has made many AI requests just now. Try again in a few minutes.',
    budgetToday: 'This app has reached its AI limit for today.',
    noVision: 'The AI model in use cannot read images.',
    unsupportedImage: 'This image cannot be sent to the AI. Use a PNG, JPEG, GIF or WebP image.',
    tooManyImages: 'Send at most 4 images in one AI request.',
    tooLarge: 'This is too much for one AI request. Send less text or fewer images.',
    badReply: 'The AI answer did not fit what the app needed. Try again.',
    emptyReply: 'The AI model sent an empty answer. Try again.',
    refused: 'The AI model declined to answer this.',
    modelBusy: 'The AI model is busy. Try again in a moment.',
    modelFailed: 'The AI model did not answer. Try again in a moment.',
    timeout: 'The AI model took too long and was stopped.',
    needsClick: 'Click the button again to ask the AI.',
    denied: 'AI is not allowed for this app. You can change this under Access.',
    badRequest: 'The app sent an AI request that HyperTask could not use.',
  },
  he: {
    unavailable: 'בינה מלאכותית לא זמינה בגרסה הזו של HyperTask.',
    modelUnavailable: 'לא הוגדר מודל בינה מלאכותית ב-HyperTask. אפשר להגדיר אחד בהגדרות ← חיבורים ← נקודת קצה ל-AI, ואז לנסות שוב.',
    budget: 'האפליקציה שלחה הרבה בקשות לבינה המלאכותית בדקות האחרונות. כדאי לנסות שוב בעוד כמה דקות.',
    budgetToday: 'האפליקציה הגיעה למגבלת הבקשות היומית לבינה המלאכותית.',
    noVision: 'מודל הבינה המלאכותית שבשימוש לא יכול לקרוא תמונות.',
    unsupportedImage: 'אי אפשר לשלוח את התמונה הזו לבינה המלאכותית. אפשר להשתמש בתמונת PNG, JPEG, GIF או WebP.',
    tooManyImages: 'אפשר לשלוח עד 4 תמונות בבקשה אחת לבינה המלאכותית.',
    tooLarge: 'זה יותר מדי לבקשה אחת לבינה המלאכותית. כדאי לשלוח פחות טקסט או פחות תמונות.',
    badReply: 'התשובה של הבינה המלאכותית לא התאימה למה שהאפליקציה צריכה. כדאי לנסות שוב.',
    emptyReply: 'מודל הבינה המלאכותית שלח תשובה ריקה. כדאי לנסות שוב.',
    refused: 'מודל הבינה המלאכותית סירב לענות על זה.',
    modelBusy: 'מודל הבינה המלאכותית עסוק. כדאי לנסות שוב בעוד רגע.',
    modelFailed: 'מודל הבינה המלאכותית לא ענה. כדאי לנסות שוב בעוד רגע.',
    timeout: 'מודל הבינה המלאכותית לקח יותר מדי זמן והבקשה הופסקה.',
    needsClick: 'צריך ללחוץ שוב על הכפתור כדי לשאול את הבינה המלאכותית.',
    denied: 'לאפליקציה הזו אין הרשאה להשתמש בבינה מלאכותית. אפשר לשנות את זה בהרשאות.',
    badRequest: 'האפליקציה שלחה בקשה לבינה המלאכותית ש-HyperTask לא יכול להשתמש בה.',
  },
} as const;
type Key = keyof typeof STRINGS.en;
const failure = (code: string) => Object.assign(new Error(code), { code });

/** Shows why a request did not answer; a stop says nothing. */
function report(error: unknown) {
  const code = hyperErrorCode(error);
  if (code === 'cancelled') return;
  const strings = STRINGS[hyperHebrew() ? 'he' : 'en'];
  if (Object.hasOwn(strings, code)) hyperToast(strings[code as Key], { tone: code === 'modelFailed' || code === 'badRequest' ? 'danger' : undefined });
  else if (!hyperInvokeToast(error)) hyperToast(strings.modelFailed, { tone: 'danger' });
}

/**
 * An image for the model: decoded and drawn again at most 1024 px on its longest side, as JPEG on white. Drawing it
 * again also leaves out what the file carried besides the picture (such as where a photo was taken).
 */
export async function hyperAiImage(source: unknown): Promise<Blob> {
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(await hyperFileBlob(source, 'image.png')); } catch { throw failure('unsupportedImage'); }
  try {
    const scale = Math.min(1, LIMITS.side / Math.max(bitmap.width, bitmap.height, 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw failure('unsupportedImage');
    context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(failure('unsupportedImage')), 'image/jpeg', 0.85));
  } finally { bitmap.close(); }
}

export interface HyperAiOptions { input?: unknown; images?: unknown[]; files?: unknown[] }
const available = () => typeof (window as unknown as { hyper?: { ai?: { run?: unknown } } }).hyper?.ai?.run === 'function';

/** The request as `ai.run` takes it, checked here so the person gets a clear message instead of a refusal. */
async function prepare(prompt: unknown, shape: unknown, options: HyperAiOptions | undefined) {
  const text = String(prompt ?? '').trim();
  if (!text) throw failure('badRequest');
  if (text.length > LIMITS.prompt) throw failure('tooLarge');
  const args: Record<string, unknown> = { prompt: text };
  if (options?.input !== undefined) {
    // As JSON, the way the model reads it: dates become text, functions are left out.
    let json: string | undefined;
    try { json = JSON.stringify(options.input); } catch { throw failure('badRequest'); }
    if (json !== undefined) {
      if (json.length > LIMITS.input) throw failure('tooLarge');
      args.input = JSON.parse(json);
    }
  }
  if (shape !== undefined) args.shape = shape;
  const sources = [...(Array.isArray(options?.images) ? options.images : []), ...(Array.isArray(options?.files) ? options.files : [])];
  if (sources.length > LIMITS.images) throw failure('tooManyImages');
  if (sources.length) args.images = await Promise.all(sources.map(hyperAiImage));
  return args;
}

/**
 * `const ai = useAI()`: `ask(prompt, {input?, images?})` resolves text, `extract(prompt, shape, {input?, images?})`
 * resolves data in the shape; both resolve null when stopped, refused or failed. `busy` while any request runs,
 * `partial` the answer text arriving from the latest ask, `stop()` stops them all. Unmounting stops them too.
 */
export function useAI() {
  const [state, setState] = React.useState({ running: 0, partial: '' });
  const live = React.useRef(new Set<AbortController>());
  const mounted = React.useRef(true);
  /** The latest ask: only its text shows in `partial`. */
  const newest = React.useRef(0);
  React.useEffect(() => {
    mounted.current = true;
    const running = live.current;
    return () => { mounted.current = false; for (const controller of running) controller.abort(); running.clear(); };
  }, []);
  const update = React.useCallback((change: (value: { running: number; partial: string }) => { running: number; partial: string }) => { if (mounted.current) setState(change); }, []);

  const request = React.useCallback(async (prompt: unknown, shape: unknown, options?: HyperAiOptions): Promise<unknown> => {
    const controller = new AbortController();
    live.current.add(controller);
    const streams = shape === undefined, turn = streams ? ++newest.current : 0;
    const latest = () => streams && newest.current === turn;
    update(value => ({ running: value.running + 1, partial: streams ? '' : value.partial }));
    try {
      const args = await prepare(prompt, shape, options);
      if (controller.signal.aborted) throw failure('cancelled');
      const value = await hyperInvoke('ai.run', args, {
        signal: controller.signal,
        onEvent: data => { if (latest() && typeof data === 'string' && !controller.signal.aborted) update(current => ({ ...current, partial: data })); },
      });
      if (latest() && typeof value === 'string') update(current => ({ ...current, partial: value }));
      return value ?? null;
    } catch (error) {
      report(error);
      return null;
    } finally {
      live.current.delete(controller);
      update(value => ({ ...value, running: Math.max(0, value.running - 1) }));
    }
  }, [update]);

  const ask = React.useCallback((prompt: string, options?: HyperAiOptions) => request(prompt, undefined, options) as Promise<string | null>, [request]);
  const extract = React.useCallback(<T = any>(prompt: string, shape: unknown, options?: HyperAiOptions) =>
    (shape === undefined ? (report(failure('badRequest')), Promise.resolve(null)) : request(prompt, shape, options)) as Promise<T | null>, [request]);
  const stop = React.useCallback(() => { for (const controller of live.current) controller.abort(); }, []);
  return { available: available(), busy: state.running > 0, partial: state.partial, ask, extract, stop };
}

export const sdk: Record<string, unknown> = { useAI };
