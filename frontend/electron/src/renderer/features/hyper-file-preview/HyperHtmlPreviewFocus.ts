/**
 * Keeps an HTML preview page from holding the keyboard. The frame's focus policy (shared/HyperHtmlPreview.ts) stops
 * a page taking focus before the owner clicks it, but after one click every key the page catches renews its standing,
 * so it could pull focus back each time the owner clicks the chat box or types in it. The app page sees focus move
 * into the frame (its window blurs and the frame becomes its focused element). When that comes right after the owner
 * clicked, typed or moved focus in the app itself, the owner did not put it there: focus goes back where the owner
 * had it and the page reloads, which leaves the new page with no standing at all.
 *
 * Where the pointer is cannot decide this: the app page gets no pointer events while the pointer is over another
 * process's frame, and its :hover can stay on the element the pointer left.
 */

/**
 * How recent an action in the app must be to show that focus moving into the frame was not the owner's doing. A page
 * that pulls focus does so within a few milliseconds of the click or key that lets it; a person rarely clicks into the
 * page this soon after clicking something else in the app, and typing keeps keys this close together.
 */
export const HYPER_HTML_PREVIEW_ACT_MS = { pointer: 300, key: 500, focus: 300 } as const;
/** Modifier keys alone move nothing and are often held as the owner clicks into the page. */
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'Fn', 'OS']);

/** When the app page last saw each kind of owner action (performance.now()). */
export interface HyperHtmlPreviewFocusSignals {
  readonly now: number;
  readonly pointer: number;
  readonly key: number;
  readonly tab: number;
  readonly focus: number;
}

/**
 * True when focus moved into the frame just as the owner was acting in the app: a click, a key or a focus change of
 * its own. A Tab is the owner moving into the frame. A click in the frame reaches only the frame, so the app sees nothing.
 */
export function hyperHtmlPreviewFocusTaken(signals: HyperHtmlPreviewFocusSignals) {
  const recent = (time: number, ms: number) => signals.now - time <= ms;
  const act = HYPER_HTML_PREVIEW_ACT_MS;
  if (recent(signals.tab, act.key)) return false;
  return recent(signals.pointer, act.pointer) || recent(signals.key, act.key) || recent(signals.focus, act.focus);
}

/** Watches one preview frame; `taken` reloads its page. Returns a function that stops watching. */
export function hyperWatchHtmlPreviewFocus(frame: HTMLIFrameElement, taken: () => void) {
  const seen = { pointer: -Infinity, key: -Infinity, tab: -Infinity, focus: -Infinity };
  let previous = document.activeElement instanceof HTMLElement && document.activeElement !== frame && document.activeElement !== document.body
    ? document.activeElement : null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The app window lost focus to another window. Coming back, Chromium focuses the app's last field again, which is
  // not the owner acting in the app; a real click or key there is.
  let away = false;
  const onPointer = () => { away = false; seen.pointer = performance.now(); };
  const onKey = (event: KeyboardEvent) => {
    if (MODIFIERS.has(event.key)) return;
    away = false;
    seen.key = performance.now();
    if (event.key === 'Tab') seen.tab = seen.key;
  };
  const onFocus = (event: FocusEvent) => {
    if (event.target === frame || !(event.target instanceof HTMLElement)) return;
    previous = event.target;
    if (away) { away = false; return; }
    seen.focus = performance.now();
  };
  // Focus dropped to nothing (a click on blank space): the owner left that field, so it is not where focus goes back.
  const onFocusOut = (event: FocusEvent) => {
    if (event.target !== previous) return;
    setTimeout(() => { if (document.activeElement === document.body || document.activeElement === null) previous = null; }, 0);
  };
  const check = () => {
    timer = undefined;
    if (document.activeElement !== frame) { away = true; return; }
    if (!hyperHtmlPreviewFocusTaken({ now: performance.now(), ...seen })) return;
    // Back to the owner's field; one that cannot take focus now (gone, disabled, inert) leaves it on the panel.
    if (previous?.isConnected) previous.focus({ preventScroll: true });
    if (document.activeElement === frame || document.activeElement !== previous) frame.parentElement?.focus({ preventScroll: true });
    taken();
  };
  // The window blurs as focus enters the frame; the check runs once the move has settled.
  const onBlur = () => { if (timer === undefined) timer = setTimeout(check, 0); };
  document.addEventListener('pointerdown', onPointer, true);
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('focusin', onFocus, true);
  document.addEventListener('focusout', onFocusOut, true);
  window.addEventListener('blur', onBlur);
  return () => {
    if (timer !== undefined) clearTimeout(timer);
    document.removeEventListener('pointerdown', onPointer, true);
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('focusin', onFocus, true);
    document.removeEventListener('focusout', onFocusOut, true);
    window.removeEventListener('blur', onBlur);
  };
}
