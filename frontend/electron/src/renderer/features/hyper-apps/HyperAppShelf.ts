import { z } from 'zod';
import { parseHyperApp } from '@shared/HyperAppProgram';

const record = z.object({
  id: z.uuid(),
  createdAt: z.number().default(0),
  source: z.string(),
  projectId: z.string().optional(),
  history: z.array(z.object({ request: z.string(), answer: z.string() })),
  data: z.record(z.string(), z.unknown()),
});

export type HyperSavedApp = z.infer<typeof record>;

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
