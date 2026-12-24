// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, expect, it } from 'vitest';
import HyperFilePreviewSource, { HYPER_FILE_PREVIEW_MAX_LINES } from './HyperFilePreviewSource';

beforeAll(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
afterEach(() => { document.body.innerHTML = ''; });

function render(text: string) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(<HyperFilePreviewSource name="big.log" text={text} wrap={false} label="big.log" />));
  return { container, unmount: () => act(() => root.unmount()) };
}

it('mounts only the first lines of a file with very many short lines, and says so', () => {
  const total = HYPER_FILE_PREVIEW_MAX_LINES + 5;
  const { container, unmount } = render('x\n'.repeat(total));
  expect(container.querySelectorAll('.hfp-line')).toHaveLength(HYPER_FILE_PREVIEW_MAX_LINES);
  expect(container.textContent).toContain((HYPER_FILE_PREVIEW_MAX_LINES).toLocaleString('en-US'));
  expect(container.textContent).toContain(total.toLocaleString('en-US'));
  unmount();
});

it('shows every line of a file under the limit, with no notice', () => {
  const { container, unmount } = render('a\nb\nc\n');
  expect(container.querySelectorAll('.hfp-line')).toHaveLength(3);
  expect(container.querySelector('[role="status"], .hfp-notice')).toBeNull();
  unmount();
});
