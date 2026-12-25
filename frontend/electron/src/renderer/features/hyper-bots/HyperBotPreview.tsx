import { createContext, useContext } from 'react';
import type { HyperBotFileTarget } from '@shared/HyperBotFiles';
import type { HyperBotsEvent } from '@shared/HyperBots';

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

/** Events after which a bot may have changed a stored file: a finished tool step, a run that ended or paused, an approved action that ran. */
export function hyperBotFilesMayHaveChanged(event: HyperBotsEvent) {
  if (event.type === 'agent') return event.event.kind === 'tool.completed';
  if (event.type === 'run') return event.status === 'done' || event.status === 'failed' || event.status === 'waiting_approval';
  if (event.type === 'approval') return event.status === 'done' || event.status === 'failed';
  return false;
}

/** The owner changed stored files here (the Files view deleted one): listings kept elsewhere load again. */
const filesChangedListeners = new Set<() => void>();
export function hyperBotFilesChanged() { for (const listener of [...filesChangedListeners]) listener(); }
export function hyperBotOnFilesChanged(listener: () => void) {
  filesChangedListeners.add(listener);
  return () => { filesChangedListeners.delete(listener); };
}
