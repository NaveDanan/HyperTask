import { BrowserWindow, session } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { HyperAppCode } from '@shared/HyperAppCode';
import { HYPER_APP_SANDBOX, hyperAppSandboxDocument } from '@shared/HyperAppSandbox';
import type { HyperBotUpload } from '@shared/HyperBotFiles';
import type { HyperAppAsset } from '@shared/HyperAppUploads';
import { HyperAgentInfrastructureError } from './HyperAgentHarness';
import { hyperAppLint } from './HyperAppLint';
import { hyperAppMockScript } from '@shared/HyperAppCapabilities/HyperAppCapabilityIndex';
import { HyperAppInteractionCheck, HyperAppCheckTimeout, hyperAppCheckCall, hyperAppStorageLost, type HyperAppInteraction, type HyperAppTrustedIssue } from './HyperAppInteractionCheck';

const selector = z.string().min(1).max(240), spec = z.string().max(120).optional();
export const HyperAppCheckInput = z.strictObject({
  mode: z.enum(['load', 'interact']).default('interact'),
  fixtures: z.record(z.string(), z.json()).default({}).refine(value => Buffer.byteLength(JSON.stringify(value)) <= 256 * 1024, 'Check fixtures exceed 256 KB.'),
  steps: z.array(z.union([
    z.strictObject({ spec, click: selector }), z.strictObject({ spec, fill: selector, value: z.string().max(2000) }),
    z.strictObject({ spec, press: z.enum(['Enter', 'Escape', 'Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' ']) }),
    z.strictObject({ spec, expectText: z.string().min(1).max(500) }),
    z.strictObject({ spec, expectCount: z.strictObject({ selector, count: z.number().int().min(0).max(5000) }) }),
    z.strictObject({ spec, expectBridge: z.string().min(1).max(60) }),
  ])).max(12).default([]),
});
export type HyperAppCheckInput = z.input<typeof HyperAppCheckInput>;
export interface HyperAppFinding { tier: 'A' | 'B'; code: string; variant: string; where: string; detail: string; fix: string }
export interface HyperAppCheckResult { mode?: 'load' | 'interact'; warnings?: string[]; interactions?: HyperAppInteraction[]; blocking?: { error: string; phase: HyperAppTrustedIssue['phase']; control?: string }[]; errors: string[]; summary: unknown; findings?: HyperAppFinding[]; variants?: { id: string; errors: number; warnings: number }[]; ms?: Record<string, number>; bridge?: { method: string; args: unknown }[]; smoke?: { step: number; ok: boolean; detail?: string; spec?: string }[] }
export type HyperAppChecker = (app: HyperAppCode, signal: AbortSignal, input?: HyperAppCheckInput) => Promise<HyperAppCheckResult>;
export interface HyperAppCheckOptions { viewport?: { width: number; height: number }; assets?: HyperAppAsset[] }
export function hyperAppCheckVariants(viewport?: HyperAppCheckOptions['viewport']) {
  const width = Math.min(1440, Math.max(360, Math.round(viewport?.width || 720)));
  const height = Math.min(1200, Math.max(600, Math.round(viewport?.height || 800)));
  return [{ id: 'pane-light', width, height, theme: 'light' as const, empty: false },
    { id: 'pane-dark', width, height, theme: 'dark' as const, empty: false },
    { id: 'narrow-light', width: 390, height: 844, theme: 'light' as const, empty: false },
    { id: 'pane-empty', width, height, theme: 'light' as const, empty: true }];
}
/** The type a browser gives a picked file, by extension, so rehearsals see uploads as the running app does. */
const UPLOAD_TYPES: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml',
  csv: 'text/csv', tsv: 'text/tab-separated-values', txt: 'text/plain', md: 'text/markdown', json: 'application/json', xml: 'application/xml',
  pdf: 'application/pdf', xls: 'application/vnd.ms-excel', doc: 'application/msword',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ics: 'text/calendar', vcf: 'text/vcard', zip: 'application/zip', mp3: 'audio/mpeg', wav: 'audio/wav', mp4: 'video/mp4', webm: 'video/webm',
};
export function hyperAppUploadAssets(uploads: HyperBotUpload[] = [], metadata: HyperAppAsset[] = []) {
  return uploads.map((file, index) => {
    const ext = file.name.split('.').pop()?.toLowerCase();
    const type = ext && Object.hasOwn(UPLOAD_TYPES, ext) ? UPLOAD_TYPES[ext]! : 'application/octet-stream';
    return { id: metadata.find(asset => asset.name === file.name)?.id ?? `attachment-${index}`, name: file.name, type, size: file.data.byteLength,
      dataUrl: `data:${type};base64,${Buffer.from(file.data).toString('base64')}` };
  });
}
const fixes: Record<string, string> = {
  'runtime-error': 'Fix the error at the reported file and line. Do not silence it.',
  'unhandled-rejection': 'Await the failed operation and fix its cause.', 'console-error': 'Fix the reported error; do not hide it.',
  'csp-violation': 'Use local code files and hyper.files for attached content.', 'resource-failed': 'Use a local file or hyper.files.read for this resource.',
  'native-dialog': 'Use await hyper.ui.confirm(...) or hyper.ui.prompt(...) instead of native dialogs.',
  'native-form': 'Handle form submission in the frame, or use a method=dialog form.',
  'empty-render': 'Render the app shell and its first view.', 'overflow-x': 'Let the wide element wrap or use a responsive grid/table.',
  'rtl-missing': 'Keep the host-provided lang=he and dir=rtl.', 'check-timeout': 'Fix loops or unawaited work so this variant settles.',
  'smoke-failed': 'Fix the indicated interaction and check again.', 'attachment-not-shown': 'Render every content photo using hyper.files.',
};
const literal = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c');

/** Disposable Chromium window, four fresh in-memory bridge instances, no disk or
 * host effects. The runtime document builder is shared with the real app. */
export function hyperAppChecker(locale: string, uploads?: HyperBotUpload[], options: HyperAppCheckOptions = {}): HyperAppChecker {
  const cache = new Map<string, HyperAppCheckResult>();
  return async (app, ownerSignal, raw = {}) => {
    ownerSignal.throwIfAborted(); const input = HyperAppCheckInput.parse(raw);
    const key = createHash('sha256').update(JSON.stringify({ app, input, locale, viewport: options.viewport })).digest('hex');
    const cached = cache.get(key); if (cached) return structuredClone(cached);
    const lint=hyperAppLint(app);
    if(lint.some(f=>f.tier==='A'))return {errors:lint.filter(f=>f.tier==='A').map(f=>`${f.code} ${f.where}: ${f.detail} Fix: ${f.fix}`),summary:{},findings:lint.map(f=>({...f,variant:'source'}))};
    const started = Date.now(), findings: HyperAppFinding[] = [], variants: NonNullable<HyperAppCheckResult['variants']> = [], ms: Record<string, number> = {};
    const bridge: NonNullable<HyperAppCheckResult['bridge']> = [], smoke: NonNullable<HyperAppCheckResult['smoke']> = [], summaries: Record<string, unknown> = {};
    let variantId = 'pane-light', crashed = false, documentLoaded = false;
    let mode: 'load' | 'interact' = input.mode;
    const interactions: HyperAppInteraction[] = [], blocking: NonNullable<HyperAppCheckResult['blocking']> = [], warnings: string[] = [];
    const add = (code: string, detail: string, where = '', tier: 'A' | 'B' = 'A') => {
      if (!findings.some(f=>f.code===code&&f.variant===variantId&&f.where===where&&f.detail===detail)) findings.push({ tier, code, variant: variantId, where, detail, fix: fixes[code] || 'Fix this finding and check again.' });
    };
    const signal = AbortSignal.any([ownerSignal, AbortSignal.timeout(45000)]), partition = 'hyper-app-check-' + randomUUID();
    const isolated = session.fromPartition(partition);
    isolated.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !/^(?:data:|blob:|about:|hyper-app:)/.test(details.url) }));
    isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false)); isolated.setPermissionCheckHandler(() => false);
    let host = '';
    // Connection-Allowlist stops WebRTC in the app frame, which inherits it through srcdoc.
    // A page that embeds a frame by URL must not send it: Chromium then blocks the frame load.
    isolated.protocol.handle('hyper-app', () => new Response(host, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'connection-allowlist': '()' } }));
    const window = new BrowserWindow({ show: false, width: 720, height: 800, useContentSize: true, webPreferences: { session: isolated, sandbox: true, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false } });
    const stop = () => { if (!window.isDestroyed()) window.destroy(); };
    const execute = (code: string) => hyperAppCheckCall(window.webContents.executeJavaScript(code), 'sandbox inspection', signal, stop);
    let trusted: HyperAppInteractionCheck | null = null;
    signal.addEventListener('abort', stop, { once: true });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-frame-navigate', event => event.preventDefault());
    window.webContents.on('render-process-gone', () => { crashed = true; });
    window.webContents.on('console-message', (_event, ...args: unknown[]) => {
      const text = typeof args[1] === 'string' ? args[1] : String((args[0] as { message?: string })?.message ?? '');
      if (/Ignored call to.*(?:confirm|alert|prompt)/i.test(text)) add('native-dialog', text);
      if (/Blocked form submission/i.test(text)) add('native-form', text);
    });
    try {
      // Start the isolated renderer before attaching the debugger. On a cold
      // start Chromium queues Runtime.enable until the first page is ready.
      await hyperAppCheckCall(window.loadURL('about:blank'), 'starting renderer', signal, stop, 10000);
      trusted = await HyperAppInteractionCheck.open(window.webContents.debugger, signal, stop);
      if (!trusted) { mode = 'load'; warnings.push('Interaction check unavailable.'); }
      for (const variant of hyperAppCheckVariants(options.viewport)) {
        variantId = variant.id; const before = Date.now(); signal.throwIfAborted(); documentLoaded = false; trusted?.begin();
        const channel = randomUUID(); window.setContentSize(variant.width, variant.height);
        const source = hyperAppSandboxDocument(app, { channel, hostOrigin: 'hyper-app://check', locale, theme: variant.theme, probe: true });
        const assets = variant.empty ? [] : hyperAppUploadAssets(uploads, options.assets);
        host = `<html><head><style>html,body,iframe{margin:0;width:100%;height:100%;border:0;display:block;overflow:hidden}</style></head><body><iframe sandbox="${HYPER_APP_SANDBOX}"></iframe><script>
${hyperAppMockScript()}
const frame=document.querySelector('iframe'),channel=${literal(channel)},assets=${literal(assets)};
let storage=${literal(variant.empty ? {} : input.fixtures)};window.hyperReports={};window.hyperBridge=[];window.hyperLoaded=false;
frame.addEventListener('load',()=>window.hyperLoaded=true);
addEventListener('message',e=>{const m=e.data;if(e.source!==frame.contentWindow||e.origin!=='null'||!m||m.channel!==channel)return;
if(m.type==='hyper-app-inspection'){window.hyperReports[m.id]=m;return;}if(m.version!==1)return;
window.hyperBridge.push({method:m.method,args:m.args});let result=null;
if(m.method==='context')result={locale:${literal(locale)},dir:${literal(locale.startsWith('he')?'rtl':'ltr')},theme:${literal(variant.theme)},writable:false,project:null};
if(m.method==='storage.get')result=Object.hasOwn(storage,m.args.key)?storage[m.args.key]:null;
if(m.method==='storage.set')storage[m.args.key]=m.args.value;if(m.method==='storage.delete')delete storage[m.args.key];
if(m.method==='files.list'||m.method==='files.pick')result=assets.map(({dataUrl,...info})=>info);
if(m.method==='files.read')result=assets.find(f=>f.id===m.args.id)||null;
if(m.method==='project.tasks'||m.method==='project.files')result=[];
if(m.method==='clipboard.write'||m.method==='project.open'||m.method==='project.openTask')result=true;
const mocked=hyperMock(m.method,m.args);if(mocked!==undefined)result=mocked;
frame.contentWindow.postMessage({version:1,channel,id:m.id,ok:true,value:result},'*');});
window.hyperReload=()=>{window.hyperLoaded=false;window.hyperReports={};frame.srcdoc=${literal(source)}};
window.hyperInspect=(id,step)=>frame.contentWindow.postMessage({type:'hyper-app-inspect',channel,id,step},'*');frame.srcdoc=${literal(source)};
</script></body></html>`;
        await hyperAppCheckCall(window.loadURL('hyper-app://check/' + channel), 'opening sandbox', signal, stop, 6000); documentLoaded = true;
        const loadedBy = Date.now() + 3000;
        while (!await execute('window.hyperLoaded') && Date.now() < loadedBy) await delay(40, undefined, { signal });
        await delay(1500, undefined, { signal });
        const inspect = async (step?: unknown) => {
          const id = randomUUID(); await execute(`window.hyperInspect(${literal(id)},${literal(step ?? null)})`);
          const deadline = Date.now() + 4000;
          while (Date.now() < deadline) {
            signal.throwIfAborted(); const report = await execute(`window.hyperReports[${literal(id)}]`);
            if (report) {
              for (const f of report.findings || []) add(f.code, f.detail, f.where, f.code === 'console-error' ? 'B' : 'A');
              if (!report.settled) add('check-timeout', 'The frame did not settle after loading or the interaction.');
              if (report.summary?.overflow) add('overflow-x', `${report.summary.overflowElements?.map((e: {where:string;width:number})=>e.where+' '+e.width+'px').join(', ')} at ${variant.width}px`);
              if (locale.startsWith('he') && (report.summary?.dir !== 'rtl' || !report.summary?.lang?.startsWith('he'))) add('rtl-missing', 'The Hebrew app changed its document language or direction.');
              return report;
            }
            await delay(40, undefined, { signal });
          }
          add('check-timeout', 'The frame did not answer the inspection request.'); return null;
        };
        let report = await inspect();
        if (trusted) { await trusted.bind(); const summary = await trusted.summary(); report = { ...report, summary: { ...report?.summary, ...summary } }; }
        summaries[variant.id] = report?.summary;
        if (!report?.summary?.text?.trim()) add('empty-render', 'No visible text in the composed tree.');
        if (!variant.empty && assets.some(a=>a.type.startsWith('image/')) && !(report?.summary?.images || []).some((image: {loaded:boolean})=>image.loaded)) add('attachment-not-shown', 'No attached image is loaded.', '', 'B');
        if (variant.id === 'pane-light') {
          for (const [index, step] of input.steps.entries()) {
            const r = 'expectBridge' in step ? undefined : await inspect(step);
            const calls = await execute('window.hyperBridge') as NonNullable<HyperAppCheckResult['bridge']>;
            const ok = 'expectBridge' in step ? calls.some(call=>call.method===step.expectBridge) : r?.step?.ok === true;
            smoke.push({ step:index+1, ok, spec:step.spec, detail:r?.step?.detail });
            if (!ok) add('smoke-failed', r?.step?.detail || ('expectBridge' in step ? 'No call to '+step.expectBridge : 'Step failed'), 'step '+(index+1));
          }

          if (trusted && mode === 'interact' && !findings.some(f => f.tier === 'A')) {
            interactions.push(...await trusted.interact());
            const issues = trusted.issues();
            for (const issue of issues.errors) {
              const error = 'runtime [' + variantId + '] ' + (issue.control || '') + ': ' + issue.detail;
              blocking.push({ error, phase: issue.phase, control: issue.control });
            }
            warnings.push(...issues.warnings);
            summaries[variant.id] = await trusted.summary();
            const saved = await execute('structuredClone(storage)');
            trusted.begin('reload'); await execute('window.hyperReload()');
            const reloadBy = Date.now() + 3500;
            while (!await execute('window.hyperLoaded') && Date.now() < reloadBy) await delay(40, undefined, { signal });
            await delay(150, undefined, { signal }); await trusted.bind();
            if (!(await trusted.summary()).text.trim()) add('empty-render', 'No visible content after reloading saved data.');
            if (hyperAppStorageLost(saved, await execute('structuredClone(storage)'))) add('saved-data-lost', 'Saved data was lost or changed when the app reloaded.');
            await inspect();
          }
          await delay(150, undefined, { signal }); await inspect();
          window.setContentSize(1440, 900); await inspect();
        }
        if (trusted) { const issues = trusted.issues(); for (const issue of issues.errors) { const error = 'runtime [' + variantId + '] ' + (issue.control || '') + ': ' + issue.detail; if (!blocking.some(item => item.error === error && item.phase === issue.phase)) blocking.push({ error, phase: issue.phase, control: issue.control }); } warnings.push(...issues.warnings); }
        bridge.push(...await execute('window.hyperBridge'));
        ms[variant.id] = Date.now() - before;
        variants.push({ id: variant.id, errors:findings.filter(f=>f.variant===variant.id&&f.tier==='A').length, warnings:findings.filter(f=>f.variant===variant.id&&f.tier==='B').length });
      }
    } catch(error) {
      ownerSignal.throwIfAborted();
      if (!documentLoaded && !signal.aborted) throw new HyperAgentInfrastructureError('Sandbox check failed: ' + String(error instanceof Error ? error.message : error).slice(0, 300));
      add('check-timeout', error instanceof HyperAppCheckTimeout ? error.message : crashed ? 'The app renderer stopped during the check.' : signal.aborted ? `Check exceeded its 45 second budget in ${variantId}.` : String(error instanceof Error ? error.message : error).slice(0, 1000));
    } finally { trusted?.close(); signal.removeEventListener('abort', stop); stop(); await isolated.clearStorageData().catch(()=>{}); }
    ms.total = Date.now() - started;
    const findingErrors = findings.filter(f=>f.tier==='A').map(f=>`${f.code} [${f.variant}] ${f.where}: ${f.detail} Fix: ${f.fix}`);
    const result: HyperAppCheckResult = { mode, errors: [...new Set([...findingErrors, ...blocking.map(item => item.error)])],
      warnings: [...new Set([...warnings, ...findings.filter(f => f.tier === 'B').map(f => f.detail)])].slice(0, 20).map(warning => warning.slice(0, 1000)),
      interactions, blocking, summary:summaries, variants, findings, ms, bridge, smoke };
    if (!findings.some(f=>f.code==='check-timeout')) { if(cache.size>=8)cache.delete(cache.keys().next().value!);cache.set(key, structuredClone(result)); }
    return result;
  };
}
