import { z } from 'zod';

export const hyperEfforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const;
export type HyperEffort = typeof hyperEfforts[number];
export const hyperEndpointUnavailable = 'The selected endpoint is unavailable.';
export const hyperOpenCodeId = 'opencode/nemotron-3.5-super-vl-free';
const id = z.string().trim().min(1).max(200);
const model = z.object({
  id, name: z.string().max(100).optional(), custom: z.boolean().optional(), hidden: z.boolean().optional(),
  efforts: z.array(z.enum(hyperEfforts)).max(6).optional(), defaultEffort: z.enum(hyperEfforts).optional(),
  fast: z.boolean().optional(), images: z.boolean().optional(), tools: z.boolean().optional(),
});
export type HyperModel = z.infer<typeof model>;
const preferences = z.object({
  name: z.string().max(80), discovered: z.array(id), overrides: z.array(model),
});
export const hyperRegistrySchema = z.object({
  primary: preferences,
  endpoints: z.array(preferences.extend({
    id: z.uuid(), enabled: z.boolean(), baseUrl: z.string().trim().min(1), protectedKey: z.string(), model: id,
  })),
});
export type HyperRegistry = z.infer<typeof hyperRegistrySchema>;
export type HyperProvider = HyperRegistry['endpoints'][number];
export type HyperModelGroup = { id: string; name: string; models: HyperModel[]; defaultModel: string };

// Additive migration. Rust's endpoint file (including the protected key) stays unchanged.
export function hyperRegistry(saved?: unknown): HyperRegistry {
  return hyperRegistrySchema.parse(saved ?? { primary: { name: '', discovered: [], overrides: [] }, endpoints: [] });
}

export function hyperModels({ discovered, overrides, model }: HyperRegistry['primary'] & { model: string }): HyperModel[] {
  const byId = new Map(overrides.map(m => [m.id, m]));
  return [...new Set([...overrides.filter(m => m.custom).map(m => m.id), model, ...discovered])]
    .filter(Boolean).map(id => byId.get(id) ?? { id });
}

export function hyperOverride(models: HyperModel[], next: HyperModel) {
  return [...models.filter(m => m.id !== next.id), next];
}

// Outbox retries, scheduled jobs, settings and run plans already snapshot a model string.
// Keep legacy IDs literal on the primary and qualify choices which need extra routing data.
export type HyperChoice = { endpoint: string; id: string; effort?: HyperEffort; fast?: boolean };
export function hyperEncode({ endpoint, id, effort, fast }: HyperChoice) {
  if (endpoint === 'primary' && !effort && !fast && !id.startsWith('hyper:v1:')) return id;
  return `hyper:v1:${endpoint}:${effort ?? ''}:${fast ? 1 : 0}:${id}`;
}
export function hyperDecode(value: string): HyperChoice {
  const match = /^hyper:v1:(primary|opencode|[\da-f-]{36}):(none|minimal|low|medium|high|xhigh|):([01]):(.+)$/s.exec(value);
  return match ? { endpoint: match[1], effort: match[2] as HyperEffort || undefined, fast: match[3] === '1', id: match[4] }
    : { endpoint: 'primary', id: value };
}
export const hyperValidChoice = (value: string) => value.length <= 280 && hyperDecode(value).id.length <= 200;

export function hyperOptions(model: HyperModel | undefined, choice: HyperChoice) {
  const efforts = model?.efforts ?? [];
  const wanted = choice.effort ?? model?.defaultEffort;
  const effort = wanted && efforts.includes(wanted) ? wanted : efforts[0];
  return { effort, fast: !!model?.fast && !!choice.fast };
}
