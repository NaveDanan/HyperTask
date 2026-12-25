import { BrowserWindow, session } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { HyperAppCode } from '@shared/HyperAppCode';
import { hyperAppCapabilityKeys, hyperAppMockScript } from '@shared/HyperAppCapabilities/HyperAppCapabilityIndex';
import { hyperAppDatabase } from '@shared/HyperAppCapabilities/HyperAppDatabaseContract';
import { hyperAppFileTypeOf } from '@shared/HyperAppFileTypes';
import { HYPER_APP_SANDBOX } from '@shared/HyperAppSandbox';
import type { HyperBotUpload } from '@shared/HyperBotFiles';
import type { HyperAppAsset } from '@shared/HyperAppUploads';
import { HYPER_THEATRE_FIELD_TYPES, type HyperTheatreCheckResult, type HyperTheatreChecker, type HyperTheatreCompiled, type HyperTheatreFinding, type HyperTheatreFindingCode, type HyperTheatreSchema } from '@shared/HyperTheatre/HyperTheatreContract';
import { HyperAgentInfrastructureError } from './HyperAgentHarness';
import { hyperAppUploadAssets } from './HyperAppCheck';
import { HyperAppCheckTimeout, HyperAppInteractionCheck, hyperAppCheckCall, hyperAppStorageLost, type HyperAppInteraction } from './HyperAppInteractionCheck';
import { hyperTheatreDocument, type HyperTheatreDocumentOptions } from './HyperTheatreDocument';
import { HYPER_THEATRE_SAMPLE_FILES, hyperTheatreFileChooser } from './HyperTheatreFileChoice';
import { hyperTheatreProbeScript, type HyperTheatreInspection } from './HyperTheatreProbe';
import { hyperTheatreSheetSeed, type HyperTheatreSheetFile } from './HyperTheatreSheets';

export interface HyperTheatreCheckerOptions {
  uploads?: HyperBotUpload[]; assets?: HyperAppAsset[]; viewport?: { width: number; height: number };
  /** Attached spreadsheets as the real reader saw them (hyperTheatreReadSheets); readSheet answers with these. */
  sheets?: HyperTheatreSheetFile[] | Promise<HyperTheatreSheetFile[]>;
}

export const HYPER_THEATRE_CHECK_BUDGET = 45000;
export const HYPER_THEATRE_CHECK_HOST = 'hyper-app://check';
const READY_MS = 8000;
const BLOCKING = new Set<HyperTheatreFindingCode>(['compile', 'runtime-error', 'unhandled-rejection', 'crash', 'missing-module', 'missing-component', 'empty-render', 'data-lost', 'dropped-key', 'csp-violation', 'native-dialog', 'timeout']);
const KNOWN = new Set<string>([...BLOCKING, 'overflow-x', 'contrast', 'light-in-dark', 'small-target', 'tiny-text', 'console-error']);
const literal = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c');

/** Pane size clamped like the classic checker; the narrow pass is always 390 x 844. */
export function hyperTheatreViewport(viewport?: HyperTheatreCheckerOptions['viewport']) {
  return { width: Math.min(1440, Math.max(360, Math.round(viewport?.width || 720))), height: Math.min(1200, Math.max(600, Math.round(viewport?.height || 800))) };
}

/** Normalise a runtime or probe location to "path:line" for a file the app has; anything else is dropped. */
export function hyperTheatreAt(raw: unknown, files: readonly string[]): string | undefined {
  const match = /(?:hyper-app:\/\/code\/|\/)?((?:[\w.-]+\/)*[\w.-]+\.(?:tsx|ts|json|css)):(\d+)/.exec(String(raw ?? ''));
  return match && files.includes(match[1]) ? `${match[1]}:${Number(match[2])}` : undefined;
}

/** First line of an error message, without the "Uncaught" noise and the stack. */
function message(detail: unknown) {
  return String(detail ?? '').split('\n').find(line => line.trim())?.replace(/^\s*Uncaught\s+(?:\(in promise\)\s*)?/, '').trim() ?? '';
}
const clip = (text: string, max: number) => text.length > max ? text.slice(0, max - 1) + '…' : text;

/** Short, deduplicated findings: at most 4 per blocking code (12 total), 3 per warning code (10 total). */
export class HyperTheatreFindings {
  readonly blocking: HyperTheatreFinding[] = [];
  readonly warnings: HyperTheatreFinding[] = [];
  private seen = new Set<string>();
  constructor(private readonly files: readonly string[]) {}
  add(code: HyperTheatreFindingCode, detail: string, rawAt?: unknown, context?: string) {
    const at = hyperTheatreAt(rawAt, this.files) ?? hyperTheatreAt(detail, this.files);
    const blocking = BLOCKING.has(code), text = clip(message(detail), 200);
    // Warnings repeat across passes with different numbers; one per element is enough.
    const key = code + '|' + (at ?? '') + '|' + (blocking || !at ? text : '');
    if (!text || this.seen.has(key)) return;
    this.seen.add(key);
    const list = blocking ? this.blocking : this.warnings;
    // A timeout always gets in: it also keeps an unfinished result out of the cache.
    if ((list.length >= (blocking ? 12 : 10) && code !== 'timeout') || list.filter(finding => finding.code === code).length >= (blocking ? 4 : 3)) return;
    list.push({ code, detail: context ? `${text} (${context})` : text, ...(at ? { at } : {}) });
  }
  has(code?: HyperTheatreFindingCode) { return code ? this.blocking.some(finding => finding.code === code) : this.blocking.length > 0; }
}

const SAMPLES = {
  'en-US': { text: ['Morning walk', 'Read two chapters', 'Plan the weekend trip'], note: ['Bring a water bottle', 'Finish before Thursday', 'Worth trying again'],
    name: ['Dana Levi', 'Omer Cohen', 'Maya Ross'], tag: ['Home', 'Work', 'Health'], list: [['home', 'weekly'], ['work'], ['health', 'daily']] },
  he: { text: ['הליכת בוקר', 'לקרוא שני פרקים', 'לתכנן את הטיול בסוף השבוע'], note: ['לזכור להביא בקבוק מים', 'לסיים עד יום חמישי', 'שווה לנסות שוב'],
    name: ['דנה לוי', 'עומר כהן', 'מאיה רוס'], tag: ['בית', 'עבודה', 'בריאות'], list: [['בית', 'שבועי'], ['עבודה'], ['בריאות', 'יומי']] },
};
const localDate = (now: Date, days: number) => {
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};
function sample(field: string, type: string, index: number, locale: 'he' | 'en-US', now: Date): unknown {
  const words = SAMPLES[locale], name = field.toLowerCase();
  if (type === 'number') {
    const pick = /amount|price|cost|total|budget|salary|balance|sum|spent/.test(name) ? [42.5, 18, 120] : /rating|stars|score/.test(name) ? [4, 5, 3]
      : /minute|duration|mins/.test(name) ? [25, 50, 15] : /percent|progress/.test(name) ? [40, 75, 10] : /year/.test(name) ? [2024, 2025, 2026]
        : /qty|quantity|count|times|reps|servings|pages/.test(name) ? [2, 1, 4] : [3, 7, 12];
    return pick[index % 3];
  }
  if (type === 'date') return localDate(now, [0, 1, 3][index % 3]);
  if (type === 'boolean') return index % 2 === 0;
  if (type === 'list') return words.list[index % 3];
  if (/e-?mail/.test(name)) return `dana${index + 1}@example.com`;
  if (/url|link|website/.test(name)) return `https://example.com/${index + 1}`;
  if (/colou?r/.test(name)) return ['#4f7cff', '#2bb673', '#f2994a'][index % 3];
  if (/phone|tel/.test(name)) return `050-123-45${index}${index}`;
  if (/time|hour/.test(name)) return ['08:30', '12:15', '19:45'][index % 3];
  if (/note|desc|body|detail|comment|summary|content|memo/.test(name)) return words.note[index % 3];
  if (/name|author|person|owner|who|contact|friend/.test(name)) return words.name[index % 3];
  if (/category|tag|type|status|kind|group|label|priority|mood|area/.test(name)) return words.tag[index % 3];
  return words.text[index % 3];
}

/**
 * Pass 2 storage: everything pass 1 left (seeded data included); a declared collection that is
 * missing or empty gets three rows from its field types, with strings in the app's locale.
 * Keys of capability hooks (`db:<table>`) are not storage: their tables get rows from hyperTheatreTableFixtures. A key a
 * storage hook reads under that name anyway (`useCollection('db:books')`, the compiler's plainKeys) is storage and gets rows.
 */
export function hyperTheatreFixtures(schema: HyperTheatreSchema, storage: Record<string, unknown>, locale: 'he' | 'en-US', now = new Date(), plainKeys: readonly string[] = []): Record<string, unknown> {
  const fixtures: Record<string, unknown> = structuredClone(storage), prefixes = [...new Set(Object.values(hyperAppCapabilityKeys()))];
  for (const [key, fields] of Object.entries(schema)) {
    if (!plainKeys.includes(key) && prefixes.some(prefix => key.startsWith(prefix))) continue;
    const current = Object.hasOwn(fixtures, key) ? fixtures[key] : undefined;
    if (current != null && !(Array.isArray(current) && !current.length)) continue;
    fixtures[key] = [0, 1, 2].map(index => {
      const row: Record<string, unknown> = { id: `rehearsal-${key}-${index + 1}`, createdAt: now.getTime() - (3 - index) * 3600000 };
      for (const [field, type] of Object.entries(fields)) if (field !== 'id' && field !== 'createdAt' && (HYPER_THEATRE_FIELD_TYPES as readonly string[]).includes(type)) row[field] = sample(field, type, index, locale, now);
      return row;
    });
  }
  return fixtures;
}

/**
 * Passes 2 to 4 database: the tables as pass 1 left them. A table the app created (`db.schema`) but left empty
 * gets three rows from its field types plus one row whose fields are all empty (null), the way a row added
 * without them or imported from blank cells reads. Tables pass 1 never created are not made here, so the
 * app's `db.schema` still answers created:true for them; a table the app seeded keeps its own rows. The
 * rows go in through the stand-in itself, so they are stored exactly as the app's own writes would be.
 */
export function hyperTheatreTableFixtures(state: unknown, locale: 'he' | 'en-US', now = new Date()): Record<string, unknown> | undefined {
  if (!state || typeof state !== 'object') return undefined;
  const copy = structuredClone(state) as { db?: { tables?: Record<string, { fields?: Record<string, unknown>; rows?: unknown[] }> } };
  const tables = copy.db?.tables;
  if (!tables || typeof tables !== 'object') return copy;
  for (const [table, info] of Object.entries(tables)) {
    if (!info || !Array.isArray(info.rows) || info.rows.length) continue;
    const fields = Object.entries(info.fields ?? {}).filter((entry): entry is [string, string] => (HYPER_THEATRE_FIELD_TYPES as readonly unknown[]).includes(entry[1]));
    const rows = [0, 1, 2].map(index => ({ id: `rehearsal-${table}-${index + 1}`, createdAt: now.getTime() - (4 - index) * 3600000,
      ...Object.fromEntries(fields.map(([field, type]) => [field, sample(field, type, index, locale, now)])) }));
    rows.push({ id: `rehearsal-${table}-4`, createdAt: now.getTime() - 3600000, ...Object.fromEntries(fields.map(([field]) => [field, null])) });
    // A refused write changes nothing (the stand-in works on a copy): that table stays empty.
    hyperAppDatabase.mock['db.write']({ table, ops: rows.map(row => ({ op: 'add', row })) }, copy, 'db.write');
  }
  return copy;
}

/**
 * Passes 2 to 4 file library: two files the app keeps (a sheet and a picture), so file lists, previews and
 * layouts with files are rehearsed. Their bytes reach the page as {"hyper:blob"} values (hyperAppMockScript).
 */
export function hyperTheatreLibraryFixtures(now = new Date()) {
  const file = (sample: string, name: string, index: number) => {
    const source = HYPER_THEATRE_SAMPLE_FILES.find(item => item.name === sample)!, bytes = source.bytes(), at = now.getTime() - (3 - index) * 3600000;
    return { id: `rehearsal-file-${index}`, name, type: source.type, size: bytes.byteLength, createdAt: at, modifiedAt: at, data: { 'hyper:blob': Buffer.from(bytes).toString('base64'), type: source.type } };
  };
  return { files: [file('sample.csv', 'Q1 budget.csv', 1), file('sample.png', 'Whiteboard.png', 2)] };
}

/** Saved-schema key rules (HyperAppCode): the report comes from app code, so reserved names never reach an object here. */
/**
 * Saved keys whose data went missing. Collection rows must survive (new rows may be added); a scalar may legitimately
 * change on mount (a visit counter), so only its disappearance counts. A scalar reset to its default therefore passes.
 */
const lostKeys = (before: Record<string, unknown>, after: Record<string, unknown>, skip: string[] = []) => Object.keys(before).filter(key => !skip.includes(key)
  && (Array.isArray(before[key]) ? hyperAppStorageLost({ [key]: before[key] }, after) : !Object.hasOwn(after, key)));

const schemaKey = (key: string) => key.length >= 1 && key.length <= 120 && !['__proto__', 'prototype', 'constructor'].includes(key);
function mergeSchema(into: HyperTheatreSchema, from: unknown) {
  if (!from || typeof from !== 'object') return;
  for (const [key, fields] of Object.entries(from as Record<string, unknown>)) {
    if (!schemaKey(key) || !fields || typeof fields !== 'object') continue;
    const target = Object.hasOwn(into, key) ? into[key] : (into[key] = {});
    for (const [field, type] of Object.entries(fields as Record<string, unknown>)) {
      if (schemaKey(field) && !Object.hasOwn(target, field) && (HYPER_THEATRE_FIELD_TYPES as readonly string[]).includes(type as string)) target[field] = type as HyperTheatreSchema[string][string];
    }
  }
}

export interface HyperTheatreStageLoad {
  document: string; channel: string; theme: 'light' | 'dark'; width: number; height: number; storage: Record<string, unknown>;
  /** Starting state of the capability stand-ins by capability id (hyperAppMockScript seed). */
  mocks?: Record<string, Record<string, unknown>>;
}
/**
 * The hidden window, as the rehearsal sees it. Every method must settle on its own (hung
 * renderer included); the rehearsal adds the overall budget on top.
 */
export interface HyperTheatreStage {
  /** Opens the window; false when the interaction check could not attach (the rehearsal then runs without clicks). */
  start(): Promise<boolean>;
  /** Open a host page whose sandboxed srcdoc frame runs `document` against a mock bridge holding `storage`. */
  load(load: HyperTheatreStageLoad): Promise<void>;
  /** The frame posted `hyper-theatre-ready`. */
  ready(): Promise<boolean>;
  /** Probe reply, or null when the frame did not answer. */
  inspect(): Promise<HyperTheatreInspection | null>;
  /** `hyper-theatre-error` messages the frame posted (fallback when inspection fails). */
  posted(): Promise<{ message: string; at?: string }[]>;
  storage(): Promise<Record<string, unknown>>;
  /** State of one capability stand-in (`database`), or null when it has none yet. */
  mockState(id: string): Promise<unknown>;
  /** Same document again with the current storage. */
  reload(): Promise<void>;
  /** Interaction-check clicks; [] when the trusted check is unavailable. Destructive names are never clicked. */
  interact(): Promise<HyperAppInteraction[]>;
  /** Uncaught exceptions seen by the trusted check since the last load, with the control being clicked. */
  issues(): { detail: string; control?: string }[];
  /** Addresses the app frame tried to navigate to since the last load or reload (none reach the network). */
  left(): string[];
  /** JPEG data URL at most 720 px wide, or '' when the page could not be captured. */
  capture(): Promise<string>;
  crashed(): boolean;
  close(): Promise<void>;
}
export interface HyperTheatreRehearsalDeps {
  stage(signal: AbortSignal): HyperTheatreStage;
  document(app: HyperAppCode, options: HyperTheatreDocumentOptions): Promise<string>;
  locale: 'he' | 'en-US';
  viewport?: HyperTheatreCheckerOptions['viewport'];
  budgetMs?: number;
  now?: Date;
  /** Attached spreadsheets as the real reader saw them. */
  sheets?: HyperTheatreSheetFile[];
}

/** Race a stage call against the rehearsal signal so no stage can outlive the budget. */
function bounded<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let abort = () => {};
  return Promise.race([operation, new Promise<never>((_, reject) => { abort = () => reject(signal.reason); signal.addEventListener('abort', abort, { once: true }); })])
    .finally(() => signal.removeEventListener('abort', abort));
}

/**
 * The four rehearsal passes of docs/HYPER_THEATRE.md section 11 over an injected stage:
 * 1 light/empty (load errors stop here), 2 light/fixtures with clicks, reload and data-loss check
 * (shot `light`), 3 dark/fixtures, 4 390 x 844/fixtures (shot `narrow`).
 */
export async function hyperTheatreRehearse(app: HyperAppCode, compiled: HyperTheatreCompiled, owner: AbortSignal, deps: HyperTheatreRehearsalDeps): Promise<HyperTheatreCheckResult> {
  owner.throwIfAborted();
  const files = Object.keys(app.files), schema: HyperTheatreSchema = {}, shots: HyperTheatreCheckResult['shots'] = [];
  let findings = new HyperTheatreFindings(files);
  const result = (): HyperTheatreCheckResult => ({ blocking: findings.blocking, warnings: findings.warnings, schema, shots });
  if (!compiled.ok || compiled.diagnostics.some(item => item.severity === 'error')) {
    for (const item of compiled.diagnostics.filter(item => item.severity === 'error')) findings.add('compile', `[${item.code}] ${item.message}`, `${item.file}:${item.line}`);
    if (!findings.blocking.length) findings.add('compile', 'The app did not compile.');
    return result();
  }
  const budget = deps.budgetMs ?? HYPER_THEATRE_CHECK_BUDGET, pane = hyperTheatreViewport(deps.viewport);
  const signal = AbortSignal.any([owner, AbortSignal.timeout(budget)]);
  const sheets: HyperTheatreStageLoad['mocks'] = deps.sheets?.length ? { documents: hyperTheatreSheetSeed(deps.sheets) } : {};
  const fresh = () => {
    try { return deps.stage(signal); } catch (error) { throw new HyperAgentInfrastructureError('Rehearsal window failed: ' + clip(String(error instanceof Error ? error.message : error), 300)); }
  };
  let stage = fresh();
  const close = (closing: HyperTheatreStage) => Promise.race([closing.close().catch(() => {}), delay(3000, undefined, { ref: false })]);
  const run = <T>(operation: Promise<T>) => bounded(operation, signal);
  let context = 'while starting', loaded = false, current: HyperTheatreStageLoad | undefined;

  const record = (inspection: HyperTheatreInspection | null, label: string, clicked?: { detail: string; control?: string }[]) => {
    if (!inspection) return;
    const report = inspection.report, before = findings.blocking.length;
    if (!report) findings.add('runtime-error', 'The HyperTheatre runtime did not start; __hyperReport is missing.', undefined, label);
    for (const error of report?.errors ?? []) {
      const code = (KNOWN.has(error.code) ? error.code : 'runtime-error') as HyperTheatreFindingCode, text = message(error.detail);
      const control = text && clicked?.find(issue => issue.detail.includes(text))?.control;
      findings.add(code, code === 'console-error' ? 'console.error: ' + text : text, error.at, control ? `after clicking "${clip(control, 40)}"` : label);
    }
    // Exceptions the trusted check saw count on their own: the report lives in the app's frame and keeps at
    // most 100 entries, so an error after a click must not depend on it. Ones the report already has stay single.
    for (const issue of clicked ?? []) {
      const head = message(issue.detail).replace(/^\w*Error:\s*/, '').slice(0, 80);
      if (head && !findings.blocking.some(finding => finding.detail.includes(head))) findings.add('runtime-error', issue.detail, undefined, issue.control ? `after clicking "${clip(issue.control, 40)}"` : label);
    }
    mergeSchema(schema, report?.schema);
    // A blank page after an error is that error; only report emptiness on its own.
    if (!inspection.text && !inspection.media && findings.blocking.length === before && !report?.errors.some(error => BLOCKING.has(error.code as HyperTheatreFindingCode))) findings.add('empty-render', 'The app shows no visible text or content.', undefined, label);
    const where = `${inspection.width}px`;
    if (inspection.overflow) {
      if (!inspection.overflow.culprits.length) findings.add('overflow-x', `The page scrolls sideways: ${inspection.overflow.width}px of content in a ${where} viewport; let rows wrap.`, undefined, label);
      for (const spot of inspection.overflow.culprits) findings.add('overflow-x', spot.spill
        ? `${spot.what} is ${spot.width}px wide, but its content reaches ${spot.past}px past the edge of the ${where} viewport; let the text wrap, or clip it with truncate.`
        : `${spot.what} is ${spot.width}px wide and reaches ${spot.past}px past the edge of the ${where} viewport; ${Math.abs(spot.width - inspection.width) <= 1
        ? 'it is already full width, so remove its side margin or offset, or use w-full instead of w-screen or 100vw' : 'let it wrap or shrink'}.`, spot.at, label);
    }
    for (const spot of inspection.contrast) findings.add('contrast', `Text ${spot.what} has ${spot.ratio}:1 contrast (needs 3:1); use text-ink or text-muted on bg-bg/bg-surface.`, spot.at, label);
    if (inspection.theme === 'dark') for (const spot of inspection.light) findings.add('light-in-dark', `${spot.what} is a ${spot.width}x${spot.height}px near-white surface in dark mode; use bg-surface or bg-raised.`, spot.at, label);
    if (inspection.theme === 'dark') for (const spot of inspection.lines) findings.add('light-in-dark', `${spot.what} has a near-white border or divider in dark mode; use border-line or divide-line.`, spot.at, label);
    for (const spot of inspection.targets) findings.add('small-target', `${spot.what} is ${spot.width}x${spot.height}px; make tap targets at least 24px.`, spot.at, label);
    for (const spot of inspection.tiny) findings.add('tiny-text', `Text ${spot.what} is ${spot.size}px; use at least text-xs (12px).`, spot.at, label);
    // The runtime records console errors itself; the probe's copy only matters when the runtime is missing.
    if (!report) for (const line of inspection.console ?? []) findings.add('console-error', `console.error: ${line}`, undefined, label);
  };
  const awaitReady = async () => {
    const until = Date.now() + READY_MS;
    while (!await run(stage.ready())) {
      // A frame that left its page will never mount; inspect() reports where it went.
      if (Date.now() >= until || stage.left().length) return false;
      await delay(40, undefined, { signal });
    }
    return true;
  };
  /** Inspect; if the frame never answers, report what it posted and a timeout (or the page it left for). */
  const inspect = async (label: string, clicked?: { detail: string; control?: string }[]) => {
    const inspection = await run(stage.inspect()), left = stage.left();
    for (const url of left) findings.add('csp-violation', `The app tried to open ${url}; apps cannot leave their page or load web pages.`, undefined, label);
    if (inspection) { record(inspection, label, clicked); return inspection; }
    // The runtime posts only the text; its CSP reports read "<directive> blocked <url>".
    for (const posted of await run(stage.posted()).catch(() => [])) findings.add(/^[a-z-]+ blocked /.test(posted.message) ? 'csp-violation' : 'runtime-error', posted.message, posted.at, label);
    if (!left.length) findings.add('timeout', 'The app stopped answering; look for an endless loop or a state update on every render.', undefined, label);
    return null;
  };
  const open = async (label: string, theme: 'light' | 'dark', size: { width: number; height: number }, storage: Record<string, unknown>, mocks: HyperTheatreStageLoad['mocks']) => {
    context = label;
    const channel = randomUUID();
    const document = await run(deps.document(app, { channel, hostOrigin: HYPER_THEATRE_CHECK_HOST, locale: deps.locale, theme, compiled, probe: hyperTheatreProbeScript(channel, HYPER_THEATRE_CHECK_HOST) }));
    current = { document, channel, theme, ...size, storage, mocks };
    // From here the app is running: a load that hangs or times out is the app's doing, not the host's.
    loaded = true;
    await run(stage.load(current));
    const ready = await awaitReady(), before = findings.blocking.length;
    const inspection = await inspect(label);
    if (!ready && findings.blocking.length === before) findings.add('timeout', `The app did not finish mounting within ${READY_MS / 1000} s.`, undefined, label);
    return inspection;
  };

  try {
    // 1. Light, pane size, empty storage. Load errors end the check here. A fresh window sometimes fails to attach
    // the interaction check or to answer its first load (about 1 in 50 rehearsals): when starting throws or attaches
    // no interaction check, or the first open ends within the mount time with nothing but a timeout, both run once
    // more in a new window. A second window without the check still rehearses, without clicks.
    for (let attempt = 1; ; attempt++) {
      let again = false, began = Date.now();
      try {
        again = !await run(stage.start());
        began = Date.now();
        if (!again || attempt > 1) {
          await open('on first open with no data', 'light', pane, {}, sheets);
          again = findings.blocking.length > 0 && findings.blocking.every(finding => finding.code === 'timeout') && Date.now() - began < READY_MS;
        }
      } catch (error) {
        owner.throwIfAborted();
        // Starting failed, or the first open threw early (a stalled call); a load that ran out the mount time did not.
        if (attempt > 1 || signal.aborted || stage.crashed() || (loaded && Date.now() - began >= READY_MS)) throw error;
        again = true;
      }
      if (!again || attempt > 1) break;
      await close(stage);
      stage = fresh(); findings = new HyperTheatreFindings(files); loaded = false; context = 'while starting';
      for (const key of Object.keys(schema)) delete schema[key];
    }
    if (findings.has()) return result();
    const fixtures = hyperTheatreFixtures(schema, await run(stage.storage()), deps.locale, deps.now, compiled.plainKeys);
    // Tables the app created on the first open get sample rows (and keep any rows the app seeded itself); the
    // file library gets two files.
    const tables = hyperTheatreTableFixtures(await run(stage.mockState('database')), deps.locale, deps.now);
    const mocks = { ...sheets, files: hyperTheatreLibraryFixtures(deps.now), ...(tables ? { database: tables } : {}) };
    // 2. Light, fixtures: click through, reload, compare saved data.
    await open('with sample data', 'light', pane, fixtures, mocks);
    // An app that wipes saved data on mount would leave nothing for the reload check to compare.
    const opened = await run(stage.storage());
    const wiped = lostKeys(fixtures, opened);
    for (const key of wiped.slice(0, 3)) findings.add('data-lost', `Saved "${key}" changed or disappeared when the app opened; read it with useCollection/useStored and never overwrite it on mount.`);
    context = 'while clicking through the app';
    await run(stage.interact());
    await inspect(context, stage.issues());
    const saved = await run(stage.storage());
    context = 'after reload';
    await run(stage.reload());
    const reloaded = await awaitReady(), beforeReload = findings.blocking.length;
    const after = await inspect(context);
    if (!reloaded && findings.blocking.length === beforeReload) findings.add('timeout', `The app did not finish mounting within ${READY_MS / 1000} s.`, undefined, context);
    const kept = await run(stage.storage());
    const lost = lostKeys(saved, kept, wiped);
    for (const key of lost.slice(0, 3)) findings.add('data-lost', `Saved "${key}" changed or disappeared after reload; read it with useCollection/useStored and never overwrite it on mount.`);
    if (after) { const shot = await run(stage.capture()); if (shot) shots.push({ id: 'light', dataUrl: shot }); }
    // 3. Dark, fixtures.
    await open('in dark mode', 'dark', pane, fixtures, mocks);
    // 4. Phone width, fixtures.
    const narrow = await open('at 390px width', 'light', { width: 390, height: 844 }, fixtures, mocks);
    if (narrow) { const shot = await run(stage.capture()); if (shot) shots.push({ id: 'narrow', dataUrl: shot }); }
  } catch (error) {
    owner.throwIfAborted();
    if (error instanceof HyperAgentInfrastructureError) throw error;
    if (!loaded) throw new HyperAgentInfrastructureError('Rehearsal failed: ' + clip(String(error instanceof Error ? error.message : error), 300));
    else if (signal.aborted) findings.add('timeout', `Rehearsal ran past its ${budget / 1000} s budget; the app may be stuck in a loop or very slow to render.`, undefined, context);
    else if (stage.crashed()) findings.add('crash', 'The app renderer process stopped; look for runaway memory or recursion.', undefined, context);
    else if (error instanceof HyperAppCheckTimeout) findings.add('timeout', 'The app stopped responding; look for an endless loop or a state update on every render.', undefined, context);
    else findings.add('timeout', 'Rehearsal could not finish: ' + clip(String(error instanceof Error ? error.message : error), 160), undefined, context);
  } finally {
    await close(stage);
    // A cancel that arrived during cleanup still reaches the caller, after the window is gone.
    owner.throwIfAborted();
  }
  return result();
}

/**
 * The host page: mock bridge (version 1, writable false, no project, in-memory storage, capability mocks seeded
 * with `load.mocks`), probe relay, srcdoc frame. A stand-in answering `{hyperRefusal: code}` refuses the call
 * with that code, as the real host does for a file it cannot read.
 */
export function hyperTheatreHostPage(load: HyperTheatreStageLoad, locale: 'he' | 'en-US', assets: ReturnType<typeof hyperAppUploadAssets>) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body,iframe{margin:0;width:100%;height:100%;border:0;display:block;overflow:hidden}</style></head><body><iframe sandbox="${HYPER_APP_SANDBOX}" allow="focus-without-user-activation *"></iframe><script>
${hyperAppMockScript(load.mocks)}
const frame=document.querySelector('iframe'),channel=${literal(load.channel)},assets=${literal(assets)},source=${literal(load.document)};
let storage=${literal(load.storage)};window.hyperReports={};window.hyperErrors=[];window.hyperReady=false;window.hyperLoaded=false;
frame.addEventListener('load',()=>{window.hyperLoaded=true;});
addEventListener('message',e=>{const m=e.data;if(e.source!==frame.contentWindow||e.origin!=='null'||!m||m.channel!==channel)return;
if(m.type==='hyper-theatre-inspection'){window.hyperReports[m.id]=m;return;}
if(m.type==='hyper-theatre-ready'){window.hyperReady=true;return;}
if(m.type==='hyper-theatre-error'){if(window.hyperErrors.length<5)window.hyperErrors.push({message:String(m.message).slice(0,500),at:typeof m.at==='string'?m.at.slice(0,160):undefined});return;}
if(m.version!==1||typeof m.id!=='string')return;let result=null;
if(m.method==='context')result={locale:${literal(locale)},dir:${literal(locale === 'he' ? 'rtl' : 'ltr')},theme:${literal(load.theme)},writable:false,project:null};
if(m.method==='storage.get')result=Object.hasOwn(storage,m.args.key)?structuredClone(storage[m.args.key]):null;
if(m.method==='storage.set')storage[m.args.key]=structuredClone(m.args.value);if(m.method==='storage.delete')delete storage[m.args.key];
if(m.method==='files.list'||m.method==='files.pick')result=assets.map(({dataUrl,...info})=>info);
if(m.method==='files.read')result=assets.find(f=>f.id===m.args.id)||null;
if(m.method==='project.tasks'||m.method==='project.files')result=[];
if(m.method==='clipboard.write'||m.method==='project.open'||m.method==='project.openTask')result=true;
const mocked=hyperMock(m.method,m.args);if(mocked!==undefined)result=mocked;
if(mocked&&typeof mocked==='object'&&typeof mocked.hyperRefusal==='string'){frame.contentWindow.postMessage({version:1,channel,id:m.id,ok:false,error:mocked.hyperRefusal},'*');return;}
frame.contentWindow.postMessage({version:1,channel,id:m.id,ok:true,value:result},'*');});
window.hyperReload=()=>{window.hyperLoaded=false;window.hyperReady=false;window.hyperReports={};window.hyperErrors=[];frame.srcdoc=source;};
window.hyperInspect=id=>frame.contentWindow.postMessage({type:'hyper-theatre-inspect',channel,id},'*');
frame.srcdoc=source;
</script></body></html>`;
}

/** Hidden, isolated Electron window (HyperAppCheck isolation). Every call is bounded and `close` always destroys it. */
function hyperTheatreElectronStage(signal: AbortSignal, locale: 'he' | 'en-US', assets: ReturnType<typeof hyperAppUploadAssets>, uploads: HyperBotUpload[] = []): HyperTheatreStage {
  const isolated = session.fromPartition('hyper-theatre-check-' + randomUUID());
  isolated.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !/^(?:data:|blob:|about:|hyper-app:)/.test(details.url) }));
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false)); isolated.setPermissionCheckHandler(() => false);
  let host = '', crashed = false, stopped = false, bound = false, trusted: HyperAppInteractionCheck | null = null;
  // The srcdoc host page may carry Connection-Allowlist (docs section 1); it stops WebRTC from the frame.
  isolated.protocol.handle('hyper-app', () => new Response(host, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'connection-allowlist': '()' } }));
  // A click that opens a file chooser gets an attached file or a sample, never the system Open dialog.
  const chooser = hyperTheatreFileChooser(uploads.map(file => ({ name: file.name, type: hyperAppFileTypeOf(file.name), bytes: () => file.data })));
  const window = new BrowserWindow({ show: false, width: 720, height: 800, useContentSize: true, webPreferences: { session: isolated, sandbox: true, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false } });
  const stop = () => { stopped = true; if (!window.isDestroyed()) window.destroy(); };
  signal.addEventListener('abort', stop, { once: true });
  // Trusted clicks are user gestures, so SDK sound cues could otherwise play from a window nobody sees.
  window.webContents.setAudioMuted(true);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-frame-navigate', event => { if (!/^about:(?:srcdoc|blank)$/.test(event.url)) event.preventDefault(); });
  // will-frame-navigate does not fire for the app's srcdoc frame (Electron 44), so a frame that sets
  // location.href is only seen here. Requests stay blocked; the frame is left on an error page.
  let left: string[] = [];
  window.webContents.on('did-start-navigation', event => {
    if (!event.isMainFrame && !event.isSameDocument && !/^about:(?:srcdoc|blank)$/.test(event.url) && left.length < 3 && !left.includes(event.url.slice(0, 160))) left.push(event.url.slice(0, 160));
  });
  // Destroying a stuck window ends its renderer too; that is a timeout, not a crash.
  window.webContents.on('render-process-gone', () => { if (!stopped) crashed = true; });
  const execute = <T = any>(code: string, ms = 1500) => hyperAppCheckCall<T>(window.webContents.executeJavaScript(code), 'rehearsal inspection', signal, stop, ms);
  const framed = async (ms: number) => {
    const until = Date.now() + ms;
    while (!await execute<boolean>('window.hyperLoaded===true') && Date.now() < until) await delay(40, undefined, { signal });
    // A failed bind leaves the load without clicks or exception attribution, never fails it.
    bound = false;
    if (trusted) bound = await trusted.bind().then(() => true, error => { if (error instanceof HyperAppCheckTimeout || signal.aborted) throw error; return false; });
  };
  return {
    async start() {
      // Start the renderer before attaching the debugger (see HyperAppCheck).
      await hyperAppCheckCall(window.loadURL('about:blank'), 'starting renderer', signal, stop, 10000);
      trusted = await HyperAppInteractionCheck.open(window.webContents.debugger, signal, stop, chooser.choose);
      // An attach that timed out destroyed the window: that is the host failing, not the app.
      if (stopped) throw new Error('The rehearsal window stopped while the interaction check attached.');
      return !!trusted;
    },
    async load(load) {
      host = hyperTheatreHostPage(load, locale, assets); left = [];
      window.setContentSize(load.width, load.height);
      trusted?.begin();
      await hyperAppCheckCall(window.loadURL(HYPER_THEATRE_CHECK_HOST + '/' + load.channel), 'opening the app', signal, stop, 6000);
      await framed(3000);
    },
    ready: () => execute<boolean>('window.hyperReady===true'),
    async inspect() {
      const id = randomUUID();
      await execute(`window.hyperInspect(${literal(id)})`);
      const until = Date.now() + 4000;
      while (Date.now() < until) {
        const report = await execute<HyperTheatreInspection | undefined>(`window.hyperReports[${literal(id)}]`);
        if (report) return report;
        await delay(40, undefined, { signal });
      }
      return null;
    },
    posted: () => execute('window.hyperErrors'),
    storage: () => execute('structuredClone(storage)'),
    mockState: id => execute(`structuredClone(hyperMock.state(${literal(id)}))`),
    async reload() { trusted?.begin('reload'); left = []; await execute('window.hyperReload()'); await framed(3500); },
    async interact() {
      if (!trusted || !bound) return [];
      return trusted.interact().catch(error => { if (error instanceof HyperAppCheckTimeout || signal.aborted) throw error; return trusted?.interactions ?? []; });
    },
    issues: () => bound ? trusted?.issues().errors ?? [] : [],
    left: () => left.slice(),
    async capture() {
      const image = await hyperAppCheckCall(window.webContents.capturePage(), 'capturing the app', signal, stop, 5000);
      if (image.isEmpty()) return '';
      const sized = image.getSize().width > 720 ? image.resize({ width: 720, quality: 'good' }) : image;
      return 'data:image/jpeg;base64,' + sized.toJPEG(75).toString('base64');
    },
    crashed: () => crashed,
    async close() {
      trusted?.close(); signal.removeEventListener('abort', stop); stop();
      try { isolated.protocol.unhandle('hyper-app'); } catch { /* already gone */ }
      await isolated.clearStorageData().catch(() => {});
      await chooser.dispose();
    },
  };
}

/** Rehearsal in a hidden window: light, fixtures, dark and narrow passes with screenshots. */
export function hyperTheatreChecker(locale: 'he' | 'en-US', options: HyperTheatreCheckerOptions = {}): HyperTheatreChecker {
  const cache = new Map<string, HyperTheatreCheckResult>();
  return async (app, compiled, signal) => {
    signal.throwIfAborted();
    const key = createHash('sha256').update(JSON.stringify({ app, locale, viewport: options.viewport, uploads: options.uploads?.map(file => [file.name, createHash('sha256').update(file.data).digest('hex')]), assets: options.assets })).digest('hex');
    const cached = cache.get(key);
    if (cached) return structuredClone(cached);
    const assets = hyperAppUploadAssets(options.uploads, options.assets);
    const sheets = await options.sheets;
    signal.throwIfAborted();
    const result = await hyperTheatreRehearse(app, compiled, signal, {
      locale, viewport: options.viewport, document: hyperTheatreDocument, sheets,
      stage: stageSignal => hyperTheatreElectronStage(stageSignal, locale, assets, options.uploads),
    });
    if (!result.blocking.some(finding => finding.code === 'timeout')) {
      if (cache.size >= 8) cache.delete(cache.keys().next().value!);
      cache.set(key, structuredClone(result));
    }
    return result;
  };
}
