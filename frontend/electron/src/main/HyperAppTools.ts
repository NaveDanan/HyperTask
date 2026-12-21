import { z } from 'zod';
import { HYPER_APP_LIMIT, parseHyperApp, type HyperAppProgram } from '@shared/HyperAppProgram';
import type { HyperAppActivity, HyperAppRequest } from '@shared/HyperApps';
import type { HyperBotsToolCall, HyperBotsToolSpec } from './HyperBotsEngine';

const revision = z.number().int().nonnegative();
const candidate = z.strictObject({ revision, source: z.string().min(1).max(HYPER_APP_LIMIT).optional() });
const changes = z.strictObject({
  revision,
  changes: z.array(z.strictObject({
    id: z.string().regex(/^[a-z][a-zA-Z0-9_]{0,30}$/),
    statement: z.string().trim().min(1).max(HYPER_APP_LIMIT).regex(/^[^\r\n]+$/),
  })).min(1).max(9),
});
const inspect = z.strictObject({});
function spec(name: string, description: string, schema: z.ZodObject): HyperBotsToolSpec {
  return { type: 'function', function: {
    name, description, parameters: z.toJSONSchema(schema, { target: 'draft-7', io: 'input' }),
  } };
}

// Deliberately separate from the bot registry. No ambient file, project, network or command capabilities.
export const hyperAppToolSpecs = [
  spec('app_inspect', 'Read this draft’s current revision, source and project-link status. Empty source means a new app.', inspect),
  spec('app_edit', 'Atomically replace or add complete one-line statements by id at this revision. Example: {"revision":0,"changes":[{"id":"work","statement":"work = HyperTimer(\\"Focus\\",25)"}]}. Include root when adding ids. To create, include root and all widgets.', changes),
  spec('app_validate', 'Check the draft or a proposed complete source without changing it. Optional source is never saved by validation.', candidate),
  spec('app_finish', 'Return the validated draft at this revision. Supply source only for a complete replacement program. Call last.', candidate),
];

export type HyperAppProgress = (source: string, repairing: boolean, activity?: HyperAppActivity) => void;

/** One validation boundary for model text, tool edits, proposed sources and final output. */
export function hyperCheckApp(source: string, linked: boolean, original?: HyperAppProgram): HyperAppProgram {
  const app = parseHyperApp(source);
  const projects = app.widgets.filter(widget => widget.name === 'HyperProject').length;
  if (!linked && projects) throw new Error('Remove HyperProject.');
  if (linked && !projects && app.widgets.length < 8) throw new Error('Include a HyperProject widget.');
  if (projects > 1) throw new Error('Include only one HyperProject widget.');
  // The model sees no records. Preserve every existing data binding without needing to know which are populated.
  for (const before of original?.widgets ?? []) {
    if (before.name === 'HyperProject' && !linked) continue;
    const after = app.widgets.find(widget => widget.id === before.id);
    if (after?.name !== before.name) throw new Error('Keep the existing id and type of ' + before.id + ' (' + before.name + ').');
    if (before.fields?.some(field => !after.fields?.includes(field))) {
      throw new Error('Keep all existing Label:type fields for ' + before.id + '.');
    }
  }
  return app;
}

function argsFor<T extends z.ZodObject>(schema: T, raw: string): z.output<T> {
  let args: unknown;
  try { args = JSON.parse(raw); } catch { throw new Error('Use a single JSON object as arguments.'); }
  const result = schema.safeParse(args);
  if (!result.success) throw new Error('Check the required fields and argument types in the tool schema.');
  return result.data;
}

const statementId = (line: string) => line.slice(0, line.indexOf('=')).trim();

export class HyperAppDraft {
  private revision = 0;
  private app?: HyperAppProgram;
  private readonly original?: HyperAppProgram;
  private readonly linked: boolean;

  constructor(input: HyperAppRequest) {
    this.linked = input.linked;
    this.original = this.app = input.previous ? parseHyperApp(input.previous) : undefined;
  }

  get source() { return this.app?.source ?? ''; }

  check(source: string) { return hyperCheckApp(source, this.linked, this.original); }

  finish(source: string) {
    const next = this.check(source);
    // A full eight-widget app acquires project controls in the native host without changing its source.
    const hostProject = this.linked && next.widgets.length === 8 && !next.widgets.some(widget => widget.name === 'HyperProject');
    if (next.source === this.original?.source && !hostProject) throw new Error('Revise the existing app before finishing.');
    return next.source;
  }

  private expectRevision(value: number) {
    if (value !== this.revision) throw new Error('Stale revision. Inspect the draft before retrying.');
  }

  private edit(args: z.output<typeof changes>) {
    this.expectRevision(args.revision);
    const lines = new Map(this.source ? this.source.split('\n').map(line => [statementId(line), line] as const) : []);
    const touched = new Set<string>();
    for (const { id, statement } of args.changes) {
      if (touched.has(id) || statementId(statement) !== id) throw new Error('Use each id once, matching its statement.');
      touched.add(id);
      lines.set(id, statement);
    }
    const root = lines.get('root');
    if (!root) throw new Error('Include a root statement when creating the app.');
    lines.delete('root');
    // Commit only after the entire edit passes. A malformed second statement cannot leave a half-edited draft.
    const next = this.check([root, ...lines.values()].join('\n'));
    if (next.source === this.source) throw new Error('The edit did not change the draft.');
    this.app = next;
    this.revision++;
  }

  run(call: HyperBotsToolCall, last: boolean): { activity: HyperAppActivity; content: string; final?: string } {
    const { name, arguments: raw } = call.function;
    const result = (activity: HyperAppActivity, extra = {}) => ({
      activity, content: JSON.stringify({ revision: this.revision, ...extra }),
    });
    try {
      switch (name) {
        case 'app_inspect':
          argsFor(inspect, raw);
          return result('inspect', { linked: this.linked, source: this.source });
        case 'app_edit':
          this.edit(argsFor(changes, raw));
          return result('edit', { valid: true });
        case 'app_validate':
        case 'app_finish': {
          const args = argsFor(candidate, raw);
          this.expectRevision(args.revision);
          if (name === 'app_validate') {
            const app = this.check(args.source ?? this.source);
            return result('validate', { valid: true, widgets: app.widgets.map(w => w.id) });
          }
          if (!last) throw new Error('Call app_finish last.');
          return { ...result('finish'), final: this.finish(args.source ?? this.source) };
        }
        default:
          throw new Error('Only the four app design tools are available.');
      }
    } catch (error) {
      return result('repair', { error: (error as Error).message.slice(0, 300) });
    }
  }
}
