/** Trusted interaction checks share the checker's disposable window and mock bridge.
 * DOM probes run in a CDP isolated world; clicks use Chromium input, not app handlers. */
export interface HyperAppCheckDebugger {
  isAttached(): boolean;
  attach(version: string): void;
  detach(): void;
  sendCommand(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<unknown>;
  on(event: 'message', listener: (event: unknown, method: string, params: Record<string, any>, sessionId?: string) => void): unknown;
  removeListener(event: 'message', listener: (...args: any[]) => void): unknown;
}
export interface HyperAppInteraction { control: string; ok: boolean; error?: string }
/** Paths of the files to hand to a file chooser the app opened (`accept` as the input has it); [] leaves it unanswered. */
export type HyperAppFileChooser = (request: { accept: string; multiple: boolean }) => Promise<string[]>;
export interface HyperAppTrustedSummary { text: string; controls: { name: string; role: string }[]; dir: string; lang: string }
export interface HyperAppTrustedIssue { phase: 'load' | 'interact' | 'reload'; control?: string; detail: string }
export class HyperAppCheckTimeout extends Error {
  constructor(action: string) { super('The app stopped responding after ' + action + '.'); }
}

/** Bound every browser operation, including those hung behind an app's infinite loop. */
export async function hyperAppCheckCall<T>(operation: Promise<T>, action: string, signal: AbortSignal, stop: () => void, ms = 1500): Promise<T> {
  signal.throwIfAborted();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort = () => {};
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => { stop(); reject(new HyperAppCheckTimeout(action)); }, ms);
    })]);
  } finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
}

// This function is serialized into an isolated world. It has no app-world globals.
function hyperAppTrustedDom(action: string, token?: number) {
  const root = globalThis as any;
  const state = root.__hyperTrustedCheck ??= { ids: new WeakMap(), nodes: new Map(), next: 1, forms: new WeakSet() };
  const all = (scope: ParentNode): Element[] => Array.from(scope.querySelectorAll('*')).flatMap(element => [element, ...(element.shadowRoot ? all(element.shadowRoot) : [])]);
  const visible = (element: Element) => {
    const rect = element.getBoundingClientRect(), css = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && css.display !== 'none' && css.visibility !== 'hidden' && !element.closest('[hidden],[inert]');
  };
  const label = (element: Element) => (element.getAttribute('aria-label') || (element as HTMLElement).innerText || (element as HTMLInputElement).value || element.getAttribute('title') || element.tagName).trim().slice(0, 160);
  const nodes = all(document), controls = nodes.filter(element => element.matches('button,a[href],input[type=submit],[role=button]') && visible(element) && !element.matches(':disabled,[aria-disabled=true]'));
  if (action === 'summary') return { text: (document.body?.innerText || '').slice(0, 4000), controls: controls.slice(0, 60).map(element => ({ name: label(element), role: element.getAttribute('role') || element.tagName.toLowerCase() })), dir: document.documentElement.dir, lang: document.documentElement.lang };
  if (action === 'controls') {
    const dialog = nodes.find(element => element.matches('dialog[open]'));
    return controls.filter(element => !dialog || dialog.contains(element)).map(element => {
      let id = state.ids.get(element);
      if (!id) { id = state.next++; state.ids.set(element, id); state.nodes.set(id, element); }
      return { token: id as number, control: label(element) };
    });
  }
  const element = state.nodes.get(token) as HTMLElement | undefined;
  if (!element?.isConnected || !visible(element)) return null;
  if (action === 'point') {
    const form = (element as HTMLButtonElement).form;
    if (form && !state.forms.has(form)) {
      state.forms.add(form);
      for (const field of Array.from(form.elements) as (HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement)[]) {
        if (field.disabled || !visible(field) || field.matches('[type=hidden],[type=submit],[type=button],[type=file]')) continue;
        if (field instanceof HTMLSelectElement) field.value = Array.from(field.options).find(option => option.value && !option.disabled)?.value ?? '';
        else if (field instanceof HTMLInputElement && ['checkbox', 'radio'].includes(field.type)) field.checked = true;
        else if (!field.value) field.value = field instanceof HTMLInputElement ? field.type === 'number' ? String(Math.max(1, Number(field.min) || 1)) : field.type === 'date' ? new Date().toISOString().slice(0, 10) : field.type === 'email' ? 'a@example.com' : 'Test' : 'Test';
        field.dispatchEvent(new Event('input', { bubbles: true })); field.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
    element.scrollIntoView({ block: 'center', inline: 'center' });
    const rect = element.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, dialog: !!document.querySelector('dialog[open]') };
  }
  return null;
}

export const HYPER_APP_INTERACTION_LIMIT = 12;
export const hyperAppDestructiveControl = (name: string) => /delete|remove|clear|reset|מחק|הסר|נקה|אפס/i.test(name);

export class HyperAppInteractionCheck {
  private sessions = new Map<string, string>();
  private contexts = new Map<string, string>();
  private captured: { context: string; session: string; error: boolean; detail: string; phase: HyperAppTrustedIssue['phase']; control?: string }[] = [];
  private world?: { contextId: number; frameId: string; sessionId?: string };
  private phase: HyperAppTrustedIssue['phase'] = 'load';
  private control?: string;
  private answering: Promise<boolean>[] = [];
  readonly interactions: HyperAppInteraction[] = [];
  /** Names of the files handed to the app's file choosers, in order. */
  readonly chosen: string[] = [];
  private constructor(private readonly cdp: HyperAppCheckDebugger, private readonly signal: AbortSignal, private readonly stop: () => void, private readonly choose?: HyperAppFileChooser) {}
  private message = (_event: unknown, method: string, params: Record<string, any>, sessionId = '') => {
    if (method === 'Target.attachedToTarget' && params.targetInfo?.type === 'iframe') this.sessions.set(params.targetInfo.targetId, params.sessionId);
    if (method === 'Page.fileChooserOpened') this.answering.push(this.answer(params, sessionId || undefined));
    if (method === 'Target.detachedFromTarget') {
      for (const [id, session] of this.sessions) if (session === params.sessionId) this.sessions.delete(id);
    }
    if (method === 'Runtime.executionContextCreated') {
      const context = params.context;
      this.contexts.set(sessionId + ':' + context.id, context.auxData?.frameId ?? '');
    }
    if (this.captured.length >= 200) return;
    if (method === 'Runtime.exceptionThrown') {
      const issue = params.exceptionDetails;
      this.captured.push({ context: sessionId + ':' + issue.executionContextId, session: sessionId, error: true,
        detail: String(issue.exception?.description || issue.text || 'Uncaught exception').slice(0, 1000), phase: this.phase, control: this.control });
    }
    if (method === 'Runtime.consoleAPICalled' && params.type === 'error') this.captured.push({ context: sessionId + ':' + params.executionContextId, session: sessionId, error: false,
      detail: (params.args || []).map((arg: any) => arg.description || arg.value || arg.type).join(' ').slice(0, 1000), phase: this.phase, control: this.control });
  };
  /**
   * A failed CDP attachment is a load-only fallback, never an app failure. File choosers are intercepted from the
   * start, so a click never opens the system Open dialog; `choose` picks the files that answer them.
   */
  static async open(cdp: HyperAppCheckDebugger, signal: AbortSignal, stop: () => void, choose?: HyperAppFileChooser) {
    if (cdp.isAttached()) return null;
    const probe = new HyperAppInteractionCheck(cdp, signal, stop, choose);
    try {
      cdp.attach('1.3'); cdp.on('message', probe.message);
      await probe.command('Runtime.enable'); await probe.command('Page.enable');
      await probe.command('Page.setInterceptFileChooserDialog', { enabled: true });
      await probe.command('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
      return probe;
    } catch { probe.close(); signal.throwIfAborted(); return null; }
  }
  private async command(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> {
    return hyperAppCheckCall(this.cdp.sendCommand(method, params, sessionId), method, this.signal, this.stop);
  }
  /** Hands the chosen files to the input that opened the chooser; its change event then runs the app's import. */
  private async answer(params: Record<string, any>, sessionId?: string): Promise<boolean> {
    if (typeof params.backendNodeId !== 'number' || !this.choose) return false;
    try {
      const node = (await this.command('DOM.describeNode', { backendNodeId: params.backendNodeId }, sessionId)).node;
      const attributes: string[] = Array.isArray(node?.attributes) ? node.attributes : [];
      const at = attributes.findIndex((name, index) => index % 2 === 0 && name.toLowerCase() === 'accept');
      const files = await this.choose({ accept: at >= 0 ? String(attributes[at + 1] ?? '') : '', multiple: params.mode === 'selectMultiple' });
      if (!files.length || this.signal.aborted) return false;
      await this.command('DOM.setFileInputFiles', { files, backendNodeId: params.backendNodeId }, sessionId);
      this.chosen.push(...files.map(file => file.split(/[\\/]/).pop() ?? file));
      return true;
    } catch { return false; /* the chooser stays unanswered, as if the person closed it */ }
  }
  begin(phase: HyperAppTrustedIssue['phase'] = 'load') { this.phase = phase; this.control = undefined; this.world = undefined; this.captured = []; this.contexts.clear(); this.answering = []; }
  /** Bind the opaque app subframe, including Chromium's out-of-process iframe session. */
  async bind() {
    const tree = await this.command('Page.getFrameTree');
    let frame = tree.frameTree?.childFrames?.find((child: any) => child.frame.url === 'about:srcdoc');
    // Chromium can omit cross-process frames from the host's tree entirely.
    // Only accept the checker's own direct srcdoc child, never a nested target.
    if (!frame) {
      for (const [id, session] of this.sessions) {
        const child = (await this.command('Page.getFrameTree', {}, session)).frameTree;
        if (child?.frame.id === id && child.frame.url === 'about:srcdoc' && child.frame.parentId === tree.frameTree.frame.id) {
          frame = child;
          break;
        }
      }
    }
    if (!frame) throw new Error('The sandbox app frame is missing.');
    const sessionId = this.sessions.get(frame.frame.id);
    if (sessionId) {
      await this.command('Runtime.enable', {}, sessionId); await this.command('Page.enable', {}, sessionId);
      // The app frame runs in its own process: its choosers open there.
      await this.command('Page.setInterceptFileChooserDialog', { enabled: true }, sessionId);
    }
    const world = await this.command('Page.createIsolatedWorld', { frameId: frame.frame.id, worldName: 'hyper-check', grantUniveralAccess: false }, sessionId);
    this.world = { frameId: frame.frame.id, contextId: world.executionContextId, sessionId };
  }
  private async dom(action: string, token?: number): Promise<any> {
    if (!this.world) throw new Error('The trusted check world is not ready.');
    const result = await this.command('Runtime.evaluate', { contextId: this.world.contextId,
      expression: '(' + hyperAppTrustedDom.toString() + ')(' + JSON.stringify(action) + ',' + JSON.stringify(token ?? null) + ')', awaitPromise: true, returnByValue: true, timeout: 1200 }, this.world.sessionId);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'Trusted DOM inspection failed.');
    return result.result?.value;
  }
  async summary(): Promise<HyperAppTrustedSummary> { return this.dom('summary'); }
  issues() {
    const relevant = this.captured.filter(item => this.contexts.get(item.context) === this.world?.frameId || (!!this.world?.sessionId && item.session === this.world.sessionId));
    return { errors: relevant.filter(item => item.error).map(({ detail, phase, control }) => ({ detail, phase, control })),
      warnings: relevant.filter(item => !item.error).map(item => item.detail) };
  }
  /** At most twelve safe controls and eight seconds; destructive names are skipped. */
  async interact() {
    this.phase = 'interact';
    const end = Date.now() + 8000, done = new Set<number>();
    while (done.size < HYPER_APP_INTERACTION_LIMIT && Date.now() < end) {
      const controls = await this.dom('controls') as { token: number; control: string }[];
      const next = controls.find(item => !done.has(item.token) && !hyperAppDestructiveControl(item.control));
      if (!next) break;
      done.add(next.token); this.control = next.control;
      try {
        const point = await this.dom('point', next.token); if (!point) continue;
        for (const type of ['mousePressed', 'mouseReleased']) await this.command('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button: 'left', clickCount: 1 }, this.world?.sessionId);
        await new Promise(resolve => setTimeout(resolve, 150)); this.signal.throwIfAborted();
        // A click that opened a file chooser: answer it, then give the app's import time to run under this control.
        if (this.answering.length) {
          const answered = await Promise.all(this.answering.splice(0));
          if (answered.includes(true)) await new Promise(resolve => setTimeout(resolve, 600));
          this.signal.throwIfAborted();
        }
        this.interactions.push({ control: next.control, ok: !this.issues().errors.some(error => error.control === next.control) });
        if (point.dialog) for (const type of ['keyDown', 'keyUp']) await this.command('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, this.world?.sessionId);
      } catch (error) {
        if (error instanceof HyperAppCheckTimeout || this.signal.aborted) throw error;
        this.interactions.push({ control: next.control, ok: false, error: String(error).slice(0, 1000) });
      }
    }
    this.control = undefined;
    return this.interactions;
  }
  close() {
    try {
      this.cdp.removeListener('message', this.message);
      if (this.cdp.isAttached()) this.cdp.detach();
    } catch { /* A timeout may already have destroyed the window. */ }
  }
}

/** New keys and rows are allowed. Match saved rows in order, consuming each occurrence once. */
function retainsSavedValue(before: unknown, after: unknown): boolean {
  if (Object.is(before, after)) return true;
  if (Array.isArray(before)) {
    if (!Array.isArray(after) || before.length > after.length) return false;
    let next = 0;
    for (const row of after) {
      if (next === before.length) break;
      if (retainsSavedValue(before[next], row)) next++;
    }
    return next === before.length;
  }
  if (!before || typeof before !== 'object' || !after || typeof after !== 'object' || Array.isArray(after)) return false;
  const current = after as Record<string, unknown>;
  return Object.entries(before).every(([key, value]) => Object.hasOwn(current, key) && retainsSavedValue(value, current[key]));
}

export function hyperAppStorageLost(before: Record<string, unknown>, after: Record<string, unknown>) {
  const empty = (value: unknown) => value == null || value === '' || (Array.isArray(value) && !value.length) || (typeof value === 'object' && !Object.keys(value as object).length);
  return Object.keys(before).some(key => !Object.hasOwn(after, key) || (!empty(before[key]) && !retainsSavedValue(before[key], after[key])));
}
