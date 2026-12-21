import {app,BrowserWindow,protocol,session} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
import {hyperAppSandboxDocument,HYPER_APP_SANDBOX} from '../src/shared/HyperAppSandbox';
import {hyperAppKitGallery} from '../src/shared/HyperAppStarters/HyperAppStarters';
import {HYPER_APP_LOOKS} from '../src/shared/HyperAppKitManifest';
app.on('window-all-closed',()=>{});protocol.registerSchemesAsPrivileged([{scheme:'hyper-app',privileges:{standard:true,secure:true}}]);
const out=process.env.HYPER_APP_GALLERY_DIR||'D:/HyperQA-56-appsq/gallery';fs.mkdirSync(out,{recursive:true});
const literal=(value:unknown)=>JSON.stringify(value).replaceAll('<','\\u003c');
const walk=(dir:string):string[]=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(entry=>entry.isDirectory()?walk(path.join(dir,entry.name)):[path.join(dir,entry.name)]);
const photos=['C:/Windows/Web/Wallpaper','C:/Windows/Web/Screen'].flatMap(walk).filter(file=>/\.jpg$/i.test(file)).slice(0,4).map((file,index)=>({id:'photo-'+index,name:path.basename(file),type:'image/jpeg',size:fs.statSync(file).size,dataUrl:'data:image/jpeg;base64,'+fs.readFileSync(file).toString('base64')}));
const narrowOnly=process.argv.includes('--narrow-only');
const workspaceOnly=process.argv.includes('--workspace-only');
const results:any[]=(narrowOnly||workspaceOnly)&&fs.existsSync(path.join(out,'report.json'))?JSON.parse(fs.readFileSync(path.join(out,'report.json'),'utf8')).filter((row:any)=>workspaceOnly?row.view!=='workspace':row.width!==390):[];
const started=Date.now();fs.writeFileSync(path.join(out,'run.json'),JSON.stringify({status:'running',started}));
void app.whenReady().then(async()=>{
  try{
    const isolated=session.fromPartition('hyper-kit-gallery-'+randomUUID());isolated.setPermissionRequestHandler((_c,_p,callback)=>callback(false));isolated.webRequest.onBeforeRequest((details,callback)=>callback({cancel:! /^(?:hyper-app:|data:|blob:|about:)/.test(details.url)}));
    let host='';isolated.protocol.handle('hyper-app',()=>new Response(host,{headers:{'content-type':'text/html; charset=utf-8'}}));
    const window=new BrowserWindow({show:false,width:1024,height:1750,useContentSize:true,webPreferences:{session:isolated,nodeIntegration:false,contextIsolation:true,sandbox:true,backgroundThrottling:false,offscreen:true}});window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    for(const language of ['en-US','he'] as const)for(const look of narrowOnly?['calm'] as const:HYPER_APP_LOOKS)for(const theme of ['light','dark'] as const){
      const code=hyperAppKitGallery(language),manifest=JSON.parse(code.files['app.json']);manifest.spec.look=look;code.files['app.json']=JSON.stringify(manifest);
      const entries=[{id:'one',name:language==='he'?'קניות לשבוע':'Weekly groceries',amount:124.5,category:language==='he'?'בית':'Home',date:'2026-10-07'},{id:'two',name:language==='he'?'רכבת לחיפה':'Train to Haifa',amount:56,category:language==='he'?'נסיעות':'Travel',date:'2026-11-12'},{id:'three',name:language==='he'?'ארוחת ערב משפחתית':'Family dinner',amount:180,category:language==='he'?'בית':'Home',date:'2026-12-14'},{id:'four',name:language==='he'?'כרטיס חופשי יומי':'Daily travel pass',amount:42,category:language==='he'?'נסיעות':'Travel',date:'2026-12-20'}];
      const channel=randomUUID(),source=hyperAppSandboxDocument(code,{channel,hostOrigin:'hyper-app://kit',locale:language,theme,probe:true});
      host=`<html><head><style>html,body,iframe{margin:0;width:100%;height:100%;border:0;display:block}</style></head><body><iframe sandbox="${HYPER_APP_SANDBOX}"></iframe><script>const frame=document.querySelector('iframe'),channel=${literal(channel)},assets=${literal(photos)},storage={entries:${literal(entries)}};window.reports={};addEventListener('message',e=>{const m=e.data;if(e.source!==frame.contentWindow||m?.channel!==channel)return;if(m.type==='hyper-app-inspection'){window.reports[m.id]=m;return}if(m.version!==1)return;let value=null;if(m.method==='context')value={writable:false,theme:${literal(theme)},locale:${literal(language)}};if(m.method==='storage.get')value=storage[m.args.key]??null;if(m.method==='storage.set')storage[m.args.key]=m.args.value;if(m.method==='storage.delete')delete storage[m.args.key];if(m.method==='files.list'||m.method==='files.pick')value=assets.map(({dataUrl,...file})=>file);if(m.method==='files.read')value=assets.find(file=>file.id===m.args.id)||null;frame.contentWindow.postMessage({version:1,channel,id:m.id,ok:true,value},'*')});window.inspect=(id,step)=>frame.contentWindow.postMessage({type:'hyper-app-inspect',channel,id,step},'*');frame.srcdoc=${literal(source)};</script></body></html>`;
      for(const width of narrowOnly?[390]:look==='calm'?[1024,390]:[1024]){
        window.setContentSize(width,1750);await window.loadURL('hyper-app://kit/'+channel);await delay(1800);
        for(const view of workspaceOnly?['workspace']:['workspace','collection','photos']){
          const id=randomUUID();await window.webContents.executeJavaScript(`window.inspect(${literal(id)},{click:${literal('[data-view="'+view+'"]')}})`);
          let report:any;for(let tries=0;tries<100;tries++){report=await window.webContents.executeJavaScript(`window.reports[${literal(id)}]`);if(report)break;await delay(50);}
          if(!report?.step?.ok||!report.summary?.text)throw Error('Gallery navigation failed: '+JSON.stringify(report?.step));
          window.setContentSize(width,Math.max(844,Math.min(1750,report.summary.contentHeight+8)));await delay(80);
          const file=`${look}-${theme}-${language}-${width}-${view}.png`;
          let image;for(let attempt=0;attempt<3;attempt++){try{image=await window.webContents.capturePage();if(image.isEmpty())throw Error('Empty gallery capture');break;}catch(error){if(attempt===2)throw error;await delay(250);}}
          fs.writeFileSync(path.join(out,file),image!.toPNG());
          results.push({file,look,theme,language,width,view,settled:report?.settled,findings:report?.findings,summary:report?.summary});console.log(JSON.stringify({file,settled:report?.settled,errors:report?.findings?.length,overflow:report?.summary?.overflow}));
          fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(results,null,2));
        }
      }
    }
    window.destroy();fs.writeFileSync(path.join(out,'run.json'),JSON.stringify({status:'complete',started,finished:Date.now(),shots:results.length}));fs.writeFileSync(path.join(out,'index.html'),'<!doctype html><meta charset=utf-8><title>HyperAppKit gallery</title><style>body{font:15px system-ui;margin:24px}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(390px,1fr));gap:24px}img{max-width:100%;border:1px solid #aaa}figure{margin:0}</style><h1>HyperAppKit gallery</h1><main>'+results.map(row=>`<figure><figcaption>${row.file}</figcaption><a href="${row.file}"><img src="${row.file}" loading="lazy"></a></figure>`).join('')+'</main>');
  }catch(error){fs.writeFileSync(path.join(out,'run.json'),JSON.stringify({status:'failed',started,finished:Date.now(),shots:results.length,error:String(error)}));console.error(error);process.exitCode=1;}finally{app.exit(process.exitCode||0);}
});
