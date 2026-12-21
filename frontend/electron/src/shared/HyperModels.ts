import { z } from 'zod';
import { hyperEfforts, hyperKnownEfforts, hyperKnownDefaultEffort, type HyperEffort, type HyperReasoning } from './HyperReasoning';

export { hyperEfforts, type HyperEffort };
export const hyperEndpointUnavailable = 'The selected endpoint is unavailable.';
const id = z.string().trim().min(1).max(200);
const reasoning = z.object({
  id, efforts: z.array(z.enum(hyperEfforts)).max(hyperEfforts.length), defaultEffort: z.enum(hyperEfforts).optional(),
});
const model = z.object({
  id, name: z.string().max(100).optional(), custom: z.boolean().optional(), hidden: z.boolean().optional(),
  efforts: reasoning.shape.efforts.optional(), defaultEffort: reasoning.shape.defaultEffort,
  fast: z.boolean().optional(), images: z.boolean().optional(), tools: z.boolean().optional(),
  contextWindow: z.number().int().min(4096).max(10000000).optional(),
  maxOutputTokens: z.number().int().min(1024).max(1000000).optional(),
});
export type HyperModel = z.infer<typeof model>;
const preferences = z.object({
  name: z.string().max(80), discovered: z.array(id), overrides: z.array(model),
  reported: z.array(reasoning).optional(),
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

export function hyperResolveModel(id: string, override?: HyperModel, reported?: HyperReasoning): HyperModel {
  const supported = reported?.efforts ?? hyperKnownEfforts(id);
  const levels = override?.efforts ?? supported;
  if (!levels) return override ?? { id };
  const efforts = hyperEfforts.filter(level => levels.includes(level) && (!supported || supported.includes(level)));
  const defaultEffort = [override?.defaultEffort, reported?.defaultEffort, hyperKnownDefaultEffort(id)].find(level => level && efforts.includes(level));
  return { id, ...override, efforts, defaultEffort };
}

export function hyperModels({ discovered, overrides, reported, model }: HyperRegistry['primary'] & { model: string }): HyperModel[] {
  const byId = new Map(overrides.map(m => [m.id, m]));
  const capabilities = new Map(reported?.map(m => [m.id, m]));
  return [...new Set([...overrides.filter(m => m.custom).map(m => m.id), model, ...discovered, ...capabilities.keys()])]
    .filter(Boolean).map(id => hyperResolveModel(id, byId.get(id), capabilities.get(id)));
}

export function hyperOverride(models: HyperModel[], next: HyperModel) {
  return [...models.filter(m => m.id !== next.id), next];
}

/** The edit dialog shows resolved values. Persist only deliberate changes to provider-owned capabilities. */
export function hyperEditedOverride(initial: HyperModel, edited: HyperModel, previous?: HyperModel): HyperModel {
  const next = { ...edited };
  const sameLevels = initial.efforts?.join(',') === edited.efforts?.join(',');
  if (sameLevels) {
    if (previous?.efforts) next.efforts = previous.efforts;
    else delete next.efforts;
  }
  if (initial.defaultEffort === edited.defaultEffort) {
    if (previous?.defaultEffort && (sameLevels || next.efforts?.includes(previous.defaultEffort))) {
      next.defaultEffort = previous.defaultEffort;
    } else delete next.defaultEffort;
  }
  return next;
}

// Outbox retries, scheduled jobs, settings and run plans already snapshot a model string.
// Keep legacy IDs literal on the primary and qualify choices which need extra routing data.
export type HyperChoice = { endpoint: string; id: string; effort?: HyperEffort; fast?: boolean };
export function hyperEncode({ endpoint, id, effort, fast }: HyperChoice) {
  if (endpoint === 'primary' && !effort && !fast && !id.startsWith('hyper:v1:')) return id;
  return `hyper:v1:${endpoint}:${effort ?? ''}:${fast ? 1 : 0}:${id}`;
}
export function hyperDecode(value: string): HyperChoice {
  const match = /^hyper:v1:(primary|opencode|[\da-f-]{36}):(none|minimal|low|medium|high|xhigh|max|):([01]):(.+)$/s.exec(value);
  return match ? { endpoint: match[1], effort: match[2] as HyperEffort || undefined, fast: match[3] === '1', id: match[4] }
    : { endpoint: 'primary', id: value };
}
export const hyperValidChoice = (value: string) => value.length <= 280 && hyperDecode(value).id.length <= 200;

export function hyperOptions(model: HyperModel | undefined, choice: HyperChoice) {
  const efforts = model?.efforts ?? [];
  const effort = [choice.effort, model?.defaultEffort].find(level => level && efforts.includes(level));
  return { effort, fast: !!model?.fast && !!choice.fast };
}
