import { randomUUID } from 'node:crypto';
import { describe, expect, test, vi } from 'vitest';
import { HYPER_BOTS_DEFAULT_SETTINGS, hyperBotSetPermissionLevel, type HyperBotsPermissionLevel, type HyperBotsSettings, type HyperBotsToolName } from '@shared/HyperBots';
import { HYPER_BOTS_CORE_LOADER } from '@shared/HyperBotsCoreTools';
import type { HyperBotsAssistantMessage, HyperBotsEngine } from './HyperBotsEngine';
import { HyperBotsRuntime, HyperBotsToolError, type HyperBotsTool, type HyperBotsToolRegistry } from './HyperBotsRuntime';
import { HyperBotsStore, type HyperBotsChatMessage, type HyperBotsToolSpec } from './HyperBotsStore';

// Core tools inside the bots runtime: offered to every bot through the catalog, never stored in bot.tools, and run
// under the owner's policy (see the policy notes in src/shared/HyperBotsCoreTools.ts).

type Call = { messages: HyperBotsChatMessage[]; tools: HyperBotsToolSpec[] };
type Reply = HyperBotsAssistantMessage;
const say = (content: string): Reply => ({ role: 'assistant', content });
const call = (id: string, name: string, args: unknown = {}) => ({ id, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } });
const tools = (...calls: ReturnType<typeof call>[]): Reply => ({ role: 'assistant', content: null, tool_calls: calls });
const names = (input: Call) => input.tools.map(spec => spec.function.name);
const results = (input: Call) => input.messages.filter(message => message.role === 'tool').map(message => (message as { content: string }).content);

/** The account and workspace the fake core tools bind to (core read fingerprints are the account and workspace). */
const where = { workspace: 'workspace' };

function fakeTool(name: HyperBotsToolName, access: 'read' | 'write'): HyperBotsTool & { runs: number } {
  const tool = {
    name, access, description: `${name} description`, parameters: { type: 'object' }, runs: 0,
    parse(args: unknown) { if (!args || typeof args !== 'object') throw new HyperBotsToolError('args', 'bad'); return args; },
    summarize: () => name,
    bind: async () => ({ destination: `HyperTask workspace ${where.workspace}`, fingerprint: where.workspace }),
    async run() { tool.runs++; return { ok: name }; },
  };
  return tool;
}

function setup(script: (input: Call, n: number) => Reply, level: HyperBotsPermissionLevel, policies: HyperBotsSettings['bots'][number]['toolPolicies'] = undefined) {
  where.workspace = 'workspace';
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
    version: 1, projectToolsVersion: 1, projectDistributionVersion: 1, projectSharingVersion: 1, outlookRemovalVersion: 1, projectDocumentsVersion: 1, projectCreationVersion: 1, mailOrganizeVersion: 1,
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

describe('core tools in the bots runtime', () => {
  test('offers the catalog to a bot without core tools in its settings, and adds a domain’s specs once loaded', async () => {
    const t = setup(loadThen('hypertask_list_pages'), 'elevated');
    await t.post('What pages do I have?');
    expect(names(t.calls[0]!)).toEqual(['update_plan', 'outlook_list_events', HYPER_BOTS_CORE_LOADER]);
    expect(t.calls[0]!.messages[0]!.content).toContain(HYPER_BOTS_CORE_LOADER);
    expect(names(t.calls[1]!)).toEqual(['update_plan', 'outlook_list_events', 'hypertask_list_pages', 'hypertask_create_page', 'hypertask_trash_page', HYPER_BOTS_CORE_LOADER]);
    expect(JSON.parse(results(t.calls[1]!)[0]!)).toMatchObject({ loaded: 'core-workspace' });
    // An Elevated bot reads app data without an approval prompt.
    expect(t.list.runs).toBe(1);
    expect(t.store.listApprovals({}).map(approval => [approval.tool, approval.status, approval.decidedBy])).toEqual([['hypertask_list_pages', 'done', 'policy']]);
  });

  test('a Supervised bot asks before a core read', async () => {
    const t = setup(loadThen('hypertask_list_pages'), 'supervised');
    const run = await t.post('What pages do I have?');
    expect(t.store.listApprovals({ runId: run })).toMatchObject([{ tool: 'hypertask_list_pages', status: 'pending', access: 'read' }]);
    expect(t.list.runs).toBe(0);
  });

  test('a core write runs at Full and asks at Elevated', async () => {
    const full = setup(loadThen('hypertask_create_page', { parentId: 'space', name: 'Plan', layout: 'document' }), 'full');
    await full.post('Create a page');
    expect(full.create.runs).toBe(1);
    const elevated = setup(loadThen('hypertask_create_page', { parentId: 'space', name: 'Plan', layout: 'document' }), 'elevated');
    const run = await elevated.post('Create a page');
    expect(elevated.store.listApprovals({ runId: run })).toMatchObject([{ tool: 'hypertask_create_page', status: 'pending' }]);
    expect(elevated.create.runs).toBe(0);
  });

  test('a destructive core tool asks even at Full, and runs once the owner approves it', async () => {
    const t = setup(loadThen('hypertask_trash_page', { viewId: 'notes' }), 'full');
    const run = await t.post('Trash my notes page');
    const [approval] = t.store.listApprovals({ runId: run });
    expect(approval).toMatchObject({ tool: 'hypertask_trash_page', status: 'pending', access: 'write' });
    expect(t.trash.runs).toBe(0);
    t.runtime.decide(approval!.id, true);
    await t.runtime.idle();
    expect(t.trash.runs).toBe(1);
  });

  test('a destructive core tool runs without asking only with the owner’s explicit per-tool Allow', async () => {
    const t = setup(loadThen('hypertask_trash_page', { viewId: 'notes' }), 'supervised', { hypertask_trash_page: 'allow' });
    await t.post('Trash my notes page');
    expect(t.trash.runs).toBe(1);
    expect(t.store.listApprovals({})).toMatchObject([{ status: 'done', decidedBy: 'policy' }]);
  });

  test('settings never store core tools in a bot’s tool list, but keep per-tool choices for them', () => {
    const t = setup(() => say('x'), 'supervised');
    const saved = t.runtime.saveSettings({ ...t.runtime.settings(), bots: t.runtime.settings().bots.map(bot => ({ ...bot,
      tools: [...bot.tools, 'hypertask_list_pages', 'hypertask_trash_page'], toolPolicies: { hypertask_list_pages: 'allow' } })) });
    expect(saved.bots[0]!.tools).toEqual(['outlook_list_events']);
    expect(saved.bots[0]!.toolPolicies).toEqual({ hypertask_list_pages: 'allow' });
  });

  test('a core tool called before its domain is loaded is refused, not run', async () => {
    const t = setup((_input, n) => n === 1 ? tools(call('use', 'hypertask_list_pages')) : say('Done.'), 'full');
    await t.post('What pages do I have?');
    expect(results(t.calls[1]!)[0]).toMatch(/not loaded. Call hypertask_core_tools with its domain first/);
    expect(t.list.runs).toBe(0);
    expect(t.store.listApprovals({})).toEqual([]);
  });

  test('a permission level change never approves a waiting card, and keeps explicit per-tool Ask choices', async () => {
    const t = setup(loadThen('hypertask_list_pages'), 'supervised');
    const run = await t.post('What pages do I have?');
    const [pending] = t.store.listApprovals({ runId: run });
    expect(pending).toMatchObject({ status: 'pending' });
    const settings = t.runtime.settings();
    t.runtime.saveSettings({ ...settings, permissionLevel: 'full', bots: settings.bots.map(bot => hyperBotSetPermissionLevel(bot, 'full')) });
    await t.runtime.idle();
    expect(t.store.getApproval(pending!.id)).toMatchObject({ status: 'pending', decidedBy: null });
    expect(t.list.runs).toBe(0);
    t.runtime.decide(pending!.id, true);
    await t.runtime.idle();
    expect(t.list.runs).toBe(1);

    // An explicit Ask stays across the level change; an Allow does not.
    const asks = setup(loadThen('hypertask_list_pages'), 'supervised', { hypertask_list_pages: 'ask', hypertask_trash_page: 'allow' });
    const bots = asks.runtime.settings().bots.map(bot => hyperBotSetPermissionLevel(bot, 'full'));
    expect(bots[0]!.toolPolicies).toEqual({ hypertask_list_pages: 'ask' });
    asks.runtime.saveSettings({ ...asks.runtime.settings(), bots });
    const asked = await asks.post('What pages do I have?');
    expect(asks.store.listApprovals({ runId: asked })).toMatchObject([{ tool: 'hypertask_list_pages', status: 'pending' }]);
  });

  test('an approved turn covers core reads only in the workspace the owner approved; the card names it', async () => {
    // Steps by the tool results so far (the runtime's other engine calls offer no tools).
    const t = setup(input => {
      const done = results(input).length;
      if (!input.tools.length) return say('Pages');
      if (done === 0) return tools(call('load', HYPER_BOTS_CORE_LOADER, { domain: 'core-workspace' }));
      if (done === 1 || done === 2) return tools(call(`list${done}`, 'hypertask_list_pages'));
      if (done === 3) { where.workspace = 'other'; return tools(call('list3', 'hypertask_list_pages')); }
      return say('Done.');
    }, 'supervised');
    const run = await t.post('Compare my pages');
    const [first] = t.store.listApprovals({ runId: run });
    expect(first).toMatchObject({ status: 'pending', destination: 'HyperTask workspace workspace' });
    t.runtime.decide(first!.id, true);
    await t.runtime.idle();
    // Same workspace: covered by the turn. The owner switched workspaces before the third read: it asks again.
    expect(t.store.listApprovals({ runId: run }).map(a => [a.status, a.decidedBy, a.destination])).toEqual([
      ['done', 'owner', 'HyperTask workspace workspace'],
      ['done', 'owner', 'HyperTask workspace workspace'],
      ['pending', null, 'HyperTask workspace other'],
    ]);
    expect(t.list.runs).toBe(2);
  });

  test('a completed legacy page read cannot widen a new Outlook-only decision', async () => {
    const t = setup(input => {
      const done = input.messages.filter(message => message.role === 'tool').length;
      if (!input.tools.length) return say('Pages');
      if (done === 0) return tools(call('load', HYPER_BOTS_CORE_LOADER, { domain: 'core-workspace' }));
      if (done === 1) return tools(call('events', 'outlook_list_events'));
      return done === 2 ? tools(call('pages', 'hypertask_list_pages')) : say('Done.');
    }, 'supervised');
    const runId = await t.post('Check my calendar and pages');
    const [events] = t.store.listApprovals({ runId });
    // A previous release may have stamped a historical read as owner-approved by a sibling's turn decision.
    const { approval } = t.store.createApproval({ runId, toolCallId: 'legacy', roomId: events!.roomId, botId: events!.botId,
      turnId: events!.turnId, tool: 'hypertask_list_pages', access: 'read', args: {}, summary: 'Old pages',
      status: 'approved', decidedBy: 'owner', fingerprint: where.workspace });
    t.store.transitionApproval(approval.id, ['approved'], 'done');
    t.runtime.decide(events!.id, true);
    await t.runtime.idle();
    expect(t.list.runs).toBe(0);
    expect(t.store.findApproval(runId, 'pages')).toMatchObject({ status: 'pending', decidedBy: null });
    expect(t.store.findApproval(runId, 'pages')?.turnId).toBeUndefined();
  });

  test('revoking a core read cannot reuse a turn approved only for Outlook', async () => {
    const t = setup((_input, n) => n === 1 ? tools(call('load', HYPER_BOTS_CORE_LOADER, { domain: 'core-workspace' }))
      : n === 2 ? tools(call('events', 'outlook_list_events'), call('pages', 'hypertask_list_pages'), call('create', 'hypertask_create_page')) : say('Done.'),
    'supervised', { hypertask_list_pages: 'allow' });
    const runId = await t.post('Review my calendar and pages');
    const approvals = t.store.listApprovals({ runId });
    const pages = approvals.find(a => a.tool === 'hypertask_list_pages')!;
    expect(pages).toMatchObject({ status: 'approved', decidedBy: 'policy' });
    t.runtime.decide(approvals.find(a => a.tool === 'outlook_list_events')!.id, true);
    await t.runtime.idle();
    const settings = t.runtime.settings();
    settings.bots[0]!.toolPolicies = { hypertask_list_pages: 'ask' };
    t.runtime.saveSettings(settings);
    expect(t.store.getApproval(pages.id)).toMatchObject({ status: 'pending', decidedBy: null });
    expect(t.store.getApproval(pages.id)?.turnId).toBeUndefined();
    expect(t.list.runs).toBe(0);
  });

  test('a shared HyperCloud run never gets core tools or their catalog', async () => {
    const t = setup((_input, n) => n === 1 ? tools(call('use', 'hypertask_list_pages'), call('load', HYPER_BOTS_CORE_LOADER, { domain: 'core-workspace' })) : say('Done.'), 'full');
    await expect(t.runtime.prepareCloudRun({ id: randomUUID(), botId: 'scout', prompt: 'List pages', history: '', audience: 'room A', started: false, capabilities: ['hypertask_list_pages'] }))
      .rejects.toThrow(/no longer has all/);
    await expect(t.runtime.prepareCloudRun({ id: randomUUID(), botId: 'scout', prompt: 'List pages', history: '', audience: 'room A', started: false, capabilities: [HYPER_BOTS_CORE_LOADER] }))
      .rejects.toThrow(/no longer has all/);

    const id = randomUUID();
    await t.runtime.prepareCloudRun({ id, botId: 'scout', prompt: 'List pages', history: '', audience: 'room A', started: false, capabilities: null });
    t.runtime.decide(t.runtime.cloudApprovals()[0]!.id, true);
    t.runtime.resumeCloudRun(id, { signal: new AbortController().signal, capabilities: null, requestedByOwner: true, beforeEffect: async () => {} });
    await vi.waitFor(() => expect(t.runtime.cloudRunState(id)?.status).toBe('awaiting_owner_approval'));
    expect(names(t.calls[0]!)).toEqual(['update_plan', 'outlook_list_events']);
    expect(t.calls[0]!.messages[0]!.content).not.toContain(HYPER_BOTS_CORE_LOADER);
    expect(results(t.calls[1]!)).toHaveLength(2);
    expect(results(t.calls[1]!).every(result => /no longer has this tool|not available|not loaded/.test(result))).toBe(true);
    expect(t.list.runs).toBe(0);
  });

  test('an unknown domain loads nothing', async () => {
    const t = setup((_input, n) => n === 1 ? tools(call('load', HYPER_BOTS_CORE_LOADER, { domain: 'core-billing' })) : say('No.'), 'full');
    await t.post('Pay my bill');
    expect(JSON.parse(results(t.calls[1]!)[0]!).error).toBeDefined();
    expect(names(t.calls[1]!)).toEqual(['update_plan', 'outlook_list_events', HYPER_BOTS_CORE_LOADER]);
  });
});
