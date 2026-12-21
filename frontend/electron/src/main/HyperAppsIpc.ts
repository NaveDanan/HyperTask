import { hyperValidChoice } from '@shared/HyperModels';
import { HyperBotUploads } from '@shared/HyperBotFiles';
import type { HyperBotsOpenAIEngine } from './HyperBotsEngine';
import { ipcMain } from 'electron';
import { z } from 'zod';
import { HyperAppsChannel as channel } from '@shared/HyperApps';
import { HYPER_APP_LIMIT } from '@shared/HyperAppProgram';
import { buildHyperApp } from './HyperAppBuilder';
import { toIpcResult } from './settings-error';
import { hyperTrustedWindowAdapter, type HyperWindowSource } from './HyperTrustedWindows';

const request = z.strictObject({
  id: z.uuid(), linked: z.boolean(), request: z.string().trim().min(1).max(4000),
  locale: z.enum(['he', 'en-US']).optional(),
  transport: z.strictObject({
    kind: z.literal('endpoint'), model: z.string().trim().min(1).refine(hyperValidChoice),
    // Unknown endpoints get a chance to use native tools. Explicitly text-only models skip the probe.
    tools: z.boolean().default(true),
  }),
  previous: z.string().max(HYPER_APP_LIMIT).optional(),
  uploads: HyperBotUploads.optional(),
});

export function registerHyperAppsIpc(window: HyperWindowSource, engine: HyperBotsOpenAIEngine) {
  const trusted = hyperTrustedWindowAdapter(window);
  const runs = new Map<string, AbortController>();
  const cancelAll = () => { for (const run of runs.values()) run.abort(); };
  ipcMain.handle(channel.cancel, (event, id) => {
    if (trusted.isTrustedSender(event)) runs.get(id)?.abort();
  });
  ipcMain.handle(channel.build, (event, raw) => toIpcResult(async () => {
    if (!trusted.isTrustedSender(event)) throw new Error('Untrusted window.');
    const input = request.parse(raw);
    if (runs.has(input.id) || runs.size >= 3) throw new Error('Another app is building. Try again shortly.');
    const controller = new AbortController();
    const stop = () => controller.abort();
    runs.set(input.id, controller);
    event.sender.once('destroyed', stop);
    event.sender.once('did-start-loading', stop);
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180_000)]);
      return await buildHyperApp(input, (source, repairing, activity) => {
        if (!signal.aborted) event.sender.send(channel.progress, {
          id: input.id, source, repairing, activity: activity ?? (repairing ? 'repair' : 'generate'),
        });
      }, signal, engine);
    } finally {
      controller.abort();
      runs.delete(input.id);
      event.sender.off('destroyed', stop);
      event.sender.off('did-start-loading', stop);
    }
  }));
  return cancelAll;
}
