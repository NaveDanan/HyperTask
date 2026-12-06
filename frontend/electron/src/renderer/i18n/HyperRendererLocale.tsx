import { DirectionProvider } from '@base-ui/react/direction-provider';
import type { ReactNode } from 'react';
import { HYPER_OVERLAY_LOCALE_KEY, setLocale, useHyperDirection, useI18nStore } from './index';

/** The appearance setting is authoritative. This cache boots and synchronizes renderer windows. */
export function readHyperRendererLocale(): string | null {
  try {
    return window.localStorage.getItem(HYPER_OVERLAY_LOCALE_KEY);
  } catch {
    return null;
  }
}

/** Main's copy of the saved language, for a window whose renderer cache is empty. */
export function readHyperMainLocale(): string | null {
  try {
    return window.hypertask?.desktop?.savedLocale?.() ?? null;
  } catch {
    return null;
  }
}

export interface HyperRendererLocaleBoot {
  overlay: boolean;
  /** The overlay's read of the core's saved language, used when neither copy exists. */
  readCoreLocale?: () => Promise<string | null>;
  coreTimeoutMs?: number;
}

/**
 * Applies the saved language before the window renders. Returns false when no copy of it exists yet: the main
 * window then stays hidden (holdHyperUntilLocale) until the launcher reads the core's appearance setting.
 */
export async function bootHyperRendererLocale({
  overlay,
  readCoreLocale,
  coreTimeoutMs = 1500,
}: HyperRendererLocaleBoot): Promise<boolean> {
  const cached = readHyperRendererLocale();
  const saved = readHyperMainLocale();
  const locale = cached ?? saved;
  if (locale) {
    await setLocale(locale).catch(console.error);
    // Seeds main's copy, and with it the tray, when it was never written (first start after an upgrade).
    if (!overlay && cached && saved !== cached) {
      void window.hypertask?.desktop?.setLocale?.(cached)?.catch(console.error);
    }
    return true;
  }
  if (!overlay || !readCoreLocale) return false;
  const core = readCoreLocale()
    .then(async (found) => {
      if (found && !readHyperRendererLocale()) await setLocale(found);
    })
    .catch(console.error);
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([core, new Promise<void>((resolve) => { timer = setTimeout(resolve, coreTimeoutMs); })]);
  clearTimeout(timer);
  return true;
}

/**
 * Hides the page until a language is applied, so a cold start never paints the English, left-to-right shell for a
 * Hebrew profile. Returns the release function; it also releases itself after timeoutMs.
 */
export function holdHyperUntilLocale({ timeoutMs = 4000 }: { timeoutMs?: number } = {}): () => void {
  const style = document.body.style;
  const previous = style.visibility;
  style.visibility = 'hidden';
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    unsubscribe();
    clearTimeout(timer);
    style.visibility = previous;
  };
  const unsubscribe = useI18nStore.subscribe(release);
  const timer = setTimeout(release, timeoutMs);
  return release;
}

export function watchHyperRendererLocale(): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === HYPER_OVERLAY_LOCALE_KEY && event.newValue) {
      void setLocale(event.newValue).catch(console.error);
    }
  };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}

export function HyperRendererDirectionProvider({ children }: { children: ReactNode }) {
  return <DirectionProvider direction={useHyperDirection()}>{children}</DirectionProvider>;
}
