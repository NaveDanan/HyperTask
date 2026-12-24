import { parse } from 'parse5';
import { describe, expect, it, vi } from 'vitest';
import { hyperAppServedMethods } from '@shared/HyperAppCapabilities/HyperAppCapabilityIndex';
import type { HyperAppCode } from '@shared/HyperAppCode';
import { hyperAppCsp, hyperAppNonce } from '@shared/HyperAppSandbox';
import { HYPER_THEATRE_PLACEHOLDER, type HyperTheatreBoot, type HyperTheatreCompiled } from '@shared/HyperTheatre/HyperTheatreContract';
import { hyperTheatreThemeCss } from '@shared/HyperTheatre/HyperTheatreWorlds';

vi.mock('./HyperTheatreGenerated/HyperTheatreRuntime', () => ({ HYPER_THEATRE_RUNTIME: '/*RUNTIME*/var __runtime = "</script>";', HYPER_THEATRE_RUNTIME_CSS: '.hy-runtime{color:red}' }));
vi.mock('./HyperTheatreGenerated/HyperTheatreFonts', () => ({ HYPER_THEATRE_FONTS: { heebo: '/*HEEBO*/', rubik: '/*RUBIK*/', frank: '/*FRANK*/', fraunces: '/*FRAUNCES*/' } }));

import { hyperTheatreDocument } from './HyperTheatreDocument';

type Node = { nodeName: string; tagName?: string; value?: string; attrs?: { name: string; value: string }[]; childNodes?: Node[] };
const all = (node: Node, out: Node[] = []) => { out.push(node); for (const child of node.childNodes ?? []) all(child, out); return out; };
const attr = (node: Node, name: string) => node.attrs?.find(item => item.name === name)?.value;
const text = (node: Node) => (node.childNodes ?? []).map(child => child.value ?? '').join('');
const app = (files: Record<string, string>, extra: Partial<HyperAppCode> = {}): HyperAppCode => ({ format: 'hyper-app-code', version: 3, name: 'Habits', subtitle: 'Grow', icon: 'grid', color: 'ocean', files, ...extra });
const channel = crypto.randomUUID();
const nonce = hyperAppNonce(channel);
const options = { channel, hostOrigin: 'file://', locale: 'he', theme: 'dark' as const };
/** Evaluate a document script with stub runtime globals, as the browser would. */
function run(script: string, globals: Record<string, unknown>) {
  new Function(...Object.keys(globals), script)(...Object.values(globals));
}

describe('hyperTheatreDocument', () => {
  it('emits host-authored HTML: attributes, CSP first, styles, then nonce scripts in order', async () => {
    const html = await hyperTheatreDocument(app({ 'App.tsx': HYPER_THEATRE_PLACEHOLDER }), { ...options, probe: '/*PROBE*/' });
    expect(html.startsWith('<!doctype html><html lang="he" dir="rtl" data-theme="dark" data-world="paper"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"')).toBe(true);
    const nodes = all(parse(html) as unknown as Node);
    expect(new Set(nodes.filter(node => node.tagName).map(node => node.tagName))).toEqual(new Set(['html', 'head', 'meta', 'style', 'body', 'div', 'script']));
    const head = nodes.find(node => node.tagName === 'head')!.childNodes!;
    expect(head.map(node => node.tagName)).toEqual(['meta', 'meta', 'meta', 'style', 'style', 'style', 'style']);
    expect(attr(head[1], 'content')).toBe(hyperAppCsp(nonce));
    expect(attr(head[2], 'content')).toBe('no-referrer');
    expect(text(head[3])).toBe('@layer theme, base, components, utilities;\n/*FRAUNCES*/\n/*HEEBO*/\n/*FRANK*/');
    expect(text(head[4])).toBe(hyperTheatreThemeCss('paper') + '\n@layer base{html{background-color:var(--hy-bg);color:var(--hy-ink)}}');
    expect(text(head[6])).toBe('@layer components {\n.hy-runtime{color:red}\n}');
    const body = nodes.find(node => node.tagName === 'body')!.childNodes!;
    expect(body[0]).toMatchObject({ tagName: 'div', attrs: [{ name: 'id', value: 'hyper-root' }] });
    const scripts = body.slice(1);
    for (const script of scripts) expect(script.attrs).toEqual([{ name: 'nonce', value: nonce }]);
    expect(scripts.map(text).map(value => value.slice(0, 24))).toEqual(['/*RUNTIME*/var __runtime', '(function hyperAppClient', '__hyperDefine("App.tsx",', '/*PROBE*/', '__hyperMount();']);
    expect(text(scripts[0])).toBe('/*RUNTIME*/var __runtime = "<\\/script>";');
  });

  it('boots the runtime with the meta, keys and icons as JSON and defines each module on its own lines', async () => {
    const compiled: HyperTheatreCompiled = { ok: true, css: '.from-compiled{}', keys: ['habits'], icons: { Plus: [['path', { d: 'M5 12h14' }]] }, diagnostics: [],
      modules: [{ path: 'App.tsx', code: '"use strict";exports.default = 1;\nexports.line2 = 2;' }, { path: 'parts/List.tsx', code: 'exports.x = "</SCRIPT><!-- y";' }] };
    const html = await hyperTheatreDocument(app({ 'App.tsx': 'ignored' }, { world: 'midnight', hue: 200, name: '</script><img src=x onerror=alert(1)>' }), { ...options, locale: 'en-US', theme: 'light', compiled });
    expect(html).toContain('<html lang="en-US" dir="ltr" data-theme="light" data-world="midnight">');
    expect(html).toContain('<style id="hyper-app-css">.from-compiled{}</style>');
    expect(html).toContain(hyperTheatreThemeCss('midnight', 200));
    expect(html).not.toContain('<img');
    const scripts = all(parse(html) as unknown as Node).filter(node => node.tagName === 'script').map(text);
    let boot: HyperTheatreBoot | undefined;
    const defined: Record<string, (require: unknown, module: { exports: Record<string, unknown> }, exports: Record<string, unknown>) => void> = {};
    const globals = { __hyperBoot: (value: HyperTheatreBoot) => { boot = value; }, __hyperDefine: (path: string, factory: never) => { defined[path] = factory; } };
    run(scripts[1].replace(/^\(function hyperAppClient[\s\S]*?\}\)\([^)]*\);/, ''), globals);
    expect(boot).toEqual({ meta: { name: '</script><img src=x onerror=alert(1)>', subtitle: 'Grow', world: 'midnight' }, channel, hostOrigin: 'file://', locale: 'en-US', keys: ['habits'], icons: compiled.icons });
    // The runtime handles forms itself, so the bridge starts without its own form handling, and with capabilities.
    expect(scripts[1]).toContain(`(${JSON.stringify(channel)},"file://",undefined,false,${JSON.stringify(hyperAppServedMethods())});__hyperBoot(`);
    expect(scripts[2].split('\n')).toEqual(['__hyperDefine("App.tsx",function(require,module,exports){"use strict";exports.default = 1;', 'exports.line2 = 2;', '});', '//# sourceURL=hyper-app://code/App.tsx']);
    // Escaping keeps the value: the module still exports the original string.
    expect(scripts[3]).toContain('exports.x = "<\\/SCRIPT><\\!-- y"');
    run(scripts[3], globals);
    const module = { exports: {} as Record<string, unknown> };
    defined['parts/List.tsx'](() => ({}), module, module.exports);
    expect(module.exports.x).toBe('</SCRIPT><!-- y');
  });

  it('cannot be broken out of by model CSS or code', async () => {
    const html = await hyperTheatreDocument(app({
      'App.tsx': 'export default function App() { return <div title="</script><script>alert(1)</script>" />; }\n',
      'theme.css': '.x { content: "</style><script>alert(2)</script>"; }\n',
    }), options);
    const nodes = all(parse(html) as unknown as Node);
    expect(nodes.filter(node => node.tagName === 'script')).toHaveLength(4);
    expect(nodes.filter(node => node.tagName === 'style')).toHaveLength(4);
    for (const script of nodes.filter(node => node.tagName === 'script')) expect(attr(script, 'nonce')).toBe(nonce);
  });

  it('shows the first App.tsx diagnostic and reports it to the host when App.tsx does not compile', async () => {
    const html = await hyperTheatreDocument(app({ 'App.tsx': 'export default function App() {\n  return (\n    <div>\n      <span>hi</div>\n  );\n}\n', 'parts/A.tsx': 'export const a = 1;\n' }), options);
    const scripts = all(parse(html) as unknown as Node).filter(node => node.tagName === 'script').map(text);
    const defined: Record<string, (require: (name: string) => unknown, module: { exports: Record<string, unknown> }, exports: Record<string, unknown>) => void> = {};
    run(scripts[2], { __hyperDefine: (path: string, factory: never) => { defined[path] = factory; } });
    run(scripts[3], { __hyperDefine: (path: string, factory: never) => { defined[path] = factory; } });
    expect(Object.keys(defined)).toEqual(['App.tsx', 'parts/A.tsx']);
    const posted: unknown[] = [];
    vi.stubGlobal('parent', { postMessage: (message: unknown, target: string) => posted.push([message, target]) });
    const module = { exports: {} as Record<string, unknown> };
    const created: unknown[][] = [];
    defined['App.tsx'](name => name === 'react' ? { createElement: (...args: unknown[]) => { created.push(args); return args; } } : {}, module, module.exports);
    vi.unstubAllGlobals();
    expect(posted).toEqual([[{ type: 'hyper-theatre-error', channel, message: expect.stringMatching(/^App\.tsx:4 <span> on line 4 is never closed/), at: 'App.tsx:4' }, '*']]);
    (module.exports.default as () => unknown)();
    expect(created.at(-1)).toEqual(['div', expect.objectContaining({ role: 'alert', 'data-hyper-at': 'App.tsx:4' }), expect.anything(), expect.anything()]);
    expect(JSON.stringify(created)).toContain('האפליקציה לא נטענה');
  });

  it('defines another file that did not compile as a module that throws its error on its own line', async () => {
    const html = await hyperTheatreDocument(app({
      'App.tsx': "import { Panel } from './parts/Panel';\nexport default function App() { return <Panel />; }\n",
      'parts/Panel.tsx': 'export function Panel() {\n  return (\n    <div>\n      <span>hi</div>\n  );\n}\n',
    }), options);
    const scripts = all(parse(html) as unknown as Node).filter(node => node.tagName === 'script').map(text);
    const defined: Record<string, (require: unknown, module: { exports: Record<string, unknown> }, exports: Record<string, unknown>) => void> = {};
    for (const script of scripts.filter(value => value.startsWith('__hyperDefine('))) run(script, { __hyperDefine: (path: string, factory: never) => { defined[path] = factory; } });
    expect(Object.keys(defined).sort()).toEqual(['App.tsx', 'parts/Panel.tsx']);
    let thrown: unknown;
    try { defined['parts/Panel.tsx'](() => ({}), { exports: {} }, {}); } catch (error) { thrown = error; }
    expect((thrown as Error).message).toMatch(/^did not compile: <span> on line 4 is never closed/);
    // In the page the script is its own source (hyper-app://code/parts/Panel.tsx), so the throw is on line 4.
    const stub = scripts.find(value => value.startsWith('__hyperDefine("parts/Panel.tsx"'))!;
    expect(stub.split('\n').findIndex(line => line.includes('throw new Error(')) + 1).toBe(4);
    expect(stub.endsWith('\n});\n//# sourceURL=hyper-app://code/parts/Panel.tsx')).toBe(true);
  });

  it('loads only the world font families', async () => {
    const midnight = await hyperTheatreDocument(app({ 'App.tsx': HYPER_THEATRE_PLACEHOLDER }, { world: 'midnight' }), options);
    expect(midnight).toContain('@layer theme, base, components, utilities;\n/*HEEBO*/</style>');
    const garden = await hyperTheatreDocument(app({ 'App.tsx': HYPER_THEATRE_PLACEHOLDER }, { world: 'garden' }), options);
    expect(garden).toContain('/*FRANK*/\n/*RUBIK*/</style>');
    expect(garden).not.toMatch(/HEEBO|FRAUNCES/);
  });

  it('rejects classic apps', async () => {
    await expect(hyperTheatreDocument({ ...app({ 'index.html': '<main/>' }), version: 1 }, options)).rejects.toThrow('version 3');
  });
});
