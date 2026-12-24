import type { BrowserWindow } from 'electron';
import type { z } from 'zod';
import type { HyperContact } from '@shared/HyperProjectCollab';
import type { HyperAppCard, HyperAppContract, HyperAppMethodSpec, HyperAppMode, HyperAppPanelRow, HyperAppText } from '@shared/HyperAppCapabilities/HyperAppCapability';
import type { hyperBotsReadIdentity } from '../HyperBotsHub';
import type { hyperRouteModel } from '../HyperModelRegistry';

export type { HyperAppCard, HyperAppMode, HyperAppPanelRow, HyperAppText };

/**
 * What a call needs before it runs. The host decides; a handler only declares.
 * - `never`: no question, but a recent click in the app (`gesture`).
 * - `once`: ask once per app; the answer is stored under `grant` (and listed with `label` in the access panel).
 * - `every`: ask for each call.
 * `gesture.on`: `call` requires the click for every call, `prompt` only when a question would be shown.
 * `prepared` is handed to `run` unchanged (for example what the card showed).
 * `share` (every only): calls waiting with the same key share one open card and its answer; nothing is stored.
 */
export type HyperAppNeed =
  | { ask: 'never'; gesture: { ms: number; on: 'call' }; prepared?: unknown }
  | ({ card: HyperAppCard; prepared?: unknown; gesture?: { ms: number; on: 'call' | 'prompt' } }
    & ({ ask: 'once'; grant: string; label: HyperAppText } | { ask: 'every'; share?: string }));

/** Where one app keeps its state. `key` is `<workspace hash>/<appId>`. */
export interface HyperAppStore {
  appId: string;
  key: string;
  /** The app's own folder: `<support>/hyper_apps/<account>/<workspace>/<appId>`. */
  dir: string;
  /** Staged state of the unsaved draft, kept across revisions until Save app or Cancel. */
  draft: string;
  /** The signed-in account's folder, shared by all its apps. */
  accountDir: string;
}

/** What lifecycle hooks and `act` get: the app's store, and events to its open sessions. */
export interface HyperAppHooked extends HyperAppStore {
  /** Sends an event to every open session of this app (`hyper.on(event, ...)`). */
  emit(event: string, data: unknown): void;
}

export interface HyperAppCall extends HyperAppStore {
  sessionId: string;
  /** The bridge method, for example `files.save`. */
  name: string;
  appName: string;
  locale: 'he' | 'en-US';
  mode: HyperAppMode;
  workspaceId: string;
  /** Scratch folder of the session, deleted when it closes. */
  tmp: string;
  /** Aborts on cancel, session close, timeout, revoke, app delete, account switch and quit. */
  signal: AbortSignal;
  /** 'other' when the person chose the card's third answer. */
  answer?: 'allow' | 'other';
  /** Per-app memory of the current draft; cleared on Save app and Cancel. */
  memory: Map<string, unknown>;
  /** `label`/`fraction` show in the host bar above the app; `data` goes to the call's `onEvent` in the app. */
  progress(update: { fraction?: number; label?: HyperAppText; data?: unknown }): void;
  /** Sends an event to every open session of this app (`hyper.on(event, ...)`). */
  emit(event: string, data: unknown): void;
  /** Grants stored or held by the draft that start with `prefix` and allow. */
  granted(prefix: string): string[];
  /** Disk used by this app across all capabilities. */
  usage(): Promise<number>;
}

/** `refuse` answers `notInPreview`; a function simulates the effect and its result is the reply. */
type HyperAppUnsaved<A> = 'run' | 'refuse' | ((args: A, call: HyperAppCall) => unknown);
export interface HyperAppHandler<A> {
  permission: 'silent' | ((args: A, call: HyperAppCall) => HyperAppNeed | null | Promise<HyperAppNeed | null>);
  /** While the app is being edited (unsaved). */
  draft: HyperAppUnsaved<A>;
  /** While a build streams or the app is not published: never asks, writes go to a throwaway place. */
  preview: HyperAppUnsaved<A>;
  /** May return HyperAppBytes anywhere in its value; the host turns them into Blobs in the app. */
  run(args: A, call: HyperAppCall, prepared: any): unknown;
}

export interface HyperAppMain<M extends Record<string, HyperAppMethodSpec> = Record<string, HyperAppMethodSpec>> {
  handlers: { [K in keyof M]: HyperAppHandler<z.output<M[K]['args']>> };
  /** Save app: make the draft's state the app's. Safe to retry. Closes its own open handles first. */
  commit?(app: HyperAppHooked): Promise<void>;
  /** Cancel: drop the draft's state (the core deletes `app.draft` afterwards). */
  discard?(app: HyperAppHooked): Promise<void>;
  /** Whether the draft holds changes not saved yet. */
  dirty?(app: HyperAppStore): Promise<boolean>;
  /** The app was deleted: remove state kept outside `app.dir` (the core moves `app.dir` away). */
  forget?(app: HyperAppHooked): Promise<void>;
  /** Bytes on disk. */
  usage?(app: HyperAppStore): Promise<number>;
  /** A stored grant was revoked in the access panel. */
  revoked?(app: HyperAppHooked, grant: string): Promise<void>;
  /** This capability's rows in the access panel, in the panel's language. */
  panel?(app: HyperAppStore, locale: 'he' | 'en-US'): Promise<HyperAppPanelRow[]>;
  /** A panel row action or choice. */
  act?(app: HyperAppHooked, row: string, action: string, value?: string): Promise<void>;
  /** An account is signed in (also after a failed switch). */
  start?(account: { dir: string }): void;
  /** Quit or account switch. */
  stop?(): void;
}

/** Host services for capabilities, built once in main/index.ts. */
export interface HyperAppServices {
  supportDirectory: string;
  /** The core, through the same writer the renderer's requests use. */
  request(event: string, payload: Uint8Array): Promise<{ status: number; payload: Uint8Array }>;
  /** The signed-in user for HyperBots helpers such as HyperBotsProjectTasks. */
  botIdentity(): ReturnType<typeof hyperBotsReadIdentity>;
  /** The space the person last opened. */
  currentSpace(): Promise<unknown>;
  contacts(workspaceId: string, query?: string): Promise<HyperContact[]>;
  /** Reads protected secrets, for hyperRouteModel. */
  unprotect: Parameters<typeof hyperRouteModel>[1];
  fetch: typeof fetch;
  /** Hosts an app may never reach: the model endpoint and HyperCloud. */
  reservedHosts(): Promise<string[]>;
  window(): BrowserWindow | null;
  /** Opens the main window on this app (for example from a notification). */
  openApp(workspaceId: string, appId: string): void;
}

export interface HyperAppModule<M extends Record<string, HyperAppMethodSpec> = Record<string, HyperAppMethodSpec>> {
  contract: HyperAppContract<M>;
  create(services: HyperAppServices): HyperAppMain<M>;
}
/** Declares a capability's main-process side. */
export const hyperAppMain = <M extends Record<string, HyperAppMethodSpec>>(contract: HyperAppContract<M>, create: (services: HyperAppServices) => HyperAppMain<M>): HyperAppModule<M> => ({ contract, create });
