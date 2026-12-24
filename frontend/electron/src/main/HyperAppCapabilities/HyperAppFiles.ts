import { app, dialog, type BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { HyperAppError, type HyperAppBytes } from '@shared/HyperAppCapabilities/HyperAppCapability';
import { HYPER_APP_SAVE_GESTURE_MS, HYPER_APP_SAVE_TYPES, hyperAppFiles } from '@shared/HyperAppCapabilities/HyperAppFilesContract';
import { hyperBotSafeCsv } from '../HyperBotSpreadsheetSafety';
import { hyperAppRetry } from './HyperAppGrants';
import { hyperAppMain } from './HyperAppMain';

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

/** The files capability in main. This version: `files.save`, a copy through the system Save dialog. */
export const hyperAppFilesMain = hyperAppMain(hyperAppFiles, services => {
  const open = new WeakSet<BrowserWindow>();
  return {
    handlers: {
      'files.save': {
        // The Save dialog is the person's own choice: no card, but only right after a click in the app.
        permission: () => ({ ask: 'never', gesture: { ms: HYPER_APP_SAVE_GESTURE_MS, on: 'call' } }),
        draft: 'run',
        preview: 'refuse',
        async run({ name, data }, call) {
          const window = services.window();
          if (!window || window.isDestroyed()) throw new HyperAppError('unavailable');
          if (open.has(window)) throw new HyperAppError('busy');
          open.add(window);
          let chosen: Electron.SaveDialogReturnValue;
          try {
            const extension = path.extname(name).slice(1).toLowerCase();
            const known = (HYPER_APP_SAVE_TYPES as readonly string[]).includes(extension);
            chosen = await dialog.showSaveDialog(window, {
              defaultPath: path.join(app.getPath('downloads'), name),
              filters: known ? [{ name: extension.toUpperCase(), extensions: [extension] }] : [],
              properties: ['createDirectory', 'showOverwriteConfirmation'],
            });
          } finally { open.delete(window); }
          // The app may have been closed or the call cancelled while the dialog was open: write nothing then.
          call.signal.throwIfAborted();
          if (chosen.canceled || !chosen.filePath) return { saved: false };
          // HyperTask's data: the core's support folder and Electron's own (settings such as HyperVoice's).
          await hyperAppSaveCopy(data, chosen.filePath, [services.supportDirectory, app.getPath('userData')], call.signal);
          return { saved: true, name: path.basename(chosen.filePath) };
        },
      },
    },
  };
});
