import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, it } from 'vitest';
import { HYPER_THEATRE_ICONS } from './HyperTheatreGenerated/HyperTheatreIcons';

it('generated assets match their sources (node scripts/HyperTheatreAssets.mjs --check)', () => {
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
