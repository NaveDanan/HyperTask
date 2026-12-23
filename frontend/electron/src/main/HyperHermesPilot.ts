import { createHash, randomUUID } from 'node:crypto';
import { access, link, mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { createHyperHermesKanban, type HyperHermesKanbanReceipt } from './HyperHermesKanban';
import { planHyperHermesReport, renderHyperHermesReport } from './HyperHermesReport';
import { createHyperHermesRuntime, HYPER_HERMES_PROFILES, HyperHermesRoute } from './HyperHermesRuntime';

const Snapshot = z.strictObject({
  revision: z.string().min(1).max(64),
  language: z.enum(['en', 'he']),
  route: HyperHermesRoute,
  projects: z.array(z.strictObject({ id: z.string(), name: z.string(), summary: z.string() })).min(1).max(100),
});

export type HyperHermesPilotCommand = 'submit' | 'gateway' | 'collect' | 'cancel';

const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

// Link publishes complete bytes without replacing an existing file. On restart
// the saved digest distinguishes a successful link from a name collision.
async function publish(directory: string, temp: string, digest: string) {
  const draft = join(directory, 'weekly-report.pptx');
  if (hash(await readFile(temp)) !== digest) throw new Error('The staged draft changed');
  try {
    await link(temp, draft);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || hash(await readFile(draft)) !== digest) {
      throw new Error('Could not publish the draft without replacing an existing file');
    }
  }
  return draft;
}

/** Local, explicitly invoked pilot. Each new directory is one submission, one
 * isolated board and one local draft. No access to desktop accounts or tools. */
export async function runHyperHermesPilot(command: HyperHermesPilotCommand, installation: string,
  directory: string, input?: unknown) {
  const request = command === 'submit' ? Snapshot.parse(input) : undefined;
  const journal = join(directory, 'HyperHermesPilot.sqlite');
  if (request) {
    planHyperHermesReport(request.projects, request.revision, request.language);
    await mkdir(directory, { recursive: true, mode: 0o700 });
  } else {
    await access(journal);
  }
  // Only HyperTask's own journal is opened. Never read or modify Hermes SQL.
  const db = new DatabaseSync(journal);
  try {
    db.exec('CREATE TABLE IF NOT EXISTS pilot (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    const read = (key: string) => db.prepare('SELECT value FROM pilot WHERE key=?').get(key)?.value as string | undefined;
    const save = (key: string, value: string) => db.prepare('INSERT INTO pilot VALUES (?, ?)').run(key, value);
    // Keep the admission durable before making any CLI call. Reacquire the write
    // lock at each checkpoint and recheck cancellation before continuing.
    const checkpoint = () => db.exec('COMMIT; BEGIN IMMEDIATE');
    db.exec('BEGIN IMMEDIATE');
    if (request && !read('input')) {
      if ((await readdir(directory)).some(name => !['HyperHermesPilot.sqlite', 'HyperHermesPilot.sqlite-journal'].includes(name))) {
        throw new Error('The pilot needs an empty directory');
      }
      save('input', JSON.stringify(request));
      save('id', randomUUID());
      checkpoint();
    }
    const stored = read('input');
    if (!stored || (request && stored !== JSON.stringify(request))) throw new Error('Use a new pilot directory for a new snapshot');
    const snapshot = Snapshot.parse(JSON.parse(stored));
    const plan = planHyperHermesReport(snapshot.projects, snapshot.revision, snapshot.language);
    if (read('published')) {
      if (command !== 'collect') throw new Error('This draft has already been published locally');
      const draft = join(directory, 'weekly-report.pptx');
      if (hash(await readFile(draft)) !== read('published')) throw new Error('The published draft changed');
      return { status: 'complete', draft };
    }
    if (command === 'cancel' && !read('cancelled')) {
      save('cancelled', '1');
      checkpoint();
    }
    const checkActive = () => {
      if (read('cancelled')) throw new Error('This pilot run was cancelled');
    };
    if (command !== 'cancel') checkActive();
    // A failed setup or partial stage cannot have dispatched any cards yet.
    // The persisted tombstone is sufficient even when the runtime is unavailable.
    if (command === 'cancel' && !read('receipt')) return { status: 'cancelled' };
    const runtime = await createHyperHermesRuntime(installation, directory, snapshot.route);
    const client = createHyperHermesKanban(runtime.run, 'default');
    if (!read('receipt') && command === 'submit') {
      const staged = await client.stage({ ...plan, submissionKey: read('id')!, profiles: HYPER_HERMES_PROFILES });
      save('receipt', JSON.stringify(staged));
      checkpoint();
      checkActive();
    }
    const saved = read('receipt');
    if (!saved) throw new Error('Incomplete admission. Repeat submit with the same snapshot');
    const receipt: HyperHermesKanbanReceipt = JSON.parse(saved);
    if (command === 'cancel') {
      await client.cancel(receipt);
      return { status: 'cancelled' };
    }
    if (command === 'submit') {
      await client.dispatch(receipt);
      return { status: 'queued', cards: receipt.cards.length };
    }
    if (command === 'gateway') {
      db.exec('COMMIT');
      await runtime.gateway();
      return { status: 'stopped' };
    }
    const first = await client.reconcile(receipt);
    if (!first.results) {
      if (first.cards.every(c => c.status === 'done')) throw new Error('Completed cards lack usable evidence');
      return { status: 'pending', cards: first.cards.map(({ id, status }) => ({ id, status })) };
    }
    const { workers, verifier, writer } = first.results;
    const evidence = {
      workers: workers.map(value => JSON.parse(value)), verifier: JSON.parse(verifier), writer: JSON.parse(writer),
    };
    // Keep the original bytes across a crash between linking and recording the
    // draft. A rerender can change timestamps even for identical evidence.
    const fingerprint = hash(JSON.stringify(first));
    if (!read('prepared')) {
      const bytes = await renderHyperHermesReport(plan, evidence);
      const temp = randomUUID() + '.part';
      await writeFile(join(directory, temp), bytes, { flag: 'wx', mode: 0o600 });
      save('prepared', JSON.stringify({ temp, digest: hash(bytes), fingerprint }));
      checkpoint();
      checkActive();
    }
    const prepared = z.object({
      temp: z.string().regex(/^[0-9a-f-]{36}\.part$/), digest: z.string(), fingerprint: z.string(),
    }).parse(JSON.parse(read('prepared')!));
    const final = await client.reconcile(receipt);
    if (fingerprint !== prepared.fingerprint || fingerprint !== hash(JSON.stringify(final))) {
      throw new Error('The board changed while rendering');
    }
    const temp = join(directory, prepared.temp);
    const draft = await publish(directory, temp, prepared.digest);
    save('published', prepared.digest);
    db.exec('COMMIT');
    await unlink(temp);
    return { status: 'complete', draft };
  } finally {
    db.close();
  }
}
