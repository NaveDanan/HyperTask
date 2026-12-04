import { describe, expect, test, vi } from 'vitest';
import {
  HYPER_BOT_EXCEL_LIVE_TOOLS, HYPER_BOTS_DEFAULT_SETTINGS, HYPER_BOTS_TOOLS, hyperBotSetLiveExcel, hyperBotsToolPolicy, hyperBotsWithLiveExcel,
  type HyperBotConfig, type HyperBotsConnectionState, type HyperBotsSettings,
} from '@shared/HyperBots';
import { HYPER_BOT_LIVE_EXCEL_PROMPT } from '@shared/HyperBotArtifactSkills';
import type { HyperArtifactBridge, HyperArtifactCliResult } from './HyperArtifactBridge';
import { hyperBotExcelLiveTools } from './HyperBotExcelLiveTools';
import type { HyperBotsAssistantMessage, HyperBotsEngine } from './HyperBotsEngine';
import { HyperBotsRuntime, type HyperBotsTool, type HyperBotsToolRegistry } from './HyperBotsRuntime';
import { HyperBotsStore, type HyperBotsChatMessage, type HyperBotsToolSpec } from './HyperBotsStore';

type Call = { model: string; messages: HyperBotsChatMessage[]; tools: HyperBotsToolSpec[] };
type Workbook = { name: string; path: string | null; index: number; saved: boolean; active: boolean; sheets: string[] };

const INVENTORY: Workbook = { name: 'Inventory.xlsx', path: 'C:\\Work\\Inventory.xlsx', index: 1, saved: false, active: true, sheets: ['Stock Count'] };
const ok = (data: Record<string, unknown>): HyperArtifactCliResult => ({ ok: true, data, stdout: '', stderr: '', exitCode: 0 });

function excelBridge(state: { books: Workbook[]; onList?: (count: number) => void; onWrite?: () => void }) {
  let lists = 0;
  const calls: string[][] = [];
  const bridge = {
    runArtifactCli: vi.fn(async (args: readonly string[], opts?: { signal?: AbortSignal }): Promise<HyperArtifactCliResult> => {
      calls.push([...args]);
      const book = state.books.find(row => row.active) ?? state.books[0]!;
      if (args[1] === 'list') { state.onList?.(++lists); return ok({ ok: true, workbooks: state.books }); }
      if (args[1] === 'read') return ok({ ok: true, workbook: { name: book.name, path: book.path }, sheet: 'Stock Count', address: 'B4', values: [[16]] });
      if (args[1] === 'write') state.onWrite?.();
      // Like the real bridge: a stopped helper reports "aborted" (the write may already have happened).
      if (opts?.signal?.aborted) return { ok: false, code: 'aborted', error: 'Artifact command was cancelled.', aborted: true } as HyperArtifactCliResult;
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
  const state: { books: Workbook[]; onList?: (count: number) => void; onWrite?: () => void } = { books: options.books ?? [{ ...INVENTORY }] };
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

describe('live Excel setting', () => {
  test('is off by default and a settings file from before the switch starts with it off without any auto-approval', () => {
    expect(HYPER_BOTS_DEFAULT_SETTINGS.bots.every(bot => !bot.liveExcel && !bot.tools.some(tool => tool.startsWith('excel_live_')))).toBe(true);
    const legacy = settingsWith(scout({ toolPolicies: { excel_live_write: 'allow', excel_live_read: 'allow', outlook_list_events: 'allow' } }));
    delete legacy.liveExcelVersion;
    const migrated = hyperBotsWithLiveExcel(legacy);
    expect(migrated.liveExcelVersion).toBe(1);
    expect(migrated.bots[0]).not.toHaveProperty('liveExcel');
    expect(migrated.bots[0]!.tools).toEqual([]);
    expect(migrated.bots[0]!.toolPolicies).toEqual({ outlook_list_events: 'allow' });

    // After the migration only the owner's switch keeps the tools; a bot without it never has them.
    const current = settingsWith(scout());
    expect(hyperBotsWithLiveExcel(current).bots[0]).toEqual(current.bots[0]);
    const stray = hyperBotsWithLiveExcel(settingsWith(scout({ liveExcel: false })));
    expect(stray.bots[0]!.tools).toEqual([]);
  });

  test('the switch adds every tool (each write still asks) and removes them with any per-tool choice', () => {
    const off: HyperBotConfig = { id: 'scout', name: 'Scout', instructions: '', model: '', tools: ['bot_read_file'], toolPolicies: { bot_read_file: 'ask' } };
    const on = hyperBotSetLiveExcel(off, true);
    expect(on).toMatchObject({ liveExcel: true, tools: ['bot_read_file', ...HYPER_BOT_EXCEL_LIVE_TOOLS], toolPolicies: { bot_read_file: 'ask' } });
    const allowed = { ...on, toolPolicies: { ...on.toolPolicies, excel_live_write: 'allow' as const } };
    const again = hyperBotSetLiveExcel(allowed, false);
    expect(again).not.toHaveProperty('liveExcel');
    expect(again.tools).toEqual(['bot_read_file']);
    expect(again.toolPolicies).toEqual({ bot_read_file: 'ask' });
  });

  test('writes and saves require an explicit per-tool Allow at every permission level; reads follow the read policy', () => {
    expect(HYPER_BOTS_TOOLS.excel_live_write).toMatchObject({ access: 'write', requiresExplicitAllow: true, group: 'live-excel' });
    expect(HYPER_BOTS_TOOLS.excel_live_save).toMatchObject({ access: 'write', requiresExplicitAllow: true, group: 'live-excel' });
    for (const level of ['supervised', 'elevated', 'full'] as const) {
      const settings = settingsWith(scout({ permissionLevel: level }));
      const bot = settings.bots[0]!;
      expect(hyperBotsToolPolicy(settings, bot, 'excel_live_write')).toBe('ask');
      expect(hyperBotsToolPolicy(settings, bot, 'excel_live_save')).toBe('ask');
      expect(hyperBotsToolPolicy(settings, bot, 'excel_live_read')).toBe(level === 'full' ? 'allow' : 'ask');
    }
    const explicit = settingsWith(scout({ toolPolicies: { excel_live_write: 'allow' } }));
    expect(hyperBotsToolPolicy(explicit, explicit.bots[0]!, 'excel_live_write')).toBe('allow');
  });
});

describe('live Excel in the runtime', () => {
  test('offers the tools and guidance only when the switch is on and Excel is available', async () => {
    const enabled = setup(() => say('done'));
    await enabled.post('What is open in Excel?');
    await enabled.runtime.idle();
    expect(offered(enabled.engineCalls[0])).toEqual([...HYPER_BOT_EXCEL_LIVE_TOOLS]);
    expect(enabled.engineCalls[0]!.messages[0]!.content).toContain(HYPER_BOT_LIVE_EXCEL_PROMPT);

    // Tools listed without the switch (a hand-edited file) are removed, never offered, and Excel is not even checked.
    const disabled = setup(() => say('done'), { bot: scout({ liveExcel: undefined }) });
    expect(disabled.runtime.settings().bots[0]!.tools).toEqual([]);
    await disabled.post('What is open in Excel?');
    await disabled.runtime.idle();
    expect(offered(disabled.engineCalls[0])).toEqual([]);
    expect(disabled.engineCalls[0]!.messages[0]!.content).not.toContain('Live Excel');
    expect(disabled.availability).not.toHaveBeenCalled();

    const legacy = setup(() => say('done'), { settings: { liveExcelVersion: undefined } });
    expect(legacy.runtime.settings().bots[0]).not.toHaveProperty('liveExcel');

    const missing = setup(() => say('done'), { available: { ready: false, problem: 'Live Excel control needs desktop Microsoft Excel on Windows.' } });
    await missing.post('What is open in Excel?');
    await missing.runtime.idle();
    expect(offered(missing.engineCalls[0])).toEqual([]);
    expect(missing.engineCalls[0]!.messages[0]!.content).toContain('unavailable right now: Live Excel control needs desktop Microsoft Excel on Windows.');
  });

  test('runs reads by policy and asks before every write even at Full access, with a card naming workbook, sheet and range', async () => {
    const t = setup((call, n) => n === 1 ? { role: 'assistant', content: null, tool_calls: [toolCall('r', 'excel_live_read', { sheet: 'Stock Count', range: 'B4' })] }
      : n === 2 ? { role: 'assistant', content: null, tool_calls: [toolCall('w', 'excel_live_write', { workbook: 'Inventory.xlsx', sheet: 'stock count', range: 'B4', values: [[18]] })] }
        : say(toolReplies(call).at(-1)?.content ?? ''), { bot: scout({ permissionLevel: 'full' }) });
    const posted = await t.post('Set B4 to 18');
    await t.runtime.idle();
    const [read, write] = t.store.listApprovals({ runId: posted.runs[0]!.id });
    expect(read).toMatchObject({ tool: 'excel_live_read', status: 'done', decidedBy: 'policy' });
    expect(write).toMatchObject({ tool: 'excel_live_write', status: 'pending', destination: 'Excel · Inventory.xlsx · Stock Count!B4' });
    expect(write!.card).toEqual(expect.arrayContaining([
      { label: 'Workbook', value: 'Inventory.xlsx (C:\\Work\\Inventory.xlsx)' },
      { label: 'Sheet', value: 'Stock Count' },
      { label: 'Range', value: 'B4 (1 cell)' },
    ]));
    expect(writes(t.calls)).toEqual([]);

    t.runtime.decide(write!.id, true);
    await t.runtime.idle();
    expect(t.store.getApproval(write!.id)).toMatchObject({ status: 'done' });
    expect(writes(t.calls)).toEqual([[
      'excel', 'write', '--sheet=Stock Count', '--range=B4', expect.stringMatching(/^--values=.*values\.json$/),
      '--workbook=Inventory.xlsx', '--path=C:\\Work\\Inventory.xlsx',
    ]]);
  });

  test('an explicit per-tool Allow is the only way a write runs without asking', async () => {
    const t = setup((_call, n) => n === 1 ? { role: 'assistant', content: null, tool_calls: [toolCall('w', 'excel_live_write', { sheet: 'Stock Count', range: 'B4', values: [[18]] })] } : say('ok'),
      { bot: scout({ toolPolicies: { excel_live_write: 'allow' } }) });
    const posted = await t.post('Set B4 to 18');
    await t.runtime.idle();
    expect(t.store.listApprovals({ runId: posted.runs[0]!.id })).toMatchObject([{ status: 'done', decidedBy: 'policy' }]);
    expect(writes(t.calls)).toHaveLength(1);
  });

  test('turning the switch off mid-conversation stops a write the owner then approves, and the tools are no longer offered', async () => {
    const t = setup((_call, n) => n === 1 ? { role: 'assistant', content: null, tool_calls: [toolCall('w', 'excel_live_write', { sheet: 'Stock Count', range: 'B4', values: [[18]] })] } : say('ok'));
    const posted = await t.post('Set B4 to 18');
    await t.runtime.idle();
    const [approval] = t.store.listApprovals({ runId: posted.runs[0]!.id });
    expect(approval).toMatchObject({ status: 'pending' });

    const settings = t.runtime.settings();
    t.runtime.saveSettings({ ...settings, bots: settings.bots.map(bot => hyperBotSetLiveExcel(bot, false)) });
    await t.runtime.idle();
    // The pending write is dropped as soon as the switch is saved off, so a late approval cannot run it.
    expect(t.store.getApproval(approval!.id)).toMatchObject({ status: 'skipped' });
    expect(() => t.runtime.decide(approval!.id, true)).toThrow(/already skipped/);
    await t.runtime.idle();
    expect(writes(t.calls)).toEqual([]);

    await t.post('Try again');
    await t.runtime.idle();
    expect(offered(t.engineCalls.at(-1))).toEqual([]);
  });

  test('the switch is checked again right before a write runs', async () => {
    const t = setup((_call, n) => n === 1 ? { role: 'assistant', content: null, tool_calls: [toolCall('w', 'excel_live_write', { sheet: 'Stock Count', range: 'B4', values: [[18]] })] } : say('ok'),
      { bot: scout({ toolPolicies: { excel_live_write: 'allow' } }) });
    // The first list binds the proposal; while the second (just before running) is in flight, the owner turns the switch off.
    t.state.onList = count => {
      if (count !== 2) return;
      const settings = t.runtime.settings();
      t.runtime.saveSettings({ ...settings, bots: settings.bots.map(bot => hyperBotSetLiveExcel(bot, false)) });
    };
    const posted = await t.post('Set B4 to 18');
    await t.runtime.idle();
    expect(t.store.listApprovals({ runId: posted.runs[0]!.id })).toMatchObject([{ status: 'skipped' }]);
    expect(writes(t.calls)).toEqual([]);
  });

  test('turning the switch off while an approved write is executing stops it before Excel is changed', async () => {
    const t = setup((_call, n) => n === 1 ? { role: 'assistant', content: null, tool_calls: [toolCall('w', 'excel_live_write', { sheet: 'Stock Count', range: 'B4', values: [[18]] })] } : say('ok'),
      { bot: scout({ toolPolicies: { excel_live_write: 'allow' } }) });
    // List 1 binds the proposal, list 2 re-binds before running, list 3 runs inside the tool while the approval is executing.
    const statuses: string[] = [];
    t.state.onList = count => {
      if (count !== 3) return;
      statuses.push(...t.store.listApprovals({}).map(approval => approval.status));
      const settings = t.runtime.settings();
      t.runtime.saveSettings({ ...settings, bots: settings.bots.map(bot => hyperBotSetLiveExcel(bot, false)) });
    };
    const posted = await t.post('Set B4 to 18');
    await t.runtime.idle();
    expect(statuses).toEqual(['executing']);
    const [approval] = t.store.listApprovals({ runId: posted.runs[0]!.id });
    // Nothing reached Excel, so the outcome is known: it failed, it did not change anything.
    expect(approval).toMatchObject({ status: 'failed', error: expect.stringMatching(/turned off|stopped/) });
    expect(writes(t.calls)).toEqual([]);
  });

  test('turning the switch off while Excel is writing stops the call and reports an unknown outcome', async () => {
    const t = setup((_call, n) => n === 1 ? { role: 'assistant', content: null, tool_calls: [toolCall('w', 'excel_live_write', { sheet: 'Stock Count', range: 'B4', values: [[18]] })] } : say('ok'),
      { bot: scout({ toolPolicies: { excel_live_write: 'allow' } }) });
    let stopped: boolean | null = null;
    t.state.onWrite = () => {
      const settings = t.runtime.settings();
      t.runtime.saveSettings({ ...settings, bots: settings.bots.map(bot => hyperBotSetLiveExcel(bot, false)) });
      stopped = true;
    };
    const posted = await t.post('Set B4 to 18');
    await t.runtime.idle();
    expect(stopped).toBe(true);
    // The helper had started: the write may have happened, so it is never reported as "nothing changed".
    expect(t.store.listApprovals({ runId: posted.runs[0]!.id })).toMatchObject([{ status: 'unknown' }]);
  });

  test('a direct call to a live Excel tool that was not offered is refused (Excel unavailable)', async () => {
    const t = setup((call, n) => n === 1 ? { role: 'assistant', content: null, tool_calls: [toolCall('r', 'excel_live_read', { sheet: 'Stock Count', range: 'B4' })] }
      : say(toolReplies(call).at(-1)?.content ?? ''),
    { bot: scout({ permissionLevel: 'full' }), available: { ready: false, problem: 'Live Excel control needs desktop Microsoft Excel on Windows.' } });
    await t.post('Read B4');
    await t.runtime.idle();
    expect(offered(t.engineCalls[0])).toEqual([]);
    expect(toolReplies(t.engineCalls[1]!).at(-1)?.content).toMatch(/not available/);
    expect(t.calls.filter(args => args[1] === 'read')).toEqual([]);
  });

  test('an approved write never lands in another workbook after the owner switches windows', async () => {
    const other: Workbook = { name: 'Budget.xlsx', path: 'C:\\Work\\Budget.xlsx', index: 2, saved: true, active: false, sheets: ['Stock Count'] };
    const t = setup((_call, n) => n === 1 ? { role: 'assistant', content: null, tool_calls: [toolCall('w', 'excel_live_write', { sheet: 'Stock Count', range: 'B4', values: [[18]] })] } : say('ok'),
      { books: [{ ...INVENTORY }, other] });
    const posted = await t.post('Set B4 to 18 in the active workbook');
    await t.runtime.idle();
    const [approval] = t.store.listApprovals({ runId: posted.runs[0]!.id });
    expect(approval).toMatchObject({ status: 'pending', destination: 'Excel · Inventory.xlsx · Stock Count!B4' });

    // The owner activates another window before approving: the bound workbook no longer matches.
    t.state.books = [{ ...INVENTORY, active: false }, { ...other, active: true }];
    t.runtime.decide(approval!.id, true);
    await t.runtime.idle();
    expect(t.store.getApproval(approval!.id)).toMatchObject({ status: 'skipped' });
    expect(writes(t.calls)).toEqual([]);
  });
});
