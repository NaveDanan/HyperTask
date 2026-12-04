// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { IpcChannel as C } from '@shared/api';
import { hyperFlushRendererDocuments, type HyperFlushIpc, type HyperFlushTarget } from './HyperDocumentFlush';

function harness() {
  const bus = new EventEmitter();
  const ipc: HyperFlushIpc = {
    on: (channel, listener) => bus.on(channel, listener),
    off: (channel, listener) => bus.off(channel, listener),
  };
  const window = (id: number, reply: (requestId: string) => Promise<void> | null): HyperFlushTarget => ({
    id,
    isDestroyed: () => false,
    send: (channel, requestId) => {
      expect(channel).toBe(C.CoreFlushRequest);
      void reply(requestId as string)?.then(() => bus.emit(C.CoreFlushDone, { sender: { id } }, requestId));
    },
  });
  return { bus, ipc, window };
}

describe('hyperFlushRendererDocuments', () => {
  it('stops the core only after every window finished its pending document saves', async () => {
    const { ipc, window, bus } = harness();
    const order: string[] = [];
    let finishSave!: () => void;
    const saving = new Promise<void>((resolve) => { finishSave = resolve; });
    const flushed = hyperFlushRendererDocuments([
      window(1, () => saving.then(() => { order.push('page saved'); })),
      window(2, () => Promise.resolve()),
    ], ipc).then(() => order.push('core stopped'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(order).toEqual([]);
    finishSave();
    await flushed;
    expect(order).toEqual(['page saved', 'core stopped']);
    expect(bus.listenerCount(C.CoreFlushDone)).toBe(0);
  });

  it('gives up after the timeout when a window never answers, and ignores other requests', async () => {
    vi.useFakeTimers();
    try {
      const { ipc, window, bus } = harness();
      let resolved = false;
      const flushed = hyperFlushRendererDocuments([window(1, () => null)], ipc, 1_000).then(() => { resolved = true; });
      bus.emit(C.CoreFlushDone, { sender: { id: 1 } }, 'another-request');
      await vi.advanceTimersByTimeAsync(999);
      expect(resolved).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await flushed;
      expect(resolved).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('resolves at once without live windows', async () => {
    const { ipc } = harness();
    await expect(hyperFlushRendererDocuments([{ id: 1, isDestroyed: () => true, send: () => { throw new Error('destroyed'); } }], ipc)).resolves.toBeUndefined();
  });
});
