import type { HyperBotsCoreToolInfo } from './HyperBotsCoreDomain';
import { HYPER_BOTS_CORE_WORKSPACE } from './HyperBotsCoreWorkspace';
import { HYPER_BOTS_CORE_DATABASE, HYPER_BOTS_CORE_DATABASE_VIEWS } from './HyperBotsCoreDatabase';
import { HYPER_BOTS_CORE_DOCUMENTS } from './HyperBotsCoreDocuments';
import { HYPER_BOTS_CORE_SEARCH } from './HyperBotsCoreSearch';
import { HYPER_BOTS_CORE_PERSONAL } from './HyperBotsCorePersonal';
import { HYPER_BOTS_CORE_MEMBERS } from './HyperBotsCoreMembers';
import { HYPER_BOTS_CORE_TASK_HUB } from './HyperBotsCoreTaskHub';
import { HYPER_BOTS_CORE_SIDEBAR } from './HyperBotsCoreSidebar';
import { HYPER_BOTS_CORE_WINDOW } from './HyperBotsCoreWindow';
import { HYPER_BOTS_CORE_DESKTOP } from './HyperBotsCoreDesktop';

/*
 * HyperBots core tools: app-control tools every bot has without the owner enabling them ("core tools").
 *
 * - Always available: they are never stored in HyperBotConfig.tools (settings normalization strips them), and every
 *   bot is offered them through the hypertask_core_tools catalog (see src/main/HyperBotsCoreTools.ts).
 * - Hidden by default: Bot settings lists them only when Settings → Desktop → Developer mode is on. Approval cards
 *   always show them, with their label.
 * - Policy (hyperBotsToolPolicy in HyperBots.ts): an explicit per-tool choice comes first; otherwise reads ask at
 *   Supervised (one approval can cover the turn's reads) and run at Elevated and Full; writes ask unless the bot is on
 *   Full; destructive tools ask at every level unless the owner set an explicit per-tool Allow.
 *
 * Adding a domain (the full guide, with the approval rules and the generated tool list: docs/HYPER_BOT_CORE_TOOLS.md):
 *   1. src/shared/HyperBotsCore<Domain>.ts: `export const HYPER_BOTS_CORE_<DOMAIN> = hyperBotsCoreDomain('core-<domain>', label, summary, { tool_name: { access, label, destructive?, scope? } })`.
 *   2. Add it to HYPER_BOTS_CORE_DOMAINS below (the one-line catalog registration).
 *   3. src/main/HyperBotsCore<Domain>.ts: `export const hyperBotsCore<Domain>Tools: HyperBotsCoreFactory = context => [hyperBotsCoreTool(...), ...]`.
 *      Every tool binds: reads to hyperBotsCoreWorkspaceBinding, writes to a scope covering the account and workspace.
 *   4. Add the factory to HYPER_BOTS_CORE_FACTORIES in src/main/HyperBotsCoreTools.ts (the one-line runtime registration).
 * Tests check that every catalog tool has exactly one implementation, that every tool is bound to the workspace (or
 * declares `scope`), that each domain's specs stay small enough to load, and that the doc's tool list is current.
 */
export const HYPER_BOTS_CORE_DOMAINS = [
  HYPER_BOTS_CORE_WORKSPACE,
  HYPER_BOTS_CORE_DOCUMENTS,
  HYPER_BOTS_CORE_SEARCH,
  HYPER_BOTS_CORE_PERSONAL,
  HYPER_BOTS_CORE_MEMBERS,
  HYPER_BOTS_CORE_DATABASE,
  HYPER_BOTS_CORE_DATABASE_VIEWS,
  HYPER_BOTS_CORE_TASK_HUB,
  HYPER_BOTS_CORE_SIDEBAR,
  HYPER_BOTS_CORE_WINDOW,
  HYPER_BOTS_CORE_DESKTOP,
] as const;

type HyperBotsCoreDomainEntry = typeof HYPER_BOTS_CORE_DOMAINS[number];
export type HyperBotsCoreToolGroup = HyperBotsCoreDomainEntry['group'];
export type HyperBotsCoreToolName = HyperBotsCoreDomainEntry extends infer D ? D extends { tools: infer T } ? Extract<keyof T, string> : never : never;

function merge() {
  const tools: Record<string, HyperBotsCoreToolInfo> = {};
  for (const domain of HYPER_BOTS_CORE_DOMAINS) for (const [name, tool] of Object.entries(domain.tools)) {
    if (Object.hasOwn(tools, name)) throw new Error(`Core tool ${name} is declared twice.`);
    tools[name] = tool;
  }
  return tools as Record<HyperBotsCoreToolName, HyperBotsCoreToolInfo<HyperBotsCoreToolGroup>>;
}
export const HYPER_BOTS_CORE_TOOLS = merge();
export const HYPER_BOTS_CORE_GROUPS = Object.fromEntries(HYPER_BOTS_CORE_DOMAINS.map(domain => [domain.group, domain.label])) as Record<HyperBotsCoreToolGroup, string>;
export const HYPER_BOTS_CORE_TOOL_NAMES = Object.keys(HYPER_BOTS_CORE_TOOLS) as HyperBotsCoreToolName[];
export const hyperBotIsCoreTool = (name: string): name is HyperBotsCoreToolName => Object.hasOwn(HYPER_BOTS_CORE_TOOLS, name);
export const hyperBotIsCoreGroup = (group: string): group is HyperBotsCoreToolGroup => Object.hasOwn(HYPER_BOTS_CORE_GROUPS, group);
/** The internal catalog tool that loads a core domain's tools into the current request (no approval, no app change). */
export const HYPER_BOTS_CORE_LOADER = 'hypertask_core_tools';
export const hyperBotsCoreDomainTools = (group: HyperBotsCoreToolGroup) => HYPER_BOTS_CORE_TOOL_NAMES.filter(name => HYPER_BOTS_CORE_TOOLS[name].group === group);
