import { hyperAt, hyperMessage, hyperRecord } from './HyperTheatreState';
import { hyperToast } from './HyperTheatreOverlayStore';
import { installStorageShims } from './HyperTheatreStore';

/** Messages from the platform that never indicate an app bug. */
const BENIGN = /ResizeObserver loop|Script error\.?$/;

function submitterOf(target: EventTarget | null): HTMLButtonElement | HTMLInputElement | null {
  const element = (target as Element | null)?.closest?.('button, input[type=submit], input[type=image]') as HTMLButtonElement | HTMLInputElement | null;
  if (!element || element.disabled || !element.form) return null;
  return element.type === 'submit' || element.type === 'image' ? element : null;
}

function submit(form: HTMLFormElement, submitter: HTMLButtonElement | HTMLInputElement | null) {
  const skipValidation = form.noValidate || Boolean(submitter?.formNoValidate);
  if (!skipValidation && typeof form.reportValidity === 'function' && !form.reportValidity()) return;
  let event: Event;
  try { event = new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter }); } catch { event = new Event('submit', { bubbles: true, cancelable: true }); }
  const proceed = form.dispatchEvent(event);
  const method = (submitter?.getAttribute('formmethod') || form.getAttribute('method') || '').toLowerCase();
  if (proceed && method === 'dialog') {
    const dialog = form.closest('dialog');
    if (dialog?.open) dialog.close(submitter?.value ?? '');
  }
}

/**
 * Sandbox shims (docs/HYPER_THEATRE.md 8.4): a scripts-only frame never fires form submit events,
 * native dialogs are blocked and storage throws. Listeners run in the bubble phase so an app handler
 * that cancels the click or key wins. The document starts the bridge without its own form handling.
 */
export function installShims(signal: AbortSignal) {
  installStorageShims();

  window.addEventListener('click', event => {
    if (event.defaultPrevented) return;
    const submitter = submitterOf(event.target);
    if (!submitter?.form) return;
    event.preventDefault();
    submit(submitter.form, submitter);
  }, { signal });

  // requestSubmit() fires no submit event here either: send it through the same path.
  const forms = HTMLFormElement.prototype, requestSubmit = forms.requestSubmit;
  forms.requestSubmit = function (this: HTMLFormElement, submitter?: HTMLElement | null) { submit(this, (submitter ?? null) as HTMLButtonElement | null); };
  signal.addEventListener('abort', () => { forms.requestSubmit = requestSubmit; });

  window.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.key !== 'Enter' || event.isComposing || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    const input = event.target as HTMLInputElement | null;
    if (input?.tagName !== 'INPUT' || !input.form || ['button', 'reset', 'submit', 'image', 'file', 'checkbox', 'radio', 'range', 'color'].includes(input.type)) return;
    const form = input.form;
    const button = [...form.elements].find(element => (element as HTMLButtonElement).type === 'submit' || (element as HTMLInputElement).type === 'image') as HTMLButtonElement | undefined;
    event.preventDefault();
    if (button) { if (!button.disabled) button.click(); return; }
    submit(form, null);
  }, { signal });

  const win = window as unknown as Record<string, unknown>;
  win.alert = (message?: unknown) => { hyperToast(String(message ?? '')); };
  win.confirm = () => { hyperRecord('native-dialog', 'confirm() does not work in apps; use confirmAction(text) from hyper.'); return false; };
  win.prompt = () => { hyperRecord('native-dialog', 'prompt() does not work in apps; use an Input inside a Dialog.'); return null; };

  window.addEventListener('error', event => {
    if (!(event instanceof ErrorEvent)) return;
    const message = event.error ? hyperMessage(event.error) : event.message;
    if (!message || BENIGN.test(message)) return;
    const at = hyperAt(event.error) ?? (event.filename?.startsWith('hyper-app://code/') ? `${event.filename.slice(17)}:${event.lineno}` : undefined);
    hyperRecord('runtime-error', message, at);
  }, { signal });

  window.addEventListener('unhandledrejection', event => {
    hyperRecord('unhandled-rejection', hyperMessage(event.reason), hyperAt(event.reason));
  }, { signal });

  document.addEventListener('securitypolicyviolation', event => {
    hyperRecord('csp-violation', `${event.effectiveDirective || event.violatedDirective} blocked ${event.blockedURI || 'inline content'}`.slice(0, 500), event.sourceFile?.startsWith('hyper-app://code/') ? `${event.sourceFile.slice(17)}:${event.lineNumber}` : undefined);
  }, { signal });

  const original = console.error;
  let inside = false;
  console.error = (...args: unknown[]) => {
    if (!inside) {
      inside = true;
      try { hyperRecord('console-error', args.map(arg => hyperMessage(arg)).join(' ').slice(0, 500), hyperAt(args.find(arg => arg instanceof Error))); } finally { inside = false; }
    }
    original.apply(console, args);
  };
  signal.addEventListener('abort', () => { console.error = original; });
}
