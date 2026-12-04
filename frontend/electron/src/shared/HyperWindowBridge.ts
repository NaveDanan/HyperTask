import { z } from 'zod';

/*
 * HyperWindowBridge: main asks the main window something only the window knows or owns (its tabs and colour theme),
 * and the window answers. Used by Hyper-Bot core tools (src/main/HyperBotsCoreWindow.ts).
 *
 *   main ──Request {requestId, request, guard}──▶ window (DesktopHomeScreen registers the handler while signed in)
 *   main ──Request {requestId, cancel}─────────▶ window (main stopped waiting: the window must not act on it any more)
 *   main ◀──Reply  {requestId, reply}────────── window (ipcRenderer.invoke; main accepts it only from the window it asked)
 *
 * Every request carries a guard: the account and workspace main runs the call in, the window session (one per handler
 * start) whose answer the approval was based on, and when main gives up waiting. The window re-checks the guard right
 * before it changes anything and refuses ('stale') when any of it no longer holds, so a change never lands after main
 * timed out or was cancelled, or in another account, workspace or window session. Every reply names the window's
 * workspace and session; the window also re-checks what the approval saw (title and kind of a tab, a theme's
 * definition, the stored theme state).
 */
export const HyperWindowChannel = {
  Request: 'hyper-window:request',
  Reply: 'hyper-window:reply',
} as const;

const tabId = z.string().regex(/^\d{1,12}$/);
const pluginId = z.string().max(256);
const themeId = z.string().min(1).max(128).regex(/^[\w.-]+$/);
const sessionId = z.uuid();

export const HYPER_WINDOW_TAB_KINDS = ['page', 'row', 'tool', 'trash', 'blank'] as const;
const tabKind = z.enum(HYPER_WINDOW_TAB_KINDS);
const tabTitle = z.string().max(300);
const themeModes = z.array(z.enum(['light', 'dark'])).max(2);

export const HyperWindowRequestSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('tabs') }),
  /** A current-tab open goes to a new tab instead when the current tab has unsaved edits (the answer says so). */
  z.strictObject({ type: z.literal('open-tab'), viewId: z.string().min(1).max(128).regex(/^[\w-]+$/), newTab: z.boolean() }),
  z.strictObject({ type: z.literal('select-tab'), tabId, pluginId }),
  /** `title`, `kind`: the tab as the approval showed it; a different one is refused. */
  z.strictObject({ type: z.literal('close-tab'), tabId, pluginId, title: tabTitle, kind: tabKind }),
  z.strictObject({ type: z.literal('pin-tab'), tabId, pluginId, title: tabTitle, kind: tabKind, pinned: z.boolean() }),
  z.strictObject({ type: z.literal('themes') }),
  /**
   * `expect`: the theme state the approval showed (HyperWindowThemes.state); `theme`: the chosen theme's definition as
   * it showed it. A different one is refused.
   */
  z.strictObject({ type: z.literal('set-theme'), themeId, expect: z.string().max(1024),
    theme: z.strictObject({ label: z.string().max(200), modes: themeModes, builtIn: z.boolean() }) }),
]);
export type HyperWindowRequest = z.infer<typeof HyperWindowRequestSchema>;
/** Requests that change the window; each needs the session of the answer its approval was based on. */
export const HYPER_WINDOW_CHANGES: ReadonlySet<HyperWindowRequest['type']> = new Set(['open-tab', 'select-tab', 'close-tab', 'pin-tab', 'set-theme']);

/** What main expects of the window when the window acts on a request. */
export const HyperWindowGuardSchema = z.strictObject({
  /** The account key of main's bots runtime (hyperWindowAccountKey). */
  accountId: z.string().min(1).max(128),
  workspaceId: z.string().min(1).max(128),
  /** The window session that answered the read this request is based on; required for a change. */
  sessionId: sessionId.optional(),
  /** Epoch milliseconds after which main no longer waits: the window must not act on the request any more. */
  expiresAt: z.int().min(0),
});
export type HyperWindowGuard = z.infer<typeof HyperWindowGuardSchema>;

export const HyperWindowTabSchema = z.strictObject({
  tabId, pluginId, kind: tabKind, title: tabTitle,
  viewId: z.string().max(128).optional(), pinned: z.boolean(), current: z.boolean(),
  /** Something shown in the tab (its page, a row page, its side view, an open dialog) has edits that are not saved yet. */
  unsaved: z.boolean().optional(),
});
export type HyperWindowTab = z.infer<typeof HyperWindowTabSchema>;
export const HyperWindowTabsSchema = z.strictObject({ tabs: z.array(HyperWindowTabSchema).max(200) });
export const HyperWindowOpenedSchema = z.strictObject({
  tabs: z.array(HyperWindowTabSchema).max(200),
  /** The current tab had unsaved edits, so the page opened in a new tab instead of replacing it. */
  keptCurrent: z.boolean().optional(),
});

export const HyperWindowThemeSchema = z.strictObject({
  id: themeId, label: z.string().max(200), modes: themeModes, builtIn: z.boolean(),
});
export const HyperWindowThemesSchema = z.strictObject({
  /** The theme in use: 'default' for the standard palette, else a theme id. */
  current: z.string().max(128),
  /** Separate light and dark picks, when the owner mixed two themes. */
  halves: z.strictObject({ light: z.string().max(128).optional(), dark: z.string().max(128).optional() }).nullable(),
  mode: z.enum(['light', 'dark', 'system']),
  themes: z.array(HyperWindowThemeSchema).max(300),
  /** Opaque summary of the stored theme state, echoed back in set-theme's `expect`. */
  state: z.string().max(1024),
});
export type HyperWindowThemes = z.infer<typeof HyperWindowThemesSchema>;

/** 'stale': the guard no longer holds (another account, workspace or window session, or main stopped waiting). */
export const HYPER_WINDOW_REFUSALS = ['unavailable', 'missing', 'changed', 'unsaved', 'pinned', 'last-tab', 'invalid', 'stale'] as const;
export type HyperWindowRefusal = typeof HYPER_WINDOW_REFUSALS[number];

/** What each request answers with when it succeeds. */
export const HyperWindowValueSchemas = {
  tabs: HyperWindowTabsSchema,
  'open-tab': HyperWindowOpenedSchema,
  'select-tab': HyperWindowTabsSchema,
  'close-tab': HyperWindowTabsSchema,
  'pin-tab': HyperWindowTabsSchema,
  themes: HyperWindowThemesSchema,
  'set-theme': HyperWindowThemesSchema,
} satisfies Record<HyperWindowRequest['type'], z.ZodType>;
export type HyperWindowValue<T extends HyperWindowRequest['type']> = z.infer<(typeof HyperWindowValueSchemas)[T]>;

export const HyperWindowReplySchema = z.union([
  z.strictObject({ ok: z.literal(true), workspaceId: z.string().max(128), sessionId, value: z.unknown() }),
  z.strictObject({ ok: z.literal(false), workspaceId: z.string().max(128), sessionId, code: z.enum(HYPER_WINDOW_REFUSALS) }),
]);
export type HyperWindowReply = z.infer<typeof HyperWindowReplySchema>;

export const HyperWindowEnvelopeSchema = z.strictObject({ requestId: z.uuid(), request: HyperWindowRequestSchema, guard: HyperWindowGuardSchema });
export type HyperWindowEnvelope = z.infer<typeof HyperWindowEnvelopeSchema>;
export const HyperWindowCancelSchema = z.strictObject({ requestId: z.uuid(), cancel: z.literal(true) });
export type HyperWindowCancel = z.infer<typeof HyperWindowCancelSchema>;
/** What main sends on HyperWindowChannel.Request. */
export type HyperWindowMessage = HyperWindowEnvelope | HyperWindowCancel;
export const HyperWindowReplyEnvelopeSchema = z.strictObject({ requestId: z.uuid(), reply: HyperWindowReplySchema });
export type HyperWindowReplyEnvelope = z.infer<typeof HyperWindowReplyEnvelopeSchema>;

/** Preload API (window.hypertask.window): optional, so older preloads keep working. */
export interface HyperWindowBridgeApi {
  onRequest(listener: (message: HyperWindowMessage) => void): () => void;
  reply(envelope: HyperWindowReplyEnvelope): Promise<void>;
}

/**
 * The account key main's bots runtime uses (HyperBotsHub hyperBotsReadIdentity: SHA-256 of [auth type, user ID, email]),
 * so the window can tell whether a request was made for the account it shows. A test keeps the two equal.
 */
export async function hyperWindowAccountKey(profile: { userAuthType: number; id: bigint; email: string }): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([profile.userAuthType, profile.id.toString(), profile.email]));
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
