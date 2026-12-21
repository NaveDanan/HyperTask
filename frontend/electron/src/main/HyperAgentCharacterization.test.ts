import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { HYPER_BOTS_DEFAULT_SETTINGS } from '@shared/HyperBots';
import { HyperBotsRuntime, type HyperBotsTool } from './HyperBotsRuntime';
import { HyperBotsStore, type HyperBotsChatMessage } from './HyperBotsStore';
import type { HyperBotsEngine } from './HyperBotsEngine';

it.each(['assistant-calls', 'tool-output', 'assistant-final'] as const)(
  'resumes the durable %s checkpoint without replaying completed work', async branch => {
    const store = new HyperBotsStore(null);
    const runTool = vi.fn(async () => ({ events: [] }));
    const tool: HyperBotsTool = { name: 'outlook_list_events', access: 'read', description: 'Read calendar',
      parameters: { type: 'object' }, parse: args => args, summarize: () => 'Read calendar', run: runTool };
    const complete = vi.fn<HyperBotsEngine['complete']>(async () => ({ message: { role: 'assistant', content: 'Finished.' }, finishReason: 'stop' }));
    const runtime = new HyperBotsRuntime({ store, engine: { complete }, defaultModel: async () => 'model', maxSteps: 3,
      tools: { get: name => name === tool.name ? tool : undefined, specs: names => names.includes(tool.name) ? [{ type: 'function',
        function: { name: tool.name, description: tool.description, parameters: tool.parameters } }] : [] } });
    runtime.saveSettings({ ...HYPER_BOTS_DEFAULT_SETTINGS,
      bots: [{ id: 'scout', name: 'Scout', instructions: 'Read calendar.', model: 'model', tools: [tool.name] }],
      rooms: [{ id: 'ops', name: 'Ops', botIds: ['scout'] }] });
    const trigger = store.addMessage({ roomId: 'ops', clientMessageId: randomUUID(), author: { kind: 'user' },
      text: 'Read my calendar.', model: null, runId: null, hop: 0 }).message;
    const call = { id: 'read-calendar', type: 'function' as const, function: { name: tool.name, arguments: '{}' } };
    const result = JSON.stringify({ source: tool.name, untrusted_data: { events: [] } });
    const transcript: HyperBotsChatMessage[] = [{ role: 'system', content: 'Read calendar.' }, { role: 'user', content: trigger.text }];
    transcript.push(branch === 'assistant-final' ? { role: 'assistant', content: 'Stored final answer.' }
      : { role: 'assistant', content: null, tool_calls: [call] });
    if (branch === 'tool-output') transcript.push({ role: 'tool', tool_call_id: call.id, content: result });
    const run = store.createRun({ roomId: 'ops', botId: 'scout', triggerMessageId: trigger.id, model: 'model', transcript });
    store.updateRun(run.id, { status: 'running', steps: 1 });
    if (branch !== 'assistant-final') {
      const { approval } = store.createApproval({ runId: run.id, roomId: 'ops', botId: 'scout', toolCallId: call.id,
        tool: tool.name, access: 'read', args: {}, summary: 'Read calendar', status: 'approved', decidedBy: 'owner' });
      if (branch === 'tool-output') {
        store.transitionApproval(approval.id, ['approved'], 'executing');
        store.transitionApproval(approval.id, ['executing'], 'done', { result });
      }
    }
    runtime.start(); await runtime.idle();
    expect(store.getRun(run.id)?.status).toBe('done');
    expect(runTool).toHaveBeenCalledTimes(branch === 'assistant-calls' ? 1 : 0);
    expect(complete).toHaveBeenCalledTimes(branch === 'assistant-final' ? 0 : 1);
    expect(store.getRun(run.id)?.transcript.filter(item => item.role === 'tool')).toHaveLength(branch === 'assistant-final' ? 0 : 1);
    expect(store.listMessages('ops').filter(message => message.runId === run.id).map(message => message.text))
      .toEqual([branch === 'assistant-final' ? 'Stored final answer.' : 'Finished.']);
    runtime.start(); await runtime.idle();
    expect(store.listMessages('ops').filter(message => message.runId === run.id)).toHaveLength(1);
  },
);
