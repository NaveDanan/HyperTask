import { hyperPost, theatre } from './HyperTheatreState';

/**
 * Point and fix: on `hyper-theatre-pick` from the host, outline the hovered `[data-hyper-at]`, swallow the
 * next click, post `hyper-theatre-picked` with file:line, and leave pick mode. Host messages are accepted
 * only from `parent` with the boot `hostOrigin`.
 */
let active = false;
let outline: HTMLDivElement | undefined;
let current: Element | undefined;
let teardown: (() => void) | undefined;

const swallow = (event: Event) => { event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation(); };

function target(event: Event) {
  const element = (event.target as Element | null)?.closest?.('[data-hyper-at]');
  return element && !element.closest('.hy-pick') ? element : undefined;
}

function describe(element: Element) {
  const kind = element.getAttribute('data-hyper-kind');
  const tag = (kind || element.tagName.toLowerCase()).slice(0, 40);
  const text = (element.getAttribute('aria-label') || (element as HTMLElement).innerText || element.textContent || (element as HTMLInputElement).placeholder || '')
    .replace(/\s+/g, ' ').trim().slice(0, 120);
  return { at: String(element.getAttribute('data-hyper-at')).slice(0, 160), tag, text };
}

function place(element: Element | undefined) {
  current = element;
  if (!outline) return;
  if (!element) { outline.style.opacity = '0'; return; }
  const box = element.getBoundingClientRect();
  outline.style.opacity = '1';
  outline.style.transform = `translate(${box.left - 4}px, ${box.top - 4}px)`;
  outline.style.width = `${box.width + 8}px`;
  outline.style.height = `${box.height + 8}px`;
  outline.firstElementChild!.textContent = describe(element).tag;
}

export function hyperPickMode(on: boolean) {
  if (on === active) return;
  active = on;
  if (!on) { teardown?.(); teardown = undefined; return; }
  outline = document.createElement('div');
  outline.className = 'hy-pick';
  outline.setAttribute('aria-hidden', 'true');
  outline.append(document.createElement('span'));
  document.body.append(outline);
  document.documentElement.dataset.picking = '';
  const move = (event: Event) => place(target(event));
  const down = (event: Event) => swallow(event);
  const click = (event: Event) => {
    swallow(event);
    const element = target(event) ?? current;
    if (element) hyperPost({ type: 'hyper-theatre-picked', ...describe(element) });
    hyperPickMode(false);
  };
  const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { swallow(event); hyperPickMode(false); } };
  const scroll = () => place(current);
  const options = { capture: true } as const;
  window.addEventListener('pointermove', move, options);
  window.addEventListener('pointerover', move, options);
  for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick', 'contextmenu']) window.addEventListener(type, down, options);
  window.addEventListener('click', click, options);
  window.addEventListener('keydown', key, options);
  window.addEventListener('scroll', scroll, { capture: true, passive: true });
  teardown = () => {
    window.removeEventListener('pointermove', move, options);
    window.removeEventListener('pointerover', move, options);
    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick', 'contextmenu']) window.removeEventListener(type, down, options);
    window.removeEventListener('click', click, options);
    window.removeEventListener('keydown', key, options);
    window.removeEventListener('scroll', scroll, { capture: true });
    outline?.remove(); outline = undefined; current = undefined;
    delete document.documentElement.dataset.picking;
  };
}

export function hyperListenForHost(signal: AbortSignal) {
  window.addEventListener('message', event => {
    if (event.source !== window.parent || window.parent === window) return;
    const origin = theatre.boot.hostOrigin;
    if (origin && origin !== '*' && event.origin !== origin) return;
    const message = event.data as { type?: unknown; channel?: unknown; on?: unknown } | null;
    if (!message || message.type !== 'hyper-theatre-pick' || message.channel !== theatre.boot.channel || typeof message.on !== 'boolean') return;
    hyperPickMode(message.on);
  }, { signal });
}
