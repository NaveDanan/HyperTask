import type { IpcResult } from './api';
import type { HyperBotUpload } from './HyperBotFiles';
import type { HyperAgentEvent } from './HyperAgent';
import type { HyperAppAsset } from './HyperAppUploads';
import type { HyperAppCallReply, HyperAppCapabilityEvent, HyperAppCapabilityOp } from './HyperAppCapabilities/HyperAppCapability';

export const HyperAppsChannel = {
  build: 'hyper-apps:build',
  buildRun: 'hyper-apps:build-run',
  openSandbox: 'hyper-apps:open-sandbox',
  /** Serves one HTML file from the Hyper-Bot preview as an isolated page (shared/HyperHtmlPreview.ts). */
  openHtmlPreview: 'hyper-apps:open-html-preview',
  /** The panel closed a preview page; main ends its process if it is still running (HyperAppSandboxHost.ts). */
  closeHtmlPreview: 'hyper-apps:close-html-preview',
  progress: 'hyper-apps:progress',
  cancel: 'hyper-apps:cancel',
  /** Capability operations (docs/HYPER_CAPABILITIES.md); one invoke channel and one event channel. */
  capability: 'hyper-apps:capability',
  capabilityEvent: 'hyper-apps:capability-event',
} as const;
export type HyperAppCapabilityResult = { ok: true; value: unknown } | HyperAppCallReply;

export interface HyperAppRequest {
  id: string;
  request: string;
  linked: boolean;
  locale?: 'he' | 'en-US';
  previous?: string;
  transport: { kind: 'endpoint'; model: string; tools?: boolean };
  /** Sent composer files (24 files, 24 MB total); assets carry their stable library ids. */
  uploads?: HyperBotUpload[];
  assets?: HyperAppAsset[];
  history?: string[];
  viewport?: { width: number; height: number };
  /** HyperTheatre "Point": the element the person picked in the preview ("App.tsx:31", tag, visible text). */
  focus?: { at: string; tag: string; text: string };
  /** HyperTheatre "Fix it": runtime errors from the running app (at most 5, 500 characters each). */
  errors?: string[];
}

export type HyperAppActivity = 'inspect' | 'edit' | 'validate' | 'repair' | 'finish' | 'generate';

export interface HyperAppsApi {
  buildRun?(input: HyperAppRequest): Promise<IpcResult<HyperAppBuildResult>>;
  openSandbox?(input: { source: string; locale: 'he' | 'en-US'; theme: 'light' | 'dark' }): Promise<IpcResult<{ url: string; channel: string }>>;
  openHtmlPreview?(input: { html: string }): Promise<IpcResult<{ url: string }>>;
  closeHtmlPreview?(input: { url: string }): Promise<IpcResult<boolean>>;
  build(input: HyperAppRequest): Promise<IpcResult<string>>;
  onProgress(listen: (update: { id: string; source: string; repairing: boolean; activity?: HyperAppActivity; detail?: string; event?: HyperAgentEvent }) => void): () => void;
  cancel(id: string): Promise<void>;
  capability?(op: HyperAppCapabilityOp): Promise<HyperAppCapabilityResult>;
  onCapability?(listener: (event: HyperAppCapabilityEvent) => void): () => void;
}
export interface HyperAppBuildResult {
  buildId: string; app: string | null;
  incomplete?: { reason: 'steps' | 'time' | 'tokens' | 'guard' | 'context' | 'failed' | 'cancelled'; error?: string };
  requirements?: Array<{ requirement: string; status: 'met' | 'partial' | 'not_done'; where: string }>;
  acknowledged?: Array<{ control: string; reason: string }>;
  draft?: string; canContinue: boolean;
}
