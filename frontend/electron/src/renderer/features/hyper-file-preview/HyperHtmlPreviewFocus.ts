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

/** How recent an action in the app must be to show that focus moving into the frame was not the owner's doing. */
export const HYPER_HTML_PREVIEW_ACT_MS = 500;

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
  const recent = (time: number) => signals.now - time <= HYPER_HTML_PREVIEW_ACT_MS;
  if (recent(signals.tab)) return false;
  return recent(signals.pointer) || recent(signals.key) || recent(signals.focus);
}

/** Watches one preview frame; `taken` reloads its page. Returns a function that stops watching. */
export function hyperWatchHtmlPreviewFocus(frame: HTMLIFrameElement, taken: () => void) {
  const seen = { pointer: -Infinity, key: -Infinity, tab: -Infinity, focus: -Infinity };
  let previous = document.activeElement instanceof HTMLElement && document.activeElement !== frame && document.activeElement !== document.body
    ? document.activeElement : null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onPointer = () => { seen.pointer = performance.now(); };
  const onKey = (event: KeyboardEvent) => {
    seen.key = performance.now();
    if (event.key === 'Tab') seen.tab = seen.key;
  };
  const onFocus = (event: FocusEvent) => {
    if (event.target === frame || !(event.target instanceof HTMLElement)) return;
    previous = event.target;
    seen.focus = performance.now();
  };
  const check = () => {
    timer = undefined;
    if (document.activeElement !== frame || !hyperHtmlPreviewFocusTaken({ now: performance.now(), ...seen })) return;
    const back = previous?.isConnected ? previous : frame.parentElement;
    back?.focus({ preventScroll: true });
    taken();
  };
  // The window blurs as focus enters the frame; the check runs once the move has settled.
  const onBlur = () => { if (timer === undefined) timer = setTimeout(check, 0); };
  document.addEventListener('pointerdown', onPointer, true);
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('focusin', onFocus, true);
  window.addEventListener('blur', onBlur);
  return () => {
    if (timer !== undefined) clearTimeout(timer);
    document.removeEventListener('pointerdown', onPointer, true);
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('focusin', onFocus, true);
    window.removeEventListener('blur', onBlur);
  };
}
