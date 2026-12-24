// Runs the HyperTheatre rehearsal checker inside a real Electron main process against good and broken apps.
// Isolated: user data and support data live under .qa-check; nothing reads the real profile.
import { build } from 'vite';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, '.qa-check');
await build({ configFile: false, logLevel: 'error', resolve: { alias: { '@shared': path.join(root, 'src/shared') } }, build: { target: 'node24', outDir: out, emptyOutDir: false,
  // The documents worker runs from a file next to the suite, as it does next to the app's main bundle.
  lib: { entry: { HyperTheatreCheckSuite: path.join(root, 'scripts/HyperTheatreCheckSuite.ts'), HyperAppDocumentWorker: path.join(root, 'src/main/HyperAppCapabilities/HyperAppDocumentWorker.ts') },
    formats: ['cjs'], fileName: (_format, name) => name === 'HyperTheatreCheckSuite' ? 'HyperTheatreCheckSuite.cjs' : name + '.js' },
  rollupOptions: { external: ['electron', 'zod', 'parse5', 'exceljs', 'mammoth', 'docx', 'jszip', /^node:/] }, minify: false,
} });
const profile = path.join(out, 'theatre-profile'), support = path.join(out, 'theatre-support');
mkdirSync(profile, { recursive: true }); mkdirSync(support, { recursive: true });
const env = { ...process.env, HYPERTASK_SUPPORT_DIR: support }; delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(path.join(root, 'node_modules/electron/dist/electron.exe'), [path.join(out, 'HyperTheatreCheckSuite.cjs'), `--user-data-dir=${profile}`, ...process.argv.slice(2)], { cwd: root, env, windowsHide: true, stdio: 'inherit' });
console.log(`electron pid ${child.pid}`);
child.on('exit', (code, signal) => { process.exitCode = signal ? 1 : code ?? 1; });
