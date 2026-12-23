import { defaultTreeAdapter, html as parse5Html, parse, serialize, type DefaultTreeAdapterMap } from 'parse5';
import type { HyperAppCode } from './HyperAppCode';
import { HYPER_APP_KIT_CSS as HYPER_APP_KIT_LEGACY_CSS, HYPER_APP_KIT_V1_FIX_CSS, hyperAppClient } from './HyperAppKit';
import { hyperAppKitProbe } from './HyperAppKitProbe';
import { hyperAppKitManifest } from './HyperAppKitManifest';
import { HYPER_APP_KIT_RUNTIME } from './HyperAppKit/generated/HyperAppKitRuntime';
import { HYPER_APP_KIT_V2_CSS } from './HyperAppKit/HyperAppKitCss';
import { hyperAppKitTokenCss } from './HyperAppKit/HyperAppKitTokens';

const HYPER_APP_KIT_CSS = HYPER_APP_KIT_LEGACY_CSS + HYPER_APP_KIT_V1_FIX_CSS;

export const HYPER_APP_SANDBOX = 'allow-scripts';
/** The script nonce of a sandbox document: its channel without dashes. */
export function hyperAppNonce(channel: string) { return channel.replaceAll('-', ''); }
/**
 * Response headers for every `hyper-app://sandbox/*` page. The header CSP applies even if a
 * document's meta CSP were ever lost, and `Connection-Allowlist: ()` blocks WebRTC, which
 * `connect-src` does not cover. Never send Connection-Allowlist on a page that embeds the
 * sandbox by URL: Chromium then blocks the iframe load.
 */
export function hyperAppSandboxHeaders(nonce: string): Record<string, string> {
  return { 'content-security-policy': hyperAppCsp(nonce), 'connection-allowlist': '()' };
}
export function hyperAppCsp(nonce: string) {
  return `default-src 'none'; script-src 'nonce-${nonce}' blob:; style-src 'unsafe-inline' blob:; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; navigate-to 'none'`;
}
const literal = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c');

/** Resolve local code files into one document. No filesystem or URL resolution.
 * Parsing first ensures a model-supplied document cannot precede the host CSP/bridge. */
export function hyperAppSandboxDocument(app: HyperAppCode, options: {
  channel: string; hostOrigin: string; locale: string; theme: 'light' | 'dark'; probe?: boolean;
}) {
  const nonce = hyperAppNonce(options.channel);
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
  const manifest=hyperAppKitManifest(app.files['app.json'],app.version===2),look=manifest?.spec?.look||'calm';
  if(manifest)manifest.spec={...manifest.spec,language:options.locale.startsWith('he')?'he':'en-US'};
  const kit=manifest?2:1,css=manifest?HYPER_APP_KIT_V2_CSS:HYPER_APP_KIT_CSS;
  const runtime=manifest?HYPER_APP_KIT_RUNTIME.replace(/<\/script/gi,'<\\/script'):'';
  const extension=manifest?`,(api)=>HyperAppKit.initialize(api,${literal(manifest)})`:'';
  const setup = [
    hyperElement('meta', { 'http-equiv': 'Content-Security-Policy', content: hyperAppCsp(nonce) }),
    hyperElement('meta', { name: 'referrer', content: 'no-referrer' }),
    hyperElement('style', {}, css),
    ...(manifest ? [hyperElement('style', { id: 'hyper-tokens' }, hyperAppKitTokenCss(options.theme, look, app.color))] : []),
    hyperElement('script', { nonce }, `${runtime}\n(${hyperAppClient.toString()})(${literal(options.channel)},${literal(options.hostOrigin)}${extension});document.documentElement.lang=${literal(options.locale)};document.documentElement.dir=${literal(options.locale.startsWith('he') ? 'rtl' : 'ltr')};document.documentElement.dataset.theme=${literal(options.theme)};document.documentElement.dataset.color=${literal(app.color)};document.documentElement.dataset.kit=${literal(String(kit))};document.documentElement.dataset.look=${literal(look)};`),
    ...(options.probe ? [hyperElement('script', { nonce }, `(${hyperAppKitProbe.toString()})(${literal(options.channel)},${literal(options.hostOrigin)});`)] : []),
  ];
  // Insert as nodes at the start of the parsed head element, never by matching text: with
  // `<head lang="en">`, `<HEAD>` or a commented `<!-- <head> -->` a text match drops the CSP and
  // bridge or puts them after model content. The parser always creates html > head.
  const head = hyperDocumentHead(doc);
  head.childNodes.unshift(...setup);
  for (const node of setup) node.parentNode = head;
  return serialize(doc);
}

type Parse5Element = DefaultTreeAdapterMap['element'];
/** A host-authored element. Script and style text is serialized as raw text, as before. */
function hyperElement(tag: string, attrs: Record<string, string>, text?: string): Parse5Element {
  const node = defaultTreeAdapter.createElement(tag, parse5Html.NS.HTML, Object.entries(attrs).map(([name, value]) => ({ name, value })));
  if (text) defaultTreeAdapter.insertText(node, text);
  return node;
}
function hyperDocumentHead(doc: DefaultTreeAdapterMap['document']): Parse5Element {
  const root = doc.childNodes.find(node => defaultTreeAdapter.isElementNode(node) && node.tagName === 'html') as Parse5Element | undefined;
  const head = root?.childNodes.find(node => defaultTreeAdapter.isElementNode(node) && node.tagName === 'head') as Parse5Element | undefined;
  if (!head) throw new Error('The app document has no head.');
  return head;
}
