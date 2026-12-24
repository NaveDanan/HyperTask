import type { CSSProperties } from 'react';
import { hyperParseAppCode } from '@shared/HyperAppCode';
import type { HyperAppRequest } from '@shared/HyperApps';
import { HYPER_THEATRE_DEFAULT_WORLD, type HyperTheatreWorldId } from '@shared/HyperTheatre/HyperTheatreContract';
import { HYPER_THEATRE_ERROR_CHARS, HYPER_THEATRE_ERROR_LIMIT, HYPER_THEATRE_FOCUS_CHARS, hyperTheatreVisibleText } from '@shared/HyperTheatre/HyperTheatreMessages';
import { HYPER_THEATRE_WORLD } from '@shared/HyperTheatre/HyperTheatreWorlds';

/** Pure studio helpers for HyperTheatre (hyper-app-code version 3) apps. No React, no runtime imports. */
export type HyperTheatreFocus = NonNullable<HyperAppRequest['focus']>;

/**
 * Whether a prompt can change a version 3 app (the theatre director revises them). Switched off, the studio hides
 * Point and Fix it and explains that the prompt is closed while world and color still change.
 */
export const HYPER_THEATRE_REVISES: boolean = true;
export interface HyperTheatreStyle { world: HyperTheatreWorldId; hue?: number }

/** The art direction saved in a version 3 source. A missing world reads as 'paper'. */
export function hyperTheatreStyle(source: string): HyperTheatreStyle {
  const app = hyperParseAppCode(source);
  return { world: app.world ?? HYPER_THEATRE_DEFAULT_WORLD, ...(app.hue !== undefined && { hue: app.hue }) };
}

/**
 * Rewrite only the world and hue of a version 3 source. `hue: null` returns to the world's own accent.
 * Files, schema and every other field are kept exactly; throws when the source is not a valid version 3 app.
 */
export function hyperTheatreRestyle(source: string, change: { world?: HyperTheatreWorldId; hue?: number | null }): string {
  const app = hyperParseAppCode(source);
  if (app.version !== 3) throw new Error('Only version 3 apps have a world.');
  const next: Record<string, unknown> = { ...app };
  if (change.world) next.world = change.world;
  if (change.hue === null) delete next.hue;
  else if (change.hue !== undefined) next.hue = Math.round(((change.hue % 360) + 360) % 360);
  // Re-parse so an invalid result can never reach the saved record.
  return JSON.stringify(hyperParseAppCode(JSON.stringify(next)));
}

/** "App.tsx:31 · button "Add"" — the composer chip for a pointed element. */
/** What Point keeps of a picked element: only text the chip shows in full, since all of it goes with the request. */
export function hyperTheatreFocus(picked: HyperTheatreFocus): HyperTheatreFocus {
  return { at: hyperTheatreVisibleText(picked.at, 200), tag: hyperTheatreVisibleText(picked.tag, 40), text: hyperTheatreVisibleText(picked.text, HYPER_THEATRE_FOCUS_CHARS) };
}

export function hyperTheatreFocusLabel(focus: HyperTheatreFocus, max = HYPER_THEATRE_FOCUS_CHARS): string {
  const text = focus.text.replace(/\s+/g, ' ').trim();
  const short = text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text;
  return [focus.at, focus.tag].filter(Boolean).join(' · ') + (short ? ` "${short}"` : '');
}

/** Clamp runtime errors to the request contract: at most HYPER_THEATRE_ERROR_LIMIT, 500 characters each. */
export function hyperTheatreErrors(messages: readonly string[]): string[] {
  const unique = [...new Set(messages.map(message => hyperTheatreVisibleText(message, HYPER_THEATRE_ERROR_CHARS)).filter(Boolean))];
  return unique.slice(0, HYPER_THEATRE_ERROR_LIMIT);
}

/** One mounted runtime. While a build streams, a second (`next`) layer loads hidden and replaces `shown` when ready. */
export interface HyperTheatreLayer { id: number; source: string }
export interface HyperTheatreStack { shown: HyperTheatreLayer; next?: HyperTheatreLayer; source: string; writable: boolean }

export function hyperTheatreStackStart(source: string, writable: boolean): HyperTheatreStack {
  return { shown: { id: 0, source }, source, writable };
}

/** Next stack for a new source. Writable apps use one instance; streaming previews double-buffer. */
export function hyperTheatreStack(stack: HyperTheatreStack, source: string, writable: boolean): HyperTheatreStack {
  if (writable) return { shown: stack.shown.source === source ? stack.shown : { id: stack.shown.id, source }, source, writable };
  if (source === stack.shown.source) return { shown: stack.shown, source, writable };
  if (stack.next?.source === source) return { ...stack, source, writable };
  return { shown: stack.shown, next: { id: Math.max(stack.shown.id, stack.next?.id ?? 0) + 1, source }, source, writable };
}

/** Swap the hidden layer in. Unknown or stale ids leave the stack unchanged. */
export function hyperTheatrePromote(stack: HyperTheatreStack, id: number): HyperTheatreStack {
  return stack.next?.id === id ? { shown: stack.next, source: stack.source, writable: stack.writable } : stack;
}

/** Studio colours for a world: its accent, a light and a dark ground and a corner shape from its radius. */
export function hyperTheatreSwatch(world: HyperTheatreWorldId, hue?: number): CSSProperties {
  const art = HYPER_THEATRE_WORLD[world];
  const accent = hue ?? art.accentHue;
  const ground = Math.max(art.neutralChroma * 2.5, 0.006);
  return {
    '--ht-accent': `oklch(0.62 ${art.accentChroma} ${accent})`,
    '--ht-accent-2': `oklch(0.7 ${art.accentChroma * 0.8} ${(accent + 60) % 360})`,
    '--ht-ground': `oklch(0.95 ${ground} ${art.neutralHue})`,
    '--ht-ground-dark': `oklch(0.27 ${ground} ${art.neutralHue})`,
    '--ht-shape': `${Math.max(16, Math.round(art.radius / 24 * 50))}%`,
  } as CSSProperties;
}

/** Hue slider track: the full wheel at the world's chroma, so the track previews what each position means. */
export function hyperTheatreHueTrack(world: HyperTheatreWorldId, direction: 'ltr' | 'rtl' = 'ltr'): string {
  const chroma = Math.max(HYPER_THEATRE_WORLD[world].accentChroma, 0.12);
  const stops = Array.from({ length: 13 }, (_, index) => `oklch(0.66 ${chroma} ${index * 30})`);
  return `linear-gradient(to ${direction === 'rtl' ? 'left' : 'right'}, ${stops.join(', ')})`;
}
