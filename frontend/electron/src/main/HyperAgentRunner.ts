import { performance } from 'node:perf_hooks';
import type { HyperAgentEventSink } from '@shared/HyperAgent';
import type { HyperAgentCheckpoint } from './HyperAgentCheckpoint';
import type { HyperAgentProfile } from './HyperAgentProfile';
import type { HyperAgentModel } from './HyperAgentModel';
import type { HyperAgentMessage, HyperAgentOutcome, HyperAgentRunState, HyperAgentScope } from './HyperAgentTypes';
import { hyperAgentLoop } from './HyperAgentHarness';
import { normalizeForPrompt, rewriteHyperAgentCallIds } from './HyperAgentContext';
import { hyperAgentEstimate, hyperAgentOutputCap } from './HyperAgentModel';
import { HyperAgentGuards, hyperAgentFailedOutput } from './HyperAgentGuards';
import { HYPER_AGENT_CALLS_PER_STEP } from './HyperAgentLimits';
import { HYPER_AGENT_EMPTY, HYPER_AGENT_FILTER, HYPER_AGENT_LENGTH, hyperAgentNotice, hyperAgentWrapUp } from './HyperAgentPrompts';
import { truncateHyperAgentText } from './HyperAgentOutput';
import { classifyHyperAgentError } from './HyperAgentRetry';
import { HyperAgentTokenMeter, resolveHyperAgentWindow } from './HyperAgentTokens';
import { compactHyperAgentRun } from './HyperAgentCompaction';

const OPEN_PLAN_NOTICE = 'Your plan still has open steps';

/**
 * The answer held back by the open-plan notice reaches the owner when the model only updated the plan after it.
 * After any other work the model was told to answer again in full, so its final stands alone.
 */
function withHeldDraft(items: readonly HyperAgentMessage[], final: string): string {
  let draft: string | undefined;
  for (let i = items.length - 2; i >= 0; i--) {
    const message = items[i]!;
    if (message.role === 'tool') continue;
    if (message.role === 'assistant' && message.tool_calls?.length && message.tool_calls.every(call => call.function.name === 'update_plan')) continue;
    // An empty reply that was retried, and other host notices (such as a budget warning), are not work.
    if (message.role === 'assistant' && !message.tool_calls?.length && !message.content?.trim()) continue;
    if (message.role === 'user' && message.content.includes(OPEN_PLAN_NOTICE)) {
      const held = items[i - 1];
      if (held?.role === 'assistant' && !held.tool_calls?.length) draft = held.content?.trim() || undefined;
    } else if (message.role === 'user' && message.content.startsWith('<system-update>')) continue;
    break;
  }
  const answer = final.trim();
  if (!draft || answer.includes(draft)) return final;
  if (!answer || draft.includes(answer)) return draft;
  return draft + '\n\n' + answer;
}

/** A checkpoint-driven loop shared by goal profiles; tools and approval policy stay with the profile. */
export async function runHyperAgent<C>(input: {
  profile: HyperAgentProfile<C>; ctx: C; scope: HyperAgentScope; checkpoint: HyperAgentCheckpoint;
  model: HyperAgentModel; modelId: string; events?: HyperAgentEventSink; signal: AbortSignal;
}): Promise<HyperAgentOutcome> {
  const { profile, ctx, checkpoint, model, modelId, signal } = input;
  const state = checkpoint.state(), budget = profile.budgets(ctx);
  const emit: HyperAgentEventSink = event => { try { input.events?.(event); } catch { /* a detached listener must never interrupt a tool checkpoint */ } };
  const queue = (key: string, text: string) => {
    if (!state.injections.some(item => item.kind === 'notice' && item.key === key)) state.injections.push({ kind: 'notice', key, text });
  };
  const wrap = (reason: NonNullable<HyperAgentRunState['wrapUp']>) => {
    if (state.wrapUp) return;
    state.wrapUp = reason; queue('wrap-up', hyperAgentWrapUp(profile.id === 'hyper-apps'));
  };
  const guards = new HyperAgentGuards(state.guards, n => state.injections.push(n), wrap);
  const meter = new HyperAgentTokenMeter(state.usage, resolveHyperAgentWindow(modelId, undefined, profile.id === 'hyper-apps' ? 150000 : 240000));
  let outcome: HyperAgentOutcome | undefined, filters = 0, resolvedWindow = false, overflowStep = -1, thoughtSeq = 0;
  const compact = async (reason: 'auto' | 'overflow') => {
    if (state.compactions >= budget.maxCompactions) { wrap('context'); return; }
    await checkpoint.setState(state);
    const result = await compactHyperAgentRun({ checkpoint, profile, ctx, model, modelId, meter, reason, signal });
    if (result.ok) {
      state.compactions++; state.inputTokens += result.inputTokens; state.activeMs += result.activeMs;
      state.usage = meter.snapshot();
      await checkpoint.setState(state);
      emit({ kind: 'context.compacted', beforeTokens: result.before, afterTokens: result.after, reason });
      if (state.compactions >= budget.maxCompactions) wrap('context');
    } else wrap('context');
  };
  const finish = (value: HyperAgentOutcome) => { outcome = value; };
  emit({ kind: 'run.started', maxSteps: budget.steps, resumed: state.resumeAttempts > 0 });
  try {
    await hyperAgentLoop(async () => {
      const before = await profile.beforePass?.(ctx, state);
      if (before) { finish(before); return; }
      signal.throwIfAborted();
      const items = checkpoint.items(), last = items.at(-1);
      // Find the newest assistant batch even when a restart saved only some of its outputs.
      let batchIndex = items.length - 1;
      while (batchIndex >= 0 && items[batchIndex]!.role === 'tool') batchIndex--;
      const batch = items[batchIndex];
      if (batch?.role === 'assistant' && batch.tool_calls?.length) {
        const prior = new Set(items.slice(batchIndex + 1).filter(m => m.role === 'tool').map(m => m.tool_call_id));
        const pending = batch.tool_calls.filter(call => !prior.has(call.id));
        if (pending.length) {
          const wrapping = !!state.wrapUp, allowed = [], pre = new Map<string, HyperAgentMessage>();
          let argumentChars = 0;
          for (const call of pending) {
            const index = batch.tool_calls.findIndex(c => c.id === call.id);
            argumentChars += call.function.arguments.length;
            let error: string | undefined;
            if (index >= Math.min(budget.callsPerStep, HYPER_AGENT_CALLS_PER_STEP)) error = 'Not executed: at most 16 tool calls run per step. Reissue remaining calls.';
            else if (batch.incomplete?.includes(call.id) || call.function.arguments.length > (profile.maxArgs ?? 65536) || argumentChars > 1100000) error = 'The tool call was not executed because its input was incomplete or exceeded the output budget. Break large payloads into smaller complete tool calls and reissue it. Input excerpt: ' + call.function.arguments.slice(0, 2048);
            else if (wrapping && call.function.name !== profile.endsTurnTool) error = 'Tools are disabled on the last step.';
            if (error) pre.set(call.id, { role: 'tool', tool_call_id: call.id, content: JSON.stringify({ error }) });
            else allowed.push(call);
          }
          const started = performance.now(), phase = profile.phase?.(ctx);
          const completedCalls = new Set<string>();
          const dispatchEvents: HyperAgentEventSink = event => {
            if (event.kind === 'tool.completed') completedCalls.add(event.callId);
            emit(event);
          };
          const dispatched = allowed.length ? await profile.dispatch(allowed, ctx, { wrapUp: wrapping, signal, events: dispatchEvents, state }) : { outputs: [] };
          signal.throwIfAborted();
          state.activeMs += performance.now() - started;
          if ('waiting' in dispatched) { await checkpoint.setState(state); finish({ kind: 'waiting', reason: dispatched.waiting }); emit({ kind: 'run.waiting', reason: dispatched.waiting }); return; }
          const returned = new Map(dispatched.outputs.filter((m): m is Extract<HyperAgentMessage, { role: 'tool' }> => m.role === 'tool').map(m => [m.tool_call_id, m]));
          const outputs: HyperAgentMessage[] = pending.map(call => pre.get(call.id) ?? returned.get(call.id) ?? {
            role: 'tool', tool_call_id: call.id, content: '{"error":"The tool did not return a result; it was not retried."}',
          });
          guards.afterTools(pending, outputs, profile.stateToken(ctx));
          if (pending.some(call => call.function.name !== 'update_plan')) state.toolSteps = (state.toolSteps ?? 0) + 1;
          // After a batch where every call failed the model is deciding whether to report the failure; a plan nudge
          // there pushed another attempt at the same call.
          const allFailed = outputs.every(m => m.role === 'tool' && hyperAgentFailedOutput(m.content));
          if ((state.toolSteps ?? 0) >= 3 && !state.workPlan && !state.planReminder && !allFailed) {
            state.planReminder = true; queue('plan-reminder', 'This task has several steps. Call update_plan with your plan in your next step, together with the work you do next.');
          }
          if (phase) {
            state.phases ??= {}; const count = state.phases[phase.id] ??= { steps: 0, calls: 0, activeMs: 0, inputTokens: 0 };
            count.calls += allowed.length; count.activeMs += performance.now() - started;
          }
          await checkpoint.append(outputs, state);
          for (const call of pending) {
            if (completedCalls.has(call.id)) continue;
            const output = outputs.find(m => m.role === 'tool' && m.tool_call_id === call.id) as Extract<HyperAgentMessage, { role: 'tool' }>;
            emit({ kind: 'tool.completed', callId: call.id, ok: !hyperAgentFailedOutput(output.content), step: state.steps });
          }
          const meteredModel: HyperAgentModel = { sample: model.sample.bind(model), limits: model.limits?.bind(model), sideTurn: async (request, sideSignal) => {
            const started = performance.now(), sample = await model.sideTurn(request, sideSignal);
            state.activeMs += sample.activeMs ?? performance.now() - started;
            state.inputTokens += sample.usage?.input ?? meter.current(hyperAgentEstimate(request));
            await checkpoint.setState(state); return sample;
          } };
          const after = await profile.afterTools?.(ctx, { calls: pending, outputs, view: checkpoint.view(), model: meteredModel, signal });
          if (after?.view) await checkpoint.compacted({ throughIndex: checkpoint.items().length, replacement: after.view, summary: '' });
          if (after?.append?.length) await checkpoint.append(after.append);
          if (after?.wrapUp) { wrap(after.wrapUp); if (after.note) queue('profile-stall', after.note); await checkpoint.setState(state); }
          if (profile.finished?.(ctx)) { finish({ kind: 'final', text: profile.finalText?.(ctx) ?? '' }); return; }
          if (wrapping) { finish({ kind: 'budget', limit: state.wrapUp!, text: batch.content || profile.report(ctx, state) }); return; }
          return true;
        }
      }
      if (last?.role === 'assistant' && !last.tool_calls?.length && !state.injections.length) {
        if (state.wrapUp) { finish({ kind: 'budget', limit: state.wrapUp, text: last.content || profile.report(ctx, state) }); return; }
        const open = state.workPlan?.plan.filter(item => ['pending', 'in_progress'].includes(item.status));
        if (open?.length && !state.openPlanNoticed && state.stopBlocks < budget.stopBlocks) {
          state.openPlanNoticed = true; state.stopBlocks++;
          queue('open-plan', OPEN_PLAN_NOTICE + ': ' + open.map(item => item.step).join('; ') + '. Your last message was not shown to the owner. Finish the steps, or cancel them with a reason, before your final answer.'
            + (profile.id === 'hyper-apps' ? '' : ' If you only update the plan, the host shows that message together with your final answer, so do not repeat it. If you do more work, give your full answer again at the end.'));
          await checkpoint.setState(state); return true;
        }
        const stop = await profile.onStop(ctx, state, last.content ?? '');
        if (stop.accept) { finish({ kind: 'final', text: withHeldDraft(items, last.content ?? '') }); return; }
        if (state.stopBlocks >= budget.stopBlocks) { finish({ kind: 'failed', error: profile.report(ctx, state) }); return; }
        state.stopBlocks++; state.injections.push(stop.update); await checkpoint.setState(state); return true;
      }
      if (state.steps >= budget.steps) wrap('steps');
      if (state.activeMs >= budget.activeMs) wrap('time');
      if (state.inputTokens >= budget.inputTokens) wrap('tokens');
      const phase = profile.phase?.(ctx);
      if (phase) {
        state.phases ??= {}; const count = state.phases[phase.id] ??= { steps: 0, calls: 0, activeMs: 0, inputTokens: 0 };
        const limit = phase.budgets;
        if (limit.steps !== undefined && count.steps >= limit.steps || limit.calls !== undefined && count.calls >= limit.calls) wrap('steps');
        if (limit.activeMs !== undefined && count.activeMs >= limit.activeMs) wrap('time');
        if (limit.inputTokens !== undefined && count.inputTokens >= limit.inputTokens) wrap('tokens');
      }
      if (!state.warned.steps && state.steps >= budget.steps * 0.8) { state.warned.steps = true; queue('steps-warning', `You have used ${state.steps} of ${budget.steps} steps. Finish current work and avoid new side work.`); }
      if (!state.warned.tokens && state.inputTokens >= budget.inputTokens * 0.8) { state.warned.tokens = true; queue('tokens-warning', `You have used ${state.inputTokens} of ${budget.inputTokens} input tokens. Finish current work and report what remains.`); }
      if (!resolvedWindow) {
        const limits = await model.limits?.(modelId);
        if (limits) meter.setWindow(resolveHyperAgentWindow(modelId, limits, profile.id === 'hyper-apps' ? 150000 : 240000));
        resolvedWindow = true;
      }
      const beforeSystem = await profile.system(ctx, state), beforeTools = await profile.tools(ctx, state);
      if (meter.status(meter.estimateRequest(beforeSystem, beforeTools, profile.projectView?.(ctx, checkpoint.view()) ?? checkpoint.view())).due) await compact('auto');
      if (meter.status(meter.estimateRequest(beforeSystem, beforeTools, profile.projectView?.(ctx, checkpoint.view()) ?? checkpoint.view())).over) {
        wrap('context'); finish({ kind: 'budget', limit: 'context', text: profile.report(ctx, state) }); return;
      }
      // Only this branch drains notices: all pending calls already have their outputs.
      const injections = state.injections.splice(0), messages: HyperAgentMessage[] = [];
      const notices = injections.filter(n => n.kind === 'notice');
      if (notices.length) messages.push({ role: 'user', content: notices.map(n => hyperAgentNotice(n.text)).join('\n\n') });
      for (const n of injections) if (n.kind === 'owner-note') messages.push({ role: 'user', content: `[Owner note on the declined call "${n.title}"]: ${n.text}` });
      await checkpoint.append(messages, state);
      const view = checkpoint.view(), system = await profile.system(ctx, state), tools = await profile.tools(ctx, state);
      const projected = normalizeForPrompt((profile.projectView?.(ctx, view) ?? view).map((m, i) => i === 0 && m.role === 'system' ? { role: 'system', content: system } : m), modelId);
      const request = { model: modelId, messages: projected, tools };
      const estimate = meter.estimateRequest(system, tools, projected);
      if (meter.status(estimate).over) {
        if (state.wrapUp) { finish({ kind: 'budget', limit: 'context', text: profile.report(ctx, state) }); return; }
        wrap('context'); await checkpoint.setState(state); return true;
      }
      const stepNumber = state.steps + 1;
      const thoughtId = `thought-${stepNumber}-${++thoughtSeq}`;
      emit({ kind: 'step.started', step: stepNumber, maxSteps: budget.steps, inputTokens: state.inputTokens, tokenBudget: budget.inputTokens });
      emit({ kind: 'thought.started', step: stepNumber, thoughtId });
      const started = performance.now();
      let streamedThought = '';
      const onThoughtDelta = (text: string) => {
        if (!text) return;
        streamedThought += text;
        emit({ kind: 'thought.delta', step: stepNumber, thoughtId, text });
      };
      let sample;
      try {
        sample = await model.sample({ ...request, toolChoice: filters ? 'auto' : profile.toolChoice(state.wrapUp ? 'wrapUp' : 'normal', ctx), maxOutputTokens: profile.outputTokens ?? hyperAgentOutputCap(estimate),
          reasoning: true, stream: profile.id === 'hyper-bot', timeoutMs: profile.timeoutMs ?? (profile.id === 'hyper-apps' ? 900000 : 300000), onThoughtDelta }, signal);
      } catch (error) {
        emit({ kind: 'thought.completed', step: stepNumber, thoughtId, text: streamedThought.trim(), durationMs: Math.max(0, Math.round(performance.now() - started)) });
        signal.throwIfAborted();
        const category = classifyHyperAgentError(error);
        if (category.kind === 'overflow') {
          state.activeMs += performance.now() - started;
          if (state.wrapUp) { finish({ kind: 'budget', limit: 'context', text: profile.report(ctx, state) }); return; }
          if (category.window) meter.setWindow({ ...meter.limits(), contextWindow: category.window });
          if (overflowStep === state.steps) wrap('context');
          else { overflowStep = state.steps; await compact('overflow'); }
          await checkpoint.setState(state); return true;
        }
        throw error;
      }
      signal.throwIfAborted();
      const reportedInput = sample.usage?.input;
      const activeMs = sample.activeMs ?? performance.now() - started, tokens = reportedInput !== undefined && Number.isFinite(reportedInput) && reportedInput >= 0 ? reportedInput : meter.current(estimate);
      const reasoningSummary = (sample.thought ?? streamedThought).trim();
      const commentary = sample.message.tool_calls?.length ? (sample.message.content ?? '').trim() : '';
      const thoughtText = reasoningSummary && commentary && reasoningSummary !== commentary
        ? `${reasoningSummary}\n\n${commentary}`
        : (reasoningSummary || commentary);
      emit({ kind: 'thought.completed', step: stepNumber, thoughtId, text: thoughtText, durationMs: Math.max(0, Math.round(activeMs)) });
      if (commentary) emit({ kind: 'note', text: commentary });
      meter.record(sample.usage?.input, estimate); state.usage = meter.snapshot();
      state.activeMs += activeMs; state.inputTokens += Math.ceil(tokens);
      if (phase) { const count = state.phases![phase.id]!; count.activeMs += activeMs; count.inputTokens += Math.ceil(tokens); }
      if (sample.finish === 'content_filter') {
        if (++filters > 1) { finish({ kind: 'failed', error: "The model's content filter blocked the response." }); return; }
        queue('filter', HYPER_AGENT_FILTER); await checkpoint.setState(state); emit({ kind: 'guard', guard: 'filter' }); return true;
      }
      const assistant = rewriteHyperAgentCallIds(sample.message, items);
      const incomplete = (assistant.tool_calls ?? []).filter((call, i) => sample.finish === 'length' || call.function.arguments.length > (profile.maxArgs ?? 65536) || sample.incomplete.includes(sample.message.tool_calls![i]!.id)).map(c => c.id);
      const clean: HyperAgentMessage = { ...assistant, content: assistant.content ? truncateHyperAgentText(assistant.content, 20000) : null, ...(incomplete.length && { incomplete }), ...(sample.reasoning && { reasoning: sample.reasoning }) };
      if (sample.finish === 'length') {
        if (++state.guards.length > 2) {
          await checkpoint.append([clean, ...(clean.role === 'assistant' ? clean.tool_calls ?? [] : []).map(call => ({ role: 'tool' as const, tool_call_id: call.id, content: '{"error":"Not executed: the model output was cut off repeatedly."}' }))], state);
          finish({ kind: 'failed', error: 'The model output was cut off repeatedly.' }); return;
        }
        queue('length', HYPER_AGENT_LENGTH + (profile.id === 'hyper-apps' && state.guards.length === 2 ? ' Write at most 8 KB per call: app_write the first part, then app_append the rest.' : ''));
        emit({ kind: 'guard', guard: 'length' });
      } else state.guards.length = 0;
      if (sample.finish === 'empty' && !state.wrapUp) {
        if (++state.guards.empty > 2) { finish({ kind: 'failed', error: 'The model repeatedly returned no visible output.' }); return; }
        queue('empty', HYPER_AGENT_EMPTY); emit({ kind: 'guard', guard: 'empty' });
      } else state.guards.empty = 0;
      if (!['length', 'empty'].includes(sample.finish)) { state.steps++; if (phase) state.phases![phase.id]!.steps++; }
      await checkpoint.append([clean], state);
      return true;
    }, signal);
  } catch (error) {
    finish(signal.aborted ? { kind: 'stopped' } : { kind: 'failed', error: error instanceof Error ? error.message : String(error) });
  }
  outcome ??= { kind: 'stopped' };
  await checkpoint.setState(state);
  emit({ kind: 'run.finished', outcome: outcome.kind, ...(outcome.kind === 'failed' && { error: outcome.error }) });
  return outcome;
}
