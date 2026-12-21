import {build} from 'vite';
import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
await build({configFile:false,logLevel:'error',resolve:{alias:{'@shared':path.join(root,'src/shared')}},build:{write:true,target:'node24',minify:false,outDir:path.join(root,'.qa-check'),emptyOutDir:false,lib:{entry:path.join(root,'scripts/HyperAppKitGallery.ts'),formats:['cjs'],fileName:()=> 'HyperAppKitGallery.cjs'},rollupOptions:{external:['electron','parse5','zod',/^node:/]}}});
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
const child=spawn(path.join(root,'node_modules/electron/dist/electron.exe'),[path.join(root,'.qa-check/HyperAppKitGallery.cjs'),'--disable-gpu',...process.argv.slice(2)],{cwd:root,env,windowsHide:true,stdio:'inherit'});child.on('exit',code=>process.exitCode=code||0);
