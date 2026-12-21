import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it} from 'vitest';
it('keeps the committed icon, font and injected runtime assets reproducible',()=>{
  const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
  const output=execFileSync(process.execPath,[path.join(root,'scripts/HyperAppKitAssets.mjs'),'--check'],{cwd:root,encoding:'utf8',timeout:60000});
  expect(output).toContain('"checked":true');
});
