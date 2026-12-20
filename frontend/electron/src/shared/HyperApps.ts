import type { HyperEffort } from './HyperModels';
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
  previous?: string;
  transport?: { kind: 'opencode'; effort: HyperEffort } | { kind: 'endpoint'; model: string };
}

export interface HyperAppsApi {
  build(input: HyperAppRequest): Promise<IpcResult<string>>;
  onProgress(listen: (update: { id: string; source: string; repairing: boolean }) => void): () => void;
  cancel(id: string): Promise<void>;
}
