import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { SettingsError } from './settings-error';
import { hyperBotHoldWindowsDirectory, hyperBotWindowsCheckFile } from './HyperBotWindowsFiles';

const absent = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const unsafe = () => new SettingsError('state', 'The bot folder contains an unsafe path or link.');
export class HyperBotDiskPublicationError extends Error {}

export function hyperBotDiskRealPath(target: string) {
  const actual = fs.realpathSync.native(target);
  const compare = (value: string) => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
  if (compare(actual) !== compare(target)) throw unsafe();
  return actual;
}

function withDirectory<T>(directory: string, action: (directory: string, verify: () => void) => T) {
  hyperBotDiskDirectory(directory, false);
  hyperBotDiskRealPath(directory);
  const original = fs.lstatSync(directory);
  const verify = () => {
    hyperBotDiskRealPath(directory);
    const current = fs.lstatSync(directory);
    if (!current.isDirectory() || current.dev !== original.dev || current.ino !== original.ino) throw unsafe();
  };
  if (process.platform !== 'linux') {
    const release = hyperBotHoldWindowsDirectory(directory);
    try { verify(); return action(directory, verify); } finally { release(); }
  }
  const fd = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(fd);
    if (opened.dev !== original.dev || opened.ino !== original.ino) throw unsafe();
    return action('/proc/self/fd/' + fd, verify);
  } finally { fs.closeSync(fd); }
}

export function hyperBotDiskDirectory(directory: string, create: boolean): boolean {
  const parent = path.dirname(directory);
  if (parent !== directory && !hyperBotDiskDirectory(parent, create)) return false;
  try {
    if (!fs.lstatSync(directory).isDirectory()) throw unsafe();
  } catch (error) {
    if (!absent(error)) throw error;
    if (!create) return false;
    try { withDirectory(parent, (safeParent, verify) => {
      verify(); fs.mkdirSync(path.join(safeParent, path.basename(directory)), { mode: 0o700 });
    }); }
    catch (mkdirError) {
      if ((mkdirError as NodeJS.ErrnoException).code !== 'EEXIST') throw mkdirError;
    }
    if (!fs.lstatSync(directory).isDirectory()) throw unsafe();
  }
  return true;
}

export function hyperBotDiskFile(file: string): fs.Stats | undefined {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1) throw unsafe();
    hyperBotWindowsCheckFile(file);
    return stat;
  } catch (error) {
    if (!absent(error)) throw error;
  }
}

export function hyperBotDiskRead(file: string, limit: number): Buffer | undefined {
  const parent = path.dirname(file);
  if (!hyperBotDiskDirectory(parent, false)) return;
  return withDirectory(parent, (directory, verify) => {
    const safe = path.join(directory, path.basename(file));
    const before = hyperBotDiskFile(safe);
    if (!before) return;
    verify();
    const fd = fs.openSync(safe, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    try {
      const opened = fs.fstatSync(fd);
      if (!opened.isFile() || opened.nlink !== 1 || opened.ino !== before.ino || opened.dev !== before.dev) throw unsafe();
      if (opened.size > limit) throw new SettingsError('state', 'This file exceeds the size limit.');
      const data = Buffer.alloc(opened.size + 1);
      let read = 0;
      while (read < data.length) {
        const count = fs.readSync(fd, data, read, data.length - read, null);
        if (!count) break;
        read += count;
      }
      if (read !== opened.size) throw new SettingsError('state', 'The file changed while it was being read.');
      return data.subarray(0, read);
    } finally { fs.closeSync(fd); }
  });
}

export function hyperBotDiskMoveFolder(from: string, to: string) {
  withDirectory(path.dirname(from), (source, verifySource) => withDirectory(path.dirname(to), (destination, verifyDestination) => {
    verifySource(); verifyDestination();
    if (!fs.lstatSync(path.join(source, path.basename(from))).isDirectory()) throw unsafe();
    fs.renameSync(path.join(source, path.basename(from)), path.join(destination, path.basename(to)));
  }));
}

export function hyperBotDiskWrite(file: string, data: string | Buffer, replace: boolean) {
  const directory = path.dirname(file);
  hyperBotDiskDirectory(directory, true);
  withDirectory(directory, (directory, verify) => {
    const target = path.join(directory, path.basename(file));
    verify();
    if (replace) hyperBotDiskFile(target);
    const temporary = path.join(directory, '.hyper-' + randomUUID() + '.tmp');
    const fd = fs.openSync(temporary, 'wx', 0o600);
    let identity: fs.Stats;
    const remove = (candidate: string) => {
      if (process.platform !== 'linux') verify();
      const current = fs.lstatSync(candidate, { throwIfNoEntry: false });
      if (!current) return;
      if (!identity || !current.isFile() || current.dev !== identity.dev || current.ino !== identity.ino) throw unsafe();
      fs.unlinkSync(candidate);
    };
    try {
      try { identity = fs.fstatSync(fd); fs.writeFileSync(fd, data); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      verify();
      if (replace) { hyperBotDiskFile(target); fs.renameSync(temporary, target); return; }
      fs.linkSync(temporary, target);
    } catch (error) {
      try { remove(temporary); } catch { /* preserve the original pre-publication error, including EEXIST */ }
      throw error;
    }
    try { remove(temporary); }
    catch (error) {
      try { remove(target); }
      catch { throw new HyperBotDiskPublicationError('A file may remain after the write could not be finalized.'); }
      // The target was removed. The hidden temporary file can still be locked.
      throw error;
    }
  });
}

export function hyperBotDiskRemove(file: string): boolean {
  const parent = path.dirname(file);
  if (!hyperBotDiskDirectory(parent, false)) return false;
  return withDirectory(parent, (directory, verify) => {
    const target = path.join(directory, path.basename(file));
    if (!hyperBotDiskFile(target)) return false;
    verify();
    fs.unlinkSync(target);
    return true;
  });
}
