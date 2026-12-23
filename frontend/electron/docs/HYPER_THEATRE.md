# HyperTheatre: implementation specification

Root for all paths: `frontend/electron`. The model writes the play; HyperTask is the theatre. A person describes an app, a self-hosted model writes React/TSX, and the host owns art direction, type, motion, data, sandbox, rehearsal and publishing.

## 0. What ships

1. **Opening night**: seconds after the model starts, the preview shows a title card in the app's own world.
2. **Assembly on stage**: each finished file replaces a shimmering slot.
3. **Worlds**: 8 art-directed looks (colour, Hebrew and Latin type, radius, living backdrop, spring). Switch world or hue with no model call.
4. **Data weather**: `<Stage mood={0..1}>` lets real records drive the backdrop.
5. **Point and fix**: click an element in the preview, say what to change.
6. **Fix it**: a runtime error in a running app becomes a one-click repair request.
7. **Rehearsal**: the host clicks through the app with generated data, repairs it, and keeps the best take.
8. **Premiere apps** that open with no model: image studio, invoice desk, habit garden, focus room.

Apps are meant to be full applications, not widgets. The capability platform that gives them files, a database, documents and more is section 15.

Widget DSL, code v1 and kit v2 apps keep their current runtime, builder and data. No Hyper Bot or HyperAgent module is edited.

## 1. Facts verified on Electron 44.10.2 (do not redesign around them)

- A `sandbox="allow-scripts"` frame never fires form `submit` events (click, Enter, requestSubmit, method=dialog). A shim is mandatory (section 8.4).
- A CSP string alone does not stop WebRTC UDP; the `Connection-Allowlist: ()` response header does.
- That header on a page that embeds the frame by URL BLOCKS the iframe load. Put it only on `hyper-app://sandbox/*` responses, and on a checker host page that uses `srcdoc` (safe, verified).
- `localStorage` throws `SecurityError` in the frame; `Object.defineProperty(window,'localStorage',...)` works. The frame is a secure context, `crypto.randomUUID` and WebGL work, `confirm()` returns false.
- `@babel/standalone` 8.1.9 and `tailwindcss` compile(), bundled into a main-process build, work. React 19 + ReactDOM + motion 15 prebuilt as one IIFE is about 470 KB with no `eval`, `new Function` or `</script`.
- `capturePage()` on a `show:false` window returns real pixels.
- `HyperAppInteractionCheck.bind()` only finds an `about:srcdoc` child frame.
- electron-vite externalizes only `dependencies`; devDependencies are bundled.
- Babel 8 removed the `isTSX`/`allExtensions` options; the `filename` must end in `.tsx` for JSX.

## 2. Dependencies

Add to `devDependencies`, exact pins: `@babel/standalone@8.1.9`, `motion@15.0.3`, `@fontsource-variable/heebo`, `@fontsource-variable/rubik`, `@fontsource-variable/frank-ruhl-libre`, `@fontsource-variable/fraunces` (5.3.x). Use the existing react, react-dom, tailwindcss, lucide-react, culori. No native packages, no electron-builder changes. No GSAP, tldraw, esbuild, three or ECharts.

## 3. Saved format: hyper-app-code version 3

In `src/shared/HyperAppCode.ts` keep ONE `z.strictObject`, add `.superRefine`:

- `version`: 1 | 2 | 3.
- New optional fields, allowed only when version is 3: `world` (enum of world ids), `hue` (int 0..359), `schema` (`Record<key, Record<field,'text'|'number'|'date'|'boolean'|'list'>>`). Readers treat a missing `world` as `'paper'`.
- Record keys use a new `HyperAppFilePath` (the current regex plus `tsx|ts`). Keep `HyperAppCodePath` unchanged (the classic tools use it).
- v1/v2: require `index.html`, reject tsx/ts and the new fields. v3: require `App.tsx`, allow only tsx, ts, css, json, txt. Limits stay 32 files, 1 MB.
- `hyperParseAppCode` calls `hyperAppKitManifest` only when version is not 3.
- Add `hyperIsTheatreSource(source: string): boolean` (parses JSON, `version === 3`, never throws).

The record schema, localStorage keys, IndexedDB attachments, `data.hyperCodeStorage` and its 512 KB quota do not change. Older builds report v3 apps as unreadable without deleting them (accepted).

## 4. Modules

| Area | Modules |
|---|---|
| Format and contracts | `src/shared/HyperAppCode.ts`, `src/shared/HyperApps.ts`, `src/shared/HyperTheatre/{HyperTheatreContract,HyperTheatreManifest,HyperTheatreMessages,HyperTheatreWorlds}.ts` |
| Compiler and serving | `src/main/{HyperTheatreCompile,HyperTheatreDocument}.ts`, `src/main/HyperAppSandboxHost.ts`, `src/shared/HyperAppSandbox.ts` |
| Runtime and SDK | `src/renderer/features/hyper-theatre/runtime/**`, `scripts/HyperTheatreAssets.mjs`, `src/main/HyperTheatreGenerated/**` (committed output) |
| Examples | `src/shared/HyperTheatre/showcase/**` |
| Director | `src/main/{HyperTheatreProtocol,HyperTheatrePrompts,HyperTheatreDirector}.ts`, `src/main/HyperAppsIpc.ts` |
| Rehearsal | `src/main/{HyperTheatreCheck,HyperTheatreProbe}.ts` |
| Studio | `src/renderer/features/hyper-theatre/*`, `src/renderer/features/hyper-apps/**`, `HyperApps` i18n catalogs |

Renderer app code never imports from `runtime/`.

## 5. Contracts

```ts
// shared/HyperTheatre/HyperTheatreContract.ts
export const HYPER_THEATRE_WORLDS = ['paper','midnight','garden','arcade','sunroom','ink','blueprint','aurora'] as const;
export type HyperTheatreWorldId = typeof HYPER_THEATRE_WORLDS[number];
export type HyperTheatreFontId = 'heebo'|'rubik'|'frank'|'fraunces';
export type HyperTheatreFieldType = 'text'|'number'|'date'|'boolean'|'list';
export type HyperTheatreSchema = Record<string, Record<string, HyperTheatreFieldType>>;
export type HyperTheatreIconNode = [string, Record<string,string>][];
export interface HyperTheatreDiagnostic { code:'syntax'|'import'|'export'|'css'; file:string; line:number; message:string; severity:'error'|'warning' }
export interface HyperTheatreCompiled { ok:boolean; modules:{path:string;code:string}[]; css:string; icons:Record<string,HyperTheatreIconNode>; keys:string[]; diagnostics:HyperTheatreDiagnostic[] }
export type HyperTheatreFindingCode = 'compile'|'runtime-error'|'unhandled-rejection'|'crash'|'missing-module'|'missing-component'|'empty-render'|'data-lost'|'dropped-key'|'csp-violation'|'native-dialog'|'timeout'|'overflow-x'|'contrast'|'light-in-dark'|'small-target'|'tiny-text'|'console-error';
export interface HyperTheatreFinding { code:HyperTheatreFindingCode; detail:string; at?:string /* "App.tsx:31" */ }
export interface HyperTheatreCheckResult { blocking:HyperTheatreFinding[]; warnings:HyperTheatreFinding[]; schema:HyperTheatreSchema; shots:{id:'light'|'narrow';dataUrl:string}[] }
export type HyperTheatreChecker = (app:HyperAppCode, compiled:HyperTheatreCompiled, signal:AbortSignal) => Promise<HyperTheatreCheckResult>;
export interface HyperTheatreBoot { meta:{name:string;subtitle:string;world:HyperTheatreWorldId}; channel:string; hostOrigin:string; locale:'he'|'en-US'; keys:string[]; icons:Record<string,HyperTheatreIconNode> }
export interface HyperTheatreReport { errors:HyperTheatreFinding[]; schema:HyperTheatreSchema; ready:boolean }
export const HYPER_THEATRE_PLACEHOLDER = "import { Opening } from 'hyper';\nexport default function App() { return <Opening />; }\n";
```

`HyperTheatreManifest.ts` exports `HYPER_THEATRE_MANIFEST: {name:string; signature:string}[]`, exactly the list in 8.2. It drives the prompt, the compiler's "did you mean" and a runtime test.

`HyperTheatreMessages.ts`: zod schemas plus `hyperTheatreMessage(event, frameWindow, channel)` (accept only that window, origin `'null'`, same channel):
- host to frame: `{type:'hyper-theatre-pick', channel, on:boolean}`
- frame to host: `{type:'hyper-theatre-ready', channel}`, `{type:'hyper-theatre-picked', channel, at<=160, tag<=40, text<=120}`, `{type:'hyper-theatre-error', channel, message<=500, at?<=160}` (at most 5 per load).

`HyperApps.ts`: `HyperAppRequest` gains `focus?: {at:string; tag:string; text:string}` and `errors?: string[]` (max 5, 500 chars each). The IPC zod schema carries them.

Signatures between modules:
```ts
// compiler and serving
hyperTheatreCompile(app: HyperAppCode): Promise<HyperTheatreCompiled>
hyperTheatreDocument(app, o:{channel; hostOrigin; locale:string; theme:'light'|'dark'; compiled?:HyperTheatreCompiled; probe?:string}): Promise<string>
HYPER_THEATRE_WORLD: Record<HyperTheatreWorldId, {name:{en;he}; fonts:{display:HyperTheatreFontId;body:HyperTheatreFontId}; radius:number; backdrop; spring:{stiffness;damping}; neutralHue; neutralChroma; accentHue; accentChroma}>
hyperTheatreTokens(world, mode, hue?): Record<`--hy-${string}`, string>
hyperTheatreThemeCss(world, hue?): string   // :root[data-theme=light] and [data-theme=dark] blocks
// generated assets
HYPER_THEATRE_RUNTIME: string; HYPER_THEATRE_RUNTIME_CSS: string
HYPER_THEATRE_FONTS: Record<HyperTheatreFontId,string /* @font-face rules */>
HYPER_THEATRE_ICONS: Record<string /* kebab */, HyperTheatreIconNode>
// examples
hyperTheatreShowcase(id:'studio'|'invoice'|'habits'|'focus', locale:'he'|'en-US'): string   // v3 source
// director
buildHyperTheatre(input, progress:HyperAppProgress, signal, engine:HyperBotsEngine, checker?:HyperTheatreChecker, options?:{model?:HyperAgentModel; events?(e:HyperAgentEvent):void}): Promise<HyperAppBuildResult>
hyperTheatreRoute(previous?:string): boolean
// rehearsal
hyperTheatreChecker(locale, o?:{uploads?; assets?; viewport?}): HyperTheatreChecker
hyperTheatreProbe(channel, hostOrigin): void   // self-contained, serialized
```

Runtime globals (between the document and the runtime): `__hyperBoot(boot)`, `__hyperDefine(path, (require, module, exports)=>void)`, `__hyperMount(): Promise<void>`, `__hyperReport(): HyperTheatreReport`.

## 6. Compiler

Lazy import: `const mod = await import('@babel/standalone'); const Babel = mod.transform ? mod : mod.default;`

Per ts/tsx file:
```ts
Babel.transform(code, { filename:'/'+path, retainLines:true, comments:false, babelrc:false, configFile:false, sourceType:'module',
  presets:['typescript', ['react',{runtime:'automatic',development:false}]],
  plugins:[hyperPlugin(path, collect), 'transform-modules-commonjs'] })
```
`.json` becomes `module.exports = JSON.parse(<validated JSON as a string>)`, so keys such as `__proto__` stay data. A file that fails is omitted from `modules` and adds a `syntax` diagnostic with Babel's line and code frame.

`hyperPlugin`:
1. Add `data-hyper-at="path:line"` to every JSX element except Fragment / React.Fragment.
2. Collect string-literal first arguments of `useCollection` and `useStored` into `keys` (skip keys starting `_`).
3. Allowed specifiers: `hyper`, `react`, `motion/react`, `framer-motion`, `lucide-react`, relative paths, relative `.css`. Anything else is an `import` error naming the allowed ones. A relative import that resolves to no file (try X, X.tsx, X.ts, X.json, X/index.tsx) is an `import` error.
4. A named import from `hyper` not in the manifest is an `export` error with the closest name.
5. Icons: collect `lucide-react` named imports, plus any string literal that exactly matches an icon name. Return each under the requested name; unknown imports get the closest icon by edit distance. Named re-exports from `lucide-react` count as imports; `export * from 'lucide-react'` is an `export` error, since icons are made by name on demand.
6. Class fixes on every StringLiteral and TemplateElement, token by token, keeping variant prefixes:
   - `ml/mr/pl/pr-X` to `ms/me/ps/pe-X`, where X matches `^(\d[\d./]*|px|auto|\[.+\])$`;
   - `text-left/right` to `text-start/end`; `rounded-l/r` to `rounded-s/e`; `border-l/r` to `border-s/e` (keep suffixes);
   - `left/right-X` to `start/end-X` (X may also be `full`), only if that string has no `translate-x`;
   - only for tokens without `dark:`, where N = gray|slate|zinc|neutral|stone: `bg-white(/a)` to `bg-surface(/a)`; `bg-N-50` to `bg-bg`; `bg-N-100` to `bg-raised`; `text-black`, `text-N-(700|800|900|950)` to `text-ink`; `text-N-(500|600)` to `text-muted`; `border-N-(100|200|300)` to `border-line`;
   - if the previous rule changed something, drop `dark:` tokens in that string of the form `(bg|text|border)-(white|black|N-x)`.
7. `import()` is an `import` error: every file is loaded up front, so it points the model at a static import (or reports the package as not allowed).
8. `import x = require(...)` goes through the same specifier check; an import of inline types only is removed. Top-level `await`, `for await` and `import.meta` are `syntax` errors, since a CommonJS module cannot run them, and that file is left out of `modules`.
9. JSX pragma comments (`@jsx`, `@jsxFrag`, `@jsxImportSource`, `@jsxRuntime`) are removed before the React preset reads them; the host picks the JSX runtime.

The compiler reads no Babel or Tailwind configuration and no disk path derived from the app: `@babel/standalone` has no file system access, and Tailwind's `loadStylesheet` serves only the three bundled stylesheets while `loadModule` always fails.

CSS: `tailwindcss` `compile()` with `theme.css`, `preflight.css`, `utilities.css` imported `?raw` and served by `loadStylesheet`. Input:
```
@layer theme, base, components, utilities;
@import "tailwindcss/theme.css" layer(theme);
@import "tailwindcss/preflight.css" layer(base);
@import "tailwindcss/utilities.css" layer(utilities);
@custom-variant dark (&:where([data-theme=dark], [data-theme=dark] *));
@theme inline { ...mapping... }
```
Mapping: `--color-{bg,surface,raised,ink,muted,line,accent,accent-ink,accent-2,success,warning,danger}: var(--hy-...)`; `--color-{gray,slate,zinc,neutral,stone}-{50..950}: var(--hy-n-N)`; `--color-{blue,indigo}-{50..950}: var(--hy-a-N)`; `--font-sans` and `--font-body: var(--hy-font-body)`; `--font-display: var(--hy-font-display)`; `--radius-card: var(--hy-radius)`. Compiled CSS is world-independent.
Candidates: all ts/tsx sources after fixes, split on ``/[\s"'`;{}]+/`` (keeping `<` and `>` so arbitrary variants such as `[&>svg]:size-4` survive), plus the same split keeping single or double quotes (so `before:content-['*']` survives), trailing commas trimmed. Append app `.css` files with `@import`, `@tailwind`, `@config`, `@plugin`, `@source` and `@reference` directives removed (each up to its `;`); if that fails, drop them and add a `css` warning.

`ok` = no error diagnostics. LRU cache of 16 by sha256 of the files.

## 7. Document, serving, security

`hyperTheatreDocument` emits host-authored HTML only:

1. `<!doctype html><html lang dir data-theme data-world>`.
2. Head: charset; CSP meta `hyperAppCsp(nonce)` (nonce = channel without dashes); referrer no-referrer; `<style>` font faces (only the world's two families); theme CSS; compiled CSS; runtime CSS (all inside `@layer components`).
3. Body `<div id="hyper-root"></div>`, then nonce scripts in order:
   a. `HYPER_THEATRE_RUNTIME`
   b. `(hyperAppClient.toString())(channel, hostOrigin); __hyperBoot(boot)`
   c. one script per module: `__hyperDefine("path",function(require,module,exports){<code>` + `\n});\n//# sourceURL=hyper-app://code/path` (no newline before `<code>`, so line numbers match)
   d. `probe`, if given
   e. `__hyperMount()`
In all inlined code replace `</script` with `<\/script` and `<!--` with `<\!--`; escape `<` in JSON literals. If `App.tsx` failed to compile, the runtime shows an error card and posts `hyper-theatre-error` with the first diagnostic.

`HyperAppSandboxHost.ts`: `openSandbox` picks `await hyperTheatreDocument` for version 3, else `hyperAppSandboxDocument`. Store the nonce with each page. Every sandbox response, all versions, adds `Content-Security-Policy: hyperAppCsp(nonce)` and `Connection-Allowlist: ()`. No other page gets the second header.

`HyperAppSandbox.ts`: replace `html.replace(/<head>/, ...)` with parse5 node insertion at the start of the parsed `head` element. Test `<head data-x="1">` and `<!-- <head> -->`.

Security rules:
- `sandbox="allow-scripts"` and the CSP string are unchanged. The bridge (version 1, ten methods) is unchanged. This format and runtime add no host capability; section 15 does.
- First runtime statements delete `RTCPeerConnection`, `webkitRTCPeerConnection`, `WebTransport` (defence in depth; the header is the real block).
- No model HTML. Babel runs with no config files and no model plugins. The compiler reads no disk path derived from model input.
- SDK never uses `innerHTML` with app data.
- Saved user data is never sent to a model. Screenshots sent to a model come from the checker's generated fixtures only.

## 8. Runtime and SDK

Build: `scripts/HyperTheatreAssets.mjs` (model it on `HyperAppKitAssets.mjs`, with `--check` and a test) runs a Vite library IIFE build of `runtime/index.tsx` with `process.env.NODE_ENV="production"`, and writes runtime, CSS, font faces (latin + hebrew woff2 subsets with the packages' unicode-range; families HyperHeebo, HyperRubik, HyperFrank, HyperFraunces) and all lucide icon node data. Committed output.

### 8.1 Module linker and forgiveness
- `require`: `react`, `react/jsx-runtime` (wrapped), `motion/react` and `framer-motion`, `hyper`, `lucide-react` (Proxy: name to icon from boot), `*.css` to `{}`, relative paths with extension resolution.
- Unresolved relative module or a module that threw on load: a stub Proxy whose every export renders a shimmering slot; record `missing-module`.
- Wrapped `jsx`/`jsxs`: an undefined or null type renders a small "missing" chip and records `missing-component` with `data-hyper-at`.
- Error boundaries only at: root, `Card`, each Tabs panel, `Dialog`. Fallback is a small card; record `crash`. Do not wrap user components.
- Also assign SDK names and React hooks to `window` when the name is not already defined, so a forgotten import works.

### 8.2 `hyper` exports (the manifest)
Layout: `Stage({backdrop?:'aurora'|'mesh'|'grain'|'stars'|'waves'|'none', mood?:number, width?:'narrow'|'normal'|'wide'})`, `Hero({title,subtitle?,kicker?,actions?})`, `Tabs({tabs:{id,label,icon?,content}[], value?, onChange?(id)})`, `Card({title?,actions?,tone?:'plain'|'raised'|'accent'|'glass', ...div})`, `Stack({gap?})`, `Row({gap?,justify?:'start'|'center'|'between'|'end',wrap?})`, `Grid({min?:240,gap?})`, `Opening()`.
Controls: `Button({variant?:'primary'|'soft'|'ghost'|'danger', size?:'sm'|'md'|'lg', icon?:string, ...button})` (default `type="button"` outside a form), `Input({label?, ...input})` and `Textarea` (native `onChange` event), `Select({label?,value,options:(string|{value,label})[],onValueChange(v)})`, `Segmented({label?,value,options,onValueChange})`, `Switch`/`Checkbox({checked,onCheckedChange(b),label})`, `Slider({label,value,min,max,step?,onValueChange(n)})`, `Dialog({open,onOpenChange(b),title})` (native dialog).
Display: `Stat({label,value,delta?,icon?})`, `Badge({tone?:'neutral'|'accent'|'success'|'warning'|'danger'})`, `Progress({value,max?:100,label?})`, `Ring({value,max?:100,size?,label?})`, `CountUp({value,format?})`, `Empty({title,hint?,icon?,action?})`, `Icon({name,size?})`, `Reveal({delay?})`, `Chart({type:'bar'|'line'|'area'|'donut', data:{label,value}[], height?:220, label})` (own animated SVG, mirrored in RTL, hidden table fallback), `Canvas({height?:320, animate?:true, label, draw(ctx,{width,height,time,delta,colors,pointer:{x,y,down}}), onPointer?({x,y,type:'down'|'move'|'up'}), onKey?(key)})` with `colors` = bg, surface, ink, muted, accent, accent2, success, warning, danger (host handles pixel ratio, resize, pause when hidden, one frame under reduced motion, draw errors).
Data and helpers: `useCollection<T>(key, {fields?, seed?})`, `useStored<T>(key, initial)`, `useAttachments()` `{files,pick(),url(id,maxSize?),blob(id)}`, `saveFile(name,data)` (system Save dialog), `removeBackground(source)` (rejects until the host provides it, so apps catch it), `can {saveFile,removeBackground}` (live booleans; apps show a control that needs one only when it is true), `useProjectTasks()` `{linked,loading,tasks}`, `useNow(ms?)`, `toast(text,{undo?})`, `confirmAction(text):Promise<boolean>`, `celebrate()`, `play('tap'|'success'|'error'|'pop')`, `format.{number,currency(n,code?),percent(0..1),date,time,relative}`, `today()` (local YYYY-MM-DD), `locale {language,dir}`, `cn`, `motion`, `AnimatePresence`.

`motion/react` exposes the real library; wrap the tree in `MotionConfig reducedMotion="user"` with the world spring.

### 8.3 Data (bridge `window.hyper.storage`, stored in `hyperCodeStorage`)
- Before mounting, `__hyperMount` loads every `boot.keys` entry plus `_ls` and `_sound`, so first render has data. Other keys load lazily with `ready:false`.
- One shared store per key (`useSyncExternalStore`). Mutations before a key is loaded are queued and applied after load.
- Writes are optimistic, one in flight per key, latest value wins; a failed write shows a toast and keeps memory.
- Collection = array of objects with `id`, `createdAt`. API: `{items, ready, add(value):id, update(id, patch|fn), remove(id), clear()}`. `update` merges, so unknown fields survive. `remove` and `clear` show an Undo toast.
- A stored non-array under a collection key is copied to `_backup:<key>` before the first write.
- `seed` is written only when the key has never existed.
- `useStored` never writes its initial value.
- `localStorage`/`sessionStorage`: in-memory shim; localStorage persisted under `_ls`.
- `__hyperReport().schema` = declared `fields` per collection key.

### 8.4 Sandbox shims (mandatory)
- Submit: a window bubble-phase `click` listener: for an enabled submit button with a form, if not already `defaultPrevented`: `preventDefault()`; if `form.method==='dialog'` close the closest dialog with `returnValue=button.value`; if `noValidate` or `reportValidity()`, `form.dispatchEvent(new SubmitEvent('submit',{bubbles:true,cancelable:true,submitter}))`. A `keydown` Enter listener dispatches the same event for an input in a form with no submit button (skip when `isComposing`).
- `alert` shows a toast; `confirm` returns false, `prompt` null; both record `native-dialog`.
- Errors: window `error`, `unhandledrejection`, `securitypolicyviolation`, React `onUncaughtError`/`onCaughtError` go into the report and, up to 5, to the host.

### 8.5 Look and feel
Backdrop: one WebGL fragment shader per preset, half resolution, 30 fps, paused when hidden, one still frame under reduced motion, CSS gradient fallback; uniforms time, resolution, three world colours, `mood`. `Stage` default backdrop comes from the world. `play` uses WebAudio oscillators, only after a user gesture; once used, `Stage` shows a mute button saved in `_sound`. Logical CSS only. Pick mode: on `hyper-theatre-pick`, outline the hovered `[data-hyper-at]`, swallow the next click, post `picked`, leave pick mode. Accept host messages only from `parent` with origin `hostOrigin`. Post `ready` after mount.

## 9. Worlds

| id | en / he | accentH, C | neutralH, C | display / body | radius | backdrop | spring |
|---|---|---|---|---|---|---|---|
| paper | Paper / נייר | 40, .15 | 75, .012 | fraunces / heebo | 14 | grain | 220/26 |
| midnight | Midnight / חצות | 285, .17 | 270, .025 | heebo / heebo | 18 | aurora | 180/22 |
| garden | Garden / גן | 150, .13 | 130, .015 | frank / rubik | 20 | waves | 200/20 |
| arcade | Arcade / ארקייד | 340, .22 | 300, .020 | rubik / rubik | 8 | stars | 420/24 |
| sunroom | Sunroom / מרפסת | 65, .16 | 80, .018 | rubik / rubik | 24 | mesh | 260/22 |
| ink | Ink / דיו | 25, .20 | 0, .002 | frank / heebo | 4 | none | 300/32 |
| blueprint | Blueprint / שרטוט | 240, .16 | 240, .030 | heebo / heebo | 6 | grain | 380/34 |
| aurora | Aurora / זוהר | 190, .14 | 230, .020 | fraunces / rubik | 22 | aurora | 160/20 |

Fraunces stacks fall back to HyperFrank for Hebrew. `hue` replaces accentH.
OKLCH lightness. Light: bg .975, surface .995, raised .945, line .89, ink .22, muted .48, accent .55. Dark: bg .17, surface .215, raised .265, line .35, ink .95, muted .74, accent .75. Neutral ramp 50..950 L = .985 .967 .928 .872 .707 .551 .446 .373 .278 .21 .13. Accent ramp L = .97 .932 .882 .809 .707 .623 .546 .488 .424 .379 .282 with chroma = accentC × (.15 .3 .45 .65 .85 1 1 .95 .8 .65 .45). Ramps are identical in both modes (never flipped). accent2 = hue+60; success/warning/danger hues 150/80/25. accent-ink is the higher-contrast of L .99 and .15. Nudge L by .01 steps until: ink/bg and ink/surface >= 7, muted/bg >= 4.5, accent-ink/accent >= 4.5, accent/bg >= 3. A test sweeps every world, mode and hue in steps of 15. Gamut-map with culori.

## 10. Director

### 10.1 Routing
`hyperTheatreRoute(previous)`: no previous: `process.env.HYPER_APP_THEATRE !== '0'`; otherwise `hyperIsTheatreSource(previous)`. `HyperAppsIpc` calls `buildHyperTheatre` or the existing builder accordingly, on both channels (`build` returns `result.app` or throws). The existing IPC tests use `vi.stubEnv('HYPER_APP_THEATRE','0')`; add routing tests.

### 10.2 Model calls
No tools. `createHyperAgentModel(engine,{retry}).sample({model:input.transport.model, messages, tools:[], toolChoice:'none', maxOutputTokens:min(16000, limits.maxOutputTokens), reasoning:true, stream:true, timeoutMs:900000, onDelta})`. On every retry reset the streaming parser. Deltas only drive progress; the authoritative parse is of the final `message.content`. At most 7 calls (draft, one continuation, four repairs, one polish), 30 minutes total, abort via signal.

### 10.3 Output grammar
```
<app name="..." subtitle="..." icon="..." color="..." world="...">
<file path="App.tsx">
...
</file>
<file path="parts/Name.tsx">
...
</file>
</app>
```
Changes may instead use
```
<edit path="App.tsx">
<<<<<<< SEARCH
old lines
=======
new lines
>>>>>>> REPLACE
</edit>
```
Parser (pure, incremental plus final): closing tags on their own line; strip code fences around the reply or a block; either quote style; invalid icon/colour/world take defaults; name cut to 36; unsafe paths dropped. A reply with no blocks but one fenced tsx with a default export is `App.tsx`. Edit matching: exact unique, else unique match ignoring per-line leading/trailing space, else a diagnostic "send the whole file". An unclosed block marks the reply truncated and is discarded.

### 10.4 Prompts
System (byte-stable per language, for prefix caching): role; reply with blocks only; at most 6 files of at most 180 lines, `App.tsx` default export; allowed imports; the manifest; wrap in `<Stage>`; colour with `bg-bg bg-surface bg-raised text-ink text-muted bg-accent text-accent-ink border-line`, raw colours only inside Canvas or SVG art; logical classes; `dir="auto"` on user text; all UI text in the request language; persist with `useCollection` and declare `fields`; never use localStorage, network or external assets; never add rows in a mount effect; `seed` only for starter items the person asked for, no invented records; give each app one signature moment (motion, Canvas art or data mood); world list with one line each; one exemplar = the `habits` showcase in that language; the grammar.

User: a mode line, then `<hyper-app-input>` JSON (`request, language, recentRequests, linked, assets, textExtracts` (16k per file, tags neutralised)`, focus, errors`, `<` escaped), images as today via `hyperAppModelImage`. Revisions add each current file as `<current-file path>` blocks (escape only a literal `</current-file>`), framed as data. With `focus`: "The person pointed at <tag> 'text' at file:line. Change that."

Repair (fresh context each time): same system; request; current files; at most 8 findings as `n. file:line [code] detail` plus the source line. If the window cannot hold all files, send the files named in findings plus the other paths.

### 10.5 Loop
1. `previous` = parsed v3 source unless its `App.tsx` equals the placeholder (then it is a new app).
2. Emit `plan.updated` (Design, Write, Rehearse, Polish) scoped `{kind:'app-build',id}`.
3. Draft. When the `<app>` header is parsed on a new app, emit progress with a v3 source whose only file is the placeholder. At each closed file, compile; if `App.tsx` compiles, emit progress(source, false, 'edit', path).
4. Truncated: one continuation call: list complete files, ask for the rest as whole, smaller files.
5. Candidate: compile; compile errors become `compile` findings, else run the checker (`validate`). Add `dropped-key` for each key in (previous.schema keys ∪ compiled previous keys) missing from (compiled keys ∪ report schema keys).
6. score = blocking×1000 + warnings. Keep the candidate if score <= best, else discard it and continue from best.
7. Repair while best has blocking findings, or has warnings and no repair has run yet; max 4; stop early when a reply changes nothing.
8. Polish once if nothing blocks, `limits.vision`, and calls remain: attach the two screenshots, "reply OK or at most 3 edits"; accept only if nothing blocks and score <= best.
9. Publish: if nothing blocks, `app` = source with `schema` = previous schema merged with report schema, `canContinue:false`. Otherwise `app:null, draft, canContinue:true, incomplete:{reason:'guard', error: first finding}`. Cancel: 'cancelled'; deadline: 'time'; model failure: 'failed'. Never return a placeholder-only draft.

Keep the previous app's `world` and `hue` unless the reply's header sets them.

## 11. Rehearsal

Own hidden window following `HyperAppCheck` isolation (throwaway partition, requests limited to data/blob/about/hyper-app, permissions denied). Host page served with `Connection-Allowlist: ()`, app in `frame.srcdoc` from `hyperTheatreDocument(..., probe)`, mock bridge (context `writable:false`, no project; storage in memory; assets as today). Budget 45 s.

1. Light, pane size, empty: wait ready, inspect; collect schema. Load errors end the check here.
2. Light, fixtures (keep seeded data; else 3 rows per collection from field types, strings in the locale): `HyperAppInteractionCheck.open/bind/interact`, then snapshot, reload, `hyperAppStorageLost` for `data-lost`; capture `light`.
3. Dark, fixtures: inspect.
4. 390×844, fixtures: inspect; capture `narrow`.

Screenshots: resize to <=720 px wide, JPEG 75, data URL.
Probe: replies to `{type:'hyper-theatre-inspect',channel,id}` with `hyper-theatre-inspection`. Settle = 300 ms without childList/characterData changes, then entrance motion finished (200 ms without inline-style writes, no finite animation running; waited for at most 2 s, so an endless animation never blocks), cap 3 s. Report = `__hyperReport()` plus visible text length, horizontal overflow, contrast below 3:1 on solid backgrounds (first 80 text nodes), large near-white surfaces and near-white borders or dividers in dark, targets under 28 px, text under 11 px. The app frame cannot be stopped from navigating (Electron does not emit `will-frame-navigate` for it); the stage records such navigations, which never reach the network, as `csp-violation`.
Blocking: compile, runtime-error, unhandled-rejection, crash, missing-module, missing-component, empty-render, data-lost, dropped-key, csp-violation, native-dialog, timeout. Warnings: overflow-x, contrast, light-in-dark, small-target, tiny-text, console-error.

## 12. Studio

- `HyperAppsPage`: version 3 renders `HyperTheatreStage`, else the current runtimes. Construction-row regex also accepts `tsx|ts`.
- `HyperAppCodeRuntime`: add only `onFrame?(frame, channel)`; the bridge is unchanged.
- `HyperTheatreStage`: listens for theatre messages from that frame. While `writable` is false (streaming), double-buffer: mount the next runtime hidden and swap on `ready` or after 5 s, so the preview never flashes. When writable, use one instance.
- Toolbar (edit mode, not busy): 8 world swatches, hue slider, "Point" toggle. World/hue changes rewrite the source JSON and call `revise` with no request (undoable, saved by Save).
- Point: on `picked`, show a chip in the composer dock (`App.tsx:31 · button "Add"`, removable); send as `focus`.
- Fix it: on `error`, show a bar with the message and "Fix it"; it enters edit mode, prefills the composer, and sends `errors`. The person sees the text before sending.
- Clear `focus`/`errors` after a successful build.
- Data-loss guard: for any code app, `buildLocal` and the widget editor are disabled (today they can replace it with a widget app).
- Launcher: a "Premieres" section with the two showcase apps, opened through the existing template path.
- All new strings in both catalogs with aligned keys.

## 13. Showcase

- `studio`: image studio with looks and sliders, background removal (host model, with a by-colour fallback on a canvas), before/after compare and export.
- `invoice`: invoice desk with an editor beside a live A4 page, totals with tax, a paid-by-month chart and CSV export.
- `habits`: habit garden; each habit grows a plant in SVG from its completion days; `mood` = share done today; Tabs Today/Month; `celebrate` and `play` when all are done.
- `focus`: focus room; breathing Canvas ring timer, session log, weekly Chart.

Each exists in Hebrew and English, stored as `.txt` files imported `?raw`, each file at most 180 lines, using `seed` only for a few starter records. All compile with zero diagnostics and rehearse with zero blocking findings.

## 14. Acceptance

1. `npm run typecheck`, `npm test`, `npm run build` pass; `git diff` touches no `HyperBot*` or `HyperAgent*` file.
2. Unit tests: v1/v2 parsing unchanged; compiler fixes (including the translate exception), diagnostics, `data-hyper-at`; document escaping and no model HTML; head insertion; headers; parser tolerance and truncation; director with scripted model and fake checker (repair, best take, dropped key, continuation, cancel, routing); runtime happy-dom (no write before load, unknown fields kept, seed once, missing component, submit shim).
3. `node scripts/HyperTheatreSmoke.mjs` in real Electron, exit code 0:
   - 8 showcase variants: no blocking findings;
   - broken controls report their codes (syntax, runtime error, missing module, confirm, dropped key);
   - a scripted fake engine builds, repairs and revises an app end to end with the real checker;
   - a `<form onSubmit>` app saves a row by click and by Enter, and it survives reload;
   - through `registerHyperAppSandboxHost` (smoke preload, fake trusted registry): v1, kit v2 and v3 open with existing data; screenshots light, dark, he, 390 px saved under `.qa-check/theatre` and looked at;
   - a local UDP and TCP listener receives nothing from a v1 and a v3 app that try WebRTC;
   - world switch changes colours; pick mode returns `file:line`.
4. If an endpoint is configured, run a few `scripts/hyper-apps-eval/requests.json` prompts (with Hebrew and a revision) and record first-take render and publish rate. If none, say so; model quality is then unproven.

## 15. Capability platform

Beyond the document store above, apps get files, a database, documents and the abilities below, each shipped as a separate change. The sandbox never gains network, Node or file-path access: everything goes through the bridge to the host, which checks a per-app grant.

| Area | What an app can do | Consent |
|---|---|---|
| Files | pick, drop, keep, re-open, and save copies through the system Save dialog | the person's own action |
| Database | a private database per app, held by the main process (`node:sqlite`) | none (private to the app) |
| Documents | read and write Excel, Word and CSV; view, create and edit PDF | none |
| Background removal | on this computer, by a host-side model fetched once and verified by hash | none |
| AI | text, structured JSON and image input through the configured model | ask once per app |
| Reminders | schedule a notification while HyperTask is running | ask once per app |
| HyperTask data | read tasks, calendar, projects and contacts; write tasks and events | read: ask once per app; write: confirm each batch |
| Internet | fetch brokered by the main process | approve each host; the prompt says plainly when the app can also read data or files |

Grants belong to the app id, survive revisions, are listed and revocable in the app's access panel, and are removed with the app. The host draws the question above the frame, so an app cannot cover it.

Defaults:
- Files: 1 GB per file; 500 MB per app, 5 GB after one approval. Apps cannot save `.svg` or `.html` to the computer. App files and databases stay on this computer and are not synced or backed up. Deleting an app offers to save its files first.
- Preview and unsaved drafts: model calls and data reads need consent for that session; writes are simulated.
- Contacts expose name, work email, work phone, company, job title and department.
- AI budget per app: 30 calls per 10 minutes, 300 per day, 2 at once.
- Reminders do not fire after Quit.
- Internet: hosts refused by `src/shared/self-hosted-policy.ts` stay refused.

### Professional acceptance

An office app counts as supported only when it works end to end in the real app:
- PDF editor: open, view, merge, split, reorder and rotate pages; add text (including Hebrew), highlights and signatures; fill forms; save through the Save dialog.
- Image editor: open, crop, adjust, annotate, remove the background on this computer, export.
- Records app: create, search, edit and delete records in its database, attach files, import and export Excel or CSV, and keep everything across a restart.

## 16. Not planned for now

3D, ECharts, Base UI inside apps, hands mode, version timeline, transplant/merge, other apps' data, image generation, migration of old apps, TypeScript type checking, hot patching, MCP Apps, per-app tabs, sharing.
