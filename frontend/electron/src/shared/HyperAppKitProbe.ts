/** Injected only into disposable check frames. Keep self-contained: this exact
 * function is serialized into the sandbox, with no bundler/runtime dependencies. */
export function hyperAppKitProbe(channel: string, hostOrigin: string) {
  const findings: { code: string; where: string; detail: string }[] = [];
  let changed = performance.now();
  new MutationObserver(() => { changed = performance.now(); }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  const finding = (code: string, detail: unknown, where = '') => findings.push({ code, detail: String(detail).slice(0, 1000), where });
  addEventListener('error', event => {
    const resource = event.target as HTMLElement;
    if (resource !== (window as unknown) && resource?.tagName) finding('resource-failed', resource.getAttribute('src') || resource.getAttribute('href'), resource.tagName);
    else finding('runtime-error', event.message, `${event.filename || 'app'}:${event.lineno || 0}:${event.colno || 0}`);
  }, true);
  addEventListener('unhandledrejection', event => finding('unhandled-rejection', event.reason?.message || event.reason));
  addEventListener('securitypolicyviolation', event => finding('csp-violation', `${event.violatedDirective}: ${event.blockedURI}`));
  const originalError = console.error.bind(console);
  console.error = (...args: unknown[]) => { finding('console-error', args.map(String).join(' ')); originalError(...args); };
  for (const name of ['alert', 'confirm', 'prompt'] as const) {
    Object.defineProperty(window, name, { configurable: true, value: () => { finding('native-dialog', name); return name === 'prompt' ? null : false; } });
  }
  const all = () => {
    const elements: Element[] = [], seen = new Set<Element>();
    const visit = (element: Element) => {
      if (seen.has(element)) return; seen.add(element); elements.push(element);
      const children = element instanceof HTMLSlotElement ? element.assignedElements({ flatten: true }) : [...(element.shadowRoot?.children ?? element.children)];
      children.forEach(visit);
    };
    if (document.body) visit(document.body); return elements;
  };
  const visible = (el: Element) => { const style = getComputedStyle(el), r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'; };
  const query = (selector: string): Element | null => {
    let context: Document | ShadowRoot | Element = document;
    const parts = selector.split(' >>> ');
    for (let index = 0; index < parts.length; index++) {
      const element: Element | null = context.querySelector(parts[index]); if (!element) return null;
      if (index === parts.length - 1) return element;
      context = element.shadowRoot || element;
    }
    return null;
  };
  const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const settle = async () => {
    const start = performance.now();
    while (performance.now() - start < 2000) {
      const fonts = !document.fonts || document.fonts.status === 'loaded';
      const images = all().filter(el => el instanceof HTMLImageElement && visible(el)) as HTMLImageElement[];
      if (fonts && images.every(img => img.complete) && performance.now() - changed >= 300 && !(window as any).__hyperPendingCalls) return true;
      await pause(40);
    }
    return false;
  };
  addEventListener('message', async event => {
    const m = event.data;
    if (event.source !== parent || event.origin !== hostOrigin || m?.channel !== channel || m.type !== 'hyper-app-inspect') return;
    try {
      let step: { ok: boolean; detail?: string } | undefined;
      if (m.step) {
        const s = m.step;
        if (s.click) { const el = query(s.click) as HTMLElement | null; if (!el) throw Error('Click target not found: ' + s.click); el.click(); }
        if (s.fill) {
          const el = query(s.fill) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null;
          if (!el) throw Error('Field not found: ' + s.fill);
          el.value = s.value; el.dispatchEvent(new Event('input', { bubbles: true, composed: true })); el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
        }
        if (s.press) (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: s.press, bubbles: true, composed: true }));
        await pause(500);
        step = { ok: true };
      }
      const settled = await settle();
      const elements = all(), shown = elements.filter(visible);
      const text = shown.filter(el => !['SCRIPT', 'STYLE'].includes(el.tagName)).flatMap(el => [...el.childNodes].filter(n=>n.nodeType===Node.TEXT_NODE).map(n=>n.textContent?.trim()||'')).filter(Boolean).join(' ');
      if (m.step?.expectText && !text.includes(m.step.expectText)) step = { ok: false, detail: 'Expected text: ' + m.step.expectText };
      if (m.step?.expectCount) { const s=m.step.expectCount; const count=elements.filter(el=>el.matches(s.selector)&&visible(el)).length; if(count!==s.count)step={ok:false,detail:`Expected ${s.count} matches, got ${count}`}; }
      const overflow = shown.filter(el => el.getBoundingClientRect().right > innerWidth + 1 || el.getBoundingClientRect().left < -1).slice(0, 5).map(el=>({where:el.id?'#'+el.id:el.tagName.toLowerCase(),width:Math.round(el.getBoundingClientRect().width)}));
      parent.postMessage({ type: 'hyper-app-inspection', channel, id: m.id, settled, step, findings,
        summary: { text: text.slice(0, 8000), dir: document.documentElement.dir, lang: document.documentElement.lang, contentHeight:Math.ceil(document.querySelector('hyper-view:not([hidden])')?.getBoundingClientRect().bottom??document.body.getBoundingClientRect().height), overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth+1, overflowElements:overflow,
          controls: shown.filter(el=>el.matches('button,input,select,textarea,[role=button]')).slice(0,100).map(el=>{const rect=el.getBoundingClientRect();return{tag:el.tagName,name:el.getAttribute('aria-label')||el.textContent?.slice(0,100),variant:el.getAttribute('data-variant'),rect:{x:rect.x,y:rect.y,width:rect.width,height:rect.height}};}),
          images: elements.filter(el=>el instanceof HTMLImageElement).map(el=>({alt:(el as HTMLImageElement).alt,loaded:(el as HTMLImageElement).naturalWidth>0})), shell:elements.filter(el=>el.tagName==='HYPER-APP-SHELL').length,
        } }, '*');
    } catch (error) { parent.postMessage({type:'hyper-app-inspection',channel,id:m.id,settled:true,step:{ok:false,detail:String(error)},findings,summary:{}},'*'); }
  });
}
