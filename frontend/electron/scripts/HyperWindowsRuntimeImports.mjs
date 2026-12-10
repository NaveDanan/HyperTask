// Reads the DLL imports of a Windows executable so the build can refuse a core that needs the Visual C++
// Redistributable, which a clean Windows PC does not have. HyperTask, developed by NaveDanan.

const MSVC_RUNTIME = /^(?:msvcp140(?:_\w+)?|vcruntime140(?:_\w+)?|concrt140|vccorlib140|vcomp140)\.dll$/i;

/** Names of the DLLs in a PE file's import directory, in table order. */
export function readPeImports(bytes) {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (file.length < 0x40 || file.readUInt16LE(0) !== 0x5a4d) throw new Error('Not a Windows executable (no MZ header).');
  const header = file.readUInt32LE(0x3c);
  if (file.readUInt32LE(header) !== 0x4550) throw new Error('Not a Windows executable (no PE signature).');
  const sectionCount = file.readUInt16LE(header + 6);
  const optional = header + 24;
  const magic = file.readUInt16LE(optional);
  if (magic !== 0x10b && magic !== 0x20b) throw new Error(`Unknown PE optional header 0x${magic.toString(16)}.`);
  const directories = optional + (magic === 0x20b ? 112 : 96);
  // NumberOfRvaAndSizes sits just before the data directories; the import directory is entry 1.
  if (file.readUInt32LE(directories - 4) < 2) return [];
  const importRva = file.readUInt32LE(directories + 8);
  if (importRva === 0) return [];
  const sections = optional + file.readUInt16LE(header + 20);

  const offsetOf = rva => {
    for (let index = 0; index < sectionCount; index += 1) {
      const section = sections + index * 40;
      const start = file.readUInt32LE(section + 12);
      const size = Math.max(file.readUInt32LE(section + 8), file.readUInt32LE(section + 16));
      if (rva >= start && rva < start + size) return file.readUInt32LE(section + 20) + rva - start;
    }
    throw new Error(`Import data at RVA 0x${rva.toString(16)} lies outside every section.`);
  };

  const names = [];
  // Each IMAGE_IMPORT_DESCRIPTOR is 20 bytes; a descriptor without a name ends the table.
  for (let descriptor = offsetOf(importRva); ; descriptor += 20) {
    const nameRva = file.readUInt32LE(descriptor + 12);
    if (nameRva === 0) break;
    const start = offsetOf(nameRva);
    const end = file.indexOf(0, start);
    if (end < 0) throw new Error('Unterminated import name.');
    names.push(file.toString('latin1', start, end));
  }
  return names;
}

/** The imports that only the Visual C++ Redistributable provides. */
export function msvcRuntimeImports(names) {
  return names.filter(name => MSVC_RUNTIME.test(name));
}
