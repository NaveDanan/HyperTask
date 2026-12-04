// HyperBots core tools: the building block for one domain of app-control tools (see HyperBotsCoreTools.ts).
// This file has no imports from HyperBots.ts so domain files can be imported by it without an import cycle.

/**
 * One core tool as shown in Bot settings (Developer mode) and on approval cards.
 * - `access`: 'read' never changes anything (including opening a page in the window); 'write' changes app data.
 * - `destructive`: deletes, trashes, removes or is otherwise hard to undo or outward-facing. Destructive tools always
 *   ask, at every permission level, unless the owner set an explicit per-tool Allow (`requiresExplicitAllow`).
 * - `requiresExplicitAllow` without `destructive`: a write that overwrites existing content (like
 *   hypertask_update_document) also asks at every level unless explicitly allowed, but is not shown as destructive.
 * - `scope`: see HyperBotsCoreScope. Absent: the tool acts in the current workspace.
 */
export interface HyperBotsCoreToolInfo<G extends string = string> {
  access: 'read' | 'write';
  label: string;
  group: G;
  core: true;
  destructive?: true;
  requiresExplicitAllow?: true;
  scope?: HyperBotsCoreScope;
}

/**
 * A write that does not act in a workspace, so its approval card names no workspace:
 * - 'account': a setting of the signed-in account that applies in every workspace (appearance, date/time formats,
 *   notifications, display name);
 * - 'computer': a setting of the app on this computer (the window's colour theme).
 * Every other core tool acts in the current workspace: its approval card names the workspace (src/main/HyperBotsCoreTools.ts
 * adds it), its fingerprint covers it, and an approval of reads covers reads in that workspace only. Reads are always
 * workspace-bound, whatever they read.
 */
export type HyperBotsCoreScope = 'account' | 'computer';

/**
 * What a domain declares per tool; `group` and `core` are filled in by hyperBotsCoreDomain, and `requiresExplicitAllow`
 * for every destructive tool. A non-destructive write that overwrites existing content may set `requiresExplicitAllow`.
 */
export type HyperBotsCoreToolDeclaration = { access: 'read' | 'write'; label: string; destructive?: true; requiresExplicitAllow?: true; scope?: HyperBotsCoreScope };

export interface HyperBotsCoreDomainDefinition<G extends string, N extends string> {
  /** Settings/approval group id, e.g. 'core-workspace'. Also the domain id the model loads. */
  group: G;
  /** Heading shown under "Core tools" in Bot settings. */
  label: string;
  /** One line for the model's core-tool catalog: what this domain lets it do. Keep it short; it is sent on every request. */
  summary: string;
  tools: { readonly [K in N]: HyperBotsCoreToolInfo<G> };
}

/**
 * Declares a domain of core tools. Tool names must be lowercase snake case and unique across every tool, core or not
 * (the registry in HyperBotsCoreTools.ts checks this at startup in tests). A destructive tool always requires an
 * explicit per-tool Allow.
 */
export function hyperBotsCoreDomain<const G extends `core-${string}`, const T extends Record<string, HyperBotsCoreToolDeclaration>>(
  group: G, label: string, summary: string, tools: T,
): HyperBotsCoreDomainDefinition<G, Extract<keyof T, string>> {
  const entries = Object.entries(tools).map(([name, tool]) => [name, {
    access: tool.access, label: tool.label, group, core: true as const,
    ...(tool.destructive && { destructive: true as const, requiresExplicitAllow: true as const }),
    ...(tool.requiresExplicitAllow && tool.access === 'write' && { requiresExplicitAllow: true as const }),
    // Only a write can be workspace-independent: every read is bound to the workspace it runs in.
    ...(tool.scope && tool.access === 'write' && { scope: tool.scope }),
  }]);
  return { group, label, summary, tools: Object.fromEntries(entries) as HyperBotsCoreDomainDefinition<G, Extract<keyof T, string>>['tools'] };
}
