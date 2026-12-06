import { setLocale, tr, useI18nStore } from './index';

/** Exercise the production catalogs in locale tests and restore the caller's locale. */
export async function withHyperTestLocale<T>(locale: string, run: () => T | Promise<T>): Promise<T> {
  const previous = useI18nStore.getState().locale;
  try {
    await setLocale(locale);
    return await run();
  } finally {
    await setLocale(previous);
  }
}

/** Finds missing English source keys, which otherwise render as dotted paths. */
export function missingHyperTranslationKeys(keys: readonly string[]): string[] {
  return keys.filter((key) => tr(key) === key);
}
