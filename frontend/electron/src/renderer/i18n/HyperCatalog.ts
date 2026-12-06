import type { Translations } from './translator';

const areaFiles = import.meta.glob<Translations>('./areas/Hyper*.*.json', {
  eager: true,
  import: 'default',
});

function isGroup(value: unknown): value is Translations {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function mergeTranslations(base: Translations, area: Translations): Translations {
  const result = { ...base };
  for (const [key, value] of Object.entries(area)) {
    const previous = result[key];
    result[key] = isGroup(previous) && isGroup(value) ? mergeTranslations(previous, value) : value;
  }
  return result;
}

/** Area files augment the upstream catalogs without modifying them. */
export function mergeHyperCatalog(locale: string, upstream: Translations): Translations {
  return Object.entries(areaFiles)
    .filter(([path]) => path.endsWith('.' + locale + '.json'))
    .reduce((catalog, [, area]) => mergeTranslations(catalog, area), upstream);
}
