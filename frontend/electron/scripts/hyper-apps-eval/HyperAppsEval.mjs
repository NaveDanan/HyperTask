/** Real-composer eval. Only loopback CDP is accessed here; model requests use HyperTask. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { appsButton, probeSavedApp } from './HyperAppsProbe.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '../../package.json'));
const args = process.argv.slice(2);
const option = (key, fallback) => args.includes(key) ? args[args.indexOf(key) + 1] : fallback;
const port = Number(option('--port', process.env.CDP_PORT || 9380));
if (!Number.isInteger(port) || (port !== 9397 && (port < 9380 || port > 9389))) throw Error('Use an assigned isolated QA port (9380–9389 or 9397).');
const out = option('--out') ?? fs.mkdtempSync(path.join(os.tmpdir(), 'HyperTask-apps-eval-'));
const models = option('--models', 'gpt-6.1-sol,claude-opus-5.5').split(',');
const only = option('--only', '').split(',').filter(Boolean);
const requests = JSON.parse(fs.readFileSync(path.join(here, 'requests.json'), 'utf8'));
fs.mkdirSync(out, { recursive: true });
console.log('Evaluation output:', out);
const listTargets = async () => (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) })).json();
const targets = await listTargets();
const target = targets.find(t => t.type === 'page' && /index\.html$/.test(t.url));
if (!target) throw Error('Open the dedicated QA HyperTask instance first.');
async function connect(target) {
  const url = new URL(target.webSocketDebuggerUrl);
  if (url.origin !== `ws://127.0.0.1:${port}`) throw Error('Expected the assigned loopback QA target.');
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(Error('CDP connection failed')); });
  let seq = 0; const pending = new Map();
  ws.onclose = () => { for (const p of pending.values()) p.reject(Error('CDP disconnected; QA instance closed')); pending.clear(); };
  ws.onmessage = event => { const m = JSON.parse(event.data); const p = pending.get(m.id); if (p) { pending.delete(m.id); m.error ? p.reject(Error(m.error.message)) : p.resolve(m.result); } };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    if (ws.readyState !== WebSocket.OPEN) return reject(Error('CDP disconnected; QA instance closed'));
    const id = ++seq, timer = setTimeout(() => { pending.delete(id); reject(Error('CDP command timed out: ' + method)); }, 30000);
    pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression, contextId) => {
    const r = await send('Runtime.evaluate', { expression, contextId, awaitPromise: true, returnByValue: true, userGesture: contextId === undefined });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.text + ': ' + (r.exceptionDetails.exception?.description || ''));
    return r.result?.value;
  };
  return { evaluate, send, close: () => ws.close() };
}
const host = await connect(target);
const { send, evaluate } = host;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const sidebarReady = `!!document.body?.innerText?.trim() && !!${appsButton}`;
let startupRestore;
const observe = async () => {
  await until(sidebarReady, 60000);
  const view = await evaluate(`({text:document.body.innerText,restore:!!document.querySelector('[aria-label=Restore]'),prompt:document.querySelector('.ha-chat textarea')?.value})`);
  fs.appendFileSync(path.join(out, 'observations.jsonl'), JSON.stringify({ at: Date.now(), ...view }) + '\n');
  startupRestore ??= view.restore;
  if (view.restore !== startupRestore) throw Error('Window geometry changed unexpectedly; leave this instance to the owner.');
  return view;
};
const action = async expression => { await observe(); return evaluate(expression); };
const click = async selector => {
  await observe();
  const point = await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('Missing control: '+${JSON.stringify(selector)});e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
};
const until = async (expression, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { const r = await evaluate(expression); if (r) return r; await wait(400); } throw Error('Timed out waiting for ' + expression.slice(0, 100)); };
await until(sidebarReady, 60000);
await wait(500);
const walkFiles = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walkFiles(path.join(dir, e.name)) : [path.join(dir, e.name)]);
const photos = ['C:/Windows/Web/Wallpaper', 'C:/Windows/Web/Screen'].flatMap(walkFiles).filter(p => /\.jpg$/i.test(p)).slice(0, 4);
const fixtures = path.join(out, 'inputs'); fs.mkdirSync(fixtures, { recursive: true });
const { Document, Packer, Paragraph } = require('docx');
fs.writeFileSync(path.join(fixtures, 'reading.docx'), await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('רשימת קריאה'), new Paragraph('מסעות אל הצפון — נועה לוי'), new Paragraph('מפות של ים — יואב כהן')] }] })));
const ExcelJS = require('exceljs'); const workbook = new ExcelJS.Workbook(); const sheet = workbook.addWorksheet('Inventory'); sheet.addRows([['Item','Quantity','Minimum'], ['Notebook',12,5], ['Pencil',3,10], ['Folder',8,4]]); await workbook.xlsx.writeFile(path.join(fixtures, 'inventory.xlsx'));
// Small valid PDF fixture, authored for this evaluation.
const pdfObjects = ['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
const pdfText = 'BT /F1 18 Tf 50 740 Td (Course notes: Product research) Tj 0 -30 Td (Interview people. Record observations. Test assumptions.) Tj ET';
pdfObjects.push(`<< /Length ${pdfText.length} >>\nstream\n${pdfText}\nendstream`);
let pdf = '%PDF-1.4\n'; const offsets = [0]; for (const [i, obj] of pdfObjects.entries()) { offsets.push(pdf.length); pdf += `${i+1} 0 obj\n${obj}\nendobj\n`; } const xref = pdf.length; pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n => String(n).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`; fs.writeFileSync(path.join(fixtures, 'course.pdf'), pdf);
const reportPath = path.join(out, 'report.json');
const report = fs.existsSync(reportPath) ? JSON.parse(fs.readFileSync(reportPath, 'utf8')) : { productCommit: option('--commit', '3502a5dd'), started: new Date().toISOString(), runs: [] };
const median = values => values.length ? [...values].sort((a,b)=>a-b)[Math.floor(values.length/2)] : null;
const save = () => {
  report.metrics = Object.fromEntries(models.map(model => {
    const runs = report.runs.filter(r => r.model === model);
    const saved = runs.filter(r => r.finished);
    return [model, {
      attempted:runs.length, finished:saved.length, finishRate:runs.length ? saved.length / runs.length : null,
      medianBuildMs:median(saved.map(r=>r.durationMs)), missingProbes:saved.filter(r=>!r.probe).length,
      tierAClean:saved.filter(r=>r.tierAClean).length,
    }];
  }));
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  const esc = s => String(s).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const probeNote = r => r.finished && !r.probe ? `<p>Saved app probe unavailable. ${esc(r.probeError ?? '')}</p>` : '';
  fs.writeFileSync(path.join(out, 'rating-sheet.html'), `<!doctype html><meta charset=utf-8><title>HyperTask Apps evaluation</title><style>body{font:15px system-ui;margin:32px}section{break-inside:avoid;border-top:1px solid #aaa;padding:20px 0}img{width:46%;vertical-align:top}label{display:block;margin:12px}</style><h1>HyperTask Apps evaluation</h1>${report.runs.map(r=>`<section><h2>${esc(r.model)} / ${esc(r.id)}</h2><p>${esc(r.request)}</p><p>${r.finished?'Finished':'Failed'} · ${Math.round(r.durationMs/1000)} s</p>${probeNote(r)}${(r.shots||[]).map(s=>`<img src="${esc(s)}" alt="${esc(s)}">`).join('')}<label>Would use: <input type=number min=1 max=5> / 5</label><label>Notes: <textarea></textarea></label></section>`).join('')}`);
};
try {
  for (const model of models) for (const request of requests.filter(r=>!only.length || only.includes(r.id))) {
    if (report.runs.some(r=>r.model===model&&r.id===request.id)) continue;
    const run = { model, id:request.id, request:request.request, started:Date.now(), finished:false, shots:[] };
    console.log(`START ${model} ${request.id}`);
    try {
      await action(`localStorage.setItem('hypertask.hyperApps.model.v1',${JSON.stringify(model === 'gpt-6.1-sol' ? 'hyper:v1:primary:high:0:' + model : model)})`);
      await observe(); await send('Page.reload'); await wait(2000);
      await until(`!!window.hypertask && ${sidebarReady}`);
      await action(`${appsButton}.click()`); await until(`!!document.querySelector('.ha-home')`);
      const base = request.revisionOf && report.runs.find(r=>r.model===model&&r.id===request.revisionOf&&r.finished);
      if (request.revisionOf && !base) throw Error('Base request did not finish');
      if (base) { await action(`(()=>{const b=[...document.querySelectorAll('.ha-grid>button')].find(e=>e.innerText.includes(${JSON.stringify(base.name)}));if(!b)throw Error('Missing base app');b.click()})()`); await until(`!!document.querySelector('.ha-toolbar')`); await action(`[...document.querySelectorAll('.ha-toolbar button')].find(e=>/Edit app|עריכת (?:ה)?יישום/.test(e.innerText)).click()`); }
      else await click('.ha-add');
      await until(`!!document.querySelector('.ha-chat textarea')`);
      await action(`(()=>{const e=document.querySelector('.ha-toolbar select');const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;setter.call(e,${JSON.stringify(request.locale)});e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
      if (request.linked) { const selected = await action(`(()=>{const e=document.querySelector('.ha-project select');const o=[...e.options].find(o=>o.value);if(!o)return null;e.value=o.value;e.dispatchEvent(new Event('change',{bubbles:true}));return o.text})()`); if (!selected) throw Error('No real project available'); run.project=selected; }
      let files = request.attachment === 'photos' ? photos : request.attachment === 'docx' ? [path.join(fixtures,'reading.docx')] : request.attachment === 'xlsx' ? [path.join(fixtures,'inventory.xlsx')] : request.attachment === 'pdf' ? [path.join(fixtures,'course.pdf')] : [];
      if(request.attachment === 'reference') { const shot=await send('Page.captureScreenshot',{format:'png'}); const p=path.join(fixtures,'reference.png'); fs.writeFileSync(p,Buffer.from(shot.data,'base64')); files=[p]; }
      if(files.length) { await observe(); const doc=await send('DOM.getDocument'); const input=await send('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'.ha-chat input[type=file]'}); await send('DOM.setFileInputFiles',{nodeId:input.nodeId,files}); await wait(800); }
      await action(`window.__hyperEvalEvents=[];window.__hyperEvalOff?.();window.__hyperEvalOff=window.hypertask.hyperApps.onProgress(e=>window.__hyperEvalEvents.push({...e,at:Date.now()}))`);
      await click('.ha-chat textarea'); await observe(); await send('Input.insertText',{text:request.request});
      await until(`!document.querySelector('.ha-send').disabled`);
      await click('.ha-send');
      await until(`document.querySelector('.ha-preview')?.getAttribute('aria-busy')==='true'`,5000);
      await until(`document.querySelector('.ha-preview')?.getAttribute('aria-busy')==='false'`,750000);
      run.events=await evaluate(`window.__hyperEvalEvents.map(({source,...e})=>({...e,sourceBytes:source?.length}))`);
      run.buildMs=Date.now()-run.started;
      run.attachmentNotices=await evaluate(`[...document.querySelectorAll('.ha-composer [role=alert]')].map(e=>e.innerText)`);
      run.errors=await evaluate(`[...document.querySelectorAll('.ha-thread [role=alert]')].map(e=>e.innerText)`);
      if (run.errors.length) throw Error(run.errors.join('; '));
      const previousKeys = await evaluate(`Object.keys(localStorage).filter(k=>k.startsWith('hypertask.apps.v1.'))`);
      await action(`[...document.querySelectorAll('.ha-toolbar button')].find(e=>/Save app|שמירת (?:ה)?יישום/.test(e.innerText)).click()`);
      const savedKey = base ? `k===${JSON.stringify(base.key)}` : `!${JSON.stringify(previousKeys)}.includes(k)`;
      const record = await until(`Object.keys(localStorage).filter(k=>k.startsWith('hypertask.apps.v1.') && ${savedKey}).map(k=>({key:k,...JSON.parse(localStorage.getItem(k))})).find(a=>a.history?.at(-1)?.request===${JSON.stringify(request.request)})`);
      run.finished=true;run.name=JSON.parse(record.source).name;run.key=record.key;run.sourceBytes=record.source.length;
      fs.writeFileSync(path.join(out, `${model}-${request.id}.json`), JSON.stringify(record,null,2));
      try {
        run.probe = await probeSavedApp({ host, name:run.name, listTargets, connect });
        run.labels = request.labels.map(label => ({label, visible:run.probe.text.toLocaleLowerCase().includes(label.toLocaleLowerCase())}));
      } catch (error) {
        run.probe = null;
        run.probeError = error.message;
        console.warn(`PROBE UNAVAILABLE ${model} ${request.id}: ${run.probeError}`);
      }
      for(const mode of ['light','dark']) { await action(`document.documentElement.classList.toggle('dark',${mode==='dark'});document.documentElement.dataset.theme=${JSON.stringify(mode)}`); await wait(1000); for(const width of [1920,1024]) { await observe(); await send('Emulation.setDeviceMetricsOverride',{width,height:1080,deviceScaleFactor:1,mobile:false}); const shot=await send('Page.captureScreenshot',{format:'png'}); const name=`${model}-${request.id}-${mode}-${width}.png`;fs.writeFileSync(path.join(out,name),Buffer.from(shot.data,'base64'));run.shots.push(name); } }
      run.tierAClean = null; run.persistence = 'unmeasured: interaction script required';
    } catch(error) { run.error=String(error.message||error); console.log(`FAIL ${model} ${request.id}: ${run.error.slice(0,160)}`); if(/owner|unexpectedly|CDP disconnected/i.test(run.error)) { run.infrastructure=true;report.interruption={at:Date.now(),model,id:request.id,error:run.error};save();throw error; } }
    run.durationMs=Date.now()-run.started;report.runs.push(run);save();console.log(`END ${model} ${request.id} finished=${run.finished} seconds=${Math.round(run.durationMs/1000)}`);
  }
} finally { host.close();save(); }
