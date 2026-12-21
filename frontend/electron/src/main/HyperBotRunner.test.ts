import { expect, it, vi } from 'vitest';
import { HYPER_BOTS_DEFAULT_SETTINGS } from '@shared/HyperBots';
import { HyperBotsRuntime, type HyperBotsTool } from './HyperBotsRuntime';
import { HyperBotsStore } from './HyperBotsStore';
import * as runner from './HyperAgentRunner';

it('runs a bot through the shared runner and waits for its existing approval gate', async () => {
  const shared = vi.spyOn(runner, 'runHyperAgent');
  const store = new HyperBotsStore(null), effect = vi.fn(async () => ({ events: [] }));
  const tool: HyperBotsTool = { name: 'outlook_list_events', access: 'read', description: 'Read events', parameters: { type: 'object' }, parse: input => input, summarize: () => 'Read calendar', run: effect };
  let turns = 0;
  const complete = vi.fn(async () => ++turns > 1 ? { message: { role: 'assistant' as const, content: 'Your calendar is empty.' }, finishReason: 'stop' } : ({ message: { role: 'assistant' as const, content: null, tool_calls: [{ id: 'events', type: 'function' as const, function: { name: tool.name, arguments: '{}' } }] }, finishReason: 'tool_calls' }));
  const runtime = new HyperBotsRuntime({ store, engine: { complete }, tools: { get: name => name === tool.name ? tool : undefined, specs: names => names.includes(tool.name) ? [{ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } }] : [] }, defaultModel: async () => 'gpt-6.1-sol' });
  runtime.saveSettings({ ...HYPER_BOTS_DEFAULT_SETTINGS, bots: [{ id: 'scout', name: 'Scout', instructions: 'Read the calendar.', model: 'gpt-6.1-sol', tools: ['outlook_list_events'] }], rooms: [{ id: 'ops', name: 'Ops', botIds: ['scout'] }] });
  runtime.savePersonalization({ botId: 'scout', revision: runtime.personalization('scout').revision, change: { type: 'mode', mode: 'off' } });
  const posted = await runtime.post({ roomId: 'dm-scout', clientMessageId: crypto.randomUUID(), text: '@scout show my calendar' });
  await runtime.idle();
  expect(store.getRun(posted.runs[0]!.id)?.error).toBeNull();
  expect(shared).toHaveBeenCalledOnce();
  expect(complete).toHaveBeenCalledOnce(); expect(effect).not.toHaveBeenCalled();
  expect(store.listApprovals()).toHaveLength(1);
  expect(store.getRun(posted.runs[0]!.id)?.status).toBe('waiting_approval');
  runtime.decide(store.listApprovals()[0]!.id, true); await runtime.idle();
  expect(effect).toHaveBeenCalledOnce(); expect(complete).toHaveBeenCalledTimes(2);
  expect(store.getRun(posted.runs[0]!.id)?.status).toBe('done');
  expect(shared).toHaveBeenCalledTimes(2);
  await runtime.stop(); shared.mockRestore();
});
