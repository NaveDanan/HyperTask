import { hyperAppSystemPrompt, hyperAppInputMessage } from './HyperAppPrompts';
import { neutralizeHyperAgentTags } from './HyperAgentContext';
import type { HyperAppRequest } from '@shared/HyperApps';
import { hyperBotIsTextFile } from '@shared/HyperBotFiles';
import { hyperIsAppCode, hyperIsTheatreSource, hyperParseAppCode } from '@shared/HyperAppCode';
import { parseHyperApp } from '@shared/HyperAppProgram';
import type { HyperBotsEngine } from './HyperBotsEngine';
import type { HyperBotsChatMessage } from './HyperBotsStore';
import { HyperAgentInfrastructureError } from './HyperAgentHarness';
import { runHyperAgent } from './HyperAgentRunner';
import { HyperAgentMemoryCheckpoint, type HyperAgentCheckpoint } from './HyperAgentCheckpoint';
import { createHyperAgentModel, type HyperAgentModel } from './HyperAgentModel';
import type { HyperAgentProfile } from './HyperAgentProfile';
import { HyperAgentToolError } from './HyperAgentTypes';
import type { HyperAgentMessage } from './HyperAgentTypes';
import { hyperAgentStoredResult } from './HyperAgentOutput';
import { HYPER_AGENT_CORE_PROMPT } from './HyperAgentPrompts';
import type { HyperAppBuildResult } from '@shared/HyperApps';
import type { HyperAgentEventPayload, HyperAgentEvent } from '@shared/HyperAgent';
import { HyperAppDraft, type HyperAppProgress } from './HyperAppTools';
import { hyperAppAgentStall } from './HyperAppAgentGuards';
import { applyHyperAgentPlan, hyperAgentPlanTool, hyperAgentPlanSummary, HYPER_AGENT_PLAN_PROMPT } from './HyperAgentPlan';
import { hyperAppModelImage } from './HyperAppImages';
import { hyperAgentNotice } from './HyperAgentPrompts';
import { hyperAppChecker, hyperAppUploadAssets, type HyperAppChecker } from './HyperAppCheck';

/** Shown when the classic builder is asked to change a version 3 app. */
export const HYPER_APP_THEATRE_EDIT = 'This app was made with a newer app format, and this builder cannot change it yet. Your app is unchanged.';

export function hyperAppPrompt(input: HyperAppRequest) {
  return hyperAppSystemPrompt(input);
}

export async function buildHyperAppDetailed(input: HyperAppRequest, progress: HyperAppProgress, signal: AbortSignal,
  engine: HyperBotsEngine, checker: HyperAppChecker = hyperAppChecker(input.locale ?? (/[\u0590-\u05ff]/.test(input.request) ? 'he' : 'en-US'), input.uploads, { viewport: input.viewport, assets: input.assets }), options: HyperAppBuildOptions = {}): Promise<HyperAppBuildResult> {
  if (!input.transport?.model) throw new Error('Model endpoint unavailable.');
  // A version 3 (HyperTheatre) app is written by the theatre director; this builder would replace its code.
  if (input.previous && hyperIsTheatreSource(input.previous)) throw new Error(HYPER_APP_THEATRE_EDIT);
  if (input.previous) parseHyperApp(input.previous);
  const draft = options.draft ?? new HyperAppDraft(input, checker, progress);
  const assets = hyperAppUploadAssets(input.uploads, input.assets);
  const text = input.uploads?.filter(file => hyperBotIsTextFile(file.name)).map(file => ({ name: neutralizeHyperAgentTags(file.name), text: neutralizeHyperAgentTags(Buffer.from(file.data).toString('utf8').slice(0, 16000)) }));
  const limits = signal.aborted ? undefined : await engine.modelLimits?.(input.transport.model);
  const outputBudgetTokens = Math.min(32000, limits?.maxOutputTokens ?? 32000);
  const modelImages = assets.filter(asset => asset.type.startsWith('image/')).map(asset => hyperAppModelImage(input.uploads!.find(file => file.name === asset.name)!, asset.dataUrl));
  const messages: HyperBotsChatMessage[] = [
    { role: 'system', content: HYPER_AGENT_CORE_PROMPT + '\n\n' + HYPER_AGENT_PLAN_PROMPT + '\n\n' + hyperAppPrompt(input) },
    { role: 'user', content: hyperAppInputMessage(input, { attachments: assets.map(({ dataUrl: _, ...info }) => ({ ...info, name: neutralizeHyperAgentTags(info.name) })), textExtracts: text,
      legacySource: input.previous && !hyperIsAppCode(input.previous) ? neutralizeHyperAgentTags(input.previous) : undefined }, outputBudgetTokens),
      images: modelImages },
  ];
  const checkpoint = options.checkpoint ?? new HyperAgentMemoryCheckpoint(messages);
  const ctx = { input, draft, progress };
  const system = messages[0]!.content!;
  const profile: HyperAgentProfile<HyperAppBuildContext> = {
    id: 'hyper-apps',
    budgets: () => ({ steps: 120, callsPerStep: 16, activeMs: 120 * 60 * 1000, inputTokens: 12000000, maxCompactions: 6, stopBlocks: 2 }),
    system: async () => system,
    tools: async () => [hyperAgentPlanTool, ...draft.specs()],
    toolChoice: kind => kind === 'wrapUp' ? 'auto' : 'required',
    endsTurnTool: 'app_finish', maxArgs: 1100000, timeoutMs: 900000, outputTokens: outputBudgetTokens,
    stateToken: () => String(draft.revision),
    compaction: {
      addendum: 'Preserve app file purposes, requirement status, storage keys and saved record shapes.',
      pinned: () => [hyperAgentNotice('Current app state (host data):\n' + JSON.stringify(draft.compactionState()).replaceAll('<', '\\u003c'))],
      ownerItems: () => [{ role: 'user', content: hyperAppInputMessage(input, { attachments: assets.map(({ dataUrl: _, ...info }) => info),
        textExtracts: 'Uploaded text and the previous source are available through app_upload_read.' }, outputBudgetTokens), images: modelImages }],
    },
    afterTools: async (_ctx, step) => {
      const note = hyperAppAgentStall(step.calls, step.view);
      return note ? { wrapUp: 'guard', note } : undefined;
    },
    finished: () => !!draft.final, finalText: () => draft.final ?? '',
    report: () => 'The app has not been published. Continue building to complete the remaining work.',
    onStop: async () => ({ accept: false, update: { kind: 'notice', key: 'app-not-finished', text: 'The app is not published. Continue with app tools, inspect errors, edit code, run app_check after the last edit, then app_finish. Prose does not publish an app.' } }),
    dispatch: async (calls, _ctx, step) => {
      const outputs: HyperAgentMessage[] = [];
      for (const call of calls) {
        step.signal.throwIfAborted();
        let result: unknown;
        if (draft.final) result = { error: 'Not executed: the app is published.' };
        else {
          step.events({ kind: 'tool.started', callId: call.id, tool: call.function.name, title: call.function.name });
          try {
            if (call.function.name === 'update_plan') {
              const updated = applyHyperAgentPlan(step.state.workPlan, JSON.parse(call.function.arguments));
              if (updated instanceof HyperAgentToolError) throw updated;
              step.state.workPlan = updated.plan;
              await checkpoint.setState({ workPlan: updated.plan });
              step.events({ kind: 'plan.updated', plan: updated.plan });
              result = hyperAgentPlanSummary(updated.plan, updated.note);
            } else {
              if (!input.previous && !step.state.workPlan && ['app_write', 'app_append'].includes(call.function.name))
                throw new HyperAgentToolError('respond', 'Call update_plan with your build plan first, then write files.');
              if (call.function.name === 'app_finish' && step.state.workPlan?.plan.some(item => ['pending', 'in_progress'].includes(item.status)))
                throw new HyperAgentToolError('respond', 'Complete or cancel the open plan steps before app_finish.');
              result = await draft.run(call, step.signal);
            }
          }
          catch (error) {
            step.signal.throwIfAborted();
            if (error instanceof HyperAgentInfrastructureError || error instanceof HyperAgentToolError && error.kind === 'fatal') throw error;
            result = { error: (error instanceof Error ? error.message : String(error)).slice(0, 2000), ...(error instanceof HyperAgentToolError && error.hint && { hint: error.hint }) };
            progress('', true, 'repair', call.function.name + ': ' + (result as { error: string }).error);
          }
        }
        outputs.push({ role: 'tool', tool_call_id: call.id, content: hyperAgentStoredResult(call.function.name, result, step.state.usage?.calibration) });
      }
      return { outputs };
    },
    ...options.profile,
  };
  let seq = 0;
  const events = (payload: HyperAgentEventPayload) => options.events?.({ ...payload, seq: ++seq, at: Date.now(), scope: { kind: 'app-build', id: input.id } });
  const model = options.model ?? createHyperAgentModel(engine, { retry: update => events({ kind: 'retry.scheduled', ...update }),
    sampled: ({ sample, milliseconds }) => { if (process.env.HYPER_AGENT_TRACE === '1') console.info('[HyperApps usage]', JSON.stringify({ buildId: input.id, usage: sample.usage, milliseconds })); } });
  progress('', false, 'generate');
  const outcome = await runHyperAgent({ profile, ctx, scope: { kind: 'app-build', id: input.id }, checkpoint, model, modelId: input.transport.model, events, signal });
  let source: string | undefined;
  try { hyperParseAppCode(draft.source()); source = draft.source(); } catch { /* An entry point is not yet complete. */ }
  return { buildId: input.id, app: draft.final ?? null, draft: source,
    requirements: draft.requirements, acknowledged: draft.acknowledged,
    canContinue: outcome.kind !== 'final',
    ...(outcome.kind !== 'final' && { incomplete: { reason: outcome.kind === 'budget' ? outcome.limit : outcome.kind === 'stopped' ? 'cancelled' : 'failed',
      ...(outcome.kind === 'failed' && { error: outcome.error }) } }) };
}

export interface HyperAppBuildContext { input: HyperAppRequest; draft: HyperAppDraft; progress: HyperAppProgress }
export interface HyperAppBuildOptions {
  checkpoint?: HyperAgentCheckpoint; draft?: HyperAppDraft; model?: HyperAgentModel;
  /** Apps quality phases can supply afterTools, phase budgets and forced tool registries here. */
  profile?: Partial<HyperAgentProfile<HyperAppBuildContext>>;
  events?(event: HyperAgentEvent): void;
}

/** Legacy transport remains a source string; buildRun exposes drafts and honest incomplete outcomes. */
export async function buildHyperApp(input: HyperAppRequest, progress: HyperAppProgress, signal: AbortSignal, engine: HyperBotsEngine, checker?: HyperAppChecker, options?: HyperAppBuildOptions) {
  const result = await buildHyperAppDetailed(input, progress, signal, engine, checker, options);
  if (!result.app) throw new Error(result.incomplete?.error ?? (result.incomplete?.reason === 'cancelled' ? 'Stopped by the owner.' : 'The app was not finished.'));
  return result.app;
}
