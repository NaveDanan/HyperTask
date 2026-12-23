import type { IpcResult } from './api';
import type { HyperBotUpload } from './HyperBotFiles';
import type { HyperAgentEvent } from './HyperAgent';
import type { HyperAppAsset } from './HyperAppUploads';

export const HyperAppsChannel = {
  build: 'hyper-apps:build',
  buildRun: 'hyper-apps:build-run',
  openSandbox: 'hyper-apps:open-sandbox',
  progress: 'hyper-apps:progress',
  cancel: 'hyper-apps:cancel',
} as const;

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
  build(input: HyperAppRequest): Promise<IpcResult<string>>;
  onProgress(listen: (update: { id: string; source: string; repairing: boolean; activity?: HyperAppActivity; detail?: string; event?: HyperAgentEvent }) => void): () => void;
  cancel(id: string): Promise<void>;
}
export interface HyperAppBuildResult {
  buildId: string; app: string | null;
  incomplete?: { reason: 'steps' | 'time' | 'tokens' | 'guard' | 'context' | 'failed' | 'cancelled'; error?: string };
  requirements?: Array<{ requirement: string; status: 'met' | 'partial' | 'not_done'; where: string }>;
  acknowledged?: Array<{ control: string; reason: string }>;
  draft?: string; canContinue: boolean;
}
