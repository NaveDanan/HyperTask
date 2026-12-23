import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, it } from 'vitest';
import { HYPER_THEATRE_FONTS } from './HyperTheatreGenerated/HyperTheatreFonts';
import { HYPER_THEATRE_ICONS } from './HyperTheatreGenerated/HyperTheatreIcons';
import { HYPER_THEATRE_RUNTIME, HYPER_THEATRE_RUNTIME_CSS } from './HyperTheatreGenerated/HyperTheatreRuntime';

it('committed icons and fonts match their sources (node scripts/HyperTheatreAssets.mjs --check)', () => {
  const script = path.resolve(__dirname, '../../scripts/HyperTheatreAssets.mjs');
  expect(() => execFileSync(process.execPath, [script, '--check'], { cwd: path.resolve(__dirname, '../..'), stdio: 'pipe' })).not.toThrow();
}, 180_000);

it('includes every lucide icon and the legacy aliases', () => {
  expect(Object.keys(HYPER_THEATRE_ICONS).length).toBeGreaterThan(2000);
  for (const name of ['heart', 'leaf', 'receipt', 'image-plus', 'scissors']) expect(HYPER_THEATRE_ICONS[name], name).toBeTruthy();
  expect(HYPER_THEATRE_ICONS['alarm-check']).toBe(HYPER_THEATRE_ICONS['alarm-clock-check']);
  expect(HYPER_THEATRE_ICONS.home).toBe(HYPER_THEATRE_ICONS.house);
  expect(HYPER_THEATRE_ICONS.heart).toEqual(expect.arrayContaining([['path', expect.objectContaining({ d: expect.any(String) })]]));
});

it('the runtime can be inlined in a nonce script under a no-eval policy', () => {
  expect(HYPER_THEATRE_RUNTIME.length).toBeGreaterThan(100_000);
  expect(HYPER_THEATRE_RUNTIME).not.toMatch(/\beval\s*\(|new Function\s*\(/);
  expect(HYPER_THEATRE_RUNTIME.toLowerCase()).not.toContain('</script');
  expect(HYPER_THEATRE_RUNTIME).not.toContain('<!--');
  expect(HYPER_THEATRE_RUNTIME_CSS).toContain('.hy-stage');
  expect(HYPER_THEATRE_RUNTIME_CSS.toLowerCase()).not.toContain('</style');
});

it('embeds the four font families with Latin and Hebrew ranges and no external URL', () => {
  const css = Object.values(HYPER_THEATRE_FONTS).join('\n');
  for (const family of ['HyperHeebo', 'HyperRubik', 'HyperFrank', 'HyperFraunces']) expect(css).toContain(`font-family:'${family}'`);
  expect(css).toMatch(/U\+0590-05FF/i);
  expect(css).not.toMatch(/url\((?!data:)/);
});
