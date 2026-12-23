import { hyperValidChoice } from '@shared/HyperModels';
import { HyperAppUploads, HyperAppAsset } from '@shared/HyperAppUploads';
import type { HyperBotsOpenAIEngine } from './HyperBotsEngine';
import { ipcMain } from 'electron';
import { z } from 'zod';
import { HyperAppsChannel as channel, type HyperAppBuildResult } from '@shared/HyperApps';
import { HYPER_APP_CODE_LIMIT } from '@shared/HyperAppCode';
import { HYPER_THEATRE_ERROR_LIMIT } from '@shared/HyperTheatre/HyperTheatreMessages';
import { buildHyperApp, buildHyperAppDetailed } from './HyperAppProfile';
import { buildHyperTheatre, hyperTheatreRoute } from './HyperTheatreDirector';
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
  uploads: HyperAppUploads.optional(),
  assets: z.array(HyperAppAsset).max(24).optional(),
  history: z.array(z.string().max(4000)).max(5).optional(),
  viewport: z.strictObject({ width: z.number().min(1).max(10000), height: z.number().min(1).max(10000) }).optional(),
  previous: z.string().max(HYPER_APP_CODE_LIMIT).optional(),
  // HyperTheatre "Point" and "Fix it". The schema stays strict, so saved app data never travels on this channel.
  focus: z.strictObject({ at: z.string().max(160), tag: z.string().max(40), text: z.string().max(120) }).optional(),
  errors: z.array(z.string().max(500)).max(HYPER_THEATRE_ERROR_LIMIT).optional(),
});

/** The legacy `build` channel returns only a published source. */
function publishedSource(result: HyperAppBuildResult) {
  if (!result.app) throw new Error(result.incomplete?.error ?? (result.incomplete?.reason === 'cancelled' ? 'Stopped by the owner.' : 'The app was not finished.'));
  return result.app;
}

export function registerHyperAppsIpc(window: HyperWindowSource, engine: HyperBotsOpenAIEngine) {
  const trusted = hyperTrustedWindowAdapter(window);
  const runs = new Map<string, AbortController>();
  const cancelAll = () => { for (const run of runs.values()) run.abort(); };
  ipcMain.handle(channel.cancel, (event, id) => {
    if (trusted.isTrustedSender(event)) runs.get(id)?.abort();
  });
  for (const [name, detailed] of [[channel.build, false], [channel.buildRun, true]] as const) ipcMain.handle(name, (event, raw) => toIpcResult(async () => {
    if (!trusted.isTrustedSender(event)) throw new Error('Untrusted window.');
    const input = request.parse(raw);
    if (runs.has(input.id) || runs.size >= 3) throw new Error('Another app is building. Try again shortly.');
    const controller = new AbortController();
    const stop = () => controller.abort();
    const navigate = (details: { isMainFrame?: boolean; isInPlace?: boolean }, _url?: string, isInPlace?: boolean, isMainFrame?: boolean) => {
      if ((details.isMainFrame ?? isMainFrame) && !(details.isInPlace ?? isInPlace)) stop();
    };
    runs.set(input.id, controller);
    event.sender.once('destroyed', stop);
    event.sender.on('did-start-navigation', navigate);
    try {
      const signal = controller.signal;
      const progress: Parameters<typeof buildHyperApp>[1] = (source, repairing, activity, detail) => {
        if (!signal.aborted) event.sender.send(channel.progress, {
          id: input.id, source, repairing, detail, activity: activity ?? (repairing ? 'repair' : 'generate'),
        });
      };
      const options = { events: (agentEvent: import('@shared/HyperAgent').HyperAgentEvent) => {
        if (!signal.aborted) event.sender.send(channel.progress, { id: input.id, source: '', repairing: false, event: agentEvent });
      } };
      // New apps and version 3 sources go to HyperTheatre; versions 1 and 2 keep the classic builder.
      if (hyperTheatreRoute(input.previous)) {
        const result = await buildHyperTheatre(input, progress, signal, engine, undefined, options);
        return detailed ? result : publishedSource(result);
      }
      return detailed ? await buildHyperAppDetailed(input, progress, signal, engine, undefined, options) : await buildHyperApp(input, progress, signal, engine, undefined, options);
    } finally {
      controller.abort();
      runs.delete(input.id);
      event.sender.off('destroyed', stop);
      event.sender.off('did-start-navigation', navigate);
    }
  }));
  return cancelAll;
}
