import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HYPER_APP_CAPABILITY_IDS } from '@shared/HyperAppCapabilities/HyperAppCapability';

const areas = resolve(__dirname, '../../../i18n/areas');
const feature = resolve(__dirname, '..');
const read = (name: string) => JSON.parse(readFileSync(resolve(areas, name), 'utf8')) as Record<string, unknown>;
const paths = (value: unknown, prefix = ''): string[] => value && typeof value === 'object'
  ? Object.entries(value).flatMap(([key, entry]) => paths(entry, prefix ? prefix + '.' + key : key))
  : [prefix];
const catalogs = readdirSync(areas).filter(name => /^HyperApps(Access|Cap[A-Z]\w*)\.en-US\.json$/.test(name));
const merged = (locale: 'en-US' | 'he') => new Set(catalogs.flatMap(name => paths(read(name.replace('.en-US.', '.' + locale + '.')))));

describe('capability strings', () => {
  it('has a catalog for the host and one per capability', () => {
    expect(catalogs).toContain('HyperAppsAccess.en-US.json');
    expect(catalogs.filter(name => name.startsWith('HyperAppsCap'))).toHaveLength(HYPER_APP_CAPABILITY_IDS.length);
  });
  it.each(catalogs)('%s has exactly the keys of its Hebrew twin, all non-empty', name => {
    const english = read(name), hebrew = read(name.replace('.en-US.', '.he.'));
    expect(paths(hebrew).sort()).toEqual(paths(english).sort());
    for (const catalog of [english, hebrew]) for (const path of paths(catalog)) {
      const value = path.split('.').reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], catalog);
      expect(typeof value === 'string' && value.trim().length > 0, path).toBe(true);
    }
  });
  it('names every capability in both languages', () => {
    for (const locale of ['en-US', 'he'] as const) {
      const keys = merged(locale);
      for (const id of HYPER_APP_CAPABILITY_IDS) expect(keys.has(`hyperApps.cap.${id}.name`), `${locale} ${id}`).toBe(true);
    }
  });
  it('defines every access key the host code uses', () => {
    const sources = ['capabilities/HyperAppConsent.tsx', 'capabilities/HyperAppAccessPanel.tsx', 'capabilities/HyperAppForwarder.ts', 'HyperAppsPage.tsx']
      .map(file => readFileSync(resolve(feature, file), 'utf8')).join('\n');
    const used = [...new Set([...sources.matchAll(/['"`](hyperApps\.access\.[A-Za-z0-9_]+)/g)].map(match => match[1]))];
    expect(used.length).toBeGreaterThan(10);
    for (const locale of ['en-US', 'he'] as const) {
      const keys = merged(locale);
      expect(used.filter(key => !keys.has(key)), locale).toEqual([]);
    }
  });
});
