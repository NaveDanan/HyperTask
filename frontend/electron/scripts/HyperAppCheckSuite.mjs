import { build } from 'vite';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
await build({ configFile:false, logLevel:'error', resolve:{alias:{'@shared':path.join(root,'src/shared')}}, build:{ target:'node24', outDir:path.join(root,'.qa-check'), emptyOutDir:false,
  lib:{entry:path.join(root,'scripts/HyperAppCheckSuite.ts'),formats:['cjs'],fileName:()=> 'HyperAppCheckSuite.cjs'},
  rollupOptions:{external:['electron','zod','parse5',/^node:/]}, minify:false,
} });
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
const child=spawn(path.join(root,'node_modules/electron/dist/electron.exe'), [path.join(root,'.qa-check/HyperAppCheckSuite.cjs'),'--disable-gpu'], {cwd:root,env,windowsHide:true,stdio:'inherit'});
child.on('exit',code=>{process.exitCode=code||0;});
