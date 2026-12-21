import type { IpcResult } from './api';
import type { HyperBotUpload } from './HyperBotFiles';

export const HyperAppsChannel = {
  build: 'hyper-apps:build',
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
  /** Files and images attached in the Apps composer. Same limits as Hyper-Bot uploads. */
  uploads?: HyperBotUpload[];
}

export type HyperAppActivity = 'inspect' | 'edit' | 'validate' | 'repair' | 'finish' | 'generate';

export interface HyperAppsApi {
  build(input: HyperAppRequest): Promise<IpcResult<string>>;
  onProgress(listen: (update: { id: string; source: string; repairing: boolean; activity?: HyperAppActivity }) => void): () => void;
  cancel(id: string): Promise<void>;
}
