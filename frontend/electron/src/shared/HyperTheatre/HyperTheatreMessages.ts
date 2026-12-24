import { z } from 'zod';

/** HyperTheatre postMessage protocol between the studio host and the sandboxed app frame. */
export const HYPER_THEATRE_ERROR_LIMIT = 5;
/** Characters of a runtime error that Fix it shows in full and sends. */
export const HYPER_THEATRE_ERROR_CHARS = 200;
/** Characters of pointed-at text that the Point chip shows in full and sends. */
export const HYPER_THEATRE_FOCUS_CHARS = 40;
// Every default-ignorable code point (format controls, variation selectors, U+034F, U+17B4 and the like), private
// use, unassigned and lone surrogates, and the blank braille cell: text a person cannot see.
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Co}\p{Cn}\p{Cs}\u2800]/gu;
/** Text an app wrote, reduced to what a person sees: no invisible characters, at most two marks on a letter (Hebrew
 *  points stay), spaces collapsed, at most `max` characters. */
export function hyperTheatreVisibleText(text: string, max: number) {
  return text.replace(INVISIBLE, '').replace(/(\p{M}{2})\p{M}+/gu, '$1').replace(/[\p{Cc}\p{Z}]+/gu, ' ').trim().slice(0, max);
}
const channel = z.string().min(1).max(100);

/** Host to frame. */
export const HyperTheatrePickMessage = z.strictObject({ type: z.literal('hyper-theatre-pick'), channel, on: z.boolean() });
export type HyperTheatrePickMessage = z.infer<typeof HyperTheatrePickMessage>;
export const HyperTheatreHostMessage = HyperTheatrePickMessage;
export type HyperTheatreHostMessage = HyperTheatrePickMessage;

/** Frame to host. The runtime posts at most HYPER_THEATRE_ERROR_LIMIT errors per load. */
export const HyperTheatreReadyMessage = z.strictObject({ type: z.literal('hyper-theatre-ready'), channel });
export const HyperTheatrePickedMessage = z.strictObject({ type: z.literal('hyper-theatre-picked'), channel, at: z.string().max(160), tag: z.string().max(40), text: z.string().max(120) });
export const HyperTheatreErrorMessage = z.strictObject({ type: z.literal('hyper-theatre-error'), channel, message: z.string().max(500), at: z.string().max(160).optional() });
export const HyperTheatreFrameMessage = z.discriminatedUnion('type', [HyperTheatreReadyMessage, HyperTheatrePickedMessage, HyperTheatreErrorMessage]);
export type HyperTheatreReadyMessage = z.infer<typeof HyperTheatreReadyMessage>;
export type HyperTheatrePickedMessage = z.infer<typeof HyperTheatrePickedMessage>;
export type HyperTheatreErrorMessage = z.infer<typeof HyperTheatreErrorMessage>;
export type HyperTheatreFrameMessage = z.infer<typeof HyperTheatreFrameMessage>;

/**
 * Accept a frame-to-host message only from that frame's window, with the opaque sandbox
 * origin 'null' and the same channel. Anything else returns undefined; never throws.
 */
export function hyperTheatreMessage(event: Pick<MessageEvent, 'source' | 'origin' | 'data'>, frameWindow: MessageEventSource | null | undefined, channel: string): HyperTheatreFrameMessage | undefined {
  if (!frameWindow || event.source !== frameWindow || event.origin !== 'null') return;
  try {
    const parsed = HyperTheatreFrameMessage.safeParse(event.data);
    if (parsed.success && parsed.data.channel === channel) return parsed.data;
  } catch { /* malformed messages have no authority */ }
}
