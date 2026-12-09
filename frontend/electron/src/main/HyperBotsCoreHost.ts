import type { HyperHubDocument } from './hyper-task-hub/HyperTaskHubWriteback';
import type { HyperTaskHubService } from './hyper-task-hub/HyperTaskHubService';
import type { HyperWindowRequest, HyperWindowValue } from '@shared/HyperWindowBridge';
import type { HyperHubSetup, HyperHubSetupScope } from '@shared/HyperTaskHub';
import type { HyperOutlookPresenceState } from '@shared/HyperOutlookPresence';
import type { HyperOutlookArgs, HyperOutlookOp, HyperOutlookValues } from './HyperOutlookSchema';
import type { EnvironmentSpeechModels, EnvironmentSpeechStatus } from '@shared/hyper-voice/speech';
import type { z } from 'zod';

/**
 * App services outside the Rust core that core-tool domains use (HyperBotsCoreContext.host). Each is optional: a
 * headless run or test leaves it out and the tools that need it refuse with a clear message.
 */
export interface HyperBotsCoreHost {
  /** Task Hub for one account (registerHyperTaskHubIpc(...).bots). */
  taskHub?: HyperBotsCoreTaskHubAccess;
  /** Asks the main window about its tabs and theme (src/main/HyperWindowBridge.ts). */
  window?: HyperBotsCoreWindowAccess;
  /** Outlook on this PC: the bridge's request and the current presence. */
  outlook?: HyperBotsCoreOutlookAccess;
  /** Hyper Voice's local speech models, read only. */
  voice?: HyperBotsCoreVoiceAccess;
}

/** The Task Hub service of the signed-in account, as the window uses it, with its account and workspace. */
export interface HyperBotsCoreTaskHubSession {
  service: Pick<HyperTaskHubService, 'snapshot' | 'version' | 'getBrief' | 'sendFeedback' | 'previewMirror' | 'mirrorBoard' | 'applyMirror'
    | 'setup' | 'weights' | 'getSetupOptions' | 'previewWeights' | 'saveWeights'>;
  accountId: string;
  workspaceId: string;
  /** True while this is still the Hub's current service (no sign-out, workspace switch or setup change since). */
  current(): Promise<boolean>;
  /** A stand-in for the window document that the Hub's mirror flow binds a preview to. */
  document(): HyperHubDocument;
  /**
   * Saves a Task Hub setup (Settings → Task Hub) with the checks of the settings page's Save, and starts the Hub on it:
   * this session is no longer current afterwards. Throws HyperHubRejection.
   */
  applySetup(version: { scopeGeneration: number; expectedRevision: number }, scope: HyperHubSetupScope): Promise<HyperHubSetup>;
}
export interface HyperBotsCoreTaskHubAccess {
  /** The Hub session of `accountId`; null when the Hub is not set up or belongs to another account. */
  open(accountId: string): Promise<HyperBotsCoreTaskHubSession | null>;
  /**
   * The owner's working week from the Hub setup of `accountId` (working days, hours, breaks, days off and zone), read
   * without opening a bot session (the Hub service is created first when the window has not created it yet). While the Hub
   * has no setup, the default week of its setup form (`isDefault`). Null while signing in or out, or for another account.
   */
  workWeek?(accountId: string): Promise<import('./HyperBotsWorkWeek').HyperBotsWorkWeek | null>;
}

/** What the window must still show when it acts on a request: the call's account and workspace, and the window session. */
export interface HyperBotsCoreWindowExpect {
  /** The bots runtime's account key (HyperBotsCoreContext.userKey). */
  accountId: string;
  workspaceId: string;
  /** The session of the window answer the request is based on (required for a change). */
  sessionId?: string;
}
export interface HyperBotsCoreWindowAccess {
  /**
   * Resolves with the window's answer; rejects with HyperBotsToolError when the window is closed, signed out, slow, or
   * no longer matches `expect` ('refused'), or when a change was sent but its answer was lost ('transport': unknown).
   */
  request<T extends HyperWindowRequest>(request: T, signal: AbortSignal, expect: HyperBotsCoreWindowExpect): Promise<{ workspaceId: string; sessionId: string; value: HyperWindowValue<T['type']> }>;
}

type OutlookOps = Extract<HyperOutlookOp, 'people.lookup' | 'open'>;
export interface HyperBotsCoreOutlookAccess {
  request<K extends OutlookOps>(op: K, args: z.input<(typeof HyperOutlookArgs)[K]>): Promise<z.output<(typeof HyperOutlookValues)[K]>>;
  presence(): HyperOutlookPresenceState;
}

export interface HyperBotsCoreVoiceAccess {
  status(): Promise<EnvironmentSpeechStatus>;
  models(): Promise<EnvironmentSpeechModels>;
}
