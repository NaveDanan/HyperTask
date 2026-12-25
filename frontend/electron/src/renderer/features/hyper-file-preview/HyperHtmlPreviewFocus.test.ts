// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { HYPER_HTML_PREVIEW_ACT_MS, hyperHtmlPreviewFocusTaken, hyperWatchHtmlPreviewFocus } from './HyperHtmlPreviewFocus';

const never = -Infinity;
const at = (now: number, seen: Partial<{ pointer: number; key: number; tab: number; focus: number }>) =>
  hyperHtmlPreviewFocusTaken({ now, pointer: never, key: never, tab: never, focus: never, ...seen });

it('counts focus moving into the frame as taken only when it comes as the owner acts in the app, and never after a Tab', () => {
  // A click in the frame: the app saw no click, key or focus change of its own.
  expect(at(10_000, {})).toBe(false);
  // The owner just clicked the chat box, typed in it, or focus moved there.
  expect(at(10_000, { pointer: 9_990 })).toBe(true);
  expect(at(10_000, { key: 9_990 })).toBe(true);
  expect(at(10_000, { focus: 9_990 })).toBe(true);
  // A Tab into the frame.
  expect(at(10_000, { tab: 9_990, key: 9_990, focus: 9_000 })).toBe(false);
  // Something the owner did a while ago in the app says nothing about this moment.
  const { pointer, key, focus } = HYPER_HTML_PREVIEW_ACT_MS;
  expect(at(10_000, { pointer: 10_000 - pointer - 1, key: 10_000 - key - 1, focus: 10_000 - focus - 1 })).toBe(false);
  expect(at(10_000, { tab: 10_000 - key - 1, key: 9_990 })).toBe(true);
});

let stop: (() => void) | undefined;
afterEach(() => { stop?.(); stop = undefined; document.body.replaceChildren(); });

function setup() {
  const box = document.createElement('textarea');
  const wrap = document.createElement('div');
  wrap.tabIndex = -1;
  const frame = document.createElement('iframe');
  frame.tabIndex = 0;
  wrap.append(frame);
  document.body.append(box, wrap);
  const taken = vi.fn();
  stop = hyperWatchHtmlPreviewFocus(frame, taken);
  // Focus moving into the frame: the app window blurs and the frame is the app's focused element.
  const into = async () => {
    frame.focus();
    window.dispatchEvent(new Event('blur'));
    await new Promise(resolve => setTimeout(resolve, 0));
  };
  return { box, wrap, frame, taken, into };
}
const later = () => new Promise(resolve => setTimeout(resolve, Math.max(...Object.values(HYPER_HTML_PREVIEW_ACT_MS)) + 20));

it('gives focus back to the owner\'s text box and reloads the page when the page pulls focus as the owner clicks the box', async () => {
  const { box, frame, taken, into } = setup();
  box.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  box.focus();
  await into();
  expect(taken).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(box);
  expect(document.activeElement).not.toBe(frame);
});

it('takes focus back when the page pulls it while the owner types in the box', async () => {
  const { box, taken, into } = setup();
  box.focus();
  await later();
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
  await into();
  expect(taken).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(box);
});

it('leaves a click inside the page and a Tab into it alone', async () => {
  const clicked = setup();
  clicked.box.focus();
  await later();
  await clicked.into();
  expect(clicked.taken).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(clicked.frame);
  stop?.(); document.body.replaceChildren();

  const tabbed = setup();
  tabbed.box.focus();
  tabbed.box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  await tabbed.into();
  expect(tabbed.taken).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(tabbed.frame);
});

it('leaves a click into the page alone when the owner comes back from another window, though the app re-focuses its last field', async () => {
  const { box, frame, taken, into } = setup();
  box.focus();
  await later();
  // The owner switches to another window: the app window blurs with its own field still focused.
  window.dispatchEvent(new Event('blur'));
  await new Promise(resolve => setTimeout(resolve, 0));
  // Coming back, Chromium fires focusin on that field again, then the owner's click lands in the page.
  box.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  await into();
  expect(taken).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(frame);
});

it('still takes focus back when the page pulls it as the owner clicks the box after coming back', async () => {
  const { box, taken, into } = setup();
  box.focus();
  await later();
  window.dispatchEvent(new Event('blur'));
  await new Promise(resolve => setTimeout(resolve, 0));
  box.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  await later();
  box.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  await into();
  expect(taken).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(box);
});

it('ignores a modifier key alone, so a Shift- or Ctrl-click into the page works', async () => {
  const { box, frame, taken, into } = setup();
  box.focus();
  await later();
  for (const key of ['Shift', 'Control', 'Alt', 'Meta']) box.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  await into();
  expect(taken).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(frame);
});

it('never sends focus back to a field the owner left for blank space, or to one that cannot take it', async () => {
  const left = setup();
  left.box.focus();
  left.box.blur();
  await new Promise(resolve => setTimeout(resolve, 0));
  document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  await left.into();
  expect(left.taken).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(left.wrap);
  stop?.(); document.body.replaceChildren();

  const disabled = setup();
  disabled.box.focus();
  disabled.box.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  disabled.box.disabled = true;
  await disabled.into();
  expect(disabled.taken).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(disabled.wrap);
});

it('falls back to the panel when the owner had no focused field, and stops watching once stopped', async () => {
  const { wrap, taken, into } = setup();
  document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  await into();
  expect(taken).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(wrap);
  stop!(); stop = undefined;
  document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  await into();
  expect(taken).toHaveBeenCalledOnce();
});
