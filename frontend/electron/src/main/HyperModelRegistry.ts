import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { hyperDecode, hyperEndpointUnavailable, hyperModels, hyperOptions, hyperRegistry, type HyperModelGroup, type HyperProvider } from '@shared/HyperModels';
import { validateEndpointUrl } from '@shared/openai-endpoint';
import { HyperBotsEngineError, hyperBotsReadEndpoint, hyperUnlockEndpoint, type HyperBotsEndpoint } from './HyperBotsEngine';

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

export async function saveHyperRegistry(directory: string, value: unknown) {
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
export async function hyperCatalog(directory: string, discover?: (request: Pick<HyperProvider, 'baseUrl' | 'protectedKey'>) => Promise<string[]>): Promise<HyperModelGroup[]> {
  const registry = await readHyperRegistry(directory);
  const primary = await hyperPrimarySettings(directory).catch(() => null);
  const enabled = registry.endpoints.filter(ep => ep.enabled);
  if (primary) enabled.unshift({ ...registry.primary, ...primary, id: 'primary', enabled: true });
  return Promise.all(enabled.map(async ep => {
    // Saved custom and discovered entries stay usable even while a server is offline.
    const live = discover ? await discover({ baseUrl: ep.baseUrl, protectedKey: ep.protectedKey }).catch(() => []) : [];
    const discovered = [...ep.discovered, ...live.filter(id => id.length <= 200)];
    return { id: ep.id, name: ep.name, defaultModel: ep.model, models: hyperModels({ ...ep, discovered }) };
  }));
}

export async function hyperRouteModel(directory: string, unprotect: (key: string) => Promise<string>, value: string): Promise<HyperBotsEndpoint> {
  const choice = hyperDecode(value);
  const registry = await readHyperRegistry(directory);
  const extra = registry.endpoints.find(ep => ep.id === choice.endpoint);
  if (!extra && choice.endpoint !== 'primary') throw new HyperBotsEngineError(hyperEndpointUnavailable);
  const endpoint = extra ? await unlock(extra, unprotect) : await hyperBotsReadEndpoint(directory, unprotect);
  const model = (extra ?? registry.primary).overrides.find(m => m.id === choice.id);
  return { ...endpoint, selection: { id: choice.id, ...hyperOptions(model, choice) } };
}

async function unlock(ep: HyperProvider, unprotect: (key: string) => Promise<string>) {
  if (!ep.enabled) throw new HyperBotsEngineError(hyperEndpointUnavailable);
  validateEndpointUrl(ep.baseUrl);
  return hyperUnlockEndpoint(ep.baseUrl, ep.model, ep.protectedKey, unprotect);
}
