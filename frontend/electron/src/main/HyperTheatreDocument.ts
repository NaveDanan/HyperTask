import type { HyperAppCode } from '@shared/HyperAppCode';
import { hyperAppServedMethods } from '@shared/HyperAppCapabilities/HyperAppCapabilityIndex';
import { hyperAppClient } from '@shared/HyperAppKit';
import { hyperAppCsp, hyperAppNonce } from '@shared/HyperAppSandbox';
import { HYPER_THEATRE_DEFAULT_WORLD, type HyperTheatreBoot, type HyperTheatreCompiled, type HyperTheatreFontId } from '@shared/HyperTheatre/HyperTheatreContract';
import { HYPER_THEATRE_WORLD, hyperTheatreThemeCss } from '@shared/HyperTheatre/HyperTheatreWorlds';
import { HYPER_THEATRE_FONTS } from './HyperTheatreGenerated/HyperTheatreFonts';
import { HYPER_THEATRE_RUNTIME, HYPER_THEATRE_RUNTIME_CSS } from './HyperTheatreGenerated/HyperTheatreRuntime';
import { hyperTheatreCompile } from './HyperTheatreCompile';

export interface HyperTheatreDocumentOptions {
  channel: string;
  hostOrigin: string;
  locale: string;
  theme: 'light' | 'dark';
  /** Reuse an earlier compile of the same app; compiled on demand when absent. */
  compiled?: HyperTheatreCompiled;
  /** Serialized rehearsal probe script, inlined before `__hyperMount()`. */
  probe?: string;
}

/** Inline script text: a `</script` or `<!--` inside model code can never end or re-mode the element. */
export const hyperTheatreScriptText = (text: string) => text.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
/** Inline style text: `<\/style` is the same CSS (an escaped slash) but cannot close the element. */
const styleText = (text: string) => text.replace(/<\/(style)/gi, '<\\/$1');
/** JSON as a JavaScript literal with every `<` escaped. */
const literal = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
const attribute = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The page itself sits on the world canvas, so an app outside <Stage> (or a slow mount) never shows a default white or grey page. */
const PAGE_BASE = '@layer base{html{background-color:var(--hy-bg);color:var(--hy-ink)}}';
const FAILED_TITLE = { he: 'האפליקציה לא נטענה', 'en-US': 'This app could not start' } as const;

/**
 * Host-authored HTML for a version 3 app (docs/HYPER_THEATRE.md section 7). The model never
 * contributes markup: its code arrives as escaped script text and its CSS as escaped style text.
 */
export async function hyperTheatreDocument(app: HyperAppCode, options: HyperTheatreDocumentOptions): Promise<string> {
  if (app.version !== 3) throw new Error('hyperTheatreDocument needs a version 3 app.');
  const compiled = options.compiled ?? await hyperTheatreCompile(app);
  const world = app.world && Object.hasOwn(HYPER_THEATRE_WORLD, app.world) ? app.world : HYPER_THEATRE_DEFAULT_WORLD;
  const look = HYPER_THEATRE_WORLD[world];
  const locale: HyperTheatreBoot['locale'] = options.locale.startsWith('he') ? 'he' : 'en-US';
  const theme = options.theme === 'dark' ? 'dark' : 'light';
  const nonce = hyperAppNonce(options.channel);
  const script = (text: string) => `<script nonce="${nonce}">${hyperTheatreScriptText(text)}</script>`;

  // The world's two families; Fraunces falls back to Frank for Hebrew, so Frank comes along.
  const families = new Set<HyperTheatreFontId>([look.fonts.display, look.fonts.body]);
  if (families.has('fraunces')) families.add('frank');
  const fonts = [...families].map(family => HYPER_THEATRE_FONTS[family] ?? '').join('\n');

  const boot: HyperTheatreBoot = {
    meta: { name: app.name, subtitle: app.subtitle, world }, channel: options.channel, hostOrigin: options.hostOrigin, locale, keys: compiled.keys, icons: compiled.icons,
  };
  const modules = compiled.modules.map(module => script(`__hyperDefine(${literal(module.path)},function(require,module,exports){${module.code}\n});\n//# sourceURL=hyper-app://code/${module.path}`));
  if (!compiled.modules.some(module => module.path === 'App.tsx')) modules.unshift(script(failedApp(compiled, options.channel, locale)));
  modules.push(...failedModules(app, compiled).map(script));

  return '<!doctype html>'
    + `<html lang="${attribute(locale)}" dir="${locale === 'he' ? 'rtl' : 'ltr'}" data-theme="${theme}" data-world="${attribute(world)}">`
    + '<head><meta charset="utf-8">'
    + `<meta http-equiv="Content-Security-Policy" content="${attribute(hyperAppCsp(nonce))}">`
    + '<meta name="referrer" content="no-referrer">'
    + `<style>@layer theme, base, components, utilities;\n${styleText(fonts)}</style>`
    + `<style id="hyper-theme">${styleText(hyperTheatreThemeCss(world, app.hue))}\n${PAGE_BASE}</style>`
    + `<style id="hyper-app-css">${styleText(compiled.css)}</style>`
    + `<style id="hyper-runtime-css">@layer components {\n${styleText(HYPER_THEATRE_RUNTIME_CSS)}\n}</style>`
    + '</head><body><div id="hyper-root"></div>'
    + script(HYPER_THEATRE_RUNTIME)
    + script(`(${hyperAppClient.toString()})(${literal(options.channel)},${literal(options.hostOrigin)},undefined,false,${literal(hyperAppServedMethods())});__hyperBoot(${literal(boot)});`)
    + modules.join('')
    + (options.probe ? script(options.probe) : '')
    + script('__hyperMount();')
    + '</body></html>';
}

/**
 * Any other file that did not compile is left out of `modules`; define it as a module that throws its
 * first error instead, so the runtime draws its slot and reports what is wrong with that file (not that
 * the file is missing). The throw sits on the error's own line, so the report points at it.
 */
function failedModules(app: HyperAppCode, compiled: HyperTheatreCompiled): string[] {
  const defined = new Set(compiled.modules.map(module => module.path));
  const failed = new Map<string, HyperTheatreCompiled['diagnostics'][number]>();
  for (const item of compiled.diagnostics) {
    if (item.severity !== 'error' || item.file === 'App.tsx' || defined.has(item.file) || failed.has(item.file)) continue;
    if (Object.hasOwn(app.files, item.file) && /\.(?:tsx|ts|json)$/.test(item.file)) failed.set(item.file, item);
  }
  return [...failed].map(([path, item]) => {
    const line = Math.max(1, Math.min(5000, Math.floor(item.line) || 1));
    return `__hyperDefine(${literal(path)},function(){${'\n'.repeat(line - 1)}throw new Error(${literal(`did not compile: ${item.message}`.slice(0, 400))});`
      + `\n});\n//# sourceURL=hyper-app://code/${path}`;
  });
}

/**
 * App.tsx did not compile: define it as a card that shows the first diagnostic and reports it to
 * the host once, so the studio can offer "Fix it". Self-contained; uses only React from the runtime.
 */
function failedApp(compiled: HyperTheatreCompiled, channel: string, locale: HyperTheatreBoot['locale']): string {
  const first = compiled.diagnostics.find(item => item.file === 'App.tsx' && item.severity === 'error') ?? compiled.diagnostics.find(item => item.severity === 'error');
  const at = first ? `${first.file}:${first.line}`.slice(0, 160) : 'App.tsx:1';
  const message = (first ? `${at} ${first.message}` : 'App.tsx is missing.').slice(0, 500);
  return `__hyperDefine("App.tsx",function(require,module,exports){var R=require("react"),d=${literal({ at, message, title: FAILED_TITLE[locale] })};`
    + `try{parent.postMessage({type:"hyper-theatre-error",channel:${literal(channel)},message:d.message,at:d.at},"*")}catch(e){}`
    + 'exports.__esModule=true;exports.default=function(){return R.createElement("div",{role:"alert","data-hyper-at":d.at,'
    + 'style:{margin:"24px",padding:"20px",borderRadius:"var(--hy-radius)",border:"1px solid var(--hy-line)",background:"var(--hy-surface)",color:"var(--hy-ink)",font:"14px/1.5 var(--hy-font-body)"}},'
    + 'R.createElement("strong",{style:{display:"block",marginBlockEnd:"8px"}},d.title),'
    + 'R.createElement("pre",{dir:"ltr",style:{margin:0,whiteSpace:"pre-wrap",color:"var(--hy-muted)",font:"12px/1.5 ui-monospace,monospace"}},d.message))};'
    + '\n});\n//# sourceURL=hyper-app://code/App.tsx';
}
