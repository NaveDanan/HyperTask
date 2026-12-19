import { z } from 'zod';
import { parseHyperApp, type HyperAppProgram } from '@shared/HyperAppProgram';

const record = z.object({
  id: z.uuid(),
  createdAt: z.number().default(0),
  source: z.string(),
  projectId: z.string().optional(),
  history: z.array(z.object({ request: z.string(), answer: z.string() })),
  data: z.record(z.string(), z.unknown()),
});

export type HyperSavedApp = z.infer<typeof record>;

/** Derive a preview copy. The saved app stays intact until the owner accepts the revision. */
export function hyperReviseAppData(data: HyperSavedApp['data'], current: HyperAppProgram, next: HyperAppProgram) {
  const revised = { ...data };
  for (const before of current.widgets) {
    const after = next.widgets.find(w => w.id === before.id && w.name === before.name);
    const log = 'log:' + before.id, list = 'list:' + before.id;
    const rows = data[log] as { id: string; values: string[] }[] | undefined;
    if (before.fields && rows?.length) {
      const fields = after?.fields;
      if (!fields || before.fields.some(field => !fields.includes(field))) return undefined;
      const order = fields.map(field => before.fields!.indexOf(field));
      revised[log] = rows.map(row => ({ ...row, values: order.map(i => row.values[i] ?? '') }));
    }
    if (before.items && after?.items && Array.isArray(data[list])) {
      const remaining = [...data[list]] as { text: string; checked: string }[];
      const items = after.items.flatMap(text => {
        const index = remaining.findIndex(item => item.text === text);
        if (index >= 0) return remaining.splice(index, 1);
        // A missing item from the old definition was manually removed.
        return before.items!.includes(text) ? [] : [{ text, checked: '' }];
      });
      revised[list] = [...items, ...remaining.filter(item => !before.items!.includes(item.text))];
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
