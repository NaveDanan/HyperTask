// @vitest-environment happy-dom
import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { afterEach, expect, it } from 'vitest';
import { HYPER_HTML_PREVIEW_ALLOW, HYPER_HTML_PREVIEW_LINK_GUARD as GUARD, hyperHtmlPreviewDocument, hyperHtmlPreviewKey, hyperHtmlPreviewUrl } from './HyperHtmlPreview';

type Element = DefaultTreeAdapterMap['element'];
const child = (node: { childNodes: DefaultTreeAdapterMap['childNode'][] }, tag: string) => node.childNodes.find(item => 'tagName' in item && item.tagName === tag) as Element;
/** How a browser parses the served page: its mode, its head's attributes, and the head's first element. */
function parsed(html: string) {
  const document = parse(hyperHtmlPreviewDocument(html));
  const root = child(document, 'html'), head = child(root, 'head');
  const first = head.childNodes.find(item => 'tagName' in item) as Element | undefined;
  return { mode: document.mode, rootAttrs: root.attrs, headAttrs: head.attrs, first: first?.tagName, guardFirst: first?.tagName === 'script' && (first.childNodes[0] as { value?: string })?.value === GUARD.slice(8, -9) };
}

it('places the guard first in the head without changing the page\'s mode or its head and html attributes', () => {
  expect(parsed('<p>x</p>')).toMatchObject({ mode: 'quirks', guardFirst: true });
  expect(parsed('<!DOCTYPE html>\n<p>x')).toMatchObject({ mode: 'no-quirks', guardFirst: true });
  expect(parsed('  <!-- made by a bot -->\n<!doctype html><p>x')).toMatchObject({ mode: 'no-quirks', guardFirst: true });
  // A browser's decoder drops a byte-order mark before parsing (this parser does not): the guard still goes after the doctype.
  expect(hyperHtmlPreviewDocument('\uFEFF<!doctype html><p>x')).toBe('\uFEFF<!doctype html>' + GUARD + '<p>x');
  expect(parsed('<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html><html><body>x')).toMatchObject({ mode: 'no-quirks', guardFirst: true });
  expect(parsed('<!doctype html><html lang="he" dir="rtl"><!-- c --><head data-theme="dark"><title>t</title></head><body>x')).toMatchObject({
    mode: 'no-quirks', guardFirst: true, rootAttrs: [{ name: 'lang', value: 'he' }, { name: 'dir', value: 'rtl' }], headAttrs: [{ name: 'data-theme', value: 'dark' }],
  });
  expect(parsed('<!doctype html><head profile="p"><meta charset="utf-8">')).toMatchObject({ mode: 'no-quirks', guardFirst: true, headAttrs: [{ name: 'profile', value: 'p' }] });
  // <header> is not <head>.
  expect(hyperHtmlPreviewDocument('<!doctype html><header>x')).toBe('<!doctype html>' + GUARD + '<header>x');
  expect(hyperHtmlPreviewDocument('')).toBe(GUARD);
});

afterEach(() => { document.body.innerHTML = ''; });

it('cancels clicks on links that leave the page and keeps links within it', () => {
  // Run the guard's own code in this document, as the frame does.
  new Function(GUARD.slice(8, -9))();
  document.body.innerHTML = `
    <a id="out" href="https://example.invalid/more"><span id="inner">out</span></a>
    <a id="relative" href="other.html">relative</a>
    <a id="top" href="#">top</a> <a id="named" href="#notes">notes</a>
    <a id="self" href="${location.href.split('#')[0]}#end">same page</a>
    <a id="blank" href="https://example.invalid/" target="_blank">new window</a>
    <a id="bad" href="http://[">malformed</a> <a id="none">no href</a>
    <map name="m"><area id="area" href="https://example.invalid/area"></map>
    <svg><a id="svg" href="https://example.invalid/svg"><text id="svgText">s</text></a>
      <a id="xlink" xlink:href="https://example.invalid/xlink"><text>x</text></a>
      <a id="xlinkHash" xlink:href="#notes"><text>x</text></a></svg>`;
  const cancelled = (id: string) => {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    document.getElementById(id)!.dispatchEvent(event);
    return event.defaultPrevented;
  };
  for (const id of ['out', 'inner', 'relative', 'blank', 'bad', 'area', 'svg', 'svgText', 'xlink']) expect(cancelled(id), id).toBe(true);
  for (const id of ['top', 'named', 'self', 'none', 'xlinkHash']) expect(cancelled(id), id).toBe(false);
});

it('gives each page its own host and reads its key back only from that exact form', () => {
  expect(hyperHtmlPreviewUrl('k1')).toBe('hyper-app://preview-k1/');
  expect(hyperHtmlPreviewKey(hyperHtmlPreviewUrl('k1'))).toBe('k1');
  for (const url of ['hyper-app://preview-/', 'hyper-app://preview-k1/x', 'hyper-app://sandbox/k1', 'https://preview-k1/', 'hyper-app://previewk1/', 'not a url'])
    expect(hyperHtmlPreviewKey(url)).toBeNull();
});

it('lets the page take keyboard focus only after the owner clicks it', () => {
  expect(HYPER_HTML_PREVIEW_ALLOW.split(';').map(rule => rule.trim())).toContain("focus-without-user-activation 'none'");
});
