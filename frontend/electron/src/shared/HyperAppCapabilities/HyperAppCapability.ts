import { z } from 'zod';
import type { HyperTheatreManifestEntry } from '../HyperTheatre/HyperTheatreManifest';

/**
 * The capability platform (docs/HYPER_CAPABILITIES.md): contracts shared by main, the host renderer
 * and the checkers. No Node and no DOM here; SDK files in the frame never import this module (zod).
 */
export const HYPER_APP_CAPABILITY_IDS = ['files', 'database', 'documents', 'vision', 'ai', 'reminders', 'data', 'internet'] as const;
export type HyperAppCapabilityId = typeof HYPER_APP_CAPABILITY_IDS[number];

/** A bridge method name other than the ten legacy ones: `<area>.<verb>`, for example `files.save`. */
export const HYPER_APP_METHOD = /^[a-z]+\.[a-zA-Z]+$/;
/** Bytes move in slices of this size between the host renderer and main. */
export const HYPER_APP_SLICE_BYTES = 8 * 1024 * 1024;
/** Largest single Blob in a call or a result. */
export const HYPER_APP_BLOB_BYTES = 1024 * 1024 * 1024;
/** Largest JSON part of one frame message (Blobs excluded); each method may allow less (`jsonBytes`). */
export const HYPER_APP_MESSAGE_BYTES = 16 * 1024 * 1024;
export const HYPER_APP_DEFAULT_JSON_BYTES = 2 * 1024 * 1024;
/** JSON bytes of all calls in flight at once, in each host renderer and in main; past it a call answers `busy`. */
export const HYPER_APP_INFLIGHT_JSON_BYTES = 64 * 1024 * 1024;

/** UTF-8 length of `text` (what the limits count), without encoding it. A lone surrogate counts as its 3-byte replacement. */
export function hyperAppUtf8Bytes(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && (text.charCodeAt(index + 1) & 0xfc00) === 0xdc00) { bytes += 4; index++; }
    else bytes += 3;
  }
  return bytes;
}
export const HYPER_APP_DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Bytes that main staged on disk: an upload from the frame (args) or a file a handler returns (result).
 * Only main constructs it; the host revives it from slices the renderer uploaded, so app data cannot forge one.
 */
export class HyperAppBytes {
  constructor(readonly path: string, readonly size: number, readonly type: string) {}
}
/** Schema for a Blob argument of at most `max` bytes. */
export const hyperAppBytes = (max: number) => z.instanceof(HyperAppBytes).refine(bytes => bytes.size <= max, 'fileTooLarge');

/** A stable error code. The code is the whole reply error; the SDK maps it to localized text. */
export class HyperAppError extends Error {
  constructor(readonly code: string) { super(code); this.name = 'HyperAppError'; }
}
/** Codes the core answers with. Capabilities add their own codes freely. */
export const HYPER_APP_CORE_ERRORS = ['unavailable', 'badRequest', 'denied', 'dismissed', 'needsClick', 'notInPreview', 'busy', 'tooLarge', 'diskFull', 'cancelled', 'timeout', 'failed'] as const;
export type HyperAppCoreError = typeof HYPER_APP_CORE_ERRORS[number];

const LOOPBACK = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i;
/** True for a URL host (name and port) that stays on this computer. */
export function hyperAppLoopbackHost(host: string): boolean {
  try { return LOOPBACK.test(new URL('http://' + host).hostname); } catch { return false; }
}

export interface HyperAppMethodSpec {
  args: z.ZodType;
  /** Running time limit; waiting for the person or a concurrency lane does not count. Default 30 s, 0 = none. */
  timeoutMs?: number;
  /** JSON size limit of the arguments, Blobs excluded. Default 2 MiB, at most 16 MiB. */
  jsonBytes?: number;
}
/**
 * The checkers' stand-in for a method. It is turned into source text with `toString()`, so it must be a
 * self-contained arrow function: no imports, no outer variables. `state` lives as long as the checker page.
 */
/** A checker stand-in for one method. `method` names it, so one function can serve several methods. */
export type HyperAppMock = (args: any, state: Record<string, any>, method: string) => unknown;

export interface HyperAppContract<M extends Record<string, HyperAppMethodSpec> = Record<string, HyperAppMethodSpec>> {
  id: HyperAppCapabilityId;
  /** Keys are full bridge method names, for example `remind.set`. */
  methods: M;
  /** Calls of this capability running at once across all apps; extra calls wait their turn. */
  concurrency?: number;
  /** SDK exports this capability adds to the `hyper` module. */
  manifest: HyperTheatreManifestEntry[];
  /** Rules for the model that writes apps; '' when the capability adds nothing yet. */
  prompt: string;
  /** Compiler "did you mean": invented name -> real export. */
  aliases?: Record<string, string>;
  /** Compiler hints for packages a model reaches for out of habit. */
  packageHints?: [RegExp, string][];
  /** Saved-data hooks: hook name -> schema key prefix, for example `{ useTable: 'db:' }`. */
  keys?: Record<string, string>;
  mock: { [K in keyof M]: HyperAppMock };
}

/** Declares a capability contract (an identity function that keeps the method types). */
export function hyperAppContract<M extends Record<string, HyperAppMethodSpec>>(contract: HyperAppContract<M>): HyperAppContract<M> {
  return contract;
}

/** Localized text by catalog key, rendered by the host (never by the app). */
export interface HyperAppText { key: string; values?: Record<string, string | number> }
/** The question the host shows above the app before a call runs. */
export interface HyperAppCard {
  title: HyperAppText;
  body?: HyperAppText[];
  /** Plain facts, for example a host name or a size. Values are shown as text, never as markup. */
  rows?: { label: HyperAppText; value: string }[];
  warning?: HyperAppText;
  /** Label of the allow button; "Allow" when absent. */
  allow?: HyperAppText;
  /** A third answer, for example "Choose a model file". */
  other?: HyperAppText;
}
/** One line of a capability's section in the access panel. */
export interface HyperAppPanelRow {
  id: string;
  label: HyperAppText;
  detail?: string;
  actions?: { id: string; label: HyperAppText; danger?: boolean }[];
  choice?: { value: string; options: { value: string; label: string }[] };
}

export type HyperAppMode = 'saved' | 'draft' | 'preview';
/** `draft`: given while the app is being edited; kept on Save app, dropped on Cancel. */
export interface HyperAppGrantView { grant: string; state: 'allow' | 'deny'; at: number; label: HyperAppText; draft?: boolean }
export interface HyperAppPanel {
  usage: number;
  grants: HyperAppGrantView[];
  sections: { capability: HyperAppCapabilityId; rows: HyperAppPanelRow[] }[];
}

/** Bytes a reply carries next to its JSON: `path` locates the value that becomes a Blob. */
export interface HyperAppBlobRef { path: (string | number)[]; handle: string; size: number; type: string }
export type HyperAppCallReply = { ok: true; value: unknown; blobs: HyperAppBlobRef[] } | { ok: false; error: string };

/** Operations the host renderer sends to main over `hyper-apps:capability`. */
export type HyperAppCapabilityOp =
  | { op: 'open'; appId: string; name: string; workspaceId: string; locale: 'he' | 'en-US' }
  | { op: 'close'; session: string }
  | { op: 'call'; session: string; id: string; mode: HyperAppMode; method: string; args: unknown; blobs: { path: (string | number)[]; upload: string }[]; gestureAgeMs?: number }
  | { op: 'cancel'; session: string; id: string }
  | { op: 'answer'; session: string; ask: string; answer: 'allow' | 'deny' | 'other' | 'dismiss' }
  | { op: 'put'; session: string; upload?: string; type: string; bytes: Uint8Array }
  | { op: 'release'; session: string; uploads: string[] }
  | { op: 'read'; session: string; handle: string; offset: number }
  | { op: 'commit' | 'discard' | 'forget'; appId: string; workspaceId: string }
  | { op: 'panel'; appId: string; workspaceId: string; locale?: 'he' | 'en-US' }
  | { op: 'revoke'; appId: string; workspaceId: string; grant: string }
  | { op: 'act'; appId: string; workspaceId: string; capability: HyperAppCapabilityId; row: string; action: string; value?: string };

/** Events main sends to the host renderer over `hyper-apps:capability-event`. */
export type HyperAppCapabilityEvent =
  | { type: 'ask'; session: string; ask: string; card: HyperAppCard }
  | { type: 'askClose'; session: string; ask: string }
  | { type: 'progress'; session: string; id: string; fraction?: number; label?: HyperAppText; data?: unknown }
  | { type: 'event'; session: string; event: string; data: unknown }
  /** Main closed this session (quit, account switch, Delete): the next call opens a new one. */
  | { type: 'closed'; session: string }
  | { type: 'dirty'; appId: string; value: boolean };
