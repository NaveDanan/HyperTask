import { hyperIsAppCode, hyperParseAppCode } from './HyperAppCode';
import { evaluate, parseExpression, tokenize, walkAST } from '@openuidev/lang-core';
import { z } from 'zod';
import { HYPER_APP_ICONS_APP } from './HyperAppKitManifest';

const title = z.string().trim().min(1).max(70);
const unit = z.string().max(24);
export const HyperAppHeader = z.object({
  name: z.string().trim().min(1).max(36),
  icon: z.enum(HYPER_APP_ICONS_APP),
  color: z.enum(['ocean', 'mint', 'berry', 'iris', 'amber', 'slate']),
  subtitle: z.string().trim().max(140),
});
export type HyperAppInfo = z.infer<typeof HyperAppHeader>;
const positive = z.number().positive().max(1e9);
export const HyperAppWidgets = {
  HyperAgenda: z.object({ title, topics: z.array(title).max(30) }),
  HyperActions: z.object({ title }),
  HyperBrief: z.object({ title, kind: z.enum(['minutes', 'status', 'review', 'plan']) }),
  HyperReview: z.object({ title }),
  HyperWriting: z.object({ title }),
  HyperMatrix: z.object({ title }),
  HyperStatus: z.object({ title }),
  HyperRisks: z.object({ title }),
  HyperRaci: z.object({ title }),
  HyperList: z.object({ title, items: z.array(title).max(30), daily: z.boolean() }),
  HyperCounter: z.object({ title, goal: positive, step: positive, unit, daily: z.boolean() }),
  HyperTimer: z.object({ title, minutes: z.number().int().min(1).max(1440) }),
  HyperNote: z.object({ title, placeholder: z.string().max(160) }),
  HyperLog: z.object({ title, fields: z.array(title.regex(/^.+:(?:text|number|date|category)$/)).min(1).max(6), addLabel: title, unit }),
  HyperCalc: z.object({ title, inputs: z.array(title).min(1).max(5), formula: z.string().min(1).max(120), unit }),
  HyperProject: z.object({ title, filter: z.enum(['all', 'open', 'done', 'overdue', 'upcoming']) }),
  HyperFiles: z.object({ title }),
};
export type HyperWidget = keyof typeof HyperAppWidgets;
export type HyperWidgetProps<K extends HyperWidget> = z.infer<(typeof HyperAppWidgets)[K]>;
export const HYPER_APP_LIMIT = 12_000;

// The formula is an arithmetic OpenUI expression. Only single-letter references can read an input.
export function hyperCalculate(formula: string, values: number[]) {
  const expression = parseExpression(tokenize(formula));
  const context = {
    getState: () => undefined,
    resolveRef: (name: string) => values[name.charCodeAt(0) - 97],
  };
  // OpenUI normally substitutes zero for division by zero. A calculator must show no result.
  let undefinedRatio = false;
  walkAST(expression, node => {
    if (node.k === 'BinOp' && node.op === '/' && evaluate(node.right, context) === 0) undefinedRatio = true;
  });
  if (undefinedRatio) return undefined;
  const result = evaluate(expression, context);
  return typeof result === 'number' && Number.isFinite(result) ? result : undefined;
}

function validFormula(formula: string, count: number) {
  const tokens: string[] = formula.match(/\d+(?:\.\d+)?|[a-e()+*/-]/g) ?? [];
  if (tokens.join('') !== formula.replaceAll(' ', '')) return false;
  let depth = 0, operand = true;
  for (const token of tokens) {
    if (operand && token === '(') depth++;
    else if (!operand && token === ')' && depth > 0) depth--;
    else if (operand && (/^\d/.test(token) || 'abcde'.slice(0, count).includes(token))) operand = false;
    else if (!operand && '+-*/'.includes(token)) operand = true;
    else return false;
  }
  return !depth && !operand && [...'abcde'.slice(0, count)].every(key => tokens.includes(key));
}

export interface HyperAppProgram extends HyperAppInfo {
  source: string;
  /** The validated literals drive native components directly. No second interpretation of model output. */
  props: Record<string, HyperWidgetProps<HyperWidget>>;
  widgets: { title: string; topics?: string[]; id: string; name: HyperWidget; fields?: string[]; items?: string[]; inputs?: string[] }[];
}

function decode(schema: z.ZodObject, args: string, name: string) {
  const keys = Object.keys(schema.shape);
  let values: unknown[];
  try { values = JSON.parse('[' + args + ']'); }
  catch { throw new Error('Use JSON values in ' + name); }
  const parsed = schema.safeParse(Object.fromEntries(keys.map((k, i) => [k, values[i]])));
  if (values.length !== keys.length || !parsed.success) throw new Error('Check arguments of ' + name + '(' + keys.join(', ') + ')');
  return parsed.data;
}
const positional = (props: Record<string, unknown>) => JSON.stringify(Object.values(props)).slice(1, -1);

/**
 * Accept a bounded OpenUI subset with a single root and literal widget arguments. Re-emit from
 * validated values so incomplete streams, actions, unreferenced calls and cycles never execute.
 */
export function parseHyperApp(raw: string, partial = false): HyperAppProgram {
  if (hyperIsAppCode(raw)) {
    const code = hyperParseAppCode(raw);
    // Version 3 (HyperTheatre) apps validate and compile, but nothing renders or edits them yet.
    // Refuse them here, as before version 3 existed, so the classic page and builder never receive one.
    if (code.version === 3) throw new Error('This app needs a newer HyperTask.');
    return { ...code, source: JSON.stringify(code), props: {}, widgets: [] };
  }
  if (raw.length > HYPER_APP_LIMIT) throw new Error('Shorten the app.');
  const lines = raw.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('\x60\x60\x60'));
  const root = lines.shift()?.match(/^root\s*=\s*HyperApp\((.*),\s*\[([a-zA-Z0-9_,\s]+)\]\s*\)$/);
  if (!root) throw new Error('Start with root = HyperApp(name, icon, color, subtitle, [ids])');
  const header = decode(HyperAppHeader, root[1]!, 'HyperApp') as HyperAppInfo;
  const ids = root[2]!.split(',').map(id => id.trim());
  if (ids.length > 8 || new Set(ids).size !== ids.length || ids.some(id => !/^[a-z][a-zA-Z0-9_]{0,30}$/.test(id) || id in Object.prototype || ['root', 'true', 'false', 'null'].includes(id))) {
    throw new Error('Use 1 to 8 distinct short lowercase widget ids.');
  }
  const statements = new Map<string, { widget: HyperAppProgram['widgets'][number]; line: string }>();
  const literals: HyperAppProgram['props'] = {};
  for (const line of lines) {
    const match = line.match(/^(\w+)\s*=\s*(\w+)\((.*)\)$/);
    if (!match && partial) continue;
    if (!match || !Object.hasOwn(HyperAppWidgets, match[2]!)) throw new Error('Only use the listed widgets, one statement per line.');
    const id = match[1]!, name = match[2]! as HyperWidget;
    if (!ids.includes(id) || statements.has(id)) throw new Error('Match the root widget ids exactly.');
    const props = decode(HyperAppWidgets[name], match[3]!, name);
    literals[id] = props as HyperWidgetProps<HyperWidget>;
    const widget: HyperAppProgram['widgets'][number] = { id, name, title: props.title as string };
    if (name === 'HyperAgenda') widget.topics = HyperAppWidgets.HyperAgenda.parse(props).topics;
    if (name === 'HyperCalc') {
      const { formula, inputs } = HyperAppWidgets.HyperCalc.parse(props);
      if (!validFormula(formula, inputs.length)) throw new Error('Reference all inputs in order as a,b,c,d,e using only arithmetic.');
      widget.inputs = inputs;
    }
    if (name === 'HyperList') widget.items = HyperAppWidgets.HyperList.parse(props).items;
    if (name === 'HyperLog') {
      widget.fields = HyperAppWidgets.HyperLog.parse(props).fields;
      if (new Set(widget.fields).size !== widget.fields.length) throw new Error('Use distinct log fields.');
    }
    statements.set(id, { widget, line: id + ' = ' + name + '(' + positional(props) + ')' });
  }
  if (!partial && statements.size !== ids.length) throw new Error('Define every referenced widget.');
  const ready = ids.filter(id => statements.has(id));
  if (ready.filter(id => statements.get(id)!.widget.name === 'HyperFiles').length > 1) {
    throw new Error('Include only one HyperFiles library.');
  }
  const source = ['root = HyperApp(' + positional(header) + ',[' + ready.join(',') + '])', ...ready.map(id => statements.get(id)!.line)].join('\n');
  if (source.length > HYPER_APP_LIMIT) throw new Error('Shorten the app.');
  return { ...header, widgets: ready.map(id => statements.get(id)!.widget), props: literals, source };
}
