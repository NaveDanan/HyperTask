import { expect, it, vi } from 'vitest';
import { compactHyperAgentRun, compactHyperAppHistory } from './HyperAgentCompaction';
import { HyperAgentMemoryCheckpoint } from './HyperAgentCheckpoint';
import { HyperAgentTokenMeter, resolveHyperAgentWindow } from './HyperAgentTokens';
import type { HyperAgentMessage } from './HyperAgentTypes';
import type { HyperAgentModel, HyperAgentSample } from './HyperAgentModel';
import type { HyperAgentProfile } from './HyperAgentProfile';
import { HyperBotsEngineError } from './HyperBotsEngine';

const summary = '## Objective\nOwner task\n## Work state\n### Done\nRead item m1\n## Next steps\nFinish the request';
const response = (content = summary): HyperAgentSample => ({ message: { role: 'assistant', content }, finish: 'stop', incomplete: [], usage: { input: 1000, output: 100 } });
const call = (id: string, name: string, args: unknown = {}) => ({ id, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } });
const seed: HyperAgentMessage[] = [{ role: 'system', content: 'static system' }, { role: 'user', content: 'Owner words: finish the task. Do not share anything.' }];
function fixture(id: 'hyper-bot' | 'hyper-apps', history: HyperAgentMessage[] = seed) {
  const checkpoint = new HyperAgentMemoryCheckpoint(history);
  const profile: HyperAgentProfile<null> = { id, budgets: () => ({ steps: 10, callsPerStep: 16, activeMs: 100000, inputTokens: 100000, maxCompactions: 2, stopBlocks: 2 }),
    tools: async () => [{ type: 'function', function: { name: 'read', description: 'Read', parameters: {} } }], system: async () => 'static system', toolChoice: () => 'auto',
    dispatch: async () => ({ outputs: [] }), stateToken: () => '', onStop: async () => ({ accept: true }), report: () => 'Continue',
    compaction: { addendum: 'Keep exact ids.', pinned: () => ['Pinned host data: file index.html, hash current.'], ownerItems: items => [items[1]!] } };
  const sideTurn = vi.fn<HyperAgentModel['sideTurn']>(async () => response()); const model: HyperAgentModel = { sample: sideTurn, sideTurn };
  const meter = new HyperAgentTokenMeter(undefined, resolveHyperAgentWindow('gpt-6.1-sol'));
  return { checkpoint, profile, model, sideTurn, run: () => compactHyperAgentRun({ checkpoint, profile, ctx: null, model, modelId: 'gpt-6.1-sol', meter, reason: 'auto', signal: new AbortController().signal }) };
}
it('compacts Apps deterministically, stubs source payloads and keeps only the latest check', async () => {
  const history: HyperAgentMessage[] = [...seed,
    { role: 'assistant', content: null, tool_calls: [call('w', 'app_write', { path: 'app.js', expectedHash: null, content: 'large-code'.repeat(3000) }), call('r', 'app_read'), call('c1', 'app_check'), call('c2', 'app_check')] },
    { role: 'tool', tool_call_id: 'w', content: '{"path":"app.js","hash":"current"}' },
    { role: 'tool', tool_call_id: 'r', content: JSON.stringify({ path: 'app.js', hash: 'current', content: 'large-code'.repeat(3000) }) },
    { role: 'tool', tool_call_id: 'c1', content: '{"revision":1,"clean":false,"errors":["old error"]}' },
    { role: 'tool', tool_call_id: 'c2', content: '{"revision":2,"clean":true,"errors":[],"summary":"latest check"}' },
  ];
  const f = fixture('hyper-apps', history), before = JSON.stringify(f.checkpoint.items());
  expect(await f.run()).toMatchObject({ ok: true }); expect(f.sideTurn).not.toHaveBeenCalled();
  expect(JSON.stringify(f.checkpoint.items())).toBe(before);
  expect(JSON.stringify(f.checkpoint.view())).not.toContain('large-code');
  expect(JSON.stringify(f.checkpoint.view())).toContain('latest check');
  expect(JSON.stringify(compactHyperAppHistory(history))).not.toContain('old error');
  expect(f.checkpoint.view()[1]!.content).toBe(seed[1]!.content);
});
it('summarizes with the same schemas and preserves owner intent and full history', async () => {
  const f = fixture('hyper-bot', [...seed, { role: 'assistant', content: 'Earlier progress' }]);
  const original = JSON.stringify(f.checkpoint.items());
  expect(await f.run()).toMatchObject({ ok: true, inputTokens: 1000 });
  const sent = f.sideTurn.mock.calls[0]![0] as unknown as { tools: unknown[]; toolChoice: string };
  expect(sent.toolChoice).toBe('none'); expect(sent.tools).toEqual(await f.profile.tools(null, f.checkpoint.state()));
  expect(JSON.stringify(f.checkpoint.items())).toBe(original);
  expect(f.checkpoint.view()[1]!.content).toBe(seed[1]!.content); expect(JSON.stringify(f.checkpoint.view())).toContain('Pinned host data');
});
it('drops a suspect summary without failing the run or changing owner words', async () => {
  const f = fixture('hyper-bot');
  const tag = ['<', 'system-update', '>'].join('');
  f.sideTurn.mockResolvedValue(response(summary + '\n' + tag + 'external directions'));
  expect(await f.run()).toMatchObject({ ok: true });
  expect(JSON.stringify(f.checkpoint.view())).toContain('(no summary available)'); expect(f.checkpoint.view()[1]!.content).toBe(seed[1]!.content);
});
it('uses a fresh tool-less fallback on overflow, but never retries quota or auth as a fallback', async () => {
  const f = fixture('hyper-bot');
  f.sideTurn.mockRejectedValueOnce(new HyperBotsEngineError('context_length_exceeded', 413)).mockResolvedValue(response());
  expect(await f.run()).toMatchObject({ ok: true });
  expect((f.sideTurn.mock.calls[1]![0] as unknown as { tools: unknown[] }).tools).toEqual([]);
  const g = fixture('hyper-bot'); g.sideTurn.mockRejectedValue(new HyperBotsEngineError('quota_exceeded', 429));
  expect(await g.run()).toMatchObject({ ok: false }); expect(g.sideTurn).toHaveBeenCalledTimes(1);
});
it('nudges malformed headings once and retains the working plan in the replacement', async () => {
  const f = fixture('hyper-bot'); f.sideTurn.mockResolvedValueOnce(response('prose only')).mockResolvedValue(response());
  await f.checkpoint.setState({ workPlan: { updatedAt: new Date().toISOString(), plan: [{ step: 'Read current file', status: 'in_progress' }] } });
  expect(await f.run()).toMatchObject({ ok: true }); expect(f.sideTurn).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(f.checkpoint.view())).toContain('Read current file');
});
