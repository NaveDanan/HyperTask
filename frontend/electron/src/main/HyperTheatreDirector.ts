import type { HyperAppBuildResult, HyperAppRequest } from '@shared/HyperApps';
import type { HyperAgentEvent, HyperAgentEventPayload, HyperAgentPlanStatus } from '@shared/HyperAgent';
import { hyperBotIsTextFile } from '@shared/HyperBotFiles';
import { hyperAppFileTypeOf } from '@shared/HyperAppFileTypes';
import { hyperAppCapabilityKeys } from '@shared/HyperAppCapabilities/HyperAppCapabilityIndex';
import { hyperIsTheatreSource, hyperParseAppCode, type HyperAppCode } from '@shared/HyperAppCode';
import {
  HYPER_THEATRE_FIELD_TYPES, HYPER_THEATRE_PLACEHOLDER,
  type HyperTheatreCheckResult, type HyperTheatreChecker, type HyperTheatreCompiled, type HyperTheatreFinding, type HyperTheatreSchema,
} from '@shared/HyperTheatre/HyperTheatreContract';
import type { HyperBotsEngine } from './HyperBotsEngine';
import type { HyperBotsChatMessage } from './HyperBotsStore';
import { createHyperAgentModel, type HyperAgentModel, type HyperAgentSample, type HyperAgentSampleInput } from './HyperAgentModel';
import { neutralizeHyperAgentTags } from './HyperAgentContext';
import type { HyperAppProgress } from './HyperAppTools';
import { hyperAppModelImage } from './HyperAppImages';
import { hyperAppUploadAssets } from './HyperAppCheck';
import { hyperTheatreCompile } from './HyperTheatreCompile';
import { hyperTheatreChecker } from './HyperTheatreCheck';
import { hyperTheatreReadSheets, hyperTheatreSheetColumns } from './HyperTheatreSheets';
import { HyperAgentInfrastructureError } from './HyperAgentHarness';
import {
  HyperTheatreReplyParser, hyperTheatreApply, hyperTheatreParseReply, HYPER_THEATRE_NAME_LIMIT,
  type HyperTheatreBlock, type HyperTheatreHeader, type HyperTheatreReply,
} from './HyperTheatreProtocol';
import {
  hyperTheatreContinueMessage, hyperTheatreKeyLabel, hyperTheatreLanguage, hyperTheatrePolishMessage, hyperTheatreRepairMessage, hyperTheatreReplySoFar,
  hyperTheatreSystemPrompt, hyperTheatreUserMessage, type HyperTheatreLanguage,
} from './HyperTheatrePrompts';

export interface HyperTheatreBuildOptions {
  model?: HyperAgentModel;
  events?(event: HyperAgentEvent): void;
  /** The compiler; defaults to hyperTheatreCompile. Tests and the smoke run inject one. */
  compile?(app: HyperAppCode): Promise<HyperTheatreCompiled>;
  /** Whole-build budget in milliseconds (default 30 minutes). */
  deadlineMs?: number;
}

/** Draft, one continuation, four repairs, one polish. */
export const HYPER_THEATRE_MAX_CALLS = 7;
const MAX_REPAIRS = 4;
/** Characters of each attached text file the model reads. */
const TEXT_EXTRACT_CHARS = 16000;
const DEADLINE_MS = 30 * 60 * 1000;
const PLAN: Record<HyperTheatreLanguage, string[]> = {
  'en-US': ['Design', 'Write', 'Rehearse', 'Polish'],
  he: ['עיצוב', 'כתיבה', 'חזרה', 'ליטוש'],
};

/** True when a build goes to HyperTheatre: new apps unless HYPER_APP_THEATRE=0, revisions of version 3 sources. */
export function hyperTheatreRoute(previous?: string): boolean {
  if (!previous) return process.env.HYPER_APP_THEATRE !== '0';
  return hyperIsTheatreSource(previous);
}

interface Take { app: HyperAppCode; result: HyperTheatreCheckResult; score: number; keys: string[] }
/** The compiler or the checker failed: not the model's fault, so no repair is attempted. */
class HyperTheatreInfrastructureError extends Error {}

const finding = (item: HyperTheatreFinding) => `${item.at ? item.at + ' ' : ''}[${item.code}] ${item.detail}`.slice(0, 2000);
const score = (result: HyperTheatreCheckResult) => result.blocking.length * 1000 + result.warnings.length;

/** Functions that work only where the host can serve them; `can` from 'hyper' says which. */
const ABILITIES = ['saveFile', 'removeBackground'] as const;
/**
 * An app that calls saveFile or removeBackground must show the control only when can.saveFile or can.removeBackground
 * is true; otherwise people meet a button that only shows an error. One finding per ability, at its first use.
 */
export function hyperTheatreUngatedFindings(app: HyperAppCode, compiled: HyperTheatreCompiled): HyperTheatreFinding[] {
  const found: HyperTheatreFinding[] = [];
  const sources = Object.values(app.files).join('\n');
  // `can`, or the name an import gives it (import { can as caps } from 'hyper').
  const gates = ['can', ...[...sources.matchAll(/\bcan\s+as\s+([A-Za-z_$][\w$]*)/g)].map(match => match[1]!)].map(gate => gate.replace(/\$/g, '\\$')).join('|');
  for (const name of ABILITIES) {
    // Babel's CommonJS output reads every 'hyper' import (also the ones the compiler adds) as _hyper.name.
    const module = compiled.modules.find(item => new RegExp(`\\b_hyper\\d*\\.${name}\\b`).test(item.code));
    if (!module || new RegExp(`(?<![\\w$])(?:${gates})\\s*(?:\\?\\.|\\.)\\s*${name}\\b|(?<![\\w$])(?:${gates})\\s*\\[\\s*['"\`]${name}`).test(sources)) continue;
    const lines = (app.files[module.path] ?? '').split('\n'), uses = (text: string) => new RegExp(`\\b${name}\\b`).test(text);
    const line = lines.findIndex(text => uses(text) && !/^\s*import\b/.test(text)) + 1 || lines.findIndex(uses) + 1 || 1;
    found.push({ code: 'compile', at: `${module.path}:${line}`,
      detail: `${name} works only where this HyperTask can do it. Render the control that calls it only when can.${name} is true: {can.${name} && <Button ...>}.` });
  }
  return found;
}

function mergeSchema(...schemas: (HyperTheatreSchema | undefined)[]): HyperTheatreSchema | undefined {
  const merged: HyperTheatreSchema = Object.create(null); // a key such as "toString" is a key, not an inherited entry
  const bad = (key: string) => !key || key.length > 120 || ['__proto__', 'prototype', 'constructor'].includes(key);
  for (const schema of schemas) for (const [key, fields] of Object.entries(schema ?? {})) {
    if (bad(key) || !fields || typeof fields !== 'object') continue;
    const target = merged[key] ??= {};
    for (const [field, type] of Object.entries(fields)) if (!bad(field) && (HYPER_THEATRE_FIELD_TYPES as readonly string[]).includes(type)) target[field] = type;
  }
  return Object.keys(merged).length ? merged : undefined;
}

/** A saved field name or type, quoted as data: the app chose it, so it cannot end the framing around it. */
const quoted = (value: string) => JSON.stringify(value).replaceAll('<', '\\u003c');

/** Build or revise a version 3 app: draft, compile, rehearse, repair, polish, publish (docs/HYPER_THEATRE.md section 10). */
export async function buildHyperTheatre(input: HyperAppRequest, progress: HyperAppProgress, signal: AbortSignal, engine: HyperBotsEngine,
  checker?: HyperTheatreChecker, options: HyperTheatreBuildOptions = {}): Promise<HyperAppBuildResult> {
  if (!input.transport?.model) throw new Error('Model endpoint unavailable.');
  const language = hyperTheatreLanguage(input);
  // A placeholder-only source (a fresh app the studio already saved) is a new app; its world and hue still apply.
  const style = input.previous ? hyperParseAppCode(input.previous) : undefined;
  if (style && style.version !== 3) throw new Error('HyperTheatre revises only version 3 apps.');
  const previous = style && style.files['App.tsx'] !== HYPER_THEATRE_PLACEHOLDER ? style : undefined;
  // Attached spreadsheets, read once by the real worker: the model gets their column names, the rehearsal their rows.
  const sheets = hyperTheatreReadSheets(input.uploads, signal);
  const check = checker ?? hyperTheatreChecker(language, { uploads: input.uploads, assets: input.assets, viewport: input.viewport, sheets });
  const compile = options.compile ?? hyperTheatreCompile;

  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new Error('The build ran out of time.')), options.deadlineMs ?? DEADLINE_MS);
  const run = AbortSignal.any([signal, deadline.signal]);

  let seq = 0;
  const emit = (payload: HyperAgentEventPayload) => {
    if (!signal.aborted) options.events?.({ ...payload, seq: ++seq, at: Date.now(), scope: { kind: 'app-build', id: input.id } });
  };
  const statuses: HyperAgentPlanStatus[] = ['pending', 'pending', 'pending', 'pending'];
  const plan = (index: number, status: HyperAgentPlanStatus) => {
    if (statuses[index] === status) return;
    for (let before = 0; before < index; before++) if (statuses[before] !== 'cancelled') statuses[before] = 'completed';
    statuses[index] = status;
    emit({ kind: 'plan.updated', plan: { plan: PLAN[language].map((step, at) => ({ step, status: statuses[at]! })), updatedAt: new Date().toISOString() } });
  };

  let live: ReturnType<typeof stream> | undefined;
  const model = options.model ?? createHyperAgentModel(engine, { retry: update => { live?.reset(); emit({ kind: 'retry.scheduled', ...update }); } });
  const limits = await (model.limits?.(input.transport.model) ?? engine.modelLimits?.(input.transport.model))?.catch(() => undefined);
  const maxOutputTokens = Math.max(1024, Math.min(16000, limits?.maxOutputTokens ?? 16000));
  const system = hyperTheatreSystemPrompt(language);
  const fileBudget = Math.max(4000, (limits?.contextWindow ?? 32000) - maxOutputTokens - Math.ceil(Buffer.byteLength(system) / 3) - 3000);

  // Keys the person's data lives under. A published app's schema lists every key it reads (useStored keys with no
  // fields); a source without a schema falls back to its compiled useCollection/useStored keys.
  let previousKeys: string[] = Object.keys(previous?.schema ?? {});
  // Drafts carry only those keys, never their own, so a build continued from a draft guards the saved data and
  // nothing the draft merely tried. An empty schema means no data is saved yet.
  const keptSchema = () => mergeSchema(previous?.schema, keySchema(previousKeys)) ?? {};
  // Capability names ('db:books') the previous app read through useCollection or useStored: data it keeps in the
  // key-value store under that name, which must stay readable the same way (AGENTS.md: data paths stay compatible).
  const previousPlain = new Set<string>(), previousTableKeys = new Set<string>();

  // Header state: the previous app's look survives unless a reply's header sets it.
  let header: HyperTheatreHeader = {};
  const fallbackName = [...input.request.replace(/\s+/g, ' ').trim()].slice(0, HYPER_THEATRE_NAME_LIMIT).join('').trim() || 'Hyper App';
  const compose = (files: Record<string, string>, head: HyperTheatreHeader = header): HyperAppCode => {
    const app: HyperAppCode = {
      format: 'hyper-app-code', version: 3, name: head.name ?? style?.name ?? fallbackName, subtitle: head.subtitle ?? style?.subtitle ?? '',
      icon: head.icon ?? style?.icon ?? 'grid', color: head.color ?? style?.color ?? 'ocean', files: { ...files },
    };
    const world = head.world ?? style?.world, hue = head.hue ?? style?.hue, schema = keptSchema();
    if (world) app.world = world;
    if (hue !== undefined) app.hue = hue;
    app.schema = schema;
    return app;
  };
  const sourceOf = (app: HyperAppCode) => JSON.stringify(app);

  // Live assembly: the stream drives progress only; the final message is parsed again and is authoritative.
  function stream(start: Record<string, string>, announce: boolean) {
    let parser = new HyperTheatreReplyParser(), files = { ...start }, head = { ...header }, queue = Promise.resolve(), generation = 0, shown = false;
    const self = {
      push(text: string) {
        for (const event of parser.push(text)) {
          if (event.kind === 'header') {
            head = { ...head, ...Object.fromEntries(Object.entries(event.header).filter(([, value]) => value !== undefined)) };
            if (announce && !shown) { shown = true; progress(sourceOf(compose({ 'App.tsx': HYPER_THEATRE_PLACEHOLDER }, head)), false, 'generate', head.name); }
            continue;
          }
          const applied = hyperTheatreApply(files, [event.block]);
          if (!applied.changed.length) continue;
          files = applied.files;
          const snapshot = compose(files, head), path = event.block.path, at = generation;
          queue = queue.then(async () => {
            if (at !== generation || run.aborted) return;
            try {
              const compiled = await compile(snapshot);
              if (at === generation && !run.aborted && compiled.modules.some(module => module.path === 'App.tsx')) progress(sourceOf(snapshot), false, 'edit', path);
            } catch { /* live previews are best effort */ }
          });
        }
      },
      reset() { generation++; parser = new HyperTheatreReplyParser(); files = { ...start }; head = { ...header }; },
      settle: () => queue,
    };
    return self;
  }

  let calls = 0;
  const ask = async (messages: HyperBotsChatMessage[], liveStart?: Record<string, string>, announce = false): Promise<HyperTheatreReply> => {
    calls++;
    live = liveStart ? stream(liveStart, announce) : undefined;
    const current = live;
    try {
      const sample = await model.sample({
        model: input.transport.model, messages, tools: [], toolChoice: 'none', maxOutputTokens, reasoning: true, stream: true, timeoutMs: 900000,
        onDelta: text => { if (live === current) current?.push(text); },
      }, run);
      await current?.settle();
      const reply = hyperTheatreParseReply(sample.message.content ?? '');
      if (sample.finish === 'length' && !reply.ended) reply.truncated = true;
      return reply;
    } finally { live = undefined; }
  };

  const evaluate = async (app: HyperAppCode, extra: HyperTheatreFinding[] = []): Promise<Take> => {
    const blocking = [...extra];
    let valid: HyperAppCode | undefined;
    try { valid = hyperParseAppCode(sourceOf(app)); }
    catch (error) { blocking.push({ code: 'compile', detail: 'The app is not a valid source: ' + (error instanceof Error ? error.message : String(error)).slice(0, 400) + '. Keep to at most 6 tsx/ts/css/json files.' }); }
    if (app.files['App.tsx'] === HYPER_THEATRE_PLACEHOLDER)
      blocking.push({ code: 'compile', detail: 'App.tsx is missing. Send the whole App.tsx with export default function App().', at: 'App.tsx:1' });
    let result: HyperTheatreCheckResult = { blocking, warnings: [], schema: {}, shots: [] }, keys: string[] = [];
    if (valid) {
      let compiled: HyperTheatreCompiled;
      try { compiled = await compile(valid); }
      catch (error) { run.throwIfAborted(); throw new HyperTheatreInfrastructureError('The compiler failed: ' + (error instanceof Error ? error.message : String(error))); }
      keys = compiled.keys;
      for (const item of compiled.diagnostics) if (item.severity === 'error') blocking.push({ code: 'compile', detail: `${item.code}: ${item.message}`, at: `${item.file}:${item.line}` });
      blocking.push(...hyperTheatreUngatedFindings(valid, compiled));
      if (!blocking.length) {
        progress(sourceOf(valid), false, 'validate');
        let checked: HyperTheatreCheckResult;
        try {
          // A rehearsal window that fails to start or attach is the host's problem, not the app's: try a fresh one once.
          try { checked = await check(valid, compiled, run); }
          catch (error) { run.throwIfAborted(); if (!(error instanceof HyperAgentInfrastructureError)) throw error; checked = await check(valid, compiled, run); }
        }
        catch (error) { run.throwIfAborted(); throw new HyperTheatreInfrastructureError('The rehearsal failed: ' + (error instanceof Error ? error.message : String(error))); }
        run.throwIfAborted();
        // The compiler's warnings (an unknown icon, children a component ignores) are fixable, so the model sees them too.
        // Not the wrong-hook warning for a name the previous app already keeps its own data under: it stays as it is.
        const compileWarnings = compiled.diagnostics.filter(item => item.severity === 'warning' && ![...previousPlain].some(key => item.message.startsWith(`"${key}" is the saved name of`))).map(item => ({ code: 'compile' as const, detail: `${item.code}: ${item.message}`, at: `${item.file}:${item.line}` }));
        result = { blocking: [...checked.blocking], warnings: [...compileWarnings, ...checked.warnings], schema: checked.schema ?? {}, shots: checked.shots ?? [] };
        const kept = new Set([...compiled.keys, ...Object.keys(result.schema)]);
        // A capability name ('db:books') is a table, kept only by a read with useTable('books') by name (useTotals only
        // counts). An older app that keeps its own data under that name through useCollection or useStored keeps
        // reading it that way, and both when it read both: useTable and useCollection('db:books') are different stores.
        const plainNow = new Set(compiled.plainKeys ?? []), tableNow = new Set(compiled.tableKeys ?? []);
        const prefixes = Object.values(hyperAppCapabilityKeys()).filter(Boolean);
        for (const key of previousKeys) if (!key.startsWith('_')) {
          const table = prefixes.some(prefix => key.startsWith(prefix));
          const plain = previousPlain.has(key), wasTable = table && (!plain || previousTableKeys.has(key));
          const lost = [...(wasTable && !tableNow.has(key) ? [hyperTheatreKeyLabel(key, previous?.schema?.[key])] : []),
            ...(plain && !plainNow.has(key) ? [hyperTheatreKeyLabel(key, previous?.schema?.[key], true)] : []),
            ...(!table && !kept.has(key) ? [hyperTheatreKeyLabel(key, previous?.schema?.[key])] : [])];
          for (const label of lost) result.blocking.push({ code: 'dropped-key', detail: `The app no longer reads ${label}${table ? ` (useTable and ${quoted(key)} in useCollection or useStored are different stores)` : ''}, where the person's saved data lives. Keep reading it with the same hook, name and fields.` });
        }
        // A renamed field hides the values saved records keep; a warning, since the person may have asked to remove it.
        for (const [key, fields] of Object.entries(previous?.schema ?? {})) {
          const now = result.schema[key];
          if (now && !key.startsWith('_')) for (const [field, type] of Object.entries(fields)) if (now[field] !== type)
            result.warnings.push({ code: 'dropped-key', detail: `The app no longer reads the field ${quoted(field)} (${quoted(type)}) of ${hyperTheatreKeyLabel(key, undefined, previousPlain.has(key) && !previousTableKeys.has(key))}, where saved records keep their values. Keep it with the same name and type, unless the person asked to remove it.` });
        }
      }
    }
    emit({ kind: 'check', mode: 'interact', clean: !result.blocking.length && !result.warnings.length, errors: result.blocking.length, warnings: result.warnings.length });
    return { app, result, score: score(result), keys };
  };

  let best: Take | undefined;
  let assembled: HyperAppCode | undefined; // the latest written source, for a draft when no take was scored
  let stopped: { reason: 'cancelled' | 'time' | 'failed'; error?: string } | undefined;
  progress('', false, 'generate');
  plan(0, 'in_progress');
  try {
    if (previous) {
      try {
        const before = await compile(previous);
        if (!previous.schema) previousKeys = before.keys;
        for (const key of before.plainKeys ?? []) previousPlain.add(key);
        for (const key of before.tableKeys ?? []) previousTableKeys.add(key);
      } catch { run.throwIfAborted(); /* an uncompilable source without a schema has no known keys */ }
    }
    const textExtracts = input.uploads?.filter(file => hyperBotIsTextFile(file.name))
      .map(file => ({ name: neutralizeHyperAgentTags(file.name), text: neutralizeHyperAgentTags(Buffer.from(file.data).toString('utf8').slice(0, TEXT_EXTRACT_CHARS)) }));
    // The rehearsal loads attached files (sheet rows, answered file choosers), and its screenshots go to the model only
    // when it already has all of each: an image, or a text file within its text extract. Else there is no polish look.
    const unseenUploads = (input.uploads ?? []).some(file => !hyperAppFileTypeOf(file.name).startsWith('image/')
      && !(hyperBotIsTextFile(file.name) && file.data.byteLength <= TEXT_EXTRACT_CHARS));
    const uploads = hyperAppUploadAssets(input.uploads, input.assets);
    const sheetColumns = hyperTheatreSheetColumns(await sheets).map(sheet => ({ ...sheet, file: neutralizeHyperAgentTags(sheet.file), sheet: neutralizeHyperAgentTags(sheet.sheet), columns: sheet.columns.map(neutralizeHyperAgentTags) }));
    run.throwIfAborted();
    const images = uploads.filter(asset => asset.type.startsWith('image/')).map(asset => hyperAppModelImage(input.uploads!.find(file => file.name === asset.name)!, asset.dataUrl));
    const user: HyperBotsChatMessage = {
      role: 'user', images: images.length ? images : undefined,
      content: hyperTheatreUserMessage(input, { textExtracts, sheets: sheetColumns, assets: uploads.length ? uploads.map(({ dataUrl: _, ...info }) => ({ ...info, name: neutralizeHyperAgentTags(info.name) })) : undefined },
        previous && { files: previous.files, world: previous.world, keys: previousKeys.filter(key => !key.startsWith('_')), schema: previous.schema, plainKeys: [...previousPlain], tableKeys: [...previousTableKeys], budgetTokens: fileBudget }),
    };
    const start = previous ? previous.files : { 'App.tsx': HYPER_THEATRE_PLACEHOLDER };

    // Draft, and one continuation when it was cut off.
    const draft = await ask([{ role: 'system', content: system }, user], start, !previous);
    header = { ...header, ...defined(draft.header) };
    assembled = compose(hyperTheatreApply(start, draft.blocks).files);
    plan(1, 'in_progress');
    const blocks: HyperTheatreBlock[] = [...draft.blocks];
    if (draft.truncated && calls < HYPER_THEATRE_MAX_CALLS) {
      const complete = draft.blocks.filter(block => block.kind === 'file').map(block => block.path);
      const more = await ask([{ role: 'system', content: system }, user,
        { role: 'assistant', content: hyperTheatreReplySoFar(draft.header, draft.blocks) },
        { role: 'user', content: hyperTheatreContinueMessage(complete) }], hyperTheatreApply(start, draft.blocks).files);
      header = { ...header, ...defined(more.header) };
      blocks.push(...more.blocks);
    }
    const applied = hyperTheatreApply(start, blocks);
    const extra = problemFindings(applied.problems);
    // A rename or new world may come as the <app> header alone.
    const restyled = !!previous && Object.entries(header).some(([key, value]) => value !== undefined && value !== previous[key as keyof HyperAppCode]);
    if (!blocks.length && !restyled) extra.push({ code: 'compile', detail: 'The reply contained no <file> or <edit> blocks. Reply in the block format only.' });
    else if (previous && !restyled && !applied.changed.length && !applied.problems.length)
      extra.push({ code: 'compile', detail: 'The reply changed nothing. Make the change the request asks for.' });
    assembled = compose(applied.files);
    plan(2, 'in_progress');
    best = await evaluate(assembled, extra);

    // Repairs, each in a fresh context, keeping the best take.
    let repairs = 0, notes: string[] = [], history: string | undefined;
    while ((best.result.blocking.length || best.result.warnings.length && repairs === 0) && repairs < MAX_REPAIRS && calls < HYPER_THEATRE_MAX_CALLS) {
      const findings = [...best.result.blocking, ...best.result.warnings].slice(0, 8);
      progress(sourceOf(best.app), true, 'repair', findings[0] ? finding(findings[0]) : notes[0]);
      const reply = await ask([{ role: 'system', content: system },
        { role: 'user', content: hyperTheatreRepairMessage(input, best.app.files, findings, notes, fileBudget, history) }]);
      repairs++;
      const repaired = hyperTheatreApply(best.app.files, reply.blocks);
      notes = repaired.changed.length ? [] : repaired.problems.map(problem => problem.message);
      if (!repaired.changed.length) { history = undefined; if (notes.length) continue; break; }
      const head = { ...header, ...defined(reply.header) };
      const candidate = await evaluate(compose(repaired.files, head), problemFindings(repaired.problems));
      history = attempt(best.result, candidate.result);
      if (candidate.score <= best.score) { best = candidate; header = head; }
    }

    // One polish look at the rehearsal screenshots, when they show only what the model already has.
    if (!best.result.blocking.length && limits?.vision && !unseenUploads && calls < HYPER_THEATRE_MAX_CALLS && best.result.shots.length) {
      plan(3, 'in_progress');
      try {
        const reply = await ask([{ role: 'system', content: system }, {
          role: 'user', images: best.result.shots.map(shot => shot.dataUrl),
          content: hyperTheatrePolishMessage(input, best.app.files, best.result.warnings, fileBudget),
        }]);
        const polished = reply.ok ? undefined : hyperTheatreApply(best.app.files, reply.blocks.slice(0, 3));
        if (polished?.changed.length && !polished.problems.length) {
          const head = { ...header, ...defined(reply.header) };
          const candidate = await evaluate(compose(polished.files, head));
          if (!candidate.result.blocking.length && candidate.score <= best.score) { best = candidate; header = head; }
        }
      } catch (error) {
        // The best take is already publishable; only a cancel stops it.
        if (signal.aborted || error instanceof HyperTheatreInfrastructureError) throw error;
      }
    } else plan(3, 'cancelled');
  } catch (error) {
    if (signal.aborted) stopped = { reason: 'cancelled' };
    else if (deadline.signal.aborted) stopped = { reason: 'time', error: 'The build ran out of time.' };
    else stopped = { reason: 'failed', error: (error instanceof Error ? error.message : String(error)).slice(0, 2000) };
  } finally { clearTimeout(timer); }

  // Publish only a take that nothing blocks; never a cancelled build or a placeholder-only draft.
  if (best && !best.result.blocking.length && stopped?.reason !== 'cancelled') {
    const kept = keptSchema();
    // Declared fields replace the old ones, so a field the person asked to remove does not warn in every later revision.
    for (const key of Object.keys(best.result.schema)) if (kept[key]) kept[key] = {};
    const schema = mergeSchema(kept, best.result.schema, keySchema(best.keys));
    const app: HyperAppCode = { ...best.app };
    if (schema) app.schema = schema; else delete app.schema;
    const source = sourceOf(hyperParseAppCode(sourceOf(app)));
    for (let step = 0; step < 4; step++) if (statuses[step] !== 'cancelled') statuses[step] = 'completed';
    emit({ kind: 'plan.updated', plan: { plan: PLAN[language].map((step, at) => ({ step, status: statuses[at]! })), updatedAt: new Date().toISOString() } });
    progress(source, false, 'finish');
    emit({ kind: 'run.finished', outcome: 'final' });
    return { buildId: input.id, app: source, canContinue: false };
  }
  const take = best?.app ?? assembled;
  // A build continued from a draft learns from the draft's source which hook reads each table name. So a draft that
  // reads a table name through useCollection or useStored differently from the previous app is not offered: one that
  // newly does would take that store for the app's own, one that stopped would forget it. Continuing then starts from
  // the published app (or from the request).
  const storesChanged = async (app: HyperAppCode) => {
    try {
      const draft = await compile(app), plain = new Set(draft.plainKeys ?? []), table = new Set(draft.tableKeys ?? []);
      return plain.size !== previousPlain.size || [...previousPlain].some(key => !plain.has(key) || previousTableKeys.has(key) && !table.has(key));
    } catch { return false; }
  };
  const draftSource = take && take.files['App.tsx'] !== HYPER_THEATRE_PLACEHOLDER && !(await storesChanged(take)) ? safeSource(take) : undefined;
  const reason = stopped?.reason ?? 'guard';
  const remaining = best?.result.blocking ?? [];
  const error = stopped ? stopped.error : remaining[0] ? (remaining.length > 1 ? `${remaining.length} problems remain. First: ` : '') + finding(remaining[0]) : undefined;
  emit({ kind: 'run.finished', outcome: reason === 'cancelled' ? 'stopped' : reason === 'time' ? 'budget' : 'failed', ...(error && { error }) });
  return { buildId: input.id, app: null, draft: draftSource, canContinue: true, incomplete: { reason, ...(error && { error }) } };
}

const signature = (item: HyperTheatreFinding) => `${item.code}|${item.at ?? ''}|${item.detail}`;
/** What the last repair did, for the next repair turn: discarded as worse, or the same first problem is still there. */
function attempt(before: HyperTheatreCheckResult, after: HyperTheatreCheckResult): string | undefined {
  if (score(after) > score(before)) {
    const added = [...after.blocking, ...after.warnings].find(item => ![...before.blocking, ...before.warnings].some(old => signature(old) === signature(item)));
    return `Your previous change was discarded because it made the app worse${added ? ` (it caused: ${finding(added)})` : ''}. The files below are the version before that change. Fix the problems a different way.`;
  }
  const first = after.blocking[0] ?? after.warnings[0];
  if (first && [...before.blocking, ...before.warnings].some(old => signature(old) === signature(first)))
    return 'Your previous change did not fix problem 1. Look again at its cause and fix it a different way.';
  return undefined;
}

function keySchema(keys: string[]): HyperTheatreSchema {
  return Object.fromEntries(keys.filter(key => !key.startsWith('_')).map(key => [key, {}]));
}
function problemFindings(problems: { path: string; message: string }[]): HyperTheatreFinding[] {
  return problems.map(problem => ({ code: 'compile', detail: problem.message, at: problem.path + ':1' }));
}
function defined(value?: HyperTheatreHeader): HyperTheatreHeader {
  return Object.fromEntries(Object.entries(value ?? {}).filter(([, item]) => item !== undefined)) as HyperTheatreHeader;
}
function safeSource(app: HyperAppCode) {
  try { return JSON.stringify(hyperParseAppCode(JSON.stringify(app))); } catch { return undefined; }
}

export interface HyperTheatreScriptedTurn {
  /** The whole reply text, or a function of the request (to assert on prompts). */
  reply?: string | ((input: HyperAgentSampleInput) => string);
  finish?: HyperAgentSample['finish'];
  /** Throw instead of replying (a model failure). */
  error?: Error;
  /** Characters per streamed delta (default 48). */
  chunk?: number;
}
/**
 * A fake engine that answers each sample with the next scripted turn, streaming it through onDelta.
 * For tests and the HyperTheatre smoke run: `buildHyperTheatre(input, progress, signal, hyperTheatreScriptedEngine([...]), checker)`.
 */
export function hyperTheatreScriptedEngine(turns: (string | HyperTheatreScriptedTurn)[],
  limits: { contextWindow: number; maxOutputTokens: number; vision: boolean } = { contextWindow: 128000, maxOutputTokens: 16000, vision: true }) {
  const requests: HyperAgentSampleInput[] = [];
  const engine: HyperBotsEngine & { requests: HyperAgentSampleInput[] } = {
    requests,
    modelLimits: async () => limits,
    async sample(request, signal) {
      signal.throwIfAborted();
      const raw = turns[requests.length];
      requests.push(request);
      if (raw === undefined) throw new Error('The scripted engine has no more turns.');
      const turn = typeof raw === 'string' ? { reply: raw } : raw;
      if (turn.error) throw turn.error;
      const text = typeof turn.reply === 'function' ? turn.reply(request) : turn.reply ?? '';
      const size = Math.max(1, turn.chunk ?? 48);
      for (let at = 0; at < text.length; at += size) { signal.throwIfAborted(); request.onDelta?.(text.slice(at, at + size)); }
      return { message: { role: 'assistant', content: text }, finish: turn.finish ?? 'stop', incomplete: [] };
    },
    async complete() { throw new Error('The scripted engine only samples.'); },
  };
  return engine;
}
