import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { hyperAppBridgeRead, hyperAppStorageMutation, hyperParseAppCode, type HyperAppBridgeRequest } from '@shared/HyperAppCode';
import { HyperAppConsent } from './capabilities/HyperAppConsent';
import { HyperAppForwarder, type HyperAppForwarderState, type HyperAppIdentity } from './capabilities/HyperAppForwarder';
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
/**
 * Runs a code app in its sandboxed frame and serves its bridge. `app` identifies the app for capability calls
 * (docs/HYPER_CAPABILITIES.md); without it, and for versions 1 and 2, capability methods answer `unavailable`.
 */
export function HyperAppCodeRuntime({ source, session, locale, streaming, writable = !streaming, app, onFrame }: {
  source: string; session: HyperAppSession; locale: string; streaming?: boolean; writable?: boolean; app?: HyperAppIdentity;
  /** Called with the frame element and its channel each time a sandbox page is assigned (HyperTheatre stage). */
  onFrame?: (frame: HTMLIFrameElement, channel: string) => void;
}) {
  const { tr } = hyperAppCatalog(locale === 'he' ? 'he' : 'en-US');
  // The bridge listener lives as long as the channel; everything it reads that can change sits in refs,
  // so a theme or language switch never drops a reply the app is waiting for.
  const translate = useRef(tr); translate.current = tr;
  const language = useRef(locale); language.current = locale;
  const identityRef = useRef(app); identityRef.current = app;
  const frame = useRef<HTMLIFrameElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const picked = useRef<(() => void) | undefined>(undefined);
  const current = useRef(session); current.current = session;
  const permission = useRef(writable); permission.current = writable;
  const imageCache=useRef(new Map<string,Promise<string>>());
  const [error, fail] = useState('');
  const [theme, setTheme] = useState<'light' | 'dark'>(hyperAppHostTheme);
  const themeRef = useRef(theme); themeRef.current = theme;
  const [capability, setCapability] = useState<HyperAppForwarderState>({});
  const forwarder = useRef<HyperAppForwarder | undefined>(undefined);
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
  // Leaving writable (a revision starts streaming) keeps the frame and sends later writes to a fresh draft of the
  // saved data; returning to writable reloads it, so draft writes never stay on screen.
  const [phase, setPhase] = useState({ writable, generation: 0 });
  if (phase.writable !== writable) setPhase({ writable, generation: phase.generation + (writable ? 1 : 0) });
  const identity = useMemo(() => ({}), [source, locale, phase.generation]);
  const draft = useMemo(() => hyperAppPreviewStore(session.data), [identity, writable]);
  // Read through a ref: a new draft must not re-subscribe the bridge, or replies in flight on the kept frame are lost.
  const draftRef = useRef(draft); draftRef.current = draft;
  const kitRef = useRef(kit); kitRef.current = kit;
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
  useLayoutEffect(() => {
    if (!channel) return;
    let live = true, queued = Promise.resolve(), picking = false;
    const used = new Set<string>();
    let count = 0;
    const post = (message: unknown) => { if (live) frame.current?.contentWindow?.postMessage(message, '*'); };
    const answer = (id: string, reply: { ok: true; value: unknown } | { ok: false; error: string }) => post({ version: 1, channel, id, ...reply });
    // Version 3 apps reach capabilities; the host session lives as long as this channel.
    const gesture: { at?: number; port?: MessagePort } = {};
    const forward = kitRef.current === 3 && window.hypertask.hyperApps.capability ? new HyperAppForwarder({
      api: window.hypertask.hyperApps, channel, post, app: () => identityRef.current,
      locale: () => language.current === 'he' ? 'he' : 'en-US',
      gestureAge: () => gesture.at === undefined ? undefined : Math.max(0, Date.now() - gesture.at),
      onState: state => { if (live) setCapability(state); },
    }) : undefined;
    forwarder.current = forward;
    if (identityRef.current) forward?.start();
    const fileInfo = () => current.current.files.files.map(file => ({ id: file.id, name: file.name, type: file.blob.type, size: file.blob.size }));
    async function dispatch(request: HyperAppBridgeRequest) {
      const { project, files } = current.current, tr = translate.current, locale = language.current, theme = themeRef.current;
      if (!permission.current && ['files.pick', 'project.read'].includes(request.method)) throw new Error(tr('hyperApps.previewReadOnly'));
      switch (request.method) {
        case 'context': return { locale, dir: locale === 'he' ? 'rtl' : 'ltr', theme, writable:permission.current, project: project.project ?? null, projectLoading: project.loading, projectError: project.error ?? null };
        case 'storage.get': {
          const value = storage.current.hyperCodeStorage as Record<string, unknown> | undefined;
          return value && Object.hasOwn(value, request.args.key) ? value[request.args.key] : null;
        }
        case 'storage.set': case 'storage.delete': {
          const value = hyperAppStorageMutation(storage.current, request);
          const change = permission.current ? current.current.change : draftRef.current.change;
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
      const source = frame.current?.contentWindow ?? null;
      // The frame's first script hands over a port that reports the person's presses in the app; only the first counts.
      if (forward && source && event.source === source && event.origin === 'null' && event.data?.type === 'hyper-app-gesture-port' && event.data.channel === channel) {
        if (!gesture.port && event.ports[0]) { gesture.port = event.ports[0]; gesture.port.onmessage = () => { gesture.at = Date.now(); }; }
        return;
      }
      const read = hyperAppBridgeRead(event, source, channel);
      if (!read) return;
      const id = read.kind === 'refuse' ? read.id : read.request.id;
      if (used.has(id)) return;
      used.add(id); if (used.size > 500) used.delete(used.values().next().value!);
      if (++count > 200) return answer(id, { ok: false, error: 'busy' });
      if (read.kind === 'refuse') return answer(id, { ok: false, error: read.error });
      if (read.kind === 'generic') {
        if (!forward) return answer(id, { ok: false, error: 'unavailable' });
        void forward.call(read.request);
        return;
      }
      const request = read.request, accepted = permission.current;
      const run = async () => {
        let reply: { ok: true; value: unknown } | { ok: false; error: string };
        // A write accepted for the saved data must not land in a revision's draft (or the other way round) when it
        // waited in the queue across the switch: it fails visibly instead.
        if ((request.method === 'storage.set' || request.method === 'storage.delete') && permission.current !== accepted)
          return answer(request.id, { ok: false, error: translate.current('hyperApps.storageFailed') });
        try { reply = { ok: true, value: await dispatch(request) }; }
        catch (reason) { reply = { ok: false, error: reason instanceof Error ? reason.message : translate.current('hyperApps.readFailed') }; }
        answer(request.id, reply);
      };
      // Versions 1 and 2 keep their one-at-a-time order. Version 3 serialises only saved data, so a picker or a
      // slow read never holds it up.
      if (kitRef.current !== 3 || request.method.startsWith('storage.')) { queued = queued.then(() => (live ? run() : undefined)); return; }
      if (request.method === 'files.pick') {
        if (picking) return answer(request.id, { ok: false, error: 'busy' });
        picking = true; void run().finally(() => { picking = false; });
        return;
      }
      void run();
    };
    const timer = setInterval(() => { count = 0; }, 1000);
    addEventListener('message', receive);
    return () => {
      live = false; clearInterval(timer); removeEventListener('message', receive);
      forward?.close(); gesture.port?.close(); forwarder.current = undefined; setCapability({});
    };
  }, [channel]);
  return <div className="ha-code-app" inert={streaming}>
    <div className="ha-row">{kit===1&&/\bhyper\s*\.\s*files\b/.test(source) && <button onClick={() => picker.current?.click()} disabled={!writable || session.files.working}>{tr('hyperApps.addAppFiles')}</button>}
      {(error || session.files.error) && <span role="alert">{error || tr('hyperApps.' + session.files.error)}</span>}</div>
    {app && <HyperAppConsent appName={app.name} state={capability} answer={value => forwarder.current?.answer(value)} cancel={id => forwarder.current?.cancel(id)} />}
    <input ref={picker} type="file" multiple accept={hyperAppAccept} hidden onChange={async event => {
      const input = event.target; fail('');
      if (input.files && !await current.current.files.add(Array.from(input.files))) fail(tr('hyperApps.storageFailed'));
      input.value = '';
      await new Promise(resolve => requestAnimationFrame(resolve));
      picked.current?.(); picked.current = undefined;
    }} />
    <iframe ref={frame} onLoad={pushTheme} title={hyperParseAppCode(source).name} sandbox={HYPER_APP_SANDBOX} referrerPolicy="no-referrer" src={active?.url} allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; focus-without-user-activation *"
      style={{ width: '100%', height: '100%', minHeight: 0, border: 0 }} />
  </div>;
}
