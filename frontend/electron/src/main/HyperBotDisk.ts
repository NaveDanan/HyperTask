import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { SettingsError } from './settings-error';

const absent = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const unsafe = () => new SettingsError('state', 'The bot folder contains an unsafe path or link.');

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
  if (process.platform !== 'linux') return action(directory, verify);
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
    try { fs.mkdirSync(directory, { mode: 0o700 }); }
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
    return stat;
  } catch (error) {
    if (!absent(error)) throw error;
  }
}

export function hyperBotDiskRead(file: string, limit: number): Buffer | undefined {
  if (!hyperBotDiskDirectory(path.dirname(file), false)) return;
  const before = hyperBotDiskFile(file);
  if (!before) return;
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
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
    try {
      try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      verify();
      if (replace) { hyperBotDiskFile(target); fs.renameSync(temporary, target); }
      else fs.linkSync(temporary, target);
    } finally {
      if (process.platform !== 'linux') verify();
      try { fs.unlinkSync(temporary); } catch (error) { if (!absent(error)) throw error; }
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
