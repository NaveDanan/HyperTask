import { HYPER_BOTS_CORE_DOMAINS, HYPER_BOTS_CORE_LOADER, hyperBotIsCoreGroup, type HyperBotsCoreToolGroup } from '@shared/HyperBotsCoreTools';
import type { HyperBotsToolSpec } from './HyperBotsStore';
import type { HyperAgentFullHistory } from './HyperAgentTypes';

/*
 * How the model learns about core tools: a compact catalog, loaded per domain.
 *
 * Every request carries only the hypertask_core_tools spec (one summary line per domain: about 3,000 characters of tool
 * JSON with all 11 domains) plus a system-prompt line of under 400 characters. Calling it with a domain adds that
 * domain's full specs to the tool list for the rest of the run (derived from the run's transcript, so a resumed run
 * keeps them). Measured: domains are 1.4k–17.7k characters of JSON (≈0.4k–4.5k tokens); the largest, databases, is two
 * domains (core-database, core-database-views) so loading one stays small. HyperBotsCoreTools.test.ts keeps every domain
 * under 25,000 characters and the catalog and prompt line in bounds. Sending every domain's specs on every request to
 * every bot would cost far more than the one extra step a load takes. The load itself needs no approval: it changes
 * nothing and reads nothing from the app; each loaded tool still follows the owner's policy.
 */

const DOMAINS = new Map<string, { label: string; summary: string }>(HYPER_BOTS_CORE_DOMAINS.map(domain => [domain.group, domain]));

/** The catalog spec, listing the domains this run may load; null when none. */
export function hyperBotsCoreLoaderSpec(groups: readonly HyperBotsCoreToolGroup[]): HyperBotsToolSpec | null {
  if (!groups.length) return null;
  const list = groups.map(group => `${group}: ${DOMAINS.get(group)?.summary ?? group}`).join('; ');
  return { type: 'function', function: {
    name: HYPER_BOTS_CORE_LOADER,
    description: `HyperTask core tools let you do in the app what the owner can do in its window. Call this with a domain to add that domain's tools to your tool list for the rest of this request, then call them. Domains — ${list}.`,
    parameters: { type: 'object', additionalProperties: false, required: ['domain'], properties: { domain: { type: 'string', enum: [...groups] } } },
  } };
}

/** One short line for the system prompt, so the model looks for core tools before saying it cannot act in the app. */
export const hyperBotsCorePrompt = (groups: readonly HyperBotsCoreToolGroup[]) => groups.length
  ? `To act in the HyperTask app itself (${groups.map(group => DOMAINS.get(group)?.label ?? group).join(', ')}), load the matching core tools with ${HYPER_BOTS_CORE_LOADER}. Destructive actions wait for the owner's approval.`
  : '';

/** Domains this run loaded: a successful hypertask_core_tools result in the transcript. */
export function hyperBotsCoreLoaded(transcript: HyperAgentFullHistory): Set<HyperBotsCoreToolGroup> {
  const loaded = new Set<HyperBotsCoreToolGroup>();
  const calls = new Set<string>();
  for (const message of transcript) {
    if (message.role === 'assistant') for (const call of message.tool_calls ?? []) if (call.function?.name === HYPER_BOTS_CORE_LOADER) calls.add(call.id);
    if (message.role !== 'tool' || !calls.has(message.tool_call_id)) continue;
    try {
      const { loaded: group } = JSON.parse(message.content) as { loaded?: unknown };
      if (typeof group === 'string' && hyperBotIsCoreGroup(group)) loaded.add(group);
    } catch { /* an error result loads nothing */ }
  }
  return loaded;
}

/** The tool message for a hypertask_core_tools call. `specs` returns the tools of a domain this run may use. */
export function hyperBotsCoreLoad(raw: string, specs: (group: HyperBotsCoreToolGroup) => HyperBotsToolSpec[]): string {
  let domain: unknown;
  try { domain = (JSON.parse(raw) as { domain?: unknown } | null)?.domain; } catch { /* reported below */ }
  if (typeof domain !== 'string' || !hyperBotIsCoreGroup(domain)) {
    return JSON.stringify({ error: `${HYPER_BOTS_CORE_LOADER} takes {"domain": one of ${JSON.stringify([...DOMAINS.keys()])}}.` });
  }
  const tools = specs(domain);
  if (!tools.length) return JSON.stringify({ error: 'This domain is not available in this conversation.' });
  return JSON.stringify({ source: HYPER_BOTS_CORE_LOADER, loaded: domain, tools: tools.map(tool => ({ name: tool.function.name, description: tool.function.description })),
    note: 'These tools are now in your tool list. Look up IDs with the list tools; never guess an ID.' });
}
