// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { hyperTheatreProbe, hyperTheatreProbeScript, type HyperTheatreInspection } from './HyperTheatreProbe';

const channel = 'c-1', host = 'hyper-app://check';
const rects = new WeakMap<Element, DOMRect>();
const place = (element: Element, width: number, height: number, x = 0, y = 0) => { rects.set(element, { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height, toJSON() {} } as DOMRect); return element; };

beforeEach(() => {
  document.documentElement.removeAttribute('data-theme');
  document.body.innerHTML = '';
  delete (window as any).__hyperTheatreProbe; delete (window as any).__hyperReport;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) { return rects.get(this) ?? ({ x: 0, y: 0, left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, toJSON() {} } as DOMRect); });
});
afterEach(() => vi.restoreAllMocks());

/** Run the serialized probe the way the document does: no module scope, only globals. */
function install() { new Function(hyperTheatreProbeScript(channel, host))(); }
function inspect(data: Record<string, unknown> = { type: 'hyper-theatre-inspect', channel, id: 'i1' }, origin = host) {
  return new Promise<HyperTheatreInspection | null>(resolve => {
    const timer = setTimeout(() => { removeEventListener('message', listen); resolve(null); }, 3500);
    const listen = (event: MessageEvent) => { if (event.data?.type !== 'hyper-theatre-inspection') return; clearTimeout(timer); removeEventListener('message', listen); resolve(event.data); };
    addEventListener('message', listen);
    dispatchEvent(new MessageEvent('message', { data, origin, source: window }));
  });
}

it('is self-contained when serialized and escapes the inline literals', () => {
  const script = hyperTheatreProbeScript('</script>', host);
  expect(script).not.toContain('</script');
  expect(() => install()).not.toThrow();
  expect(hyperTheatreProbe.toString()).not.toMatch(/__name|_\$|import\(/);
});

it('answers only its channel and host origin, and passes the runtime report through', async () => {
  (window as any).__hyperReport = () => ({ errors: [{ code: 'runtime-error', detail: 'boom', at: 'App.tsx:3' }], schema: { habits: { title: 'text' } }, ready: true });
  document.body.append(place(Object.assign(document.createElement('h1'), { textContent: 'Habits' }), 200, 40));
  install();
  expect(await inspect({ type: 'hyper-theatre-inspect', channel: 'other', id: 'x' })).toBeNull();
  expect(await inspect(undefined, 'null')).toBeNull();
  const reply = await inspect();
  expect(reply).toMatchObject({ type: 'hyper-theatre-inspection', channel, id: 'i1', settled: true,
    report: { errors: [{ code: 'runtime-error', detail: 'boom', at: 'App.tsx:3' }], schema: { habits: { title: 'text' } }, ready: true } });
  expect(reply!.text).toBeGreaterThan(0);
}, 10000);

it('reports a missing runtime as a null report and an empty page as no text or media', async () => {
  install();
  const reply = await inspect();
  expect(reply).toMatchObject({ report: null, text: 0, media: 0, overflow: null });
}, 10000);

/** happy-dom computes no oklch(); serve the values Chromium would, so the colour math is exercised. */
function styles(map: Map<Element, Partial<CSSStyleDeclaration>>) {
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation(element => {
    const base = real(element), extra = map.get(element) ?? {};
    return new Proxy(base, { get: (target, key) => key in extra ? (extra as any)[key] : (target as any)[key] });
  });
}

it('finds low contrast, tiny text and small targets with their data-hyper-at', async () => {
  const faint = document.createElement('p'); faint.textContent = 'Due today'; faint.setAttribute('data-hyper-at', 'App.tsx:12'); place(faint, 200, 20);
  const ink = document.createElement('p'); ink.textContent = 'Readable'; ink.setAttribute('data-hyper-at', 'App.tsx:13'); place(ink, 200, 20);
  const small = document.createElement('span'); small.textContent = 'kcal'; small.setAttribute('data-hyper-at', 'parts/Meal.tsx:4'); place(small, 30, 12);
  const button = document.createElement('button'); button.setAttribute('aria-label', 'Close'); button.setAttribute('data-hyper-at', 'App.tsx:20'); place(button, 20, 20);
  const big = document.createElement('button'); big.textContent = 'Add'; place(big, 80, 36);
  const glass = document.createElement('div'); place(glass, 300, 40);
  const muted = document.createElement('span'); muted.textContent = 'On glass'; muted.setAttribute('data-hyper-at', 'App.tsx:40'); place(muted, 80, 20); glass.append(muted);
  document.body.append(faint, ink, small, button, big, glass);
  styles(new Map<Element, Partial<CSSStyleDeclaration>>([
    [document.body, { backgroundColor: 'oklch(0.975 0.012 75)' }],
    [faint, { color: 'oklch(0.86 0.01 75)' }], [ink, { color: 'oklch(0.22 0.012 75)' }],
    [small, { color: 'rgb(30, 30, 30)', fontSize: '9px' }], [big, { color: 'rgb(30, 30, 30)' }],
    // A translucent dark layer over the light page: grey text on it stays readable.
    [glass, { backgroundColor: 'oklab(0.2 0 0 / 0.9)' }], [muted, { color: 'color(srgb 0.75 0.75 0.75)' }],
  ]));
  install();
  const reply = (await inspect())!;
  expect(reply.contrast).toEqual([{ at: 'App.tsx:12', what: '"Due today"', ratio: expect.any(Number) }]);
  expect(reply.contrast[0].ratio).toBeLessThan(2);
  expect(reply.tiny).toEqual([{ at: 'parts/Meal.tsx:4', what: '"kcal"', size: 9 }]);
  expect(reply.targets).toEqual([{ at: 'App.tsx:20', what: 'button "Close"', width: 20, height: 20 }]);
  expect(reply.light).toEqual([]);
}, 10000);

it('measures near-white surfaces only in dark mode and skips text over gradients', async () => {
  document.documentElement.setAttribute('data-theme', 'dark');
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 720 });
  const card = document.createElement('section'); card.setAttribute('data-hyper-at', 'App.tsx:30'); card.style.backgroundColor = 'rgb(255, 255, 255)'; place(card, 600, 300);
  const glow = document.createElement('div'); glow.style.backgroundImage = 'linear-gradient(red, blue)'; place(glow, 300, 60);
  const label = document.createElement('span'); label.textContent = 'On the gradient'; label.style.color = 'rgb(250,250,250)'; place(label, 100, 20); glow.append(label);
  document.body.append(card, glow);
  install();
  const reply = (await inspect())!;
  expect(reply.light).toEqual([{ at: 'App.tsx:30', what: 'section', width: 600, height: 300 }]);
  expect(reply.contrast).toEqual([]);
  expect(reply.theme).toBe('dark');
}, 10000);

it('finds near-white dividers in dark mode, and none in light mode', async () => {
  const list = document.createElement('ul'); place(list, 600, 120);
  const row = document.createElement('li'); row.textContent = 'Groceries'; row.setAttribute('data-hyper-at', 'App.tsx:18'); place(row, 600, 40);
  const quiet = document.createElement('li'); quiet.textContent = 'Rent'; place(quiet, 600, 40);
  const none = document.createElement('li'); none.textContent = 'Gym'; place(none, 600, 40);
  const rule = document.createElement('hr'); rule.setAttribute('data-hyper-at', 'App.tsx:30'); place(rule, 600, 1);
  list.append(row, quiet, none); document.body.append(list, rule);
  styles(new Map<Element, Partial<CSSStyleDeclaration>>([
    [row, { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'oklch(0.928 0.012 75)' }],
    [quiet, { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'oklch(0.3 0.012 75)' }],
    [none, { borderTopWidth: '1px', borderTopStyle: 'none', borderTopColor: 'rgb(255, 255, 255)' }],
    [rule, { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'rgb(240, 240, 240)' }],
  ]));
  install();
  expect((await inspect())!.lines).toEqual([]);
  document.documentElement.setAttribute('data-theme', 'dark');
  expect((await inspect({ type: 'hyper-theatre-inspect', channel, id: 'i2' }))!.lines).toEqual([{ at: 'App.tsx:18', what: 'li "Groceries"' }, { at: 'App.tsx:30', what: 'hr' }]);
}, 10000);

it('does not count content faded to opacity 0 as visible', async () => {
  const stage = document.createElement('main'); place(stage, 600, 400);
  const title = document.createElement('h1'); title.textContent = 'Habits'; place(title, 200, 40);
  const art = document.createElement('canvas'); place(art, 200, 200);
  stage.append(title, art); document.body.append(stage);
  const faded = new Map<Element, Partial<CSSStyleDeclaration>>([[stage, { opacity: '0' }]]);
  styles(faded);
  install();
  expect(await inspect()).toMatchObject({ text: 0, media: 0 });
  faded.set(stage, { opacity: '0.6' });
  const reply = (await inspect({ type: 'hyper-theatre-inspect', channel, id: 'i2' }))!;
  expect(reply).toMatchObject({ text: 6, media: 1 });
}, 10000);

it('finds visible text after more than 200 transparent text nodes', async () => {
  const hidden = document.createElement('div'); place(hidden, 600, 400);
  for (let index = 0; index < 250; index++) hidden.append(place(Object.assign(document.createElement('p'), { textContent: 'Row ' + index }), 200, 20));
  const title = document.createElement('h1'); title.textContent = 'Habits'; place(title, 200, 40);
  document.body.append(hidden, title);
  styles(new Map<Element, Partial<CSSStyleDeclaration>>([[hidden, { opacity: '0' }]]));
  install();
  expect(await inspect()).toMatchObject({ text: 6 });
}, 10000);

it('reports console.error calls made by the app', async () => {
  install();
  vi.spyOn(console, 'log');
  console.error('Each child in a list should have a unique key');
  const reply = (await inspect())!;
  expect(reply.console).toEqual(['Each child in a list should have a unique key']);
}, 10000);
