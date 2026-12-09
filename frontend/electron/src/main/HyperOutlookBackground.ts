import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire, findPackageJSON } from 'node:module';

/**
 * Outlook serves every COM call on its own UI thread, so HyperTask's background reads (timers, refreshes nobody asked
 * for) compete with the owner's typing and scrolling in Outlook. Work started inside `hyperOutlookBackground` is marked
 * background: the bridge holds it while the owner is working in Outlook and runs it with pauses that let Outlook's message
 * loop catch up. Requests from the owner's own actions (the calendar they opened, an approved bot action) never wait.
 */
const background = new AsyncLocalStorage<boolean>();
export function hyperOutlookBackground<T>(work: () => T): T { return background.run(true, work); }
/** Runs work outside any background context (for the bridge's own host, timers and listeners). */
export function hyperOutlookForeground<T>(work: () => T): T { return background.exit(work); }
export function hyperOutlookIsBackground() { return background.getStore() === true; }

export interface HyperOutlookUserApi {
  /** Foreground window, or 0. */
  foreground(): number | bigint;
  processOf(window: number | bigint): number;
  ownerOf(window: number | bigint): number | bigint;
  enabled(window: number | bigint): boolean;
  /** Milliseconds since the owner last pressed a key or moved the mouse. */
  idleMs(): number;
}
type HyperKoffi = { load: (name: string) => { func: <T>(convention: string, symbol: string, result: string, parameters: string[]) => T } };
/**
 * Koffi ships with the pinned transcribe-cpp dependency (see HyperBotWindowsFiles) and is unpacked from the ASAR archive
 * (electron-builder.shared.yml). It is resolved from this bundle first, where npm hoists it, then from transcribe-cpp, in
 * case npm nests it there; Electron's require reads both inside app.asar.
 */
function hyperKoffi(): HyperKoffi {
  try { return createRequire(__filename)('koffi') as HyperKoffi; }
  catch (error) {
    const manifest = findPackageJSON('transcribe-cpp', __filename);
    if (!manifest) throw error;
    return createRequire(manifest)('koffi') as HyperKoffi;
  }
}
let cached: HyperOutlookUserApi | null | undefined;
export function hyperOutlookUserApi(): HyperOutlookUserApi | null {
  if (cached !== undefined) return cached;
  cached = null;
  if (process.platform !== 'win32') return cached;
  try {
    const koffi = hyperKoffi();
    const user = koffi.load('user32.dll'), kernel = koffi.load('kernel32.dll');
    const getForeground = user.func<() => number | bigint>('__stdcall', 'GetForegroundWindow', 'intptr_t', []);
    const threadProcess = user.func<(window: number | bigint, pid: Buffer) => number>('__stdcall', 'GetWindowThreadProcessId', 'uint32_t', ['intptr_t', 'void *']);
    const getWindow = user.func<(window: number | bigint, command: number) => number | bigint>('__stdcall', 'GetWindow', 'intptr_t', ['intptr_t', 'uint32_t']);
    const isEnabled = user.func<(window: number | bigint) => number>('__stdcall', 'IsWindowEnabled', 'int32_t', ['intptr_t']);
    const lastInput = user.func<(info: Buffer) => number>('__stdcall', 'GetLastInputInfo', 'int32_t', ['void *']);
    const ticks = kernel.func<() => number>('__stdcall', 'GetTickCount', 'uint32_t', []);
    cached = {
      foreground: () => getForeground(),
      processOf: window => { const pid = Buffer.alloc(4); threadProcess(window, pid); return pid.readUInt32LE(0); },
      ownerOf: window => getWindow(window, 4 /* GW_OWNER */),
      enabled: window => isEnabled(window) !== 0,
      idleMs: () => {
        const info = Buffer.alloc(8); info.writeUInt32LE(8, 0);
        if (!lastInput(info)) return Infinity;
        // Both are 32-bit tick counts; the unsigned difference survives the 49-day wrap.
        return (ticks() - info.readUInt32LE(4)) >>> 0;
      },
    };
  } catch (error) {
    cached = null;
    // Once per app run (the result is kept): without these calls background Outlook work is never held.
    console.warn('HyperTask cannot see Outlook activity; background Outlook reads will not wait for the owner.', error);
  }
  return cached;
}

/** How recently the owner must have typed or clicked in an Outlook window for background reads to wait. */
export const HyperOutlookTypingMs = 3000;
export class HyperOutlookActivity {
  constructor(private readonly outlookProcesses: () => ReadonlySet<number>, private readonly api: HyperOutlookUserApi | null = hyperOutlookUserApi()) {}
  /**
   * True while the owner works in Outlook: one of its windows is in front and they gave input recently, or the window in
   * front is an Outlook dialog that disabled its owner (a modal dialog). A dialog behind another program does not count.
   */
  busy(): boolean {
    const api = this.api;
    if (!api) return false;
    try {
      const window = api.foreground();
      if (!window || !this.outlookProcesses().has(api.processOf(window))) return false;
      // A modal dialog in front disables the window that owns it; Outlook rejects or stalls object-model calls until it closes.
      const owner = api.ownerOf(window);
      if (owner && !api.enabled(owner)) return true;
      return api.idleMs() < HyperOutlookTypingMs;
    } catch { return false; }
  }
}
