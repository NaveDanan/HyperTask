import { expect, it, vi } from 'vitest';
import { buildHyperApp, buildHyperAppDetailed, HYPER_APP_THEATRE_EDIT, hyperAppPrompt } from './HyperAppProfile';
import { HyperAgentInfrastructureError } from './HyperAgentHarness';
import { HyperAppDraft } from './HyperAppTools';
import { hyperParseAppCode } from '@shared/HyperAppCode';
import type { HyperBotsEngine } from './HyperBotsEngine';
import {hyperAppReadingShelf} from '@shared/HyperAppStarters/HyperAppStarters';

const input = { id: crypto.randomUUID(), request: 'Expense tracker', linked: false, transport: { kind: 'endpoint' as const, model: 'local' } };
const signal = new AbortController().signal;
const checker = vi.fn(async () => ({ errors: [] as string[], summary: { text: 'Expense tracker' } }));
const call = (name: string, args: unknown, id = crypto.randomUUID()) => ({ id, type: 'function' as const, function: { name, arguments: JSON.stringify(name === 'app_finish' ? { requirements: [{ requirement: 'Owner workflow', status: 'met', where: 'index.html:main' }], ...(args as object) } : args) } });
const planCall = (status: 'in_progress' | 'completed' = 'in_progress') => call('update_plan', { plan: [{ step: 'Build the app', status }] });

it('keeps the system prefix static across requests, revisions and linked project data', () => {
  const previous=JSON.stringify(hyperAppReadingShelf('en-US'));
  expect(hyperAppPrompt({ ...input, locale: 'en-US' })).toBe(hyperAppPrompt({ ...input, request: 'Different workflow', previous, linked: true, locale: 'en-US' }));
  expect(hyperAppPrompt({...input,previous:'existing source',locale:'en-US'})).toBe(hyperAppPrompt({...input,previous:'other legacy source',request:'Different request',linked:true,locale:'en-US'}));
  expect(hyperAppPrompt({ ...input, request: 'Private owner words' })).not.toContain('Private owner words');
});

it('requires current hashes, exact unique edits and a clean check after the latest revision', async () => {
  const draft = new HyperAppDraft(input, checker, vi.fn());
  const written = await draft.run(call('app_write', { path: 'index.html', expectedHash: null, content: '<main>Expenses</main>' }), signal) as { hash: string };
  await expect(draft.run(call('app_write', { path: 'index.html', expectedHash: null, content: 'stale' }), signal)).rejects.toThrow('hash conflict');
  await expect(draft.run(call('app_edit', { path: 'index.html', expectedHash: written.hash, find: 'missing', replace: '' }), signal)).rejects.toThrow('exactly once');
  await expect(draft.run(call('app_finish', { name: 'Expenses', subtitle: '' }), signal)).rejects.toThrow('app_check');
  await draft.run(call('app_check', {}), signal);
  await draft.run(call('app_edit', { path: 'index.html', expectedHash: written.hash, find: 'Expenses', replace: 'My expenses' }), signal);
  await expect(draft.run(call('app_finish', { name: 'Expenses', subtitle: '' }), signal)).rejects.toThrow('app_check');
  await draft.run(call('app_check', {}), signal);
  await draft.run(call('app_finish', { name: 'Expenses', subtitle: '' }), signal);
  expect(hyperParseAppCode(draft.final!).files['index.html']).toContain('My expenses');
  const revision = new HyperAppDraft({ ...input, previous: draft.final }, checker, vi.fn());
  expect(revision.app.files).toEqual(draft.app.files);
});

it('does not publish runtime errors, invalid paths or oversized code', async () => {
  const draft = new HyperAppDraft(input, async () => ({ errors: ['runtime failure'], summary: {} }), vi.fn());
  await expect(draft.run(call('app_write', { path: '../outside.js', expectedHash: null, content: 'x' }), signal)).rejects.toThrow();
  await expect(draft.run(call('app_write', { path: 'app.js', expectedHash: null, content: 'x'.repeat(1024 * 1024) }), signal)).rejects.toThrow('quota');
  await draft.run(call('app_write', { path: 'index.html', expectedHash: null, content: '<main>Budget</main>' }), signal);
  await draft.run(call('app_check', {}), signal);
  await expect(draft.run(call('app_finish', { name: 'Budget', subtitle: '' }), signal)).rejects.toThrow('app_check');
});

it('uses the shared tool loop with image input, text extracts, repair feedback and encoded model selection', async () => {
  let turn = 0;
  const complete = vi.fn<HyperBotsEngine['complete']>(async request => {
    expect(request.model).toBe('local');
    if (!turn) {
      expect(request.messages[1]).toMatchObject({ images: ['data:image/png;base64,AQID'] });
      expect(request.messages[1].content).toContain('owner text');
    }
    const calls = [
      [call('app_finish', { name: 'Budget', subtitle: '' })],
      [planCall(), call('app_write', { path: 'index.html', expectedHash: null, content: '<main>Budget</main>' })],
      [call('app_check', {})],
      [planCall('completed'), call('app_finish', { name: 'Budget', subtitle: '' })],
    ][turn++];
    return { message: { role: 'assistant', content: null, tool_calls: calls }, finishReason: 'tool_calls' };
  });
  const progress = vi.fn();
  const source = await buildHyperApp({ ...input, uploads: [{ name: 'photo.png', data: new Uint8Array([1, 2, 3]) }, { name: 'brief.txt', data: new TextEncoder().encode('owner text') }] }, progress, signal, { complete }, checker);
  expect(hyperParseAppCode(source).name).toBe('Budget');
  expect(progress.mock.calls.some(([, repair]) => repair)).toBe(true);
  expect(complete).toHaveBeenCalledTimes(4);
});

it('bounds a model that never calls tools and stops on cancellation', async () => {
  const complete = vi.fn<HyperBotsEngine['complete']>(async () => ({ message: { role: 'assistant', content: 'proposal' }, finishReason: 'stop' }));
  await expect(buildHyperApp(input, vi.fn(), signal, { complete }, checker)).rejects.toThrow('not been published');
  expect(complete).toHaveBeenCalledTimes(3);
  const abort = new AbortController(); abort.abort();
  await expect(buildHyperApp(input, vi.fn(), abort.signal, { complete }, checker)).rejects.toThrow();
});

it('stops host infrastructure failures instead of spending the model budget on repairs', async () => {
  let turn = 0;
  const complete = vi.fn<HyperBotsEngine['complete']>(async () => ({message:{role:'assistant',content:null,tool_calls:turn++ ? [call('app_check',{})] : [planCall(), call('app_write',{path:'index.html',expectedHash:null,content:'<main>App</main>'})]},finishReason:'tool_calls'}));
  const broken = async () => { throw new HyperAgentInfrastructureError('Runtime host unavailable'); };
  await expect(buildHyperApp(input,vi.fn(),signal,{complete},broken)).rejects.toThrow('Runtime host unavailable');
  expect(complete).toHaveBeenCalledTimes(2);
});

it('stops immediately after publication, answers remaining calls and does not sample again', async () => {
  const complete = vi.fn<HyperBotsEngine['complete']>(async () => ({ message: { role: 'assistant', content: null, tool_calls: [
    planCall(),
    call('app_write', { path: 'index.html', expectedHash: null, content: '<main>App</main>' }),
    call('app_check', {}), planCall('completed'), call('app_finish', { name: 'Published', subtitle: '' }),
    call('app_write', { path: 'unrequested.js', expectedHash: null, content: 'late' }),
  ] }, finishReason: 'tool_calls' }));
  const result = await buildHyperAppDetailed(input, vi.fn(), signal, { complete }, checker);
  expect(result.canContinue).toBe(false); expect(hyperParseAppCode(result.app!).files['unrequested.js']).toBeUndefined();
  expect(complete).toHaveBeenCalledTimes(1);
});

it('keeps checked but unfinished code private on budget exhaustion and Stop', async () => {
  const complete = vi.fn<HyperBotsEngine['complete']>(async () => ({ message: { role: 'assistant', content: null, tool_calls: [
    planCall(),
    call('app_write', { path: 'index.html', expectedHash: null, content: '<main>Draft</main>' }), call('app_check', {}),
  ] }, finishReason: 'tool_calls' }));
  const result = await buildHyperAppDetailed(input, vi.fn(), signal, { complete }, checker, {
    profile: { budgets: () => ({ steps: 1, callsPerStep: 16, activeMs: 100000, inputTokens: 1000000, maxCompactions: 1, stopBlocks: 2 }) },
  });
  expect(result).toMatchObject({ app: null, incomplete: { reason: 'steps' }, canContinue: true });
  expect(hyperParseAppCode(result.draft!).files['index.html']).toContain('Draft');
  const stopped = new AbortController(); stopped.abort();
  const cancelled = await buildHyperAppDetailed({ ...input, previous: result.draft! }, vi.fn(), stopped.signal, { complete }, checker);
  expect(cancelled).toMatchObject({ app: null, draft: result.draft, incomplete: { reason: 'cancelled' }, canContinue: true });
});

it('requires a plan before a new app write, while a revision can edit without replanning', async () => {
  let turn = 0;
  const complete = vi.fn<HyperBotsEngine['complete']>(async request => {
    const calls = turn++ === 0 ? [call('app_write', { path: 'index.html', expectedHash: null, content: '<main>Wrong</main>' })]
      : [planCall(), call('app_write', { path: 'index.html', expectedHash: null, content: '<main>Good</main>' }), call('app_check', {}), planCall('completed'), call('app_finish', { name: 'Good', subtitle: '' })];
    if (turn === 2) expect(request.messages.find(m => m.role === 'tool')?.content).toContain('Call update_plan');
    return { message: { role: 'assistant', content: null, tool_calls: calls }, finishReason: 'tool_calls' };
  });
  const source = await buildHyperApp(input, vi.fn(), signal, { complete }, checker);
  expect(hyperParseAppCode(source).files['index.html']).toBe('<main>Good</main>');
  let revisionTurn = 0;
  const revision = vi.fn<HyperBotsEngine['complete']>(async request => {
    const read = request.messages.find(m => m.role === 'tool' && m.content.includes('"hash"'));
    const calls = [
      [call('app_read', { path: 'index.html' })],
      [call('app_edit', { path: 'index.html', expectedHash: read ? JSON.parse(read.content!).hash : '', find: 'Good', replace: 'Revised' })],
      [call('app_check', {})], [call('app_finish', { name: 'Revised', subtitle: '' })],
    ][revisionTurn++];
    return { message: { role: 'assistant', content: null, tool_calls: calls }, finishReason: 'tool_calls' };
  });
  const result = await buildHyperApp({ ...input, previous: source }, vi.fn(), signal, { complete: revision }, checker);
  expect(hyperParseAppCode(result).files['index.html']).toContain('Revised');
});

it('refuses to rebuild a version 3 (HyperTheatre) app before reading the model', async () => {
  const previous = JSON.stringify({ format: 'hyper-app-code', version: 3, name: 'Habits', subtitle: '', files: { 'App.tsx': 'export default function App() { return <main />; }\n' } });
  const engine = { modelLimits: vi.fn(), streamChat: vi.fn(), chat: vi.fn() } as unknown as HyperBotsEngine;
  await expect(buildHyperAppDetailed({ ...input, previous }, vi.fn(), signal, engine, checker)).rejects.toThrow(HYPER_APP_THEATRE_EDIT);
  expect(engine.modelLimits).not.toHaveBeenCalled();
});
