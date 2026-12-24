import { hyperToast } from '../HyperTheatreOverlayStore';
import { hyperHebrew } from '../HyperTheatreState';

/**
 * Capability calls from inside the app frame (docs/HYPER_CAPABILITIES.md). The SDK files of the capabilities
 * use these; they never import a contract (that would bring zod into the frame).
 */
export interface HyperInvokeOptions { signal?: AbortSignal; onEvent?: (data: unknown) => void }
interface Bridge { invoke?(method: string, args: unknown, options?: HyperInvokeOptions): Promise<unknown>; on?(event: string, listener: (data: unknown) => void): () => void }
const bridge = () => (window as unknown as { hyper?: Bridge }).hyper;

/** Calls a capability method. Rejects with an Error whose `code` is the host's error code. */
export function hyperInvoke<T = unknown>(method: string, args: unknown = {}, options?: HyperInvokeOptions): Promise<T> {
  const invoke = bridge()?.invoke;
  if (typeof invoke !== 'function') return Promise.reject(Object.assign(new Error('unavailable'), { code: 'unavailable' }));
  return invoke.call(bridge(), method, args, options) as Promise<T>;
}

/** Listens to an event a capability sends to every open window of this app. Returns the unsubscribe. */
export function hyperOn(event: string, listener: (data: unknown) => void): () => void {
  return bridge()?.on?.(event, listener) ?? (() => {});
}

/** The host error code of a failed call ('failed' when there is none). */
export function hyperErrorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[a-zA-Z]{1,40}$/.test(code) ? code : 'failed';
}

const CORE = {
  en: {
    unavailable: 'This is not available here yet.', badRequest: 'The app sent something HyperTask could not use.',
    denied: 'Not allowed. You can change this under Access.', needsClick: 'Click a button in the app first, then try again.',
    notInPreview: 'Not available in the preview. Save the app first.', busy: 'HyperTask is busy with another request. Try again in a moment.',
    tooLarge: 'This is too large.', diskFull: 'There is not enough free space on this computer.', cancelled: 'Stopped.',
    timeout: 'This took too long and was stopped.', failed: 'Something went wrong. Try again.',
  },
  he: {
    unavailable: 'האפשרות הזו עדיין לא זמינה כאן.', badRequest: 'האפליקציה שלחה משהו ש-HyperTask לא יכול להשתמש בו.',
    denied: 'אין הרשאה. אפשר לשנות את זה בהרשאות.', needsClick: 'צריך ללחוץ על כפתור באפליקציה ואז לנסות שוב.',
    notInPreview: 'לא זמין בתצוגה המקדימה. צריך לשמור את האפליקציה קודם.', busy: 'HyperTask עסוק בבקשה אחרת. כדאי לנסות שוב בעוד רגע.',
    tooLarge: 'זה גדול מדי.', diskFull: 'אין מספיק מקום פנוי במחשב הזה.', cancelled: 'הופסק.',
    timeout: 'זה לקח יותר מדי זמן והופסק.', failed: 'משהו השתבש. כדאי לנסות שוב.',
  },
} as const;

/** A stop, or a card the person closed without answering: the person knows, so nothing is shown. */
export const hyperQuietCode = (code: string) => code === 'cancelled' || code === 'dismissed';

/** Shows the core text for a failed call; returns false (and shows nothing) for a code the core does not own. */
export function hyperInvokeToast(error: unknown): boolean {
  const code = hyperErrorCode(error), strings = CORE[hyperHebrew() ? 'he' : 'en'];
  if (hyperQuietCode(code) || !Object.hasOwn(strings, code)) return hyperQuietCode(code);
  hyperToast(strings[code as keyof typeof strings], { tone: code === 'failed' ? 'danger' : undefined });
  return true;
}
