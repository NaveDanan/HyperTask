import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { msvcRuntimeImports, readPeImports } from './HyperWindowsRuntimeImports.mjs';

/** A minimal PE32+ image with one section that holds the import table and the given DLL names. */
function peWithImports(dlls) {
  const file = Buffer.alloc(0x400);
  file.writeUInt16LE(0x5a4d, 0);
  file.writeUInt32LE(0x40, 0x3c);
  file.writeUInt32LE(0x4550, 0x40);
  file.writeUInt16LE(0x8664, 0x44);
  file.writeUInt16LE(1, 0x46);
  file.writeUInt16LE(240, 0x54);
  const optional = 0x58;
  file.writeUInt16LE(0x20b, optional);
  file.writeUInt32LE(16, optional + 108);
  file.writeUInt32LE(0x1000, optional + 120);
  file.writeUInt32LE(20 * (dlls.length + 1), optional + 124);
  const section = optional + 240;
  file.write('.idata', section, 'latin1');
  file.writeUInt32LE(0x200, section + 8);
  file.writeUInt32LE(0x1000, section + 12);
  file.writeUInt32LE(0x200, section + 16);
  file.writeUInt32LE(0x200, section + 20);
  let name = 0x100;
  dlls.forEach((dll, index) => {
    file.writeUInt32LE(0x1000 + name, 0x200 + index * 20 + 12);
    file.write(`${dll}\0`, 0x200 + name, 'latin1');
    name += dll.length + 1;
  });
  return file;
}

test('reads every DLL from the import directory', () => {
  const dlls = ['KERNEL32.dll', 'MSVCP140.dll', 'VCRUNTIME140.dll', 'api-ms-win-crt-heap-l1-1-0.dll'];
  assert.deepEqual(readPeImports(peWithImports(dlls)), dlls);
  assert.deepEqual(readPeImports(peWithImports([])), []);
});

test('flags only the DLLs that come from the Visual C++ Redistributable', () => {
  const imports = ['KERNEL32.dll', 'MSVCP140.dll', 'msvcp140_1.dll', 'VCRUNTIME140.dll', 'VCRUNTIME140_1.dll', 'concrt140.dll',
    'api-ms-win-crt-runtime-l1-1-0.dll', 'ucrtbase.dll', 'bcrypt.dll', 'msvcp140.dll.bak'];
  assert.deepEqual(msvcRuntimeImports(imports), ['MSVCP140.dll', 'msvcp140_1.dll', 'VCRUNTIME140.dll', 'VCRUNTIME140_1.dll', 'concrt140.dll']);
});

test('refuses files that are not Windows executables', () => {
  assert.throws(() => readPeImports(Buffer.from('#!/bin/sh\n'.padEnd(0x80, ' '))), /no MZ header/);
  const truncated = peWithImports(['KERNEL32.dll']);
  truncated.writeUInt32LE(0x5000, 0x58 + 120);
  assert.throws(() => readPeImports(truncated), /outside every section/);
});

test('reads the imports of the running Windows Node.js', { skip: process.platform !== 'win32' }, () => {
  const imports = readPeImports(readFileSync(process.execPath)).map(name => name.toLowerCase());
  assert.ok(imports.includes('kernel32.dll'), imports.join(', '));
});
