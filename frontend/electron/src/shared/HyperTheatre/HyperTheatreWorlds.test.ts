import { wcagContrast } from 'culori';
import { describe, expect, it } from 'vitest';
import { HYPER_THEATRE_WORLDS } from './HyperTheatreContract';
import { HYPER_THEATRE_FONT_STACK, HYPER_THEATRE_WORLD, hyperTheatreThemeCss, hyperTheatreTokens } from './HyperTheatreWorlds';

const steps = ['50', '100', '200', '300', '400', '500', '600', '700', '800', '900', '950'];

describe('hyperTheatreTokens', () => {
  it('meets the contrast floors for every world, mode and hue in steps of 15', () => {
    const failures: string[] = [];
    for (const world of HYPER_THEATRE_WORLDS) for (const mode of ['light', 'dark'] as const) for (const hue of [undefined, ...Array.from({ length: 24 }, (_, i) => i * 15)]) {
      const t = hyperTheatreTokens(world, mode, hue);
      const at = `${world}/${mode}/${hue}`;
      const need = (a: string, b: string, floor: number) => {
        const value = wcagContrast(t[`--hy-${a}`], t[`--hy-${b}`]);
        if (!(value >= floor)) failures.push(`${at} ${a}/${b} ${value.toFixed(2)} < ${floor}`);
      };
      need('ink', 'bg', 7); need('ink', 'surface', 7); need('ink', 'raised', 7);
      need('muted', 'bg', 4.5); need('muted', 'surface', 4.5);
      need('accent-ink', 'accent', 4.5); need('accent', 'bg', 3); need('accent-2', 'bg', 3);
      for (const status of ['success', 'warning', 'danger']) need(status, 'surface', 4.5);
      for (const value of Object.entries(t).filter(([key]) => !/font|radius/.test(key)).map(([, v]) => v)) if (!/^#[\da-f]{6}$/.test(value)) failures.push(`${at} ${value}`);
    }
    expect(failures).toEqual([]);
  });

  it('uses the fixed role lightness when it already passes, and the hue only moves the accent', () => {
    const light = hyperTheatreTokens('paper', 'light'), dark = hyperTheatreTokens('paper', 'dark');
    expect(light['--hy-bg']).not.toBe(dark['--hy-bg']);
    // Ramps are never flipped between modes.
    for (const step of steps) {
      expect(light[`--hy-n-${step}`]).toBe(dark[`--hy-n-${step}`]);
      expect(light[`--hy-a-${step}`]).toBe(dark[`--hy-a-${step}`]);
    }
    const shifted = hyperTheatreTokens('paper', 'light', 200);
    expect(shifted['--hy-bg']).toBe(light['--hy-bg']);
    expect(shifted['--hy-ink']).toBe(light['--hy-ink']);
    expect(shifted['--hy-accent']).not.toBe(light['--hy-accent']);
    expect(shifted['--hy-a-500']).not.toBe(light['--hy-a-500']);
    expect(hyperTheatreTokens('paper', 'light', 40)).toEqual(light); // paper's own accent hue
    // Neutral ramp goes from light to dark.
    expect(wcagContrast(light['--hy-n-50'], '#000')).toBeGreaterThan(wcagContrast(light['--hy-n-950'], '#000'));
  });

  it('carries the world type and radius, with Fraunces falling back to Frank for Hebrew', () => {
    const t = hyperTheatreTokens('paper', 'light');
    expect(t['--hy-font-display']).toBe(HYPER_THEATRE_FONT_STACK.fraunces);
    expect(t['--hy-font-display']).toMatch(/^"HyperFraunces", "HyperFrank"/);
    expect(t['--hy-font-body']).toBe(HYPER_THEATRE_FONT_STACK.heebo);
    expect(t['--hy-radius']).toBe('14px');
    expect(hyperTheatreTokens('ink', 'dark')['--hy-radius']).toBe('4px');
    expect(HYPER_THEATRE_WORLD.arcade.spring).toEqual({ stiffness: 420, damping: 24 });
  });

  it('returns a copy so callers cannot poison the cache', () => {
    const t = hyperTheatreTokens('garden', 'dark');
    t['--hy-bg'] = 'red';
    expect(hyperTheatreTokens('garden', 'dark')['--hy-bg']).not.toBe('red');
  });
});

describe('hyperTheatreThemeCss', () => {
  it('emits a light default block and a dark block with every token', () => {
    const css = hyperTheatreThemeCss('midnight', 120);
    const [light, dark] = css.split('\n');
    expect(light.startsWith(':root,:root[data-theme=light]{color-scheme:light;')).toBe(true);
    expect(dark.startsWith(':root[data-theme=dark]{color-scheme:dark;')).toBe(true);
    for (const [name, value] of Object.entries(hyperTheatreTokens('midnight', 'dark', 120))) expect(dark).toContain(`${name}:${value}`);
    expect(css).not.toMatch(/<|\}\s*\{/);
  });
});
