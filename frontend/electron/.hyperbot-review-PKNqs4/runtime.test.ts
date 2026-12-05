import { randomUUID } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { HYPER_BOTS_DEFAULT_SETTINGS, type HyperBotsPermissionLevel, type HyperBotsSettings, type HyperBotsToolName } from '@shared/HyperBots';
import { HYPER_BOTS_CORE_LOADER } from '@shared/HyperBotsCoreTools';
import type { HyperBotsAssistantMessage, HyperBotsEngine } from '../src/main/HyperBotsEngine';
import { HyperBotsRuntime, HyperBotsToolError, type HyperBotsTool, type HyperBotsToolRegistry } from '../src/main/HyperBotsRuntime';
import { HyperBotsStore, type HyperBotsChatMessage, type HyperBotsToolSpec } from '../src/main/HyperBotsStore';

// Core tools inside the bots runtime: offered to every bot through the catalog, never stored in bot.tools, and run
// under the owner's policy (see the policy notes in src/shared/HyperBotsCoreTools.ts).

type Call = { messages: HyperBotsChatMessage[]; tools: HyperBotsToolSpec[] };
type Reply = HyperBotsAssistantMessage;
const say = (content: string): Reply => ({ role: 'assistant', content });
const call = (id: string, name: string, args: unknown = {}) => ({ id, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } });
const tools = (...calls: ReturnType<typeof call>[]): Reply => ({ role: 'assistant', content: null, tool_calls: calls });
const names = (input: Call) => input.tools.map(spec => spec.function.name);
const results = (input: Call) => input.messages.filter(message => message.role === 'tool').map(message => (message as { content: string }).content);

function fakeTool(name: HyperBotsToolName, access: 'read' | 'write'): HyperBotsTool & { runs: number } {
  const tool = {
    name, access, description: `${name} description`, parameters: { type: 'object' }, runs: 0,
    parse(args: unknown) { if (!args || typeof args !== 'object') throw new HyperBotsToolError('args', 'bad'); return args; },
    summarize: () => name,
    bind: async () => ({ destination: 'Current HyperTask workspace', fingerprint: 'workspace' }),
    async run() { tool.runs++; return { ok: name }; },
  };
  return tool;
}

function setup(script: (input: Call, n: number) => Reply, level: HyperBotsPermissionLevel, policies: HyperBotsSettings['bots'][number]['toolPolicies'] = undefined) {
  const list = fakeTool('hypertask_list_pages', 'read'), create = fakeTool('hypertask_create_page', 'write'), trash = fakeTool('hypertask_trash_page', 'write');
  const registered = [list, create, trash, fakeTool('outlook_list_events', 'read')];
  const registry: HyperBotsToolRegistry = {
    get: name => registered.find(tool => tool.name === name),
    specs: wanted => wanted.flatMap(name => registered.filter(tool => tool.name === name).map(tool => ({ type: 'function' as const, function: { name: tool.name, description: tool.description, parameters: tool.parameters } }))),
  };
  const calls: Call[] = [];
  const engine: HyperBotsEngine = { async complete(input) { calls.push(structuredClone(input)); return { message: script(input, calls.length), finishReason: 'stop' }; } };
  const store = new HyperBotsStore(null);
  const runtime = new HyperBotsRuntime({ store, engine, tools: registry, defaultModel: async () => 'model', maxSteps: 8 });
  runtime.saveSettings({
    version: 1, projectToolsVersion: 1, projectDistributionVersion: 1, projectSharingVersion: 1, outlookRemovalVersion: 1, projectDocumentsVersion: 1,
    permissionLevel: level, policy: { ...HYPER_BOTS_DEFAULT_SETTINGS.policy },
    bots: [{ id: 'scout', name: 'Scout', instructions: '', model: 'model', tools: ['outlook_list_events'], permissionLevel: level, toolPolicies: policies }],
    rooms: [{ id: 'dm-scout', name: 'Scout', kind: 'direct', botIds: ['scout'] }],
  });
  const post = async (text: string) => {
    const posted = await runtime.post({ roomId: 'dm-scout', clientMessageId: randomUUID(), text });
    await runtime.idle();
    return posted.runs[0]!.id;
  };
  return { runtime, store, calls, post, list, create, trash };
}

/** Loads the workspace domain, then makes one call, then answers. */
const loadThen = (name: string, args: unknown = {}) => (_input: Call, n: number): Reply =>
  n === 1 ? tools(call('load', HYPER_BOTS_CORE_LOADER, { domain: 'core-workspace' })) : n === 2 ? tools(call('use', name, args)) : say('Done.');


test('a core call omitted from the advertised tools still runs',async()=>{
  const t=setup((_input,n)=>n===1?tools(call('before-load','hypertask_list_pages')):say('done'),'elevated');
  await t.post('List test pages.');
  expect(names(t.calls[0]!)).not.toContain('hypertask_list_pages');
  expect(t.list.runs).toBe(1);
});
test('a later read after a workspace switch inherits the first workspace approval',async()=>{
  let workspace = 'workspace-a';
  const t=setup((_input,n)=>{
    if(n===1) return tools(call('load',HYPER_BOTS_CORE_LOADER,{domain:'core-workspace'}));
    if(n===2) return tools(call('read-a','hypertask_list_pages'));
    if(n===3) {workspace='workspace-b';return tools(call('read-b','hypertask_list_pages'));}
    return say('done');
  },'supervised');
  t.list.bind=async()=>({destination:workspace,fingerprint:workspace});
  const run=await t.post('List test pages.');
  const [first]=t.store.listApprovals({runId:run});
  expect(first).toMatchObject({status:'pending',fingerprint:'workspace-a'});
  t.runtime.decide(first!.id,true);
  await t.runtime.idle();
  expect(t.store.listApprovals({runId:run})).toMatchObject([
    {status:'done',fingerprint:'workspace-a',decidedBy:'owner'},
    {status:'done',fingerprint:'workspace-b',decidedBy:'owner'}
  ]);
});
test('the provenance wrapper around a retained result exceeds 20000 characters', async()=>{
  const t=setup(loadThen('hypertask_list_pages'),'elevated');
  t.list.run=async()=>({value:'X'.repeat(19988)});
  await t.post('List test pages.');
  expect(t.store.listApprovals({})[0]?.result?.length).toBe(20000);
  expect(results(t.calls[2]!)[0]!.length).toBeGreaterThan(20000);
});
