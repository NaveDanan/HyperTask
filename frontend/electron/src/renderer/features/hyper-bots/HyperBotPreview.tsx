import { createContext, useContext } from 'react';
import type { HyperBotFileTarget } from '@shared/HyperBotFiles';

/** Opens a bot file in the conversation's preview panel; null outside a Hyper-Bot screen (callers then keep their own behaviour). */
export type HyperBotOpenPreview = (target: HyperBotFileTarget, meta?: { size?: number; label?: string }) => void;

export const HyperBotPreviewContext = createContext<HyperBotOpenPreview | null>(null);

export const useHyperBotPreview = () => useContext(HyperBotPreviewContext);

/** The fields of a card, row or listing that address a stored file. */
export function hyperBotPreviewTarget(file: HyperBotFileTarget): HyperBotFileTarget {
  return {
    botId: file.botId, name: file.name,
    ...(file.digest && { digest: file.digest }),
    ...(file.botInstance && { botInstance: file.botInstance }),
    ...(file.projectId && { projectId: file.projectId }),
    ...(file.projectName && { projectName: file.projectName }),
    ...(file.folder && { folder: file.folder }),
  };
}
