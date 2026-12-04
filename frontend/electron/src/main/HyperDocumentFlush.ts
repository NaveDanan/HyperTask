// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { randomUUID } from 'node:crypto';
import { IpcChannel as C } from '@shared/api';

export interface HyperFlushTarget {
  id: number;
  isDestroyed(): boolean;
  send(channel: string, ...args: unknown[]): void;
}

export interface HyperFlushIpc {
  on(channel: string, listener: (event: { sender: { id: number } }, requestId: string) => void): unknown;
  off(channel: string, listener: (event: { sender: { id: number } }, requestId: string) => void): unknown;
}

export const HYPER_DOCUMENT_FLUSH_TIMEOUT_MS = 4_000;

/**
 * Quit handshake: asks every renderer to finish its pending saves (open document pages flush their last
 * edit through the core) and resolves when all of them answered, or after `timeoutMs`, so the core is
 * stopped only after the renderers' writes reached it. Never rejects.
 */
export function hyperFlushRendererDocuments(
  targets: readonly HyperFlushTarget[],
  ipc: HyperFlushIpc,
  timeoutMs = HYPER_DOCUMENT_FLUSH_TIMEOUT_MS,
): Promise<void> {
  const live = targets.filter((target) => !target.isDestroyed());
  if (!live.length) return Promise.resolve();
  const requestId = randomUUID();
  return new Promise<void>((resolve) => {
    const pending = new Set(live.map((target) => target.id));
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      ipc.off(C.CoreFlushDone, onDone);
      resolve();
    };
    const onDone = (event: { sender: { id: number } }, id: string) => {
      if (id !== requestId) return;
      pending.delete(event.sender.id);
      if (!pending.size) finish();
    };
    const timer = setTimeout(finish, timeoutMs);
    ipc.on(C.CoreFlushDone, onDone);
    for (const target of live) {
      try {
        target.send(C.CoreFlushRequest, requestId);
      } catch {
        pending.delete(target.id);
      }
    }
    if (!pending.size) finish();
  });
}
