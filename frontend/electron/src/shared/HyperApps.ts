import type { IpcResult } from './api';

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
}

export type HyperAppActivity = 'inspect' | 'edit' | 'validate' | 'repair' | 'finish' | 'generate';

export interface HyperAppsApi {
  build(input: HyperAppRequest): Promise<IpcResult<string>>;
  onProgress(listen: (update: { id: string; source: string; repairing: boolean; activity?: HyperAppActivity }) => void): () => void;
  cancel(id: string): Promise<void>;
}
