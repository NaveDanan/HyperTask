import { app, dialog, type BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { HyperAppBytes, HyperAppError, type HyperAppPanelRow } from '@shared/HyperAppCapabilities/HyperAppCapability';
import {
  HYPER_APP_FILE_LIMITS, HYPER_APP_FILES_CHANGED, HYPER_APP_FILES_LARGE, HYPER_APP_SAVE_GESTURE_MS, HYPER_APP_SAVE_TYPES, hyperAppFiles,
} from '@shared/HyperAppCapabilities/HyperAppFilesContract';
import { hyperBotSafeCsv } from '../HyperBotSpreadsheetSafety';
import { HyperAppLibrary, hyperAppFreeName, type HyperAppLibraryPlace } from './HyperAppFilesLibrary';
import { HyperAppGrants, hyperAppRetry } from './HyperAppGrants';
import { hyperAppMain, type HyperAppCall, type HyperAppStore } from './HyperAppMain';

/** CSV and TSV are rewritten so no cell starts a formula; larger text files are refused. */
const TEXT_TABLE_BYTES = 128 * 1024 * 1024;
const FORMULA = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]|^sep\s*=/i, NUMBER = /^-(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * TSV cells that would start a formula get a leading apostrophe (hyperBotSafeCsv does the same for CSV); in a
 * quoted cell it goes inside the quote, and tabs or line breaks inside quotes stay part of the cell. Rows end at
 * CRLF, LF or a lone CR, as spreadsheets read them. Everything else is kept byte for byte.
 */
export function hyperAppSafeTsv(source: string) {
  const bom = source.startsWith('\uFEFF') ? '\uFEFF' : '';
  // `[^"]*(?:""[^"]*)*`, not `(?:[^"]|"")*`: the same cells, without a backtracking frame per character.
  const cells = /(?:"([^"]*(?:""[^"]*)*)"(?=[\t\r\n]|$)|([^\t\r\n]*))(\r\n|[\t\r\n]|$)/y;
  const output = [bom];
  for (let at = bom.length; at < source.length;) {
    cells.lastIndex = at;
    const match = cells.exec(source)!;
    const quoted = match[1] !== undefined, value = quoted ? match[1]!.replaceAll('""', '"') : match[2]!;
    const raw = match[0].slice(0, match[0].length - match[3]!.length);
    output.push(FORMULA.test(value) && !NUMBER.test(value) ? (quoted ? '"\'' + raw.slice(1) : "'" + raw) : raw, match[3]!);
    at = cells.lastIndex;
  }
  return output.join('');
}

const inside = (parent: string, child: string) => {
  const relative = path.relative(parent.toLowerCase(), child.toLowerCase());
  // `..report.txt` is a name inside; only a `..` segment leads out (a backslash is a name character on POSIX).
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
};
async function realDirectory(target: string) {
  const real = await fsp.realpath(target).catch(() => undefined);
  return real ?? path.join(await fsp.realpath(path.dirname(target)), path.basename(target));
}

/**
 * Copies staged bytes to the path the person chose: an allowed type (checked on the final path), never inside
 * HyperTask's own data, formulas neutralised in CSV/TSV, written through a temporary file, marked as coming from
 * outside this computer on Windows, and never opened.
 */
export async function hyperAppSaveCopy(source: HyperAppBytes, target: string, protectedDirs: string[], signal: AbortSignal) {
  const extension = path.extname(target).slice(1).toLowerCase();
  if (!(HYPER_APP_SAVE_TYPES as readonly string[]).includes(extension)) throw new HyperAppError('unsupportedType');
  const real = await realDirectory(target);
  for (const dir of protectedDirs) {
    const dirReal = await fsp.realpath(dir).catch(() => path.resolve(dir));
    if (inside(dirReal, real) || inside(path.resolve(dir), path.resolve(target))) throw new HyperAppError('notHere');
  }
  signal.throwIfAborted();
  const partial = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.part`);
  try {
    if (extension === 'csv' || extension === 'tsv') {
      if (source.size > TEXT_TABLE_BYTES) throw new HyperAppError('fileTooLarge');
      const raw = await fsp.readFile(source.path);
      // Only UTF-8 text is rewritten; anything else would be saved damaged. The byte order mark is kept.
      let text: string;
      try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw); } catch { throw new HyperAppError('unsupportedType'); }
      if (text.includes('\0')) throw new HyperAppError('unsupportedType');
      let safe: string;
      try { safe = extension === 'csv' ? hyperBotSafeCsv(text) : hyperAppSafeTsv(text); } catch { throw new HyperAppError('unsupportedType'); }
      signal.throwIfAborted();
      await fsp.writeFile(partial, safe, { flag: 'wx', signal });
    } else {
      await pipeline(createReadStream(source.path), createWriteStream(partial, { flags: 'wx' }), { signal });
    }
    signal.throwIfAborted();
    // A cancel during a retry's wait stops it, so nothing is written after the app was told `cancelled`.
    await hyperAppRetry(() => { signal.throwIfAborted(); return fsp.rename(partial, target); });
  } catch (error) {
    await fsp.rm(partial, { force: true }).catch(() => {});
    throw error;
  }
  if (process.platform === 'win32') await fsp.writeFile(target + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n').catch(() => {});
}

/** Bytes as "12.4 MB", kept left to right inside Hebrew text. */
export function hyperAppSizeText(bytes: number) {
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return '\u2066' + (unit ? value.toFixed(1).replace(/\.0$/, '') : String(Math.round(value))) + ' ' + units[unit] + '\u2069';
}
const savable = (name: string) => (HYPER_APP_SAVE_TYPES as readonly string[]).includes(path.extname(name).slice(1).toLowerCase());
/** How many files the access panel lists one by one. */
const PANEL_FILES = 200;

/**
 * The files capability in main: the app's file library (`library.*`) and copies saved through the system Save
 * dialog (`files.save`). Saved files live in `<app.dir>/files`; a draft's changes in `<app.draft>/files` until
 * Save app; a preview's in its session's scratch folder, never kept.
 */
export const hyperAppFilesMain = hyperAppMain(hyperAppFiles, services => {
  const open = new WeakSet<BrowserWindow>();
  /** HyperTask's data: the core's support folder and Electron's own (settings such as HyperVoice's). */
  const protectedDirs = () => [services.supportDirectory, app.getPath('userData')];
  const library = new HyperAppLibrary();
  const grants = new HyperAppGrants();
  /** Apps whose "Delete all files" waits for a second click, until the time stored. */
  const confirming = new Map<string, number>();
  const savedOf = (app: HyperAppStore) => path.join(app.dir, 'files');
  const draftOf = (app: HyperAppStore) => path.join(app.draft, 'files');
  /** Tells the app's open windows to list their files again. */
  const notify = (app: { emit: HyperAppCall['emit'] }) => app.emit(HYPER_APP_FILES_CHANGED, {});
  function placeOf(call: HyperAppCall): HyperAppLibraryPlace {
    if (call.mode === 'saved') return { saved: savedOf(call) };
    if (call.mode === 'draft') return { saved: savedOf(call), overlay: draftOf(call) };
    return { saved: savedOf(call), overlay: path.join(call.tmp, 'files'), preview: true, base: draftOf(call) };
  }
  /** Other capabilities' bytes (a database, ...): the quota counts everything the app keeps. */
  const others = async (call: HyperAppCall) => Math.max(0, (await call.usage()) - await library.savedBytes(savedOf(call)));

  /** One native dialog per window; `run` gets it. */
  async function withDialog<T>(run: (window: BrowserWindow) => Promise<T>): Promise<T> {
    const window = services.window();
    if (!window || window.isDestroyed()) throw new HyperAppError('unavailable');
    if (open.has(window)) throw new HyperAppError('busy');
    open.add(window);
    try { return await run(window); } finally { open.delete(window); }
  }
  const saveDialog = (name: string) => withDialog(window => {
    const extension = path.extname(name).slice(1).toLowerCase();
    return dialog.showSaveDialog(window, {
      defaultPath: path.join(app.getPath('downloads'), name),
      filters: savable(name) ? [{ name: extension.toUpperCase(), extensions: [extension] }] : [],
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    });
  });

  const silent = 'silent' as const;
  /** Every library method runs in a preview too, on the preview's own throwaway changes. */
  const library_ = <A>(run: (args: A, call: HyperAppCall, prepared?: unknown) => unknown) =>
    ({ permission: silent, draft: 'run' as const, preview: (args: A, call: HyperAppCall) => run(args, call), run });

  return {
    handlers: {
      'files.save': {
        // The Save dialog is the person's own choice: no card, but only right after a click in the app.
        permission: () => ({ ask: 'never', gesture: { ms: HYPER_APP_SAVE_GESTURE_MS, on: 'call' } }),
        draft: 'run',
        preview: 'refuse',
        async run({ name, data, id }, call) {
          // A file the app keeps is copied straight from its library, without a trip through the app.
          const source = data ?? await library.get(placeOf(call), id!);
          const chosen = await saveDialog(name);
          // The app may have been closed or the call cancelled while the dialog was open: write nothing then.
          call.signal.throwIfAborted();
          if (chosen.canceled || !chosen.filePath) return { saved: false };
          await hyperAppSaveCopy(source, chosen.filePath, protectedDirs(), call.signal);
          return { saved: true, name: path.basename(chosen.filePath) };
        },
      },
      'library.list': library_((_args, call) => library.list(placeOf(call))),
      'library.put': {
        // Silent up to the app's storage limit; going past it asks once for up to 5 GB.
        async permission({ data, replaceId }, call) {
          if (call.mode === 'preview') return null;
          // The same footprint the write is checked against, the draft included.
          const total = await others(call) + await library.bytesAfter(placeOf(call), { id: replaceId ?? '', size: data.size }, draftOf(call));
          if (total <= HYPER_APP_FILE_LIMITS.app || total > HYPER_APP_FILE_LIMITS.large) return null;
          return {
            ask: 'once', grant: HYPER_APP_FILES_LARGE, label: { key: 'hyperApps.cap.files.grant' }, gesture: { ms: HYPER_APP_SAVE_GESTURE_MS, on: 'prompt' },
            card: {
              title: { key: 'hyperApps.cap.files.ask', values: { app: call.appName } },
              body: [{ key: 'hyperApps.cap.files.askBody' }],
              rows: [{ label: { key: 'hyperApps.cap.files.askUsed' }, value: hyperAppSizeText(total) }],
              allow: { key: 'hyperApps.cap.files.allowLarge' },
            },
          };
        },
        draft: 'run',
        // A preview never asks: past the limit it is refused.
        preview: async (args, call) => {
          const quota = call.granted(HYPER_APP_FILES_LARGE).length ? HYPER_APP_FILE_LIMITS.large : HYPER_APP_FILE_LIMITS.app;
          const file = await library.put(placeOf(call), args, { quota, others: await others(call) }, undefined, call.signal);
          notify(call);
          return file;
        },
        async run(args, call) {
          // `granted` was read before the question: an answer given in this call shows in `answer`.
          const large = call.granted(HYPER_APP_FILES_LARGE).length > 0 || call.answer === 'allow';
          const file = await library.put(placeOf(call), args, { quota: large ? HYPER_APP_FILE_LIMITS.large : HYPER_APP_FILE_LIMITS.app, others: await others(call) }, draftOf(call), call.signal);
          notify(call);
          return file;
        },
      },
      'library.get': library_(async ({ id }: { id: string }, call) => ({ data: await library.get(placeOf(call), id) })),
      'library.rename': library_(async ({ id, name }: { id: string; name: string }, call) => {
        const file = await library.rename(placeOf(call), id, name, draftOf(call), call.signal);
        notify(call);
        return file;
      }),
      'library.delete': library_(async ({ id }: { id: string }, call) => {
        await library.delete(placeOf(call), id, draftOf(call), call.signal);
        notify(call);
        return true;
      }),
      'library.restore': library_(async ({ id }: { id: string }, call) => {
        const quota = call.granted(HYPER_APP_FILES_LARGE).length ? HYPER_APP_FILE_LIMITS.large : HYPER_APP_FILE_LIMITS.app;
        const file = await library.restore(placeOf(call), id, { quota, others: await others(call) }, draftOf(call), call.signal);
        notify(call);
        return file;
      }),
      'library.usage': library_(async (_args, call) => {
        const { bytes, count } = await library.stats(placeOf(call));
        const large = call.granted(HYPER_APP_FILES_LARGE).length > 0;
        return { used: await others(call) + bytes, quota: large ? HYPER_APP_FILE_LIMITS.large : HYPER_APP_FILE_LIMITS.app, count };
      }),
    },
    // The app's windows list their files again: after Save app or Cancel the frame may stay as it is.
    commit: async app => {
      const large = (await grants.read(app.dir))[HYPER_APP_FILES_LARGE]?.state === 'allow';
      await library.commit(savedOf(app), draftOf(app), large ? HYPER_APP_FILE_LIMITS.large : HYPER_APP_FILE_LIMITS.app);
      notify(app);
    },
    discard: app => library.discard(savedOf(app), draftOf(app)).then(() => notify(app)),
    dirty: app => library.dirty(draftOf(app)),
    forget: app => { confirming.delete(app.dir); return library.settle(savedOf(app)); },
    usage: app => library.savedBytes(savedOf(app)),
    async panel(app) {
      const files = await library.saved(savedOf(app));
      if (!files.length) return [];
      const large = (await grants.read(app.dir))[HYPER_APP_FILES_LARGE]?.state === 'allow';
      const used = files.reduce((sum, file) => sum + file.size, 0);
      const asking = (confirming.get(app.dir) ?? 0) > Date.now();
      const rows: HyperAppPanelRow[] = [{
        id: '*',
        label: { key: 'hyperApps.cap.files.summary', values: { count: files.length, used: hyperAppSizeText(used), quota: hyperAppSizeText(large ? HYPER_APP_FILE_LIMITS.large : HYPER_APP_FILE_LIMITS.app) } },
        actions: asking
          ? [{ id: 'confirmDeleteAll', label: { key: 'hyperApps.cap.files.confirmDeleteAll', values: { count: files.length } }, danger: true }, { id: 'keep', label: { key: 'hyperApps.cap.files.keep' } }]
          : [{ id: 'saveAll', label: { key: 'hyperApps.cap.files.saveAll' } }, { id: 'deleteAll', label: { key: 'hyperApps.cap.files.deleteAll' }, danger: true }],
      }];
      for (const file of files.slice(0, PANEL_FILES)) {
        rows.push({
          id: file.id, label: { key: 'hyperApps.cap.files.file', values: { name: file.name } },
          detail: savable(file.name) ? hyperAppSizeText(file.size) : `${hyperAppSizeText(file.size)} · ${path.extname(file.name).slice(1).toUpperCase() || '?'}`,
          actions: [...(savable(file.name) ? [{ id: 'save', label: { key: 'hyperApps.cap.files.saveCopy' } }] : []), { id: 'delete', label: { key: 'hyperApps.cap.files.delete' }, danger: true }],
        });
      }
      if (files.length > PANEL_FILES) rows.push({ id: 'more', label: { key: 'hyperApps.cap.files.more', values: { count: files.length - PANEL_FILES } } });
      return rows;
    },
    async act(app, row, action) {
      const saved = savedOf(app);
      // '*' is the whole library; the delete confirmation also uses it for Save files first.
      if (row === '*') {
        if (action === 'deleteAll') confirming.set(app.dir, Date.now() + 60_000);
        else if (action === 'keep') confirming.delete(app.dir);
        else if (action === 'confirmDeleteAll') {
          if ((confirming.get(app.dir) ?? 0) <= Date.now()) throw new HyperAppError('badRequest');
          confirming.delete(app.dir);
          await library.clear(saved, draftOf(app));
          notify(app);
        } else if (action === 'saveAll') await saveAll(app);
        else throw new HyperAppError('badRequest');
        return;
      }
      const file = (await library.saved(saved)).find(item => item.id === row);
      if (!file) throw new HyperAppError('notFound');
      if (action === 'delete') { await library.delete({ saved }, file.id, draftOf(app)); notify(app); }
      else if (action === 'save') {
        const chosen = await saveDialog(file.name);
        if (chosen.canceled || !chosen.filePath) return;
        await hyperAppSaveCopy(new HyperAppBytes(file.path, file.size, file.type), chosen.filePath, protectedDirs(), new AbortController().signal);
      } else throw new HyperAppError('badRequest');
    },
  };

  /**
   * "Save all": copies every file of an allowed type into a folder the person chooses, never over a file there.
   * Files of other types, or that cannot be copied as they are (a CSV that is not UTF-8), stay behind and the rest are
   * still copied; the action then fails with `notAllSaved`, so the panel and Delete both say it was incomplete.
   */
  async function saveAll(store: HyperAppStore) {
    const chosen = await withDialog(window => dialog.showOpenDialog(window, { defaultPath: app.getPath('downloads'), properties: ['openDirectory', 'createDirectory'] }));
    const folder = chosen.filePaths[0];
    // Closing the picker saved nothing: answered as a stop, so Delete does not take it for "all saved".
    if (chosen.canceled || !folder) throw new HyperAppError('cancelled');
    const signal = new AbortController().signal;
    // A folder that cannot be listed fails the action: copying without its names could replace a file there.
    const taken = (await fsp.readdir(folder)).map(name => ({ id: '', name }));
    let skipped = 0;
    for (const file of await library.saved(savedOf(store))) {
      if (!savable(file.name)) { skipped++; continue; }
      const name = hyperAppFreeName(taken, file.name);
      taken.push({ id: '', name });
      try { await hyperAppSaveCopy(new HyperAppBytes(file.path, file.size, file.type), path.join(folder, name), protectedDirs(), signal); }
      catch (error) {
        // Only this file's own problem is skipped; anything about the folder or the disk stops the rest.
        if (!(error instanceof HyperAppError) || !['unsupportedType', 'fileTooLarge'].includes(error.code)) throw error;
        skipped++;
      }
    }
    if (skipped) throw new HyperAppError('notAllSaved');
  }
});
