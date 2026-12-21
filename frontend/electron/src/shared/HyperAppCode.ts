import { z } from 'zod';
import { HYPER_APP_ICONS_APP, HYPER_APP_COLORS, hyperAppKitManifest } from './HyperAppKitManifest';

export const HYPER_APP_CODE_LIMIT = 1024 * 1024;
export const HyperAppCodePath = z.string().regex(/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.(?:html|css|js|json|txt)$/).max(120);
const code = z.strictObject({
  format: z.literal('hyper-app-code'), version: z.union([z.literal(1),z.literal(2)]),
  name: z.string().trim().min(1).max(36), subtitle: z.string().max(140),
  icon: z.enum(HYPER_APP_ICONS_APP).default('grid'),
  color: z.enum(HYPER_APP_COLORS).default('ocean'),
  files: z.record(HyperAppCodePath, z.string()).refine(files => Object.hasOwn(files, 'index.html') && Object.keys(files).length <= 32),
});
export type HyperAppCode = z.infer<typeof code>;
export function hyperParseAppCode(source: string): HyperAppCode {
  if (new TextEncoder().encode(source).length > HYPER_APP_CODE_LIMIT) throw new Error('App code exceeds 1 MB.');
  const result=code.parse(JSON.parse(source));
  hyperAppKitManifest(result.files['app.json'],result.version===2);
  return result;
}
export function hyperIsAppCode(source: string) { return source.trimStart().startsWith('{'); }

export const HYPER_APP_BRIDGE_VERSION = 1;
export const HYPER_APP_STORAGE_QUOTA = 512 * 1024;
const key = z.string().min(1).max(120).refine(value => !['__proto__', 'prototype', 'constructor'].includes(value));
const base = { version: z.literal(1), channel: z.uuid(), id: z.uuid() };
/** Every accepted RPC is explicit; no arbitrary host method names or project IDs. */
export const HyperAppBridgeRequest = z.discriminatedUnion('method', [
  z.strictObject({ ...base, method: z.literal('context'), args: z.strictObject({}) }),
  z.strictObject({ ...base, method: z.literal('storage.get'), args: z.strictObject({ key }) }),
  z.strictObject({ ...base, method: z.literal('storage.set'), args: z.strictObject({ key, value: z.json() }) }),
  z.strictObject({ ...base, method: z.literal('storage.delete'), args: z.strictObject({ key }) }),
  z.strictObject({ ...base, method: z.literal('files.list'), args: z.strictObject({}) }),
  z.strictObject({ ...base, method: z.literal('files.read'), args: z.strictObject({ id: z.string().min(1).max(200), maxSize:z.number().int().min(160).max(2048).optional() }) }),
  z.strictObject({ ...base, method: z.literal('files.pick'), args: z.strictObject({}) }),
  z.strictObject({ ...base, method: z.literal('project.tasks'), args: z.strictObject({}) }),
  z.strictObject({ ...base, method: z.literal('project.files'), args: z.strictObject({}) }),
  z.strictObject({ ...base, method: z.literal('project.read'), args: z.strictObject({ name: z.string().min(1).max(160) }) }),
]);
export type HyperAppBridgeRequest = z.infer<typeof HyperAppBridgeRequest>;
export function hyperAppBridgeMessage(event: Pick<MessageEvent, 'source' | 'origin' | 'data'>, source: MessageEventSource | null, channel: string) {
  if (!source || event.source !== source || event.origin !== 'null') return;
  try {
    if (JSON.stringify(event.data).length > HYPER_APP_STORAGE_QUOTA + 2048) return;
    const parsed = HyperAppBridgeRequest.safeParse(event.data);
    if (parsed.success && parsed.data.channel === channel) return parsed.data;
  } catch { /* invalid, non-JSON or oversized messages have no authority */ }
}

export function hyperAppStorageMutation(data: Record<string, unknown>, request: HyperAppBridgeRequest) {
  const current = data.hyperCodeStorage;
  const values: Record<string, unknown> = Object.assign(Object.create(null), current && typeof current === 'object' ? current : {});
  if (request.method === 'storage.set') values[request.args.key] = request.args.value;
  if (request.method === 'storage.delete') delete values[request.args.key];
  if (new TextEncoder().encode(JSON.stringify(values)).length > HYPER_APP_STORAGE_QUOTA) throw new Error('App storage quota exceeded.');
  return values;
}
