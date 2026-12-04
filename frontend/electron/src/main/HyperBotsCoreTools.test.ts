import { describe, expect, it } from 'vitest';
import { HYPER_BOTS_CORE_DOMAINS, HYPER_BOTS_CORE_TOOL_NAMES, HYPER_BOTS_CORE_TOOLS, hyperBotsCoreDomainTools } from '@shared/HyperBotsCoreTools';
import { WorkspacePBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { HyperBotsTools } from './HyperBotsConnectors';
import { hyperBotsCoreFingerprint } from './HyperBotsCoreKit';
import { hyperBotsCoreLoaderSpec, hyperBotsCorePrompt } from './HyperBotsCoreLoader';
import { hyperCoreFake, hyperCoreRefusal, ok, signal } from './HyperBotsCoreHost.test-support';
import { hyperBotsCoreMissing, hyperBotsCoreTools } from './HyperBotsCoreTools';
import type { HyperBotsBinding, HyperBotsTool } from './HyperBotsRuntime';

// Registry-level checks of every core tool: each one is bound to the account and the workspace it runs in, and its
// approval names that workspace, unless the catalog declares it workspace-independent (`scope`, HyperBotsCoreScope).

const NAMES: Record<string, string> = { 'ws-1': 'Product team', 'ws-2': 'Side project', 'ws-10': 'Other' };
async function fixture() {
  const core = await hyperCoreFake(event => event === 'ReadCurrentWorkspace' ? ok(WorkspacePBSchema, { id: core.state.workspaceId, name: NAMES[core.state.workspaceId] ?? '' }) : undefined);
  return core;
}
const label = (workspaceId: string) => `⁨${NAMES[workspaceId]}⁩ · ID ${workspaceId}`;

/** Workspace-independent writes, with why: a new entry here is a deliberate decision (and shows in the developer doc). */
const INDEPENDENT = {
  hypertask_update_appearance: 'account', hypertask_update_date_time_format: 'account', hypertask_set_notifications: 'account',
  hypertask_update_display_name: 'account', hypertask_set_color_theme: 'computer',
};

describe('core-tool registry: workspace binding', () => {
  it('declares exactly the documented workspace-independent tools, all of them writes', () => {
    const scoped = Object.fromEntries(HYPER_BOTS_CORE_TOOL_NAMES.flatMap(name => HYPER_BOTS_CORE_TOOLS[name].scope ? [[name, HYPER_BOTS_CORE_TOOLS[name].scope]] : []));
    expect(scoped).toEqual(INDEPENDENT);
    for (const name of Object.keys(scoped)) expect(HYPER_BOTS_CORE_TOOLS[name as keyof typeof HYPER_BOTS_CORE_TOOLS].access).toBe('write');
  });

  it('binds every core read to the account and workspace, named on the card, so a read approval never crosses workspaces', async () => {
    const core = await fixture();
    const tools = hyperBotsCoreTools({ request: core.request, userKey: core.userKey });
    expect(hyperBotsCoreMissing(tools)).toEqual([]);
    const reads = tools.filter(tool => tool.access === 'read');
    expect(reads.length).toBe(HYPER_BOTS_CORE_TOOL_NAMES.filter(name => HYPER_BOTS_CORE_TOOLS[name].access === 'read').length);
    const fingerprint = (workspaceId: string) => hyperBotsCoreFingerprint([core.userKey, workspaceId]);
    for (const workspaceId of ['ws-1', 'ws-2']) {
      core.state.workspaceId = workspaceId;
      for (const tool of reads) {
        // Read binds look only at the account and workspace, never at the arguments.
        const binding = await tool.bind!({}, signal);
        expect(binding, tool.name).toEqual({ destination: `HyperTask workspace ${label(workspaceId)}`, fingerprint: fingerprint(workspaceId) });
      }
    }
    // The same read in another account is another binding.
    const other = hyperBotsCoreTools({ request: core.request, userKey: 'someone-else' }).find(tool => tool.name === reads[0]!.name)!;
    await hyperCoreRefusal(other.bind!({}, signal), /account changed/);
  });

  it('gives every core tool a bind', async () => {
    const core = await fixture();
    for (const tool of hyperBotsCoreTools({ request: core.request, userKey: core.userKey })) expect(tool.bind, tool.name).toBeTypeOf('function');
  });

  /** Every catalog write, as a domain would bind it, through the real registry. */
  async function stubbed(bind: (name: string) => (args: unknown, abort: AbortSignal) => Promise<HyperBotsBinding>) {
    const core = await fixture();
    const writes = HYPER_BOTS_CORE_TOOL_NAMES.filter(name => HYPER_BOTS_CORE_TOOLS[name].access === 'write');
    const stub = (name: HyperBotsTool['name']): HyperBotsTool => ({ name, access: 'write', description: name, parameters: {}, parse: args => args, summarize: () => name, run: async () => ({}), bind: bind(name) });
    return { core, writes, tools: hyperBotsCoreTools({ request: core.request, userKey: core.userKey }, [() => writes.map(stub)]) };
  }

  it('names the workspace on the card of every workspace write; workspace-independent writes are left as the domain binds them', async () => {
    const card = [{ label: 'Item', value: 'x' }];
    const { core, tools } = await stubbed(name => async () => ({ destination: `Somewhere for ${name}`, fingerprint: `f-${name}`, card }));
    for (const workspaceId of ['ws-1', 'ws-2']) {
      core.state.workspaceId = workspaceId;
      for (const tool of tools) {
        const binding = await tool.bind!({}, signal);
        // The fingerprint is the domain's own (each covers the workspace ID): the card adds the workspace's name.
        expect(binding.fingerprint).toBe(`f-${tool.name}`);
        if (tool.name in INDEPENDENT) expect(binding, tool.name).toEqual({ destination: `Somewhere for ${tool.name}`, fingerprint: `f-${tool.name}`, card });
        else expect(binding.card, tool.name).toEqual([{ label: 'Workspace', value: label(workspaceId) }, ...card]);
      }
    }
  });

  it('keeps a binding that already names the workspace by ID, but not one that only names a similar ID', async () => {
    let destination = '';
    const { core, tools } = await stubbed(() => async () => ({ destination, fingerprint: 'f' }));
    const tool = tools.find(item => item.name === 'hypertask_create_page')!;
    destination = 'Your reminders in workspace ⁨Product team⁩ · ID ws-1';
    expect(await tool.bind!({}, signal)).toEqual({ destination, fingerprint: 'f' });
    destination = 'Workspace ID ws-10';
    expect((await tool.bind!({}, signal)).card).toEqual([{ label: 'Workspace', value: label(core.state.workspaceId) }]);
  });

  it('refuses a write whose workspace changed while its approval was prepared', async () => {
    let switchTo = '';
    const { core, tools } = await stubbed(() => async () => {
      if (switchTo) core.state.workspaceId = switchTo;
      return { destination: 'Somewhere', fingerprint: 'f' };
    });
    switchTo = 'ws-2';
    await hyperCoreRefusal(tools.find(item => item.name === 'hypertask_create_page')!.bind!({}, signal), /workspace changed/);
  });

  it('refuses to register a core tool without a bind', async () => {
    const core = await fixture();
    const read: HyperBotsTool = { name: 'hypertask_list_pages', access: 'read', description: '', parameters: {}, parse: args => args, summarize: () => '', run: async () => ({}) };
    expect(() => hyperBotsCoreTools({ request: core.request, userKey: core.userKey }, [() => [read]])).toThrow(/needs bind/);
  });
});

describe('core-tool registry: what the model is sent', () => {
  /** Budgets in characters of tool-spec JSON (≈4 characters per token). Documented in HyperBotsCoreLoader.ts. */
  const DOMAIN_MAX = 25_000, LOADER_MAX = 4_000, PROMPT_MAX = 600;

  it(`keeps every domain's specs under ${DOMAIN_MAX} characters, and the always-sent catalog and prompt line small`, async () => {
    const core = await fixture();
    const registry = new HyperBotsTools(hyperBotsCoreTools({ request: core.request, userKey: core.userKey }));
    const groups = HYPER_BOTS_CORE_DOMAINS.map(domain => domain.group);
    const sizes = Object.fromEntries(groups.map(group => [group, JSON.stringify(registry.specs(hyperBotsCoreDomainTools(group))).length]));
    for (const group of groups) {
      expect(sizes[group], group).toBeGreaterThan(0);
      // Over budget: split the domain (as core-database and core-database-views are) rather than raise the limit.
      expect(sizes[group], group).toBeLessThan(DOMAIN_MAX);
    }
    // Sent on every request of every bot: the catalog tool listing every domain, and one system-prompt line.
    expect(JSON.stringify(hyperBotsCoreLoaderSpec(groups)).length).toBeLessThan(LOADER_MAX);
    expect(hyperBotsCorePrompt(groups).length).toBeLessThan(PROMPT_MAX);
  });
});
