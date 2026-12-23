import { useEffect, useMemo, useRef, useState } from 'react';
import { hyperAppBridgeMessage, hyperAppStorageMutation, hyperParseAppCode, type HyperAppBridgeRequest } from '@shared/HyperAppCode';
import { HYPER_APP_SANDBOX } from '@shared/HyperAppSandbox';
import type { HyperAppSession } from './HyperAppSession';
import { hyperAppAccept } from './useHyperAppFiles';
import { hyperAppCatalog } from './HyperAppLocale';
import { hyperAppPreviewStore } from './HyperAppPreviewStore';
import { hyperAppKitManifest } from '@shared/HyperAppKitManifest';

const hyperAppHostTheme = (): 'light' | 'dark' => document.documentElement.dataset.theme === 'dark' || document.documentElement.classList.contains('dark') ? 'dark' : 'light';

function dataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error); reader.readAsDataURL(blob);
  });
}
async function hyperAppImageDataUrl(blob:Blob,maxSize?:number){
  if(!maxSize||!blob.type.startsWith('image/')||typeof createImageBitmap==='undefined')return dataUrl(blob);
  const bitmap=await createImageBitmap(blob);
  try{const scale=Math.min(1,maxSize/Math.max(bitmap.width,bitmap.height));if(scale===1)return dataUrl(blob);const canvas=new OffscreenCanvas(Math.round(bitmap.width*scale),Math.round(bitmap.height*scale)),context=canvas.getContext('2d');if(!context)throw Error('Image canvas unavailable');context.drawImage(bitmap,0,0,canvas.width,canvas.height);return dataUrl(await canvas.convertToBlob({type:'image/webp',quality:.85}));}finally{bitmap.close();}
}
export function HyperAppCodeRuntime({ source, session, locale, streaming, writable = !streaming, onFrame }: {
  source: string; session: HyperAppSession; locale: string; streaming?: boolean; writable?: boolean;
  /** Called with the frame element and its channel each time a sandbox page is assigned (HyperTheatre stage). */
  onFrame?: (frame: HTMLIFrameElement, channel: string) => void;
}) {
  const { tr } = hyperAppCatalog(locale === 'he' ? 'he' : 'en-US');
  const frame = useRef<HTMLIFrameElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const picked = useRef<(() => void) | undefined>(undefined);
  const current = useRef(session); current.current = session;
  const permission = useRef(writable); permission.current = writable;
  const imageCache=useRef(new Map<string,Promise<string>>());
  const [error, fail] = useState('');
  const [theme, setTheme] = useState<'light' | 'dark'>(hyperAppHostTheme);
  useEffect(() => {
    const input = picker.current;
    const cancel = () => { picked.current?.(); picked.current = undefined; };
    input?.addEventListener('cancel', cancel);
    return () => { input?.removeEventListener('cancel', cancel); cancel(); };
  }, []);
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(hyperAppHostTheme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] }); return () => observer.disconnect();
  }, []);
  const color = useMemo(() => hyperParseAppCode(source).color, [source]);
  // Version 3 apps may ship their own app.json; it is not a kit manifest.
  const kit=useMemo(()=>{const app=hyperParseAppCode(source);return app.version===3?3:hyperAppKitManifest(app.files['app.json'])?2:1;},[source]);
  const identity = useMemo(() => ({}), [source, locale, writable]);
  const draft = useMemo(() => hyperAppPreviewStore(session.data), [identity]);
  const storage = useRef(session.data); storage.current = writable ? session.data : draft.data;
  const [sandbox, setSandbox] = useState<{ identity: object; url: string; channel: string }>();
  const active = sandbox?.identity === identity ? sandbox : undefined;
  const channel = active?.channel ?? '';
  const frameListener = useRef(onFrame); frameListener.current = onFrame;
  useEffect(() => { if (channel && frame.current) frameListener.current?.(frame.current, channel); }, [channel]);
  useEffect(() => {
    let live = true;
    const open = window.hypertask.hyperApps.openSandbox;
    if (!open) { fail(tr('hyperApps.readFailed')); return; }
    void open({ source, locale: locale === 'he' ? 'he' : 'en-US', theme }).then(result => {
      if (!live) return;
      if (result.ok) setSandbox({ ...result.value, identity }); else fail(tr('hyperApps.readFailed'));
    }).catch(() => { if (live) fail(tr('hyperApps.readFailed')); });
    return () => { live = false; };
  }, [source, locale, identity, tr]);
  const pushTheme = () => frame.current?.contentWindow?.postMessage({ type: 'hyper-event', channel, event: 'theme', mode: theme, color }, '*');
  useEffect(() => { pushTheme(); }, [channel, theme, color]);
  useEffect(() => {
    let live = true, queued = Promise.resolve();
    const used = new Set<string>();
    let count = 0;
    const fileInfo = () => current.current.files.files.map(file => ({ id: file.id, name: file.name, type: file.blob.type, size: file.blob.size }));
    async function dispatch(request: HyperAppBridgeRequest) {
      const { project, files } = current.current;
      if (!permission.current && ['files.pick', 'project.read'].includes(request.method)) throw new Error(tr('hyperApps.previewReadOnly'));
      switch (request.method) {
        case 'context': return { locale, dir: locale === 'he' ? 'rtl' : 'ltr', theme, writable:permission.current, project: project.project ?? null, projectLoading: project.loading, projectError: project.error ?? null };
        case 'storage.get': {
          const value = storage.current.hyperCodeStorage as Record<string, unknown> | undefined;
          return value && Object.hasOwn(value, request.args.key) ? value[request.args.key] : null;
        }
        case 'storage.set': case 'storage.delete': {
          const value = hyperAppStorageMutation(storage.current, request);
          const change = permission.current ? current.current.change : draft.change;
          if (change('hyperCodeStorage', value) === false) throw new Error(tr('hyperApps.storageFailed'));
          storage.current = { ...storage.current, hyperCodeStorage: value };
          return true;
        }
        case 'files.list': if (files.loading || files.failed) throw new Error(tr('hyperApps.loading')); return fileInfo();
        case 'files.read': {
          const file = files.files.find(item => item.id === request.args.id);
          if (!file) throw new Error(tr('hyperApps.readFailed'));
          const key=file.id+':'+(request.args.maxSize||'full'),cache=imageCache.current;
          if(!cache.has(key)){if(cache.size>=32)cache.delete(cache.keys().next().value!);const image=hyperAppImageDataUrl(file.blob,request.args.maxSize);cache.set(key,image);void image.catch(()=>{if(cache.get(key)===image)cache.delete(key);});}
          return { id: file.id, name: file.name, type: file.blob.type, size: file.blob.size, dataUrl: await cache.get(key)! };
        }
        case 'files.pick':
          await new Promise<void>(resolve => { picked.current = resolve; picker.current?.click(); });
          return fileInfo();
        case 'project.tasks':
          if (project.error) throw new Error(project.error);
          if (project.project && project.loading) throw new Error(tr('hyperApps.loading'));
          return project.project ? project.tasks : [];
        case 'project.files': {
          if (!project.project) return [];
          const result = await window.hypertask.hyperBots.listProjectFiles({ projectId: project.project.id });
          if (current.current.project.project?.id !== project.project.id) throw new Error(tr('hyperApps.projectUnavailable'));
          if (!result.ok) throw new Error(tr('hyperApps.readFailed'));
          return result.value;
        }
        case 'project.read': {
          if (!project.project) throw new Error(tr('hyperApps.projectUnavailable'));
          const result = await window.hypertask.hyperBots.openProjectFile({ projectId: project.project.id, name: request.args.name });
          if (current.current.project.project?.id !== project.project.id) throw new Error(tr('hyperApps.projectUnavailable'));
          if (!result.ok) throw new Error(tr('hyperApps.readFailed'));
          return result.value;
        }
      }
    }
    const receive = (event: MessageEvent) => {
      const request = hyperAppBridgeMessage(event, frame.current?.contentWindow ?? null, channel);
      if (!request || used.has(request.id) || ++count > 200) return;
      used.add(request.id); if (used.size > 500) used.delete(used.values().next().value!);
      queued = queued.then(async () => {
        if (!live) return;
        let reply;
        try { reply = { ok: true, value: await dispatch(request) }; }
        catch (reason) { reply = { ok: false, error: reason instanceof Error ? reason.message : tr('hyperApps.readFailed') }; }
        if (live) frame.current?.contentWindow?.postMessage({ version: 1, channel, id: request.id, ...reply }, '*');
      });
    };
    const timer = setInterval(() => { count = 0; }, 1000);
    addEventListener('message', receive);
    return () => { live = false; clearInterval(timer); removeEventListener('message', receive); };
  }, [channel, locale, theme, tr, draft]);
  return <div className="ha-code-app" inert={streaming}>
    <div className="ha-row">{kit===1&&/\bhyper\s*\.\s*files\b/.test(source) && <button onClick={() => picker.current?.click()} disabled={!writable || session.files.working}>{tr('hyperApps.addAppFiles')}</button>}
      {(error || session.files.error) && <span role="alert">{error || tr('hyperApps.' + session.files.error)}</span>}</div>
    <input ref={picker} type="file" multiple accept={hyperAppAccept} hidden onChange={async event => {
      const input = event.target; fail('');
      if (input.files && !await current.current.files.add(Array.from(input.files))) fail(tr('hyperApps.storageFailed'));
      input.value = '';
      await new Promise(resolve => requestAnimationFrame(resolve));
      picked.current?.(); picked.current = undefined;
    }} />
    <iframe ref={frame} onLoad={pushTheme} title={hyperParseAppCode(source).name} sandbox={HYPER_APP_SANDBOX} referrerPolicy="no-referrer" src={active?.url} allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'"
      style={{ width: '100%', height: '100%', minHeight: 0, border: 0 }} />
  </div>;
}
