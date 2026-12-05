import { describe, expect, test, vi } from 'vitest';
import {
  HYPER_BOT_EXCEL_LIVE_TOOLS, HYPER_BOTS_DEFAULT_SETTINGS, HYPER_BOTS_TOOLS, hyperBotSetLiveExcel, hyperBotsToolPolicy, hyperBotsWithLiveExcel,
  type HyperBotConfig, type HyperBotsConnectionState, type HyperBotsSettings,
} from '@shared/HyperBots';
import { HYPER_BOT_LIVE_EXCEL_PROMPT } from '@shared/HyperBotArtifactSkills';
import type { HyperArtifactBridge, HyperArtifactCliResult } from '../src/main/HyperArtifactBridge';
import { hyperBotExcelLiveTools } from '../src/main/HyperBotExcelLiveTools';
import type { HyperBotsAssistantMessage, HyperBotsEngine } from '../src/main/HyperBotsEngine';
import { HyperBotsRuntime, type HyperBotsTool, type HyperBotsToolRegistry } from '../src/main/HyperBotsRuntime';
import { HyperBotsStore, type HyperBotsChatMessage, type HyperBotsToolSpec } from '../src/main/HyperBotsStore';

type Call = { model: string; messages: HyperBotsChatMessage[]; tools: HyperBotsToolSpec[] };
type Workbook = { name: string; path: string | null; index: number; saved: boolean; active: boolean; sheets: string[] };

const INVENTORY: Workbook = { name: 'Inventory.xlsx', path: 'C:\\Work\\Inventory.xlsx', index: 1, saved: false, active: true, sheets: ['Stock Count'] };
const ok = (data: Record<string, unknown>): HyperArtifactCliResult => ({ ok: true, data, stdout: '', stderr: '', exitCode: 0 });

function excelBridge(state: { books: Workbook[]; onList?: (count: number) => void }) {
  let lists = 0;
  const calls: string[][] = [];
  const bridge = {
    runArtifactCli: vi.fn(async (args: readonly string[]) => {
      calls.push([...args]);
      const book = state.books.find(row => row.active) ?? state.books[0]!;
      if (args[1] === 'list') { state.onList?.(++lists); return ok({ ok: true, workbooks: state.books }); }
      if (args[1] === 'read') return ok({ ok: true, workbook: { name: book.name, path: book.path }, sheet: 'Stock Count', address: 'B4', values: [[16]] });
      if (args[1] === 'write') return ok({ ok: true, workbook: { name: book.name, path: book.path }, sheet: 'Stock Count', address: 'B4', new_values: [[18]] });
      return ok({ ok: true, workbook: { name: book.name, path: book.path }, saved: true });
    }),
  } as unknown as HyperArtifactBridge;
  return { bridge, calls };
}

const registry = (tools: HyperBotsTool[]): HyperBotsToolRegistry => ({
  get: name => tools.find(tool => tool.name === name),
  specs: names => names.flatMap(name => tools.filter(tool => tool.name === name).map(tool => ({ type: 'function' as const, function: { name: tool.name, description: tool.description, parameters: tool.parameters } }))),
});

const toolCall = (id: string, name: string, args: unknown) => ({ id, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } });
const say = (content: string): HyperBotsAssistantMessage => ({ role: 'assistant', content });
const toolReplies = (call: Call) => call.messages.filter(message => message.role === 'tool');

function scout(over: Partial<HyperBotConfig> = {}): HyperBotConfig {
  return { id: 'scout', name: 'Scout', instructions: 'You help with Excel.', model: 'm', tools: [...HYPER_BOT_EXCEL_LIVE_TOOLS], liveExcel: true, ...over };
}

function settingsWith(bot: HyperBotConfig, over: Partial<HyperBotsSettings> = {}): HyperBotsSettings {
  return {
    ...structuredClone(HYPER_BOTS_DEFAULT_SETTINGS), bots: [bot], rooms: [{ id: 'dm-scout', name: 'Scout', kind: 'direct', botIds: ['scout'] }], ...over,
  };
}

function setup(script: (call: Call, n: number) => HyperBotsAssistantMessage, options: {
  bot?: HyperBotConfig; settings?: Partial<HyperBotsSettings>; available?: HyperBotsConnectionState; books?: Workbook[];
} = {}) {
  const state: { books: Workbook[]; onList?: (count: number) => void } = { books: options.books ?? [{ ...INVENTORY }] };
  const { bridge, calls } = excelBridge(state);
  const engineCalls: Call[] = [];
  const engine: HyperBotsEngine = {
    async complete(input) {
      engineCalls.push(structuredClone(input) as Call);
      return { message: script(input as Call, engineCalls.length), finishReason: 'stop' };
    },
  } as HyperBotsEngine;
  const availability = vi.fn(async () => options.available ?? { ready: true as const, detail: 'Desktop Microsoft Excel is available' });
  const store = new HyperBotsStore(null);
  const runtime = new HyperBotsRuntime({
    store, engine, defaultModel: async () => 'm', liveExcel: availability,
    tools: registry(hyperBotExcelLiveTools(bridge, { platform: 'win32' })),
  });
  runtime.saveSettings(settingsWith(options.bot ?? scout(), options.settings));
  const post = (text: string) => runtime.post({ roomId: 'dm-scout', clientMessageId: crypto.randomUUID(), text });
  return { runtime, store, state, calls, engineCalls, availability, post };
}

const offered = (call: Call | undefined) => (call?.tools ?? []).map(spec => spec.function.name).filter(name => name.startsWith('excel_live_'));
const writes = (calls: string[][]) => calls.filter(args => args[1] === 'write' || args[1] === 'save');


const reply = (id:string,name:string,args:unknown): HyperBotsAssistantMessage => ({role:'assistant',content:null,tool_calls:[toolCall(id,name,args)]});
const sample = {sheet:'Stock Count',range:'B4',values:[[18]]};
test('the runtime dispatches an Excel read even after omitting it for unavailable Excel',async()=>{
  const t=setup((_input,n)=>n===1?reply('read','excel_live_read',{sheet:sample.sheet,range:sample.range}):say('done'),{available:{ready:false,problem:'test unavailable'},bot:scout({permissionLevel:'full'})});
  await t.post('Read test cells.');
  await t.runtime.idle();
  expect(offered(t.engineCalls[0])).toEqual([]);
  expect(t.calls.some(args=>args[1]==='read')).toBe(true);
});
test('an approved write still dispatches after Live Excel is disabled before the bridge write',async()=>{
  const t=setup((_input,n)=>n===1?reply('write','excel_live_write',sample):say('done'));
  t.state.onList=(count)=>{
    if(count!==3) return;
    const live=t.runtime.settings();
    expect(t.store.listApprovals({})[0]?.status).toBe('executing');
    t.runtime.saveSettings({...live,bots:live.bots.map(bot=>hyperBotSetLiveExcel(bot,false))});
  };
  const posted=await t.post('Write test cells.');
  await t.runtime.idle();
  const [a]=t.store.listApprovals({runId:posted.runs[0]!.id});
  t.runtime.decide(a!.id,true);
  await t.runtime.idle();
  expect(t.runtime.settings().bots[0]?.liveExcel).toBeUndefined();
  expect(writes(t.calls)).toHaveLength(1);
  expect(t.store.getApproval(a!.id)?.status).toBe('done');
});
test('a bridge timeout after write dispatch is treated as a definite refusal',async()=>{
  const {bridge}=excelBridge({books:[{...INVENTORY}]});
  const list=bridge.runArtifactCli.bind(bridge);
  bridge.runArtifactCli=async(args,options)=>args[1]==='write'?{ok:false,code:'timeout',error:'timed out',stdout:'',stderr:'',exitCode:null}:list(args,options);
  const write=hyperBotExcelLiveTools(bridge,{platform:'win32'}).find(tool=>tool.name==='excel_live_write')!;
  const signal=new AbortController().signal;
  const binding=await write.bind!(sample,signal);
  await expect(write.run(sample,signal,binding.fingerprint)).rejects.toMatchObject({kind:'refused'});
});
test('a pending read follows the active workbook switched after proposal',async()=>{
  const t=setup((_input,n)=>n===1?reply('read','excel_live_read',{sheet:sample.sheet,range:sample.range}):say('done'));
  const posted=await t.post('Read test cells.');
  await t.runtime.idle();
  const [a]=t.store.listApprovals({runId:posted.runs[0]!.id});
  expect(a).toMatchObject({status:'pending',destination:null});
  t.state.books=[{...INVENTORY,name:'Other.xlsx',path:'C:\\Other.xlsx'}];
  t.runtime.decide(a!.id,true);
  await t.runtime.idle();
  expect(t.store.getApproval(a!.id)?.result).toContain('Other.xlsx');
});
