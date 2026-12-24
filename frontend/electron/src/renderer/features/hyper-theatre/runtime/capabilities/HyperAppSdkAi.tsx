import * as React from 'react';
import { hyperToast } from '../HyperTheatreOverlayStore';
import { hyperHebrew, hyperRecord } from '../HyperTheatreState';
import { hyperErrorCode, hyperInvoke, hyperInvokeToast, hyperQuietCode } from './HyperAppInvoke';
import { hyperFileBlob } from './HyperAppSdkFiles';

/**
 * SDK of the ai capability (docs/HYPER_CAPABILITIES.md): `useAI`, requests to the AI model the person set up in
 * HyperTask. Nothing here throws to the app: a request that is stopped, refused or fails resolves null after a message.
 * Limits match HYPER_APP_AI_LIMITS in the contract (not imported: the frame bundle carries no zod).
 */
const LIMITS = { prompt: 20_000, input: 200_000, images: 4, side: 1024, shapeDepth: 4, shapeFields: 40 };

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
  if (hyperQuietCode(code)) return;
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

/** A mistake in the app's code: reported to the checker and the model (in English); the person sees badRequest. */
function mistake(detail: string): never {
  hyperRecord('runtime-error', detail);
  console.error(`[hyper] ${detail}`);
  throw failure('badRequest');
}

// The shape rules of hyperAppAiShape in the contract, repeated here so a rehearsal fails like HyperTask would.
const TYPES = ['text', 'number', 'boolean', 'date'];
const FIELD = /^(?!__proto__$|constructor$|prototype$)[\p{L}\p{N}_ -]{1,60}$/u;
const CHOICE = /^[^|]{1,60}(?:\|[^|]{1,60}){1,19}$/;
/** Why HyperTask would refuse `shape`, or null when it takes it. */
function shapeMistake(shape: unknown): string | null {
  let fields = 0;
  const walk = (value: unknown, at: string, depth: number): string | null => {
    const where = at || 'the top';
    if (typeof value === 'string') {
      return TYPES.includes(value) || CHOICE.test(value) ? null : `type "${value}" at ${where} is not 'text', 'number', 'boolean', 'date' or a choice of 2 to 20 words such as 'low|medium|high'`;
    }
    if (depth >= LIMITS.shapeDepth) return `${where} is nested deeper than ${LIMITS.shapeDepth} levels`;
    if (Array.isArray(value)) return value.length === 1 ? walk(value[0], `${at}[0]`, depth + 1) : `the list at ${where} must hold exactly one shape, such as [{name: 'text'}]`;
    if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return `${where} is not a type, a [shape] list or a {field: shape} object`;
    const entries = Object.entries(value);
    if (!entries.length) return `the object at ${where} has no fields`;
    for (const [field, inner] of entries) {
      if (++fields > LIMITS.shapeFields) return `it has more than ${LIMITS.shapeFields} fields`;
      if (!FIELD.test(field)) return `field name "${field}" at ${where} is not 1 to 60 letters, digits, spaces, _ or -`;
      const found = walk(inner, at ? `${at}.${field}` : field, depth + 1);
      if (found) return found;
    }
    return null;
  };
  return walk(shape, '', 0);
}

/** Values JSON would turn into {} or a list of byte numbers: files, pictures and raw bytes. */
function binary(value: unknown) {
  const is = (type: string) => typeof (globalThis as Record<string, unknown>)[type] === 'function' && value instanceof ((globalThis as Record<string, unknown>)[type] as new () => object);
  return ArrayBuffer.isView(value) || ['Blob', 'ArrayBuffer', 'HTMLCanvasElement', 'OffscreenCanvas', 'ImageBitmap', 'ImageData'].some(is);
}

export interface HyperAiOptions { input?: unknown; images?: unknown[] }
const available = () => typeof (window as unknown as { hyper?: { ai?: { run?: unknown } } }).hyper?.ai?.run === 'function';

/** The request as `ai.run` takes it, checked here so the person gets a clear message instead of a refusal. */
async function prepare(prompt: unknown, shape: unknown, options: HyperAiOptions | undefined) {
  const text = String(prompt ?? '').trim();
  if (!text) throw failure('badRequest');
  if (text.length > LIMITS.prompt) throw failure('tooLarge');
  const args: Record<string, unknown> = { prompt: text };
  if (options?.input !== undefined) {
    // As JSON, the way the model reads it: dates become text, functions are left out.
    let json: string | undefined, file = '';
    try {
      json = JSON.stringify(options.input, (_key, value) => {
        if (binary(value)) { file = (value as object).constructor?.name || 'file'; throw failure('badRequest'); }
        return value;
      });
    } catch {
      if (file) mistake(`AI input: a ${file} value would reach the model as {}. Pass a document's text in input and pictures in images`);
      throw failure('badRequest');
    }
    if (json !== undefined) {
      if (json.length > LIMITS.input) throw failure('tooLarge');
      args.input = JSON.parse(json);
    }
  }
  if (shape !== undefined) {
    const found = shapeMistake(shape);
    if (found) mistake(`AI extract shape: ${found}`);
    args.shape = shape;
  }
  const sources = Array.isArray(options?.images) ? options.images : [];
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
