import fsp from 'node:fs/promises';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { HyperAppError } from '@shared/HyperAppCapabilities/HyperAppCapability';
import { HYPER_APP_DB_CHANGED, HYPER_APP_DB_LIMITS, hyperAppDatabase } from '@shared/HyperAppCapabilities/HyperAppDatabaseContract';
import type { HyperDbLimits, HyperDbRequest, HyperDbTarget } from './HyperAppDatabaseWorker';
import { hyperAppMain, type HyperAppCall, type HyperAppHooked, type HyperAppPanelRow, type HyperAppStore } from './HyperAppMain';

/** The saved database of an app, inside its folder (moved away with it on Delete). */
const SAVED = 'data.db';
/** Preview copies kept per app; a newer preview session replaces the oldest. */
const PREVIEWS = 2;
/** How long "Delete data" waits for its confirmation in the access panel. */
const CONFIRM_MS = 60_000;

const savedFile = (app: HyperAppStore) => path.join(app.dir, SAVED);
const draftFile = (app: HyperAppStore) => path.join(app.draft, SAVED);

/** Talks to the database worker: one request at a time per message, answered in order. Restarts after a crash. */
export class HyperAppDatabaseClient {
  private worker?: Worker;
  private next = 0;
  private pending = new Map<number, { resolve(value: unknown): void; reject(error: unknown): void }>();
  constructor(private limits: HyperDbLimits, private log: (message: string, error: unknown) => void) {}

  private start() {
    if (this.worker) return this.worker;
    const entry = process.env.VITEST ? 'HyperAppDatabaseWorker.ts' : 'HyperAppDatabaseWorker.js';
    const worker = new Worker(path.join(__dirname, entry), { workerData: { hyperAppDatabase: this.limits } });
    worker.on('message', (reply: { id: number; ok: boolean; value?: unknown; code?: string; detail?: string }) => {
      const waiting = this.pending.get(reply.id);
      if (!waiting) return;
      this.pending.delete(reply.id);
      if (reply.ok) waiting.resolve(reply.value);
      else {
        if (reply.code === 'failed') this.log('a database request failed', reply.detail);
        waiting.reject(new HyperAppError(reply.code ?? 'failed'));
      }
    });
    const gone = (error: unknown) => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      if (error) this.log('the database worker stopped', error);
      for (const waiting of this.pending.values()) waiting.reject(new HyperAppError('failed'));
      this.pending.clear();
    };
    worker.on('error', gone);
    worker.on('exit', code => gone(code ? new Error(`exit ${code}`) : null));
    worker.unref();
    return this.worker = worker;
  }

  request<T = unknown>(request: HyperDbRequest): Promise<T> {
    const worker = this.start();
    const id = ++this.next;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      worker.postMessage({ id, request });
    });
  }

  /**
   * Quit or account switch: closes every database. The thread stays (it never keeps the process alive), because
   * the core asks each capability to discard its drafts right after stopping it.
   */
  async stop() {
    if (this.worker) await this.request({ op: 'closeAll' }).catch(() => {});
  }
}

/**
 * The database capability in main (docs/HYPER_CAPABILITIES.md): a SQLite file per app, worked on by a worker
 * thread. Saved mode uses `<app>/data.db`. Draft mode reads it until the first change, which copies it to
 * `<draft>/data.db`; Save app moves that copy over the saved file, Cancel drops it. Preview works on a throwaway
 * copy per session in the draft folder.
 */
export const hyperAppDatabaseMain = hyperAppMain(hyperAppDatabase, () => {
  const client = new HyperAppDatabaseClient({ ...HYPER_APP_DB_LIMITS }, (message, error) => console.error('[hyper-apps] ' + message, error));
  /** Preview sessions per app (newest last), so an old session's copy can be dropped. */
  const previews = new Map<string, string[]>();
  const confirming = new Map<string, number>();

  async function target(call: HyperAppCall): Promise<HyperDbTarget> {
    const base = { mode: call.mode, saved: savedFile(call), draft: draftFile(call) };
    if (call.mode !== 'preview') return base;
    const file = path.join(call.draft, `preview-${call.sessionId}.db`);
    const sessions = previews.get(call.dir) ?? [];
    if (sessions.at(-1) !== file) {
      const next = [...sessions.filter(item => item !== file), file];
      for (const old of next.splice(0, Math.max(0, next.length - PREVIEWS))) await client.request({ op: 'remove', file: old }).catch(() => {});
      previews.set(call.dir, next);
    }
    return { ...base, preview: file };
  }
  /** Runs one request, unless the call was cancelled while it waited. */
  async function send<T>(call: HyperAppCall, request: (target: HyperDbTarget) => HyperDbRequest): Promise<T> {
    const where = await target(call);
    call.signal.throwIfAborted();
    return client.request<T>(request(where));
  }
  const all = { permission: 'silent' as const, draft: 'run' as const, preview: 'run' as const };
  /** Every open window of the app reads its tables again. */
  const reload = (app: HyperAppHooked) => app.emit(HYPER_APP_DB_CHANGED, { table: null });
  const dropDraft = async (app: HyperAppStore) => {
    await client.request({ op: 'removeUnder', dir: app.draft });
    previews.delete(app.dir);
  };

  return {
    handlers: {
      'db.schema': { ...all, run: (args, call) => send(call, where => ({ op: 'schema', target: where, args })) },
      'db.query': { ...all, run: (args, call) => send(call, where => ({ op: 'query', target: where, args })) },
      'db.write': {
        ...all,
        async run(args, call) {
          const result = await send<{ ids: string[]; changed: number }>(call, where => ({ op: 'write', target: where, args }));
          call.emit(HYPER_APP_DB_CHANGED, { table: args.table });
          return result;
        },
      },
    },
    // Save app: the draft's copy becomes the saved database. Retrying after a success finds no draft and does nothing.
    // Open windows read their tables again either way: the same window stays open across Edit app, Save app and Cancel.
    async commit(app) {
      const swapped = await client.request<boolean>({ op: 'swap', from: draftFile(app), to: savedFile(app) });
      await dropDraft(app);
      if (swapped) reload(app);
    },
    async discard(app) {
      const had = await fsp.access(draftFile(app)).then(() => true, () => false);
      await dropDraft(app);
      if (had) reload(app);
    },
    dirty: async app => fsp.access(draftFile(app)).then(() => true, () => false),
    async forget(app) {
      await client.request({ op: 'drop', file: savedFile(app), dir: app.draft });
      previews.delete(app.dir);
      confirming.delete(app.dir);
    },
    usage: app => client.request<number>({ op: 'size', file: savedFile(app) }),
    async panel(app): Promise<HyperAppPanelRow[]> {
      // While the app is being edited, its draft copy holds what the app shows (the saved records plus the changes),
      // and Delete data removes it too: count that copy alone, and say so.
      type Info = { tables: number; rows: number } | null;
      const draft = await client.request<Info>({ op: 'info', file: draftFile(app) });
      const info = draft ?? await client.request<Info>({ op: 'info', file: savedFile(app) });
      if (!info || !info.tables) return [];
      const unsaved = draft ? 'Unsaved' : '';
      const asking = (confirming.get(app.dir) ?? 0) > Date.now();
      if (asking) {
        return [{
          id: 'data', label: { key: `hyperApps.cap.database.confirm${unsaved}`, values: { rows: info.rows } },
          actions: [{ id: 'confirm', label: { key: 'hyperApps.cap.database.confirmDelete' }, danger: true }, { id: 'keep', label: { key: 'hyperApps.cap.database.keep' } }],
        }];
      }
      return [{
        id: 'data', label: { key: `hyperApps.cap.database.summary${unsaved}`, values: { rows: info.rows, tables: info.tables } },
        actions: [{ id: 'delete', label: { key: 'hyperApps.cap.database.delete' }, danger: true }],
      }];
    },
    async act(app, row, action) {
      if (row !== 'data') throw new HyperAppError('badRequest');
      if (action === 'delete') { confirming.set(app.dir, Date.now() + CONFIRM_MS); return; }
      if (action === 'keep') { confirming.delete(app.dir); return; }
      if (action !== 'confirm' || (confirming.get(app.dir) ?? 0) <= Date.now()) throw new HyperAppError('badRequest');
      confirming.delete(app.dir);
      // Everything goes: the saved database, an unsaved draft's copy (Save app would bring it back) and previews.
      await client.request({ op: 'drop', file: savedFile(app), dir: app.draft });
      previews.delete(app.dir);
      reload(app);
    },
    stop() {
      previews.clear(); confirming.clear();
      void client.stop();
    },
  };
});
