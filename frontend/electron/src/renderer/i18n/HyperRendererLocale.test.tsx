// @vitest-environment happy-dom
import { useDirection } from '@base-ui/react/direction-provider';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HYPER_OVERLAY_LOCALE_KEY, setLocale, tr } from './index';
import {
  bootHyperRendererLocale,
  holdHyperUntilLocale,
  HyperRendererDirectionProvider,
  readHyperRendererLocale,
  watchHyperRendererLocale,
} from './HyperRendererLocale';
import { missingHyperTranslationKeys, withHyperTestLocale } from './HyperLocaleTestHelpers';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

function DirectionProbe() {
  return <span>{useDirection()}</span>;
}

afterEach(async () => {
  localStorage.clear();
  await setLocale('en-US');
});

describe('HyperTask renderer locale', () => {
  it('merges independent area catalogs and upstream translations', async () => {
    await withHyperTestLocale('he', () => {
      expect(tr('hyperDesktop.language.title')).toBe('שפה');
      expect(tr('breadcrumbs.label')).toBe('Breadcrumbs');
      expect(tr('hyperSettings.navigation.appearance')).toBe('מראה');
      expect(tr('hyperDesktop.updates.installedVersion', { namedArgs: { version: '1.2.3' } }))
        .toBe('גרסה מותקנת: 1.2.3');
      expect(missingHyperTranslationKeys(['settings.title', 'hyperDesktop.language.title'])).toEqual([]);
    });
  });

  it('uses the English area translation when a locale has no area file', async () => {
    await withHyperTestLocale('de-DE', () => expect(tr('hyperDesktop.language.title')).toBe('Language'));
  });

  it('updates document attributes and gives Base UI the same direction', async () => {
    const element = document.createElement('div');
    const root = createRoot(element);
    try {
      await act(async () => root.render(
        <HyperRendererDirectionProvider><DirectionProbe /></HyperRendererDirectionProvider>,
      ));
      for (const [locale, direction] of [['he', 'rtl'], ['en-US', 'ltr']] as const) {
        await act(async () => { await setLocale(locale); });
        expect(document.documentElement.lang).toBe(locale);
        expect(document.documentElement.dir).toBe(direction);
        expect(element.textContent).toBe(direction);
      }
    } finally {
      await act(async () => root.unmount());
    }
  });

  it('reads the persisted cache and follows changes from another renderer', async () => {
    localStorage.setItem(HYPER_OVERLAY_LOCALE_KEY, 'en-US');
    expect(readHyperRendererLocale()).toBe('en-US');
    const stop = watchHyperRendererLocale();
    try {
      window.dispatchEvent(new StorageEvent('storage', { key: HYPER_OVERLAY_LOCALE_KEY, newValue: 'he' }));
      await vi.waitFor(() => expect(document.documentElement.dir).toBe('rtl'));
      expect(document.documentElement.lang).toBe('he');
    } finally {
      stop();
    }
  });

  it('keeps the latest choice when loading a locale overlaps a switch back', async () => {
    await Promise.all([setLocale('he'), setLocale('en-US')]);
    expect(document.documentElement.lang).toBe('en-US');
    expect(tr('hyperDesktop.language.title')).toBe('Language');
  });
});

describe('HyperTask cold start language', () => {
  const desktop = { savedLocale: vi.fn<() => string | null>(() => null), setLocale: vi.fn(async (_locale: string) => {}) };

  afterEach(() => {
    Reflect.deleteProperty(window, 'hypertask');
    document.body.style.visibility = '';
    vi.useRealTimers();
  });

  function stubDesktop(saved: string | null) {
    desktop.savedLocale.mockReset().mockReturnValue(saved);
    desktop.setLocale.mockClear();
    Reflect.set(window, 'hypertask', { desktop });
  }

  it('boots from main\'s saved copy when the renderer cache is empty', async () => {
    stubDesktop('he');
    expect(await bootHyperRendererLocale({ overlay: false })).toBe(true);
    expect(document.documentElement.dir).toBe('rtl');
    expect(tr('hyperDesktop.language.title')).toBe('שפה');
    expect(desktop.setLocale).not.toHaveBeenCalled();
  });

  it('seeds main\'s copy (and the tray) from the renderer cache after an upgrade', async () => {
    stubDesktop(null);
    localStorage.setItem(HYPER_OVERLAY_LOCALE_KEY, 'he');
    expect(await bootHyperRendererLocale({ overlay: false })).toBe(true);
    expect(document.documentElement.lang).toBe('he');
    expect(desktop.setLocale).toHaveBeenCalledWith('he');
  });

  it('keeps an English start without a saved copy hidden only until the launcher applies the language', async () => {
    stubDesktop(null);
    expect(await bootHyperRendererLocale({ overlay: false })).toBe(false);
    const release = holdHyperUntilLocale({ timeoutMs: 60_000 });
    expect(document.body.style.visibility).toBe('hidden');
    await setLocale('he');
    expect(document.body.style.visibility).toBe('');
    release();
  });

  it('shows the page after the timeout when the language never arrives', () => {
    vi.useFakeTimers();
    holdHyperUntilLocale({ timeoutMs: 100 });
    expect(document.body.style.visibility).toBe('hidden');
    vi.advanceTimersByTime(100);
    expect(document.body.style.visibility).toBe('');
  });

  it('makes a cold overlay wait for the core\'s saved language before it renders', async () => {
    stubDesktop(null);
    const readCoreLocale = vi.fn(async () => 'he');
    expect(await bootHyperRendererLocale({ overlay: true, readCoreLocale })).toBe(true);
    expect(readCoreLocale).toHaveBeenCalledOnce();
    expect(document.documentElement.dir).toBe('rtl');
  });

  it('does not hold a cold overlay longer than its timeout', async () => {
    stubDesktop(null);
    const started = Date.now();
    await bootHyperRendererLocale({ overlay: true, readCoreLocale: () => new Promise(() => {}), coreTimeoutMs: 20 });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(document.documentElement.lang).toBe('en-US');
  });
});
