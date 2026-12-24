// HyperTask by NaveDanan. Makes the Minimal Windows edition after `npm run build:release:windows`.
//
// Minimal is the Full package without the bundled LibreOffice and the bundled Whisper model. This script copies
// dist/windows/win-unpacked without those two, then packages the copy (--prepackaged) into
// HyperTask-<version>-windows-x64-Minimal-setup.exe and HyperTask-<version>-windows-x64-Minimal.zip in dist/windows-minimal.
// It never writes to win-unpacked or to the Full files.
//
// Options (for tests): --unpacked <dir> (default dist/windows/win-unpacked), --output <dir> (default dist/windows-minimal).
import { cp, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Arch, Platform, build } from 'electron-builder';

const root = fileURLToPath(new URL('../', import.meta.url));
const { values } = parseArgs({ options: { unpacked: { type: 'string' }, output: { type: 'string' } } });
const unpacked = path.resolve(root, values.unpacked ?? 'dist/windows/win-unpacked');
const output = path.resolve(root, values.output ?? 'dist/windows-minimal');
const staging = path.join(root, '.cache', 'windows-minimal', 'win-unpacked');

// Paths relative to win-unpacked, with forward slashes. Each must exist, so a renamed path cannot make Minimal equal Full.
const HYPER_MINIMAL_LEFT_OUT = ['resources/artifact-runtime/libreoffice', 'resources/models/whisper-large-v3-turbo-Q8_0.gguf'];

for (const item of HYPER_MINIMAL_LEFT_OUT) {
  await stat(path.join(unpacked, item)).catch(() => {
    throw Error(`${item} is missing from ${unpacked}. Run npm run build:release:windows first.`);
  });
}
const leftOut = new Set(HYPER_MINIMAL_LEFT_OUT.map(item => path.join(unpacked, item)));

await rm(staging, { recursive: true, force: true });
try {
  await cp(unpacked, staging, { recursive: true, verbatimSymlinks: true, filter: source => !leftOut.has(path.resolve(source)) });
  const artifacts = await build({
    projectDir: root,
    prepackaged: staging,
    targets: Platform.WINDOWS.createTarget(['nsis', 'zip'], Arch.x64),
    publish: 'never',
    config: {
      extends: './electron-builder.windows-release.yml',
      directories: { output },
      artifactName: '${productName}-${version}-windows-${arch}-Minimal.${ext}',
      nsis: {
        artifactName: '${productName}-${version}-windows-${arch}-Minimal-setup.${ext}',
        // Defines HYPER_MINIMAL and includes HyperInstaller.nsh, so an earlier Full install keeps its Whisper model.
        include: 'resources/HyperInstallerMinimal.nsh',
      },
    },
  });
  for (const file of artifacts) console.log(`Built ${path.relative(root, file)}`);
} finally {
  await rm(staging, { recursive: true, force: true });
}
