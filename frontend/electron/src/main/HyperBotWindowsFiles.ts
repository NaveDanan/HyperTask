import { createRequire, findPackageJSON } from 'node:module';
import path from 'node:path';
import { SettingsError } from './settings-error';

type Handle = bigint | number;
type NativeApi = {
  open: (file: string, access: number, share: number, security: null, disposition: number, flags: number, template: number) => Handle;
  info: (handle: Handle, type: number, buffer: Buffer, length: number) => number;
  close: (handle: Handle) => number;
  attributes: (file: string) => number;
  clipboardSequence: () => number;
};
let cached: NativeApi | undefined;

function windowsApi(): NativeApi {
  if (cached) return cached;
  // Koffi is already shipped with the pinned transcribe-cpp dependency.
  const manifest = findPackageJSON('transcribe-cpp', __filename);
  if (!manifest) throw new SettingsError('unsupported', 'Windows bot folder protection is unavailable.');
  const koffi = createRequire(manifest)('koffi') as { load: (name: string) => {
    func: <T>(convention: string, symbol: string, result: string, parameters: string[]) => T;
  } };
  const kernel = koffi.load('kernel32.dll'), user = koffi.load('user32.dll');
  cached = {
    open: kernel.func('__stdcall', 'CreateFileW', 'intptr_t', ['str16', 'uint32_t', 'uint32_t', 'void *', 'uint32_t', 'uint32_t', 'intptr_t']),
    info: kernel.func('__stdcall', 'GetFileInformationByHandleEx', 'int32_t', ['intptr_t', 'int32_t', 'void *', 'uint32_t']),
    close: kernel.func('__stdcall', 'CloseHandle', 'int32_t', ['intptr_t']),
    attributes: kernel.func('__stdcall', 'GetFileAttributesW', 'uint32_t', ['str16']),
    clipboardSequence: user.func('__stdcall', 'GetClipboardSequenceNumber', 'uint32_t', []),
  };
  return cached;
}

export function hyperBotWindowsCheckFile(file: string) {
  if (process.platform !== 'win32') return;
  const attributes = windowsApi().attributes(path.toNamespacedPath(file));
  if (attributes === 0xffffffff || attributes & 0x410) throw new SettingsError('state', 'The bot folder contains an unsafe path or link.');
}

/** Lock each ancestor against rename and metadata writes while a pathname is used. */
export function hyperBotHoldWindowsDirectory(directory: string) {
  if (process.platform !== 'win32') return () => {};
  const api = windowsApi();
  const parts: string[] = [];
  for (let current = path.resolve(directory); current !== path.dirname(current); current = path.dirname(current)) parts.push(current);
  const handles: Handle[] = [];
  const release = () => { for (const handle of handles.splice(0).reverse()) api.close(handle); };
  try {
    for (const part of parts.reverse()) {
      // FILE_READ_ATTRIBUTES, FILE_SHARE_READ, OPEN_EXISTING, BACKUP_SEMANTICS | OPEN_REPARSE_POINT.
      const handle = api.open(path.toNamespacedPath(part), 0x80, 1, null, 3, 0x02200000, 0);
      if (handle === -1 || handle === -1n) throw new SettingsError('state', 'A bot folder directory is unavailable or in use.');
      handles.push(handle);
      const attributes = Buffer.alloc(8);
      if (!api.info(handle, 9, attributes, attributes.length) || (attributes.readUInt32LE(0) & 0x410) !== 0x10) {
        throw new SettingsError('state', 'The bot folder contains an unsafe path or link.');
      }
    }
    return release;
  } catch (error) { release(); throw error; }
}

export function hyperBotWindowsClipboardSequence() {
  if (process.platform !== 'win32') return;
  try { return windowsApi().clipboardSequence() || undefined; } catch { return undefined; }
}
