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

it('skips the kit\'s own styling but still reports what the app set on kit elements', async () => {
  document.documentElement.setAttribute('data-theme', 'dark');
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 720 });
  // The app's compiled stylesheet. happy-dom drops @layer blocks and cannot match inside :where(), so the utilities sit
  // unlayered and dark: is written as a descendant selector here; the Electron
  // suite (HyperTheatreCheckSuite) covers the real layered output and the skipped theme and base layers.
  const sheet = document.createElement('style'); sheet.id = 'hyper-app-css';
  sheet.textContent = `@layer theme, base, components, utilities;
@layer base { *, button { border-width: 0; border-style: solid; padding: 0; background-color: transparent; font-size: 100%; color: inherit; } }
  .pale { background-color: #fafafa; }
  .divided > :not(:last-child) { border-top-width: 1px; border-top-style: solid; border-top-color: #fff; }
  [data-theme=dark] .night { background-color: #fafafa; }
  .tight { block-size: 16px; }
  .nine { font-size: 9px; }
  .faint { color: #eee; }
  .ringed { box-shadow: 0 0 0 2px red; outline-style: none; }
  .small { font-size: 0.875rem; line-height: 1.25rem; text-align: center; }
@media (min-width: 99999px) { .later { background-color: #fafafa; } }
.hy-card.outlined { border: 4px solid #fff; }`;
  document.head.append(sheet);
  const make = (tag: string, at: string, classes: string, width: number, height: number, text = '') => {
    const element = document.createElement(tag); element.className = classes; element.setAttribute('data-hyper-at', at); if (text) element.textContent = text; return place(element, width, height);
  };
  // As the kit draws them (none reported): a light primary button, an ink-ruled hero, a 22px checkbox, kit text on a
  // selection pill, kit text reached through plain host wrappers, motion's leftover inline values, a ring and radius,
  // size and alignment on a kit wrapper, and a utility whose media query does not apply.
  const primary = make('button', 'App.tsx:1', 'hy-button hy-button--primary', 400, 80, 'New entry');
  const hero = make('header', 'App.tsx:2', 'hy-hero', 600, 120);
  const box = make('button', 'App.tsx:3', 'hy-checkbox', 22, 22); box.setAttribute('role', 'checkbox');
  const segments = make('div', 'App.tsx:4', 'hy-segmented', 300, 36); const segment = make('span', 'App.tsx:4', 'hy-segment__label', 60, 20, 'week'); segments.append(segment);
  const wrapper = document.createElement('div'); place(wrapper, 600, 40); const tab = make('span', 'App.tsx:5', 'hy-tab__label', 60, 20, 'Today'); wrapper.append(tab);
  const settled = make('div', 'App.tsx:6', 'hy-reveal', 300, 36); settled.setAttribute('style', 'opacity: 1; filter: blur(0px); transform: translateY(0px)');
  const settledLabel = make('span', 'App.tsx:6', 'hy-tab__label', 60, 20, 'Later'); settled.append(settledLabel);
  const ringed = make('header', 'App.tsx:7', 'hy-hero ringed', 600, 120); ringed.setAttribute('style', 'border-radius: 4px');
  const stack = make('div', 'App.tsx:8', 'hy-stack small', 300, 40); const stackLabel = make('span', 'App.tsx:8', 'hy-segment__label', 60, 20, 'month'); stack.append(stackLabel);
  const later = make('button', 'App.tsx:9', 'hy-button later', 400, 80, 'Wide only');
  // What the app set on kit elements (all reported): utilities, a dark variant, a divide-* parent, App.css on a kit
  // class, inline styles, logical size and scale.
  const painted = make('button', 'App.tsx:11', 'hy-button pale', 400, 80, 'Save');
  const night = make('button', 'App.tsx:12', 'hy-button night', 400, 80, 'Night');
  const list = make('div', 'App.tsx:13', 'hy-stack divided', 600, 90); const row = make('div', 'App.tsx:14', 'hy-row', 600, 40, 'Rent'); list.append(row, make('div', 'App.tsx:14', 'hy-row', 600, 40, 'Food'));
  const outlined = make('div', 'App.tsx:15', 'hy-card outlined', 300, 120);
  const ruled = make('header', 'App.tsx:16', 'hy-hero', 600, 120); ruled.setAttribute('style', 'border-bottom: 2px solid #fff');
  const squashed = make('button', 'App.tsx:17', 'hy-switch tight', 44, 16);
  const scaled = make('button', 'App.tsx:18', 'hy-button', 40, 20, 'Half'); scaled.setAttribute('style', 'transform: scale(0.5)');
  const nine = make('span', 'App.tsx:19', 'hy-badge nine', 40, 12, 'tiny');
  const pale = make('span', 'App.tsx:20', 'hy-badge faint', 60, 20, 'Pale');
  const card = make('div', 'App.tsx:21', 'hy-card', 300, 60); const own = make('p', 'App.tsx:22', '', 200, 20, 'Mine'); card.append(own);
  // Plain app targets on each side of the 24px minimum.
  const ok = make('button', 'App.tsx:31', 'rounded', 25, 25, 'A'); const tiny = make('button', 'App.tsx:32', 'rounded', 23, 23, 'B');
  document.body.append(primary, hero, box, segments, wrapper, settled, ringed, stack, later, painted, night, list, outlined, ruled, squashed, scaled, nine, pale, card, ok, tiny);
  const white = 'rgb(250, 250, 250)', ink = 'rgb(20, 20, 20)', line = { borderBottomWidth: '2px', borderBottomStyle: 'solid', borderBottomColor: white };
  const surface = { backgroundColor: white, color: ink };
  styles(new Map<Element, Partial<CSSStyleDeclaration>>([
    [document.body, { backgroundColor: ink }],
    [primary, surface], [hero, line], [segments, { backgroundColor: white }], [segment, { color: white }], [tab, { color: 'rgb(30, 30, 30)' }],
    [settled, { backgroundColor: white }], [settledLabel, { color: white }], [ringed, line], [stack, { backgroundColor: white }], [stackLabel, { color: white }], [later, surface],
    [painted, surface], [night, surface], [row, { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: white }],
    [outlined, { borderTopWidth: '4px', borderTopStyle: 'solid', borderTopColor: white }], [ruled, line],
    [nine, { fontSize: '9px', color: ink, backgroundColor: white }], [pale, { color: 'rgb(238, 238, 238)', backgroundColor: white }],
    [card, { backgroundColor: white }], [own, { color: 'rgb(245, 245, 245)' }],
  ]));
  install();
  const reply = (await inspect())!;
  const ats = (spots: { at?: string }[]) => spots.map(spot => spot.at).sort();
  expect(ats(reply.light)).toEqual(['App.tsx:11', 'App.tsx:12']);
  expect(ats(reply.lines)).toEqual(['App.tsx:14', 'App.tsx:15', 'App.tsx:16']);
  expect(ats(reply.targets)).toEqual(['App.tsx:17', 'App.tsx:18', 'App.tsx:32']);
  expect(ats(reply.tiny)).toEqual(['App.tsx:19']);
  expect(ats(reply.contrast)).toEqual(['App.tsx:20', 'App.tsx:22']);
  sheet.remove();
}, 10000);

it('follows what the app set around kit elements: wrapper colours, one border edge, a scaled label, inherited tiny text', async () => {
  document.documentElement.setAttribute('data-theme', 'dark');
  const sheet = document.createElement('style'); sheet.id = 'hyper-app-css';
  sheet.textContent = `.flex { display: flex; }
#panel { background-color: #fff; }
.no-top { border-top-width: 0px; }
.half { transform: scale(0.5); }
.eight { font-size: 8px; }`;
  document.head.append(sheet);
  const make = (tag: string, at: string, classes: string, width: number, height: number, text = '') => {
    const element = document.createElement(tag); element.className = classes; element.setAttribute('data-hyper-at', at); if (text) element.textContent = text; return place(element, width, height);
  };
  // Not reported: kit text on a kit tab through a layout-only wrapper, the kit's bottom rule under border-t-0.
  const tabs = make('div', 'App.tsx:1', 'hy-tabs', 300, 36), flex = make('div', 'App.tsx:1', 'flex', 300, 36), today = make('span', 'App.tsx:1', 'hy-tab__label', 60, 20, 'Today');
  tabs.append(flex); flex.append(today);
  const hero = make('header', 'App.tsx:3', 'hy-hero no-top', 600, 120);
  // Reported: kit text on a background the app set on a plain wrapper, a switch inside a label the app scaled,
  // and a kit row whose 8px comes from the app's stack.
  const panel = place(Object.assign(document.createElement('div'), { id: 'panel' }), 300, 60), ghost = make('span', 'App.tsx:2', 'hy-button__label', 60, 20, 'Ghost');
  panel.append(ghost);
  const field = make('label', 'App.tsx:4', 'hy-switch-field half', 100, 20), toggle = make('button', 'App.tsx:4', 'hy-switch', 22, 13); toggle.setAttribute('role', 'switch');
  field.append(toggle);
  const stack = make('div', 'App.tsx:5', 'hy-stack eight', 300, 40), row = make('div', 'App.tsx:6', 'hy-row', 300, 20, 'Due today');
  stack.append(row);
  document.body.append(tabs, hero, panel, field, stack);
  const white = 'rgb(250, 250, 250)', ink = 'rgb(20, 20, 20)';
  styles(new Map<Element, Partial<CSSStyleDeclaration>>([
    [document.body, { backgroundColor: ink }],
    [tabs, { backgroundColor: white }], [today, { color: white }],
    [hero, { borderBottomWidth: '2px', borderBottomStyle: 'solid', borderBottomColor: white }],
    [panel, { backgroundColor: white }], [ghost, { color: 'rgb(245, 245, 245)' }],
    [stack, { fontSize: '8px' }], [row, { fontSize: '8px', color: 'rgb(230, 230, 230)' }],
  ]));
  install();
  const reply = (await inspect())!;
  const ats = (spots: { at?: string }[]) => spots.map(spot => spot.at).sort();
  expect(ats(reply.contrast)).toEqual(['App.tsx:2']);
  expect(reply.lines).toEqual([]);
  expect(ats(reply.targets)).toEqual(['App.tsx:4']);
  expect(ats(reply.tiny)).toEqual(['App.tsx:6']);
  sheet.remove();
}, 10000);

it('counts a scale or font size the app set on body against kit elements', async () => {
  const sheet = document.createElement('style'); sheet.id = 'hyper-app-css';
  sheet.textContent = 'body { transform: scale(0.5); font-size: 8px; }';
  document.head.append(sheet);
  const toggle = place(document.createElement('button'), 22, 13); toggle.className = 'hy-switch'; toggle.setAttribute('role', 'switch'); toggle.setAttribute('data-hyper-at', 'App.tsx:1');
  const row = place(Object.assign(document.createElement('div'), { className: 'hy-row', textContent: 'Due today' }), 300, 20); row.setAttribute('data-hyper-at', 'App.tsx:2');
  document.body.append(toggle, row);
  styles(new Map<Element, Partial<CSSStyleDeclaration>>([[document.body, { fontSize: '8px' }], [row, { fontSize: '8px' }]]));
  install();
  const reply = (await inspect())!;
  expect(reply.targets.map(spot => spot.at)).toEqual(['App.tsx:1']);
  expect(reply.tiny.map(spot => spot.at)).toEqual(['App.tsx:2']);
  sheet.remove();
}, 10000);

it('reads a <style> the app renders and a root font size it set, but not the host theme or kit sheets', async () => {
  document.documentElement.setAttribute('data-theme', 'dark');
  const host = Object.assign(document.createElement('style'), { id: 'hyper-runtime-css', textContent: '.hy-button { background-color: #fafafa; }' });
  const app = Object.assign(document.createElement('style'), { textContent: 'html { font-size: 8px; } .bad { background-color: #fafafa; }' });
  document.head.append(host);
  const kitButton = place(Object.assign(document.createElement('button'), { className: 'hy-button', textContent: 'Kit' }), 400, 80); kitButton.setAttribute('data-hyper-at', 'App.tsx:1');
  const bad = place(Object.assign(document.createElement('button'), { className: 'hy-button bad', textContent: 'Save' }), 400, 80); bad.setAttribute('data-hyper-at', 'App.tsx:2');
  const label = place(Object.assign(document.createElement('span'), { className: 'hy-badge', textContent: 'rem text' }), 60, 12); label.setAttribute('data-hyper-at', 'App.tsx:3');
  document.body.append(app, kitButton, bad, label);
  const white = 'rgb(250, 250, 250)', ink = 'rgb(20, 20, 20)';
  styles(new Map<Element, Partial<CSSStyleDeclaration>>([[document.body, { backgroundColor: ink }], [kitButton, { backgroundColor: white, color: ink, fontSize: '15px' }], [bad, { backgroundColor: white, color: ink, fontSize: '15px' }],
    [label, { fontSize: '7.5px', color: white }]]));
  install();
  const reply = (await inspect())!;
  expect(reply.light.map(spot => spot.at)).toEqual(['App.tsx:2']);
  expect(reply.tiny.map(spot => spot.at)).toEqual(['App.tsx:3']);
  host.remove();
}, 10000);

it('counts an inherited colour, a retuned kit variable and an all reset the app set', async () => {
  const sheet = document.createElement('style'); sheet.id = 'hyper-app-css';
  sheet.textContent = '.pale-text { color: #fff; } .bad { --hy-card-bg: #fff; }';
  document.head.append(sheet);
  const make = (tag: string, at: string, classes: string, width: number, height: number, text = '') => {
    const element = document.createElement(tag); element.className = classes; element.setAttribute('data-hyper-at', at); if (text) element.textContent = text; return place(element, width, height);
  };
  // White text set on a stack, inherited through a kit card onto a kit row's text.
  const stack = make('div', 'App.tsx:1', 'hy-stack pale-text', 600, 200), card = make('div', 'App.tsx:2', 'hy-card', 600, 120), row = make('div', 'App.tsx:3', 'hy-row', 600, 40, 'Rent');
  stack.append(card); card.append(row);
  // A kit card whose own background variable the app retuned, and a kit button reset with all: unset.
  const retuned = make('div', 'App.tsx:4', 'hy-card bad', 600, 120);
  const reset = make('button', 'App.tsx:5', 'hy-button', 30, 14, 'X'); reset.setAttribute('style', 'all: unset');
  document.body.append(stack, retuned, reset);
  const white = 'rgb(255, 255, 255)';
  styles(new Map<Element, Partial<CSSStyleDeclaration>>([[document.body, { backgroundColor: 'rgb(20, 20, 20)' }],
    [stack, { color: white }], [card, { color: white, backgroundColor: white }], [row, { color: white }], [retuned, { backgroundColor: white }]]));
  document.documentElement.setAttribute('data-theme', 'dark');
  install();
  const reply = (await inspect())!;
  expect(reply.contrast.map(spot => spot.at)).toEqual(['App.tsx:3']);
  expect(reply.light.map(spot => spot.at)).toEqual(['App.tsx:4']);
  expect(reply.targets.map(spot => spot.at)).toEqual(['App.tsx:5']);
  sheet.remove();
}, 10000);

it('reports console.error calls made by the app', async () => {
  install();
  vi.spyOn(console, 'log');
  console.error('Each child in a list should have a unique key');
  const reply = (await inspect())!;
  expect(reply.console).toEqual(['Each child in a list should have a unique key']);
}, 10000);

it('measures overflow from the visible edge of a right-to-left page, whose scrollbar sits on the left', async () => {
  const html = document.documentElement;
  html.setAttribute('dir', 'rtl'); html.style.direction = 'rtl';
  Object.defineProperty(html, 'clientWidth', { configurable: true, value: 380 });
  Object.defineProperty(html, 'scrollWidth', { configurable: true, value: 400 });
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  try {
    // The hero fills the visible area (x 10 to 390) exactly; the line inside it runs 20px past the left edge.
    const hero = place(document.createElement('header'), 380, 120, 10) as HTMLElement; hero.setAttribute('data-hyper-at', 'App.tsx:4');
    hero.style.overflowX = 'visible'; // happy-dom computes an empty overflow-x, which the probe reads as clipping
    const line = place(Object.assign(document.createElement('div'), { textContent: 'יומן אימונים' }), 320, 24, -10); line.setAttribute('data-hyper-at', 'App.tsx:5');
    hero.append(line); document.body.append(hero);
    install();
    const reply = await inspect();
    expect(reply!.overflow).toEqual({ width: 400, culprits: [{ at: 'App.tsx:5', what: 'div "יומן אימונים"', width: 320, past: 20 }] });
  } finally {
    html.removeAttribute('dir'); html.style.direction = '';
    for (const key of ['clientWidth', 'scrollWidth']) delete (html as unknown as Record<string, unknown>)[key];
    delete (window as unknown as Record<string, unknown>).innerWidth;
  }
}, 10000);

it('names the innermost element whose unwrapped text spills past the edge when no box does', async () => {
  const html = document.documentElement;
  html.setAttribute('dir', 'rtl'); html.style.direction = 'rtl';
  const size = (element: Element, scroll: number, client: number) => { for (const [key, value] of [['scrollWidth', scroll], ['clientWidth', client]] as const) Object.defineProperty(element, key, { configurable: true, value }); };
  size(html, 460, 380);
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  try {
    // The column and the line both fit (x 10 to 390, x 26 to 374); the line's text runs out to x -54, 64px past the left edge.
    const column = place(document.createElement('main'), 380, 600, 10) as HTMLElement; size(column, 460, 380);
    const line = place(Object.assign(document.createElement('div'), { textContent: 'אימון כוח מלא לכל הגוף' }), 348, 24, 26) as HTMLElement; size(line, 428, 348);
    line.setAttribute('data-hyper-at', 'App.tsx:8');
    for (const element of [column, line]) { element.style.overflowX = 'visible'; element.style.direction = 'rtl'; } // happy-dom computes neither
    column.append(line); document.body.append(column);
    install();
    const reply = await inspect();
    expect(reply!.overflow).toEqual({ width: 460, culprits: [{ at: 'App.tsx:8', what: 'div "אימון כוח מלא לכל הגוף"', width: 348, past: 64, spill: true }] });
  } finally {
    html.removeAttribute('dir'); html.style.direction = '';
    for (const key of ['clientWidth', 'scrollWidth']) delete (html as unknown as Record<string, unknown>)[key];
    delete (window as unknown as Record<string, unknown>).innerWidth;
  }
}, 10000);
