import { z } from 'zod';
import { parseHyperApp, type HyperAppProgram } from '@shared/HyperAppProgram';

const activity = z.enum(['inspect', 'edit', 'validate', 'repair', 'finish', 'generate']);
const record = z.object({
  id: z.uuid(),
  createdAt: z.number().default(0),
  source: z.string(),
  projectId: z.string().optional(),
  locale: z.enum(['he', 'en-US']).optional(),
  history: z.array(z.object({
    request: z.string(), answer: z.string(), model: z.string().optional(),
    activity: z.array(activity).optional(), duration: z.number().optional(),
  })),
  data: z.record(z.string(), z.unknown()),
});

export type HyperSavedApp = z.infer<typeof record>;

export function hyperLogSummary(fields: string[], saved?: unknown) {
  const previous = saved as { amount?: string; category?: string } | undefined;
  const field = (type: 'number' | 'category', name?: string) =>
    name && fields.includes(name) ? name : fields.find(value => value.endsWith(':' + type));
  return { amount: field('number', previous?.amount), category: field('category', previous?.category) };
}

/** Derive a preview copy. The saved app stays intact until the owner accepts the revision. */
export function hyperReviseAppData(data: HyperSavedApp['data'], current: HyperAppProgram, next: HyperAppProgram) {
  const revised = { ...data };
  for (const before of current.widgets) {
    const after = next.widgets.find(w => w.id === before.id && w.name === before.name);
    // Reject revisions that orphan populated widgets, even if the model changed just the id.
    const key = before.name.slice(5).toLowerCase() + ':' + before.id;
    if (!after && ['HyperAgenda', 'HyperActions', 'HyperReview', 'HyperWriting', 'HyperMatrix',
      'HyperStatus', 'HyperRisks', 'HyperRaci', 'HyperNote', 'HyperList', 'HyperCounter'].includes(before.name) &&
      Object.hasOwn(data, key)) {
      const value = data[key];
      if ((before.name === 'HyperNote' && value === '') || (Array.isArray(value) && !value.length)) delete revised[key];
      else return undefined;
    }
    if (!after && before.name === 'HyperTimer') {
      for (const stored of Object.keys(data)) if (stored.startsWith(key + ':')) delete revised[stored];
    }
    const calc = 'calc:' + before.id;
    const values = data[calc];
    const inputs = before.inputs;
    if (inputs && Array.isArray(values) && JSON.stringify(inputs) !== JSON.stringify(after?.inputs)) {
      const labels = after?.inputs;
      if (!labels || new Set(inputs).size !== inputs.length || new Set(labels).size !== labels.length) {
        delete revised[calc]; // Removed calculator or ambiguous labels.
      } else {
        revised[calc] = labels.map(label => values[inputs.indexOf(label)] ?? '');
      }
    }
    const log = 'log:' + before.id, list = 'list:' + before.id, summary = 'summary:' + before.id;
    const rows = data[log] as { id: string; values: string[] }[] | undefined;
    if (before.fields && rows?.length) {
      const fields = after?.fields;
      if (!fields || before.fields.some(field => !fields.includes(field))) return undefined;
      const order = fields.map(field => before.fields!.indexOf(field));
      revised[log] = rows.map(row => ({ ...row, values: order.map(i => row.values[i] ?? '') }));
      revised[summary] = hyperLogSummary(before.fields, data[summary]);
    } else if (before.fields && JSON.stringify(before.fields) !== JSON.stringify(after?.fields)) {
      delete revised[summary];
    }
    if (before.items && after?.items && Array.isArray(data[list])) {
      if (JSON.stringify(before.items) === JSON.stringify(after.items)) continue;
      // Only a known starter can be removed. Preserve manual and unmarked copies.
      const remaining = [...data[list]] as { text: string; checked: string; manual?: boolean }[];
      const starters = before.items.map(text => {
        const index = remaining.findIndex(item => item.manual === false && item.text === text);
        return { text, item: index >= 0 ? remaining.splice(index, 1)[0] : undefined };
      });
      const items = after.items.flatMap(text => {
        const index = starters.findIndex(starter => starter.text === text);
        if (index < 0) return [{ text, checked: '', manual: false }];
        const item = starters.splice(index, 1)[0]!.item;
        if (item) return [item];
        // Reuse an unmarked row only for retained starters. Never discard it on removal.
        const saved = remaining.findIndex(row => row.manual === undefined && row.text === text);
        return saved < 0 ? [] : remaining.splice(saved, 1);
      });
      revised[list] = [...items, ...remaining];
    }
  }
  return revised;
}

export function hyperReadShelf(prefix: string) {
  const apps: HyperSavedApp[] = [];
  let failed = false;
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue;
      try {
        const app = record.parse(JSON.parse(localStorage.getItem(key)!));
        if (prefix + app.id !== key) throw new Error();
        parseHyperApp(app.source);
        apps.push(app);
      } catch { failed = true; }
    }
  } catch { failed = true; }
  // Chromium can reorder localStorage keys on any write. Keep icons in creation order.
  return { apps: apps.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)), failed };
}
