import { HYPER_BOTS_TOOLS, hyperBotIsCoreTool } from '@shared/HyperBots';
import { HYPER_BOTS_CORE_TOOL_NAMES, HYPER_BOTS_CORE_TOOLS, type HyperBotsCoreToolName } from '@shared/HyperBotsCoreTools';
import { hyperBotsCoreEvents, hyperBotsCoreVisible, hyperBotsCoreWorkspaceNamed, type HyperBotsCoreContext, type HyperBotsCoreFactory } from './HyperBotsCoreKit';
import { hyperBotsCoreWorkspaceTools } from './HyperBotsCoreWorkspace';
import { hyperBotsCoreDatabaseTools } from './HyperBotsCoreDatabase';
import { hyperBotsCoreDocumentsTools } from './HyperBotsCoreDocuments';
import { hyperBotsCoreSearchTools } from './HyperBotsCoreSearch';
import { hyperBotsCorePersonalTools } from './HyperBotsCorePersonal';
import { hyperBotsCoreMembersTools } from './HyperBotsCoreMembers';
import { hyperBotsCoreTaskHubTools } from './HyperBotsCoreTaskHub';
import { hyperBotsCoreSidebarTools } from './HyperBotsCoreSidebar';
import { hyperBotsCoreWindowTools } from './HyperBotsCoreWindow';
import { hyperBotsCoreDesktopTools } from './HyperBotsCoreDesktop';
import type { HyperBotsTool } from './HyperBotsRuntime';

export type { HyperBotsCoreContext, HyperBotsCoreFactory } from './HyperBotsCoreKit';

/**
 * Main-process implementations of every core-tool domain (catalog: src/shared/HyperBotsCoreTools.ts).
 * Registering a domain is one entry here; see the steps in the shared file. The bots runtime gets these through
 * hyperBotsCoreTools() in createHyperBots (src/main/index.ts), next to the connector tools.
 */
export const HYPER_BOTS_CORE_FACTORIES: readonly HyperBotsCoreFactory[] = [
  hyperBotsCoreWorkspaceTools,
  hyperBotsCoreDocumentsTools,
  hyperBotsCoreSearchTools,
  hyperBotsCorePersonalTools,
  hyperBotsCoreMembersTools,
  hyperBotsCoreDatabaseTools,
  hyperBotsCoreTaskHubTools,
  hyperBotsCoreSidebarTools,
  hyperBotsCoreWindowTools,
  hyperBotsCoreDesktopTools,
];

/**
 * Every core tool, checked against the shared catalog: a known core name, the catalog's access, no duplicates, and a
 * bind for every tool (a read binds to the account and workspace, hyperBotsCoreWorkspaceBinding). Each workspace write
 * (no catalog `scope`) is wrapped by hyperBotsCoreInWorkspace so its approval card names the workspace.
 */
export function hyperBotsCoreTools(context: HyperBotsCoreContext, factories: readonly HyperBotsCoreFactory[] = HYPER_BOTS_CORE_FACTORIES): HyperBotsTool[] {
  const tools = factories.flatMap(factory => factory(context));
  const seen = new Set<string>();
  for (const tool of tools) {
    if (!hyperBotIsCoreTool(tool.name)) throw new Error(`${tool.name} is not declared in the shared core-tool catalog.`);
    if (seen.has(tool.name)) throw new Error(`Core tool ${tool.name} is implemented twice.`);
    if (HYPER_BOTS_TOOLS[tool.name].access !== tool.access) throw new Error(`Core tool ${tool.name} must have access ${HYPER_BOTS_TOOLS[tool.name].access}.`);
    if (!tool.bind) throw new Error(`Core tool ${tool.name} needs bind(): every core tool is bound to the account and workspace it runs in.`);
    seen.add(tool.name);
  }
  return tools.map(tool => tool.access === 'write' && !HYPER_BOTS_CORE_TOOLS[tool.name as HyperBotsCoreToolName].scope ? hyperBotsCoreInWorkspace(context, tool) : tool);
}

/**
 * A workspace write whose approval card names the workspace it acts in (name and ID), as the reads' destination does.
 * The domain's own binding comes first and its fingerprint is unchanged (each one covers the workspace ID); the
 * workspace is read before it and checked again after it, so the card never names a workspace the call did not bind
 * to. A binding that already shows the workspace's ID (a database's Workspace row, a reminder's destination) is kept.
 */
export function hyperBotsCoreInWorkspace(context: HyperBotsCoreContext, tool: HyperBotsTool): HyperBotsTool {
  const bind = tool.bind!;
  return {
    ...tool,
    bind: async (args, signal, botId, toolContext) => {
      const core = hyperBotsCoreEvents(context, signal);
      const { workspaceId, label } = await hyperBotsCoreWorkspaceNamed(core);
      const binding = await bind(args, signal, botId, toolContext);
      await core.pin();
      const id = `ID ${hyperBotsCoreVisible(workspaceId)}`;
      // The exact ID: 'ID ws-1' does not name workspace ws-10.
      const names = (text: string) => text.split(id).slice(1).some(after => !/^[\w-]/.test(after));
      if ([binding.destination, ...(binding.card ?? []).map(row => row.value)].some(names)) return binding;
      return { ...binding, card: [{ label: 'Workspace', value: label }, ...binding.card ?? []] };
    },
  };
}
/** Catalog entries without an implementation (each must be implemented; a test asserts this is empty). */
export const hyperBotsCoreMissing = (tools: readonly HyperBotsTool[]) => HYPER_BOTS_CORE_TOOL_NAMES.filter(name => !tools.some(tool => tool.name === name));
