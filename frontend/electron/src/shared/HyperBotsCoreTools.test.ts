import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  HYPER_BOTS_DEFAULT_SETTINGS, HYPER_BOTS_TOOL_GROUPS, HYPER_BOTS_TOOLS, hyperBotHasTool, hyperBotSetPermissionLevel, hyperBotsToolPolicy,
  hyperBotsWithOutlookRemoval, hyperBotsWithProjectDocuments, hyperBotsWithProjectTools, hyperBotsWithDirectRooms, hyperBotWithoutCoreTools,
  type HyperBotConfig, type HyperBotsPermissionLevel, type HyperBotsSettings, type HyperBotsToolName,
} from './HyperBots';
import { hyperBotsCoreDomain } from './HyperBotsCoreDomain';
import { HYPER_BOTS_CORE_DOMAINS, HYPER_BOTS_CORE_GROUPS, HYPER_BOTS_CORE_TOOL_NAMES, HYPER_BOTS_CORE_TOOLS, hyperBotIsCoreGroup, hyperBotIsCoreTool, hyperBotsCoreDomainTools, type HyperBotsCoreToolName } from './HyperBotsCoreTools';

const levels: HyperBotsPermissionLevel[] = ['supervised', 'elevated', 'full'];
const bot = (over: Partial<HyperBotConfig> = {}): HyperBotConfig => ({ id: 'scout', name: 'Scout', instructions: '', model: '', tools: [], ...over });
const settings = (over: Partial<HyperBotsSettings> = {}): HyperBotsSettings => ({ ...structuredClone(HYPER_BOTS_DEFAULT_SETTINGS), ...over });
const destructive = HYPER_BOTS_CORE_TOOL_NAMES.filter(name => HYPER_BOTS_CORE_TOOLS[name].destructive);
/** Destructive tools and writes that overwrite existing content: both ask at every level without an explicit Allow. */
const explicit = HYPER_BOTS_CORE_TOOL_NAMES.filter(name => HYPER_BOTS_CORE_TOOLS[name].requiresExplicitAllow);
const reads = HYPER_BOTS_CORE_TOOL_NAMES.filter(name => HYPER_BOTS_CORE_TOOLS[name].access === 'read');
const writes = HYPER_BOTS_CORE_TOOL_NAMES.filter(name => HYPER_BOTS_CORE_TOOLS[name].access === 'write' && !HYPER_BOTS_CORE_TOOLS[name].requiresExplicitAllow);

describe('core-tool catalog', () => {
  it('merges every domain into HYPER_BOTS_TOOLS with its group, label and core flag', () => {
    expect(HYPER_BOTS_CORE_TOOL_NAMES.length).toBeGreaterThanOrEqual(15);
    for (const domain of HYPER_BOTS_CORE_DOMAINS) {
      expect(HYPER_BOTS_TOOL_GROUPS[domain.group]).toBe(domain.label);
      expect(hyperBotIsCoreGroup(domain.group)).toBe(true);
      expect(domain.summary.length).toBeLessThan(400);
      for (const [name, tool] of Object.entries(domain.tools)) {
        expect(name).toMatch(/^[a-z0-9_]{1,64}$/);
        expect(HYPER_BOTS_TOOLS[name as HyperBotsToolName]).toEqual(tool);
        expect(tool).toMatchObject({ core: true, group: domain.group, label: expect.any(String) });
        expect(hyperBotsCoreDomainTools(domain.group)).toContain(name);
      }
    }
    expect(Object.keys(HYPER_BOTS_CORE_GROUPS)).toEqual(HYPER_BOTS_CORE_DOMAINS.map(domain => domain.group));
    for (const [name, tool] of Object.entries(HYPER_BOTS_TOOLS)) expect(hyperBotIsCoreTool(name)).toBe(tool.core === true);
    for (const name of ['', '__proto__', 'constructor', 'outlook_list_events']) expect(hyperBotIsCoreTool(name)).toBe(false);
  });

  it('never lets a core name shadow a tool declared in HYPER_BOTS_TOOLS', () => {
    // The catalog spreads core tools last, which would silently replace an existing entry with the same name.
    const source = readFileSync(join(__dirname, 'HyperBots.ts'), 'utf8');
    for (const name of HYPER_BOTS_CORE_TOOL_NAMES) expect(source).not.toMatch(new RegExp(`^\\s*${name}:`, 'm'));
  });

  it('marks destructive tools as requiring an explicit allow; other explicit-allow tools are writes', () => {
    expect(destructive).toEqual(expect.arrayContaining(['hypertask_trash_page', 'hypertask_delete_page_permanently']));
    for (const name of HYPER_BOTS_CORE_TOOL_NAMES) {
      if (HYPER_BOTS_CORE_TOOLS[name].destructive) expect(HYPER_BOTS_CORE_TOOLS[name].requiresExplicitAllow).toBe(true);
      if (HYPER_BOTS_CORE_TOOLS[name].requiresExplicitAllow) expect(HYPER_BOTS_CORE_TOOLS[name].access).toBe('write');
    }
  });

  it('declares a domain in one call', () => {
    const domain = hyperBotsCoreDomain('core-example', 'Example', 'an example', {
      example_read: { access: 'read', label: 'Read examples' },
      example_remove: { access: 'write', label: 'Remove examples', destructive: true },
      example_overwrite: { access: 'write', label: 'Overwrite examples', requiresExplicitAllow: true },
      example_peek: { access: 'read', label: 'Peek', requiresExplicitAllow: true },
    });
    expect(domain.tools.example_read).toEqual({ access: 'read', label: 'Read examples', group: 'core-example', core: true });
    expect(domain.tools.example_remove).toEqual({ access: 'write', label: 'Remove examples', group: 'core-example', core: true, destructive: true, requiresExplicitAllow: true });
    expect(domain.tools.example_overwrite).toEqual({ access: 'write', label: 'Overwrite examples', group: 'core-example', core: true, requiresExplicitAllow: true });
    // A read never needs an explicit Allow: it follows the permission level.
    expect(domain.tools.example_peek).toEqual({ access: 'read', label: 'Peek', group: 'core-example', core: true });
  });

  it('does not add sign-out, account, workspace deletion, billing or workspace switching tools', () => {
    for (const name of HYPER_BOTS_CORE_TOOL_NAMES) expect(name).not.toMatch(/sign_?out|log_?out|account|delete_workspace|billing|subscription|switch_workspace|open_workspace/);
  });
});

describe('core-tool availability and policy', () => {
  it('is available to every bot without being in bot.tools', () => {
    const empty = bot({ tools: [] });
    for (const name of HYPER_BOTS_CORE_TOOL_NAMES) expect(hyperBotHasTool(empty, name)).toBe(true);
    expect(hyperBotHasTool(empty, 'outlook_list_events')).toBe(false);
    expect(hyperBotHasTool(bot({ tools: ['outlook_list_events'] }), 'outlook_list_events')).toBe(true);
    for (const stored of HYPER_BOTS_DEFAULT_SETTINGS.bots) expect(stored.tools.some(hyperBotIsCoreTool)).toBe(false);
  });

  it('strips core tools from a stored tool list without touching the others', () => {
    const stored = bot({ tools: ['outlook_list_events', 'hypertask_list_pages', 'hypertask_trash_page'] });
    expect(hyperBotWithoutCoreTools(stored).tools).toEqual(['outlook_list_events']);
    const clean = bot({ tools: ['outlook_list_events'] });
    expect(hyperBotWithoutCoreTools(clean)).toBe(clean);
  });

  it('reads ask at Supervised and run at Elevated and Full; writes run only at Full', () => {
    for (const level of levels) {
      const s = settings({ permissionLevel: level }), b = bot({ permissionLevel: level });
      for (const name of reads) expect(hyperBotsToolPolicy(s, b, name), `${name} at ${level}`).toBe(level === 'supervised' ? 'ask' : 'allow');
      for (const name of writes) expect(hyperBotsToolPolicy(s, b, name), `${name} at ${level}`).toBe(level === 'full' ? 'allow' : 'ask');
    }
  });

  it('destructive and overwriting tools ask at every level, and run only with the owner’s explicit per-tool Allow', () => {
    for (const level of levels) for (const name of explicit) {
      const s = settings({ permissionLevel: level });
      expect(hyperBotsToolPolicy(s, bot({ permissionLevel: level }), name), `${name} at ${level}`).toBe('ask');
      expect(hyperBotsToolPolicy(s, bot({ permissionLevel: level, toolPolicies: { [name]: 'allow' } }), name)).toBe('allow');
    }
    // Choosing a permission level clears per-tool Allow choices, so it never keeps an old Allow for a destructive tool.
    const allowed = bot({ permissionLevel: 'supervised', toolPolicies: { hypertask_trash_page: 'allow' } });
    expect(hyperBotsToolPolicy(settings(), hyperBotSetPermissionLevel(allowed, 'full'), 'hypertask_trash_page')).toBe('ask');
  });

  it('an owner’s per-tool Ask wins even at Full', () => {
    const name: HyperBotsCoreToolName = 'hypertask_create_page';
    expect(hyperBotsToolPolicy(settings(), bot({ permissionLevel: 'full', toolPolicies: { [name]: 'ask' } }), name)).toBe('ask');
    // A permission level change keeps every explicit Ask (and clears every Allow).
    const chosen = bot({ permissionLevel: 'supervised', toolPolicies: { [name]: 'ask', hypertask_list_pages: 'ask', hypertask_trash_page: 'allow' } });
    const raised = hyperBotSetPermissionLevel(chosen, 'full');
    expect(raised.toolPolicies).toEqual({ [name]: 'ask', hypertask_list_pages: 'ask' });
    expect(hyperBotsToolPolicy(settings(), raised, name)).toBe('ask');
    expect(hyperBotsToolPolicy(settings(), raised, 'hypertask_list_pages')).toBe('ask');
    expect(hyperBotSetPermissionLevel(bot({ toolPolicies: { hypertask_trash_page: 'allow' } }), 'full').toolPolicies).toBeUndefined();
  });

  it('settings migrations never auto-approve a core tool', () => {
    // A legacy install: no permission level, and every legacy read override set to Allow.
    const legacy: HyperBotsSettings = {
      version: 1, bots: [bot({ tools: ['outlook_list_events', 'hypertask_create_task', 'hypertask_list_projects', 'hypertask_update_task'] }), bot({ id: 'scribe', name: 'Scribe', tools: [] })],
      rooms: [{ id: 'ops', name: 'Ops', botIds: ['scout', 'scribe'] }],
      policy: { outlook_list_events: 'allow', outlook_get_event: 'allow', outlook_list_messages: 'allow', outlook_read_message: 'allow', outlook_search_people: 'allow' },
    };
    const migrated = hyperBotsWithOutlookRemoval(hyperBotsWithProjectDocuments(hyperBotsWithProjectTools(hyperBotsWithDirectRooms(legacy))));
    for (const stored of migrated.bots) {
      expect(stored.tools.some(hyperBotIsCoreTool)).toBe(false);
      expect(Object.keys(stored.toolPolicies ?? {}).some(hyperBotIsCoreTool)).toBe(false);
      for (const name of HYPER_BOTS_CORE_TOOL_NAMES) expect(hyperBotsToolPolicy(migrated, stored, name), name).toBe('ask');
    }
  });
});
