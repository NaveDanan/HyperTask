// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { URL as NodeURL } from 'node:url';
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { ChevronRight, ListChecks, ListOrdered, ListTodo } from 'lucide-react';
import { expect, it, vi } from 'vitest';
import { withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import {
  HYPER_MIRROR_ICON_CLASS,
  HyperListChecksIcon,
  HyperListOrderedIcon,
  HyperListTodoIcon,
  hyperMirrorIcon,
} from './HyperDirectionalIcon';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

async function render(locale: string, node: React.ReactNode) {
  return withHyperTestLocale(locale, async () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => root.render(node));
    const html = host.innerHTML;
    const svg = host.querySelector('svg');
    const result = { html, classes: [...(svg?.classList ?? [])], paths: [...host.querySelectorAll('path, rect')].map((el) => el.outerHTML) };
    await act(async () => root.unmount());
    return result;
  });
}

it('adds the shared mirror class, keeps caller classes and forwards the ref', async () => {
  const MirroredChevron = hyperMirrorIcon(ChevronRight);
  expect(hyperMirrorIcon(ChevronRight)).toBe(MirroredChevron);
  expect(MirroredChevron.displayName).toContain('HyperMirrored');
  const ref = createRef<SVGSVGElement>();
  await withHyperTestLocale('he', async () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => root.render(<MirroredChevron ref={ref} className="size-4" aria-hidden="true" />));
    expect(ref.current?.tagName.toLowerCase()).toBe('svg');
    expect([...ref.current!.classList]).toEqual(expect.arrayContaining([HYPER_MIRROR_ICON_CLASS, 'size-4', 'lucide-chevron-right']));
    await act(async () => root.unmount());
  });
});

it('mirrors through the CSS scale property so state rotations still compose', () => {
  const css = readFileSync(new NodeURL('../styles/HyperDirection.css', import.meta.url), 'utf8');
  // `scale` and `rotate` are independent CSS properties: a chevron that rotates when expanded
  // keeps its flip, and `transition-transform` animates the rotation without unflipping it.
  expect(css).toMatch(/@utility hyper-mirror-icon\s*\{\s*scale: var\(--hyper-inline-sign\) 1;\s*\}/);
  expect(css).toMatch(/\[dir='rtl'\]\s*\{[^}]*--hyper-inline-sign: -1;/);
});

it.each([
  ['checklist', HyperListChecksIcon, ListChecks],
  ['to-do list', HyperListTodoIcon, ListTodo],
  ['numbered list', HyperListOrderedIcon, ListOrdered],
])('draws the %s icon as Lucide does in English', async (_name, Directional, Lucide) => {
  const [hyper, lucide] = [await render('en-US', <Directional className="size-4" />), await render('en-US', <Lucide className="size-4" />)];
  expect(hyper.html).toBe(lucide.html);
});

it.each([
  ['checklist', HyperListChecksIcon, ListChecks],
  ['to-do list', HyperListTodoIcon, ListTodo],
  ['numbered list', HyperListOrderedIcon, ListOrdered],
])('moves the %s markers to the right in Hebrew without flipping them', async (_name, Directional, Lucide) => {
  const hyper = await render('he', <Directional className="size-4" />);
  const lucide = await render('he', <Lucide className="size-4" />);
  // Digits and checkmarks would read backwards if the whole glyph were mirrored.
  expect(hyper.classes).not.toContain(HYPER_MIRROR_ICON_CLASS);
  expect(hyper.classes).toContain('size-4');
  expect(hyper.paths).toHaveLength(lucide.paths.length);
  expect(hyper.html).not.toBe(lucide.html);
  // Text lines start at the left edge and the markers sit in the right third.
  expect(hyper.html).toMatch(/d="M3 5h(8|10)"/);
  expect(hyper.html).toMatch(/(m15 |M18\.5 4h1v5)/);
});
