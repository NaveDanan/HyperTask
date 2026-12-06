// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { HyperRendererDirectionProvider } from '@/i18n/HyperRendererLocale';
import { missingHyperTranslationKeys, withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { ColorHueSlider, ColorSaturationValuePlane } from './HyperThemeEditorControls';
import { Switch } from '@/features/hyper-voice/ui/switch';
import { m, msg } from '@/features/hyper-voice/gt';

it('mirrors horizontal color controls and keeps keyboard increments consistent with their direction', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const hue = vi.fn();
  const saturation = vi.fn();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  try {
    await withHyperTestLocale('he', async () => {
      expect(missingHyperTranslationKeys(['hyperSettings.themeEditorControls.saturation'])).toEqual([]);
      await act(async () => root.render(
        <HyperRendererDirectionProvider>
          <ColorHueSlider label="גוון" value={180} onChange={hue} />
          <ColorSaturationValuePlane label="צבע" value={{ h: 180, s: 0.5, v: 0.5 }} onChange={saturation} />
          <Switch checked aria-label="הגדרה" />
        </HyperRendererDirectionProvider>,
      ));
      expect(document.documentElement.dir).toBe('rtl');
      const hueSlider = container.querySelector('[role=slider]')!;
      const saturationSlider = container.querySelector('input[type=range]')!;
      expect(saturationSlider.getAttribute('aria-label')).toBe('צבע רוויה');
      expect(hueSlider.querySelector('[style]')?.getAttribute('style')).toContain('inset-inline-start');
      expect(container.querySelector('[data-slot=switch-thumb]')?.classList.contains('hyper-switch-thumb')).toBe(true);
      await act(async () => {
        hueSlider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
        saturationSlider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      });
      expect(hue).toHaveBeenCalledWith(181);
      expect(saturation).toHaveBeenCalledWith({ h: 180, s: 0.52, v: 0.5 });
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it('resolves the marked voice messages of an already configured shortcut', async () => {
  const marked = msg('Downloading model {percent}%', { percent: 42 });
  expect(m(marked)).toBe('Downloading model 42%');
  await withHyperTestLocale('he', () => {
    expect(m(marked)).toBe('מוריד מודל 42%');
  });
});
