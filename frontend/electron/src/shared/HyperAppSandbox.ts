import { parse, serialize } from 'parse5';
import type { HyperAppCode } from './HyperAppCode';
import { HYPER_APP_KIT_CSS as HYPER_APP_KIT_LEGACY_CSS, HYPER_APP_KIT_V1_FIX_CSS, hyperAppClient } from './HyperAppKit';
import { hyperAppKitProbe } from './HyperAppKitProbe';
import { hyperAppKitManifest } from './HyperAppKitManifest';
import { HYPER_APP_KIT_RUNTIME } from './HyperAppKit/generated/HyperAppKitRuntime';
import { HYPER_APP_KIT_V2_CSS } from './HyperAppKit/HyperAppKitCss';
import { hyperAppKitTokenCss } from './HyperAppKit/HyperAppKitTokens';

const HYPER_APP_KIT_CSS = HYPER_APP_KIT_LEGACY_CSS + HYPER_APP_KIT_V1_FIX_CSS;

export const HYPER_APP_SANDBOX = 'allow-scripts';
export function hyperAppCsp(nonce: string) {
  return `default-src 'none'; script-src 'nonce-${nonce}' blob:; style-src 'unsafe-inline' blob:; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; navigate-to 'none'`;
}
const literal = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c');

/** Resolve local code files into one document. No filesystem or URL resolution.
 * Parsing first ensures a model-supplied document cannot precede the host CSP/bridge. */
export function hyperAppSandboxDocument(app: HyperAppCode, options: {
  channel: string; hostOrigin: string; locale: string; theme: 'light' | 'dark'; probe?: boolean;
}) {
  const nonce = options.channel.replaceAll('-', '');
  const doc = parse(app.files['index.html']);
  function walk(node: any) {
    if (!node.childNodes) return;
    node.childNodes = node.childNodes.filter((child: any) => !['base', 'iframe', 'frame', 'object', 'embed'].includes(child.tagName) &&
      !(child.tagName === 'meta' && child.attrs?.some((a: any) => a.name === 'http-equiv')));
    for (const child of node.childNodes) {
      const attr = (name: string) => child.attrs?.find((a: any) => a.name === name)?.value;
      if (child.tagName === 'script') {
        const src = attr('src');
        if (src) {
          const name = src.replace(/^\.\//, '');
          if (!Object.hasOwn(app.files, name) || !name.endsWith('.js')) throw new Error('Use local JavaScript files: ' + src);
          child.childNodes = [{ nodeName: '#text', value: app.files[name].replace(/<\/script/gi, '<\\/script')+'\n//# sourceURL=hyper-app://code/'+name, parentNode: child }];
        }
        child.attrs = [{ name: 'nonce', value: nonce }, ...(attr('type') === 'module' ? [{ name: 'type', value: 'module' }] : [])];
      }
      if (child.tagName === 'link') {
        const href = attr('href')?.replace(/^\.\//, '');
        if (attr('rel') !== 'stylesheet' || !href || !Object.hasOwn(app.files, href) || !href.endsWith('.css')) throw new Error('Use local CSS stylesheets.');
        child.tagName = child.nodeName = 'style'; child.attrs = [];
        child.childNodes = [{ nodeName: '#text', value: app.files[href].replace(/<\/style/gi, '<\\/style'), parentNode: child }];
      }
      walk(child);
    }
  }
  walk(doc);
  const html = serialize(doc);
  const manifest=hyperAppKitManifest(app.files['app.json'],app.version===2),look=manifest?.spec?.look||'calm';
  if(manifest)manifest.spec={...manifest.spec,language:options.locale.startsWith('he')?'he':'en-US'};
  const kit=manifest?2:1,css=manifest?HYPER_APP_KIT_V2_CSS:HYPER_APP_KIT_CSS;
  const tokens=manifest?`<style id="hyper-tokens">${hyperAppKitTokenCss(options.theme,look,app.color)}</style>`:'';
  const runtime=manifest?HYPER_APP_KIT_RUNTIME.replace(/<\/script/gi,'<\\/script'):'';
  const extension=manifest?`,(api)=>HyperAppKit.initialize(api,${literal(manifest)})`:'';
  const setup = `<meta http-equiv="Content-Security-Policy" content="${hyperAppCsp(nonce)}"><meta name="referrer" content="no-referrer"><style>${css}</style>${tokens}<script nonce="${nonce}">${runtime}\n(${hyperAppClient.toString()})(${literal(options.channel)},${literal(options.hostOrigin)}${extension});document.documentElement.lang=${literal(options.locale)};document.documentElement.dir=${literal(options.locale.startsWith('he') ? 'rtl' : 'ltr')};document.documentElement.dataset.theme=${literal(options.theme)};document.documentElement.dataset.color=${literal(app.color)};document.documentElement.dataset.kit=${literal(String(kit))};document.documentElement.dataset.look=${literal(look)};</script>`;
  const probe = options.probe ? `<script nonce="${nonce}">(${hyperAppKitProbe.toString()})(${literal(options.channel)},${literal(options.hostOrigin)});</script>` : '';
  return html.replace(/<head>/, '<head>' + setup + probe);
}
