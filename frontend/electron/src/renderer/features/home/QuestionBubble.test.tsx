// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { TitleBar } from '@/components/app/window-controls';
import { QuestionBubble } from './QuestionBubble';

vi.mock('@/components/app/HyperUpdateControl', () => ({
  HyperUpdateControl: () => <button type="button" data-slot="update-pill">up to date</button>,
}));

it('puts the help button in the title bar, beside the update pill, so it never floats over page controls', () => {
  const bubble = renderToStaticMarkup(<QuestionBubble />);
  // No floating corner placement over composer footers or app previews.
  expect(bubble).not.toMatch(/absolute|fixed|bottom-6/);
  expect(bubble).toMatch(/^<div data-hyper-help="true"[^>]*class="[^"]*no-drag/);
  const strip = document.createElement('div');
  strip.innerHTML = renderToStaticMarkup(<TitleBar help={<QuestionBubble />}><span>tabs</span></TitleBar>);
  const order = [...strip.querySelectorAll('[aria-label="Get support"], [data-slot=update-pill]')].map(node => node.matches('[data-slot=update-pill]') ? 'update-pill' : 'help');
  expect(order).toEqual(['help', 'update-pill']);
});
