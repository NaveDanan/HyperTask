// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { TitleBar } from './window-controls';

// The custom caption only renders on Windows and Linux, decided when the module loads.
vi.hoisted(() => Object.defineProperty(navigator, 'userAgent', {
  value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', configurable: true,
}));

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
vi.mock('./HyperUpdateControl', () => ({
  HyperUpdateControl: () => <button type="button" data-slot="update-pill">up to date</button>,
}));

const api = {
  minimize: vi.fn(),
  toggleMaximize: vi.fn(),
  close: vi.fn(),
  isMaximized: vi.fn(async () => false),
  onMaximizedChange: vi.fn(() => () => undefined),
};

async function renderTitleBar(locale: string, whileMounted?: (strip: HTMLElement) => void) {
  return withHyperTestLocale(locale, async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(<TitleBar><span data-slot="page-title">Tabs</span></TitleBar>));
    const strip = host.firstElementChild as HTMLElement;
    const result = {
      dir: document.documentElement.dir,
      slots: [...strip.children].map((child) => child.getAttribute('data-slot')
        ?? child.querySelector('[data-slot]')?.getAttribute('data-slot') ?? 'spacer'),
      captions: [...strip.querySelectorAll('[data-slot="window-controls"] button')].map((button) => button.getAttribute('aria-label')),
      html: strip.outerHTML,
      strip,
    };
    whileMounted?.(strip);
    await act(async () => root.unmount());
    host.remove();
    return result;
  });
}

beforeEach(() => {
  Object.assign(window, { hypertask: { window: api } });
});
afterEach(() => vi.clearAllMocks());

describe('title bar caption order', () => {
  it('keeps the English strip: page content first, then the update pill, then minimize, maximize, close', async () => {
    const bar = await renderTitleBar('en-US');
    expect(bar.dir).toBe('ltr');
    expect(bar.slots).toEqual(['page-title', 'spacer', 'update-pill', 'window-controls']);
    expect(bar.captions).toEqual(['Minimize', 'Maximize', 'Close']);
  });

  it('mirrors the whole strip in Hebrew so close sits in the outer left corner', async () => {
    const bar = await renderTitleBar('he');
    // Flex rows follow the inherited direction: the inline end, where the captions sit, is the
    // window's left edge, and close (last in DOM order) becomes the outermost button there.
    expect(bar.dir).toBe('rtl');
    expect(bar.slots).toEqual(['page-title', 'spacer', 'update-pill', 'window-controls']);
    expect(bar.captions).toEqual(['מזעור', 'הגדלה', 'סגירה']);
  });

  it.each(['en-US', 'he'])('never forces a direction or a visual reorder in %s', async (locale) => {
    const bar = await renderTitleBar(locale);
    expect(bar.html).not.toMatch(/\bdir="/);
    expect(bar.html).not.toMatch(/(^|[\s"])(rtl:|ltr:)?-?order-/);
  });

  it('drags from the empty strip and double-clicking it toggles maximize', async () => {
    api.toggleMaximize.mockClear();
    const bar = await renderTitleBar('he', (strip) => {
      strip.children[1]!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      strip.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      strip.querySelector('[data-slot="page-title"]')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    // The spacer and the bare strip each toggle once; a double-click on page content does not.
    expect(api.toggleMaximize).toHaveBeenCalledTimes(2);
    expect(bar.strip.classList.contains('drag-region')).toBe(true);
    expect((bar.strip.children[1] as HTMLElement).className).toContain('flex-1');
    expect(bar.strip.querySelector('[data-slot="window-controls"]')?.className).not.toContain('drag-region');
    for (const button of bar.strip.querySelectorAll('[data-slot="window-controls"] button')) {
      expect(button.className).toContain('no-drag');
    }
  });

  it('mirrors only the restore glyph, never the close, minimize or maximize glyphs', async () => {
    api.isMaximized.mockResolvedValueOnce(true);
    const bar = await renderTitleBar('he');
    const glyphs = [...bar.strip.querySelectorAll('[data-slot="window-controls"] svg')];
    expect(glyphs.map((glyph) => glyph.classList.contains('hyper-mirror-icon'))).toEqual([false, true, false]);
  });
});
