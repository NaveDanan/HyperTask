import type { HyperTheatreReport } from '@shared/HyperTheatre/HyperTheatreContract';

/** One element the probe points at: `at` is the nearest `data-hyper-at` ("App.tsx:31"). */
export interface HyperTheatreProbeSpot { at?: string; what: string }
/** Reply to `{type:'hyper-theatre-inspect', channel, id}` (docs/HYPER_THEATRE.md section 11). */
export interface HyperTheatreInspection {
  type: 'hyper-theatre-inspection'; channel: string; id: string;
  /** False when the DOM kept changing for the whole 2 s cap. */
  settled: boolean;
  /** `__hyperReport()`, or null when the runtime never defined it or it threw. */
  report: HyperTheatreReport | null;
  theme: string; width: number; height: number;
  /** Visible text characters, and visible canvas/svg/img/video of at least 48 px a side. */
  text: number; media: number;
  /** Set when the page scrolls sideways; culprits are the outermost elements past the edge. */
  /** `past`: how far the element (or, with `spill`, its content such as unwrapped text) reaches beyond the visible edge. */
  overflow: { width: number; culprits: (HyperTheatreProbeSpot & { width: number; past: number; spill?: true })[] } | null;
  contrast: (HyperTheatreProbeSpot & { ratio: number })[];
  /** Large near-white surfaces; only measured when the document theme is dark. */
  light: (HyperTheatreProbeSpot & { width: number; height: number })[];
  /** Near-white borders and dividers (`divide-gray-200` and friends); only measured in dark. */
  lines: HyperTheatreProbeSpot[];
  targets: (HyperTheatreProbeSpot & { width: number; height: number })[];
  tiny: (HyperTheatreProbeSpot & { size: number })[];
  console: string[];
  /** The probe itself failed while measuring; the other fields hold what it had. */
  error?: string;
}

/**
 * In-frame rehearsal probe. Self-contained: it is serialized with toString() and inlined by the
 * document, so it must not reference imports or outer scope.
 */
export function hyperTheatreProbe(channel: string, hostOrigin: string): void {
  const root = window as any;
  if (root.__hyperTheatreProbe) return;
  root.__hyperTheatreProbe = true;
  let changed = performance.now(), moved = changed;
  try {
    // Structure (nodes, text) and motion (inline styles that motion/react writes each frame) apart:
    // only motion may be cut short, so an endless animation never holds the settle open for long.
    new MutationObserver(records => {
      const now = performance.now();
      for (const record of records) if (record.type === 'attributes') moved = now; else changed = now;
    }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['style'] });
  } catch { /* settle falls back to its time cap */ }
  const consoleErrors: string[] = [];
  try {
    const original = console.error;
    console.error = function (...args: unknown[]) {
      if (consoleErrors.length < 5) consoleErrors.push(args.map(arg => arg instanceof Error ? arg.message : typeof arg === 'string' ? arg : (() => { try { return JSON.stringify(arg); } catch { return String(arg); } })()).join(' ').slice(0, 300));
      return original.apply(console, args as []);
    };
  } catch { /* console is optional */ }
  const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  /** A finite CSS or Web Animations animation still playing (entrances); endless ones do not count. */
  const animating = () => {
    try { return document.getAnimations().some(animation => animation.playState === 'running' && Number.isFinite(Number(animation.effect?.getComputedTiming().endTime))); } catch { return false; }
  };
  /**
   * Settled = 300 ms without structural changes, fonts loaded, no bridge call pending, and entrance
   * motion finished (200 ms without inline-style writes and no finite animation running). Motion is
   * waited for at most 2 s, the whole settle at most 3 s; measurements and screenshots then show the
   * page at rest rather than half faded in.
   */
  const settle = async () => {
    const start = performance.now();
    while (performance.now() - start < 3000) {
      const now = performance.now(), fonts = !document.fonts || document.fonts.status === 'loaded';
      const still = (now - moved >= 200 && !animating()) || now - start >= 2000;
      if (fonts && !root.__hyperPendingCalls && now - changed >= 300 && still) return true;
      await pause(40);
    }
    return false;
  };

  // Colours: computed styles in Chromium keep oklch/oklab/color(srgb); convert to gamma sRGB 0..1.
  type Rgba = [number, number, number, number];
  const unit = (value: string, scale: number) => value === 'none' || !value ? 0 : value.endsWith('%') ? parseFloat(value) / 100 * scale : parseFloat(value);
  const gamma = (x: number) => { const c = Math.min(1, Math.max(0, x)); return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055; };
  const linear = (x: number) => x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  const parse = (value: string): Rgba | null => {
    const text = String(value || '').trim().toLowerCase();
    if (text === 'transparent' || !text) return [0, 0, 0, 0];
    const match = /^(rgba?|oklch|oklab|color)\(([^()]*)\)$/.exec(text);
    if (!match) return null;
    let body = match[2].replace(/,/g, ' '), alpha = 1;
    const slash = body.indexOf('/');
    if (slash >= 0) { alpha = unit(body.slice(slash + 1).trim(), 1); body = body.slice(0, slash); }
    let parts = body.trim().split(/\s+/);
    const kind = match[1];
    if (kind === 'rgb' || kind === 'rgba') {
      if (parts.length === 4) alpha = unit(parts[3], 1);
      return [unit(parts[0], 255) / 255, unit(parts[1], 255) / 255, unit(parts[2], 255) / 255, alpha];
    }
    if (kind === 'color') {
      if (parts[0] !== 'srgb') return null;
      parts = parts.slice(1);
      return [unit(parts[0], 1), unit(parts[1], 1), unit(parts[2], 1), alpha];
    }
    const l = unit(parts[0], 1);
    let a = unit(parts[1], 0.4), b = unit(parts[2], 0.4);
    if (kind === 'oklch') { const hue = unit(parts[2], 1) * Math.PI / 180; b = a * Math.sin(hue); a = a * Math.cos(hue); }
    const l3 = Math.pow(l + 0.3963377774 * a + 0.2158037573 * b, 3), m3 = Math.pow(l - 0.1055613458 * a - 0.0638541728 * b, 3), s3 = Math.pow(l - 0.0894841775 * a - 1.2914855480 * b, 3);
    return [gamma(4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3), gamma(-1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3), gamma(-0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3), alpha];
  };
  const over = (top: Rgba, bottom: Rgba): Rgba => [top[0] * top[3] + bottom[0] * (1 - top[3]), top[1] * top[3] + bottom[1] * (1 - top[3]), top[2] * top[3] + bottom[2] * (1 - top[3]), 1];
  const luminance = (c: Rgba) => 0.2126 * linear(c[0]) + 0.7152 * linear(c[1]) + 0.0722 * linear(c[2]);

  const at = (element: Element) => element.closest('[data-hyper-at]')?.getAttribute('data-hyper-at') || undefined;
  const words = (value: string | null | undefined, max = 40) => { const text = String(value || '').replace(/\s+/g, ' ').trim(); return text.length > max ? text.slice(0, max - 1) + '…' : text; };
  const what = (element: Element) => {
    const name = words(element.getAttribute('aria-label') || (element as HTMLElement).innerText || element.getAttribute('title') || (element as HTMLInputElement).value || '');
    return element.tagName.toLowerCase() + (name ? ` "${name}"` : '');
  };
  const shown = (element: Element, min = 0) => {
    const rect = element.getBoundingClientRect(), css = getComputedStyle(element);
    return rect.width > min && rect.height > min && css.display !== 'none' && css.visibility !== 'hidden' && !element.closest('[hidden]');
  };
  // Kit styling: an element the SDK drew (hy-* classes) keeps the kit's look for a property unless the app
  // set that property on it, through its stylesheet (utilities, including divide-* on a parent, and its own
  // CSS) or an inline style. Findings there are the kit's or the world's design, which the app's code cannot
  // fix, so they are not reported.
  const LONGHANDS = {
    background: /^background-(?:color|image)$/,
    border: /^border-(?:.+-)?(?:width|style|color)$/,
    size: /^(?:(?:min-|max-)?(?:width|height|inline-size|block-size)|padding(?:-.+)?|font-size|line-height|zoom|scale|transform)$/,
    color: /^(?:color|background-(?:color|image)|opacity|filter|mix-blend-mode)$/,
  } as const;
  /** Inline values the kit's motion leaves once an entrance ends; they change nothing measured. */
  const inert = (name: string, value: string) => (name === 'opacity' && parseFloat(value) === 1)
    || (name === 'filter' && /^(?:none|blur\(0(?:px)?\))$/.test(value.trim())) || (name === 'transform' && !/scale|matrix/.test(value));
  /**
   * Style rules the app wrote: its compiled stylesheet (Tailwind's theme, preflight and property defaults left out) and
   * any <style> it renders. The host's theme and kit sheets and motion's own layout rules are not the app's. Nested rules
   * keep their resolved selector; media that do not apply are skipped.
   */
  let appRules: { selector: string; names: string[] }[] | undefined; // read once per inspection (media queries change with the viewport)
  let retunedSeen = new Map<Element, boolean>();
  const rules = () => {
    if (appRules) return appRules;
    const found: { selector: string; names: string[] }[] = [];
    const own = (rule: any) => { const names: string[] = []; for (let index = 0; rule.style && index < rule.style.length; index++) names.push(rule.style[index]); return names; };
    const walk = (list: ArrayLike<any>, parent = '') => {
      for (const rule of Array.from(list)) {
        if (typeof rule.selectorText === 'string') {
          const text: string = rule.selectorText;
          const selector = !parent ? text : text.includes('&') ? text.replace(/&/g, `:is(${parent})`) : `:is(${parent}) ${text}`;
          if (!selector.includes('data-motion-pop-id')) found.push({ selector, names: own(rule) });
          if (rule.cssRules?.length) walk(rule.cssRules, selector);
        } else if (rule.style && parent) found.push({ selector: parent, names: own(rule) }); // declarations nested after a rule
        else if (!rule.cssRules) continue;
        else if (/^@layer\b/.test(rule.cssText)) { if (!/^(?:theme|base|properties)$/.test(rule.name)) walk(rule.cssRules, parent); }
        else if (rule.media) { if (matchMedia(rule.media.mediaText).matches) walk(rule.cssRules, parent); }
        else if (!/^@keyframes\b/.test(rule.cssText)) walk(rule.cssRules, parent);
      }
    };
    for (const style of Array.from(document.querySelectorAll('style'))) {
      if (/^(?:hyper-theme|hyper-runtime-css|hyper-tokens|motion-view)$/.test(style.id)) continue;
      try { walk(style.sheet?.cssRules ?? []); } catch { /* an unreadable sheet */ }
    }
    return appRules = found;
  };
  /** The app set a property matching `pattern` on this element: inline, or through a rule in its stylesheet. */
  /** The app set a property matching `pattern` (or reset everything with `all`) on this element: inline, or through a rule. */
  const appSets = (element: Element, pattern: RegExp) => {
    const style = (element as HTMLElement).style, hit = (name: string) => name === 'all' || pattern.test(name);
    for (let index = 0; style && index < style.length; index++) if (hit(style[index]) && !inert(style[index], style.getPropertyValue(style[index]))) return true;
    return rules().some(rule => rule.names.some(hit) && (() => { try { return element.matches(rule.selector); } catch { return false; } })());
  };
  /**
   * The kit's own variables (--hy-*), which inherit, overridden by a rule in the app's CSS on this element or above it.
   * Inline ones are left out: the kit sets those itself (an accent on a checkbox, say).
   */
  const retuned = (element: Element | null): boolean => {
    if (!element) return false;
    let known = retunedSeen.get(element);
    if (known === undefined) retunedSeen.set(element, known = rules().some(rule => rule.names.some(name => name.startsWith('--hy-'))
      && (() => { try { return element.matches(rule.selector); } catch { return false; } })()) || retuned(element.parentElement));
    return known;
  };
  const kit = (element: Element, pattern: RegExp) => Array.from(element.classList).some(name => name.startsWith('hy-')) && !appSets(element, pattern) && !retuned(element);
  /** One border edge, by its physical or logical name (a horizontal page; inline-start is the right edge when right to left). */
  const edge = (side: 'top' | 'right' | 'bottom' | 'left', rtl: boolean) => {
    const logical = { top: 'block-start', bottom: 'block-end', left: rtl ? 'inline-end' : 'inline-start', right: rtl ? 'inline-start' : 'inline-end' }[side];
    return new RegExp(`^border-(?:${side}|${logical})-(?:width|style|color)$`);
  };
  /** Effective opacity (the element and all its ancestors) above 5%. */
  const opaque = (element: Element) => {
    let alpha = 1;
    for (let node: Element | null = element; node && alpha > 0.05; node = node.parentElement) { const value = parseFloat(getComputedStyle(node).opacity); if (value >= 0) alpha *= value; }
    return alpha > 0.05;
  };
  const contrast = (element: Element): number | null => {
    const fg = parse(getComputedStyle(element).color);
    if (!fg || fg[3] < 0.1) return null;
    const layers: Rgba[] = [];
    let fade = 1, owned = true;
    // The colour itself may come down from an ancestor the app styled (text-white on a stack around a kit card).
    const color = getComputedStyle(element).color;
    for (let node = element.parentElement; owned && node && getComputedStyle(node).color === color; node = node.parentElement) owned = !appSets(node, /^color$/);
    for (let node: Element | null = element; node; node = node.parentElement) {
      const css = getComputedStyle(node);
      // The text must be the kit's, and nothing up to its surface may have a colour the app set (layout classes are fine).
      owned &&= node === element ? kit(node, LONGHANDS.color) : !appSets(node, LONGHANDS.color);
      if (css.backgroundImage && css.backgroundImage !== 'none') return null;
      const bg = parse(css.backgroundColor);
      if (!bg) return null;
      if (bg[3] >= 0.99) {
        // Kit text on a kit surface: the kit's colours (and layers the walk cannot see, such as a selection pill).
        if (owned) return null;
        let base: Rgba = bg;
        for (let index = layers.length - 1; index >= 0; index--) base = over(layers[index], base);
        const text = over([fg[0], fg[1], fg[2], fg[3] * fade], base);
        const [hi, lo] = [luminance(text), luminance(base)].sort((x, y) => y - x);
        return (hi + 0.05) / (lo + 0.05);
      }
      const opacity = parseFloat(css.opacity);
      if (opacity < 0.98) {
        // An inline opacity is usually a motion value mid-flight; measuring it would be noise.
        if (/opacity/.test(node.getAttribute('style') || '')) return null;
        fade *= opacity;
      }
      if (bg[3] > 0.01) layers.push(bg);
    }
    return null;
  };

  const measure = () => {
    appRules = undefined; retunedSeen = new Map();
    const body = document.body, html = document.documentElement;
    const width = html.clientWidth || innerWidth, height = innerHeight;
    const dark = html.getAttribute('data-theme') === 'dark';
    const elements = body ? Array.from(body.querySelectorAll('*')).slice(0, 4000) : [];
    const texts: { element: Element; value: string }[] = [];
    if (body) {
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      // Only text the person can see; an entrance stuck at opacity 0 leaves a blank page, not content.
      let visited = 0;
      for (let node = walker.nextNode(); node && texts.length < 200 && visited++ < 4000; node = walker.nextNode()) {
        const value = (node.textContent || '').trim(), element = node.parentElement;
        if (!value || !element || element.closest('script,style,noscript,template,svg') || !shown(element, 1) || !opaque(element)) continue;
        texts.push({ element, value });
      }
    }
    const media = elements.filter(element => element.matches('canvas,svg,img,video') && !element.closest('[aria-hidden=true]') &&
      getComputedStyle(element).position !== 'fixed' && (() => { const rect = element.getBoundingClientRect(); return rect.width >= 48 && rect.height >= 48; })() && shown(element) && opaque(element)).length;

    let overflow: HyperTheatreInspection['overflow'] = null;
    if (html.scrollWidth > width + 1) {
      // In a right-to-left page Chromium draws the vertical scrollbar on the left, so the visible area starts after it.
      const start = getComputedStyle(html).direction === 'rtl' ? innerWidth - width : 0;
      const beyond = (element: Element) => { const rect = element.getBoundingClientRect(); return rect.width > 1 ? Math.max(rect.right - start - width, start - rect.left) : 0; };
      const past = (element: Element) => beyond(element) > 1;
      const clipped = (element: Element) => {
        for (let node = element.parentElement; node && node !== body; node = node.parentElement) if (getComputedStyle(node).overflowX !== 'visible') return true;
        return false;
      };
      const culprits: NonNullable<HyperTheatreInspection['overflow']>['culprits'] = [];
      for (const element of elements) {
        if (culprits.length >= 3) break;
        if (!past(element) || (element.parentElement && element.parentElement !== body && past(element.parentElement))) continue;
        if (getComputedStyle(element).position === 'fixed' || clipped(element) || !shown(element)) continue;
        culprits.push({ at: at(element), what: what(element), width: Math.round(element.getBoundingClientRect().width), past: Math.round(beyond(element)) });
      }
      // No box runs past the edge: name the innermost element whose own content spills out (unwrapped text, say).
      if (!culprits.length) {
        const reach = (element: Element) => {
          const box = element as HTMLElement, css = getComputedStyle(element);
          if (!(box.scrollWidth > box.clientWidth + 1) || css.overflowX !== 'visible') return 0;
          const rect = element.getBoundingClientRect();
          // scrollWidth covers the padding box, so measure from inside the border.
          return css.direction === 'rtl' ? start - (rect.right - (parseFloat(css.borderRightWidth) || 0) - box.scrollWidth)
            : rect.left + (parseFloat(css.borderLeftWidth) || 0) + box.scrollWidth - start - width;
        };
        const spills = elements.map(element => [element, reach(element)] as const).filter(([element, far]) => far > 1 && shown(element) && !clipped(element));
        for (const [element, far] of spills) {
          if (culprits.length >= 3) break;
          if (spills.some(([other]) => other !== element && element.contains(other))) continue;
          culprits.push({ at: at(element), what: what(element), width: Math.round(element.getBoundingClientRect().width), past: Math.round(far), spill: true });
        }
      }
      overflow = { width: html.scrollWidth, culprits };
    }

    const low: HyperTheatreInspection['contrast'] = [];
    for (const { element, value } of texts.slice(0, 80)) {
      if (low.length >= 5) break;
      if (element.closest(':disabled,[aria-disabled=true]')) continue;
      const ratio = contrast(element);
      if (ratio !== null && ratio < 3 && !low.some(item => item.at && item.at === at(element))) low.push({ at: at(element), what: `"${words(value)}"`, ratio: Math.round(ratio * 10) / 10 });
    }

    const light: HyperTheatreInspection['light'] = [], lines: HyperTheatreInspection['lines'] = [];
    if (dark) {
      const flagged: Element[] = [];
      for (const element of elements) {
        if (light.length >= 3) break;
        if (element.matches('img,video,canvas,svg') || flagged.some(item => item.contains(element))) continue;
        const bg = parse(getComputedStyle(element).backgroundColor);
        if (!bg || bg[3] < 0.9 || luminance(bg) < 0.6) continue;
        const rect = element.getBoundingClientRect();
        if (Math.min(rect.width, rect.height) < 32 || rect.width * rect.height < 0.04 * width * height || !shown(element) || kit(element, LONGHANDS.background)) continue;
        flagged.push(element);
        light.push({ at: at(element), what: what(element), width: Math.round(rect.width), height: Math.round(rect.height) });
      }
      // Dividers and borders: a raw `divide-gray-200` keeps its light colour in dark mode.
      for (const element of elements) {
        if (lines.length >= 3) break;
        const css = getComputedStyle(element) as unknown as Record<string, string>;
        const bright = (['Top', 'Right', 'Bottom', 'Left'] as const).filter(side => {
          if (!(parseFloat(css[`border${side}Width`]) >= 1) || /^(?:none|hidden)$/.test(css[`border${side}Style`])) return false;
          const color = parse(css[`border${side}Color`]);
          return !!color && color[3] >= 0.5 && luminance(color) >= 0.6;
        });
        const rtl = css.direction === 'rtl';
        // Only an edge the app styled counts: border-t-0 on a kit hero leaves its bottom rule the kit's.
        if (!bright.length || bright.every(side => kit(element, edge(side.toLowerCase() as 'top', rtl))) || !shown(element) || lines.some(item => item.at && item.at === at(element))) continue;
        lines.push({ at: at(element), what: what(element) });
      }
    }

    const targets: HyperTheatreInspection['targets'] = [];
    for (const element of elements) {
      if (targets.length >= 8) break;
      if (!element.matches('button,a[href],input:not([type=hidden]):not([type=range]),select,textarea,summary,[role=button],[role=tab],[role=switch],[role=checkbox],[role=radio],[role=menuitem]')) continue;
      if (element.matches(':disabled,[aria-disabled=true]') || element.closest('[aria-hidden=true],[inert]') || !shown(element)) continue;
      if (element.matches('a') && getComputedStyle(element).display === 'inline') continue;
      let rect = element.getBoundingClientRect();
      const label = element.matches('input[type=checkbox],input[type=radio]') ? element.closest('label') : null;
      if (label) rect = label.getBoundingClientRect();
      // WCAG 2.2 target size minimum (2.5.8): 24 x 24 CSS px. A scale the app put on a wrapper (the kit puts
      // className on a switch's label) shrinks the kit's target too.
      if (Math.min(rect.width, rect.height) >= 24) continue;
      // The kit sizes in rem, so a root font size the app set shrinks it as well.
      let scaled = appSets(html, /^font-size$/);
      for (let node = element.parentElement; node && !scaled; node = node.parentElement) scaled = appSets(node, /^(?:zoom|scale|transform)$/);
      if (!scaled && kit(element, LONGHANDS.size)) continue;
      targets.push({ at: at(element), what: what(element), width: Math.round(rect.width * 10) / 10, height: Math.round(rect.height * 10) / 10 });
    }

    const tiny: HyperTheatreInspection['tiny'] = [];
    for (const { element, value } of texts) {
      if (tiny.length >= 5) break;
      const size = parseFloat(getComputedStyle(element).fontSize);
      if (!(size > 0 && size < 10.5) || tiny.some(item => item.at && item.at === at(element))) continue;
      // Follow the size up while it is inherited: a text-[8px] on a stack is the app's even inside a kit row.
      let owned = Array.from(element.classList).some(name => name.startsWith('hy-')) && !appSets(html, /^font-size$/);
      for (let node: Element | null = element; owned && node && parseFloat(getComputedStyle(node).fontSize) === size; node = node.parentElement) owned = !appSets(node, /^(?:font-size|zoom)$/);
      if (!owned) tiny.push({ at: at(element), what: `"${words(value)}"`, size: Math.round(size * 10) / 10 });
    }
    const text = texts.reduce((sum, item) => sum + item.value.length, 0);
    return { theme: html.getAttribute('data-theme') || 'light', width, height, text, media, overflow, contrast: low, light, lines, targets, tiny };
  };
  const report = () => {
    try {
      const value = typeof root.__hyperReport === 'function' ? root.__hyperReport() : null;
      return value ? JSON.parse(JSON.stringify(value)) : null;
    } catch { return null; }
  };

  addEventListener('message', async event => {
    const message = event.data;
    if (event.source !== parent || event.origin !== hostOrigin || !message || message.type !== 'hyper-theatre-inspect' || message.channel !== channel) return;
    const empty = { theme: '', width: innerWidth, height: innerHeight, text: 0, media: 0, overflow: null, contrast: [], light: [], lines: [], targets: [], tiny: [] };
    let reply: Record<string, unknown>;
    try {
      const settled = await settle();
      reply = { ...measure(), settled, report: report() };
    } catch (error) {
      reply = { ...empty, settled: true, report: report(), error: String(error).slice(0, 300) };
    }
    parent.postMessage({ ...reply, type: 'hyper-theatre-inspection', channel, id: String(message.id), console: consoleErrors.slice() }, '*');
  });
}

/** The probe as a script body for `hyperTheatreDocument({probe})`. */
export function hyperTheatreProbeScript(channel: string, hostOrigin: string): string {
  const literal = (value: string) => JSON.stringify(value).replaceAll('<', '\\u003c');
  return `(${hyperTheatreProbe.toString()})(${literal(channel)},${literal(hostOrigin)});`;
}
