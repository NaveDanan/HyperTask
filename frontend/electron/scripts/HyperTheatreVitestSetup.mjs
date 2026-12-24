// Vitest global setup: writes the generated HyperTheatre runtime (not committed) before the tests import it.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export default function setup() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  execFileSync(process.execPath, [path.join(root, 'scripts/HyperTheatreAssets.mjs'), '--runtime'], { cwd: root, stdio: 'inherit', timeout: 300_000 });
}
