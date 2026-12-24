import { expect, it, vi } from 'vitest';
import { runHyperAgent } from './HyperAgentRunner';
import { HyperAgentMemoryCheckpoint, hyperAgentInitialState } from './HyperAgentCheckpoint';
import type { HyperAgentModel, HyperAgentSample, HyperAgentSampleInput } from './HyperAgentModel';
import { hyperAgentEstimate } from './HyperAgentModel';
import type { HyperAgentProfile } from './HyperAgentProfile';
import type { HyperAgentMessage } from './HyperAgentTypes';
import type { HyperBotsToolCall } from './HyperBotsStore';

const call = (id: string, name = 'read'): HyperBotsToolCall => ({ id, type: 'function', function: { name, arguments: '{}' } });
const tools = (calls: HyperBotsToolCall[]): HyperAgentSample => ({ message: { role: 'assistant', content: null, tool_calls: calls }, finish: 'tool_calls', incomplete: [] });
const say = (content = 'Finished'): HyperAgentSample => ({ message: { role: 'assistant', content }, finish: 'stop', incomplete: [] });
function fixture(script: (request: HyperAgentSampleInput, n: number) => HyperAgentSample, options: {
  apps?: boolean; steps?: number; seed?: HyperAgentMessage[]; injections?: boolean;
} = {}) {
  const initial = hyperAgentInitialState();
  if (options.injections) initial.injections.push({ kind: 'notice', key: 'restart', text: 'Resume recorded work' });
  const checkpoint = new HyperAgentMemoryCheckpoint(options.seed ?? [{ role: 'system', content: 'System' }, { role: 'user', content: 'Owner task' }], initial);
  let turn = 0;
  const sample = vi.fn(async (request: HyperAgentSampleInput) => script(request, ++turn));
  const model: HyperAgentModel = { sample, sideTurn: sample };
  const dispatched: HyperBotsToolCall[] = [], ctx = { finished: false };
  const profile: HyperAgentProfile<typeof ctx> = {
    id: options.apps ? 'hyper-apps' : 'hyper-bot',
    budgets: () => ({ steps: options.steps ?? 10, callsPerStep: 16, activeMs: 1000000, inputTokens: 1000000, maxCompactions: 2, stopBlocks: 2 }),
    system: async () => 'System', tools: async () => [{ type: 'function', function: { name: 'read', description: 'Read', parameters: {} } }],
    toolChoice: kind => kind === 'wrapUp' ? options.apps ? 'auto' : 'none' : 'auto', endsTurnTool: options.apps ? 'app_finish' : undefined,
    dispatch: async calls => { dispatched.push(...calls); return { outputs: calls.map(c => ({ role: 'tool', tool_call_id: c.id, content: '{"ok":true}' })) }; },
    stateToken: () => 'unchanged', onStop: async () => ({ accept: true }), report: () => 'Recorded work remains.', finished: () => ctx.finished,
  };
  const events = vi.fn();
  const run = (signal = new AbortController().signal) => runHyperAgent({ profile, ctx, scope: { kind: 'app-build', id: 'build' }, checkpoint, model, modelId: 'm', events, signal });
  return { checkpoint, profile, model, sample, dispatched, run, events, ctx };
}

it('continues after tools and accepts text only through the verifier', async () => {
  const f = fixture((_r, n) => n === 1 ? tools([call('a')]) : say());
  expect(await f.run()).toEqual({ kind: 'final', text: 'Finished' });
  expect(f.dispatched.map(c => c.id)).toEqual(['a']); expect(f.checkpoint.state().steps).toBe(2);
});

it('answers excess calls and rewrites reused identities across steps and within a batch', async () => {
  const f = fixture((_r, n) => n === 1 ? tools(Array.from({ length: 17 }, (_, index) => ({ ...call('same'), function: { name: 'read', arguments: JSON.stringify({ index }) } }))) : n === 2 ? tools([call('same')]) : say());
  await f.run();
  const assistants = f.checkpoint.items().filter(m => m.role === 'assistant').flatMap(m => m.tool_calls ?? []);
  expect(new Set(assistants.map(c => c.id)).size).toBe(18);
  expect(f.dispatched).toHaveLength(17);
  expect(f.checkpoint.items().filter(m => m.role === 'tool').map(m => m.content).filter(text => text.includes('at most 16'))).toHaveLength(1);
});

it.each(['restart', 'budget', 'owner-note'])('dispatches pending calls before a queued %s notice', async kind => {
  const f = fixture(() => say(), { seed: [{ role: 'system', content: 'System' }, { role: 'user', content: 'Owner task' }, { role: 'assistant', content: null, tool_calls: [call('approved')] }], injections: true });
  const state = f.checkpoint.state();
  if (kind === 'owner-note') state.injections = [{ kind: 'owner-note', title: 'write', text: 'Owner direction' }];
  await f.checkpoint.setState(state);
  await f.run();
  const sent = f.sample.mock.calls[0]![0].messages;
  expect(sent[2]).toMatchObject({ role: 'assistant' }); expect(sent[3]).toMatchObject({ role: 'tool', tool_call_id: 'approved' });
  expect(sent[4]).toMatchObject({ role: 'user' }); expect(f.dispatched).toHaveLength(1);
});

it.each([false, true])('wraps with the same tool schemas and refuses ineligible last-step calls (apps=%s)', async apps => {
  const f = fixture((_r, n) => n === 1 ? tools([call('a')]) : tools([call('b', 'write')]), { apps, steps: 1 });
  expect(await f.run()).toMatchObject({ kind: 'budget', limit: 'steps', text: 'Recorded work remains.' });
  expect(f.dispatched.map(c => c.id)).toEqual(['a']);
  expect(f.sample.mock.calls[1]![0].toolChoice).toBe(apps ? 'auto' : 'none');
  expect(f.sample.mock.calls.map(([r]) => JSON.stringify(r.tools))).toEqual(Array(2).fill(JSON.stringify(f.sample.mock.calls[0]![0].tools)));
});

it('uses the profile report when the wrap-up response is empty', async () => {
  const f = fixture((_r, n) => n === 1 ? tools([call('a')]) : { ...say(''), finish: 'empty' }, { steps: 1 });
  expect(await f.run()).toMatchObject({ kind: 'budget', text: 'Recorded work remains.' }); expect(f.sample).toHaveBeenCalledTimes(2);
});

it.each(['length', 'empty'] as const)('continues %s twice, then fails without counting continuation samples as steps', async finish => {
  const f = fixture(() => ({ ...say(''), finish }));
  expect(await f.run()).toMatchObject({ kind: 'failed' });
  expect(f.sample).toHaveBeenCalledTimes(3); expect(f.checkpoint.state().steps).toBe(0);
});

it('quarantines truncated tool inputs and sends one matching output for each', async () => {
  const f = fixture((_r, n) => n === 1 ? { ...tools([call('cut')]), finish: 'length', incomplete: ['cut'] } : say());
  await f.run(); expect(f.dispatched).toHaveLength(0);
  expect(f.checkpoint.items().find(m => m.role === 'tool')).toMatchObject({ tool_call_id: 'cut', content: expect.stringContaining('input was incomplete') });
});

it('resamples a filtered response once, without executing its calls or counting a step', async () => {
  const f = fixture((_r, n) => n === 1 ? { ...tools([call('blocked')]), finish: 'content_filter' } : say());
  expect(await f.run()).toMatchObject({ kind: 'final' }); expect(f.dispatched).toHaveLength(0); expect(f.checkpoint.state().steps).toBe(1);
  const g = fixture(() => ({ ...say(), finish: 'content_filter' }));
  expect(await g.run()).toMatchObject({ kind: 'failed' }); expect(g.sample).toHaveBeenCalledTimes(2);
});

it('bounds verifier blocks and never treats a proposal as completed work', async () => {
  const f = fixture(() => say('proposal'));
  f.profile.onStop = async () => ({ accept: false, update: { kind: 'notice', key: 'unfinished', text: 'Complete the work' } });
  expect(await f.run()).toMatchObject({ kind: 'failed' }); expect(f.sample).toHaveBeenCalledTimes(3);
});

it('runs afterTools only after all outputs, supports a fresh sideTurn and keeps the durable history intact', async () => {
  const f = fixture((_r, n) => n === 1 ? tools([call('a'), call('b')]) : say());
  f.profile.afterTools = async (_ctx, step) => {
    expect(step.view.slice(-2).map(m => m.role)).toEqual(['tool', 'tool']);
    await step.model.sideTurn({ model: 'reviewer', messages: [{ role: 'user', content: 'Review' }], tools: [], toolChoice: 'none', maxOutputTokens: 4000, reasoning: true, stream: false }, step.signal);
    return { view: step.view.map(m => m.role === 'user' ? { ...m, content: 'model-only projection' } : m) };
  };
  await f.run(); expect(f.checkpoint.items()[1]!.content).toBe('Owner task'); expect(f.checkpoint.view()[1]!.content).toBe('model-only projection');
});

it('returns stopped on abort and supports independent phase step budgets', async () => {
  const f = fixture(() => tools([call(crypto.randomUUID())]));
  f.profile.phase = () => ({ id: 'quick-edit', budgets: { steps: 1, calls: 2 } });
  expect(await f.run()).toMatchObject({ kind: 'budget', limit: 'steps' }); expect(f.checkpoint.state().phases?.['quick-edit'].steps).toBe(2);
  const abort = new AbortController(); abort.abort(); expect(await fixture(() => say()).run(abort.signal)).toEqual({ kind: 'stopped' });
});

it('reminds about a missing plan once and checks an open plan once before accepting a final', async () => {
  const f = fixture((_r, n) => n <= 4 ? tools([{ ...call('c' + n), function: { name: 'read', arguments: JSON.stringify({ page: n }) } }]) : say());
  await f.run();
  expect(f.checkpoint.items().filter(m => m.role === 'user' && m.content.includes('This task has several steps'))).toHaveLength(1);
  const g = fixture(() => say());
  await g.checkpoint.setState({ workPlan: { updatedAt: new Date().toISOString(), plan: [{ step: 'Read', status: 'in_progress' }] } });
  expect(await g.run()).toMatchObject({ kind: 'final' }); expect(g.sample).toHaveBeenCalledTimes(2);
  expect(g.checkpoint.items().filter(m => m.role === 'user' && m.content.includes('still has open steps'))).toHaveLength(1);
});

it('never sends an over-cap request when compaction cannot leave safe room', async () => {
  const f = fixture(() => say(), { seed: [{ role: 'system', content: 'System' }, { role: 'user', content: 'owner words '.repeat(10000) }] });
  f.model.limits = async () => ({ contextWindow: 4096, maxOutputTokens: 1024 });
  expect(await f.run()).toMatchObject({ kind: 'budget', limit: 'context' });
  expect(f.sample.mock.calls.every(([request]) => request.toolChoice === 'none' && hyperAgentEstimate(request) * 1.2 < 4096 * 0.95)).toBe(true);
  expect(f.checkpoint.items()[1]!.content).toContain('owner words');
});

it('emits structured thought events with reasoning summary, intermediate commentary, and duration', async () => {
  const f = fixture((request, n) => {
    if (n === 1) {
      request.onThoughtDelta?.('Checking ');
      request.onThoughtDelta?.('budget.xlsx');
      return {
        message: { role: 'assistant', content: 'Reading budget.xlsx first.', tool_calls: [call('c1')] },
        finish: 'tool_calls',
        incomplete: [],
        thought: 'Checking budget.xlsx',
        activeMs: 420,
      };
    }
    return { ...say('Final answer'), thought: 'Synthesizing findings.', activeMs: 180 };
  });
  expect(await f.run()).toEqual({ kind: 'final', text: 'Final answer' });
  const emitted = f.events.mock.calls.map(([ev]) => ev);
  const started = emitted.filter(e => e.kind === 'thought.started');
  const deltas = emitted.filter(e => e.kind === 'thought.delta');
  const completed = emitted.filter(e => e.kind === 'thought.completed');
  expect(started).toHaveLength(2);
  expect(deltas.map(d => d.text)).toEqual(['Checking ', 'budget.xlsx']);
  expect(completed[0]).toMatchObject({
    kind: 'thought.completed',
    step: 1,
    thoughtId: started[0]!.thoughtId,
    text: 'Checking budget.xlsx\n\nReading budget.xlsx first.',
    durationMs: 420,
  });
  expect(completed[1]).toMatchObject({
    kind: 'thought.completed',
    step: 2,
    thoughtId: started[1]!.thoughtId,
    text: 'Synthesizing findings.',
    durationMs: 180,
  });
  expect(emitted.filter(e => e.kind === 'note').map(e => e.text)).toContain('Reading budget.xlsx first.');
});

it('closes thought.started cleanly on sample error and avoids duplicate tool.completed events', async () => {
  const f = fixture((_r, n) => n === 1 ? tools([call('t1')]) : say());
  f.profile.dispatch = async (calls, _ctx, step) => {
    for (const c of calls) {
      step.events({ kind: 'tool.started', callId: c.id, tool: c.function.name, title: 'Read file', target: 'notes.md' });
      step.events({ kind: 'tool.completed', callId: c.id, ok: true, target: 'notes.md', durationMs: 35 });
    }
    return { outputs: calls.map(c => ({ role: 'tool', tool_call_id: c.id, content: '{"ok":true}' })) };
  };
  expect(await f.run()).toEqual({ kind: 'final', text: 'Finished' });
  const toolDone = f.events.mock.calls.map(([e]) => e).filter(e => e.kind === 'tool.completed');
  expect(toolDone).toHaveLength(1);
  expect(toolDone[0]).toMatchObject({ callId: 't1', ok: true, target: 'notes.md', durationMs: 35 });

  const failing = fixture(() => { throw new Error('network down'); });
  expect(await failing.run()).toMatchObject({ kind: 'failed', error: 'network down' });
  const failEvents = failing.events.mock.calls.map(([e]) => e);
  expect(failEvents.filter(e => e.kind === 'thought.started')).toHaveLength(1);
  expect(failEvents.filter(e => e.kind === 'thought.completed')).toHaveLength(1);
});

it('streams model calls with onThoughtDelta without wiring onDelta to spam note events for the final answer', async () => {
  const seenRequests: HyperAgentSampleInput[] = [];
  const f = fixture(request => {
    seenRequests.push(request);
    request.onThoughtDelta?.('Analyzing ');
    request.onThoughtDelta?.('totals.');
    request.onDelta?.('Final ');
    request.onDelta?.('answer');
    return { ...say('Final answer'), thought: 'Analyzing totals.' };
  });
  expect(await f.run()).toEqual({ kind: 'final', text: 'Final answer' });
  expect(seenRequests[0]!.stream).toBe(true);
  expect(seenRequests[0]!.onThoughtDelta).toBeTypeOf('function');
  expect(seenRequests[0]!.onDelta).toBeUndefined();
  const emitted = f.events.mock.calls.map(([ev]) => ev);
  expect(emitted.filter(e => e.kind === 'thought.delta').map(e => e.text)).toEqual(['Analyzing ', 'totals.']);
  expect(emitted.filter(e => e.kind === 'note')).toHaveLength(0);
});

// Replays ledger N8: a text answer held back by the open-plan notice never reached the owner, and the model was not told.
it('tells the model its held answer was not shown, then posts it when only the plan changed after it', async () => {
  const plan = (id: string) => ({ ...call(id, 'update_plan'), function: { name: 'update_plan', arguments: '{"plan":[{"step":"Report blocker","status":"completed"}]}' } });
  const f = fixture((_r, n) => n === 1 ? say('The rewrite of letter.docx failed: the layout check rejected it.') : n === 2 ? tools([plan('p1')]) : say('I have reported the blocker.'));
  await f.checkpoint.setState({ workPlan: { updatedAt: new Date().toISOString(), plan: [{ step: 'Report blocker', status: 'in_progress' }] } });
  expect(await f.run()).toEqual({ kind: 'final', text: 'The rewrite of letter.docx failed: the layout check rejected it.\n\nI have reported the blocker.' });
  const notice = f.checkpoint.items().find(m => m.role === 'user' && m.content.includes('still has open steps'));
  expect(notice?.content).toContain('Your last message was not shown to the owner');

  const again = fixture((_r, n) => n === 1 ? say('Draft report') : n === 2 ? tools([plan('p1')]) : say('Final report.\n\nDraft report'));
  await again.checkpoint.setState({ workPlan: { updatedAt: new Date().toISOString(), plan: [{ step: 'Report', status: 'in_progress' }] } });
  expect(await again.run()).toEqual({ kind: 'final', text: 'Final report.\n\nDraft report' });
});

it('does not post the held answer when the model did more work after it', async () => {
  const f = fixture((_r, n) => n === 1 ? say('Stale draft') : n === 2 ? tools([call('inspect')]) : say('Checked again: all fine.'));
  await f.checkpoint.setState({ workPlan: { updatedAt: new Date().toISOString(), plan: [{ step: 'Inspect', status: 'pending' }] } });
  expect(await f.run()).toEqual({ kind: 'final', text: 'Checked again: all fine.' });
  expect(f.dispatched.map(c => c.id)).toEqual(['inspect']);
});

it('keeps the apps open-plan notice free of the bot draft instructions', async () => {
  const f = fixture(() => say('prose'), { apps: true });
  f.profile.onStop = async () => ({ accept: false, update: { kind: 'notice', key: 'unfinished', text: 'Complete the work' } });
  await f.checkpoint.setState({ workPlan: { updatedAt: new Date().toISOString(), plan: [{ step: 'Build', status: 'in_progress' }] } });
  await f.run();
  const notice = f.checkpoint.items().find(m => m.role === 'user' && m.content.includes('still has open steps'));
  expect(notice?.content).toContain('was not shown'); expect(notice?.content).not.toContain('the host shows that message');
});

// Replays ledger N21: the plan reminder arrived right after a failed step and pushed a retry of the same doomed call.
it('does not send the plan reminder after a step whose calls all failed', async () => {
  const f = fixture((_r, n) => n <= 3 ? tools([{ ...call('c' + n), function: { name: 'read', arguments: JSON.stringify({ page: n }) } }]) : say('The rewrite failed; I stopped there.'));
  f.profile.dispatch = async calls => ({ outputs: calls.map(c => ({ role: 'tool', tool_call_id: c.id, content: c.id === 'c3' ? '{"error":"Rewrite rejected"}' : '{"ok":true}' })) });
  expect(await f.run()).toEqual({ kind: 'final', text: 'The rewrite failed; I stopped there.' });
  expect(f.checkpoint.items().some(m => m.role === 'user' && m.content.includes('This task has several steps'))).toBe(false);
  expect(f.checkpoint.state().planReminder).toBeUndefined();
});

it('keeps the held answer across a budget warning and an empty retry after the plan update', async () => {
  const plan = (n: number) => ({ ...call('p' + n, 'update_plan'), function: { name: 'update_plan', arguments: JSON.stringify({ explanation: 'pass ' + n, plan: [{ step: 'Report', status: 'completed' }] }) } });
  // Five steps: the third plan update reaches 80% of the budget and the host adds a warning before the final.
  const f = fixture((_r, n) => n === 1 ? say('Blocked: the file is missing.') : n <= 4 ? tools([plan(n)]) : n === 5 ? { ...say(''), finish: 'empty' } : say('Reported.'), { steps: 5 });
  await f.checkpoint.setState({ workPlan: { updatedAt: new Date().toISOString(), plan: [{ step: 'Report', status: 'in_progress' }] } });
  expect(await f.run()).toEqual({ kind: 'final', text: 'Blocked: the file is missing.\n\nReported.' });
  expect(f.checkpoint.items().some(m => m.role === 'user' && m.content.includes('You have used'))).toBe(true);
});
