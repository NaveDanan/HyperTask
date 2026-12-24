/// <reference lib="dom" />
/** Offline primitives injected before user code. Uses only DOM APIs. */
export const HYPER_APP_KIT_CSS = `
:root{color-scheme:light dark;--background:#f7f8fa;--foreground:#202735;--card:#fff;--muted:#657082;--border:#dce1e8;--primary:#2264d1;--primary-foreground:#fff;--radius:14px;--danger:#c53e4d;--shadow:0 12px 40px #1b33500a;font-family:system-ui,sans-serif;font-size:15px;line-height:1.5}
:root[data-theme=dark]{--background:#141820;--foreground:#edf0f7;--card:#1d2330;--muted:#a4afc0;--border:#343e50;--primary:#8cb4ff;--primary-foreground:#14233c;--danger:#ff8a9a;--shadow:0 12px 40px #0002}
*{box-sizing:border-box}body{margin:0;background:var(--background);color:var(--foreground)}main,.hyper-container{max-width:1160px;margin:auto;padding:clamp(18px,4vw,48px)}h1,h2,h3{line-height:1.18;text-wrap:balance}h1{font-size:clamp(28px,4vw,44px);letter-spacing:-.035em}h2{font-size:23px}p{max-width:75ch}button,input,select,textarea{font:inherit;color:inherit}button,.hyper-button{cursor:pointer;border:1px solid var(--border);border-radius:9px;padding:10px 16px;background:var(--card);transition:background .15s}button:hover{filter:brightness(.94)}button:disabled{opacity:.5;cursor:default}.hyper-primary{background:var(--primary);color:var(--primary-foreground);border-color:transparent}input,select,textarea{background:var(--card);border:1px solid var(--border);padding:10px 12px;border-radius:8px;max-width:100%}textarea{resize:vertical}label{display:grid;gap:6px;font-weight:550}:focus-visible{outline:3px solid var(--primary);outline-offset:3px}.hyper-card{background:var(--card);border:1px solid var(--border);border-radius:var(--radius);padding:24px;box-shadow:var(--shadow)}.hyper-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,250px),1fr));gap:20px}.hyper-row{display:flex;align-items:center;gap:12px;flex-wrap:wrap}.hyper-muted{color:var(--muted)}.hyper-empty{padding:48px 24px;text-align:center;border:1px dashed var(--border);border-radius:var(--radius)}.hyper-toast{position:fixed;inset-block-end:24px;inset-inline-end:24px;max-width:90vw;padding:12px 20px;border-radius:12px;background:var(--foreground);color:var(--background);z-index:10000}dialog{color:var(--foreground);background:var(--card);border:1px solid var(--border);border-radius:16px;padding:24px;max-width:min(95vw,1000px);max-height:90vh}dialog::backdrop{background:#000a;backdrop-filter:blur(4px)}img{max-width:100%}table{border-collapse:collapse;width:100%}th,td{text-align:start;padding:12px;border-block-end:1px solid var(--border)}[hidden]{display:none!important}@media(prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}`;

export const HYPER_APP_KIT_V1_FIX_CSS = `
:root[data-theme=light]{color-scheme:light}
:root[data-theme=dark]{color-scheme:dark}
:root[data-color=mint]{--primary:#057a68}:root[data-color=berry]{--primary:#b62757}:root[data-color=iris]{--primary:#5c42bf}:root[data-color=amber]{--primary:#ba500d}:root[data-color=slate]{--primary:#304259}
:root[data-theme=dark][data-color=mint]{--primary:#38d8ad}:root[data-theme=dark][data-color=berry]{--primary:#ff8290}:root[data-theme=dark][data-color=iris]{--primary:#ad97ff}:root[data-theme=dark][data-color=amber]{--primary:#ffbf42}:root[data-theme=dark][data-color=slate]{--primary:#84a3c1}
label:has(>input:is([type=checkbox],[type=radio])){display:flex;align-items:center;gap:8px}
input:is([type=checkbox],[type=radio]){inline-size:auto;flex:none}
.hyper-dialog{inline-size:min(440px,calc(100vw - 32px))}.hyper-dialog h2{margin-block:0 16px}.hyper-dialog .hyper-row{justify-content:flex-end;margin-block-start:24px}.hyper-dialog [data-tone=danger]{background:var(--danger);color:var(--primary-foreground)}
`;

/**
 * `forms` false: the page brings its own form handling (version 3 apps), so a cancelled click or a disabled button is respected.
 * `served` (version 3 apps): the capability methods this HyperTask serves. Adds `hyper.invoke` and one function per
 * served method (`files.save` becomes `hyper.files.save(args, options)`), so a method the host does not serve is absent and
 * the SDK's `can` reports it as unavailable. Before any app code runs it also hands the host a MessagePort that reports only trusted pointer presses and Enter/Space, so the host
 * knows when the person last acted in the app. App code cannot reach the port. Versions 1 and 2 keep their bridge.
 */
export function hyperAppClient(channel: string, hostOrigin: string, extend?: (api:any)=>any, forms = true, served?: readonly string[]) {
  const capabilities = Array.isArray(served);
  const diagnostics: string[] = [];
  const report = (kind: string, message: unknown) => { diagnostics.push(kind + ': ' + String(message).slice(0, 1000)); };
  addEventListener('error', event => report('runtime', event.message));
  addEventListener('unhandledrejection', event => report('rejection', event.reason?.message ?? event.reason));
  const originalError = console.error.bind(console);
  console.error = (...args: unknown[]) => { report('console', args.map(String).join(' ')); originalError(...args); };
  setTimeout(() => parent.postMessage({ type: 'hyper-app-diagnostic', channel, errors: diagnostics,
    summary: { text: document.body?.innerText?.slice(0, 4000), title: document.title,
      controls: [...document.querySelectorAll('button,input,select,textarea,[role]')].slice(0, 60).map(el => ({ tag: el.tagName, role: el.getAttribute('role'), name: el.getAttribute('aria-label') || el.textContent?.slice(0, 100) || el.getAttribute('placeholder') })),
      images: [...document.images].map(img => ({ alt: img.alt, loaded: img.complete && img.naturalWidth > 0 })), dir: document.documentElement.dir } }, '*'), 1200);
  if (capabilities) {
    const port = new MessageChannel();
    parent.postMessage({ type: 'hyper-app-gesture-port', channel }, '*', [port.port2]);
    // Taken now, before app code runs: a later patch of MessagePort.prototype or KeyboardEvent cannot reach the port
    // (as `this` of a patched postMessage) or make other keys count.
    const send = port.port1.postMessage.bind(port.port1) as (message: unknown) => void;
    const keyGetter = Object.getOwnPropertyDescriptor(KeyboardEvent.prototype, 'key')?.get;
    const key = (keyGetter ? Function.prototype.call.bind(keyGetter) : (event: Event) => (event as KeyboardEvent).key) as (event: Event) => string;
    let last = 0;
    const press = (event: Event, kind: 'pointerdown' | 'keydown' | 'drop') => {
      if (!event.isTrusted || (kind === 'keydown' && key(event) !== 'Enter' && key(event) !== ' ') || Date.now() - last < 50) return;
      last = Date.now(); send(kind);
    };
    // A file dropped on the app is the person's act too.
    for (const kind of ['pointerdown', 'keydown', 'drop'] as const) addEventListener(kind, event => press(event, kind), true);
  }
  const pending = new Map<string, { resolve: (value: any) => void; reject: (error: Error) => void; onEvent?: (data: unknown) => void }>();
  Object.defineProperty(window, '__hyperPendingCalls', { get: () => pending.size });
  const listeners = new Map<string, Set<(value: unknown) => void>>();
  const failure = (code: string) => Object.assign(new Error(code), { code });
  /** A capability method. No client timer: the host answers every call, including a cancel. */
  const invoke = (method: string, args: unknown = {}, options: { signal?: AbortSignal; onEvent?: (data: unknown) => void } = {}) => new Promise<any>((resolve, reject) => {
    const signal = options.signal;
    if (signal?.aborted) return reject(Object.assign(failure('cancelled'), { name: 'AbortError' }));
    if (pending.size >= 100) return reject(failure('busy'));
    const id = crypto.randomUUID();
    const abort = () => {
      if (!pending.delete(id)) return;
      parent.postMessage({ version: 1, channel, id: crypto.randomUUID(), method: 'host.cancel', args: { id } }, '*');
      reject(Object.assign(failure('cancelled'), { name: 'AbortError' }));
    };
    signal?.addEventListener('abort', abort, { once: true });
    const done = () => signal?.removeEventListener('abort', abort);
    pending.set(id, { resolve: value => { done(); resolve(value); }, reject: error => { done(); reject(error); }, onEvent: options.onEvent });
    try { parent.postMessage({ version: 1, channel, id, method, args }, '*'); }
    catch { pending.delete(id); done(); reject(failure('badRequest')); }
  });
  const call = (method: string, args: unknown = {}) => new Promise<any>((resolve, reject) => {
    if (pending.size >= 100) return reject(new Error('Too many pending requests.'));
    const id = crypto.randomUUID();
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('Host request timed out.')); }, 30000);
    pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
    parent.postMessage({ version: 1, channel, id, method, args }, '*');
  });
  addEventListener('message', event => {
    if (event.source !== parent || event.origin !== hostOrigin) return;
    const m = event.data;
    if (m?.type === 'hyper-event' && m.channel === channel && m.event === 'theme') {
      if (m.mode === 'light' || m.mode === 'dark') document.documentElement.dataset.theme = m.mode;
      if (['ocean', 'mint', 'berry', 'iris', 'amber', 'slate'].includes(m.color)) document.documentElement.dataset.color = m.color;
      for (const listener of listeners.get('theme') ?? []) listener({ mode: m.mode, color: m.color });
      return;
    }
    if (m?.type === 'hyper-event' && m.channel === channel && typeof m.event === 'string') {
      if (m.event === 'progress' && typeof m.id === 'string') { try { pending.get(m.id)?.onEvent?.(m.data); } catch (error) { report('runtime', (error as Error)?.message ?? error); } return; }
      for (const listener of listeners.get(m.event) ?? []) { try { listener(m.data); } catch (error) { report('runtime', (error as Error)?.message ?? error); } }
      return;
    }
    if (!m || m.version !== 1 || m.channel !== channel || typeof m.id !== 'string' || typeof m.ok !== 'boolean') return;
    const request = pending.get(m.id);
    if (!request) return;
    pending.delete(m.id);
    if (m.ok) request.resolve(m.value); else request.reject(failure(typeof m.error === 'string' ? m.error : 'failed'));
  });
  const toast = (text: string) => {
    const el = document.createElement('div'); el.className = 'hyper-toast'; el.setAttribute('role', 'status'); el.textContent = String(text).slice(0, 500);
    document.body.append(el); setTimeout(() => el.remove(), 3500);
  };
  const ask = (options: { heading: string; body?: string; label?: string; value?: string; confirmLabel?: string; cancelLabel?: string; tone?: string }, prompt: boolean): Promise<boolean | string | null> => new Promise(resolve => {
    const he = document.documentElement.lang.startsWith('he');
    const opener = document.activeElement as HTMLElement | null;
    const dialog = document.createElement('dialog'), form = document.createElement('form');
    dialog.className = 'hyper-dialog'; form.method = 'dialog'; form.noValidate = true;
    const heading = document.createElement('h2'); heading.id = 'hyper-dialog-' + crypto.randomUUID(); heading.textContent = options.heading;
    dialog.setAttribute('aria-labelledby', heading.id); form.append(heading);
    if (options.body) { const body = document.createElement('p'); body.textContent = options.body; form.append(body); }
    const input = document.createElement('input');
    if (prompt) { const label = document.createElement('label'); label.textContent = options.label || options.heading; input.value = options.value ?? ''; label.append(input); form.append(label); }
    const actions = document.createElement('div'); actions.className = 'hyper-row';
    const cancel = document.createElement('button'); cancel.type = 'submit'; cancel.value = 'cancel'; cancel.textContent = options.cancelLabel || (he ? 'ביטול' : 'Cancel');
    const confirm = document.createElement('button'); confirm.type = 'submit'; confirm.value = 'confirm'; confirm.className = 'hyper-primary'; confirm.dataset.tone = options.tone || 'accent'; confirm.textContent = options.confirmLabel || (he ? 'אישור' : 'Confirm');
    actions.append(cancel, confirm); form.append(actions); dialog.append(form);
    let done = false;
    const finish = (accepted: boolean) => {
      if (done) return; done = true;
      if (dialog.open) dialog.close(accepted ? 'confirm' : 'cancel');
      dialog.remove(); opener?.focus(); resolve(accepted ? prompt ? input.value : true : prompt ? null : false);
    };
    form.addEventListener('submit', event => { event.preventDefault(); finish((event as SubmitEvent).submitter === confirm); });
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(false); });
    dialog.addEventListener('close', () => finish(dialog.returnValue === 'confirm'));
    document.body.append(dialog); dialog.showModal(); (prompt ? input : cancel).focus();
  });
  const api = {
    version: 1, context: () => call('context'), ...(capabilities ? { invoke } : {}),
    on: (event: string, listener: (value: unknown) => void) => {
      const callbacks = listeners.get(event) ?? new Set(); callbacks.add(listener); listeners.set(event, callbacks);
      return () => callbacks.delete(listener);
    },
    storage: { get: (key: string) => call('storage.get', { key }), set: (key: string, value: unknown) => call('storage.set', { key, value }), delete: (key: string) => call('storage.delete', { key }) },
    collections: {
      list: async (key: string) => (await call('storage.get', { key })) ?? [],
      save: (key: string, rows: unknown[]) => { if (!Array.isArray(rows) || rows.length > 5000) throw new Error('Invalid collection.'); return call('storage.set', { key, value: rows }); },
    },
    files: { list: () => call('files.list'), read: (id: string, options?:{maxSize?:number}) => call('files.read', { id, ...options }), pick: () => call('files.pick') },
    project: { tasks: () => call('project.tasks'), files: () => call('project.files'), read: (name: string) => call('project.read', { name }) },
    ui: { toast, confirm: (options: Parameters<typeof ask>[0]) => ask(options, false) as Promise<boolean>,
      prompt: (options: Parameters<typeof ask>[0]) => ask(options, true) as Promise<string | null>,
      dialog: (el: HTMLDialogElement) => el.showModal(),
      bars: (el: HTMLElement, rows: { label: string; value: number }[]) => {
        const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('viewBox', `0 0 600 ${Math.max(80, rows.length * 44)}`); svg.setAttribute('role', 'img');
        const max = Math.max(1, ...rows.map(row => row.value));
        rows.forEach((row, i) => {
          const text = document.createElementNS(ns, 'text'); text.setAttribute('x', '0'); text.setAttribute('y', String(i * 44 + 24)); text.setAttribute('fill', 'var(--foreground)'); text.textContent = row.label + ' · ' + row.value;
          const rect = document.createElementNS(ns, 'rect'); rect.setAttribute('x', '200'); rect.setAttribute('y', String(i * 44 + 6)); rect.setAttribute('width', String(Math.max(0, row.value / max * 390))); rect.setAttribute('height', '26'); rect.setAttribute('rx', '6'); rect.setAttribute('fill', 'var(--primary)'); svg.append(text, rect);
        }); el.replaceChildren(svg);
      },
    },
  };
  for (const method of served ?? []) {
    const [area, verb] = method.split('.');
    const group = ((api as Record<string, any>)[area] ??= {});
    if (group && typeof group === 'object' && !Array.isArray(group) && !Object.hasOwn(group, verb) && !(verb in Object.prototype)) {
      group[verb] = (args?: unknown, options?: Parameters<typeof invoke>[2]) => invoke(method, args, options);
    }
  }
  Object.defineProperty(window, 'hyper', { value: Object.freeze(extend ? extend(api) : api), writable: false });
  // No link or form can navigate the frame. The main process also denies frame navigations.
  document.addEventListener('click', event => { if ((event.target as Element)?.closest?.('a[href]')) event.preventDefault(); }, true);
  if (!forms) return;
  const synthetic = new WeakSet<Event>();
  document.addEventListener('submit', event => { if (!synthetic.has(event)) { event.preventDefault(); report('native-form', 'Use a submit handler or a method=dialog form.'); } }, true);
  // The scripts-only sandbox suppresses native form submission, including its
  // submit event. Deliver an in-document event for JS apps; no navigation is made.
  const submit = (form: HTMLFormElement, submitter: HTMLElement | null) => {
    if (!form.noValidate && !(submitter as HTMLButtonElement | null)?.formNoValidate && !form.reportValidity()) return;
    const event = new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter });
    synthetic.add(event);
    if (form.dispatchEvent(event) && ((submitter as HTMLButtonElement | null)?.getAttribute('formmethod') || form.method) === 'dialog') {
      form.closest('dialog')?.close((submitter as HTMLButtonElement | null)?.value || '');
    }
  };
  document.addEventListener('click', event => {
    const button = (event.target as Element)?.closest?.('button,input') as HTMLButtonElement | HTMLInputElement | null;
    if (!button?.form || !['submit', 'image'].includes(button.type)) return;
    event.preventDefault(); submit(button.form, button);
  }, true);
  document.addEventListener('keydown', event => {
    const input = event.target as HTMLInputElement;
    if (event.key !== 'Enter' || event.isComposing || input?.tagName !== 'INPUT' || !input.form || ['button', 'reset', 'submit', 'file', 'checkbox', 'radio'].includes(input.type)) return;
    event.preventDefault();
    submit(input.form, input.form.querySelector('button[type=submit],button:not([type]),input[type=submit]'));
  }, true);
}
