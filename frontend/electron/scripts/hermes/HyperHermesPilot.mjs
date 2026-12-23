import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';

const [command, directory, input, ...extra] = process.argv.slice(2);
const installation = process.env.HYPER_HERMES_SOURCE;
if (!installation || !directory || !['submit', 'gateway', 'collect', 'cancel'].includes(command)
    || (command === 'submit') !== Boolean(input) || extra.length) {
  throw new Error('Set HYPER_HERMES_SOURCE, then run node scripts/hermes/HyperHermesPilot.mjs submit|gateway|collect|cancel <directory> [snapshot.json]');
}
const root = fileURLToPath(new URL('../../', import.meta.url));
// Build both main-process entries, as Electron does. The document validator
// starts HyperBotDocumentWorker.js next to its own bundle.
await mkdir(resolve(root, '.cache'), { recursive: true });
const outDir = await mkdtemp(resolve(root, '.cache/hermes-pilot-'));
try {
  await build({
    root, configFile: false, envDir: false, logLevel: 'error',
    resolve: { alias: { '@shared': resolve(root, 'src/shared') } },
    build: {
      ssr: true, outDir, emptyOutDir: false,
      rolldownOptions: {
        input: ['HyperHermesPilot', 'HyperBotDocumentWorker'].map(name => resolve(root, 'src/main/' + name + '.ts')),
        output: { format: 'cjs', entryFileNames: '[name].js', chunkFileNames: '[name]-[hash].js' },
      },
    },
  });
  const pilot = await import(pathToFileURL(resolve(outDir, 'HyperHermesPilot.js')).href);
  const snapshot = input ? JSON.parse(await readFile(input, 'utf8')) : undefined;
  console.log(JSON.stringify(await pilot.runHyperHermesPilot(command, installation, resolve(directory), snapshot)));
} finally {
  await rm(outDir, { recursive: true, force: true });
}
