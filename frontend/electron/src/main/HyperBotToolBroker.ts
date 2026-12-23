// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { HYPER_BOTS_TOOLS, hyperBotHasTool, hyperBotsToolPolicy, type HyperBotsSettings } from '@shared/HyperBots';
import { hyperBotsCoreFingerprint, hyperBotsCoreId } from './HyperBotsCoreKit';
import { HYPER_BOTS_MAX_RESULT, type HyperBotsToolRegistry } from './HyperBotsRuntime';

const list = 'hypertask_list_project_documents';
const search = 'hypertask_search_workspace';
// Pin the complete registry input schemas, including optional fields we withhold from MCP.
// A new registry version needs explicit review before these projections can be reused.
const supported = {
  [list]: {
    digest: 'bc38aad195b6cc7dcd41540c7dc758900ee043d53cf415b009116d9b0f74e36f',
    description: 'List document titles and IDs in the selected project.',
    args: z.strictObject({}),
  },
  [search]: {
    digest: '72ab427d19ee0cc6b948dd2a15017f805a9328217be1f77bc402f9cf7b8caaa0',
    description: 'Search page titles and document text under the selected project. Use up to 12 words.',
    args: z.strictObject({ query: z.string().min(1).max(200), limit: z.int().min(1).max(25).optional() }),
  },
};
const nameSchema = z.enum([list, search]);
const id = z.string().trim().min(1);
const grantSchema = z.strictObject({
  localOwnerOptIn: z.literal(true), ownerKey: id, workspaceId: id, projectId: hyperBotsCoreId('Selected project'),
  botId: id, botInstance: id, runId: id, attempt: z.int().nonnegative(), leaseEpoch: z.int().nonnegative(),
  credentialsRevision: id, modelId: id, verifiedContextTokens: z.int().min(120_000),
  tools: z.array(nameSchema).min(1).max(2), expiresAt: z.int(),
});
export type HyperBotReadGrant = z.infer<typeof grantSchema>;
export type HyperBotReadSpec = { name: string; description: string; inputSchema: Record<string, unknown> };

export interface HyperBotReadHost {
  tools: HyperBotsToolRegistry;
  /** Trusted, synchronous host state. Recompute from the current signed-in owner, invocation and policies.
   * Return null on revocation. Only the isolated supervisor can attest the full, normalized tool manifest.
   * ACP session/new alone cannot supply this evidence. */
  current(): {
    grant: HyperBotReadGrant;
    settings: HyperBotsSettings;
    session?: { sessionId: string; modelId: string; isolatedNoDelegationOrForks: true; effectiveTools: HyperBotReadSpec[] };
  } | null;
}

const denied = () => new Error('HyperTask read grant unavailable.');
const documents = z.object({ projectId: id, documents: z.array(z.object({
  documentId: id, title: z.string(), mode: z.string(), isRoot: z.boolean(),
})) });
const hits = z.object({ total: z.int(), items: z.array(z.object({
  type: z.literal('page'), id, title: z.string(), snippet: z.string().optional(),
})), scanned: z.object({ documents: z.int(), unreadable: z.int().optional() }), incomplete: z.string().optional() });

/** One local, owner-initiated turn. The relay never receives a grant, a registry or an account identifier. */
export class HyperBotToolBroker {
  private readonly grant: HyperBotReadGrant;
  private readonly manifest: HyperBotReadSpec[];
  private sessionId?: string;

  constructor(private readonly host: HyperBotReadHost, private readonly signal: AbortSignal) {
    const parsed = grantSchema.safeParse(host.current()?.grant);
    if (!parsed.success || new Set(parsed.data.tools).size !== parsed.data.tools.length) throw denied();
    this.grant = parsed.data;
    this.manifest = this.grant.tools.map(name => ({
      name, description: supported[name].description, inputSchema: z.toJSONSchema(supported[name].args),
    }));
    this.check();
  }

  get expiresAt() { return this.grant.expiresAt; }
  get modelId() { return this.grant.modelId; }

  check() {
    const now = this.host.current();
    const g = this.grant;
    if (this.signal.aborted || !now || Date.now() >= g.expiresAt || !isDeepStrictEqual(now.grant, g)) throw denied();
    const bot = now.settings.bots.find(item => item.id === g.botId);
    for (const name of g.tools) {
      const tool = this.host.tools.get(name);
      if (!bot || !hyperBotHasTool(bot, name) || hyperBotsToolPolicy(now.settings, bot, name) !== 'allow'
        || HYPER_BOTS_TOOLS[name].access !== 'read' || tool?.name !== name || tool.access !== 'read' || !tool.bind
        || hyperBotsCoreFingerprint([tool.parameters]) !== supported[name].digest) throw denied();
    }
    const session = now.session;
    if (this.sessionId && (session?.sessionId !== this.sessionId || session.modelId !== g.modelId
      || session.isolatedNoDelegationOrForks !== true || !isDeepStrictEqual(session.effectiveTools, this.manifest))) throw denied();
  }

  list() {
    this.check();
    return structuredClone(this.manifest);
  }

  /** Discovery is harmless. Require independent evidence before sending even the first prompt. */
  start(sessionId: string) {
    if (!sessionId || this.sessionId) throw denied();
    this.sessionId = sessionId;
    this.check();
  }

  async call(request: unknown) {
    this.check();
    const { name, arguments: input = {} } = z.object({ name: nameSchema, arguments: z.unknown().optional() }).parse(request);
    const g = this.grant;
    if (!this.sessionId || !g.tools.includes(name)) throw denied();
    const tool = this.host.tools.get(name)!;
    const args = supported[name].args.parse(input);
    const parsed = tool.parse(name === list ? { projectId: g.projectId }
      : { ...args, parentId: g.projectId, sources: ['titles', 'documents'] });
    const expected = hyperBotsCoreFingerprint(name === list
      ? [g.ownerKey, g.workspaceId, g.projectId, 'list-docs'] : [g.ownerKey, g.workspaceId]);
    const bound = await tool.bind!(parsed, this.signal, g.botId);
    this.check();
    if (bound.fingerprint !== expected || this.host.tools.get(name) !== tool) throw denied();
    const result = await tool.run(parsed, this.signal, expected, { delivery: null, botId: g.botId });
    this.check();
    // Omit ancestor paths, authoring instructions and reusable workspace cursors.
    const data = name === list ? documents.parse(result) : hits.parse(result);
    if ('projectId' in data && data.projectId !== g.projectId) throw denied();
    const text = JSON.stringify(data);
    if (text.length > HYPER_BOTS_MAX_RESULT) throw denied();
    return { content: [{ type: 'text', text }] };
  }
}
