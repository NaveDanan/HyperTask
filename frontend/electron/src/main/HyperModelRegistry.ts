import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { hyperDecode, hyperEfforts, hyperEndpointUnavailable, hyperModels, hyperOptions, hyperRegistry, hyperResolveModel, type HyperModelGroup, type HyperProvider } from '@shared/HyperModels';
import { validateEndpointUrl, type HyperModelDiscovery } from '@shared/openai-endpoint';
import { HyperBotsEngineError, hyperBotsReadEndpoint, hyperUnlockEndpoint, type HyperBotsEndpoint } from './HyperBotsEngine';
import { hyperKnownModelLimits } from '@shared/HyperModelLimits';

function registryFile(directory: string) {
  return path.join(directory, 'local_ai', 'hyper-models.json');
}

export async function readHyperRegistry(directory: string) {
  try { return hyperRegistry(JSON.parse(await fs.readFile(registryFile(directory), 'utf8'))); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return hyperRegistry();
    throw error;
  }
}

// An automatic catalogue refresh can finish while Settings is saving. Serialize the
// short read/modify/write step, never the network requests, with explicit saves.
let pendingWrite = Promise.resolve();
function queueWrite(write: () => Promise<void>) {
  const result = pendingWrite.then(write);
  pendingWrite = result.catch(() => {});
  return result;
}

export function saveHyperRegistry(directory: string, value: unknown) {
  return queueWrite(() => writeRegistry(directory, value));
}

async function writeRegistry(directory: string, value: unknown) {
  const registry = hyperRegistry(value);
  for (const ep of registry.endpoints) validateEndpointUrl(ep.baseUrl);
  const file = registryFile(directory);
  const temp = file + '.' + randomUUID();
  await fs.mkdir(path.dirname(file), { recursive: true });
  try {
    await fs.writeFile(temp, JSON.stringify(registry), { flush: true });
    await fs.rename(temp, file);
  } finally { await fs.rm(temp, { force: true }); }
}

export async function hyperPrimarySettings(directory: string) {
  const saved = JSON.parse(await fs.readFile(path.join(directory, 'local_ai', 'openai-endpoint.json'), 'utf8'));
  if (saved.enabled !== true || !saved.model || !saved.base_url) return null;
  return { model: String(saved.model), baseUrl: String(saved.base_url), protectedKey: String(saved.protected_key ?? '') };
}

// No credentials or server URLs in the picker, including for the primary.
export async function hyperCatalog(directory: string, discover?: (request: Pick<HyperProvider, 'baseUrl' | 'protectedKey'>) => Promise<HyperModelDiscovery | string[]>): Promise<HyperModelGroup[]> {
  const registry = await readHyperRegistry(directory);
  const primary = await hyperPrimarySettings(directory).catch(() => null);
  const enabled = registry.endpoints.filter(ep => ep.enabled);
  if (primary) enabled.unshift({ ...registry.primary, ...primary, id: 'primary', enabled: true });
  const changes = new Map<string, Pick<HyperProvider, 'discovered' | 'reported'>>();
  const groups = await Promise.all(enabled.map(async ep => {
    // Saved custom and discovered entries stay usable even while a server is offline.
    const live = await discover?.({ baseUrl: ep.baseUrl, protectedKey: ep.protectedKey }).catch(() => undefined);
    const ids = new Set(ep.discovered);
    const capabilities = new Map(ep.reported?.map(model => [model.id, model]));
    for (const raw of Array.isArray(live) ? live : live?.discovered ?? []) {
      const id = raw.trim();
      if (id && id.length <= 200) ids.add(id);
    }
    // No report for an ID means unknown. An explicit empty effort list disables reasoning.
    const reports = live && !Array.isArray(live) ? live.reported : [];
    for (const entry of reports) {
      const id = entry.id.trim();
      if (!id || id.length > 200) continue;
      const efforts = hyperEfforts.filter(level => entry.efforts.includes(level));
      const defaultEffort = efforts.find(level => level === entry.defaultEffort);
      capabilities.set(id, defaultEffort ? { id, efforts, defaultEffort } : { id, efforts });
    }
    const discovered = [...ids];
    const reported = capabilities.size ? [...capabilities.values()] : ep.reported;
    if (live && (JSON.stringify(discovered) !== JSON.stringify(ep.discovered) ||
        JSON.stringify(reported) !== JSON.stringify(ep.reported))) changes.set(ep.id, { discovered, reported });
    return { id: ep.id, name: ep.name, defaultModel: ep.model, models: hyperModels({ ...ep, discovered, reported }) };
  }));
  // Persist IDs and allowlisted levels together so jobs and retries resolve the same
  // options after restart. Never replace a newer settings edit with a stale fetch.
  if (changes.size) {
    let stale = false;
    await queueWrite(async () => {
      const current = await readHyperRegistry(directory);
      const currentPrimary = await hyperPrimarySettings(directory).catch(() => null);
      if (JSON.stringify(current) !== JSON.stringify(registry) || JSON.stringify(currentPrimary) !== JSON.stringify(primary)) {
        stale = true;
        return;
      }
      for (const [id, updates] of changes) {
        const target = id === 'primary' ? current.primary : current.endpoints.find(ep => ep.id === id);
        if (target) Object.assign(target, updates);
      }
      await writeRegistry(directory, current);
    });
    if (stale) return hyperCatalog(directory);
  }
  return groups;
}

export async function hyperRouteModel(directory: string, unprotect: (key: string) => Promise<string>, value: string): Promise<HyperBotsEndpoint> {
  const choice = hyperDecode(value);
  const registry = await readHyperRegistry(directory);
  const extra = registry.endpoints.find(ep => ep.id === choice.endpoint);
  if (!extra && choice.endpoint !== 'primary') throw new HyperBotsEngineError(hyperEndpointUnavailable);
  const endpoint = extra ? await unlock(extra, unprotect) : await hyperBotsReadEndpoint(directory, unprotect);
  const { overrides, reported } = extra ?? registry.primary;
  const model = hyperResolveModel(choice.id, overrides.find(m => m.id === choice.id), reported?.find(m => m.id === choice.id));
  const limits = { ...hyperKnownModelLimits(choice.id), ...model };
  return { ...endpoint, selection: { id: choice.id, ...hyperOptions(model, choice), contextWindow: limits.contextWindow, maxOutputTokens: limits.maxOutputTokens } };
}

async function unlock(ep: HyperProvider, unprotect: (key: string) => Promise<string>) {
  if (!ep.enabled) throw new HyperBotsEngineError(hyperEndpointUnavailable);
  validateEndpointUrl(ep.baseUrl);
  return hyperUnlockEndpoint(ep.baseUrl, ep.model, ep.protectedKey, unprotect);
}
