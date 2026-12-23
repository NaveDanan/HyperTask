import { z } from 'zod';
import { HYPER_APP_ICONS_APP, HYPER_APP_COLORS, hyperAppKitManifest } from './HyperAppKitManifest';
import { HYPER_THEATRE_FIELD_TYPES, HYPER_THEATRE_WORLDS } from './HyperTheatre/HyperTheatreContract';

export const HYPER_APP_CODE_LIMIT = 1024 * 1024;
export const HYPER_APP_CODE_FILE_LIMIT = 32;
/** Classic (version 1/2) file paths; the classic builder's agent tools use this. */
export const HyperAppCodePath = z.string().regex(/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.(?:html|css|js|json|txt)$/).max(120);
/** Any saved file path: the classic extensions plus the TypeScript sources of version 3 (HyperTheatre). */
export const HyperAppFilePath = z.string().regex(/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.(?:html|css|js|json|txt|tsx|ts)$/).max(120);
const classicExtension = /\.(?:html|css|js|json|txt)$/;
const theatreExtension = /\.(?:tsx|ts|css|json|txt)$/;
const schemaKey = z.string().min(1).max(120).refine(value => !['__proto__', 'prototype', 'constructor'].includes(value));
const theatreOnly = ['world', 'hue', 'schema'] as const;
const code = z.strictObject({
  format: z.literal('hyper-app-code'), version: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  name: z.string().trim().min(1).max(36), subtitle: z.string().max(140),
  icon: z.enum(HYPER_APP_ICONS_APP).default('grid'),
  color: z.enum(HYPER_APP_COLORS).default('ocean'),
  files: z.record(HyperAppFilePath, z.string()),
  /** Version 3 only. Readers treat a missing world as 'paper'. */
  world: z.enum(HYPER_THEATRE_WORLDS).optional(),
  /** Version 3 only. Replaces the world's accent hue. */
  hue: z.number().int().min(0).max(359).optional(),
  /** Version 3 only. Declared fields per collection key (HyperTheatreSchema). */
  schema: z.record(schemaKey, z.record(schemaKey, z.enum(HYPER_THEATRE_FIELD_TYPES))).optional(),
}).superRefine((app, context) => {
  const paths = Object.keys(app.files);
  if (app.version === 3) {
    if (!Object.hasOwn(app.files, 'App.tsx') || paths.length > HYPER_APP_CODE_FILE_LIMIT) context.addIssue({ code: 'custom', path: ['files'], message: 'A version 3 app needs App.tsx and at most 32 files.' });
    for (const path of paths) if (!theatreExtension.test(path)) context.addIssue({ code: 'custom', path: ['files', path], message: 'A version 3 app allows only tsx, ts, css, json and txt files.' });
    return;
  }
  // Versions 1 and 2 accept exactly what they accepted before version 3 existed.
  if (!Object.hasOwn(app.files, 'index.html') || paths.length > HYPER_APP_CODE_FILE_LIMIT) context.addIssue({ code: 'custom', path: ['files'], message: 'Invalid input' });
  for (const path of paths) if (!classicExtension.test(path)) context.addIssue({ code: 'custom', path: ['files', path], message: 'Version 1 and 2 apps allow only html, css, js, json and txt files.' });
  for (const field of theatreOnly) if (app[field] !== undefined) context.addIssue({ code: 'custom', path: [field], message: `${field} needs version 3.` });
});
export type HyperAppCode = z.infer<typeof code>;
export function hyperParseAppCode(source: string): HyperAppCode {
  if (new TextEncoder().encode(source).length > HYPER_APP_CODE_LIMIT) throw new Error('App code exceeds 1 MB.');
  const result=code.parse(JSON.parse(source));
  if (result.version !== 3) hyperAppKitManifest(result.files['app.json'],result.version===2);
  return result;
}
export function hyperIsAppCode(source: string) { return source.trimStart().startsWith('{'); }
/** True when the source is a HyperTheatre (version 3) app. Reads only the header; never throws. */
export function hyperIsTheatreSource(source: string): boolean {
  try {
    const value: unknown = JSON.parse(source);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const header = value as { format?: unknown; version?: unknown };
    return header.format === 'hyper-app-code' && header.version === 3;
  } catch { return false; }
}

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
/** The ten methods of the original bridge, served by the host renderer without grants. */
export const HYPER_APP_LEGACY_METHODS: readonly string[] = HyperAppBridgeRequest.options.map(option => option.shape.method.value);
export function hyperAppBridgeMessage(event: Pick<MessageEvent, 'source' | 'origin' | 'data'>, source: MessageEventSource | null, channel: string) {
  if (!source || event.source !== source || event.origin !== 'null') return;
  try {
    if (JSON.stringify(event.data).length > HYPER_APP_STORAGE_QUOTA + 2048) return;
    const parsed = HyperAppBridgeRequest.safeParse(event.data);
    if (parsed.success && parsed.data.channel === channel) return parsed.data;
  } catch { /* invalid, non-JSON or oversized messages have no authority */ }
}

/** A call of a capability method (any `<area>.<verb>` that is not a legacy method), forwarded to main by the host. */
export interface HyperAppGenericRequest { id: string; method: string; args: unknown }
export type HyperAppBridgeRead =
  | { kind: 'legacy'; request: HyperAppBridgeRequest }
  | { kind: 'generic'; request: HyperAppGenericRequest }
  /** Not a valid request, but it names this channel and an id: answer it, or the app waits forever. */
  | { kind: 'refuse'; id: string; error: 'tooLarge' | 'badRequest' };
const GENERIC_METHOD = /^[a-z]+\.[a-zA-Z]+$/;
const GENERIC_JSON_BYTES = 16 * 1024 * 1024, GENERIC_BLOB_BYTES = 1024 * 1024 * 1024;
/**
 * Reads one message from the app frame. Legacy methods keep their exact schema and size guard. Any other method
 * name travels generically; its JSON (Blobs excluded) may be 16 MiB and its Blobs 1 GiB in all. A Blob
 * stringifies to `{}`, so it is measured by its size.
 */
export function hyperAppBridgeRead(event: Pick<MessageEvent, 'source' | 'origin' | 'data'>, source: MessageEventSource | null, channel: string): HyperAppBridgeRead | undefined {
  if (!source || event.source !== source || event.origin !== 'null') return;
  const data = event.data as { version?: unknown; channel?: unknown; id?: unknown; method?: unknown; args?: unknown } | null;
  if (!data || typeof data !== 'object' || data.version !== 1 || data.channel !== channel || typeof data.id !== 'string' || !z.uuid().safeParse(data.id).success) return;
  const id = data.id, method = data.method;
  if (typeof method === 'string' && HYPER_APP_LEGACY_METHODS.includes(method)) {
    let size: number;
    try { size = JSON.stringify(data).length; } catch { return { kind: 'refuse', id, error: 'badRequest' }; }
    if (size > HYPER_APP_STORAGE_QUOTA + 2048) return { kind: 'refuse', id, error: 'tooLarge' };
    const parsed = HyperAppBridgeRequest.safeParse(data);
    return parsed.success ? { kind: 'legacy', request: parsed.data } : { kind: 'refuse', id, error: 'badRequest' };
  }
  if (typeof method !== 'string' || !GENERIC_METHOD.test(method) || Object.keys(data).some(key => !['version', 'channel', 'id', 'method', 'args'].includes(key))) return { kind: 'refuse', id, error: 'badRequest' };
  let bytes = 0, json: string | undefined;
  try { json = JSON.stringify(data.args ?? {}, (_, value) => typeof Blob !== 'undefined' && value instanceof Blob ? (bytes += value.size, null) : value); }
  catch { return { kind: 'refuse', id, error: 'badRequest' }; }
  if ((json?.length ?? 0) > GENERIC_JSON_BYTES || bytes > GENERIC_BLOB_BYTES) return { kind: 'refuse', id, error: 'tooLarge' };
  return { kind: 'generic', request: { id, method, args: data.args ?? {} } };
}

export function hyperAppStorageMutation(data: Record<string, unknown>, request: HyperAppBridgeRequest) {
  const current = data.hyperCodeStorage;
  const values: Record<string, unknown> = Object.assign(Object.create(null), current && typeof current === 'object' ? current : {});
  if (request.method === 'storage.set') values[request.args.key] = request.args.value;
  if (request.method === 'storage.delete') delete values[request.args.key];
  if (new TextEncoder().encode(JSON.stringify(values)).length > HYPER_APP_STORAGE_QUOTA) throw new Error('App storage quota exceeded.');
  return values;
}
